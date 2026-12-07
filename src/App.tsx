import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Layers,
  FolderKanban,
  Bot,
  GitBranch,
  ShieldCheck,
  FileBarChart2,
  Camera,
  Video,
  Menu,
  X,
  FolderPlus,
  ArrowLeftRight,
  Network,
} from 'lucide-react';
import type {
  AgentWorkspaceRecord,
  ChatExecutedAction,
  DocumentStatus,
  DuplicateCaptureRecord,
  EmailContact,
  EmailGatewayConfig,
  EmailGatewayRuntimeStatus,
  EmailMessageRecord,
  ExecutiveReport,
  InputCategoryCode,
  KBDocument,
  KBFolderNumber,
  LocalKbMirrorRuntimeStatus,
  MeetingBotSettings,
  MeetingBrowserCapabilities,
  MeetingBrowserMode,
  MeetingSession,
  PlatformState,
  ProgressEmailDispatchResult,
  ProjectOrgMember,
  ProjectSummary,
  ProposedOrgMember,
  RegisterUpdate,
  ReportCadence,
  SiteLocation,
  WhatsAppContact,
  WhatsAppGatewayConfig,
  WhatsAppMessageRecord,
  WhatsAppRuntimeStatus,
  WorkspaceSection,
} from './types/pmo.ts';
import { OverviewView } from './components/OverviewView.tsx';
import {
  ProjectOrganizationView,
  type ApplyOrgImportResponse,
  type OrgMemberInputPayload,
  type ParsedOrgUploadResponse,
} from './components/ProjectOrganizationView.tsx';
import { DataCollectionView } from './components/DataCollectionView.tsx';
import { SiteCaptureView, type VisualQueueItemPayload } from './components/SiteCaptureView.tsx';
import { OnlineMeetingsView } from './components/OnlineMeetingsView.tsx';
import { KnowledgeBaseView } from './components/KnowledgeBaseView.tsx';
import { AgentsTeamView } from './components/AgentsTeamView.tsx';
import { CrossSourceReasoningView } from './components/CrossSourceReasoningView.tsx';
import { PMOControlView } from './components/PMOControlView.tsx';
import { ExecutiveReportsView } from './components/ExecutiveReportsView.tsx';
import { IngestModal } from './components/IngestModal.tsx';
import { PMOChatbotDrawer } from './components/PMOChatbotDrawer.tsx';
import { ProjectZoningModal } from './components/ProjectZoningModal.tsx';
import { NewProjectModal } from './components/NewProjectModal.tsx';
import { LaunchGateway } from './components/LaunchGateway.tsx';
import { ClientWorkspace } from './components/ClientWorkspace.tsx';
import { AgentAlertDrawer } from './components/AgentAlertDrawer.tsx';
import { useBrowserLocalKbSync } from './hooks/useBrowserLocalKbSync.ts';
import { finishOperation, startOperation, trackedFetch as fetch } from './utils/operationProgress.ts';
import {
  detectBrowserTimeZone,
  formatClockTime,
  getShortTimeZoneLabel,
  getTimeZoneOptions,
  resolveEffectiveTimeZone,
} from './utils/timeZone.ts';

type PortalMode = 'gateway' | 'client' | 'admin';

const NAV_ITEMS: {
  id: WorkspaceSection;
  label: string;
  levelTag: string;
  icon: typeof LayoutDashboard;
}[] = [
  { id: 'overview', label: 'Twin Overview', levelTag: 'All Layers', icon: LayoutDashboard },
  { id: 'organization', label: 'Organization', levelTag: 'Project Team', icon: Network },
  { id: 'collection', label: 'Data Collection', levelTag: 'Level 1', icon: Layers },
  { id: 'capture', label: 'Site Capture', levelTag: 'Field Link', icon: Camera },
  { id: 'meetings', label: 'Online Meetings', levelTag: 'Bot Option 1', icon: Video },
  { id: 'knowledge', label: 'Knowledge Base', levelTag: 'Level 2', icon: FolderKanban },
  { id: 'agents', label: 'AI PMO Team', levelTag: 'Level 3', icon: Bot },
  { id: 'reasoning', label: 'Reasoning Engine', levelTag: 'Level 3', icon: GitBranch },
  { id: 'control', label: 'PMO Control & Baselines', levelTag: 'Level 4', icon: ShieldCheck },
  { id: 'reports', label: 'Executive Reports', levelTag: 'Level 5', icon: FileBarChart2 },
];

function detectInitialPortalRoute(): {
  isField: boolean;
  locationId: string;
  portal: PortalMode;
  lockedClient: boolean;
  section: WorkspaceSection;
  kbTab: 'documents' | 'zoning' | 'sync';
} {
  if (typeof window === 'undefined') {
    return {
      isField: false,
      locationId: '',
      portal: 'gateway',
      lockedClient: false,
      section: 'overview',
      kbTab: 'documents',
    };
  }
  const params = new URLSearchParams(window.location.search);
  const byQuery = params.get('field-capture') === '1' || params.get('mode') === 'field-capture';
  const byPath = window.location.pathname.replace(/\/+$/, '').endsWith('/field-capture');
  const locationId = params.get('location') || params.get('locationId') || '';
  const rawPortal = (params.get('portal') || '').toLowerCase();
  const portal: PortalMode =
    rawPortal === 'client' ? 'client' : rawPortal === 'admin' || rawPortal === 'backend' ? 'admin' : 'gateway';
  const lockedClient = params.get('locked') === '1';
  const rawSection = (params.get('section') || '').toLowerCase() as WorkspaceSection;
  const validSections = new Set<WorkspaceSection>(NAV_ITEMS.map((i) => i.id));
  const section: WorkspaceSection = validSections.has(rawSection) ? rawSection : 'overview';
  const rawKbTab = (params.get('kbTab') || '').toLowerCase();
  const kbTab: 'documents' | 'zoning' | 'sync' =
    rawKbTab === 'sync' ? 'sync' : rawKbTab === 'zoning' ? 'zoning' : 'documents';
  return { isField: byQuery || byPath, locationId, portal, lockedClient, section, kbTab };
}

