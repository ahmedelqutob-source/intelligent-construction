import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Loader2,
  Paperclip,
  RotateCcw,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  ChatExecutedAction,
  DocumentStatus,
  DuplicateCaptureRecord,
  ExecutiveReport,
  KBDocument,
  KBFolderNumber,
  PlatformState,
  ProgressEmailDispatchResult,
  ProjectControlVerdict,
  ProjectSummary,
  RegisterUpdate,
  SiteVisualEvidence,
} from '../types/pmo.ts';
import type { VisualQueueItemPayload } from './SiteCaptureView.tsx';
import { ClientSiteCapturePanel } from './ClientSiteCapturePanel.tsx';
import { AgentAlertDrawer } from './AgentAlertDrawer.tsx';
import {
  detectBrowserTimeZone,
  formatClockTime,
  getShortTimeZoneLabel,
  getTimeZoneOptions,
  resolveEffectiveTimeZone,
} from '../utils/timeZone.ts';

type ClientTab = 'dashboard' | 'assistant' | 'capture';
type ApprovalFilter = 'all' | 'registers' | 'documents' | 'alerts';

interface ClientChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  agentName?: string;
  timestamp: string;
  attachedFileName?: string;
  executedActions?: ChatExecutedAction[];
}

interface ClientWorkspaceProps {
  state: PlatformState;
  projects: ProjectSummary[];
  activeProjectId: string;
  switchingProject: boolean;
  operatorName: string;
  lockedClientMode: boolean;
  onOperatorNameChange: (name: string) => void;
  onUpdateTimeZone: (timeZone: string, mode: 'auto' | 'manual') => Promise<void>;
  onSwitchProject: (projectId: string) => Promise<void>;
  onOpenGateway: () => void;
  onSendChatMessage: (payload: {
    message: string;
    history: { role: 'user' | 'model'; text: string }[];
    agentId: string;
  }) => Promise<{
    reply: string;
    agentName: string;
    timestamp: string;
    executedActions?: ChatExecutedAction[];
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
  onReviewRegister: (id: string, approvalState: RegisterUpdate['approvalState'], note?: string) => Promise<void>;
  onUpdateKBDocStatus: (docId: string, payload: { status: DocumentStatus; note?: string }) => Promise<void>;
  onAcknowledgeNotification: (id: string) => Promise<void>;
  onToggleTask: (id: string) => Promise<void>;
  onToggleClarification: (id: string) => Promise<void>;
  onIngestVisualBatch: (payload: {
    items: VisualQueueItemPayload[];
    uploadMode?: 'base_case' | 'change_detection';
    matchingMode?: 'auto' | 'manual';
    baseCaseEvidenceId?: string;
    defaultLocationId?: string;
    captureSource?: string;
  }) => Promise<{
    batchId: string;
    evidenceList: SiteVisualEvidence[];
    ignoredDuplicates?: DuplicateCaptureRecord[];
    report?: ExecutiveReport;
    emailDispatch?: ProgressEmailDispatchResult;
    warnings?: string[];
  }>;
  onSuggestLocation: (payload: {
    mediaDataUrl?: string;
    keyframeDataUrl?: string;
    fileName?: string;
  }) => Promise<{
    locationId: string;
    locationName: string;
    confidence: string;
    reason: string;
  }>;
  onAnalyzeVisual: (evidenceId: string, fieldNote: string) => Promise<void>;
}

const CLIENT_CHAT_STORAGE_PREFIX = 'pmo-client-chat-v1-';

const EXECUTIVE_PROMPTS = [
  'Is the project under control right now? Give me a concise executive brief.',
  'What is driving schedule delays and which site zones are behind plan?',
  'Summarize recognized site materials and any BOQ quantity variances.',
  'Who approved or rejected documents recently and when was site progress collected?',
];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });
}

