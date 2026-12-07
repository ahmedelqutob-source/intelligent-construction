import { useState } from 'react';
import { ArrowRight, CheckCircle2, AlertTriangle, ShieldAlert, Cpu, Pencil, Check, X, FolderPlus, History, Network } from 'lucide-react';
import type { PlatformState, WorkspaceSection } from '../types/pmo.ts';

interface OverviewViewProps {
  state: PlatformState;
  onNavigate: (section: WorkspaceSection) => void;
  onOpenIngest: () => void;
  onAcknowledgeNotification: (id: string) => void;
  onToggleTaskStatus: (id: string) => void;
  onUpdateProject: (projectName: string, projectCode?: string) => Promise<void>;
  onOpenNewProject?: () => void;
  onOpenConfigAgent?: () => void;
}

const ARCHITECTURAL_LAYERS: {
  level: string;
  title: string;
  target: WorkspaceSection;
  summary: string;
  statKey: (s: PlatformState) => string;
}[] = [
  {
    level: 'Level 1',
    title: 'Data Collection Layer',
    target: 'collection',
    summary: '9 input categories (A–I) across 20 structured, unstructured, and enterprise system connectors.',
    statKey: (s) => `${s.inputCategories.reduce((acc, c) => acc + c.dailyCount, 0)} inputs / 24h`,
  },
  {
    level: 'Level 2',
    title: 'Knowledge Base Layer',
    target: 'knowledge',
    summary: '22 structured folders including Scope Base Case (21) & Site Engineer Uploads (22) with mandatory governance metadata.',
    statKey: (s) => `${s.kbDocuments.length} indexed records · ${s.kbFolders.length} folders`,
  },
  {
    level: 'Level 3',
    title: 'AI Consultant Layer',
    target: 'reasoning',
    summary: 'Specialized PMO agents executing cross-source reasoning and KB control checks on the project GPU.',
    statKey: (s) => `${s.agents.length} agents · ${s.reasoningChains.length} active chains`,
  },
  {
    level: 'Level 4',
    title: 'PMO Control Layer',
    target: 'control',
    summary: '7 governing project baselines plus autonomous tasks, notifications, clarifications, and register updates.',
    statKey: (s) => `${s.tasks.filter((t) => t.status !== 'Resolved').length} open tasks · ${s.registerUpdates.length} register logs`,
  },
  {
    level: 'Level 5',
    title: 'Executive Reporting Layer',
    target: 'reports',
    summary: 'Automated Daily, Weekly, Monthly, and Real-Time governance briefs and red-flag escalations.',
    statKey: (s) => `${s.reports.length} published briefs`,
  },
];

