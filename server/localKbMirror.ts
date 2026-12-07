import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type {
  KBDocument,
  KBFolder,
  LocalKbMirrorRuntimeStatus,
  LocalKbMirrorSettings,
  PlatformState,
} from '../src/types/pmo.ts';

export interface MirrorStoredMedia {
  buffer: Buffer;
  mimeType: string;
  fileName?: string;
}

const RESERVED_ROOT_SEGMENTS = new Set(['.pmo-data', 'node_modules', 'src', 'server', '.git', 'dist']);

export function sanitizePathSegment(raw: string, maxLen = 80): string {
  const cleaned = String(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.\s]+|[_.\s]+$/g, '')
    .slice(0, maxLen);
  return cleaned || 'item';
}

export function sanitizeMirrorSubpath(raw: string, fallbackCode: string): string {
  const parts = String(raw || '')
    .split(/[\\/]+/)
    .map((p) => sanitizePathSegment(p, 60))
    .filter((p) => p && p !== '.' && p !== '..' && !RESERVED_ROOT_SEGMENTS.has(p.toLowerCase()));
  if (parts.length === 0) {
    return sanitizePathSegment(fallbackCode || 'PMO-Project-KB', 60);
  }
  return parts.slice(0, 3).join(path.sep);
}

export function formatKbFolderDirName(folder: Pick<KBFolder, 'number' | 'name'>): string {
  const slug = sanitizePathSegment(folder.name.replace(/&/g, 'and'), 48);
  return `${folder.number}_${slug}`;
}

function escapeCsvCell(val: string | undefined | null): string {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildKbIndexCsv(docs: KBDocument[]): string {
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
    'RejectedBy',
    'RejectedAt',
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
      d.rejectedBy || '',
      d.rejectedAt || '',
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [header, ...rows].join('\r\n') + '\r\n';
}

export function buildKbDocumentMarkdown(doc: KBDocument, projectName: string, projectCode: string): string {
  const lines: string[] = [
    `# ${doc.title}`,
    '',
    `- **Document ID:** ${doc.id}`,
    `- **Project:** ${projectName} (${projectCode})`,
    `- **KB Folder:** ${doc.folderNumber} — ${doc.folderName}`,
    `- **Revision:** ${doc.revision}`,
    `- **Status:** ${doc.status}`,
    `- **Classification:** ${doc.classification}`,
    `- **Discipline:** ${doc.discipline}`,
    `- **Contractor / Source Party:** ${doc.contractor}`,
    `- **Area / Zone:** ${doc.area}`,
    `- **Date:** ${doc.date}`,
    `- **Source Channel:** ${doc.sourceChannel}`,
  ];

  if (doc.fileName) {
    lines.push(`- **Original Attached File:** ${doc.fileName}`);
  }
  if (doc.approvedBy) {
    lines.push(`- **Approved By:** ${doc.approvedBy} (${doc.approvedAt || doc.date})`);
  }
  if (doc.rejectedBy) {
    lines.push(`- **Rejected By:** ${doc.rejectedBy} (${doc.rejectedAt || doc.date})`);
  }
  if (doc.reviewNote) {
    lines.push(`- **Review Note:** ${doc.reviewNote}`);
  }
  if (doc.metadataSummary) {
    lines.push('', '## Metadata Summary', '', doc.metadataSummary);
  }
  if (doc.excerpt) {
    lines.push('', '## Key Excerpt & Summary', '', doc.excerpt);
  }
  if (doc.textPreview) {
    lines.push('', '## Extracted Content Preview', '', doc.textPreview);
  }

  return lines.join('\n') + '\n';
}

export function buildMirrorReadme(state: PlatformState, syncedAt: string, docCount: number, binaryCount: number): string {
  return [
    `PMO-Digital Twin — Local Linked Project Knowledge Base`,
    `======================================================`,
    `Project Name: ${state.projectName}`,
    `Project Code: ${state.projectCode}`,
    `Last Synced:  ${syncedAt}`,
    `KB Records:   ${docCount}`,
    `Binary Files: ${binaryCount}`,
    ``,
    `Structure:`,
    `- Folders 01 through 22 mirror the exact 22-folder Project Knowledge Base.`,
    `- Original ingested files (PDFs, drawings, .xer schedules, BOQs, site photos/videos,`,
    `  email attachments, and WhatsApp media) are stored directly inside their assigned folder.`,
    `- KB-INDEX.csv contains the full searchable register you can open directly in Excel.`,
    ``,
  ].join('\r\n');
}

export function extractMediaIdFromUrl(url: string | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  const match = url.match(/^\/api\/media\/([a-zA-Z0-9_-]+)$/);
  return match ? match[1] : null;
}

function guessExtensionFromMime(mimeType?: string): string {
  if (!mimeType) return '.bin';
  const clean = mimeType.split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'audio/ogg': '.ogg',
    'audio/mpeg': '.mp3',
    'audio/wav': '.wav',
    'audio/webm': '.webm',
    'text/plain': '.txt',
    'text/csv': '.csv',
    'application/json': '.json',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  };
  return map[clean] || '.bin';
}

