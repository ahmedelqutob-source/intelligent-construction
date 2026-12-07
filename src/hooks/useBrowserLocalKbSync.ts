import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformState } from '../types/pmo.ts';
import {
  computeDocVersionHash,
  isBrowserFolderSyncSupported,
  isCrossOriginPickerError,
  isRunningInCrossOriginIframe,
  loadDirectoryHandle,
  pickLocalDirectory,
  removeDirectoryHandle,
  saveDirectoryHandle,
  syncStateToBrowserDirectory,
  verifyDirectoryPermission,
  type BrowserDirectoryHandle,
} from '../utils/localKbSync.ts';
import { finishOperation, startOperation, updateOperation } from '../utils/operationProgress.ts';
import { formatClockWithSeconds, resolveEffectiveTimeZone } from '../utils/timeZone.ts';

export type BrowserKbSyncStatus = 'unlinked' | 'needs_permission' | 'linked' | 'syncing' | 'error';

export interface BrowserLocalKbSyncController {
  supported: boolean;
  isEmbeddedIframe: boolean;
  needsStandaloneTab: boolean;
  status: BrowserKbSyncStatus;
  folderName: string | null;
  autoSyncEnabled: boolean;
  includeCompanionNotes: boolean;
  skipDuplicates: boolean;
  lastSyncedAt: string | null;
  syncedDocCount: number;
  syncedBinaryCount: number;
  lastWrittenFiles: number;
  syncProgressText: string | null;
  syncProgressPercent: number | null;
  lastError: string | null;
  setAutoSyncEnabled: (v: boolean) => void;
  setIncludeCompanionNotes: (v: boolean) => void;
  setSkipDuplicates: (v: boolean) => void;
  linkFolder: () => Promise<void>;
  reconnectFolder: () => Promise<void>;
  syncNow: (forceFullResync?: boolean) => Promise<void>;
  unlinkFolder: () => Promise<void>;
}

const PREFS_KEY = 'pmo-browser-kb-sync-prefs-v1';

function loadPrefs(): { autoSyncEnabled: boolean; includeCompanionNotes: boolean; skipDuplicates: boolean } {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { autoSyncEnabled: true, includeCompanionNotes: true, skipDuplicates: true };
    const parsed = JSON.parse(raw) as Partial<{
      autoSyncEnabled: boolean;
      includeCompanionNotes: boolean;
      skipDuplicates: boolean;
    }>;
    return {
      autoSyncEnabled: parsed.autoSyncEnabled !== false,
      includeCompanionNotes: parsed.includeCompanionNotes !== false,
      skipDuplicates: parsed.skipDuplicates !== false,
    };
  } catch {
    return { autoSyncEnabled: true, includeCompanionNotes: true, skipDuplicates: true };
  }
}