function computeExecutiveOverview(state: PlatformState) {
  const scopeBaseline = state.baselines.find((b) => b.domain === 'Scope Baseline');
  const scheduleBaseline = state.baselines.find((b) => b.domain === 'Schedule Baseline');
  const costBaseline = state.baselines.find((b) => b.domain === 'Cost Baseline');

  const pendingRegisters = state.registerUpdates.filter((r) => r.approvalState === 'Auto-Logged');
  const pendingDocs = state.kbDocuments.filter((d) => d.status === 'Under Review' || d.status === 'Flagged');
  const openAlerts = state.notifications.filter((n) => !n.acknowledged);
  const openCriticalTasks = state.tasks.filter((t) => t.status !== 'Resolved' && t.priority === 'Critical');
  const outOfScopeCaptures = state.siteEvidence.filter(
    (ev) =>
      ev.crossCheck?.scopeConformance === 'Out-of-Scope / Unapproved' ||
      ev.crossCheck?.scopeConformance === 'Partial / Deviation'
  );
  const outOfControlCaptures = state.siteEvidence.filter(
    (ev) => ev.controlStatus === 'Out of Control' || ev.crossCheck?.controlStatus === 'Out of Control'
  );
  const latestMaterialCapture = state.siteEvidence.find((ev) => ev.materialTakeoff);

  const criticalBaselines = state.baselines.filter((b) => b.status === 'Critical').length;
  const warningBaselines = state.baselines.filter((b) => b.status === 'Warning').length;

  let verdict: ProjectControlVerdict = 'Under Control';
  if (outOfControlCaptures.length > 0 || criticalBaselines >= 2 || (criticalBaselines >= 1 && openCriticalTasks.length >= 2)) {
    verdict = 'Out of Control';
  } else if (criticalBaselines >= 1 || warningBaselines >= 1 || outOfScopeCaptures.length > 0 || pendingRegisters.length > 0) {
    verdict = 'Watch / Minor Variance';
  }

  const latestReport = state.reports[0];
  const latestChain = state.reasoningChains[0];
  const latestEvidence = state.siteEvidence[0];

  const executiveBrief =
    latestReport?.summary ||
    latestEvidence?.controlRationale ||
    latestChain?.executiveSummary ||
    (state.kbDocuments.length === 0
      ? 'This project workspace is ready. Ask the PMO Assistant a question, attach a project document, or submit your first site photo to begin continuous autonomous tracking.'
      : `Monitoring ${state.kbDocuments.length} project records and ${state.siteEvidence.length} verified site captures across ${state.siteLocations.length} project zones.`);

  const progressValue = scopeBaseline?.currentActual || `${state.siteEvidence.length} captures`;
  const progressMeta = scopeBaseline
    ? `Baseline: ${scopeBaseline.baselineValue} · ${scopeBaseline.varianceText}`
    : `${state.siteLocations.length} monitored zones`;

  const scheduleValue = scheduleBaseline?.varianceText || latestEvidence?.crossCheck?.scheduleAlignment || 'On Track';
  const scheduleMeta = scheduleBaseline
    ? `Actual: ${scheduleBaseline.currentActual} vs ${scheduleBaseline.baselineValue}`
    : 'Awaiting baseline schedule';

  const commercialValue =
    costBaseline?.varianceText ||
    (latestMaterialCapture?.materialTakeoff?.boqAvailable
      ? latestMaterialCapture.materialTakeoff.boqComparisonStatus
      : 'No BOQ Variance');
  const commercialMeta = costBaseline
    ? `${costBaseline.currentActual} vs ${costBaseline.baselineValue}`
    : latestMaterialCapture?.materialTakeoff?.boqComparisonStatus || 'Awaiting project BOQ';

  const totalExceptions = pendingRegisters.length + outOfScopeCaptures.length + openCriticalTasks.length;

  return {
    verdict,
    executiveBrief,
    progressValue,
    progressMeta,
    scheduleValue,
    scheduleMeta,
    commercialValue,
    commercialMeta,
    totalExceptions,
    pendingRegisters,
    pendingDocs,
    openAlerts,
    outOfScopeCaptures,
    openCriticalTasks,
  };
}