export function buildBinaryMirrorFileName(docId: string, originalFileName?: string, mimeType?: string): string {
  const safeId = sanitizePathSegment(docId, 40);
  if (originalFileName) {
    const ext = path.extname(originalFileName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
    const base = sanitizePathSegment(path.basename(originalFileName, path.extname(originalFileName)), 72);
    return `${safeId}_${base}${ext || guessExtensionFromMime(mimeType)}`;
  }
  return `${safeId}${guessExtensionFromMime(mimeType)}`;
}

export function buildMarkdownMirrorFileName(docId: string, title: string): string {
  const safeId = sanitizePathSegment(docId, 40);
  const safeTitle = sanitizePathSegment(title, 68);
  return `${safeId}_${safeTitle}.md`;
}

export function resolveAllowedMirrorRoot(appRootDir: string): {
  allowedRootDir: string;
  customRootConfigured: boolean;
} {
  const envRoot = (process.env.LOCAL_KB_ALLOWED_ROOT || '').trim();
  if (envRoot) {
    const resolved = path.resolve(envRoot);
    // Block obviously dangerous OS root directories
    const normalizedLower = resolved.toLowerCase();
    const isSystemRoot =
      resolved === path.parse(resolved).root ||
      normalizedLower === '/etc' ||
      normalizedLower === '/usr' ||
      normalizedLower === '/bin' ||
      normalizedLower === '/sbin' ||
      normalizedLower === '/var' ||
      normalizedLower === 'c:\\windows' ||
      normalizedLower === 'c:\\program files';
    if (!isSystemRoot) {
      return { allowedRootDir: resolved, customRootConfigured: true };
    }
  }
  return {
    allowedRootDir: path.resolve(appRootDir, 'local-kb-mirrors'),
    customRootConfigured: false,
  };
}

export function resolveProjectMirrorDir(
  appRootDir: string,
  settings: LocalKbMirrorSettings,
  projectCode: string
): {
  allowedRootDir: string;
  customRootConfigured: boolean;
  resolvedTargetDir: string;
  safeSubpath: string;
} {
  const { allowedRootDir, customRootConfigured } = resolveAllowedMirrorRoot(appRootDir);
  const safeSubpath = sanitizeMirrorSubpath(settings.folderSubpath, projectCode);
  const resolvedTargetDir = path.resolve(allowedRootDir, safeSubpath);

  if (
    resolvedTargetDir !== allowedRootDir &&
    !resolvedTargetDir.startsWith(allowedRootDir + path.sep)
  ) {
    throw new Error('Mirror target folder escapes the allowed local KB root directory.');
  }

  return { allowedRootDir, customRootConfigured, resolvedTargetDir, safeSubpath };
}

function writeFileConfined(baseDir: string, relativeParts: string[], content: Buffer | string): boolean {
  const resolved = path.resolve(baseDir, ...relativeParts);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Refused to write outside the confined local KB mirror directory.');
  }

  const parent = path.dirname(resolved);
  fs.mkdirSync(parent, { recursive: true });

  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  if (fs.existsSync(resolved)) {
    const stat = fs.statSync(resolved);
    if (stat.size === buf.length && typeof content !== 'string') {
      return false; // Binary already synced with matching byte size
    }
    if (typeof content === 'string' && stat.size === buf.length) {
      const existing = fs.readFileSync(resolved);
      if (existing.equals(buf)) return false;
    }
  }

  fs.writeFileSync(resolved, buf);
  return true;
}

