export type PdfInspectionResult =
  | { status: 'encrypted'; needsUserPassword: boolean }
  | { status: 'unencrypted' }
  | { status: 'invalid'; message: string };

export type PdfErrorCode =
  | 'WRONG_PASSWORD'
  | 'INVALID_PDF'
  | 'NOT_ENCRYPTED'
  | 'DECRYPT_FAILED';

export class PdfEngineError extends Error {
  readonly code: PdfErrorCode;
  readonly detail?: string;

  constructor(code: PdfErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'PdfEngineError';
    this.code = code;
    this.detail = detail;
  }
}

export type WorkerRequest =
  | {
      id: number;
      type: 'inspect';
      bytes: Uint8Array;
    }
  | {
      id: number;
      type: 'decrypt';
      bytes: Uint8Array;
      password: string;
    };

export type WorkerResponse =
  | {
      id: number;
      ok: true;
      type: 'inspect';
      result: PdfInspectionResult;
    }
  | {
      id: number;
      ok: true;
      type: 'decrypt';
      bytes: Uint8Array;
    }
  | {
      id: number;
      ok: false;
      code: PdfErrorCode;
      message: string;
      detail?: string;
    };