export default function App() {
  const initialRoute = detectInitialPortalRoute();
  const [state, setState] = useState<PlatformState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [portalMode, setPortalMode] = useState<PortalMode>(initialRoute.portal);
  const [lockedClientMode] = useState<boolean>(initialRoute.lockedClient);
  const [fieldMode, setFieldMode] = useState<boolean>(initialRoute.isField);
  const [fieldLocationId, setFieldLocationId] = useState<string>(initialRoute.locationId);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>(initialRoute.section);
  const [focusedAgentId, setFocusedAgentId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [ingestCategory, setIngestCategory] = useState<InputCategoryCode>('I');
  const [emailStatus, setEmailStatus] = useState<EmailGatewayRuntimeStatus | null>(null);
  const [whatsappStatus, setWhatsappStatus] = useState<WhatsAppRuntimeStatus | null>(null);
  const [serverKbMirrorStatus, setServerKbMirrorStatus] = useState<LocalKbMirrorRuntimeStatus | null>(null);
  const browserKbSync = useBrowserLocalKbSync(state);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('prj-default');
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [switchingProject, setSwitchingProject] = useState(false);
  const [zoningModal, setZoningModal] = useState<{
    open: boolean;
    mode: 'suggest' | 'manual' | 'excel';
    editingLocation?: SiteLocation | null;
  }>({ open: false, mode: 'suggest', editingLocation: null });
  const [operatorName, setOperatorName] = useState<string>(() => {
    if (typeof window === 'undefined') return 'PMO Reviewer';
    try {
      return window.localStorage.getItem('pmo-operator-name') || 'PMO Reviewer';
    } catch {
      return 'PMO Reviewer';
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem('pmo-operator-name', operatorName || 'PMO Reviewer');
    } catch {
      // Ignore storage errors
    }
  }, [operatorName]);

  const [liveNow, setLiveNow] = useState<Date>(() => new Date());
  const detectedBrowserTimeZone = useMemo(() => detectBrowserTimeZone(), []);
  const timeZoneOptions = useMemo(
    () => getTimeZoneOptions(detectedBrowserTimeZone),
    [detectedBrowserTimeZone]
  );
  const lastAutoSyncedKeyRef = useRef<string>('');

  useEffect(() => {
    const id = window.setInterval(() => setLiveNow(new Date()), 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!state) return;
    if (state.timeZoneMode === 'manual') return;
    if (state.timeZone === detectedBrowserTimeZone) return;
    const syncKey = `${state.projectId || activeProjectId}:${detectedBrowserTimeZone}`;
    if (lastAutoSyncedKeyRef.current === syncKey) return;
    lastAutoSyncedKeyRef.current = syncKey;

    let cancelled = false;
    void fetch('/api/settings/timezone', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Skip-Progress': '1',
      },
      body: JSON.stringify({
        timeZone: detectedBrowserTimeZone,
        mode: 'auto',
        silent: true,
      }),
    })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { state?: PlatformState };
        if (!cancelled && data.state) {
          setState(data.state);
        }
      })
      .catch(() => {
        // Retry allowed on next state load if transient error occurred
        lastAutoSyncedKeyRef.current = '';
      });

    return () => {
      cancelled = true;
    };
  }, [state, activeProjectId, detectedBrowserTimeZone]);

  const actorHeader = () => ({
    'x-pmo-actor': operatorName.trim() || 'PMO Reviewer',
  });

  const handleUpdateTimeZone = async (timeZone: string, mode: 'auto' | 'manual') => {
    const res = await fetch('/api/settings/timezone', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({
        timeZone,
        mode,
        silent: false,
        actor: operatorName.trim() || 'PMO Reviewer',
      }),
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Failed to update application time setting');
    setState(data.state);
  };

  const activeTimeZone = resolveEffectiveTimeZone(state);
  const selectedTimeZoneValue = state?.timeZoneMode === 'manual' ? activeTimeZone : '__auto__';

  const openZoningModal = (
    mode: 'suggest' | 'manual' | 'excel' = 'suggest',
    editingLocation?: SiteLocation | null
  ) => {
    setZoningModal({ open: true, mode, editingLocation: editingLocation ?? null });
  };

  async function parseApiJson<T>(res: Response, fallbackError: string): Promise<T> {
    const text = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      data = null;
    }

    if (!res.ok) {
      if (data && typeof data.error === 'string') {
        throw new Error(data.error);
      }
      if (res.status === 413) {
        throw new Error('Uploaded media payload exceeded server limit. Try a smaller file or shorter video clip.');
      }
      throw new Error(`${fallbackError} (HTTP ${res.status})`);
    }

    if (!data) {
      const trimmed = text.trim().toLowerCase();
      if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
        throw new Error(`${fallbackError}: server gateway returned an HTML warmup or error page. Please retry in a few seconds.`);
      }
      throw new Error(`${fallbackError}: server returned a non-JSON response.`);
    }

    return data as T;
  }

  useEffect(() => {
    let active = true;
    async function loadInitialState() {
      const bootOpId = startOperation('Loading Project Digital Twin...', { group: 'boot' });
      let lastErr: unknown;
      try {
        for (let attempt = 1; attempt <= 4; attempt++) {
          try {
            const [res, emailRes, projectsRes, waRes, mirrorRes] = await Promise.all([
              fetch('/api/state', { headers: { Accept: 'application/json' } }),
              fetch('/api/email/status', { headers: { Accept: 'application/json' } }).catch(() => null),
              fetch('/api/projects', { headers: { Accept: 'application/json' } }).catch(() => null),
              fetch('/api/whatsapp/status', { headers: { Accept: 'application/json' } }).catch(() => null),
              fetch('/api/kb/mirror/status', { headers: { Accept: 'application/json' } }).catch(() => null),
            ]);
            const data = await parseApiJson<PlatformState>(res, 'Failed to load Digital Twin state');
            let nextEmailStatus: EmailGatewayRuntimeStatus | null = null;
            if (emailRes && emailRes.ok) {
              try {
                nextEmailStatus = (await emailRes.json()) as EmailGatewayRuntimeStatus;
              } catch {
                nextEmailStatus = null;
              }
            }
            let nextWaStatus: WhatsAppRuntimeStatus | null = null;
            if (waRes && waRes.ok) {
              try {
                nextWaStatus = (await waRes.json()) as WhatsAppRuntimeStatus;
              } catch {
                nextWaStatus = null;
              }
            }
            let nextMirrorStatus: LocalKbMirrorRuntimeStatus | null = null;
            if (mirrorRes && mirrorRes.ok) {
              try {
                nextMirrorStatus = (await mirrorRes.json()) as LocalKbMirrorRuntimeStatus;
              } catch {
                nextMirrorStatus = null;
              }
            }
            let nextProjects: ProjectSummary[] = [];
            let nextActiveId = data.projectId || 'prj-default';
            if (projectsRes && projectsRes.ok) {
              try {
                const prjData = (await projectsRes.json()) as {
                  activeProjectId?: string;
                  projects?: ProjectSummary[];
                };
                if (Array.isArray(prjData.projects)) nextProjects = prjData.projects;
                if (prjData.activeProjectId) nextActiveId = prjData.activeProjectId;
              } catch {
                // ignore projects fetch parse issue
              }
            }
            if (active) {
              setState(data);
              if (nextEmailStatus) setEmailStatus(nextEmailStatus);
              if (nextWaStatus) setWhatsappStatus(nextWaStatus);
              if (nextMirrorStatus) setServerKbMirrorStatus(nextMirrorStatus);
              if (nextProjects.length > 0) setProjects(nextProjects);
              setActiveProjectId(nextActiveId);
              setLoadError(null);
              setLoading(false);
            }
            return;
          } catch (err) {
            lastErr = err;
            if (attempt < 4) {
              await new Promise((r) => setTimeout(r, 900));
            }
          }
        }
        if (active) {
          setLoadError(lastErr instanceof Error ? lastErr.message : 'Unable to reach server.');
          setLoading(false);
        }
      } finally {
        finishOperation(bootOpId);
      }
    }
    loadInitialState();

    const refreshQuietly = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const [res, emailRes, projectsRes, waRes, mirrorRes] = await Promise.all([
          fetch('/api/state', { headers: { Accept: 'application/json' } }),
          fetch('/api/email/status', { headers: { Accept: 'application/json' } }).catch(() => null),
          fetch('/api/projects', { headers: { Accept: 'application/json' } }).catch(() => null),
          fetch('/api/whatsapp/status', { headers: { Accept: 'application/json' } }).catch(() => null),
          fetch('/api/kb/mirror/status', { headers: { Accept: 'application/json' } }).catch(() => null),
        ]);
        if (!res.ok) return;
        const fresh = (await res.json()) as PlatformState;
        if (active && fresh && Array.isArray(fresh.agents)) {
          setState(fresh);
        }
        if (active && emailRes && emailRes.ok) {
          const freshEmail = (await emailRes.json()) as EmailGatewayRuntimeStatus;
          setEmailStatus(freshEmail);
        }
        if (active && waRes && waRes.ok) {
          const freshWa = (await waRes.json()) as WhatsAppRuntimeStatus;
          setWhatsappStatus(freshWa);
        }
        if (active && mirrorRes && mirrorRes.ok) {
          const freshMirror = (await mirrorRes.json()) as LocalKbMirrorRuntimeStatus;
          setServerKbMirrorStatus(freshMirror);
        }
        if (active && projectsRes && projectsRes.ok) {
          const freshPrj = (await projectsRes.json()) as {
            activeProjectId?: string;
            projects?: ProjectSummary[];
          };
          if (Array.isArray(freshPrj.projects)) setProjects(freshPrj.projects);
          if (freshPrj.activeProjectId) setActiveProjectId(freshPrj.activeProjectId);
        }
      } catch {
        // Ignore transient background refresh failures
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshQuietly();
      }
    };
    const onFocus = () => {
      void refreshQuietly();
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const intervalId = window.setInterval(refreshQuietly, 15000);

    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(intervalId);
    };
  }, []);

  const handleSyncConnector = async (connectorId: string) => {
    const res = await fetch('/api/connectors/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectorId }),
    });
    const data = await parseApiJson<{ connector: PlatformState['connectors'][number]; inputCategories: PlatformState['inputCategories'] }>(
      res,
      'Sync failed'
    );
    setState((prev) =>
      prev
        ? {
            ...prev,
            connectors: prev.connectors.map((c) => (c.id === connectorId ? data.connector : c)),
            inputCategories: data.inputCategories,
          }
        : prev
    );
  };

  const handleRunReasoning = async (payload: {
    title: string;
    sourceSystem: string;
    inputCategory: InputCategoryCode;
    contractor: string;
    area: string;
    discipline: string;
    payload: string;
  }): Promise<string> => {
    const res = await fetch('/api/reason', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ state: PlatformState; chain: { id: string } }>(res, 'Multi-agent reasoning failed');
    setState(data.state);
    return data.chain.id;
  };

  const handleAnalyzeVisual = async (evidenceId: string, fieldNote: string) => {
    const res = await fetch('/api/site-evidence/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ evidenceId, fieldNote, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ evidence: PlatformState['siteEvidence'][number]; state: PlatformState }>(
      res,
      'Visual inspection failed'
    );
    setState(data.state);
  };

  const handleIngestVisualBatch = async (payload: {
    items: VisualQueueItemPayload[];
    uploadMode?: 'base_case' | 'change_detection';
    matchingMode?: 'auto' | 'manual';
    baseCaseEvidenceId?: string;
    defaultLocationId?: string;
    captureSource?: string;
  }): Promise<{
    batchId: string;
    evidenceList: PlatformState['siteEvidence'];
    ignoredDuplicates?: DuplicateCaptureRecord[];
    report?: ExecutiveReport;
    emailDispatch?: ProgressEmailDispatchResult;
    warnings?: string[];
  }> => {
    const res = await fetch('/api/site-evidence/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      batchId: string;
      evidenceList: PlatformState['siteEvidence'];
      ignoredDuplicates?: DuplicateCaptureRecord[];
      report?: ExecutiveReport;
      emailDispatch?: ProgressEmailDispatchResult;
      warnings?: string[];
      state: PlatformState;
    }>(res, 'Site media ingestion failed');
    setState(data.state);
    return {
      batchId: data.batchId,
      evidenceList: data.evidenceList,
      ignoredDuplicates: data.ignoredDuplicates,
      report: data.report,
      emailDispatch: data.emailDispatch,
      warnings: data.warnings,
    };
  };

  const handleCheckSessionDuplicates = async (payload: {
    items: {
      title: string;
      locationId: string;
      viewpointTag?: string;
      area: string;
      mediaDataUrl?: string;
      keyframeDataUrl?: string;
    }[];
    defaultLocationId?: string;
  }) => {
    const res = await fetch('/api/site-evidence/check-duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseApiJson<{
      items: {
        index: number;
        isDuplicate: boolean;
        duplicateOfIndex?: number;
        duplicateOfExistingKbRef?: string;
        duplicateOfExistingTitle?: string;
        partLabel: string;
        reason: string;
      }[];
    }>(res, 'Session duplicate check failed');
  };

  const handlePromoteBaseCase = async (evidenceId: string) => {
    const res = await fetch(`/api/site-evidence/${encodeURIComponent(evidenceId)}/promote-base-case`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Promote to Base Case failed');
    setState(data.state);
  };

  const handleCleanDuplicates = async (includeVisualAi = false) => {
    const res = await fetch('/api/site-evidence/clean-duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ includeVisualAi, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      duplicatesFound: number;
      cleanedEvidenceCount: number;
      cleanedKbCount: number;
      state: PlatformState;
    }>(res, 'Duplicate scan failed');
    setState(data.state);
    return {
      duplicatesFound: data.duplicatesFound,
      cleanedEvidenceCount: data.cleanedEvidenceCount,
      cleanedKbCount: data.cleanedKbCount,
    };
  };

  const handleCreateLocation = async (payload: {
    name: string;
    sector: string;
    level: string;
    defaultDiscipline: string;
    defaultContractor: string;
    viewpointHint?: string;
  }): Promise<SiteLocation> => {
    const res = await fetch('/api/locations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ location: SiteLocation; state: PlatformState }>(res, 'Failed to add location');
    setState(data.state);
    return data.location;
  };

  const handleDeleteLocation = async (locationId: string) => {
    const res = await fetch(`/api/locations/${locationId}`, {
      method: 'DELETE',
      headers: { ...actorHeader() },
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Failed to delete location');
    setState(data.state);
  };

  const handleSuggestLocation = async (payload: {
    mediaDataUrl?: string;
    keyframeDataUrl?: string;
    fileName?: string;
  }) => {
    const res = await fetch('/api/site-evidence/suggest-location', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return parseApiJson<{
      locationId: string;
      locationName: string;
      confidence: string;
      reason: string;
    }>(res, 'AI location suggestion failed');
  };

  const handleAddWorkspaceRecord = async (
    agentId: string,
    record: {
      code: string;
      title: string;
      category: string;
      areaOrRef: string;
      metricOrImpact: string;
      owner: string;
      status: AgentWorkspaceRecord['status'];
    }
  ) => {
    const res = await fetch(`/api/agents/${agentId}/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...record, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Failed to add workspace record');
    setState(data.state);
  };

  const handleGenerateReport = async (cadence: ReportCadence): Promise<ExecutiveReport> => {
    const res = await fetch('/api/reports/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ cadence, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ report: ExecutiveReport; reports: ExecutiveReport[]; state?: PlatformState }>(
      res,
      'Report synthesis failed'
    );
    setState((prev) => (data.state ? data.state : prev ? { ...prev, reports: data.reports } : prev));
    return data.report;
  };

  const handlePatchAction = async (
    type: 'task' | 'notification' | 'clarification' | 'register' | 'agent',
    id: string,
    payload?: { approvalState?: RegisterUpdate['approvalState']; note?: string }
  ) => {
    const res = await fetch(`/api/actions/${type}/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({
        ...(payload || {}),
        actor: operatorName.trim() || 'PMO Reviewer',
      }),
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Update failed');
    setState(data.state);
  };

  const handleUpdateKBDocStatus = async (
    docId: string,
    payload: { status: DocumentStatus; note?: string }
  ) => {
    const res = await fetch(`/api/kb/${encodeURIComponent(docId)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({
        status: payload.status,
        note: payload.note,
        actor: operatorName.trim() || 'PMO Reviewer',
      }),
    });
    const data = await parseApiJson<{ document: KBDocument; state: PlatformState }>(
      res,
      'Document review status update failed'
    );
    setState(data.state);
  };

  const handleUploadKBFile = async (payload: {
    fileName: string;
    mimeType: string;
    dataUrl: string;
    relativePath?: string;
    folderNumber?: KBFolderNumber | '';
    discipline?: string;
    contractor?: string;
    area?: string;
  }): Promise<KBDocument> => {
    const res = await fetch('/api/kb/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      document: KBDocument;
      duplicate?: boolean;
      message?: string;
      state: PlatformState;
    }>(res, 'Local file upload failed');
    setState(data.state);
    if (data.duplicate && data.document) {
      return Object.assign({}, data.document, {
        _duplicateSkipped: true,
        _duplicateMessage: data.message,
      });
    }
    return data.document;
  };

  const handleAttachKBFile = async (
    docId: string,
    payload: {
      fileName: string;
      mimeType: string;
      dataUrl: string;
      relativePath?: string;
    }
  ): Promise<KBDocument> => {
    const res = await fetch(`/api/kb/${docId}/attach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ document: KBDocument; state: PlatformState }>(res, 'Local file link failed');
    setState(data.state);
    return data.document;
  };

  const handleRefreshServerKbMirror = useCallback(async () => {
    try {
      const res = await fetch('/api/kb/mirror/status', { headers: { Accept: 'application/json' } });
      if (!res.ok) return;
      const data = (await res.json()) as LocalKbMirrorRuntimeStatus;
      setServerKbMirrorStatus(data);
    } catch {
      // Ignore transient mirror status errors
    }
  }, []);

  const handleUpdateServerKbMirrorSettings = async (payload: {
    serverMirrorEnabled?: boolean;
    folderSubpath?: string;
    includeCompanionNotes?: boolean;
    skipDuplicates?: boolean;
  }): Promise<{
    status: LocalKbMirrorRuntimeStatus;
    syncOutcome?: { writtenCount: number; docCount: number; binaryCount: number } | null;
  }> => {
    const res = await fetch('/api/kb/mirror/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      status: LocalKbMirrorRuntimeStatus;
      syncOutcome?: { writtenCount: number; docCount: number; binaryCount: number } | null;
      state: PlatformState;
    }>(res, 'Failed to update server KB mirror settings');
    setServerKbMirrorStatus(data.status);
    setState(data.state);
    return { status: data.status, syncOutcome: data.syncOutcome };
  };

  const handleTriggerServerKbMirrorSync = async (): Promise<{
    status: LocalKbMirrorRuntimeStatus;
    writtenCount: number;
    docCount: number;
    binaryCount: number;
  }> => {
    const res = await fetch('/api/kb/mirror/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      status: LocalKbMirrorRuntimeStatus;
      writtenCount: number;
      docCount: number;
      binaryCount: number;
      state: PlatformState;
    }>(res, 'Server KB mirror sync failed');
    setServerKbMirrorStatus(data.status);
    setState(data.state);
    return {
      status: data.status,
      writtenCount: data.writtenCount,
      docCount: data.docCount,
      binaryCount: data.binaryCount,
    };
  };

  const handleSendChatMessage = async (payload: {
    message: string;
    history: { role: 'user' | 'model'; text: string }[];
    agentId: string;
  }): Promise<{
    reply: string;
    agentName: string;
    timestamp: string;
    executedActions?: ChatExecutedAction[];
  }> => {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      reply: string;
      agentName: string;
      timestamp: string;
      executedActions?: ChatExecutedAction[];
      state?: PlatformState;
    }>(res, 'PMO chatbot query failed');
    if (data.state) {
      setState(data.state);
    }
    return {
      reply: data.reply,
      agentName: data.agentName,
      timestamp: data.timestamp,
      executedActions: data.executedActions,
    };
  };

  const handleNavigateFromChatAction = (action: ChatExecutedAction) => {
    if (action.targetSection === 'agents') {
      setFocusedAgentId(action.agentId);
    }
    setActiveSection(action.targetSection);
  };

  const handleUpdateProject = async (projectName: string, projectCode?: string) => {
    const res = await fetch('/api/project', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ projectName, projectCode, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Failed to update project name');
    setState(data.state);
    void syncEmailAndStateQuietly();
  };

  const handleCreateProject = async (payload: {
    projectName: string;
    projectCode?: string;
    startEmpty: boolean;
    copyEmailContacts: boolean;
  }) => {
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      activeProjectId: string;
      projects: ProjectSummary[];
      state: PlatformState;
    }>(res, 'Failed to create new project');
    setState(data.state);
    setProjects(data.projects);
    setActiveProjectId(data.activeProjectId);
    setFocusedAgentId(null);
    setActiveSection('overview');
  };

  const handleSwitchProject = async (projectId: string) => {
    if (!projectId || projectId === activeProjectId) return;
    setSwitchingProject(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...actorHeader() },
        body: JSON.stringify({ actor: operatorName.trim() || 'PMO Reviewer' }),
      });
      const data = await parseApiJson<{
        activeProjectId: string;
        projects: ProjectSummary[];
        state: PlatformState;
      }>(res, 'Failed to switch project');
      setState(data.state);
      setProjects(data.projects);
      setActiveProjectId(data.activeProjectId);
      setFocusedAgentId(null);
    } finally {
      setSwitchingProject(false);
    }
  };

  const handleDeleteProject = async (projectId: string) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
      headers: { ...actorHeader() },
    });
    const data = await parseApiJson<{
      activeProjectId: string;
      projects: ProjectSummary[];
      state: PlatformState;
    }>(res, 'Failed to delete project');
    setState(data.state);
    setProjects(data.projects);
    setActiveProjectId(data.activeProjectId);
  };

  const syncEmailAndStateQuietly = async () => {
    try {
      const [stateRes, emailRes, projectsRes] = await Promise.all([
        fetch('/api/state', { headers: { Accept: 'application/json' } }),
        fetch('/api/email/status', { headers: { Accept: 'application/json' } }),
        fetch('/api/projects', { headers: { Accept: 'application/json' } }),
      ]);
      if (stateRes.ok) {
        const freshState = (await stateRes.json()) as PlatformState;
        setState(freshState);
      }
      if (emailRes.ok) {
        const freshEmail = (await emailRes.json()) as EmailGatewayRuntimeStatus;
        setEmailStatus(freshEmail);
      }
      if (projectsRes.ok) {
        const freshPrj = (await projectsRes.json()) as {
          activeProjectId?: string;
          projects?: ProjectSummary[];
        };
        if (Array.isArray(freshPrj.projects)) setProjects(freshPrj.projects);
        if (freshPrj.activeProjectId) setActiveProjectId(freshPrj.activeProjectId);
      }
    } catch {
      // Ignore secondary refresh failures
    }
  };

  const handleUpdateEmailSettings = async (
    settings: Partial<
      Pick<
        EmailGatewayConfig,
        | 'fromName'
        | 'defaultRecipients'
        | 'progressReportRecipients'
        | 'autoPollEnabled'
        | 'pollIntervalSeconds'
        | 'autoReasonOnInbound'
        | 'autoReplyEnabled'
        | 'autoSendSiteProgressEmail'
      >
    >
  ) => {
    const res = await fetch('/api/email/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    const data = await parseApiJson<{ status: EmailGatewayRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to update mailbox settings'
    );
    setEmailStatus(data.status);
    setState(data.state);
  };

  const handleAddEmailContact = async (payload: {
    name: string;
    email: string;
    role: string;
    canTriggerActions: boolean;
    photoDataUrl?: string;
    employmentNumber?: string;
    idNumber?: string;
  }): Promise<EmailContact> => {
    const res = await fetch('/api/email/contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await parseApiJson<{ contact: EmailContact; state: PlatformState }>(
      res,
      'Failed to add contact to directory'
    );
    setState(data.state);
    return data.contact;
  };

  const handleUpdateEmailContact = async (
    id: string,
    patch: Partial<
      Pick<EmailContact, 'name' | 'email' | 'role' | 'canTriggerActions' | 'photoUrl' | 'employmentNumber' | 'idNumber'>
    > & { photoDataUrl?: string }
  ) => {
    const res = await fetch(`/api/email/contacts/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await parseApiJson<{ status: EmailGatewayRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to update contact'
    );
    setEmailStatus(data.status);
    setState(data.state);
  };

  const handleDeleteEmailContact = async (id: string) => {
    const res = await fetch(`/api/email/contacts/${id}`, {
      method: 'DELETE',
    });
    const data = await parseApiJson<{ status: EmailGatewayRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to remove contact'
    );
    setEmailStatus(data.status);
    setState(data.state);
  };

  const handleTestEmailConnection = async (): Promise<{ imapDetail: string; smtpDetail: string }> => {
    try {
      const res = await fetch('/api/email/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await parseApiJson<{
        imapDetail: string;
        smtpDetail: string;
        status: EmailGatewayRuntimeStatus;
        state: PlatformState;
      }>(res, 'Mailbox connection test failed');
      setEmailStatus(data.status);
      setState(data.state);
      return { imapDetail: data.imapDetail, smtpDetail: data.smtpDetail };
    } catch (err) {
      await syncEmailAndStateQuietly();
      throw err;
    }
  };

  const handlePollInbox = async (): Promise<{
    polledCount: number;
    ingested: EmailMessageRecord[];
    skippedDuplicates: number;
    ignoredUnauthorized: number;
  }> => {
    try {
      const res = await fetch('/api/email/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxMessages: 12 }),
      });
      const data = await parseApiJson<{
        polledCount: number;
        ingested: EmailMessageRecord[];
        skippedDuplicates: number;
        ignoredUnauthorized: number;
        status: EmailGatewayRuntimeStatus;
        state: PlatformState;
      }>(res, 'Inbox poll failed');
      setEmailStatus(data.status);
      setState(data.state);
      return {
        polledCount: data.polledCount,
        ingested: data.ingested,
        skippedDuplicates: data.skippedDuplicates,
        ignoredUnauthorized: data.ignoredUnauthorized ?? 0,
      };
    } catch (err) {
      await syncEmailAndStateQuietly();
      throw err;
    }
  };

  const handleClearEmails = async (): Promise<{ clearedCount: number }> => {
    const res = await fetch('/api/email/messages', { method: 'DELETE' });
    const data = await parseApiJson<{
      clearedCount: number;
      status: EmailGatewayRuntimeStatus;
      state: PlatformState;
    }>(res, 'Failed to clear standalone mailbox emails');
    setEmailStatus(data.status);
    setState(data.state);
    return { clearedCount: data.clearedCount ?? 0 };
  };

  const handleSendEmail = async (payload: { to: string; subject: string; body: string }): Promise<EmailMessageRecord> => {
    try {
      const res = await fetch('/api/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await parseApiJson<{
        record: EmailMessageRecord;
        status: EmailGatewayRuntimeStatus;
        state: PlatformState;
      }>(res, 'Failed to send email');
      setEmailStatus(data.status);
      setState(data.state);
      return data.record;
    } catch (err) {
      await syncEmailAndStateQuietly();
      throw err;
    }
  };

  const handleEmailReport = async (reportId: string, to: string): Promise<EmailMessageRecord> => {
    try {
      const res = await fetch('/api/email/send-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reportId, to }),
      });
      const data = await parseApiJson<{
        record: EmailMessageRecord;
        status: EmailGatewayRuntimeStatus;
        state: PlatformState;
      }>(res, 'Failed to email executive report');
      setEmailStatus(data.status);
      setState(data.state);
      return data.record;
    } catch (err) {
      await syncEmailAndStateQuietly();
      throw err;
    }
  };

  const handleEmailControlItem = async (
    entityType: 'notification' | 'clarification',
    entityId: string,
    to: string
  ): Promise<EmailMessageRecord> => {
    try {
      const res = await fetch('/api/email/send-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityType, entityId, to }),
      });
      const data = await parseApiJson<{
        record: EmailMessageRecord;
        status: EmailGatewayRuntimeStatus;
        state: PlatformState;
      }>(res, 'Failed to email governance item');
      setEmailStatus(data.status);
      setState(data.state);
      return data.record;
    } catch (err) {
      await syncEmailAndStateQuietly();
      throw err;
    }
  };

  const handleJoinMeeting = async (payload: {
    joinUrl: string;
    title?: string;
    botDisplayName?: string;
    browserMode?: MeetingBrowserMode;
    scheduledStart?: string;
  }): Promise<MeetingSession> => {
    const res = await fetch('/api/meetings/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await parseApiJson<{ session: MeetingSession; state: PlatformState }>(
      res,
      'Failed to launch meeting bot'
    );
    setState(data.state);
    return data.session;
  };

  const handleUpdateMeetingSettings = async (
    patch: Partial<MeetingBotSettings>
  ): Promise<{ settings: MeetingBotSettings; capabilities: MeetingBrowserCapabilities }> => {
    const res = await fetch('/api/meetings/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...patch, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      settings: MeetingBotSettings;
      capabilities: MeetingBrowserCapabilities;
      state: PlatformState;
    }>(res, 'Failed to update meeting browser settings');
    setState(data.state);
    return { settings: data.settings, capabilities: data.capabilities };
  };

  const handleOpenMeetingLoginBrowser = async (startUrl?: string): Promise<{ message: string }> => {
    const res = await fetch('/api/meetings/open-login-browser', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ startUrl }),
    });
    return parseApiJson<{ message: string }>(res, 'Failed to open desktop sign-in browser');
  };

  const handleLeaveMeeting = async (id: string) => {
    const res = await fetch(`/api/meetings/${encodeURIComponent(id)}/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Failed to leave meeting');
    setState(data.state);
  };

  const handleCancelMeeting = async (id: string) => {
    const res = await fetch(`/api/meetings/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Failed to cancel meeting');
    setState(data.state);
  };

  const handleDeleteMeeting = async (id: string) => {
    const res = await fetch(`/api/meetings/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await parseApiJson<{ state: PlatformState }>(res, 'Failed to delete meeting session');
    setState(data.state);
  };

  const handleRefreshWhatsAppStatus = async () => {
    try {
      const res = await fetch('/api/whatsapp/status', { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const fresh = (await res.json()) as WhatsAppRuntimeStatus;
        setWhatsappStatus(fresh);
      }
    } catch {
      // Ignore transient poll error
    }
  };

  const handleConnectWhatsApp = async (forceFreshQr = false) => {
    const res = await fetch('/api/whatsapp/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ forceFreshQr, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ status: WhatsAppRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to start WhatsApp Web pairing'
    );
    setWhatsappStatus(data.status);
    setState(data.state);
  };

  const handleDisconnectWhatsApp = async (clearAuth = true) => {
    const res = await fetch('/api/whatsapp/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ clearAuth, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ status: WhatsAppRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to unlink WhatsApp device'
    );
    setWhatsappStatus(data.status);
    setState(data.state);
  };

  const handleUpdateWhatsAppSettings = async (
    patch: Partial<
      Pick<
        WhatsAppGatewayConfig,
        'autoReplyEnabled' | 'autoIngestToKb' | 'ignoreGroupMessages' | 'autoConnectOnBoot'
      >
    >
  ) => {
    const res = await fetch('/api/whatsapp/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...patch, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ status: WhatsAppRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to update WhatsApp settings'
    );
    setWhatsappStatus(data.status);
    setState(data.state);
  };

  const handleAddWhatsAppContact = async (payload: {
    name: string;
    phone: string;
    role: string;
    allowAutoReply: boolean;
    canTriggerActions: boolean;
    receiveAlerts: boolean;
    photoDataUrl?: string;
    employmentNumber?: string;
    idNumber?: string;
  }): Promise<WhatsAppContact> => {
    const res = await fetch('/api/whatsapp/contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      contact: WhatsAppContact;
      status: WhatsAppRuntimeStatus;
      state: PlatformState;
    }>(res, 'Failed to add authorized WhatsApp number');
    setWhatsappStatus(data.status);
    setState(data.state);
    return data.contact;
  };

  const handleUpdateWhatsAppContact = async (
    id: string,
    patch: Partial<
      Pick<
        WhatsAppContact,
        | 'name'
        | 'phone'
        | 'role'
        | 'allowAutoReply'
        | 'canTriggerActions'
        | 'receiveAlerts'
        | 'photoUrl'
        | 'employmentNumber'
        | 'idNumber'
      >
    > & { photoDataUrl?: string }
  ) => {
    const res = await fetch(`/api/whatsapp/contacts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...patch, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ status: WhatsAppRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to update authorized WhatsApp contact'
    );
    setWhatsappStatus(data.status);
    setState(data.state);
  };

  const handleDeleteWhatsAppContact = async (id: string) => {
    const res = await fetch(`/api/whatsapp/contacts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { ...actorHeader() },
    });
    const data = await parseApiJson<{ status: WhatsAppRuntimeStatus; state: PlatformState }>(
      res,
      'Failed to remove authorized WhatsApp contact'
    );
    setWhatsappStatus(data.status);
    setState(data.state);
  };

  const handleSendWhatsAppMessage = async (payload: {
    contactId: string;
    message: string;
  }): Promise<WhatsAppMessageRecord> => {
    const res = await fetch('/api/whatsapp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{
      record: WhatsAppMessageRecord;
      status: WhatsAppRuntimeStatus;
      state: PlatformState;
    }>(res, 'Failed to send WhatsApp message');
    setWhatsappStatus(data.status);
    setState(data.state);
    return data.record;
  };

  const handleClearWhatsAppMessages = async (): Promise<{ clearedCount: number }> => {
    const res = await fetch('/api/whatsapp/messages', {
      method: 'DELETE',
      headers: { ...actorHeader() },
    });
    const data = await parseApiJson<{
      clearedCount: number;
      status: WhatsAppRuntimeStatus;
      state: PlatformState;
    }>(res, 'Failed to clear WhatsApp log');
    setWhatsappStatus(data.status);
    setState(data.state);
    return { clearedCount: data.clearedCount ?? 0 };
  };

  const handleRefreshFullState = async () => {
    await syncEmailAndStateQuietly();
  };

  const handleCreateOrgMember = async (payload: OrgMemberInputPayload): Promise<ProjectOrgMember> => {
    const res = await fetch('/api/organization/members', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ member: ProjectOrgMember; state: PlatformState }>(
      res,
      'Failed to add organization position'
    );
    setState(data.state);
    return data.member;
  };

  const handleUpdateOrgMember = async (
    id: string,
    payload: Partial<OrgMemberInputPayload>
  ): Promise<ProjectOrgMember> => {
    const res = await fetch(`/api/organization/members/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<{ member: ProjectOrgMember; state: PlatformState }>(
      res,
      'Failed to update organization position'
    );
    setState(data.state);
    return data.member;
  };

  const handleDeleteOrgMember = async (id: string): Promise<void> => {
    const res = await fetch(`/api/organization/members/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { ...actorHeader() },
    });
    const data = await parseApiJson<{ removedId: string; state: PlatformState }>(
      res,
      'Failed to remove organization position'
    );
    setState(data.state);
  };

  const handleParseOrgUpload = async (payload: {
    fileName: string;
    mimeType: string;
    dataUrl: string;
  }): Promise<ParsedOrgUploadResponse> => {
    const res = await fetch('/api/organization/parse-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify(payload),
    });
    return parseApiJson<ParsedOrgUploadResponse>(res, 'Failed to parse organization structure file');
  };

  const handleApplyOrgImport = async (payload: {
    members: ProposedOrgMember[];
    mode: 'merge' | 'replace';
    sourceType: 'Excel Import' | 'AI Extracted';
    sourceFileName?: string;
    archiveToKb?: boolean;
    sourceFileDataUrl?: string;
    sourceFileMimeType?: string;
  }): Promise<ApplyOrgImportResponse> => {
    const res = await fetch('/api/organization/apply-import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ ...payload, actor: operatorName.trim() || 'PMO Reviewer' }),
    });
    const data = await parseApiJson<ApplyOrgImportResponse & { state: PlatformState }>(
      res,
      'Failed to apply organization structure'
    );
    setState(data.state);
    return {
      addedCount: data.addedCount,
      updatedCount: data.updatedCount,
      totalCount: data.totalCount,
      archivedKbDocId: data.archivedKbDocId,
    };
  };

  const handleSyncOrgContacts = async (
    memberIds?: string[]
  ): Promise<{ addedCount: number; totalContacts: number }> => {
    const res = await fetch('/api/organization/sync-contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...actorHeader() },
      body: JSON.stringify({ memberIds }),
    });
    const data = await parseApiJson<{
      addedCount: number;
      totalContacts: number;
      state: PlatformState;
    }>(res, 'Failed to sync organization emails to directory');
    setState(data.state);
    return { addedCount: data.addedCount, totalContacts: data.totalContacts };
  };

  const currentNav = NAV_ITEMS.find((n) => n.id === activeSection) ?? NAV_ITEMS[0];

  const openIngestForCategory = (cat: InputCategoryCode) => {
    setIngestCategory(cat);
    setIngestOpen(true);
  };

  const enterFieldCaptureMode = (locationId?: string) => {
    if (locationId) setFieldLocationId(locationId);
    setFieldMode(true);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('field-capture', '1');
      if (locationId) url.searchParams.set('location', locationId);
      window.history.replaceState({}, '', url.toString());
    }
  };

  const exitFieldCaptureMode = () => {
    setFieldMode(false);
    setActiveSection('capture');
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('field-capture');
      url.searchParams.delete('mode');
      url.searchParams.delete('location');
      url.searchParams.delete('locationId');
      if (url.pathname.endsWith('/field-capture')) {
        url.pathname = '/';
      }
      window.history.replaceState({}, '', url.toString());
    }
  };

  const switchPortalMode = (nextPortal: PortalMode) => {
    setPortalMode(nextPortal);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (nextPortal === 'gateway') {
        url.searchParams.delete('portal');
        url.searchParams.delete('locked');
      } else {
        url.searchParams.set('portal', nextPortal);
      }
      window.history.replaceState({}, '', url.toString());
    }
  };

  if (fieldMode) {
    if (loading) {
      return (
        <div className="min-h-screen bg-slate-50 p-4 max-w-2xl mx-auto space-y-4">
          <div className="h-14 bg-white border border-slate-200 rounded-lg animate-pulse" />
          <div className="h-44 bg-white border border-slate-200 rounded-lg animate-pulse" />
          <div className="h-52 bg-white border border-slate-200 rounded-lg animate-pulse" />
        </div>
      );
    }
    if (loadError || !state) {
      return (
        <div className="min-h-screen bg-slate-50 p-4 max-w-2xl mx-auto">
          <div className="bg-white border border-red-200 rounded-lg p-6 text-sm text-red-800">
            {loadError || 'Unable to load Live Field Capture.'}
          </div>
        </div>
      );
    }
    return (
      <SiteCaptureView
        mode="field"
        initialLocationId={fieldLocationId}
        state={state}
        onIngestVisualBatch={handleIngestVisualBatch}
        onCheckSessionDuplicates={handleCheckSessionDuplicates}
        onAnalyzeVisual={handleAnalyzeVisual}
        onCreateLocation={handleCreateLocation}
        onDeleteLocation={handleDeleteLocation}
        onSuggestLocation={handleSuggestLocation}
        onExitFieldMode={exitFieldCaptureMode}
      />
    );
  }

  if (portalMode === 'gateway') {
    return (
      <LaunchGateway
        state={state}
        loading={loading}
        loadError={loadError}
        projects={projects}
        activeProjectId={activeProjectId}
        switchingProject={switchingProject}
        onSwitchProject={handleSwitchProject}
        onSelectPortal={(portal) => switchPortalMode(portal)}
      />
    );
  }

  if (portalMode === 'client') {
    if (loading) {
      return (
        <div className="min-h-screen bg-slate-50 p-6 sm:p-10 max-w-[1360px] mx-auto space-y-6">
          <div className="h-16 bg-white border border-slate-200 rounded-xl animate-pulse" />
          <div className="h-44 bg-white border border-slate-200 rounded-xl animate-pulse" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
            <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
            <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
            <div className="h-28 bg-white border border-slate-200 rounded-xl animate-pulse" />
          </div>
        </div>
      );
    }
    if (loadError || !state) {
      return (
        <div className="min-h-screen bg-slate-50 p-6 sm:p-10 max-w-2xl mx-auto">
          <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-800 space-y-4">
            <div>{loadError || 'Unable to load Client Workspace.'}</div>
            {!lockedClientMode && (
              <button
                type="button"
                onClick={() => switchPortalMode('gateway')}
                className="px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Return to Workspace Gateway
              </button>
            )}
          </div>
        </div>
      );
    }
    return (
      <ClientWorkspace
        state={state}
        projects={projects}
        activeProjectId={activeProjectId}
        switchingProject={switchingProject}
        operatorName={operatorName}
        lockedClientMode={lockedClientMode}
        onOperatorNameChange={setOperatorName}
        onUpdateTimeZone={handleUpdateTimeZone}
        onSwitchProject={handleSwitchProject}
        onOpenGateway={() => switchPortalMode('gateway')}
        onSendChatMessage={handleSendChatMessage}
        onUploadKBFile={handleUploadKBFile}
        onReviewRegister={(id, approvalState, note) =>
          handlePatchAction('register', id, { approvalState, note })
        }
        onUpdateKBDocStatus={handleUpdateKBDocStatus}
        onAcknowledgeNotification={(id) => handlePatchAction('notification', id)}
        onToggleTask={(id) => handlePatchAction('task', id)}
        onToggleClarification={(id) => handlePatchAction('clarification', id)}
        onIngestVisualBatch={handleIngestVisualBatch}
        onSuggestLocation={handleSuggestLocation}
        onAnalyzeVisual={handleAnalyzeVisual}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col bg-white border-r border-slate-200 shrink-0">
        <div className="h-14 px-6 border-b border-slate-200 flex items-center">
          <button
            type="button"
            onClick={() => setActiveSection('overview')}
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            PMO-Digital Twin
          </button>
        </div>

        <div className="px-3 py-3 border-b border-slate-200 space-y-2 bg-slate-50/50">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 px-1">
            <span>Active Project</span>
            <span className="font-mono tabular-nums">{projects.length || 1} total</span>
          </div>
          {projects.length > 0 && (
            <select
              aria-label="Switch Active Project"
              disabled={switchingProject}
              value={activeProjectId}
              onChange={(e) => void handleSwitchProject(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md truncate"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.projectName} ({p.kbDocCount} KB)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => setNewProjectOpen(true)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50 transition-colors whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            New Project
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={`w-full px-3 py-2 rounded-md text-left flex items-center justify-between gap-2 text-xs font-medium transition-colors ${
                  isActive
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-blue-700' : 'text-slate-400'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                <span className="text-[11px] font-mono text-slate-400 shrink-0">{item.levelTag}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-4 py-3 border-t border-slate-200 text-xs text-slate-500 space-y-2.5 bg-slate-50/40">
          <div>
            <label htmlFor="active-reviewer-input" className="block text-[11px] font-medium text-slate-500 mb-1">
              Active Reviewer / Audit Actor
            </label>
            <input
              id="active-reviewer-input"
              type="text"
              value={operatorName}
              onChange={(e) => setOperatorName(e.target.value)}
              placeholder="PMO Reviewer"
              className="w-full px-2.5 py-1 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
            />
          </div>
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label htmlFor="app-timezone-select" className="text-[11px] font-medium text-slate-500">
                Application Time
              </label>
              <span
                data-testid="sidebar-live-clock"
                className="text-[11px] font-mono tabular-nums font-semibold text-slate-700"
              >
                {formatClockTime(liveNow, activeTimeZone)} {getShortTimeZoneLabel(liveNow, activeTimeZone)}
              </span>
            </div>
            <select
              id="app-timezone-select"
              aria-label="Application Time Setting"
              value={selectedTimeZoneValue}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__auto__') {
                  void handleUpdateTimeZone(detectedBrowserTimeZone, 'auto');
                } else {
                  void handleUpdateTimeZone(val, 'manual');
                }
              }}
              className="w-full px-2.5 py-1 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 truncate"
            >
              <option value="__auto__">Auto (Device: {detectedBrowserTimeZone})</option>
              {timeZoneOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2 pt-2 border-t border-slate-200/80">
            <div className="space-y-0.5">
              <div className="font-medium text-slate-800">Autonomous PMO Console</div>
              <div className="font-mono tabular-nums">{state?.agents.length ?? 19} Agents · 20 Connectors</div>
            </div>
            <button
              type="button"
              onClick={() => switchPortalMode('gateway')}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 transition-colors whitespace-nowrap"
            >
              <ArrowLeftRight className="w-3.5 h-3.5 text-slate-500" />
              Switch Portal / Client View
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-full bg-white border-r border-slate-200 flex flex-col z-10">
            <div className="h-14 px-5 border-b border-slate-200 flex items-center justify-between">
              <span className="text-base font-bold tracking-tight text-slate-900">PMO-Digital Twin</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 text-slate-500 hover:text-slate-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-3 py-3 border-b border-slate-200 space-y-2 bg-slate-50/50">
              {projects.length > 0 && (
                <select
                  aria-label="Switch Active Project Mobile"
                  disabled={switchingProject}
                  value={activeProjectId}
                  onChange={(e) => {
                    void handleSwitchProject(e.target.value);
                    setMobileMenuOpen(false);
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md truncate"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.projectName} ({p.kbDocCount} KB)
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setNewProjectOpen(true);
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50 whitespace-nowrap"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                New Project
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full px-3 py-2 rounded-md text-left flex items-center justify-between gap-2 text-xs font-medium ${
                      isActive ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">{item.levelTag}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-200 bg-slate-50/50 space-y-2.5">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label htmlFor="mobile-timezone-select" className="text-[11px] font-medium text-slate-500">
                    Application Time
                  </label>
                  <span className="text-[11px] font-mono tabular-nums font-semibold text-slate-700">
                    {formatClockTime(liveNow, activeTimeZone)} {getShortTimeZoneLabel(liveNow, activeTimeZone)}
                  </span>
                </div>
                <select
                  id="mobile-timezone-select"
                  aria-label="Application Time Setting Mobile"
                  value={selectedTimeZoneValue}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__auto__') {
                      void handleUpdateTimeZone(detectedBrowserTimeZone, 'auto');
                    } else {
                      void handleUpdateTimeZone(val, 'manual');
                    }
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md truncate"
                >
                  <option value="__auto__">Auto (Device: {detectedBrowserTimeZone})</option>
                  {timeZoneOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  switchPortalMode('gateway');
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 whitespace-nowrap"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 text-slate-500" />
                Switch Portal / Client View
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb on left, 1 primary action button on right */}
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-8 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 truncate">
              <span className="hidden sm:inline">Projects</span>
              <span className="hidden sm:inline" aria-hidden="true">/</span>
              <span className="hidden md:inline truncate max-w-[280px]">{state?.projectName ?? 'Project Digital Twin'}</span>
              <span className="hidden md:inline" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 whitespace-nowrap">{currentNav.label}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => openIngestForCategory('I')}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            Ingest Project Input
          </button>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1440px] w-full mx-auto">
          {loading && (
            <div className="space-y-4">
              <div className="h-36 bg-white border border-slate-200 rounded-lg animate-pulse" />
              <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
            </div>
          )}

          {loadError && (
            <div className="bg-white border border-red-200 rounded-lg p-6 text-sm text-red-800">{loadError}</div>
          )}

          {!loading && state && (
            <>
              {activeSection === 'overview' && (
                <OverviewView
                  state={state}
                  onNavigate={setActiveSection}
                  onOpenIngest={() => openIngestForCategory('I')}
                  onAcknowledgeNotification={(id) => handlePatchAction('notification', id)}
                  onToggleTaskStatus={(id) => handlePatchAction('task', id)}
                  onUpdateProject={handleUpdateProject}
                  onOpenNewProject={() => setNewProjectOpen(true)}
                  onOpenConfigAgent={() => {
                    setFocusedAgentId('agt-config');
                    setActiveSection('agents');
                  }}
                />
              )}

              {activeSection === 'organization' && (
                <ProjectOrganizationView
                  state={state}
                  onCreateMember={handleCreateOrgMember}
                  onUpdateMember={handleUpdateOrgMember}
                  onDeleteMember={handleDeleteOrgMember}
                  onParseUpload={handleParseOrgUpload}
                  onApplyImport={handleApplyOrgImport}
                  onSyncContacts={handleSyncOrgContacts}
                />
              )}

              {activeSection === 'collection' && (
                <DataCollectionView
                  state={state}
                  emailStatus={emailStatus}
                  onSyncConnector={handleSyncConnector}
                  onIngestCategory={openIngestForCategory}
                  onOpenSiteCapture={() => setActiveSection('capture')}
                  onUpdateEmailSettings={handleUpdateEmailSettings}
                  onTestEmailConnection={handleTestEmailConnection}
                  onPollInbox={handlePollInbox}
                  onClearEmails={handleClearEmails}
                  onSendEmail={handleSendEmail}
                  onAddEmailContact={handleAddEmailContact}
                  onUpdateEmailContact={handleUpdateEmailContact}
                  onDeleteEmailContact={handleDeleteEmailContact}
                  whatsappStatus={whatsappStatus}
                  onRefreshWhatsAppStatus={handleRefreshWhatsAppStatus}
                  onConnectWhatsApp={handleConnectWhatsApp}
                  onDisconnectWhatsApp={handleDisconnectWhatsApp}
                  onUpdateWhatsAppSettings={handleUpdateWhatsAppSettings}
                  onAddWhatsAppContact={handleAddWhatsAppContact}
                  onUpdateWhatsAppContact={handleUpdateWhatsAppContact}
                  onDeleteWhatsAppContact={handleDeleteWhatsAppContact}
                  onSendWhatsAppMessage={handleSendWhatsAppMessage}
                  onClearWhatsAppMessages={handleClearWhatsAppMessages}
                />
              )}

              {activeSection === 'capture' && (
                <SiteCaptureView
                  mode="pmo"
                  state={state}
                  onIngestVisualBatch={handleIngestVisualBatch}
                  onCheckSessionDuplicates={handleCheckSessionDuplicates}
                  onAnalyzeVisual={handleAnalyzeVisual}
                  onPromoteBaseCase={handlePromoteBaseCase}
                  onCleanDuplicates={handleCleanDuplicates}
                  onCreateLocation={handleCreateLocation}
                  onDeleteLocation={handleDeleteLocation}
                  onSuggestLocation={handleSuggestLocation}
                  onOpenZoningModal={openZoningModal}
                  onNavigateReports={() => setActiveSection('reports')}
                  onEnterFieldMode={enterFieldCaptureMode}
                />
              )}

              {activeSection === 'meetings' && (
                <OnlineMeetingsView
                  state={state}
                  onJoinMeeting={handleJoinMeeting}
                  onUpdateMeetingSettings={handleUpdateMeetingSettings}
                  onOpenLoginBrowser={handleOpenMeetingLoginBrowser}
                  onLeaveMeeting={handleLeaveMeeting}
                  onCancelMeeting={handleCancelMeeting}
                  onDeleteMeeting={handleDeleteMeeting}
                  onRefreshState={handleRefreshFullState}
                />
              )}

              {activeSection === 'knowledge' && (
                <KnowledgeBaseView
                  state={state}
                  initialTab={initialRoute.kbTab}
                  browserKbSync={browserKbSync}
                  serverKbMirrorStatus={serverKbMirrorStatus}
                  onRefreshServerKbMirror={handleRefreshServerKbMirror}
                  onUpdateServerKbMirrorSettings={handleUpdateServerKbMirrorSettings}
                  onTriggerServerKbMirrorSync={handleTriggerServerKbMirrorSync}
                  onUploadKBFile={handleUploadKBFile}
                  onAttachKBFile={handleAttachKBFile}
                  onUpdateKBDocStatus={handleUpdateKBDocStatus}
                  onCleanDuplicates={handleCleanDuplicates}
                  onOpenZoningModal={openZoningModal}
                />
              )}

              {activeSection === 'agents' && (
                <AgentsTeamView
                  state={state}
                  focusedAgentId={focusedAgentId}
                  onClearFocusedAgent={() => setFocusedAgentId(null)}
                  onToggleAutonomy={(id) => handlePatchAction('agent', id)}
                  onUploadKBFile={handleUploadKBFile}
                  onStateUpdate={(nextState) => setState(nextState)}
                  onOpenZoningModal={openZoningModal}
                  onAddWorkspaceRecord={handleAddWorkspaceRecord}
                />
              )}

              {activeSection === 'reasoning' && (
                <CrossSourceReasoningView state={state} onRunReasoning={handleRunReasoning} />
              )}

              {activeSection === 'control' && (
                <PMOControlView
                  state={state}
                  defaultEmailRecipients={emailStatus?.config.defaultRecipients ?? state.emailGateway?.defaultRecipients ?? ''}
                  onToggleTask={(id) => handlePatchAction('task', id)}
                  onAcknowledgeNotification={(id) => handlePatchAction('notification', id)}
                  onToggleClarification={(id) => handlePatchAction('clarification', id)}
                  onVerifyRegister={(id) => handlePatchAction('register', id, { approvalState: 'PMO Verified' })}
                  onReviewRegister={(id, approvalState, note) =>
                    handlePatchAction('register', id, { approvalState, note })
                  }
                  onEmailControlItem={handleEmailControlItem}
                />
              )}

              {activeSection === 'reports' && (
                <ExecutiveReportsView
                  state={state}
                  defaultEmailRecipients={emailStatus?.config.defaultRecipients ?? state.emailGateway?.defaultRecipients ?? ''}
                  onGenerateReport={handleGenerateReport}
                  onEmailReport={handleEmailReport}
                />
              )}
            </>
          )}
        </main>
      </div>

      {state && (
        <>
          <IngestModal
            open={ingestOpen}
            initialCategory={ingestCategory}
            state={state}
            onClose={() => setIngestOpen(false)}
            onSubmit={async (payload) => {
              await handleRunReasoning(payload);
              setActiveSection('reasoning');
            }}
          />
          <PMOChatbotDrawer
            state={state}
            onSendChatMessage={handleSendChatMessage}
            onNavigateFromAction={handleNavigateFromChatAction}
          />
          <AgentAlertDrawer
            state={state}
            storageScope="admin"
            onAcknowledgeNotification={(id) => handlePatchAction('notification', id)}
            onToggleTask={(id) => handlePatchAction('task', id)}
            onReviewRegister={(id, approvalState, note) =>
              handlePatchAction('register', id, { approvalState, note })
            }
            onToggleClarification={(id) => handlePatchAction('clarification', id)}
            onOpenAgentWorkspace={(agentId) => {
              setFocusedAgentId(agentId);
              setActiveSection('agents');
            }}
            onOpenSection={setActiveSection}
          />
          <ProjectZoningModal
            isOpen={zoningModal.open}
            initialMode={zoningModal.mode}
            editingLocation={zoningModal.editingLocation}
            operatorName={operatorName}
            state={state}
            onClose={() => setZoningModal((prev) => ({ ...prev, open: false, editingLocation: null }))}
            onStateUpdate={(nextState) => setState(nextState)}
          />
          <NewProjectModal
            open={newProjectOpen}
            projects={projects}
            activeProjectId={activeProjectId}
            onClose={() => setNewProjectOpen(false)}
            onCreateProject={handleCreateProject}
            onSwitchProject={handleSwitchProject}
            onDeleteProject={handleDeleteProject}
          />
        </>
      )}
    </div>
  );
}
