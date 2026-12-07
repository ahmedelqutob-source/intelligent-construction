import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Bot, Plus, FolderOpen, CheckCircle2 } from 'lucide-react';
import type { AgentLayerName, AgentWorkspaceRecord, KBDocument, KBFolderNumber, PlatformState, SiteLocation } from '../types/pmo.ts';
import { ScheduleWorkspacePanel } from './ScheduleWorkspacePanel.tsx';
import { ProjectZoningDashboard } from './ProjectZoningDashboard.tsx';
import { TransactionAuditLedger } from './TransactionAuditLedger.tsx';

interface AgentsTeamViewProps {
  state: PlatformState;
  focusedAgentId?: string | null;
  onClearFocusedAgent?: () => void;
  onToggleAutonomy: (agentId: string) => Promise<void>;
  onUploadKBFile?: (payload: {
    fileName: string;
    mimeType: string;
    dataUrl: string;
    relativePath?: string;
    folderNumber?: KBFolderNumber | '';
    discipline?: string;
    contractor?: string;
    area?: string;
  }) => Promise<KBDocument>;
  onStateUpdate?: (state: PlatformState) => void;
  onOpenZoningModal?: (mode: 'suggest' | 'manual' | 'excel', editingLocation?: SiteLocation | null) => void;
  onAddWorkspaceRecord: (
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
  ) => Promise<void>;
}

const LAYER_ORDER: AgentLayerName[] = [
  'Executive Layer',
  'Project Controls Layer',
  'Engineering Layer',
  'Construction Layer',
  'Governance Layer',
  'Stakeholder Layer',
];