export function getServerMirrorRuntimeStatus(params: {
  appRootDir: string;
  state: PlatformState;
  settings: LocalKbMirrorSettings;
  syncing: boolean;
}): LocalKbMirrorRuntimeStatus {
  const { appRootDir, state, settings, syncing } = params;
  const { allowedRootDir, customRootConfigured, resolvedTargetDir } = resolveProjectMirrorDir(
    appRootDir,
    settings,
    state.projectCode
  );
  return {
    platform: process.platform,
    allowedRootDir,
    customRootConfigured,
    resolvedTargetDir,
    directoryExists: fs.existsSync(resolvedTargetDir),
    syncing,
    settings,
  };
}

export function syncServerLocalKbMirror(params: {
  appRootDir: string;
  state: PlatformState;
  settings: LocalKbMirrorSettings;
  getMedia: (id: string) => MirrorStoredMedia | undefined;
  nowTimestamp: () => string;
}): {
  status: LocalKbMirrorRuntimeStatus;
  writtenCount: number;
  docCount: number;
  binaryCount: number;
} {
  const { appRootDir, state, settings, getMedia, nowTimestamp } = params;
  const { allowedRootDir, customRootConfigured, resolvedTargetDir, safeSubpath } = resolveProjectMirrorDir(
    appRootDir,
    settings,
    state.projectCode
  );
  settings.folderSubpath = safeSubpath;

  fs.mkdirSync(resolvedTargetDir, { recursive: true });

  const folderMap = new Map<string, string>();
  for (const folder of state.kbFolders) {
    const dirName = formatKbFolderDirName(folder);
    folderMap.set(folder.number, dirName);
    const fullFolder = path.resolve(resolvedTargetDir, dirName);
    if (fullFolder.startsWith(resolvedTargetDir + path.sep)) {
      fs.mkdirSync(fullFolder, { recursive: true });
    }
  }

  const docs = state.kbDocuments.filter((d) =>
    settings.skipDuplicates ? !d.isDuplicate && d.status !== 'Duplicate' : true
  );

  let writtenCount = 0;
  let binaryCount = 0;
  const mirroredMediaIds = new Set<string>();

  for (const doc of docs) {
    const folderDir =
      folderMap.get(doc.folderNumber) ||
      formatKbFolderDirName({ number: doc.folderNumber, name: doc.folderName || 'Documents' });

    const mediaId = extractMediaIdFromUrl(doc.fileUrl);
    let hasBinary = false;

    if (mediaId) {
      const media = getMedia(mediaId);
      if (media && media.buffer.length > 0) {
        hasBinary = true;
        binaryCount += 1;
        mirroredMediaIds.add(mediaId);
        const binName = buildBinaryMirrorFileName(doc.id, doc.fileName || media.fileName, doc.fileMimeType || media.mimeType);
        if (writeFileConfined(resolvedTargetDir, [folderDir, binName], media.buffer)) {
          writtenCount += 1;
        }
      }
    }

    if (settings.includeCompanionNotes || !hasBinary) {
      const mdName = buildMarkdownMirrorFileName(doc.id, doc.title);
      const mdContent = buildKbDocumentMarkdown(doc, state.projectName, state.projectCode);
      if (writeFileConfined(resolvedTargetDir, [folderDir, mdName], mdContent)) {
        writtenCount += 1;
      }
    }
  }

  // Ensure any ingested site photos/videos stored in siteEvidence are also mirrored in Folder 21/22
  for (const ev of state.siteEvidence) {
    const targetFolder =
      folderMap.get(ev.isBaselineCapture ? '21' : '22') ||
      folderMap.get('21') ||
      '21_Site_Photos_and_Visual_Progress';
    const mediaUrls = [
      { url: ev.imageUrl, suffix: 'photo' },
      { url: ev.videoUrl, suffix: 'video' },
    ];
    for (const item of mediaUrls) {
      const mediaId = extractMediaIdFromUrl(item.url);
      if (!mediaId || mirroredMediaIds.has(mediaId)) continue;
      const media = getMedia(mediaId);
      if (!media || media.buffer.length === 0) continue;
      mirroredMediaIds.add(mediaId);
      binaryCount += 1;
      const binName = buildBinaryMirrorFileName(
        ev.kbRef || ev.id,
        media.fileName || `${ev.title}_${item.suffix}`,
        media.mimeType
      );
      if (writeFileConfined(resolvedTargetDir, [targetFolder, binName], media.buffer)) {
        writtenCount += 1;
      }
    }
  }

  const syncedAt = nowTimestamp();
  const csvContent = buildKbIndexCsv(docs);
  if (writeFileConfined(resolvedTargetDir, ['KB-INDEX.csv'], csvContent)) {
    writtenCount += 1;
  }

  const readmeContent = buildMirrorReadme(state, syncedAt, docs.length, binaryCount);
  if (writeFileConfined(resolvedTargetDir, ['README.txt'], readmeContent)) {
    writtenCount += 1;
  }

  settings.lastSyncedAt = syncedAt;
  settings.lastSyncedDocCount = docs.length;
  settings.lastSyncedBinaryCount = binaryCount;
  settings.lastError = undefined;

  return {
    status: {
      platform: process.platform,
      allowedRootDir,
      customRootConfigured,
      resolvedTargetDir,
      directoryExists: fs.existsSync(resolvedTargetDir),
      syncing: false,
      settings,
    },
    writtenCount,
    docCount: docs.length,
    binaryCount,
  };
}

