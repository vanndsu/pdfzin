import {
  PdfEngineError,
  type PdfInspectionResult,
  type WorkerRequest,
  type WorkerResponse,
} from './types';

interface PendingRequest {
  resolve: (value: WorkerResponse) => void;
  reject: (reason: unknown) => void;
}

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function getWorker(): Worker {
  if (workerInstance) {
    return workerInstance;
  }

  const worker = new Worker(new URL('./pdfWorker.ts', import.meta.url), {
    type: 'module',
  });

  worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
    const response = event.data;
    const pending = pendingRequests.get(response.id);
    if (!pending) {
      return;
    }
    pendingRequests.delete(response.id);
    pending.resolve(response);
  };

  worker.onerror = (event: ErrorEvent) => {
    const error = new PdfEngineError(
      'DECRYPT_FAILED',
      'Falha ao iniciar o processador de PDF no navegador.',
      event.message,
    );
    for (const pending of pendingRequests.values()) {
      pending.reject(error);
    }
    pendingRequests.clear();
    worker.terminate();
    if (workerInstance === worker) {
      workerInstance = null;
    }
  };

  workerInstance = worker;
  return worker;
}

function sendRequest(request: WorkerRequest): Promise<WorkerResponse> {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    pendingRequests.set(request.id, { resolve, reject });
    // Transfer a copy so the caller keeps its original Uint8Array intact for retries.
    const copy = request.bytes.slice();
    worker.postMessage({ ...request, bytes: copy }, [copy.buffer]);
  });
}

export async function inspectPdfFile(
  bytes: Uint8Array,
): Promise<PdfInspectionResult> {
  const response = await sendRequest({
    id: nextRequestId++,
    type: 'inspect',
    bytes,
  });

  if (!response.ok) {
    throw new PdfEngineError(response.code, response.message, response.detail);
  }
  if (response.type !== 'inspect') {
    throw new PdfEngineError(
      'DECRYPT_FAILED',
      'Resposta inválida do processador de PDF.',
    );
  }
  return response.result;
}

export async function decryptPdfFile(
  bytes: Uint8Array,
  password: string,
): Promise<Uint8Array> {
  const response = await sendRequest({
    id: nextRequestId++,
    type: 'decrypt',
    bytes,
    password,
  });

  if (!response.ok) {
    throw new PdfEngineError(response.code, response.message, response.detail);
  }
  if (response.type !== 'decrypt') {
    throw new PdfEngineError(
      'DECRYPT_FAILED',
      'Resposta inválida do processador de PDF.',
    );
  }
  return response.bytes;
}