export function AgentsTeamView({
  state,
  focusedAgentId,
  onClearFocusedAgent,
  onToggleAutonomy,
  onUploadKBFile,
  onStateUpdate,
  onOpenZoningModal,
  onAddWorkspaceRecord,
}: AgentsTeamViewProps) {
  const [selectedLayer, setSelectedLayer] = useState<'ALL' | AgentLayerName>('ALL');
  const [activeAgentId, setActiveAgentId] = useState<string | null>(focusedAgentId ?? null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  useEffect(() => {
    if (focusedAgentId) {
      setActiveAgentId(focusedAgentId);
      setShowAddForm(false);
    }
  }, [focusedAgentId]);

  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [areaOrRef, setAreaOrRef] = useState('');
  const [metricOrImpact, setMetricOrImpact] = useState('');
  const [owner, setOwner] = useState('');
  const [status, setStatus] = useState<AgentWorkspaceRecord['status']>('Open');
  const [savingRecord, setSavingRecord] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);

  const kbDocsSignature = useMemo(
    () => state.kbDocuments.map((d) => `${d.id}:${d.area}:${d.fileUrl || ''}`).join('|'),
    [state.kbDocuments]
  );

  const visibleLayers = selectedLayer === 'ALL' ? LAYER_ORDER : [selectedLayer];

  const handleToggle = async (id: string) => {
    setTogglingId(id);
    try {
      await onToggleAutonomy(id);
    } finally {
      setTogglingId(null);
    }
  };

  const activeAgent = activeAgentId ? state.agents.find((a) => a.id === activeAgentId) ?? null : null;
  const activeWorkspace = activeAgent
    ? state.agentWorkspaces.find((w) => w.agentId === activeAgent.id) ?? null
    : null;

  const handleCreateRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAgent) return;
    setSavingRecord(true);
    setRecordError(null);
    try {
      await onAddWorkspaceRecord(activeAgent.id, {
        code,
        title,
        category: category || activeAgent.monitors[0] || 'General',
        areaOrRef: areaOrRef || 'Project-Wide',
        metricOrImpact: metricOrImpact || 'Pending Review',
        owner: owner || activeAgent.name,
        status,
      });
      setCode('');
      setTitle('');
      setCategory('');
      setAreaOrRef('');
      setMetricOrImpact('');
      setOwner('');
      setShowAddForm(false);
    } catch (err) {
      setRecordError(err instanceof Error ? err.message : 'Unable to save record.');
    } finally {
      setSavingRecord(false);
    }
  };

  if (activeAgent && activeWorkspace) {
    const linkedTasks = state.tasks.filter(
      (t) => t.createdByAgent.toLowerCase() === activeAgent.name.toLowerCase()
    );
    const linkedDocs = state.kbDocuments.filter((d) =>
      d.linkedAgents.some((la) => la.toLowerCase() === activeAgent.name.toLowerCase())
    );
    const linkedClarifications = state.clarifications.filter(
      (c) => c.requestedByAgent.toLowerCase() === activeAgent.name.toLowerCase()
    );

    return (
      <div className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setActiveAgentId(null);
                setShowAddForm(false);
                onClearFocusedAgent?.();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              All {state.agents.length} Agents
            </button>
            <div>
              <div className="text-xs font-mono text-blue-700">
                {activeAgent.layer} · {activeWorkspace.registerLabel}
              </div>
              <h1 className="text-xl font-semibold text-slate-900">{activeAgent.name} Workspace</h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Switch Agent Workspace"
              value={activeAgent.id}
              onChange={(e) => {
                setActiveAgentId(e.target.value);
                setShowAddForm(false);
                onClearFocusedAgent?.();
              }}
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
            >
              {state.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={togglingId === activeAgent.id}
              onClick={() => handleToggle(activeAgent.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 ${
                activeAgent.autonomyMode === 'Autonomous'
                  ? 'bg-blue-50 text-blue-800 border-blue-200'
                  : 'bg-slate-50 text-slate-700 border-slate-300'
              }`}
            >
              Mode: {activeAgent.autonomyMode}
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Entry
            </button>
          </div>
        </div>

        {/* Agent Summary Strip */}
        <section className="bg-white border border-slate-200 rounded-lg p-5 grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
          <div className="md:col-span-7 space-y-1">
            <div className="text-xs font-mono text-slate-500">Monitored Scope: {activeAgent.monitors.join(' · ')}</div>
            <p className="text-sm text-slate-700">{activeAgent.roleSummary}</p>
            <div className="text-xs text-slate-800 pt-1">
              <span className="font-semibold text-slate-500">Current Focus: </span>
              {activeAgent.currentFocus}
            </div>
          </div>
          <div className="md:col-span-5 grid grid-cols-3 gap-4 border-t md:border-t-0 md:border-l border-slate-200 pt-4 md:pt-0 md:pl-6">
            <div>
              <div className="text-xs text-slate-500">Register Rows</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                {activeWorkspace.records.length}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Anomalies</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                {activeAgent.anomaliesDetected}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Actions Issued</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                {activeAgent.actionsIssued}
              </div>
            </div>
          </div>
        </section>

        {/* Inline Add Entry Form */}
        {showAddForm && (
          <form onSubmit={handleCreateRecord} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Log New Entry into {activeWorkspace.registerLabel}
              </h2>
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="text-xs text-slate-500 hover:text-slate-800"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{activeWorkspace.columns[0]}</label>
                <input
                  type="text"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="e.g. RSK-091 or SAF-210"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">{activeWorkspace.columns[1]}</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Describe event, finding, or register item..."
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{activeWorkspace.columns[2]}</label>
                <input
                  type="text"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder={activeAgent.monitors[0] || 'Category'}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{activeWorkspace.columns[3]}</label>
                <input
                  type="text"
                  value={areaOrRef}
                  onChange={(e) => setAreaOrRef(e.target.value)}
                  placeholder="Zone / Milestone / Ref"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{activeWorkspace.columns[4]}</label>
                <input
                  type="text"
                  value={metricOrImpact}
                  onChange={(e) => setMetricOrImpact(e.target.value)}
                  placeholder="Quantified impact or variance"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">{activeWorkspace.columns[5]}</label>
                <input
                  type="text"
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                  placeholder="Assigned owner / contractor"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">State</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as AgentWorkspaceRecord['status'])}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="Open">Open</option>
                  <option value="Active">Active</option>
                  <option value="Critical">Critical</option>
                  <option value="Warning">Warning</option>
                  <option value="Nominal">Nominal</option>
                  <option value="Closed">Closed</option>
                </select>
              </div>
            </div>
            {recordError && <div className="text-xs text-red-700 font-medium">{recordError}</div>}
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingRecord}
                className="px-4 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
              >
                {savingRecord ? 'Saving...' : `Save to ${activeWorkspace.registerLabel}`}
              </button>
            </div>
          </form>
        )}

        {/* Project Zoning Dashboard inside Scope Agent Workspace */}
        {activeAgent.id === 'agt-scope' && (
          <ProjectZoningDashboard
            locations={state.siteLocations}
            kbDocsSignature={kbDocsSignature}
            onOpenZoningModal={onOpenZoningModal}
          />
        )}

        {/* Active Project Schedule Viewer inside Schedule Agent Workspace */}
        {activeAgent.id === 'agt-schedule' && (
          <ScheduleWorkspacePanel
            kbDocuments={state.kbDocuments}
            onUploadKBFile={onUploadKBFile}
            onStateUpdate={onStateUpdate}
            onOpenZoningModal={onOpenZoningModal}
          />
        )}

        {/* Immutable Transaction Audit Ledger inside Configuration Agent Workspace */}
        {activeAgent.id === 'agt-config' && (
          <TransactionAuditLedger transactions={state.transactionLog ?? []} />
        )}

        {/* Primary Domain Register / Log Table */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">{activeWorkspace.workspaceTitle}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live register maintained by {activeAgent.name} and synchronized with autonomous reasoning updates.
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {activeWorkspace.records.length} Entries
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6">{activeWorkspace.columns[0]}</th>
                  <th className="py-2.5 px-4">{activeWorkspace.columns[1]}</th>
                  <th className="py-2.5 px-4">{activeWorkspace.columns[2]}</th>
                  <th className="py-2.5 px-4">{activeWorkspace.columns[3]}</th>
                  <th className="py-2.5 px-4">{activeWorkspace.columns[4]}</th>
                  <th className="py-2.5 px-4">{activeWorkspace.columns[5]}</th>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-6">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {activeWorkspace.records.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-6 font-mono text-blue-700 whitespace-nowrap">{rec.code}</td>
                    <td className="py-3 px-4 font-medium text-slate-900 max-w-md">{rec.title}</td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{rec.category}</td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{rec.areaOrRef}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {rec.metricOrImpact}
                    </td>
                    <td className="py-3 px-4 text-slate-700 whitespace-nowrap">{rec.owner}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">{rec.date}</td>
                    <td className="py-3 px-6 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          rec.status === 'Critical'
                            ? 'text-red-700'
                            : rec.status === 'Warning' || rec.status === 'Open'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {rec.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Cross-Linked KB Records & Agent Tasks/Clarifications */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Linked Knowledge Base Files</h3>
              <span className="text-xs font-mono tabular-nums text-slate-500">{linkedDocs.length}</span>
            </div>
            {linkedDocs.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No Knowledge Base files currently assigned to this agent.</div>
            ) : (
              <div className="divide-y divide-slate-200">
                {linkedDocs.slice(0, 5).map((doc) => (
                  <div key={doc.id} className="px-6 py-3 text-xs space-y-1">
                    <div className="flex items-center justify-between font-mono text-[11px] text-slate-500">
                      <span>
                        {doc.id} · {doc.folderNumber} {doc.folderName}
                      </span>
                      <span>{doc.date}</span>
                    </div>
                    <div className="font-medium text-slate-900">{doc.title}</div>
                    <div className="text-slate-600">{doc.area} · {doc.contractor}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Tasks & Clarifications Issued by Agent</h3>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {linkedTasks.length + linkedClarifications.length}
              </span>
            </div>
            {linkedTasks.length + linkedClarifications.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No open tasks or clarifications currently issued by this agent.</div>
            ) : (
              <div className="divide-y divide-slate-200">
                {linkedTasks.map((t) => (
                  <div key={t.id} className="px-6 py-3 text-xs flex items-start justify-between gap-3">
                    <div>
                      <div className="font-mono text-[11px] text-slate-500">{t.id} · Task · Due {t.dueDate}</div>
                      <div className="font-medium text-slate-900 mt-0.5">{t.title}</div>
                    </div>
                    <span className="inline-flex items-center gap-1 text-slate-700 font-medium shrink-0">
                      <CheckCircle2 className="w-3.5 h-3.5 text-blue-700" />
                      {t.status}
                    </span>
                  </div>
                ))}
                {linkedClarifications.map((c) => (
                  <div key={c.id} className="px-6 py-3 text-xs flex items-start justify-between gap-3">
                    <div>
                      <div className="font-mono text-[11px] text-blue-700">{c.refCode} · Clarification · {c.targetParty}</div>
                      <div className="text-slate-800 mt-0.5">{c.question}</div>
                    </div>
                    <span className="text-amber-700 font-medium shrink-0">{c.status}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="text-xs font-mono text-blue-700">Level 3 · AI Consultant Layer</div>
          <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
            {state.agents.length} Specialized AI PMO Consultants &amp; Dedicated Workspaces
          </h1>
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setSelectedLayer('ALL')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              selectedLayer === 'ALL' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Layers ({state.agents.length})
          </button>
          {LAYER_ORDER.map((layer) => (
            <button
              key={layer}
              type="button"
              onClick={() => setSelectedLayer(layer)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                selectedLayer === layer ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {layer.replace(' Layer', '')}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-6">
        {visibleLayers.map((layer) => {
          const agentsInLayer = state.agents.filter((a) => a.layer === layer);
          return (
            <section key={layer} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Bot className="w-4 h-4 text-blue-700" />
                  <h2 className="text-sm font-semibold text-slate-900">{layer}</h2>
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-500">
                  {agentsInLayer.length} {agentsInLayer.length === 1 ? 'Consultant' : 'Consultants'}
                </span>
              </div>

              <div className="divide-y divide-slate-200">
                {agentsInLayer.map((agent) => {
                  const ws = state.agentWorkspaces.find((w) => w.agentId === agent.id);
                  return (
                    <div
                      key={agent.id}
                      className="px-6 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/60 transition-colors"
                    >
                      <div className="space-y-1.5 max-w-2xl">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-900">{agent.name}</h3>
                          {ws && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="text-xs font-mono text-blue-700">{ws.registerLabel}</span>
                            </>
                          )}
                        </div>
                        <p className="text-xs text-slate-600">{agent.roleSummary}</p>
                        <div className="text-xs text-slate-700">
                          <span className="font-medium text-slate-500">Monitors: </span>
                          <span className="font-mono text-slate-600">{agent.monitors.join(' · ')}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 shrink-0">
                        <div className="text-right">
                          <div className="text-[11px] text-slate-500">Records</div>
                          <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                            {ws?.records.length ?? 0}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px] text-slate-500">Anomalies</div>
                          <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                            {agent.anomaliesDetected}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={togglingId === agent.id}
                          onClick={() => handleToggle(agent.id)}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                            agent.autonomyMode === 'Autonomous'
                              ? 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                              : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                          }`}
                        >
                          {agent.autonomyMode}
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveAgentId(agent.id)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          Open Workspace
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