export function useBrowserLocalKbSync(state: PlatformState | null): BrowserLocalKbSyncController {
  const supported = useMemo(() => isBrowserFolderSyncSupported(), []);
  const isEmbeddedIframe = useMemo(() => isRunningInCrossOriginIframe(), []);
  const [needsStandaloneTab, setNeedsStandaloneTab] = useState(isEmbeddedIframe);
  const projectKey = state?.projectId || state?.projectCode || 'prj-default';

  const initialPrefs = useMemo(() => loadPrefs(), []);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(initialPrefs.autoSyncEnabled);
  const [includeCompanionNotes, setIncludeCompanionNotes] = useState(initialPrefs.includeCompanionNotes);
  const [skipDuplicates, setSkipDuplicates] = useState(initialPrefs.skipDuplicates);

  const [status, setStatus] = useState<BrowserKbSyncStatus>('unlinked');
  const [folderName, setFolderName] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncedDocCount, setSyncedDocCount] = useState(0);
  const [syncedBinaryCount, setSyncedBinaryCount] = useState(0);
  const [lastWrittenFiles, setLastWrittenFiles] = useState(0);
  const [syncProgressText, setSyncProgressText] = useState<string | null>(null);
  const [syncProgressPercent, setSyncProgressPercent] = useState<number | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  const handleRef = useRef<BrowserDirectoryHandle | null>(null);
  const syncedHashesRef = useRef<Map<string, string>>(new Map());
  const syncingRef = useRef(false);
  const stateRef = useRef<PlatformState | null>(state);
  stateRef.current = state;

  useEffect(() => {
    try {
      window.localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({ autoSyncEnabled, includeCompanionNotes, skipDuplicates })
      );
    } catch {
      // Ignore storage errors
    }
  }, [autoSyncEnabled, includeCompanionNotes, skipDuplicates]);

  // Restore saved handle for active project on boot or project switch
  useEffect(() => {
    let active = true;
    syncedHashesRef.current.clear();
    handleRef.current = null;
    setLastError(null);

    if (!supported) {
      setStatus('unlinked');
      setFolderName(null);
      return;
    }

    (async () => {
      const saved = await loadDirectoryHandle(projectKey);
      if (!active) return;
      if (!saved) {
        setStatus('unlinked');
        setFolderName(null);
        return;
      }
      handleRef.current = saved;
      setFolderName(saved.name);
      const granted = await verifyDirectoryPermission(saved, false);
      if (!active) return;
      setStatus(granted ? 'linked' : 'needs_permission');
    })();

    return () => {
      active = false;
    };
  }, [projectKey, supported]);

  const runSync = useCallback(
    async (forceFullResync = false) => {
      const currentState = stateRef.current;
      const handle = handleRef.current;
      if (!currentState || !handle || syncingRef.current) return;

      syncingRef.current = true;
      setStatus('syncing');
      setLastError(null);
      setSyncProgressPercent(6);
      const opId = startOperation('Syncing 22-folder Local Knowledge Base...', {
        percent: 6,
        group: 'browser-kb-sync',
      });
      try {
        const granted = await verifyDirectoryPermission(handle, false);
        if (!granted) {
          setStatus('needs_permission');
          return;
        }
        const outcome = await syncStateToBrowserDirectory({
          rootHandle: handle,
          state: currentState,
          includeCompanionNotes,
          skipDuplicates,
          syncedHashes: syncedHashesRef.current,
          forceFullResync,
          onProgress: (txt, pct) => {
            setSyncProgressText(txt);
            if (typeof pct === 'number') setSyncProgressPercent(pct);
            updateOperation(opId, { detail: txt, percent: pct });
          },
        });
        setSyncedDocCount(outcome.docCount);
        setSyncedBinaryCount(outcome.binaryCount);
        setLastWrittenFiles(outcome.writtenFiles);
        setLastSyncedAt(formatClockWithSeconds(new Date(), resolveEffectiveTimeZone(currentState)));
        setStatus('linked');
      } catch (err) {
        setLastError(err instanceof Error ? err.message : 'Local folder sync failed.');
        setStatus('error');
      } finally {
        finishOperation(opId);
        setSyncProgressText(null);
        setSyncProgressPercent(null);
        syncingRef.current = false;
      }
    },
    [includeCompanionNotes, skipDuplicates]
  );

  // Build compact fingerprint of all KB docs & site media so auto-sync triggers whenever anything is ingested or updated
  const kbSyncFingerprint = useMemo(() => {
    if (!state) return '';
    const docSig = state.kbDocuments.map(computeDocVersionHash).join('~');
    const evSig = state.siteEvidence.map((e) => `${e.id}:${e.imageUrl}:${e.videoUrl || ''}`).join('~');
    return `${state.projectId || ''}|${includeCompanionNotes}|${skipDuplicates}|${docSig}|${evSig}`;
  }, [state, includeCompanionNotes, skipDuplicates]);

  // Automatic real-time background sync whenever app KB updates while linked!
  useEffect(() => {
    if (!autoSyncEnabled || !state || !handleRef.current) return;
    if (status !== 'linked') return;
    const timer = window.setTimeout(() => {
      void runSync(false);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [kbSyncFingerprint, autoSyncEnabled, status, state, runSync]);

  const linkFolder = useCallback(async () => {
    setLastError(null);
    try {
      const picked = await pickLocalDirectory();
      const granted = await verifyDirectoryPermission(picked, true);
      if (!granted) {
        setLastError('Write permission was not granted for the selected folder.');
        return;
      }
      handleRef.current = picked;
      syncedHashesRef.current.clear();
      setFolderName(picked.name);
      await saveDirectoryHandle(projectKey, picked);
      setStatus('linked');
      await runSync(true);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return; // User cancelled folder picker dialog
      }
      if (isCrossOriginPickerError(err) || isEmbeddedIframe) {
        setNeedsStandaloneTab(true);
        setLastError(
          'Your browser blocks folder linking inside a preview window. Click "Open in New Tab to Link Folder" below to open the app in its own tab.'
        );
        setStatus('unlinked');
        return;
      }
      setLastError(err instanceof Error ? err.message : 'Unable to link local folder.');
      setStatus('error');
    }
  }, [isEmbeddedIframe, projectKey, runSync]);

  const reconnectFolder = useCallback(async () => {
    const handle = handleRef.current;
    if (!handle) {
      await linkFolder();
      return;
    }
    setLastError(null);
    try {
      const granted = await verifyDirectoryPermission(handle, true);
      if (!granted) {
        setLastError('Permission denied for saved folder. Click Link Local Folder to choose again.');
        setStatus('needs_permission');
        return;
      }
      setStatus('linked');
      await runSync(true);
    } catch (err) {
      if (isCrossOriginPickerError(err) || isEmbeddedIframe) {
        setNeedsStandaloneTab(true);
        setLastError(
          'Your browser blocks folder access inside a preview window. Open this screen in a new browser tab to reconnect.'
        );
        setStatus('needs_permission');
        return;
      }
      setLastError(err instanceof Error ? err.message : 'Unable to reconnect saved folder.');
      setStatus('error');
    }
  }, [isEmbeddedIframe, linkFolder, runSync]);

  const syncNow = useCallback(
    async (forceFullResync = true) => {
      if (!handleRef.current) {
        await linkFolder();
        return;
      }
      const granted = await verifyDirectoryPermission(handleRef.current, true);
      if (!granted) {
        setStatus('needs_permission');
        return;
      }
      await runSync(forceFullResync);
    },
    [linkFolder, runSync]
  );

  const unlinkFolder = useCallback(async () => {
    handleRef.current = null;
    syncedHashesRef.current.clear();
    await removeDirectoryHandle(projectKey);
    setFolderName(null);
    setLastSyncedAt(null);
    setSyncedDocCount(0);
    setSyncedBinaryCount(0);
    setLastWrittenFiles(0);
    setLastError(null);
    setStatus('unlinked');
  }, [projectKey]);

  return {
    supported,
    isEmbeddedIframe,
    needsStandaloneTab,
    status,
    folderName,
    autoSyncEnabled,
    includeCompanionNotes,
    skipDuplicates,
    lastSyncedAt,
    syncedDocCount,
    syncedBinaryCount,
    lastWrittenFiles,
    syncProgressText,
    syncProgressPercent,
    lastError,
    setAutoSyncEnabled,
    setIncludeCompanionNotes,
    setSkipDuplicates,
    linkFolder,
    reconnectFolder,
    syncNow,
    unlinkFolder,
  };
}
