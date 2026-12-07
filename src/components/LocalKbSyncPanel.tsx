import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Folder,
  FolderSync,
  HardDrive,
  Laptop,
  RefreshCw,
  AlertTriangle,
  Unlink,
  FileArchive,
  Save,
  ExternalLink,
  Copy,
  Check,
} from 'lucide-react';
import type { LocalKbMirrorRuntimeStatus, PlatformState } from '../types/pmo.ts';
import type { BrowserLocalKbSyncController } from '../hooks/useBrowserLocalKbSync.ts';
import { buildStandaloneKbSyncUrl, formatClientKbFolderName } from '../utils/localKbSync.ts';
import { downloadApiBinaryFile } from '../utils/fileDownload.ts';
import { InlineProgressBar } from './OperationProgressBar.tsx';

interface LocalKbSyncPanelProps {
  state: PlatformState;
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
}

export function LocalKbSyncPanel({
  state,
  browserKbSync,
  serverKbMirrorStatus,
  onRefreshServerKbMirror,
  onUpdateServerKbMirrorSettings,
  onTriggerServerKbMirrorSync,
}: LocalKbSyncPanelProps) {
  const effectiveSettings = serverKbMirrorStatus?.settings ?? state.localKbMirror;

  const [serverEnabledDraft, setServerEnabledDraft] = useState(Boolean(effectiveSettings?.serverMirrorEnabled));
  const [subpathDraft, setSubpathDraft] = useState(effectiveSettings?.folderSubpath || state.projectCode || 'PMO-Project-KB');
  const [serverNotesDraft, setServerNotesDraft] = useState(effectiveSettings?.includeCompanionNotes !== false);
  const [serverSkipDupDraft, setServerSkipDupDraft] = useState(effectiveSettings?.skipDuplicates !== false);

  const [savingServer, setSavingServer] = useState(false);
  const [syncingServer, setSyncingServer] = useState(false);
  const [serverFeedback, setServerFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [zipDownloadError, setZipDownloadError] = useState<string | null>(null);
  const [copiedDirectLink, setCopiedDirectLink] = useState(false);
  const standaloneSyncUrl = useMemo(() => buildStandaloneKbSyncUrl(), []);

  const handleCopyStandaloneLink = async () => {
    try {
      await navigator.clipboard.writeText(standaloneSyncUrl);
      setCopiedDirectLink(true);
      window.setTimeout(() => setCopiedDirectLink(false), 2500);
    } catch {
      // Clipboard blocked in some embedded contexts
    }
  };

  useEffect(() => {
    void onRefreshServerKbMirror();
  }, [state.projectId, onRefreshServerKbMirror]);

  useEffect(() => {
    if (!effectiveSettings) return;
    setServerEnabledDraft(Boolean(effectiveSettings.serverMirrorEnabled));
    setSubpathDraft(effectiveSettings.folderSubpath || state.projectCode || 'PMO-Project-KB');
    setServerNotesDraft(effectiveSettings.includeCompanionNotes !== false);
    setServerSkipDupDraft(effectiveSettings.skipDuplicates !== false);
  }, [
    effectiveSettings?.serverMirrorEnabled,
    effectiveSettings?.folderSubpath,
    effectiveSettings?.includeCompanionNotes,
    effectiveSettings?.skipDuplicates,
    state.projectCode,
  ]);

  const folderCoverage = useMemo(() => {
    const counts = new Map<string, { docs: number; binaries: number }>();
    for (const f of state.kbFolders) {
      counts.set(f.number, { docs: 0, binaries: 0 });
    }
    const activeDocs = state.kbDocuments.filter((d) => !d.isDuplicate && d.status !== 'Duplicate');
    for (const doc of activeDocs) {
      const entry = counts.get(doc.folderNumber) || { docs: 0, binaries: 0 };
      entry.docs += 1;
      if (doc.fileUrl && doc.fileUrl.includes('/api/media/')) {
        entry.binaries += 1;
      }
      counts.set(doc.folderNumber, entry);
    }

    // Count additional site visual media stored in siteEvidence
    const sitePhotos = state.siteEvidence.filter((e) => e.imageUrl?.includes('/api/media/') || e.videoUrl?.includes('/api/media/'));
    const baselineSiteCount = sitePhotos.filter((e) => e.isBaselineCapture).length;
    const progressSiteCount = sitePhotos.length - baselineSiteCount;

    return {
      rows: state.kbFolders.map((folder) => {
        const c = counts.get(folder.number) || { docs: 0, binaries: 0 };
        const extraSiteMedia =
          folder.number === '21' ? baselineSiteCount : folder.number === '22' ? progressSiteCount : 0;
        return {
          folder,
          dirName: formatClientKbFolderName(folder),
          docs: c.docs,
          binaries: c.binaries + extraSiteMedia,
        };
      }),
      totalDocs: activeDocs.length,
      totalBinaries:
        Array.from(counts.values()).reduce((sum, item) => sum + item.binaries, 0) +
        baselineSiteCount +
        progressSiteCount,
    };
  }, [state.kbFolders, state.kbDocuments, state.siteEvidence]);

  const zipDownloadHref = `/api/kb/export-zip?notes=${browserKbSync.includeCompanionNotes ? '1' : '0'}&duplicates=${browserKbSync.skipDuplicates ? '0' : '1'}`;

  const handleSaveServerSettings = async () => {
    setSavingServer(true);
    setServerFeedback(null);
    try {
      const res = await onUpdateServerKbMirrorSettings({
        serverMirrorEnabled: serverEnabledDraft,
        folderSubpath: subpathDraft.trim() || state.projectCode || 'PMO-Project-KB',
        includeCompanionNotes: serverNotesDraft,
        skipDuplicates: serverSkipDupDraft,
      });
      setServerFeedback({
        type: 'success',
        message: res.syncOutcome
          ? `Server mirror saved and synced ${res.syncOutcome.docCount} records (${res.syncOutcome.binaryCount} original files).`
          : 'Server mirror settings saved.',
      });
    } catch (err) {
      setServerFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to save server mirror settings.',
      });
    } finally {
      setSavingServer(false);
    }
  };

  const handleSyncServerNow = async () => {
    setSyncingServer(true);
    setServerFeedback(null);
    try {
      const res = await onTriggerServerKbMirrorSync();
      setServerFeedback({
        type: 'success',
        message: `Mirrored ${res.docCount} KB records and ${res.binaryCount} original files (${res.writtenCount} file${res.writtenCount === 1 ? '' : 's'} created or updated).`,
      });
    } catch (err) {
      setServerFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Server mirror sync failed.',
      });
    } finally {
      setSyncingServer(false);
    }
  };

  const browserStatusLabel =
    browserKbSync.status === 'linked'
      ? 'Linked & Auto-Syncing'
      : browserKbSync.status === 'syncing'
        ? 'Syncing Files...'
        : browserKbSync.status === 'needs_permission'
          ? 'Reconnect Required'
          : browserKbSync.status === 'error'
            ? 'Sync Error'
            : 'Not Linked';

  const browserStatusTone =
    browserKbSync.status === 'linked'
      ? 'text-emerald-700'
      : browserKbSync.status === 'syncing'
        ? 'text-blue-700'
        : browserKbSync.status === 'needs_permission'
          ? 'text-amber-700'
          : browserKbSync.status === 'error'
            ? 'text-rose-700'
            : 'text-slate-600';

  return (
    <div className="space-y-6">
      {/* Scope & Mirror Summary Banner */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs font-mono text-blue-700">
              22-Folder Real-Time Mirror · Original Files + Readable Notes + Master Index
            </div>
            <h2 className="text-base font-semibold text-slate-900">
              Keep a Live Local Copy of Your Project Knowledge Base
            </h2>
            <p className="text-xs text-slate-600 max-w-3xl leading-relaxed">
              Every ingested file — direct KB uploads, Site Capture photos &amp; videos, Email attachments, WhatsApp media &amp; logs, Online Meeting minutes &amp; recordings, and AI-generated records — is organized automatically into folders{' '}
              <span className="font-mono text-slate-800">01</span> through{' '}
              <span className="font-mono text-slate-800">22</span> alongside{' '}
              <span className="font-mono text-slate-800">KB-INDEX.csv</span> and{' '}
              <span className="font-mono text-slate-800">README.txt</span>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-6 shrink-0 border-t lg:border-t-0 lg:border-l border-slate-200 pt-3 lg:pt-0 lg:pl-6">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-500">Active KB Records</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                {folderCoverage.totalDocs}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-500">Original Media &amp; Files</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                {folderCoverage.totalBinaries}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-500">Folders</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">
                {state.kbFolders.length}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Two Sync Modes Side-by-Side */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        {/* Mode 1: Browser Linked Folder + One-Click ZIP */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-md bg-blue-50 border border-blue-200 flex items-center justify-center shrink-0 mt-0.5">
                <Laptop className="w-4 h-4 text-blue-700" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Browser Linked Folder (Your PC / OneDrive / SharePoint)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Works directly from Chrome or Edge — pick any folder on your computer and stay synced in real time while the app is open.
                </p>
              </div>
            </div>
          </div>

          <div className="p-5 space-y-4">
            {/* Compact Status Readout */}
            <div className="grid grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
              <div>
                <div className="text-[11px] text-slate-500">Status</div>
                <div className={`text-xs font-semibold mt-0.5 ${browserStatusTone}`}>{browserStatusLabel}</div>
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500">Linked Folder</div>
                <div className="text-xs font-mono text-slate-900 mt-0.5 truncate" title={browserKbSync.folderName || 'None'}>
                  {browserKbSync.folderName || '—'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Last Synced</div>
                <div className="text-xs font-mono tabular-nums text-slate-900 mt-0.5">
                  {browserKbSync.lastSyncedAt || 'Never'}
                </div>
              </div>
            </div>

            {!browserKbSync.supported && !(browserKbSync.isEmbeddedIframe || browserKbSync.needsStandaloneTab) && (
              <div className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-3">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>
                  Your current browser does not support direct local folder linking. Use Google Chrome or Microsoft Edge for automatic live folder sync, or download the full 22-folder ZIP snapshot below.
                </span>
              </div>
            )}

            {(browserKbSync.isEmbeddedIframe || browserKbSync.needsStandaloneTab) && (
              <div className="space-y-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md p-3.5">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <div className="space-y-1">
                    <div className="font-semibold text-amber-950">
                      Open in a Full Browser Tab to Link Your PC Folder
                    </div>
                    <p className="text-amber-800 leading-relaxed">
                      Chrome and Edge block local folder pickers inside embedded preview windows for security. Open this page in its own full browser tab, then click <strong>Link Local Folder</strong> there — or use the 22-folder ZIP download right here.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-6">
                  <a
                    href={standaloneSyncUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open in New Tab to Link Folder
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleCopyStandaloneLink()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
                  >
                    {copiedDirectLink ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                        Link Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy Direct Link
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {browserKbSync.syncProgressText && (
              <InlineProgressBar
                label="Syncing 22-Folder Local Knowledge Base"
                detail={browserKbSync.syncProgressText}
                percent={browserKbSync.syncProgressPercent}
              />
            )}

            {browserKbSync.lastError && !browserKbSync.isEmbeddedIframe && !browserKbSync.needsStandaloneTab && (
              <div className="flex items-start gap-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md p-3">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{browserKbSync.lastError}</span>
              </div>
            )}

            {browserKbSync.status === 'linked' && browserKbSync.lastSyncedAt && !browserKbSync.syncProgressText && (
              <div className="flex items-center gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>
                  Synced <strong className="font-mono tabular-nums">{browserKbSync.syncedDocCount}</strong> records and{' '}
                  <strong className="font-mono tabular-nums">{browserKbSync.syncedBinaryCount}</strong> original files to{' '}
                  <span className="font-mono">{browserKbSync.folderName}</span>.
                </span>
              </div>
            )}

            {/* Primary Controls (shown directly when running in a standalone top-level browser tab) */}
            {!(browserKbSync.isEmbeddedIframe || browserKbSync.needsStandaloneTab) && (
              <div className="flex flex-wrap items-center gap-2">
                {browserKbSync.status === 'needs_permission' ? (
                  <>
                    <button
                      type="button"
                      disabled={!browserKbSync.supported}
                      onClick={() => void browserKbSync.reconnectFolder()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Reconnect &amp; Catch Up
                    </button>
                    <button
                      type="button"
                      disabled={!browserKbSync.supported}
                      onClick={() => void browserKbSync.linkFolder()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
                    >
                      <FolderSync className="w-3.5 h-3.5 text-blue-700" />
                      Choose Different Folder
                    </button>
                  </>
                ) : browserKbSync.status === 'linked' || browserKbSync.status === 'syncing' ? (
                  <>
                    <button
                      type="button"
                      disabled={browserKbSync.status === 'syncing'}
                      onClick={() => void browserKbSync.syncNow(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${browserKbSync.status === 'syncing' ? 'animate-spin' : ''}`} />
                      Sync All Now
                    </button>
                    <button
                      type="button"
                      disabled={browserKbSync.status === 'syncing'}
                      onClick={() => void browserKbSync.linkFolder()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
                    >
                      Change Folder
                    </button>
                    <button
                      type="button"
                      disabled={browserKbSync.status === 'syncing'}
                      onClick={() => void browserKbSync.unlinkFolder()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-700 bg-white border border-rose-200 rounded-md hover:bg-rose-50 disabled:opacity-50 transition-colors"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                      Unlink
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!browserKbSync.supported}
                    onClick={() => void browserKbSync.linkFolder()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
                  >
                    <FolderSync className="w-3.5 h-3.5" />
                    Link Local Folder
                  </button>
                )}
              </div>
            )}

            {/* Browser Sync Preferences */}
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={browserKbSync.autoSyncEnabled}
                  onChange={(e) => browserKbSync.setAutoSyncEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>Auto-sync in real time whenever new KB documents or site media arrive</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={browserKbSync.includeCompanionNotes}
                  onChange={(e) => browserKbSync.setIncludeCompanionNotes(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>Include readable .md summary notes alongside original attached files</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={browserKbSync.skipDuplicates}
                  onChange={(e) => browserKbSync.setSkipDuplicates(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>Skip duplicate captures</span>
              </label>
            </div>

            {/* Universal One-Click ZIP Backup */}
            <div className="pt-3 border-t border-slate-200 space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2 text-xs text-slate-600">
                  <FileArchive className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                  <span>Need an instant offline archive on any browser or device?</span>
                </div>
                <button
                  type="button"
                  disabled={downloadingZip}
                  onClick={async () => {
                    setDownloadingZip(true);
                    setZipDownloadError(null);
                    try {
                      const code = (state.projectCode || 'PMO').replace(/[^a-zA-Z0-9._-]+/g, '-');
                      await downloadApiBinaryFile({
                        url: zipDownloadHref,
                        fallbackFileName: `${code}_Local_KB.zip`,
                        expectedMimeType: 'application/zip',
                        requireZipSignature: true,
                      });
                    } catch (err) {
                      setZipDownloadError(err instanceof Error ? err.message : 'Unable to download ZIP archive.');
                    } finally {
                      setDownloadingZip(false);
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 border border-slate-300 rounded-md hover:bg-slate-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  {downloadingZip ? 'Preparing ZIP...' : 'Download 22-Folder KB (.zip)'}
                </button>
              </div>
              {zipDownloadError && (
                <div className="flex items-start gap-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-600" />
                  <span>{zipDownloadError}</span>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Mode 2: Direct Server Folder Mirror (24/7 Local Windows / On-Premise) */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0 mt-0.5">
                <HardDrive className="w-4 h-4 text-slate-700" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Direct Server Folder Mirror (24/7 Local / On-Premise Sync)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Mirrors every ingested file automatically on disk whenever the server saves project data — even with no browser open.
                </p>
              </div>
            </div>
          </div>

          <div className="p-5 space-y-4">
            {/* Compact Status Readout */}
            <div className="grid grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-md p-3">
              <div>
                <div className="text-[11px] text-slate-500">Auto-Mirror</div>
                <div
                  className={`text-xs font-semibold mt-0.5 ${
                    effectiveSettings?.serverMirrorEnabled ? 'text-emerald-700' : 'text-slate-600'
                  }`}
                >
                  {effectiveSettings?.serverMirrorEnabled ? 'Active (24/7)' : 'Paused'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Last Synced</div>
                <div className="text-xs font-mono tabular-nums text-slate-900 mt-0.5 truncate">
                  {effectiveSettings?.lastSyncedAt || 'Never'}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Files Mirrored</div>
                <div className="text-xs font-mono tabular-nums text-slate-900 mt-0.5">
                  {effectiveSettings?.lastSyncedDocCount ?? 0} docs · {effectiveSettings?.lastSyncedBinaryCount ?? 0} files
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs font-medium text-slate-900 cursor-pointer">
              <input
                type="checkbox"
                checked={serverEnabledDraft}
                onChange={(e) => setServerEnabledDraft(e.target.checked)}
                className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>Enable automatic real-time server folder mirroring</span>
            </label>

            <div className="space-y-1.5">
              <label htmlFor="kb-mirror-subpath" className="block text-xs font-medium text-slate-700">
                Project Mirror Folder Name
              </label>
              <input
                id="kb-mirror-subpath"
                type="text"
                value={subpathDraft}
                onChange={(e) => setSubpathDraft(e.target.value)}
                placeholder={state.projectCode || 'PMO-Project-KB'}
                className="w-full px-3 py-2 text-xs font-mono text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <div className="text-[11px] text-slate-500">
                Resolved server path (safely confined inside allowed mirror root):
              </div>
              <div className="text-[11px] font-mono text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2 break-all">
                {serverKbMirrorStatus?.resolvedTargetDir || 'Loading mirror path...'}
              </div>
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={serverNotesDraft}
                  onChange={(e) => setServerNotesDraft(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>Write readable .md summary notes alongside original files</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={serverSkipDupDraft}
                  onChange={(e) => setServerSkipDupDraft(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>Skip duplicate captures</span>
              </label>
            </div>

            {(syncingServer || savingServer) && (
              <InlineProgressBar
                label={
                  syncingServer
                    ? 'Mirroring 22-folder Knowledge Base to server disk...'
                    : 'Saving mirror settings & syncing folder...'
                }
              />
            )}

            {serverFeedback && (
              <div
                className={`flex items-start gap-2 text-xs rounded-md p-3 border ${
                  serverFeedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50 border-rose-200 text-rose-800'
                }`}
              >
                {serverFeedback.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                )}
                <span>{serverFeedback.message}</span>
              </div>
            )}

            {effectiveSettings?.lastError && !serverFeedback && (
              <div className="flex items-start gap-2 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md p-3">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{effectiveSettings.lastError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={savingServer || syncingServer}
                onClick={() => void handleSaveServerSettings()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
              >
                <Save className="w-3.5 h-3.5" />
                {savingServer ? 'Saving...' : 'Save Mirror Settings'}
              </button>
              <button
                type="button"
                disabled={savingServer || syncingServer}
                onClick={() => void handleSyncServerNow()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingServer ? 'animate-spin' : ''}`} />
                {syncingServer ? 'Mirroring...' : 'Mirror to Disk Now'}
              </button>
            </div>

            <div className="text-[11px] text-slate-500 leading-relaxed pt-2 border-t border-slate-100">
              {serverKbMirrorStatus?.customRootConfigured ? (
                <span>
                  Custom mirror root is active via <span className="font-mono text-slate-700">LOCAL_KB_ALLOWED_ROOT</span>.
                </span>
              ) : (
                <span>
                  Running on a Windows PC or office server? Set{' '}
                  <span className="font-mono text-slate-700">LOCAL_KB_ALLOWED_ROOT</span> in your{' '}
                  <span className="font-mono text-slate-700">.env</span> file to your OneDrive or SharePoint local folder to mirror 24/7 straight to cloud storage.
                </span>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* 22-Folder Structure & Coverage Map */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              22-Folder Mirror Directory Map
            </h3>
            <p className="text-xs text-slate-500">
              Exact folder structure created inside your linked local folder, server mirror, and ZIP download.
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-slate-500">
            KB-INDEX.csv · README.txt · {state.kbFolders.length} Folders
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-x-6 p-4">
          {folderCoverage.rows.map((row) => (
            <div
              key={row.folder.number}
              className="flex items-center justify-between gap-3 py-2 border-b border-slate-100 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span className="font-mono text-slate-800 truncate" title={row.dirName}>
                  {row.dirName}
                </span>
              </div>
              <div className="flex items-center gap-3 font-mono tabular-nums text-slate-500 shrink-0">
                <span>{row.docs} rec</span>
                <span className="text-slate-300">·</span>
                <span className={row.binaries > 0 ? 'text-blue-700 font-medium' : 'text-slate-400'}>
                  {row.binaries} files
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