export function ClientWorkspace({
  state,
  projects,
  activeProjectId,
  switchingProject,
  operatorName,
  lockedClientMode,
  onOperatorNameChange,
  onUpdateTimeZone,
  onSwitchProject,
  onOpenGateway,
  onSendChatMessage,
  onUploadKBFile,
  onReviewRegister,
  onUpdateKBDocStatus,
  onAcknowledgeNotification,
  onToggleTask,
  onToggleClarification,
  onIngestVisualBatch,
  onSuggestLocation,
  onAnalyzeVisual,
}: ClientWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<ClientTab>('dashboard');
  const [approvalFilter, setApprovalFilter] = useState<ApprovalFilter>('all');
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [liveNow, setLiveNow] = useState<Date>(() => new Date());
  const detectedBrowserTz = useMemo(() => detectBrowserTimeZone(), []);
  const activeTimeZone = resolveEffectiveTimeZone(state);
  const timeZoneOptions = useMemo(() => getTimeZoneOptions(detectedBrowserTz), [detectedBrowserTz]);
  const selectedTimeZoneValue = state.timeZoneMode === 'manual' ? activeTimeZone : '__auto__';

  useEffect(() => {
    const id = window.setInterval(() => setLiveNow(new Date()), 15000);
    return () => window.clearInterval(id);
  }, []);

  // Chat state (per project)
  const storageKey = `${CLIENT_CHAT_STORAGE_PREFIX}${state.projectId || activeProjectId}`;
  const [messages, setMessages] = useState<ClientChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [attachingFile, setAttachingFile] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) {
        setMessages([]);
        return;
      }
      const parsed = JSON.parse(raw) as unknown;
      setMessages(Array.isArray(parsed) ? (parsed as ClientChatMessage[]).slice(-40) : []);
    } catch {
      setMessages([]);
    }
  }, [storageKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(messages.slice(-40)));
    } catch {
      // ignore storage errors
    }
  }, [storageKey, messages]);

  useEffect(() => {
    if (activeTab === 'assistant') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, chatSending, activeTab]);

  const overview = useMemo(() => computeExecutiveOverview(state), [state]);

  const handleDecisionAction = async (key: string, fn: () => Promise<void>, confirmation: string) => {
    setBusyActionId(key);
    setActionFeedback(null);
    try {
      await fn();
      setActionFeedback(confirmation);
      window.setTimeout(() => setActionFeedback(null), 3200);
    } catch (err) {
      setActionFeedback(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyActionId(null);
    }
  };

  const sendAssistantMessage = async (promptText: string, attachedFileName?: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || chatSending) return;

    const historyForApi = messages.map((m) => ({ role: m.role, text: m.text }));
    const nowTime = formatClockTime(new Date(), activeTimeZone);

    setMessages((prev) => [
      ...prev,
      {
        id: `usr-${Date.now()}`,
        role: 'user',
        text: trimmed,
        timestamp: nowTime,
        attachedFileName,
      },
    ]);
    setChatInput('');
    setChatSending(true);
    setChatError(null);

    try {
      const res = await onSendChatMessage({
        message: trimmed,
        history: historyForApi,
        agentId: 'agt-director',
      });
      setMessages((prev) => [
        ...prev,
        {
          id: `mod-${Date.now()}`,
          role: 'model',
          text: res.reply,
          agentName: 'PMO Assistant',
          timestamp: res.timestamp || formatClockTime(new Date(), activeTimeZone),
          executedActions: res.executedActions,
        },
      ]);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Unable to reach PMO Assistant.');
    } finally {
      setChatSending(false);
    }
  };

  const handleChatFileAttach = async (file: File | undefined) => {
    if (!file || attachingFile || chatSending) return;
    setAttachingFile(true);
    setChatError(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const uploaded = await onUploadKBFile({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataUrl,
      });
      const prompt = `I just uploaded "${uploaded.title}" (${file.name}) into the project Knowledge Base (ref ${uploaded.id}). Please summarize its key points and tell me how it affects project control, scope, schedule, or cost.`;
      await sendAssistantMessage(prompt, file.name);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'File upload failed.');
    } finally {
      setAttachingFile(false);
    }
  };

  const verdictStyle =
    overview.verdict === 'Out of Control'
      ? { color: 'text-red-700', surface: 'bg-red-50/70 border-red-200', Icon: ShieldAlert, label: 'Out of Control' }
      : overview.verdict === 'Watch / Minor Variance'
        ? {
            color: 'text-amber-700',
            surface: 'bg-amber-50/70 border-amber-200',
            Icon: AlertTriangle,
            label: 'Watch · Minor Variance',
          }
        : {
            color: 'text-emerald-700',
            surface: 'bg-emerald-50/60 border-emerald-200',
            Icon: CheckCircle2,
            label: 'Under Control',
          };
  const VerdictIcon = verdictStyle.Icon;

  const totalPendingCount =
    overview.pendingRegisters.length + overview.pendingDocs.length + overview.openAlerts.length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: Strictly 3 zones separated by gap-8 */}
      <header className="h-16 sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Single-line Wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('dashboard')}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          PMO-Digital Twin
        </button>

        {/* Zone 2: Clean Text Navigation Links */}
        <nav className="flex items-center gap-6 sm:gap-8 text-sm font-medium">
          {(
            [
              { id: 'dashboard', label: 'Dashboard' },
              { id: 'assistant', label: 'PMO Assistant' },
              { id: 'capture', label: 'Site Capture' },
            ] as const
          ).map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'border-blue-700 text-slate-900 font-semibold'
                    : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <button
          type="button"
          onClick={() => setActiveTab(activeTab === 'capture' ? 'assistant' : 'capture')}
          className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
        >
          {activeTab === 'capture' ? 'Ask PMO Assistant' : 'Capture Site Progress'}
        </button>
      </header>

      <main className="flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-8">
        {/* Contextual Project Bar (inside main, keeps header contract spotless) */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            {projects.length > 1 ? (
              <select
                aria-label="Active Project"
                disabled={switchingProject}
                value={activeProjectId}
                onChange={(e) => void onSwitchProject(e.target.value)}
                className="px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.projectName} ({p.projectCode})
                  </option>
                ))}
              </select>
            ) : (
              <span className="font-semibold text-slate-900">
                {state.projectName} · <span className="font-mono text-slate-500">{state.projectCode}</span>
              </span>
            )}
            <span className="text-slate-400" aria-hidden="true">
              ·
            </span>
            <span className={`inline-flex items-center gap-1 font-semibold ${verdictStyle.color}`}>
              <VerdictIcon className="w-3.5 h-3.5" />
              {verdictStyle.label}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-slate-500">
              <span className="font-mono tabular-nums text-slate-700">
                {formatClockTime(liveNow, activeTimeZone)} {getShortTimeZoneLabel(liveNow, activeTimeZone)}
              </span>
              <select
                aria-label="Application Time Setting"
                value={selectedTimeZoneValue}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__auto__') {
                    void onUpdateTimeZone(detectedBrowserTz, 'auto');
                  } else {
                    void onUpdateTimeZone(val, 'manual');
                  }
                }}
                className="max-w-[180px] px-2 py-1 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 truncate"
              >
                <option value="__auto__">Auto ({detectedBrowserTz})</option>
                {timeZoneOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline-flex items-center gap-2 text-slate-500">
              <span>Reviewer</span>
              <input
                type="text"
                value={operatorName}
                onChange={(e) => onOperatorNameChange(e.target.value)}
                placeholder="Client Executive"
                className="w-36 px-2.5 py-1 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              />
            </label>
            {!lockedClientMode && (
              <button
                type="button"
                onClick={onOpenGateway}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                Switch Workspace
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
              </button>
            )}
          </div>
        </div>

        {/* ================================================================= */}
        {/* TAB 1: EXECUTIVE DASHBOARD                                        */}
        {/* ================================================================= */}
        {activeTab === 'dashboard' && (
          <div className="space-y-8">
            {/* Hero Control Verdict Banner (Single Dominant Focal Anchor) */}
            <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
              <div className="space-y-3 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>Live Project Control Verdict</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{state.projectCode}</span>
                  <span aria-hidden="true">·</span>
                  <span>Updated continuously from site &amp; baseline data</span>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <VerdictIcon className={`w-7 h-7 shrink-0 ${verdictStyle.color}`} />
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                    Project is {verdictStyle.label}
                  </h1>
                </div>

                <p className="text-sm text-slate-600 leading-relaxed">{overview.executiveBrief}</p>
              </div>

              <div className="flex flex-wrap lg:flex-col gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('assistant')}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap"
                >
                  Ask PMO Assistant
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('capture')}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  Submit Site Photos
                </button>
              </div>
            </section>

            {/* 4-Column Executive KPI Strip */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
                <div className="text-xs font-medium text-slate-500">Physical Progress</div>
                <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 truncate">
                  {overview.progressValue}
                </div>
                <div className="text-xs text-slate-500 truncate">{overview.progressMeta}</div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
                <div className="text-xs font-medium text-slate-500">Schedule Position</div>
                <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 truncate">
                  {overview.scheduleValue}
                </div>
                <div className="text-xs text-slate-500 truncate">{overview.scheduleMeta}</div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
                <div className="text-xs font-medium text-slate-500">Commercial &amp; BOQ</div>
                <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 truncate">
                  {overview.commercialValue}
                </div>
                <div className="text-xs text-slate-500 truncate">{overview.commercialMeta}</div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-1.5">
                <div className="text-xs font-medium text-slate-500">Decisions &amp; Exceptions</div>
                <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                  {totalPendingCount}
                </div>
                <div className="text-xs text-slate-500 truncate font-mono tabular-nums">
                  {overview.pendingRegisters.length} registers · {overview.pendingDocs.length} docs ·{' '}
                  {overview.openAlerts.length} alerts
                </div>
              </div>
            </section>

            {/* Main 2-Column Executive Grid: Approval Inbox + Baselines Summary */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Decisions Needed From You (Approval Inbox) */}
              <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Decisions Needed From You</h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Approvals and rejections are recorded directly in the project audit ledger.
                    </p>
                  </div>

                  {/* Interactive Filter Segmented Control */}
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {(
                      [
                        { id: 'all', label: `All (${totalPendingCount})` },
                        { id: 'registers', label: `Registers (${overview.pendingRegisters.length})` },
                        { id: 'documents', label: `Docs (${overview.pendingDocs.length})` },
                        { id: 'alerts', label: `Alerts (${overview.openAlerts.length})` },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setApprovalFilter(f.id)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          approvalFilter === f.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {actionFeedback && (
                  <div className="px-6 py-2.5 bg-blue-50 border-b border-blue-100 text-xs font-medium text-blue-800">
                    {actionFeedback}
                  </div>
                )}

                <div className="divide-y divide-slate-100">
                  {totalPendingCount === 0 && (
                    <div className="p-10 text-center space-y-2">
                      <CheckCircle2 className="w-7 h-7 text-emerald-600 mx-auto" />
                      <div className="text-sm font-semibold text-slate-900">All Project Approvals Up to Date</div>
                      <p className="text-xs text-slate-500 max-w-sm mx-auto">
                        No pending register changes, unreviewed documents, or unacknowledged executive alerts require
                        your sign-off right now.
                      </p>
                    </div>
                  )}

                  {/* Pending Register Updates */}
                  {(approvalFilter === 'all' || approvalFilter === 'registers') &&
                    overview.pendingRegisters.slice(0, 6).map((reg) => {
                      const busy = busyActionId === `reg-${reg.id}`;
                      return (
                        <div key={reg.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div className="space-y-1 min-w-0">
                            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-slate-700">{reg.registerName}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{reg.recordCode}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{reg.timestamp}</span>
                            </div>
                            <div className="text-sm font-semibold text-slate-900">{reg.changeSummary}</div>
                            <div className="text-xs text-slate-600">{reg.impactQuantification}</div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleDecisionAction(
                                  `reg-${reg.id}`,
                                  () => onReviewRegister(reg.id, 'Approved', 'Approved via Client Workspace'),
                                  `Approved ${reg.recordCode} as ${operatorName || 'Client Executive'}.`
                                )
                              }
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleDecisionAction(
                                  `reg-${reg.id}`,
                                  () => onReviewRegister(reg.id, 'Rejected', 'Rejected via Client Workspace'),
                                  `Rejected ${reg.recordCode}.`
                                )
                              }
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                            >
                              <X className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </div>
                        </div>
                      );
                    })}

                  {/* Pending Documents */}
                  {(approvalFilter === 'all' || approvalFilter === 'documents') &&
                    overview.pendingDocs.slice(0, 6).map((doc) => {
                      const busy = busyActionId === `doc-${doc.id}`;
                      return (
                        <div key={doc.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div className="space-y-1 min-w-0">
                            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-slate-700">{doc.folderName}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{doc.revision}</span>
                              <span aria-hidden="true">·</span>
                              <span className={doc.status === 'Flagged' ? 'text-amber-700 font-medium' : ''}>
                                {doc.status}
                              </span>
                            </div>
                            <div className="text-sm font-semibold text-slate-900 truncate">{doc.title}</div>
                            <div className="text-xs text-slate-600 line-clamp-2">{doc.metadataSummary || doc.excerpt}</div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleDecisionAction(
                                  `doc-${doc.id}`,
                                  () =>
                                    onUpdateKBDocStatus(doc.id, {
                                      status: 'Approved',
                                      note: 'Approved via Client Workspace',
                                    }),
                                  `Approved document "${doc.title}".`
                                )
                              }
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleDecisionAction(
                                  `doc-${doc.id}`,
                                  () =>
                                    onUpdateKBDocStatus(doc.id, {
                                      status: 'Rejected',
                                      note: 'Rejected via Client Workspace',
                                    }),
                                  `Rejected document "${doc.title}".`
                                )
                              }
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                            >
                              <X className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </div>
                        </div>
                      );
                    })}

                  {/* Unacknowledged Alerts */}
                  {(approvalFilter === 'all' || approvalFilter === 'alerts') &&
                    overview.openAlerts.slice(0, 6).map((alert) => {
                      const busy = busyActionId === `notif-${alert.id}`;
                      return (
                        <div key={alert.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div className="space-y-1 min-w-0">
                            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                              <span
                                className={`font-semibold ${
                                  alert.severity === 'Critical'
                                    ? 'text-red-700'
                                    : alert.severity === 'Warning'
                                      ? 'text-amber-700'
                                      : 'text-slate-700'
                                }`}
                              >
                                {alert.severity} Alert
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{alert.timestamp}</span>
                            </div>
                            <div className="text-sm font-semibold text-slate-900">{alert.subject}</div>
                            <div className="text-xs text-slate-600">{alert.summary}</div>
                          </div>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleDecisionAction(
                                `notif-${alert.id}`,
                                () => onAcknowledgeNotification(alert.id),
                                `Acknowledged alert "${alert.subject}".`
                              )
                            }
                            className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            Acknowledge
                          </button>
                        </div>
                      );
                    })}
                </div>
              </section>

              {/* Right: Project Baselines Health Table */}
              <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="p-6 border-b border-slate-200">
                  <h2 className="text-base font-semibold text-slate-900">Baseline Health Summary</h2>
                  <p className="text-xs text-slate-500 mt-0.5">Live variance across core project control domains.</p>
                </div>

                {state.baselines.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    No baselines populated yet for this project.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {state.baselines.map((b) => {
                      const statusColor =
                        b.status === 'Critical'
                          ? 'text-red-700'
                          : b.status === 'Warning'
                            ? 'text-amber-700'
                            : 'text-emerald-700';
                      return (
                        <div key={b.id} className="px-6 py-4 flex items-start justify-between gap-4">
                          <div className="space-y-0.5 min-w-0">
                            <div className="text-sm font-semibold text-slate-900">{b.domain}</div>
                            <div className="text-xs text-slate-500 truncate">
                              Baseline: <span className="font-mono tabular-nums">{b.baselineValue}</span> · Actual:{' '}
                              <span className="font-mono tabular-nums text-slate-700">{b.currentActual}</span>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className={`text-xs font-semibold ${statusColor}`}>{b.status}</div>
                            <div className="text-xs font-mono tabular-nums text-slate-600 mt-0.5">{b.varianceText}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            {/* Recent Verified Field Updates Strip */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Recent Verified Site Updates</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Latest field media evaluated against drawings, schedule, approved materials, and BOQ.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('capture')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:text-blue-800 whitespace-nowrap"
                >
                  Open Site Capture
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              {state.siteEvidence.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                  <div className="text-sm font-semibold text-slate-900">No Site Progress Captured Yet</div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    Upload photos from the site to start tracking physical progress, scope compliance, and material
                    quantities automatically.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('capture')}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors"
                  >
                    Submit First Site Capture
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {state.siteEvidence.slice(0, 4).map((ev) => {
                    const posture = ev.controlStatus ?? ev.crossCheck?.controlStatus ?? 'Evaluated';
                    const postureColor =
                      posture === 'Out of Control'
                        ? 'text-red-700'
                        : posture === 'Watch / Minor Variance'
                          ? 'text-amber-700'
                          : 'text-emerald-700';
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setActiveTab('capture')}
                        className="text-left bg-white border border-slate-200 rounded-xl overflow-hidden hover:border-slate-300 transition-colors flex flex-col"
                      >
                        <div className="aspect-[16/10] bg-slate-100 overflow-hidden">
                          {!failedImages[ev.id] ? (
                            <img
                              src={ev.imageUrl}
                              alt={ev.title}
                              referrerPolicy="no-referrer"
                              onError={() => setFailedImages((prev) => ({ ...prev, [ev.id]: true }))}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
                              Preview unavailable
                            </div>
                          )}
                        </div>
                        <div className="p-4 space-y-1.5 flex-1 flex flex-col justify-between">
                          <div className="space-y-1">
                            <div className="text-xs text-slate-500 truncate">
                              {ev.area} · <span className="font-mono tabular-nums">{ev.capturedAt}</span>
                            </div>
                            <div className="text-sm font-semibold text-slate-900 line-clamp-1">{ev.title}</div>
                          </div>
                          <div className="pt-2 border-t border-slate-100 text-xs flex flex-wrap items-center gap-1.5">
                            <span className={`font-semibold ${postureColor}`}>{posture}</span>
                            {ev.crossCheck?.scheduleAlignment && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">
                                  ·
                                </span>
                                <span className="text-slate-600">{ev.crossCheck.scheduleAlignment}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: PMO ASSISTANT (CONVERSATIONAL CHAT HUB)                    */}
        {/* ================================================================= */}
        {activeTab === 'assistant' && (
          <section className="max-w-4xl mx-auto bg-white border border-slate-200 rounded-xl flex flex-col min-h-[640px] max-h-[calc(100vh-200px)] overflow-hidden">
            {/* Assistant Header */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
              <div>
                <h1 className="text-base font-bold text-slate-900">PMO Assistant</h1>
                <p className="text-xs text-slate-500">
                  Direct interface to your project Knowledge Base, schedule, BOQ, site captures, and audit history.
                </p>
              </div>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setMessages([]);
                    setChatError(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  New Conversation
                </button>
              )}
            </div>

            {/* Messages Area */}
            <div className="flex-1 overflow-y-auto px-6 py-6 space-y-5">
              {messages.length === 0 && (
                <div className="py-8 max-w-2xl mx-auto space-y-6">
                  <div className="space-y-2 text-center">
                    <h2 className="text-xl font-bold tracking-tight text-slate-900">
                      How can I help with {state.projectName}?
                    </h2>
                    <p className="text-sm text-slate-600">
                      Ask about schedule delays, scope deviations, material quantities, pending approvals, or attach any
                      document for instant review.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {EXECUTIVE_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void sendAssistantMessage(prompt)}
                        className="text-left p-4 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/30 transition-colors text-xs text-slate-700 leading-relaxed"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div className="text-[11px] text-slate-400 mb-1 px-1 flex items-center gap-1.5">
                    <span className="font-medium text-slate-500">
                      {msg.role === 'user' ? operatorName || 'You' : msg.agentName || 'PMO Assistant'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{msg.timestamp}</span>
                  </div>

                  <div
                    className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                      msg.role === 'user'
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-50 border border-slate-200 text-slate-800'
                    }`}
                  >
                    {msg.attachedFileName && (
                      <div className="text-xs opacity-90 mb-1.5 pb-1.5 border-b border-white/20 flex items-center gap-1.5">
                        <Paperclip className="w-3.5 h-3.5" />
                        Attached to Knowledge Base: {msg.attachedFileName}
                      </div>
                    )}
                    {msg.text}

                    {msg.executedActions && msg.executedActions.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-slate-200 space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-500">Completed Updates</div>
                        {msg.executedActions.map((act, idx) => (
                          <div key={`${act.tool}-${idx}`} className="text-xs text-emerald-800 flex items-start gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                            <span>{act.summary}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {(chatSending || attachingFile) && (
                <div className="flex items-center gap-2 text-xs text-slate-500 px-1">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                  <span>
                    {attachingFile
                      ? 'Uploading file to Project Knowledge Base...'
                      : 'Analyzing project baseline and live records...'}
                  </span>
                </div>
              )}

              {chatError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{chatError}</div>
              )}

              <div ref={chatEndRef} />
            </div>

            {/* Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendAssistantMessage(chatInput);
              }}
              className="p-4 border-t border-slate-200 bg-white flex items-center gap-2.5 shrink-0"
            >
              <button
                type="button"
                disabled={attachingFile || chatSending}
                onClick={() => chatFileInputRef.current?.click()}
                title="Attach project document or photo to Knowledge Base"
                aria-label="Attach document or photo"
                className="p-2.5 text-slate-600 hover:text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 shrink-0"
              >
                <Paperclip className="w-4 h-4" />
              </button>
              <input
                ref={chatFileInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void handleChatFileAttach(file);
                }}
              />

              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                disabled={chatSending || attachingFile}
                placeholder="Ask about project status, schedule, BOQ, approvals, or attach a file..."
                className="flex-1 px-4 py-2.5 text-sm text-slate-900 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
              />

              <button
                type="submit"
                disabled={!chatInput.trim() || chatSending || attachingFile}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="w-4 h-4" />
                Send
              </button>
            </form>
          </section>
        )}

        {/* ================================================================= */}
        {/* TAB 3: STREAMLINED SITE CAPTURE                                   */}
        {/* ================================================================= */}
        {activeTab === 'capture' && (
          <ClientSiteCapturePanel
            state={state}
            onIngestVisualBatch={onIngestVisualBatch}
            onSuggestLocation={onSuggestLocation}
            onAnalyzeVisual={onAnalyzeVisual}
          />
        )}
      </main>

      {/* Persistent Centralized Agent Alerts & Priority Tasks Drawer */}
      <AgentAlertDrawer
        state={state}
        storageScope="client"
        onAcknowledgeNotification={onAcknowledgeNotification}
        onToggleTask={onToggleTask}
        onReviewRegister={onReviewRegister}
        onToggleClarification={onToggleClarification}
        onAskAssistant={(prompt) => {
          setActiveTab('assistant');
          void sendAssistantMessage(prompt);
        }}
      />
    </div>
  );
}
