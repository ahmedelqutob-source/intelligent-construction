import type { KBDocument, KBFolder, PlatformState } from '../types/pmo.ts';
import {
  formatDateTimeInTimeZone,
  getShortTimeZoneLabel,
  resolveEffectiveTimeZone,
} from './timeZone.ts';

// Minimal TypeScript types for the browser File System Access API (Chrome / Edge)
export interface BrowserFileWritable {
  write: (data: Blob | BufferSource | string) => Promise<void>;
  close: () => Promise<void>;
}

export interface BrowserFileHandle {
  kind: 'file';
  name: string;
  createWritable: () => Promise<BrowserFileWritable>;
}

export interface BrowserDirectoryHandle {
  kind: 'directory';
  name: string;
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<BrowserDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<BrowserFileHandle>;
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

const IDB_NAME = 'pmo-local-kb-sync-db-v1';
const IDB_STORE = 'directory-handles';

export function isBrowserFolderSyncSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

export function isRunningInCrossOriginIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.self === window.top) return false;
    const topOrigin = window.top?.location?.origin;
    return !topOrigin || topOrigin !== window.location.origin;
  } catch {
    return true;
  }
}

export function isCrossOriginPickerError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err || '').toLowerCase();
  const name = err instanceof Error ? err.name : '';
  return (
    msg.includes('cross origin') ||
    msg.includes('cross-origin') ||
    msg.includes('sub frame') ||
    msg.includes('subframe') ||
    (name === 'SecurityError' && msg.includes('file picker'))
  );
}

export function buildStandaloneKbSyncUrl(): string {
  if (typeof window === 'undefined') return '/?portal=admin&section=knowledge&kbTab=sync';
  const url = new URL(window.location.href);
  url.searchParams.set('portal', 'admin');
  url.searchParams.set('section', 'knowledge');
  url.searchParams.set('kbTab', 'sync');
  return url.toString();
}

export async function pickLocalDirectory(): Promise<BrowserDirectoryHandle> {
  if (isRunningInCrossOriginIframe()) {
    throw new Error(
      'Chrome and Edge only allow linking a local folder when the app is open in its own full browser tab (not inside a preview window).'
    );
  }
  const picker = (window as unknown as {
    showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<BrowserDirectoryHandle>;
  }).showDirectoryPicker;
  if (typeof picker !== 'function') {
    throw new Error('Your browser does not support direct local folder linking. Use Google Chrome or Microsoft Edge, or use the Download Full KB (.zip) button.');
  }
  return picker({ id: 'pmo-local-kb', mode: 'readwrite' });
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local handle store'));
  });
}

export async function saveDirectoryHandle(projectKey: string, handle: BrowserDirectoryHandle): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(handle, projectKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal if IndexedDB is blocked in private mode
  }
}

export async function loadDirectoryHandle(projectKey: string): Promise<BrowserDirectoryHandle | null> {
  try {
    const db = await openHandleDb();
    const result = await new Promise<BrowserDirectoryHandle | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(projectKey);
      req.onsuccess = () => resolve((req.result as BrowserDirectoryHandle | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return result;
  } catch {
    return null;
  }
}

export async function removeDirectoryHandle(projectKey: string): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(projectKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore cleanup errors
  }
}

export async function verifyDirectoryPermission(
  handle: BrowserDirectoryHandle,
  requestIfPrompt: boolean
): Promise<boolean> {
  if (typeof handle.queryPermission === 'function') {
    const current = await handle.queryPermission({ mode: 'readwrite' });
    if (current === 'granted') return true;
    if (!requestIfPrompt) return false;
  }
  if (requestIfPrompt && typeof handle.requestPermission === 'function') {
    const next = await handle.requestPermission({ mode: 'readwrite' });
    return next === 'granted';
  }
  return true;
}

function sanitizeFileSegment(raw: string, maxLen = 76): string {
  const cleaned = String(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.\s]+|[_.\s]+$/g, '')
    .slice(0, maxLen);
  return cleaned || 'item';
}

export function formatClientKbFolderName(folder: Pick<KBFolder, 'number' | 'name'>): string {
  return `${folder.number}_${sanitizeFileSegment(folder.name.replace(/&/g, 'and'), 48)}`;
}

