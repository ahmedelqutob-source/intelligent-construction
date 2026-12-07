import { useState, useMemo, useRef } from 'react';
import {
  Folder,
  Search,
  FileText,
  Upload,
  FolderInput,
  Paperclip,
  Download,
  Eye,
  CheckCircle2,
  AlertTriangle,
  MapPin,
  Sparkles,
  GitFork,
  XCircle,
  Flag,
  FolderSync,
  RefreshCw,
} from 'lucide-react';
import type {
  DocumentStatus,
  KBDocument,
  KBFolderNumber,
  LocalKbMirrorRuntimeStatus,
  PlatformState,
  SiteLocation,
} from '../types/pmo.ts';
import { ProjectZoningDashboard } from './ProjectZoningDashboard.tsx';
import { LocalKbSyncPanel } from './LocalKbSyncPanel.tsx';
import type { BrowserLocalKbSyncController } from '../hooks/useBrowserLocalKbSync.ts';
import { InlineProgressBar } from './OperationProgressBar.tsx';
import { finishOperation, startOperation, updateOperation } from '../utils/operationProgress.ts';
import { downloadApiBinaryFile } from '../utils/fileDownload.ts';

interface KnowledgeBaseViewProps {
  state: PlatformState;
  initialTab?: 'documents' | 'zoning' | 'sync';
  browserKbSync: BrowserLocalKbSyncController;
  serverKbMirrorStatus: LocalKbMirrorRuntimeStatus | null;
  onRefreshServerKbMirror: () => Promise<void>;
  onUpdateServerKbMirrorSettings: (payload: {
    serverMirrorEnabled?: boolean;
    folderSubpath?: string;
    includeCompanionNotes?: boolean;
    skipDuplicates?: boolean;
  }) => Promise<{ status: LocalKbMirrorRuntimeStatus; syncOutcome?: { writtenCount: number; docCount: number; binaryCount: number } | null }>;
  onTriggerServerKbMirrorSync: () => Promise<{
    status: LocalKbMirrorRuntimeStatus;
    writtenCount: number;
    docCount: number;
    binaryCount: number;
  }>;
  onUploadKBFile: (payload: {
    fileName: string;
    mimeType: string;
    dataUrl: string;
    relativePath?: string;
    folderNumber?: KBFolderNumber | '';
    discipline?: string;
    contractor?: string;
    area?: string;
  }) => Promise<KBDocument>;
  onAttachKBFile: (
    docId: string,
    payload: {
      fileName: string;
      mimeType: string;
      dataUrl: string;
      relativePath?: string;
    }
  ) => Promise<KBDocument>;
  onUpdateKBDocStatus?: (
    docId: string,
    payload: { status: DocumentStatus; note?: string }
  ) => Promise<void>;
  onCleanDuplicates?: (includeVisualAi?: boolean) => Promise<{
    duplicatesFound: number;
    cleanedEvidenceCount: number;
    cleanedKbCount: number;
  }>;
  onOpenZoningModal?: (mode: 'suggest' | 'manual' | 'excel', editingLocation?: SiteLocation | null) => void;
}

interface WebkitFileEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: WebkitFileEntry[]) => void, error?: (err: unknown) => void) => void;
  };
}

interface LocalFileItem {
  file: File;
  relativePath: string;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read local file "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function collectDroppedEntryFiles(entry: WebkitFileEntry, prefix = ''): Promise<LocalFileItem[]> {
  if (entry.isFile && entry.file) {
    return new Promise((resolve) => {
      entry.file!(
        (file) => {
          const rel = prefix ? `${prefix}/${file.name}` : file.name;
          resolve([{ file, relativePath: rel }]);
        },
        () => resolve([])
      );
    });
  }

  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const allEntries: WebkitFileEntry[] = [];
    const readBatch = (): Promise<void> =>
      new Promise((resolve) => {
        reader.readEntries(
          (batch) => {
            if (!batch || batch.length === 0) {
              resolve();
              return;
            }
            allEntries.push(...batch);
            readBatch().then(resolve);
          },
          () => resolve()
        );
      });

    await readBatch();
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const nested = await Promise.all(allEntries.map((child) => collectDroppedEntryFiles(child, nextPrefix)));
    return nested.flat();
  }

  return [];
}