export function buildKbZipBuffer(params: {
  state: PlatformState;
  includeCompanionNotes: boolean;
  skipDuplicates: boolean;
  getMedia: (id: string) => MirrorStoredMedia | undefined;
  nowTimestamp: () => string;
}): { buffer: Buffer; fileName: string; docCount: number; binaryCount: number } {
  const { state, includeCompanionNotes, skipDuplicates, getMedia, nowTimestamp } = params;
  const zip = new AdmZip();

  const folderMap = new Map<string, string>();
  for (const folder of state.kbFolders) {
    const dirName = formatKbFolderDirName(folder);
    folderMap.set(folder.number, dirName);
    zip.addFile(`${dirName}/.keep`, Buffer.from('', 'utf8'));
  }

  const docs = state.kbDocuments.filter((d) =>
    skipDuplicates ? !d.isDuplicate && d.status !== 'Duplicate' : true
  );

  let binaryCount = 0;
  const addedMediaIds = new Set<string>();

  for (const doc of docs) {
    const folderDir =
      folderMap.get(doc.folderNumber) ||
      formatKbFolderDirName({ number: doc.folderNumber, name: doc.folderName || 'Documents' });

    const mediaId = extractMediaIdFromUrl(doc.fileUrl);
    let hasBinary = false;
    if (mediaId) {
      const media = getMedia(mediaId);
      if (media && media.buffer.length > 0) {
        hasBinary = true;
        binaryCount += 1;
        addedMediaIds.add(mediaId);
        const binName = buildBinaryMirrorFileName(doc.id, doc.fileName || media.fileName, doc.fileMimeType || media.mimeType);
        zip.addFile(`${folderDir}/${binName}`, media.buffer);
      }
    }

    if (includeCompanionNotes || !hasBinary) {
      const mdName = buildMarkdownMirrorFileName(doc.id, doc.title);
      const mdContent = buildKbDocumentMarkdown(doc, state.projectName, state.projectCode);
      zip.addFile(`${folderDir}/${mdName}`, Buffer.from(mdContent, 'utf8'));
    }
  }

  for (const ev of state.siteEvidence) {
    const targetFolder =
      folderMap.get(ev.isBaselineCapture ? '21' : '22') ||
      folderMap.get('21') ||
      '21_Site_Photos_and_Visual_Progress';
    for (const item of [
      { url: ev.imageUrl, suffix: 'photo' },
      { url: ev.videoUrl, suffix: 'video' },
    ]) {
      const mediaId = extractMediaIdFromUrl(item.url);
      if (!mediaId || addedMediaIds.has(mediaId)) continue;
      const media = getMedia(mediaId);
      if (!media || media.buffer.length === 0) continue;
      addedMediaIds.add(mediaId);
      binaryCount += 1;
      const binName = buildBinaryMirrorFileName(
        ev.kbRef || ev.id,
        media.fileName || `${ev.title}_${item.suffix}`,
        media.mimeType
      );
      zip.addFile(`${targetFolder}/${binName}`, media.buffer);
    }
  }

  const ts = nowTimestamp();
  zip.addFile('KB-INDEX.csv', Buffer.from(buildKbIndexCsv(docs), 'utf8'));
  zip.addFile('README.txt', Buffer.from(buildMirrorReadme(state, ts, docs.length, binaryCount), 'utf8'));

  const safeCode = sanitizePathSegment(state.projectCode || 'PMO-KB', 40);
  return {
    buffer: zip.toBuffer(),
    fileName: `${safeCode}_Local_KB.zip`,
    docCount: docs.length,
    binaryCount,
  };
}