export function OverviewView({
  state,
  onNavigate,
  onOpenIngest,
  onAcknowledgeNotification,
  onToggleTaskStatus,
  onUpdateProject,
  onOpenNewProject,
  onOpenConfigAgent,
}: OverviewViewProps) {
  const [editingProject, setEditingProject] = useState(false);
  const [draftName, setDraftName] = useState(state.projectName);
  const [draftCode, setDraftCode] = useState(state.projectCode);
  const [savingProject, setSavingProject] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);

  const latestChain = state.reasoningChains[0];
  const openTasks = state.tasks.filter((t) => t.status !== 'Resolved');
  const unackAlerts = state.notifications.filter((n) => !n.acknowledged);
  const scheduleBaseline = state.baselines.find((b) => b.domain === 'Schedule Baseline');
  const costBaseline = state.baselines.find((b) => b.domain === 'Cost Baseline');
  const scopeBaseline = state.baselines.find((b) => b.domain === 'Scope Baseline');
  const qualityBaseline = state.baselines.find((b) => b.domain === 'Quality Baseline');
  const isFreshProject = state.kbDocuments.length === 0 && state.reasoningChains.length === 0;

  const activeVisuals = state.siteEvidence.filter(
    (e) => e.baseCaseStatus !== 'Indexed Archive' && e.controlStatus
  );
  const controlSources = [
    ...activeVisuals.map((e) => e.controlStatus!),
    ...state.reasoningChains.filter((c) => c.controlStatus).map((c) => c.controlStatus!),
  ];
  const outOfControlCount = controlSources.filter((v) => v === 'Out of Control').length;
  const watchCount = controlSources.filter((v) => v === 'Watch / Minor Variance').length;
  const underControlCount = controlSources.filter((v) => v === 'Under Control').length;
  const overallControlVerdict =
    outOfControlCount > 0
      ? 'Out of Control'
      : watchCount > 0
        ? 'Watch / Minor Variance'
        : controlSources.length > 0
          ? 'Under Control'
          : 'Awaiting Evaluation';

  const activeKbDocs = state.kbDocuments.filter((d) => d.status !== 'Superseded' && d.status !== 'Duplicate');
  const boqDocsCount = activeKbDocs.filter(
    (d) =>
      d.folderNumber === '07' ||
      /boq|bill of quantit|cost breakdown|schedule of rates/i.test(`${d.title} ${d.classification} ${d.fileName || ''}`)
  ).length;
  const approvedMaterialDocsCount = activeKbDocs.filter(
    (d) =>
      d.folderNumber === '16' ||
      d.folderNumber === '05' ||
      /approved material|material list|material submittal|vendor list/i.test(
        `${d.title} ${d.classification} ${d.fileName || ''}`
      )
  ).length;
  const transactionCount = state.transactionLog?.length ?? 0;
  const orgMemberCount = state.organizationStructure?.length ?? 0;

  const startEditProject = () => {
    setDraftName(state.projectName);
    setDraftCode(state.projectCode);
    setProjectError(null);
    setEditingProject(true);
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = draftName.trim();
    if (!trimmedName) {
      setProjectError('Project name cannot be empty.');
      return;
    }
    setSavingProject(true);
    setProjectError(null);
    try {
      await onUpdateProject(trimmedName, draftCode.trim() || undefined);
      setEditingProject(false);
    } catch (err) {
      setProjectError(err instanceof Error ? err.message : 'Unable to save project name.');
    } finally {
      setSavingProject(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Project Hero Banner & Primary Governance Posture */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-2 max-w-3xl flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
              <span>{state.projectCode}</span>
              <span aria-hidden="true">·</span>
              <span>{state.gpuRuntimeLabel}</span>
              <span aria-hidden="true">·</span>
              <span>20 Active Connectors</span>
            </div>

            {editingProject ? (
              <form onSubmit={handleSaveProject} className="space-y-2 pt-1">
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    required
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="Enter project name"
                    aria-label="Project Name"
                    className="flex-1 px-3 py-1.5 text-base font-semibold text-slate-900 bg-white border border-blue-600 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                  <input
                    type="text"
                    value={draftCode}
                    onChange={(e) => setDraftCode(e.target.value)}
                    placeholder="Project Code"
                    aria-label="Project Code"
                    className="sm:w-44 px-3 py-1.5 text-xs font-mono text-slate-800 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20"
                  />
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="submit"
                      disabled={savingProject}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {savingProject ? 'Saving...' : 'Save'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingProject(false)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                    >
                      <X className="w-3.5 h-3.5" />
                      Cancel
                    </button>
                  </div>
                </div>
                {projectError && <div className="text-xs text-red-700 font-medium">{projectError}</div>}
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
                  {state.projectName}
                </h1>
                <button
                  type="button"
                  onClick={startEditProject}
                  title="Edit project name"
                  aria-label="Edit project name"
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-500 hover:text-blue-700 hover:bg-slate-100 rounded transition-colors shrink-0"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Edit</span>
                </button>
                {onOpenNewProject && (
                  <button
                    type="button"
                    onClick={onOpenNewProject}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100/70 transition-colors whitespace-nowrap shrink-0"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    New Project
                  </button>
                )}
              </div>
            )}

            <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
              Continuous cross-source digital twin governance across {state.agents.length} autonomous AI PMO consultants. Incoming site media,
              communications, schedules, and commercial records are classified into the Knowledge Base, evaluated against 7
              project baselines, and translated into autonomous register updates, material takeoffs, and executive alerts.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('reasoning')}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              Open Reasoning Workbench
            </button>
            <button
              type="button"
              onClick={onOpenIngest}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              Ingest New Event
            </button>
          </div>
        </div>

        {/* Full-Width Baseline KPI Strip */}
        <div className="mt-6 pt-6 border-t border-slate-200 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-6">
          <div>
            <div className="text-xs text-slate-500">Schedule Index (SPI)</div>
            <div
              className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                scheduleBaseline?.currentActual === 'Awaiting Data'
                  ? 'text-slate-400'
                  : scheduleBaseline?.status === 'Critical'
                    ? 'text-red-700'
                    : scheduleBaseline?.status === 'Warning'
                      ? 'text-amber-700'
                      : 'text-slate-900'
              }`}
            >
              {scheduleBaseline?.currentActual === 'Awaiting Data'
                ? '--'
                : scheduleBaseline?.currentActual.match(/SPI\s+([\d.]+)/)?.[1] ?? scheduleBaseline?.currentActual ?? '0.92'}
            </div>
            <div className="mt-0.5 text-xs text-slate-600 font-mono tabular-nums truncate">
              {scheduleBaseline?.currentActual === 'Awaiting Data'
                ? 'Upload .xer schedule'
                : scheduleBaseline?.varianceText ?? '-37d critical float'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Cost Index (CPI)</div>
            <div
              className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                costBaseline?.currentActual === 'Awaiting Data'
                  ? 'text-slate-400'
                  : costBaseline?.status === 'Critical'
                    ? 'text-red-700'
                    : costBaseline?.status === 'Warning'
                      ? 'text-amber-700'
                      : 'text-slate-900'
              }`}
            >
              {costBaseline?.currentActual === 'Awaiting Data'
                ? '--'
                : costBaseline?.currentActual.match(/CPI\s+([\d.]+)/)?.[1] ?? costBaseline?.currentActual ?? '0.96'}
            </div>
            <div className="mt-0.5 text-xs text-slate-600 font-mono tabular-nums truncate">
              {costBaseline?.currentActual === 'Awaiting Data'
                ? 'Upload budget / BOQ'
                : costBaseline?.varianceText ?? 'EAC $427.9M (+$9.4M)'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Physical Completion</div>
            <div
              className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                scopeBaseline?.currentActual === 'Awaiting Data' ? 'text-slate-400' : 'text-slate-900'
              }`}
            >
              {scopeBaseline?.currentActual === 'Awaiting Data'
                ? '--'
                : scopeBaseline?.currentActual.match(/([\d.]+%)/)?.[1] ?? scopeBaseline?.currentActual ?? '67.6%'}
            </div>
            <div className="mt-0.5 text-xs text-slate-600 font-mono tabular-nums truncate">
              {scopeBaseline?.currentActual === 'Awaiting Data'
                ? 'Upload drawings & WBS'
                : scopeBaseline?.baselineValue
                  ? `Baseline ${scopeBaseline.baselineValue}`
                  : 'Baseline 69.9%'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Inspection Pass Rate</div>
            <div
              className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                qualityBaseline?.currentActual === 'Awaiting Data'
                  ? 'text-slate-400'
                  : qualityBaseline?.status === 'Critical'
                    ? 'text-red-700'
                    : qualityBaseline?.status === 'Warning'
                      ? 'text-amber-700'
                      : 'text-slate-900'
              }`}
            >
              {qualityBaseline?.currentActual === 'Awaiting Data'
                ? '--'
                : qualityBaseline?.currentActual.match(/([\d.]+%)/)?.[1] ?? qualityBaseline?.currentActual ?? '93.4%'}
            </div>
            <div className="mt-0.5 text-xs text-slate-600 font-mono tabular-nums truncate">
              {qualityBaseline?.currentActual === 'Awaiting Data'
                ? 'Upload QA / ITP standards'
                : qualityBaseline?.varianceText ?? '11 open NCRs'}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Autonomous Actions</div>
            <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">{openTasks.length} Open</div>
            <div className="mt-0.5 text-xs text-slate-600 font-mono tabular-nums">{state.clarifications.length} clarifications</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Unacknowledged Alerts</div>
            <div
              className={`mt-1 text-xl font-semibold font-mono tabular-nums ${
                unackAlerts.length > 0 ? 'text-red-700' : 'text-slate-900'
              }`}
            >
              {unackAlerts.length} Active
            </div>
            <div className="mt-0.5 text-xs text-slate-600 font-mono tabular-nums">{state.registerUpdates.length} register logs</div>
          </div>
        </div>
      </section>

      {/* Project Control Posture & KB Baseline Readiness */}
      <section className="bg-white border border-slate-200 rounded-lg px-6 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 flex-1">
          <div>
            <div className="text-[11px] text-slate-500">KB Project Control Verdict</div>
            <div className="flex items-center gap-1.5 mt-0.5 text-sm font-semibold">
              {overallControlVerdict === 'Out of Control' ? (
                <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
              ) : overallControlVerdict === 'Watch / Minor Variance' ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              ) : (
                <CheckCircle2
                  className={`w-4 h-4 shrink-0 ${
                    overallControlVerdict === 'Under Control' ? 'text-emerald-600' : 'text-slate-400'
                  }`}
                />
              )}
              <span
                className={
                  overallControlVerdict === 'Out of Control'
                    ? 'text-red-700'
                    : overallControlVerdict === 'Watch / Minor Variance'
                      ? 'text-amber-700'
                      : overallControlVerdict === 'Under Control'
                        ? 'text-emerald-700'
                        : 'text-slate-600'
                }
              >
                {overallControlVerdict}
              </span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
              {controlSources.length > 0
                ? `${outOfControlCount} critical · ${watchCount} watch · ${underControlCount} nominal`
                : 'Run site capture or reasoning to evaluate'}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-500">Material &amp; BOQ KB Readiness</div>
            <div className="text-xs font-medium text-slate-900 mt-1 space-y-0.5">
              <div>
                Project BOQ (07):{' '}
                <span className={boqDocsCount > 0 ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                  {boqDocsCount > 0 ? `${boqDocsCount} indexed` : 'Missing (Qty comparison N/A)'}
                </span>
              </div>
              <div>
                Approved Materials (16/05):{' '}
                <span
                  className={
                    approvedMaterialDocsCount > 0 ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'
                  }
                >
                  {approvedMaterialDocsCount > 0 ? `${approvedMaterialDocsCount} indexed` : 'Missing (Spec check N/A)'}
                </span>
              </div>
            </div>
          </div>

          <div>
            <div className="text-[11px] text-slate-500">Configuration Agent Audit Log</div>
            <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
              {transactionCount} Transactions Recorded
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Tracks approvals, rejections, uploads &amp; progress captures
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenConfigAgent && (
            <button
              type="button"
              onClick={onOpenConfigAgent}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5 text-blue-700" />
              Configuration Agent &amp; Log
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('organization')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
          >
            <Network className="w-3.5 h-3.5 text-blue-700" />
            Org Structure ({orgMemberCount})
          </button>
          <button
            type="button"
            onClick={() => onNavigate('capture')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 whitespace-nowrap"
          >
            Site Capture &amp; Takeoffs
          </button>
        </div>
      </section>

      {/* 5-Layer Architecture Hierarchy */}
      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">5-Layer Digital Twin Governance Hierarchy</h2>
            <p className="text-xs text-slate-500 mt-0.5">Select any architectural layer to inspect live records, connectors, agents, or controls.</p>
          </div>
        </div>
        <div className="divide-y divide-slate-200">
          {ARCHITECTURAL_LAYERS.map((layer) => (
            <button
              key={layer.level}
              type="button"
              onClick={() => onNavigate(layer.target)}
              className="w-full text-left px-6 py-4 hover:bg-slate-50 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4 group"
            >
              <div className="flex flex-col md:flex-row md:items-center gap-4 min-w-0">
                <span className="text-xs font-mono font-medium text-blue-700 w-16 shrink-0">{layer.level}</span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-900 group-hover:text-blue-700 transition-colors">
                    {layer.title}
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5">{layer.summary}</div>
                </div>
              </div>
              <div className="flex items-center gap-4 shrink-0">
                <span className="text-xs font-mono tabular-nums text-slate-600">{layer.statKey(state)}</span>
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-700 transition-colors" />
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Cross-Source Reasoning Spotlight + Real-Time Autonomous Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Latest Multi-Agent Cross-Source Reasoning Chain */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg flex flex-col">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Latest Cross-Source Reasoning Chain</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {latestChain ? `${latestChain.id} · ${latestChain.incomingSource} · ${latestChain.timestamp}` : 'No reasoning chains yet'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reasoning')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Inspect Full Trace
            </button>
          </div>
          {latestChain ? (
            <div className="p-6 space-y-5 flex-1">
              <div>
                <div className="text-sm font-semibold text-slate-900">{latestChain.eventTitle}</div>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">{latestChain.executiveSummary}</p>
              </div>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                {latestChain.steps.map((step) => (
                  <div key={step.stepOrder} className="px-4 py-3 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono text-slate-400 tabular-nums">0{step.stepOrder}.</span>
                        <span className="font-semibold text-slate-900">{step.agentName}</span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-slate-500">{step.layer}</span>
                      </div>
                      <p className="text-xs text-slate-600 mt-1">{step.assessment}</p>
                    </div>
                    <span
                      className={`text-xs font-medium shrink-0 whitespace-nowrap ${
                        step.severity === 'Critical'
                          ? 'text-red-700'
                          : step.severity === 'Warning'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {step.severity}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="p-6 flex-1 flex flex-col justify-between space-y-4">
              <div className="space-y-2">
                <div className="text-sm font-semibold text-slate-900">
                  {isFreshProject ? 'Initialize Your New Project Knowledge Base' : 'No Cross-Source Reasoning Chains Yet'}
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Upload initial project drawings, IFC specifications, safety/quality standards, contracts, budgets, and
                  your Primavera P6 <span className="font-mono">.xer</span> schedule into the 22-folder Knowledge Base,
                  then derive project site zoning or ingest live events.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => onNavigate('knowledge')}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  Open Knowledge Base
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('capture')}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  Configure Site Locations
                </button>
                <button
                  type="button"
                  onClick={onOpenIngest}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  Ingest Event
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Autonomous Notifications & Active Tasks */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg flex flex-col">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Autonomous Alerts & Assigned Tasks</h2>
              <p className="text-xs text-slate-500 mt-0.5">Live outputs dispatched by AI PMO Consultants</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('control')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Control Hub
            </button>
          </div>
          <div className="divide-y divide-slate-200 flex-1">
            {state.notifications.length === 0 ? (
              <div className="px-6 py-8 text-xs text-slate-500">
                No autonomous governance alerts have been triggered for this project yet.
              </div>
            ) : (
              state.notifications.slice(0, 3).map((n) => (
                <div key={n.id} className="px-6 py-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs">
                      {n.severity === 'Critical' ? (
                        <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
                      ) : n.severity === 'Warning' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      ) : (
                        <Cpu className="w-4 h-4 text-blue-600 shrink-0" />
                      )}
                      <span
                        className={`font-medium ${
                          n.severity === 'Critical'
                            ? 'text-red-700'
                            : n.severity === 'Warning'
                              ? 'text-amber-700'
                              : 'text-blue-700'
                        }`}
                      >
                        {n.severity}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-slate-500">{n.createdByAgent}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAcknowledgeNotification(n.id)}
                      className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                        n.acknowledged ? 'text-emerald-700' : 'text-blue-700 hover:text-blue-800'
                      }`}
                    >
                      {n.acknowledged ? 'Acknowledged' : 'Acknowledge'}
                    </button>
                  </div>
                  <div className="text-sm font-medium text-slate-900">{n.subject}</div>
                  <p className="text-xs text-slate-600 leading-relaxed">{n.summary}</p>
                </div>
              ))
            )}
          </div>
          <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/60">
            <div className="text-xs font-semibold text-slate-900 mb-2">Priority Autonomous Tasks</div>
            {state.tasks.length === 0 ? (
              <div className="text-xs text-slate-500">No open tasks assigned yet.</div>
            ) : (
              <div className="space-y-2">
                {state.tasks.slice(0, 3).map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => onToggleTaskStatus(t.id)}
                      className="flex items-center gap-2 text-left min-w-0 group"
                    >
                      <CheckCircle2
                        className={`w-4 h-4 shrink-0 ${
                          t.status === 'Resolved' ? 'text-emerald-600' : 'text-slate-300 group-hover:text-blue-600'
                        }`}
                      />
                      <span className={`truncate ${t.status === 'Resolved' ? 'line-through text-slate-400' : 'text-slate-700'}`}>
                        {t.title}
                      </span>
                    </button>
                    <span className="font-mono tabular-nums text-slate-500 shrink-0">{t.dueDate}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
