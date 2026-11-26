import './style.css';
import { decryptPdfFile, inspectPdfFile } from './pdf/pdfClient';
import { buildUnlockedFilename } from './pdf/qpdfEngine';
import { PdfEngineError } from './pdf/types';

type AppState =
  | { phase: 'idle'; errorMessage?: string }
  | { phase: 'inspecting'; file: File }
  | { phase: 'needs-password'; file: File; bytes: Uint8Array; errorMessage?: string }
  | { phase: 'owner-only'; file: File; bytes: Uint8Array; errorMessage?: string }
  | { phase: 'unencrypted'; file: File }
  | { phase: 'decrypting'; file: File; bytes: Uint8Array; fromOwnerOnly: boolean }
  | {
      phase: 'success';
      file: File;
      outputFilename: string;
      outputUrl: string;
      outputSize: number;
    };

const dropzoneArea = document.getElementById('dropzone-area') as HTMLDivElement;
const dropzone = document.getElementById('dropzone') as HTMLLabelElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const filePill = document.getElementById('file-pill') as HTMLDivElement;
const fileNameEl = document.getElementById('file-name') as HTMLSpanElement;
const fileSizeEl = document.getElementById('file-size') as HTMLSpanElement;
const changeFileBtn = document.getElementById('change-file-btn') as HTMLButtonElement;
const errorAlert = document.getElementById('error-alert') as HTMLDivElement;
const errorText = document.getElementById('error-text') as HTMLSpanElement;
const inspectingPanel = document.getElementById('inspecting-panel') as HTMLDivElement;
const passwordForm = document.getElementById('password-form') as HTMLFormElement;
const passwordInput = document.getElementById('pdf-password') as HTMLInputElement;
const togglePasswordBtn = document.getElementById('toggle-password-btn') as HTMLButtonElement;
const eyeOpenIcon = document.getElementById('eye-open-icon') as unknown as SVGElement;
const eyeClosedIcon = document.getElementById('eye-closed-icon') as unknown as SVGElement;
const unlockBtn = document.getElementById('unlock-btn') as HTMLButtonElement;
const unlockSpinner = document.getElementById('unlock-spinner') as HTMLSpanElement;
const unlockBtnLabel = document.getElementById('unlock-btn-label') as HTMLSpanElement;
const ownerOnlyPanel = document.getElementById('owner-only-panel') as HTMLDivElement;
const ownerUnlockBtn = document.getElementById('owner-unlock-btn') as HTMLButtonElement;
const ownerUnlockSpinner = document.getElementById('owner-unlock-spinner') as HTMLSpanElement;
const ownerUnlockLabel = document.getElementById('owner-unlock-label') as HTMLSpanElement;
const unencryptedPanel = document.getElementById('unencrypted-panel') as HTMLDivElement;
const unencryptedResetBtn = document.getElementById('unencrypted-reset-btn') as HTMLButtonElement;
const successPanel = document.getElementById('success-panel') as HTMLDivElement;
const outputMeta = document.getElementById('output-meta') as HTMLSpanElement;
const downloadLink = document.getElementById('download-link') as HTMLAnchorElement;
const anotherFileBtn = document.getElementById('another-file-btn') as HTMLButtonElement;

