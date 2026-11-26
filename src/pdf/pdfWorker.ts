import qpdfWasmAssetUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';
import { decryptPdf, inspectPdf } from './qpdfEngine';
import {
  PdfEngineError,
  type WorkerRequest,
  type WorkerResponse,
} from './types';

let cachedWasmBlobUrlPromise: Promise<string> | null = null;

/**
 * Fetches `qpdf.wasm` once per worker lifecycle and exposes a local `blob:` URL
 * so repeated QPDF instantiations never hit the network again.
 */
function getWasmUrl(): Promise<string> {
  if (!cachedWasmBlobUrlPromise) {
    cachedWasmBlobUrlPromise = fetch(qpdfWasmAssetUrl, {
      credentials: 'same-origin',
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Falha ao carregar qpdf.wasm (${response.status})`);
        }
        const buffer = await response.arrayBuffer();
        const blob = new Blob([buffer], { type: 'application/wasm' });
        return URL.createObjectURL(blob);
      })
      .catch(() => qpdfWasmAssetUrl);
  }
  return cachedWasmBlobUrlPromise;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;

  try {
    const wasmUrl = await getWasmUrl();

    if (req.type === 'inspect') {
      const result = await inspectPdf(req.bytes, { wasmUrl });
      const response: WorkerResponse = {
        id: req.id,
        ok: true,
        type: 'inspect',
        result,
      };
      self.postMessage(response);
      return;
    }

    const decryptedBytes = await decryptPdf(req.bytes, req.password, {
      wasmUrl,
    });
    const response: WorkerResponse = {
      id: req.id,
      ok: true,
      type: 'decrypt',
      bytes: decryptedBytes,
    };
    self.postMessage(response, { transfer: [decryptedBytes.buffer] });
  } catch (err) {
    if (err instanceof PdfEngineError) {
      const response: WorkerResponse = {
        id: req.id,
        ok: false,
        code: err.code,
        message: err.message,
        detail: err.detail,
      };
      self.postMessage(response);
      return;
    }

    const detail = err instanceof Error ? err.message : String(err);
    const response: WorkerResponse = {
      id: req.id,
      ok: false,
      code: 'DECRYPT_FAILED',
      message: 'Ocorreu um erro inesperado ao processar o PDF.',
      detail,
    };
    self.postMessage(response);
  }
};
