import { describe, expect, it } from 'vitest';
import {
  buildUnlockedFilename,
  decryptPdf,
  hasPdfHeader,
  inspectPdf,
  runQpdf,
} from './qpdfEngine';
import { PdfEngineError } from './types';

function buildMinimalPdf(): Uint8Array {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefStart}\n%%EOF\n`;

  return new TextEncoder().encode(pdf);
}

async function createEncryptedPdf(
  userPassword: string,
  ownerPassword: string,
  bits: 128 | 256,
  encryptArgs: string[] = [],
  globalArgs: string[] = [],
): Promise<Uint8Array> {
  const basePdf = buildMinimalPdf();
  const res = await runQpdf(
    [
      ...globalArgs,
      '/input.pdf',
      '--encrypt',
      userPassword,
      ownerPassword,
      String(bits),
      ...encryptArgs,
      '--',
      '/output.pdf',
    ],
    basePdf,
    { outputPath: '/output.pdf' },
  );

  if (!res.outputBytes) {
    throw new Error(
      `Failed to generate encrypted fixture (exit ${res.exitCode}): ${res.stderr.join('\n')}`,
    );
  }
  return res.outputBytes;
}

describe('qpdfEngine', () => {
  it('detects PDF header correctly', () => {
    expect(hasPdfHeader(buildMinimalPdf())).toBe(true);
    expect(hasPdfHeader(new TextEncoder().encode('not a pdf file'))).toBe(
      false,
    );
    expect(hasPdfHeader(new Uint8Array([0x25, 0x50]))).toBe(false);
  });

  it('inspects unencrypted, user-encrypted, owner-only, and invalid PDFs', async () => {
    const plain = buildMinimalPdf();
    const aes256 = await createEncryptedPdf('segredo123', 'dono456', 256);
    const aes128 = await createEncryptedPdf('teste@2026', 'dono456', 128, [
      '--use-aes=y',
    ]);
    const rc4 = await createEncryptedPdf(
      'minha senha! #',
      'dono456',
      128,
      ['--use-aes=n'],
      ['--allow-weak-crypto'],
    );
    const ownerOnly = await createEncryptedPdf('', 'restrito', 256, [
      '--print=none',
    ]);
    const garbage = new TextEncoder().encode('texto qualquer sem pdf');
    const corrupted = new TextEncoder().encode('%PDF-1.4\ncorrupted-bytes');

    expect(await inspectPdf(plain)).toEqual({ status: 'unencrypted' });
    expect(await inspectPdf(aes256)).toEqual({
      status: 'encrypted',
      needsUserPassword: true,
    });
    expect(await inspectPdf(aes128)).toEqual({
      status: 'encrypted',
      needsUserPassword: true,
    });
    expect(await inspectPdf(rc4)).toEqual({
      status: 'encrypted',
      needsUserPassword: true,
    });
    expect(await inspectPdf(ownerOnly)).toEqual({
      status: 'encrypted',
      needsUserPassword: false,
    });

    const invalidGarbage = await inspectPdf(garbage);
    expect(invalidGarbage.status).toBe('invalid');

    const invalidCorrupted = await inspectPdf(corrupted);
    expect(invalidCorrupted.status).toBe('invalid');
  });

  it('decrypts AES-256, AES-128, RC4-128 (with hyphen/spaces), and owner-only PDFs', async () => {
    const aes256 = await createEncryptedPdf('segredo123', 'dono456', 256);
    const aes128 = await createEncryptedPdf('teste@2026', 'dono456', 128, [
      '--use-aes=y',
    ]);
    const rc4 = await createEncryptedPdf(
      'minha senha! #',
      'dono456',
      128,
      ['--use-aes=n'],
      ['--allow-weak-crypto'],
    );
    const ownerOnly = await createEncryptedPdf('', 'restrito', 256, [
      '--print=none',
    ]);

    const unlocked256 = await decryptPdf(aes256, 'segredo123');
    expect(hasPdfHeader(unlocked256)).toBe(true);
    expect(await inspectPdf(unlocked256)).toEqual({ status: 'unencrypted' });

    const unlocked128 = await decryptPdf(aes128, 'teste@2026');
    expect(await inspectPdf(unlocked128)).toEqual({ status: 'unencrypted' });

    const unlockedRc4 = await decryptPdf(rc4, 'minha senha! #');
    expect(await inspectPdf(unlockedRc4)).toEqual({ status: 'unencrypted' });

    const unlockedOwner = await decryptPdf(ownerOnly, '');
    expect(await inspectPdf(unlockedOwner)).toEqual({ status: 'unencrypted' });
  });

  it('throws WRONG_PASSWORD when password is incorrect and allows retry', async () => {
    const aes256 = await createEncryptedPdf('correta', 'dono', 256);

    await expect(decryptPdf(aes256, 'errada')).rejects.toSatisfy((err) => {
      return err instanceof PdfEngineError && err.code === 'WRONG_PASSWORD';
    });

    const unlocked = await decryptPdf(aes256, 'correta');
    expect(await inspectPdf(unlocked)).toEqual({ status: 'unencrypted' });
  });

  it('builds output filenames with -sem-senha.pdf suffix', () => {
    expect(buildUnlockedFilename('fatura.pdf')).toBe('fatura-sem-senha.pdf');
    expect(buildUnlockedFilename('DOC.PDF')).toBe('DOC-sem-senha.pdf');
    expect(buildUnlockedFilename('sem-extensao')).toBe(
      'sem-extensao-sem-senha.pdf',
    );
  });
});