let state: AppState = { phase: 'idle' };
let activeObjectUrl: string | null = null;
let selectionToken = 0;

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1).replace('.', ',')} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2).replace('.', ',')} MB`;
}

function revokeActiveUrl(): void {
  if (activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl);
    activeObjectUrl = null;
  }
}

function resetPasswordVisibility(): void {
  passwordInput.type = 'password';
  togglePasswordBtn.setAttribute('aria-pressed', 'false');
  togglePasswordBtn.setAttribute('aria-label', 'Mostrar senha');
  eyeOpenIcon.removeAttribute('hidden');
  eyeClosedIcon.setAttribute('hidden', '');
}

function triggerDownload(url: string, filename: string): void {
  const tempLink = document.createElement('a');
  tempLink.href = url;
  tempLink.download = filename;
  tempLink.style.display = 'none';
  document.body.appendChild(tempLink);
  tempLink.click();
  tempLink.remove();
}

function setError(message?: string): void {
  if (message) {
    errorText.textContent = message;
    errorAlert.hidden = false;
  } else {
    errorText.textContent = '';
    errorAlert.hidden = true;
  }
}

function render(): void {
  const current = state;

  dropzoneArea.hidden = current.phase !== 'idle';
  filePill.hidden = current.phase === 'idle';
  inspectingPanel.hidden = current.phase !== 'inspecting';

  const showPasswordForm =
    current.phase === 'needs-password' ||
    (current.phase === 'decrypting' && !current.fromOwnerOnly);
  passwordForm.hidden = !showPasswordForm;

  const showOwnerPanel =
    current.phase === 'owner-only' ||
    (current.phase === 'decrypting' && current.fromOwnerOnly);
  ownerOnlyPanel.hidden = !showOwnerPanel;

  unencryptedPanel.hidden = current.phase !== 'unencrypted';
  successPanel.hidden = current.phase !== 'success';

  if (current.phase !== 'idle') {
    fileNameEl.textContent = current.file.name;
    fileNameEl.title = current.file.name;
    fileSizeEl.textContent = formatBytes(current.file.size);
  }

  const isBusy =
    current.phase === 'inspecting' || current.phase === 'decrypting';
  changeFileBtn.disabled = isBusy;

  if (
    current.phase === 'idle' ||
    current.phase === 'needs-password' ||
    current.phase === 'owner-only'
  ) {
    setError(current.errorMessage);
  } else {
    setError(undefined);
  }

  const isDecryptingPassword =
    current.phase === 'decrypting' && !current.fromOwnerOnly;
  passwordInput.disabled = isDecryptingPassword;
  togglePasswordBtn.disabled = isDecryptingPassword;
  unlockBtn.disabled = isDecryptingPassword;
  unlockSpinner.hidden = !isDecryptingPassword;
  unlockBtnLabel.textContent = isDecryptingPassword
    ? 'Removendo senha...'
    : 'Remover senha';

  const isDecryptingOwner =
    current.phase === 'decrypting' && current.fromOwnerOnly;
  ownerUnlockBtn.disabled = isDecryptingOwner;
  ownerUnlockSpinner.hidden = !isDecryptingOwner;
  ownerUnlockLabel.textContent = isDecryptingOwner
    ? 'Removendo proteção...'
    : 'Remover proteção';

  if (current.phase === 'success') {
    outputMeta.textContent = `${current.outputFilename} • ${formatBytes(current.outputSize)}`;
    downloadLink.href = current.outputUrl;
    downloadLink.download = current.outputFilename;
  } else {
    downloadLink.removeAttribute('href');
    downloadLink.removeAttribute('download');
  }
}

function resetToIdle(errorMessage?: string): void {
  selectionToken++;
  revokeActiveUrl();
  fileInput.value = '';
  passwordInput.value = '';
  resetPasswordVisibility();
  state = { phase: 'idle', errorMessage };
  render();
}

function isLikelyPdfFile(file: File): boolean {
  return (
    file.type === 'application/pdf' ||
    file.name.toLowerCase().endsWith('.pdf')
  );
}

async function handleSelectedFile(file: File): Promise<void> {
  if (!isLikelyPdfFile(file)) {
    resetToIdle('Selecione um arquivo PDF válido.');
    return;
  }

  const currentToken = ++selectionToken;
  revokeActiveUrl();
  passwordInput.value = '';
  resetPasswordVisibility();
  state = { phase: 'inspecting', file };
  render();

  try {
    const buffer = await file.arrayBuffer();
    if (currentToken !== selectionToken) {
      return;
    }

    const bytes = new Uint8Array(buffer);
    const inspection = await inspectPdfFile(bytes);
    if (currentToken !== selectionToken) {
      return;
    }

    if (inspection.status === 'invalid') {
      resetToIdle(inspection.message);
      return;
    }

    if (inspection.status === 'unencrypted') {
      state = { phase: 'unencrypted', file };
      render();
      return;
    }

    if (inspection.needsUserPassword) {
      state = { phase: 'needs-password', file, bytes };
      render();
      passwordInput.focus();
      return;
    }

    state = { phase: 'owner-only', file, bytes };
    render();
  } catch (err) {
    if (currentToken !== selectionToken) {
      return;
    }
    const message =
      err instanceof PdfEngineError
        ? err.message
        : 'Não foi possível analisar este PDF.';
    resetToIdle(message);
  }
}

async function performDecrypt(
  file: File,
  bytes: Uint8Array,
  password: string,
  fromOwnerOnly: boolean,
): Promise<void> {
  const currentToken = selectionToken;
  state = { phase: 'decrypting', file, bytes, fromOwnerOnly };
  render();

  try {
    const unlockedBytes = await decryptPdfFile(bytes, password);
    if (currentToken !== selectionToken) {
      return;
    }

    const outputFilename = buildUnlockedFilename(file.name);
    const blobBytes = new Uint8Array(unlockedBytes);
    const blob = new Blob([blobBytes], { type: 'application/pdf' });
    const outputUrl = URL.createObjectURL(blob);

    revokeActiveUrl();
    activeObjectUrl = outputUrl;
    passwordInput.value = '';
    resetPasswordVisibility();

    state = {
      phase: 'success',
      file,
      outputFilename,
      outputUrl,
      outputSize: unlockedBytes.byteLength,
    };
    render();
    triggerDownload(outputUrl, outputFilename);
  } catch (err) {
    if (currentToken !== selectionToken) {
      return;
    }

    const message =
      err instanceof PdfEngineError
        ? err.message
        : 'Não foi possível remover a senha deste PDF.';

    if (fromOwnerOnly) {
      state = { phase: 'owner-only', file, bytes, errorMessage: message };
      render();
      return;
    }

    state = { phase: 'needs-password', file, bytes, errorMessage: message };
    render();
    passwordInput.focus();
    passwordInput.select();
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) {
    void handleSelectedFile(file);
  }
});

dropzone.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    fileInput.click();
  }
});

dropzone.addEventListener('dragenter', (event) => {
  event.preventDefault();
  dropzone.classList.add('is-dragover');
});

dropzone.addEventListener('dragover', (event) => {
  event.preventDefault();
  dropzone.classList.add('is-dragover');
});

dropzone.addEventListener('dragleave', (event) => {
  if (event.relatedTarget && dropzone.contains(event.relatedTarget as Node)) {
    return;
  }
  dropzone.classList.remove('is-dragover');
});

dropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropzone.classList.remove('is-dragover');
  const file = event.dataTransfer?.files?.[0];
  if (file) {
    void handleSelectedFile(file);
  }
});

window.addEventListener('dragover', (event) => {
  event.preventDefault();
});

window.addEventListener('drop', (event) => {
  event.preventDefault();
});

togglePasswordBtn.addEventListener('click', () => {
  const showing = passwordInput.type === 'text';
  if (showing) {
    passwordInput.type = 'password';
    togglePasswordBtn.setAttribute('aria-pressed', 'false');
    togglePasswordBtn.setAttribute('aria-label', 'Mostrar senha');
    eyeOpenIcon.removeAttribute('hidden');
    eyeClosedIcon.setAttribute('hidden', '');
  } else {
    passwordInput.type = 'text';
    togglePasswordBtn.setAttribute('aria-pressed', 'true');
    togglePasswordBtn.setAttribute('aria-label', 'Ocultar senha');
    eyeOpenIcon.setAttribute('hidden', '');
    eyeClosedIcon.removeAttribute('hidden');
  }
  passwordInput.focus();
});

passwordForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (state.phase !== 'needs-password') {
    return;
  }

  const password = passwordInput.value;
  if (!password) {
    state = {
      ...state,
      errorMessage: 'Digite a senha atual do PDF.',
    };
    render();
    passwordInput.focus();
    return;
  }

  void performDecrypt(state.file, state.bytes, password, false);
});

ownerUnlockBtn.addEventListener('click', () => {
  if (state.phase !== 'owner-only') {
    return;
  }
  void performDecrypt(state.file, state.bytes, '', true);
});

changeFileBtn.addEventListener('click', () => {
  resetToIdle();
});

unencryptedResetBtn.addEventListener('click', () => {
  resetToIdle();
});

anotherFileBtn.addEventListener('click', () => {
  resetToIdle();
});

window.addEventListener('beforeunload', () => {
  revokeActiveUrl();
});

render();
