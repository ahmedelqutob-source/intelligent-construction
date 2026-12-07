import { trackedFetch } from './operationProgress.ts';

export interface DownloadApiBinaryFileOptions {
  url: string;
  fallbackFileName: string;
  expectedMimeType?: string;
  /** Verify PK (0x50 0x4B) archive header for .xlsx and .zip files before saving */
  requireZipSignature?: boolean;
}

function sanitizeDownloadFileName(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[\r\n]/g, '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim();
  return cleaned || fallback;
}

function extractFileNameFromContentDisposition(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const basicMatch = header.match(/filename="?([^";]+)"?/i);
  return basicMatch?.[1] ? basicMatch[1].trim() : null;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = window.atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function looksLikeHtmlDocument(bytes: Uint8Array): boolean {
  const sampleLength = Math.min(bytes.length, 256);
  let text = '';
  for (let i = 0; i < sampleLength; i += 1) {
    text += String.fromCharCode(bytes[i]);
  }
  const trimmed = text.trimStart().toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<head') ||
    trimmed.startsWith('<body')
  );
}

function triggerBlobDownload(bytes: Uint8Array, mimeType: string, fileName: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType || 'application/octet-stream' });
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
}

/**
 * Downloads a binary file from an internal /api/* endpoint using an authenticated fetch()
 * and a same-origin Blob URL so reverse proxies / iframe navigation rules never intercept
 * the download and save an .html page instead of the actual file.
 */
export async function downloadApiBinaryFile(
  options: DownloadApiBinaryFileOptions
): Promise<{ fileName: string; byteLength: number }> {
  const { url, fallbackFileName, expectedMimeType, requireZipSignature } = options;

  const acceptHeader = expectedMimeType
    ? `${expectedMimeType}, application/octet-stream, application/json`
    : 'application/octet-stream, application/json, */*';

  const res = await trackedFetch(url, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: acceptHeader,
      'X-Requested-With': 'fetch',
    },
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  if (!res.ok) {
    if (contentType.includes('application/json')) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `Download failed (HTTP ${res.status}).`);
    }
    throw new Error(`Download failed (HTTP ${res.status}). Please refresh and try again.`);
  }

  if (contentType.includes('text/html')) {
    throw new Error('The server returned a web page instead of the file. Please refresh the page and try again.');
  }

  let bytes: Uint8Array;
  let mimeType = expectedMimeType || contentType.split(';')[0].trim() || 'application/octet-stream';
  let fileName = sanitizeDownloadFileName(
    extractFileNameFromContentDisposition(res.headers.get('content-disposition')) || fallbackFileName,
    fallbackFileName
  );

  if (contentType.includes('application/json')) {
    const payload = (await res.json()) as {
      base64?: string;
      fileName?: string;
      mimeType?: string;
      error?: string;
    };
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (!payload.base64) {
      throw new Error('Download response did not include file data.');
    }
    bytes = decodeBase64ToBytes(payload.base64);
    if (payload.fileName) {
      fileName = sanitizeDownloadFileName(payload.fileName, fallbackFileName);
    }
    if (payload.mimeType) {
      mimeType = payload.mimeType;
    }
  } else {
    const buffer = await res.arrayBuffer();
    bytes = new Uint8Array(buffer);
  }

  if (bytes.byteLength === 0) {
    throw new Error('Downloaded file was empty.');
  }

  if (looksLikeHtmlDocument(bytes)) {
    throw new Error('Received an HTML page instead of the requested file. Please refresh and try again.');
  }

  if (requireZipSignature && (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b)) {
    throw new Error('Downloaded file did not match the expected Excel/ZIP binary format.');
  }

  if (
    expectedMimeType === 'application/pdf' &&
    (bytes.byteLength < 5 ||
      bytes[0] !== 0x25 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x44 ||
      bytes[3] !== 0x46)
  ) {
    throw new Error('Downloaded file did not match the expected PDF document format.');
  }

  triggerBlobDownload(bytes, mimeType, fileName);
  return { fileName, byteLength: bytes.byteLength };
}
