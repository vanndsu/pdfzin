import createQpdfModule from '@neslinesli93/qpdf-wasm';
import { PdfEngineError, type PdfInspectionResult } from './types';

export interface QpdfRunOptions {
  /** URL or path to qpdf.wasm passed to Emscripten's locateFile hook. */
  wasmUrl?: string;
}

interface QpdfFS {
  init(
    stdin: (() => number | null) | null,
    stdout: ((ch: number | null) => void) | null,
    stderr: ((ch: number | null) => void) | null,
  ): void;
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array;
  unlink(path: string): void;
  stat(path: string): { size: number };
}

interface QpdfRuntime {
  FS: QpdfFS;
  callMain(args: string[]): number;
}

interface QpdfCreateOptions {
  noInitialRun?: boolean;
  locateFile?: (path: string, prefix: string) => string;
  preRun?: Array<(runtime: QpdfRuntime) => void>;
}

export interface QpdfRunResult {
  exitCode: number;
  stdout: string[];
  stderr: string[];
  outputBytes?: Uint8Array;
}

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** Checks whether the first 1024 bytes contain a `%PDF-` header. */
export function hasPdfHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PDF_HEADER.length) {
    return false;
  }

  const searchLimit = Math.min(bytes.byteLength, 1024);
  for (let i = 0; i <= searchLimit - PDF_HEADER.length; i++) {
    let matched = true;
    for (let j = 0; j < PDF_HEADER.length; j++) {
      if (bytes[i + j] !== PDF_HEADER[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return true;
    }
  }
  return false;
}

/** Builds the default output filename with `-sem-senha.pdf` suffix. */
export function buildUnlockedFilename(originalName: string): string {
  const trimmed = originalName.trim();
  if (!trimmed) {
    return 'documento-sem-senha.pdf';
  }
  const baseName = trimmed.replace(/\.pdf$/i, '');
  return `${baseName}-sem-senha.pdf`;
}

function extractExitCode(error: unknown): number | null {
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
  ) {
    return (error as { status: number }).status;
  }
  return null;
}

function isSuccessExitCode(exitCode: number): boolean {
  // QPDF returns 0 for clean success and 3 when succeeding with warnings.
  return exitCode === 0 || exitCode === 3;
}

/**
 * Runs a single QPDF CLI invocation in a fresh Emscripten module instance.
 * Emscripten CLI builds cannot safely execute `callMain` twice on one instance.
 */
export async function runQpdf(
  args: string[],
  inputBytes: Uint8Array,
  options: QpdfRunOptions & { outputPath?: string } = {},
): Promise<QpdfRunResult> {
  const stdoutBytes: number[] = [];
  const stderrBytes: number[] = [];
  const inputPath = '/input.pdf';
  const outputPath = options.outputPath;

  const moduleFactory = createQpdfModule as unknown as (
    opts: QpdfCreateOptions,
  ) => Promise<QpdfRuntime>;

  const createOptions: QpdfCreateOptions = {
    noInitialRun: true,
    preRun: [
      (runtime: QpdfRuntime) => {
        runtime.FS.init(
          null,
          (ch: number | null) => {
            if (typeof ch === 'number') {
              stdoutBytes.push(ch);
            }
          },
          (ch: number | null) => {
            if (typeof ch === 'number') {
              stderrBytes.push(ch);
            }
          },
        );
      },
    ],
  };

  if (options.wasmUrl) {
    const resolvedUrl = options.wasmUrl;
    createOptions.locateFile = (path: string, prefix: string) => {
      if (path.endsWith('.wasm')) {
        return resolvedUrl;
      }
      return `${prefix}${path}`;
    };
  }

  const qpdf = await moduleFactory(createOptions);

  try {
    qpdf.FS.writeFile(inputPath, inputBytes);

    let exitCode: number;
    try {
      exitCode = qpdf.callMain(args);
    } catch (err) {
      const thrownStatus = extractExitCode(err);
      if (thrownStatus === null) {
        throw err;
      }
      exitCode = thrownStatus;
    } finally {
      // In Node (e.g. Vitest), Emscripten's quit handler sets process.exitCode
      // on non-zero QPDF exit codes even when we handle the error normally.
      const nodeProcess = (globalThis as { process?: { exitCode?: number } })
        .process;
      if (nodeProcess && nodeProcess.exitCode) {
        nodeProcess.exitCode = 0;
      }
    }

    let outputBytes: Uint8Array | undefined;
    if (outputPath && isSuccessExitCode(exitCode)) {
      try {
        const stat = qpdf.FS.stat(outputPath);
        if (stat.size > 0) {
          outputBytes = new Uint8Array(qpdf.FS.readFile(outputPath));
        }
      } catch {
        outputBytes = undefined;
      }
    }

    const decoder = new TextDecoder();
    const stdoutText = decoder.decode(new Uint8Array(stdoutBytes));
    const stderrText = decoder.decode(new Uint8Array(stderrBytes));
    const stdout = stdoutText ? stdoutText.split(/\r?\n/) : [];
    const stderr = stderrText ? stderrText.split(/\r?\n/) : [];

    return { exitCode, stdout, stderr, outputBytes };
  } finally {
    try {
      qpdf.FS.unlink(inputPath);
    } catch {
      // Ignore missing input file
    }
    if (outputPath) {
      try {
        qpdf.FS.unlink(outputPath);
      } catch {
        // Ignore missing output file
      }
    }
  }
}