async function extractDroppedFiles(dataTransfer: DataTransfer): Promise<LocalFileItem[]> {
  const items = Array.from(dataTransfer.items || []);
  const entries: WebkitFileEntry[] = [];
  for (const item of items) {
    if (typeof item.webkitGetAsEntry === 'function') {
      const entry = item.webkitGetAsEntry() as unknown as WebkitFileEntry | null;
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const collected = await Promise.all(entries.map((entry) => collectDroppedEntryFiles(entry)));
    const flat = collected.flat();
    if (flat.length > 0) return flat;
  }

  return Array.from(dataTransfer.files || []).map((file) => ({
    file,
    relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
  }));
}

export function KnowledgeBaseView({
  state,
  initialTab = 'documents',
  browserKbSync,
  serverKbMirrorStatus,
  onRefreshServerKbMirror,
  onUpdateServerKbMirrorSettings,
  onTriggerServerKbMirrorSync,
  onUploadKBFile,
  onAttachKBFile,
  onUpdateKBDocStatus,
  onCleanDuplicates,
  onOpenZoningModal,
}: KnowledgeBaseViewProps) {
  const [cleaningDuplicates, setCleaningDuplicates] = useState(false);
  const [selectedFolder, setSelectedFolder] = useState<'ALL' | KBFolderNumber>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | DocumentStatus>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDocId, setSelectedDocId] = useState<string>(state.kbDocuments[0]?.id ?? '');
  const [dismissedZoningBanner, setDismissedZoningBanner] = useState(false);
  const [kbViewTab, setKbViewTab] = useState<'documents' | 'zoning' | 'sync'>(initialTab);
  const [reviewNoteDraft, setReviewNoteDraft] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const kbDocsSignature = useMemo(
    () => state.kbDocuments.map((d) => `${d.id}:${d.area}:${d.fileUrl || ''}`).join('|'),
    [state.kbDocuments]
  );

  const designDocsCount = useMemo(
    () =>
      state.kbDocuments.filter(
        (d) => d.folderNumber === '02' || d.folderNumber === '03' || Boolean(d.fileName && /\.(dwg|dxf|rvt|ifc)$/i.test(d.fileName))
      ).length,
    [state.kbDocuments]
  );
  const scheduleDocsCount = useMemo(
    () =>
      state.kbDocuments.filter(
        (d) => d.folderNumber === '08' || Boolean(d.fileName && /\.xer$/i.test(d.fileName))
      ).length,
    [state.kbDocuments]
  );
  const zoningReady = designDocsCount > 0 && scheduleDocsCount > 0;

  // Local file & drag-and-drop state
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const folderPickerRef = useRef<HTMLInputElement | null>(null);
  const attachPickerRef = useRef<HTMLInputElement | null>(null);

  const [targetUploadFolder, setTargetUploadFolder] = useState<'AUTO' | KBFolderNumber>('AUTO');
  const [uploadDiscipline, setUploadDiscipline] = useState('Multi-Discipline');
  const [uploadContractor, setUploadContractor] = useState('Project Team / Local Upload');
  const [uploadArea, setUploadArea] = useState('Project-Wide');

  const [isMainDragOver, setIsMainDragOver] = useState(false);
  const [dragOverFolder, setDragOverFolder] = useState<KBFolderNumber | null>(null);
  const [isDossierDragOver, setIsDossierDragOver] = useState(false);

  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState<string | null>(null);
  const [uploadProgressPercent, setUploadProgressPercent] = useState<number | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [showInlinePreview, setShowInlinePreview] = useState(true);

  const folderCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const doc of state.kbDocuments) {
      counts[doc.folderNumber] = (counts[doc.folderNumber] || 0) + 1;
    }
    return counts;
  }, [state.kbDocuments]);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.kbDocuments.filter((doc) => {
      if (selectedFolder !== 'ALL' && doc.folderNumber !== selectedFolder) return false;
      if (statusFilter !== 'ALL' && doc.status !== statusFilter) return false;
      if (!q) return true;
      return (
        doc.title.toLowerCase().includes(q) ||
        doc.id.toLowerCase().includes(q) ||
        doc.classification.toLowerCase().includes(q) ||
        doc.discipline.toLowerCase().includes(q) ||
        doc.contractor.toLowerCase().includes(q) ||
        doc.area.toLowerCase().includes(q) ||
        (doc.fileName ?? '').toLowerCase().includes(q) ||
        (doc.localRelativePath ?? '').toLowerCase().includes(q)
      );
    });
  }, [state.kbDocuments, selectedFolder, statusFilter, searchQuery]);

  const selectedDoc =
    filteredDocs.find((d) => d.id === selectedDocId) ??
    state.kbDocuments.find((d) => d.id === selectedDocId) ??
    filteredDocs[0] ??
    null;

  const processLocalFileUploadBatch = async (
    items: LocalFileItem[],
    explicitFolder?: KBFolderNumber
  ) => {
    const validItems = items.filter(({ file }) => !file.name.startsWith('.'));
    if (validItems.length === 0) {
      setUploadFeedback({ type: 'error', message: 'No readable local files were detected in the selection.' });
      return;
    }

    const effectiveFolder: KBFolderNumber | '' =
      explicitFolder ??
      (targetUploadFolder !== 'AUTO'
        ? targetUploadFolder
        : selectedFolder !== 'ALL'
          ? selectedFolder
          : '');

    setUploadingFiles(true);
    setUploadFeedback(null);
    setUploadProgressPercent(4);
    const opId = startOperation(
      validItems.length > 1
        ? `Uploading ${validItems.length} files to Knowledge Base...`
        : `Uploading ${validItems[0].file.name} to Knowledge Base...`,
      { percent: 4, group: 'kb-upload' }
    );

    const linkedDocs: KBDocument[] = [];
    const skippedDuplicateNames: string[] = [];
    const errors: string[] = [];

    try {
      for (let i = 0; i < validItems.length; i++) {
        const { file, relativePath } = validItems[i];
        const stepStartPct = Math.min(94, Math.max(6, Math.round((i / validItems.length) * 90) + 6));
        const msg = `Uploading file ${i + 1} of ${validItems.length}: ${file.name}`;
        setUploadProgressText(msg);
        setUploadProgressPercent(stepStartPct);
        updateOperation(opId, { detail: msg, percent: stepStartPct });

        if (file.size > 24 * 1024 * 1024) {
          errors.push(`${file.name} exceeds 24 MB limit`);
          continue;
        }

        try {
          const dataUrl = await readFileAsDataUrl(file);
          const doc = (await onUploadKBFile({
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            dataUrl,
            relativePath,
            folderNumber: effectiveFolder,
            discipline: uploadDiscipline.trim() || 'Multi-Discipline',
            contractor: uploadContractor.trim() || 'Project Team / Local Upload',
            area: uploadArea.trim() || 'Project-Wide',
          })) as KBDocument & { _duplicateSkipped?: boolean; _duplicateMessage?: string };
          if (doc._duplicateSkipped) {
            skippedDuplicateNames.push(file.name);
          } else {
            linkedDocs.push(doc);
          }
          const donePct = Math.min(98, Math.round(((i + 1) / validItems.length) * 96));
          setUploadProgressPercent(donePct);
          updateOperation(opId, { detail: msg, percent: donePct });
        } catch (err) {
          errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Upload failed'}`);
        }
      }
    } finally {
      finishOperation(opId);
      setUploadingFiles(false);
      setUploadProgressText(null);
      setUploadProgressPercent(null);
    }

    const duplicateSuffix =
      skippedDuplicateNames.length > 0
        ? ` Skipped ${skippedDuplicateNames.length} duplicate file${skippedDuplicateNames.length > 1 ? 's' : ''} already in Knowledge Base (${skippedDuplicateNames.slice(0, 3).join(', ')}${skippedDuplicateNames.length > 3 ? '…' : ''}).`
        : '';

    if (linkedDocs.length > 0) {
      setSelectedDocId(linkedDocs[0].id);
      if (explicitFolder) {
        setSelectedFolder(explicitFolder);
      }
      if (linkedDocs.some((d) => d.folderNumber === '02' || d.folderNumber === '03' || d.folderNumber === '08')) {
        setDismissedZoningBanner(false);
      }
      const foldersSummary = Array.from(new Set(linkedDocs.map((d) => `${d.folderNumber} ${d.folderName}`))).join(', ');
      setUploadFeedback({
        type: errors.length > 0 ? 'error' : 'success',
        message:
          `Linked ${linkedDocs.length} local file${linkedDocs.length > 1 ? 's' : ''} into ${foldersSummary}.` +
          duplicateSuffix +
          (errors.length > 0 ? ` Errors (${errors.length}): ${errors.join('; ')}` : ''),
      });
    } else if (skippedDuplicateNames.length > 0) {
      setUploadFeedback({
        type: errors.length > 0 ? 'error' : 'success',
        message:
          duplicateSuffix.trim() +
          (errors.length > 0 ? ` Errors (${errors.length}): ${errors.join('; ')}` : ''),
      });
    } else if (errors.length > 0) {
      setUploadFeedback({ type: 'error', message: errors.join('; ') });
    }
  };

  const handleScanAndCleanDuplicates = async () => {
    if (!onCleanDuplicates) return;
    setCleaningDuplicates(true);
    setUploadFeedback(null);
    try {
      const outcome = await onCleanDuplicates(false);
      if (outcome.duplicatesFound === 0) {
        setUploadFeedback({
          type: 'success',
          message: 'Duplicate scan complete — no duplicate files or Base Cases found across the Knowledge Base.',
        });
      } else {
        setUploadFeedback({
          type: 'success',
          message: `Quarantined ${outcome.duplicatesFound} duplicate item(s) (${outcome.cleanedEvidenceCount} site capture${outcome.cleanedEvidenceCount === 1 ? '' : 's'}, ${outcome.cleanedKbCount} KB document${outcome.cleanedKbCount === 1 ? '' : 's'}).`,
        });
      }
    } catch (err) {
      setUploadFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to scan for duplicates.',
      });
    } finally {
      setCleaningDuplicates(false);
    }
  };

  const handleAttachToSelectedDoc = async (file: File, relativePath?: string) => {
    if (!selectedDoc) return;
    if (file.size > 24 * 1024 * 1024) {
      setUploadFeedback({ type: 'error', message: `${file.name} exceeds 24 MB limit.` });
      return;
    }

    setUploadingFiles(true);
    const label = `Attaching "${file.name}" to ${selectedDoc.id}...`;
    setUploadProgressText(label);
    setUploadProgressPercent(25);
    setUploadFeedback(null);
    const opId = startOperation(label, { percent: 25, group: 'kb-upload' });
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setUploadProgressPercent(60);
      updateOperation(opId, { percent: 60 });
      const updated = await onAttachKBFile(selectedDoc.id, {
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataUrl,
        relativePath: relativePath || file.name,
      });
      setSelectedDocId(updated.id);
      setUploadFeedback({
        type: 'success',
        message: `Linked local file "${file.name}" to ${updated.id} (${updated.title}).`,
      });
    } catch (err) {
      setUploadFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to link local file.',
      });
    } finally {
      finishOperation(opId);
      setUploadingFiles(false);
      setUploadProgressText(null);
      setUploadProgressPercent(null);
    }
  };

  const handleFileInputSelect = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const items: LocalFileItem[] = Array.from(fileList).map((file) => ({
      file,
      relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    }));
    await processLocalFileUploadBatch(items);
    if (filePickerRef.current) filePickerRef.current.value = '';
    if (folderPickerRef.current) folderPickerRef.current.value = '';
  };

  const isImageDoc = (doc: KBDocument) =>
    Boolean(doc.fileMimeType?.startsWith('image/') || (doc.fileName && /\.(png|jpe?g|webp|gif)$/i.test(doc.fileName)));
  const isPdfDoc = (doc: KBDocument) =>
    Boolean(doc.fileMimeType === 'application/pdf' || (doc.fileName && /\.pdf$/i.test(doc.fileName)));
  const isVideoDoc = (doc: KBDocument) =>
    Boolean(doc.fileMimeType?.startsWith('video/') || (doc.fileName && /\.(mp4|webm|mov)$/i.test(doc.fileName)));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-mono text-blue-700">Level 2 · Structured Knowledge Base Layer</div>
          <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
            {state.kbFolders.length}-Folder Project Knowledge Base & Local File Linker
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setKbViewTab('documents')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                kbViewTab === 'documents' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Folder className="w-3.5 h-3.5" />
              Documents &amp; Folders
            </button>
            <button
              type="button"
              onClick={() => setKbViewTab('zoning')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                kbViewTab === 'zoning' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <GitFork className="w-3.5 h-3.5" />
              Project Zoning Dashboard
            </button>
            <button
              type="button"
              onClick={() => setKbViewTab('sync')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                kbViewTab === 'sync' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FolderSync className="w-3.5 h-3.5" />
              Local KB Sync
              {(browserKbSync.status === 'linked' || serverKbMirrorStatus?.settings.serverMirrorEnabled) && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              )}
            </button>
          </div>
          <button
            type="button"
            disabled={uploadingFiles}
            onClick={() => filePickerRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            Select Local Files
          </button>
          <button
            type="button"
            disabled={uploadingFiles}
            onClick={() => folderPickerRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <FolderInput className="w-3.5 h-3.5 text-blue-700" />
            Import Folder
          </button>
          {onCleanDuplicates && (
            <button
              type="button"
              disabled={cleaningDuplicates || uploadingFiles}
              onClick={() => void handleScanAndCleanDuplicates()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-blue-700 ${cleaningDuplicates ? 'animate-spin' : ''}`} />
              {cleaningDuplicates ? 'Scanning...' : 'Scan & Clean Duplicates'}
            </button>
          )}
        </div>
      </div>

      {/* Hidden File & Folder Inputs */}
      <input
        ref={filePickerRef}
        type="file"
        multiple
        onChange={(e) => handleFileInputSelect(e.target.files)}
        className="sr-only"
      />
      <input
        ref={folderPickerRef}
        type="file"
        multiple
        {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => handleFileInputSelect(e.target.files)}
        className="sr-only"
      />
      <input
        ref={attachPickerRef}
        type="file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleAttachToSelectedDoc(f);
          if (attachPickerRef.current) attachPickerRef.current.value = '';
        }}
        className="sr-only"
      />

      {kbViewTab === 'zoning' ? (
        <ProjectZoningDashboard
          locations={state.siteLocations}
          kbDocsSignature={kbDocsSignature}
          onOpenZoningModal={onOpenZoningModal}
          onSelectDrawingDoc={(docId) => {
            setSelectedDocId(docId);
            setSelectedFolder('ALL');
            setStatusFilter('ALL');
            setSearchQuery('');
            setKbViewTab('documents');
          }}
        />
      ) : kbViewTab === 'sync' ? (
        <LocalKbSyncPanel
          state={state}
          browserKbSync={browserKbSync}
          serverKbMirrorStatus={serverKbMirrorStatus}
          onRefreshServerKbMirror={onRefreshServerKbMirror}
          onUpdateServerKbMirrorSettings={onUpdateServerKbMirrorSettings}
          onTriggerServerKbMirrorSync={onTriggerServerKbMirrorSync}
        />
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* 20-Folder Hierarchy (also supports dropping files directly on any folder!) */}
        <aside className="lg:col-span-3 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">Project KB Taxonomy</span>
            <span className="text-xs font-mono tabular-nums text-slate-500">Drop onto Folder</span>
          </div>
          <div className="max-h-[680px] overflow-y-auto divide-y divide-slate-100">
            <button
              type="button"
              onClick={() => setSelectedFolder('ALL')}
              className={`w-full px-4 py-2.5 text-left flex items-center justify-between text-xs transition-colors ${
                selectedFolder === 'ALL' ? 'bg-blue-50 text-blue-800 font-semibold' : 'text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>All Knowledge Folders</span>
              <span className="font-mono tabular-nums">{state.kbDocuments.length}</span>
            </button>
            {state.kbFolders.map((folder) => {
              const isDropTarget = dragOverFolder === folder.number;
              return (
                <button
                  key={folder.number}
                  type="button"
                  onClick={() => setSelectedFolder(folder.number)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragOverFolder !== folder.number) setDragOverFolder(folder.number);
                  }}
                  onDragLeave={(e) => {
                    e.stopPropagation();
                    if (dragOverFolder === folder.number) setDragOverFolder(null);
                  }}
                  onDrop={async (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverFolder(null);
                    const items = await extractDroppedFiles(e.dataTransfer);
                    await processLocalFileUploadBatch(items, folder.number);
                  }}
                  className={`w-full px-4 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                    isDropTarget
                      ? 'bg-blue-100 text-blue-900 font-semibold ring-1 ring-inset ring-blue-500'
                      : selectedFolder === folder.number
                        ? 'bg-blue-50 text-blue-800 font-semibold'
                        : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Folder className={`w-3.5 h-3.5 shrink-0 ${isDropTarget ? 'text-blue-700' : 'text-slate-400'}`} />
                    <span className="font-mono text-slate-400">{folder.number}</span>
                    <span className="truncate">{folder.name}</span>
                  </span>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0">
                    {folderCounts[folder.number] ?? 0}
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Drag-and-Drop Dropzone + Classified Metadata Table + Dossier */}
        <div className="lg:col-span-9 space-y-6">
          {/* Drag & Drop Local File / Folder Ingestion Zone */}
          <section
            onDragOver={(e) => {
              e.preventDefault();
              if (!isMainDragOver) setIsMainDragOver(true);
            }}
            onDragLeave={() => setIsMainDragOver(false)}
            onDrop={async (e) => {
              e.preventDefault();
              setIsMainDragOver(false);
              const items = await extractDroppedFiles(e.dataTransfer);
              await processLocalFileUploadBatch(items);
            }}
            className={`bg-white border-2 border-dashed rounded-lg p-5 transition-colors ${
              isMainDragOver ? 'border-blue-700 bg-blue-50/40' : 'border-slate-300 hover:border-slate-400'
            }`}
          >
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <Upload className={`w-5 h-5 mt-0.5 shrink-0 ${isMainDragOver ? 'text-blue-700' : 'text-slate-400'}`} />
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    Drag & drop local files or project folders here
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Supports PDF, Word, Excel, CSV, CAD/BIM, Schedules (.xer/.mpp), Photos, Videos, or whole local
                    directories — automatically classified and linked for preview & download.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <select
                  value={targetUploadFolder}
                  onChange={(e) => setTargetUploadFolder(e.target.value as 'AUTO' | KBFolderNumber)}
                  aria-label="Target KB Folder"
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="AUTO">
                    {selectedFolder === 'ALL'
                      ? `Auto-Classify (01–${state.kbFolders.length})`
                      : `File into Active Folder ${selectedFolder}`}
                  </option>
                  {state.kbFolders.map((f) => (
                    <option key={f.number} value={f.number}>
                      {f.number} {f.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={uploadingFiles}
                  onClick={() => filePickerRef.current?.click()}
                  className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 disabled:opacity-50"
                >
                  Browse Files
                </button>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Default Discipline</label>
                <input
                  type="text"
                  value={uploadDiscipline}
                  onChange={(e) => setUploadDiscipline(e.target.value)}
                  className="w-full px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Default Contractor</label>
                <input
                  type="text"
                  value={uploadContractor}
                  onChange={(e) => setUploadContractor(e.target.value)}
                  className="w-full px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Default Area / Zone</label>
                <input
                  type="text"
                  value={uploadArea}
                  onChange={(e) => setUploadArea(e.target.value)}
                  className="w-full px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded"
                />
              </div>
            </div>

            {uploadProgressText && (
              <InlineProgressBar
                className="mt-3"
                label="Uploading & Classifying Knowledge Base Files"
                detail={uploadProgressText}
                percent={uploadProgressPercent}
              />
            )}

            {uploadFeedback && (
              <div
                className={`mt-3 p-2.5 rounded-md border flex items-center gap-2 text-xs ${
                  uploadFeedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-red-50 border-red-200 text-red-800'
                }`}
              >
                {uploadFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{uploadFeedback.message}</span>
              </div>
            )}
          </section>

          {onOpenZoningModal && zoningReady && !dismissedZoningBanner && (
            <section className="bg-white border border-blue-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-blue-800">
                  <Sparkles className="w-4 h-4 shrink-0" />
                  <span>Drawings & Primavera P6 Schedule Detected — Create Project Zoning & Site Locations</span>
                </div>
                <p className="text-xs text-slate-600">
                  {designDocsCount} design/drawing record{designDocsCount === 1 ? '' : 's'} (Folders 02/03) and{' '}
                  {scheduleDocsCount} schedule record{scheduleDocsCount === 1 ? '' : 's'} (Folder 08) are available.
                  Automatically derive site zones linked to drawings and schedule WBS/activities, or enter zones manually.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenZoningModal('suggest')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Suggest Project Zoning
                </button>
                <button
                  type="button"
                  onClick={() => onOpenZoningModal('manual')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  Manual Entry
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedZoningBanner(true)}
                  className="px-2 py-1.5 text-xs text-slate-400 hover:text-slate-700"
                >
                  Dismiss
                </button>
              </div>
            </section>
          )}

          <section className="bg-white border border-slate-200 rounded-lg">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search ID, title, local filename, discipline, contractor..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                {(['ALL', 'Flagged', 'Rejected', 'Open', 'Under Review', 'Approved', 'Superseded', 'Duplicate'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st === 'ALL' ? 'All States' : st}
                  </button>
                ))}
              </div>
            </div>

            {filteredDocs.length === 0 ? (
              <div className="p-10 text-center">
                <p className="text-sm font-medium text-slate-900">No Knowledge Base records match your filter.</p>
                <p className="text-xs text-slate-500 mt-1">
                  Drop local files above or reset the folder/status filter to view indexed records.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFolder('ALL');
                    setStatusFilter('ALL');
                    setSearchQuery('');
                  }}
                  className="mt-4 px-3 py-1.5 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50"
                >
                  Reset Filters
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-4">Record</th>
                      <th className="py-2.5 px-4">Folder / Classification</th>
                      <th className="py-2.5 px-4">Rev</th>
                      <th className="py-2.5 px-4">Discipline</th>
                      <th className="py-2.5 px-4">Contractor</th>
                      <th className="py-2.5 px-4">Area</th>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {filteredDocs.map((doc) => (
                      <tr
                        key={doc.id}
                        onClick={() => setSelectedDocId(doc.id)}
                        className={`cursor-pointer transition-colors ${
                          selectedDoc?.id === doc.id ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 px-4 max-w-[260px]">
                          <div className="flex items-center gap-1.5 font-mono text-[11px] text-slate-500">
                            <span>{doc.id}</span>
                            {doc.fileUrl && <Paperclip className="w-3 h-3 text-blue-700 shrink-0" />}
                          </div>
                          <div className="font-medium text-slate-900 truncate">{doc.title}</div>
                          {doc.fileName && (
                            <div className="text-[11px] font-mono text-blue-700 truncate">
                              {doc.fileName} · {formatBytes(doc.fileSizeBytes)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="text-slate-900">{doc.folderNumber} {doc.folderName}</div>
                          <div className="text-slate-500">{doc.classification}</div>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">{doc.revision}</td>
                        <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{doc.discipline}</td>
                        <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{doc.contractor}</td>
                        <td className="py-2.5 px-4 text-slate-600">{doc.area}</td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">{doc.date}</td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span
                            className={`font-medium ${
                              doc.status === 'Flagged' || doc.status === 'Rejected'
                                ? 'text-red-700'
                                : doc.status === 'Open' || doc.status === 'Under Review'
                                  ? 'text-amber-700'
                                  : doc.status === 'Superseded' || doc.status === 'Duplicate'
                                    ? 'text-slate-500'
                                    : 'text-emerald-700'
                            }`}
                          >
                            {doc.status}
                          </span>
                          {doc.baseCaseStatus && (
                            <div
                              className={`text-[11px] mt-0.5 ${
                                doc.baseCaseStatus === 'Active Base Case' ? 'text-emerald-700 font-medium' : 'text-slate-500'
                              }`}
                            >
                              {doc.baseCaseStatus}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {selectedDoc && (
            <section
              onDragOver={(e) => {
                e.preventDefault();
                if (!isDossierDragOver) setIsDossierDragOver(true);
              }}
              onDragLeave={() => setIsDossierDragOver(false)}
              onDrop={async (e) => {
                e.preventDefault();
                setIsDossierDragOver(false);
                const items = await extractDroppedFiles(e.dataTransfer);
                if (items[0]) {
                  await handleAttachToSelectedDoc(items[0].file, items[0].relativePath);
                }
              }}
              className={`bg-white border rounded-lg p-6 space-y-4 transition-colors ${
                isDossierDragOver ? 'border-blue-700 ring-2 ring-blue-700/20 bg-blue-50/20' : 'border-slate-200'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="flex items-start gap-3">
                  <FileText className="w-5 h-5 text-blue-700 mt-0.5 shrink-0" />
                  <div>
                    <div className="text-xs font-mono text-slate-500">
                      {selectedDoc.id} · Folder {selectedDoc.folderNumber} ({selectedDoc.folderName}) · {selectedDoc.sourceChannel}
                    </div>
                    <h2 className="text-base font-semibold text-slate-900 mt-0.5">{selectedDoc.title}</h2>
                  </div>
                </div>
                <span
                  className={`text-xs font-semibold whitespace-nowrap ${
                    selectedDoc.status === 'Flagged' || selectedDoc.status === 'Rejected'
                      ? 'text-red-700'
                      : selectedDoc.status === 'Open' || selectedDoc.status === 'Under Review'
                        ? 'text-amber-700'
                        : selectedDoc.status === 'Superseded'
                          ? 'text-slate-500'
                          : 'text-emerald-700'
                  }`}
                >
                  {selectedDoc.status}
                </span>
              </div>

              {(selectedDoc.approvedBy || selectedDoc.rejectedBy || selectedDoc.reviewNote || onUpdateKBDocStatus) && (
                <div className="p-3.5 rounded-md bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                  {(selectedDoc.approvedBy || selectedDoc.rejectedBy || selectedDoc.reviewNote) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                      <div className="space-y-0.5">
                        {selectedDoc.approvedBy && (
                          <div className="text-emerald-800 font-medium">
                            Approved by <span className="font-semibold">{selectedDoc.approvedBy}</span>
                            {selectedDoc.approvedAt ? (
                              <span className="font-mono tabular-nums text-slate-600"> · {selectedDoc.approvedAt}</span>
                            ) : null}
                          </div>
                        )}
                        {selectedDoc.rejectedBy && (
                          <div className="text-red-800 font-medium">
                            Rejected by <span className="font-semibold">{selectedDoc.rejectedBy}</span>
                            {selectedDoc.rejectedAt ? (
                              <span className="font-mono tabular-nums text-slate-600"> · {selectedDoc.rejectedAt}</span>
                            ) : null}
                          </div>
                        )}
                        {selectedDoc.reviewNote && (
                          <div className="text-slate-700">
                            <span className="font-medium text-slate-500">Review Note: </span>
                            {selectedDoc.reviewNote}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {onUpdateKBDocStatus && (
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
                      <input
                        type="text"
                        value={reviewNoteDraft}
                        onChange={(e) => setReviewNoteDraft(e.target.value)}
                        placeholder="Optional approval / rejection comment (logged to Configuration Agent)..."
                        className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                      />
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={updatingStatus}
                          onClick={async () => {
                            setUpdatingStatus(true);
                            setStatusFeedback(null);
                            try {
                              await onUpdateKBDocStatus(selectedDoc.id, {
                                status: 'Approved',
                                note: reviewNoteDraft.trim() || undefined,
                              });
                              setReviewNoteDraft('');
                              setStatusFeedback(`Marked ${selectedDoc.id} Approved and recorded in audit log.`);
                            } finally {
                              setUpdatingStatus(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={updatingStatus}
                          onClick={async () => {
                            setUpdatingStatus(true);
                            setStatusFeedback(null);
                            try {
                              await onUpdateKBDocStatus(selectedDoc.id, {
                                status: 'Rejected',
                                note: reviewNoteDraft.trim() || undefined,
                              });
                              setReviewNoteDraft('');
                              setStatusFeedback(`Marked ${selectedDoc.id} Rejected and recorded in audit log.`);
                            } finally {
                              setUpdatingStatus(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Reject
                        </button>
                        <button
                          type="button"
                          disabled={updatingStatus}
                          onClick={async () => {
                            setUpdatingStatus(true);
                            setStatusFeedback(null);
                            try {
                              await onUpdateKBDocStatus(selectedDoc.id, {
                                status: 'Under Review',
                                note: reviewNoteDraft.trim() || undefined,
                              });
                              setReviewNoteDraft('');
                              setStatusFeedback(`Marked ${selectedDoc.id} Under Review.`);
                            } finally {
                              setUpdatingStatus(false);
                            }
                          }}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                        >
                          Under Review
                        </button>
                        <button
                          type="button"
                          disabled={updatingStatus}
                          onClick={async () => {
                            setUpdatingStatus(true);
                            setStatusFeedback(null);
                            try {
                              await onUpdateKBDocStatus(selectedDoc.id, {
                                status: 'Flagged',
                                note: reviewNoteDraft.trim() || undefined,
                              });
                              setReviewNoteDraft('');
                              setStatusFeedback(`Flagged ${selectedDoc.id} in audit log.`);
                            } finally {
                              setUpdatingStatus(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-white border border-amber-300 rounded-md hover:bg-amber-50 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Flag className="w-3 h-3" />
                          Flag
                        </button>
                      </div>
                    </div>
                  )}

                  {statusFeedback && (
                    <div className="text-[11px] font-medium text-blue-700">{statusFeedback}</div>
                  )}
                </div>
              )}

              {(selectedDoc.baseCaseStatus || selectedDoc.supersededById) && (
                <div className="px-3.5 py-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`font-semibold ${
                      selectedDoc.baseCaseStatus === 'Active Base Case' ? 'text-emerald-700' : 'text-slate-700'
                    }`}
                  >
                    {selectedDoc.baseCaseStatus === 'Active Base Case'
                      ? 'Active Project Base Case · Governed by Scope Agent in Folder 21'
                      : 'Indexed Archive · Rolled over by Scope Agent'}
                  </span>
                  <span className="font-mono text-slate-600 tabular-nums">
                    {selectedDoc.supersededById
                      ? `Superseded by ${selectedDoc.supersededById}`
                      : 'Reference Baseline for Before/After Change Detection'}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
                <div>
                  <div className="text-slate-500">Classification</div>
                  <div className="font-medium text-slate-900 mt-0.5">{selectedDoc.classification}</div>
                </div>
                <div>
                  <div className="text-slate-500">Revision / Date</div>
                  <div className="font-mono tabular-nums text-slate-900 mt-0.5">
                    {selectedDoc.revision} · {selectedDoc.date}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Discipline / Area</div>
                  <div className="font-medium text-slate-900 mt-0.5">
                    {selectedDoc.discipline} · {selectedDoc.area}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Contractor</div>
                  <div className="font-medium text-slate-900 mt-0.5">{selectedDoc.contractor}</div>
                </div>
              </div>

              {/* Linked Local File Bar & Preview */}
              <div className="p-4 rounded-md bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Paperclip className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900">
                        {selectedDoc.fileUrl ? 'Linked Local File' : 'No Local File Linked Yet'}
                      </div>
                      {selectedDoc.fileUrl ? (
                        <div className="text-xs font-mono text-slate-600 truncate mt-0.5">
                          {selectedDoc.localRelativePath || selectedDoc.fileName} · {formatBytes(selectedDoc.fileSizeBytes)} ·{' '}
                          {selectedDoc.fileMimeType || 'application/octet-stream'}
                        </div>
                      ) : (
                        <div className="text-xs text-slate-500 mt-0.5">
                          Drag and drop a local file onto this dossier card or click Link Local File to attach the source
                          document.
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {selectedDoc.fileUrl && (
                      <>
                        {(isImageDoc(selectedDoc) ||
                          isPdfDoc(selectedDoc) ||
                          isVideoDoc(selectedDoc) ||
                          selectedDoc.textPreview) && (
                          <button
                            type="button"
                            onClick={() => setShowInlinePreview((v) => !v)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {showInlinePreview ? 'Hide Preview' : 'Preview'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (!selectedDoc.fileUrl) return;
                            const sep = selectedDoc.fileUrl.includes('?') ? '&' : '?';
                            void downloadApiBinaryFile({
                              url: `${selectedDoc.fileUrl}${sep}download=1`,
                              fallbackFileName: selectedDoc.fileName || selectedDoc.id,
                            }).catch((err) => {
                              setUploadFeedback({
                                type: 'error',
                                message: err instanceof Error ? err.message : 'Unable to download file.',
                              });
                            });
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={uploadingFiles}
                      onClick={() => attachPickerRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50 disabled:opacity-50"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {selectedDoc.fileUrl ? 'Replace File' : 'Link Local File'}
                    </button>
                  </div>
                </div>

                {selectedDoc.fileUrl && showInlinePreview && (
                  <div className="pt-2 border-t border-slate-200">
                    {isImageDoc(selectedDoc) && (
                      <img
                        src={selectedDoc.fileUrl}
                        alt={selectedDoc.fileName || selectedDoc.title}
                        className="max-h-96 rounded border border-slate-200 bg-white object-contain"
                      />
                    )}
                    {isPdfDoc(selectedDoc) && (
                      <iframe
                        src={selectedDoc.fileUrl}
                        title={selectedDoc.fileName || selectedDoc.title}
                        className="w-full h-96 rounded border border-slate-200 bg-white"
                      />
                    )}
                    {isVideoDoc(selectedDoc) && (
                      <video
                        src={selectedDoc.fileUrl}
                        controls
                        className="w-full max-h-96 rounded bg-black object-contain"
                      />
                    )}
                    {selectedDoc.textPreview && (
                      <pre className="p-3 rounded border border-slate-200 bg-white text-xs font-mono text-slate-800 whitespace-pre-wrap max-h-72 overflow-y-auto">
                        {selectedDoc.textPreview}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 space-y-2 text-xs">
                <div>
                  <span className="font-semibold text-slate-700">Indexed Metadata: </span>
                  <span className="text-slate-600">{selectedDoc.metadataSummary}</span>
                </div>
                <div>
                  <span className="font-semibold text-slate-700">Extracted Content: </span>
                  <span className="text-slate-700">{selectedDoc.excerpt}</span>
                </div>
                <div>
                  <span className="font-semibold text-slate-700">Linked AI PMO Agents: </span>
                  <span className="text-blue-700 font-medium">
                    {selectedDoc.linkedAgents.length > 0
                      ? selectedDoc.linkedAgents.join(' · ')
                      : 'None (Ignored Duplicate Capture)'}
                  </span>
                </div>
                {(selectedDoc.isDuplicate || selectedDoc.status === 'Duplicate') && (
                  <div className="p-2.5 rounded-md bg-slate-50 border border-slate-200 text-slate-700">
                    <span className="font-semibold text-slate-900">Duplicate Session Annotation (Ignored): </span>
                    Matches &ldquo;{selectedDoc.duplicateOfTitle || 'earlier primary photo'}&rdquo;
                    {selectedDoc.duplicateOfKbRef ? ` (${selectedDoc.duplicateOfKbRef})` : ''}.{' '}
                    {selectedDoc.duplicateReason || 'Recorded for audit only and ignored across Base Case updates, agent workspaces, and PMO reasoning.'}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
      )}
    </div>
  );
}