function escapeCsvCell(val: string | undefined | null): string {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildCsvIndex(docs: KBDocument[]): string {
  const header = [
    'ID',
    'FolderNumber',
    'FolderName',
    'Title',
    'Revision',
    'Status',
    'Discipline',
    'Contractor',
    'Area',
    'Date',
    'SourceChannel',
    'FileName',
    'ApprovedBy',
    'ApprovedAt',
  ].join(',');

  const rows = docs.map((d) =>
    [
      d.id,
      d.folderNumber,
      d.folderName,
      d.title,
      d.revision,
      d.status,
      d.discipline,
      d.contractor,
      d.area,
      d.date,
      d.sourceChannel,
      d.fileName || '',
      d.approvedBy || '',
      d.approvedAt || '',
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  return [header, ...rows].join('\r\n') + '\r\n';
}

function buildDocMarkdown(doc: KBDocument, projectName: string, projectCode: string): string {
  const lines = [
    `# ${doc.title}`,
    '',
    `- **Document ID:** ${doc.id}`,
    `- **Project:** ${projectName} (${projectCode})`,
    `- **KB Folder:** ${doc.folderNumber} — ${doc.folderName}`,
    `- **Revision:** ${doc.revision}`,
    `- **Status:** ${doc.status}`,
    `- **Discipline:** ${doc.discipline}`,
    `- **Contractor:** ${doc.contractor}`,
    `- **Area:** ${doc.area}`,
    `- **Date:** ${doc.date}`,
    `- **Source Channel:** ${doc.sourceChannel}`,
  ];
  if (doc.fileName) lines.push(`- **Original File:** ${doc.fileName}`);
  if (doc.approvedBy) lines.push(`- **Approved By:** ${doc.approvedBy} (${doc.approvedAt || doc.date})`);
  if (doc.rejectedBy) lines.push(`- **Rejected By:** ${doc.rejectedBy} (${doc.rejectedAt || doc.date})`);
  if (doc.reviewNote) lines.push(`- **Review Note:** ${doc.reviewNote}`);
  if (doc.metadataSummary) lines.push('', '## Metadata Summary', '', doc.metadataSummary);
  if (doc.excerpt) lines.push('', '## Summary & Excerpt', '', doc.excerpt);
  if (doc.textPreview) lines.push('', '## Extracted Preview', '', doc.textPreview);
  return lines.join('\n') + '\n';
}

function guessExtFromMime(mimeType?: string): string {
  if (!mimeType) return '.bin';
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'audio/ogg': '.ogg',
    'audio/mpeg': '.mp3',
    'text/plain': '.txt',
    'text/csv': '.csv',
  };
  return map[clean] || '.bin';
}

function buildSafeBinaryName(docId: string, fileName?: string, mimeType?: string): string {
  const safeId = sanitizeFileSegment(docId, 40);
  if (fileName) {
    const dotIdx = fileName.lastIndexOf('.');
    const ext = dotIdx > 0 ? fileName.slice(dotIdx).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12) : '';
    const base = sanitizeFileSegment(dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName, 70);
    return `${safeId}_${base}${ext || guessExtFromMime(mimeType)}`;
  }
  return `${safeId}${guessExtFromMime(mimeType)}`;
}

async function writeToDirectory(
  dirHandle: BrowserDirectoryHandle,
  fileName: string,
  data: Blob | string
): Promise<void> {
  const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(data);
  await writable.close();
}

export function computeDocVersionHash(doc: KBDocument): string {
  return [
    doc.id,
    doc.folderNumber,
    doc.title,
    doc.revision,
    doc.status,
    doc.fileUrl || '',
    doc.fileName || '',
    doc.approvedBy || '',
    doc.approvedAt || '',
    doc.rejectedBy || '',
    doc.reviewNote || '',
    doc.excerpt.slice(0, 120),
  ].join('|');
}

export async function syncStateToBrowserDirectory(params: {
  rootHandle: BrowserDirectoryHandle;
  state: PlatformState;
  includeCompanionNotes: boolean;
  skipDuplicates: boolean;
  syncedHashes: Map<string, string>;
  forceFullResync?: boolean;
  onProgress?: (text: string, percent?: number) => void;
}): Promise<{
  docCount: number;
  binaryCount: number;
  writtenFiles: number;
  skippedUnchanged: number;
}> {
  const {
    rootHandle,
    state,
    includeCompanionNotes,
    skipDuplicates,
    syncedHashes,
    forceFullResync,
    onProgress,
  } = params;

  onProgress?.('Preparing 22-folder Knowledge Base structure...', 6);
  const projectDirName = sanitizeFileSegment(state.projectCode || state.projectName || 'PMO-Project-KB', 60);
  const projectDir = await rootHandle.getDirectoryHandle(projectDirName, { create: true });

  // Ensure all 22 numbered folders exist
  const folderHandles = new Map<string, BrowserDirectoryHandle>();
  for (const folder of state.kbFolders) {
    const dirName = formatClientKbFolderName(folder);
    const handle = await projectDir.getDirectoryHandle(dirName, { create: true });
    folderHandles.set(folder.number, handle);
  }

  const docs = state.kbDocuments.filter((d) =>
    skipDuplicates ? !d.isDuplicate && d.status !== 'Duplicate' : true
  );

  let writtenFiles = 0;
  let binaryCount = 0;
  let skippedUnchanged = 0;
  const mirroredMediaUrls = new Set<string>();

  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i];
    const hash = `${computeDocVersionHash(doc)}|notes:${includeCompanionNotes}`;
    const folderHandle =
      folderHandles.get(doc.folderNumber) ||
      (await projectDir.getDirectoryHandle(
        formatClientKbFolderName({ number: doc.folderNumber, name: doc.folderName || 'Documents' }),
        { create: true }
      ));

    const hasApiMedia = Boolean(doc.fileUrl && doc.fileUrl.startsWith('/api/media/'));
    if (hasApiMedia && doc.fileUrl) {
      binaryCount += 1;
      mirroredMediaUrls.add(doc.fileUrl);
    }

    if (!forceFullResync && syncedHashes.get(doc.id) === hash) {
      skippedUnchanged += 1;
      continue;
    }

    const pct = Math.min(92, Math.max(10, Math.round(10 + ((i + 1) / Math.max(1, docs.length)) * 82)));
    onProgress?.(`Syncing ${i + 1} of ${docs.length}: ${doc.title}`, pct);

    let wroteBinary = false;
    if (hasApiMedia && doc.fileUrl) {
      try {
        const res = await fetch(doc.fileUrl);
        if (res.ok) {
          const blob = await res.blob();
          const binName = buildSafeBinaryName(doc.id, doc.fileName, doc.fileMimeType || blob.type);
          await writeToDirectory(folderHandle, binName, blob);
          writtenFiles += 1;
          wroteBinary = true;
        }
      } catch {
        // Fallback to writing Markdown companion note if binary fetch fails
      }
    }

    if (includeCompanionNotes || !wroteBinary) {
      const mdName = `${sanitizeFileSegment(doc.id, 40)}_${sanitizeFileSegment(doc.title, 68)}.md`;
      await writeToDirectory(folderHandle, mdName, buildDocMarkdown(doc, state.projectName, state.projectCode));
      writtenFiles += 1;
    }

    syncedHashes.set(doc.id, hash);
  }

  // Also mirror any siteEvidence photos/videos not directly referenced by kbDocuments.fileUrl
  for (const ev of state.siteEvidence) {
    const targetHandle = folderHandles.get(ev.isBaselineCapture ? '21' : '22') || folderHandles.get('21');
    if (!targetHandle) continue;
    for (const mediaUrl of [ev.imageUrl, ev.videoUrl]) {
      if (!mediaUrl || !mediaUrl.startsWith('/api/media/') || mirroredMediaUrls.has(mediaUrl)) continue;
      mirroredMediaUrls.add(mediaUrl);
      binaryCount += 1;
      const evKey = `ev:${ev.id}:${mediaUrl}`;
      if (!forceFullResync && syncedHashes.get(evKey) === mediaUrl) continue;
      try {
        const res = await fetch(mediaUrl);
        if (res.ok) {
          const blob = await res.blob();
          const binName = buildSafeBinaryName(ev.kbRef || ev.id, ev.title, blob.type);
          await writeToDirectory(targetHandle, binName, blob);
          writtenFiles += 1;
          syncedHashes.set(evKey, mediaUrl);
        }
      } catch {
        // Skip unreachable transient media
      }
    }
  }

  if (writtenFiles > 0 || forceFullResync) {
    onProgress?.('Updating KB-INDEX.csv & README.txt...', 96);
    await writeToDirectory(projectDir, 'KB-INDEX.csv', buildCsvIndex(docs));
    const activeTz = resolveEffectiveTimeZone(state);
    const now = new Date();
    const readme = [
      'PMO-Digital Twin — Browser-Linked Local Project Knowledge Base',
      '==============================================================',
      `Project:      ${state.projectName} (${state.projectCode})`,
      `Last Synced:  ${formatDateTimeInTimeZone(now, activeTz)} (${activeTz}, ${getShortTimeZoneLabel(now, activeTz)})`,
      `KB Records:   ${docs.length}`,
      `Binary Files: ${binaryCount}`,
      '',
      'All 22 numbered folders (01 through 22) stay automatically updated whenever new',
      'documents, site photos, emails, WhatsApp media, or meeting minutes are ingested.',
      '',
    ].join('\r\n');
    await writeToDirectory(projectDir, 'README.txt', readme);
  }

  return {
    docCount: docs.length,
    binaryCount,
    writtenFiles,
    skippedUnchanged,
  };
}