/**
 * Inspects a PDF buffer to check whether it is valid, unencrypted,
 * protected by an owner/permissions password only, or requires a user password.
 */
export async function inspectPdf(
  bytes: Uint8Array,
  options: QpdfRunOptions = {},
): Promise<PdfInspectionResult> {
  if (!hasPdfHeader(bytes)) {
    return {
      status: 'invalid',
      message: 'O arquivo selecionado não parece ser um PDF válido.',
    };
  }

  const result = await runQpdf(
    ['--password=', '--show-encryption', '/input.pdf'],
    bytes,
    options,
  );

  const stdoutText = result.stdout.join('\n');
  const stderrText = result.stderr.join('\n');

  if (isSuccessExitCode(result.exitCode)) {
    if (/file is not encrypted/i.test(stdoutText)) {
      return { status: 'unencrypted' };
    }
    return { status: 'encrypted', needsUserPassword: false };
  }

  if (/invalid password/i.test(stderrText)) {
    return { status: 'encrypted', needsUserPassword: true };
  }

  return {
    status: 'invalid',
    message: 'Não foi possível ler este PDF. O arquivo pode estar corrompido.',
  };
}

/**
 * Removes password/encryption from a PDF buffer using the supplied password.
 * Throws `PdfEngineError` on invalid input, wrong password, or QPDF failure.
 */
export async function decryptPdf(
  bytes: Uint8Array,
  password: string,
  options: QpdfRunOptions = {},
): Promise<Uint8Array> {
  if (!hasPdfHeader(bytes)) {
    throw new PdfEngineError(
      'INVALID_PDF',
      'O arquivo selecionado não parece ser um PDF válido.',
    );
  }

  const result = await runQpdf(
    [`--password=${password}`, '--decrypt', '/input.pdf', '/output.pdf'],
    bytes,
    { ...options, outputPath: '/output.pdf' },
  );

  if (isSuccessExitCode(result.exitCode) && result.outputBytes) {
    return result.outputBytes;
  }

  const stderrText = result.stderr.join('\n').trim();

  if (/invalid password/i.test(stderrText)) {
    throw new PdfEngineError(
      'WRONG_PASSWORD',
      'Senha incorreta. Tente novamente.',
      stderrText,
    );
  }

  if (
    /damaged|corrupt|unable to find|not a pdf|invalid pdf|trailer/i.test(
      stderrText,
    )
  ) {
    throw new PdfEngineError(
      'INVALID_PDF',
      'Não foi possível ler este PDF. O arquivo pode estar corrompido.',
      stderrText,
    );
  }

  throw new PdfEngineError(
    'DECRYPT_FAILED',
    'Não foi possível remover a senha deste PDF.',
    stderrText || `QPDF exit code ${result.exitCode}`,
  );
}
