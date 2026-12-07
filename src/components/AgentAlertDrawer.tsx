import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  MessageSquare,
  Pin,
  PinOff,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  PlatformState,
  RegisterUpdate,
  WorkspaceSection,
} from '../types/pmo.ts';

type DrawerCategory = 'all' | 'alerts' | 'tasks' | 'approvals' | 'agent_risks';
type ItemPriority = 'Critical' | 'High' | 'Standard';

interface AggregatedAgentItem {
  key: string;
  kind: 'notification' | 'task' | 'register' | 'clarification' | 'workspace';
  category: Exclude<DrawerCategory, 'all'>;
  priority: ItemPriority;
  severityLabel: string;
  agentId?: string;
  agentName: string;
  agentLayer?: string;
  code: string;
  title: string;
  summary: string;
  meta: string;
  timestamp: string;
  isResolved: boolean;
  rawId: string;
  taskStatus?: 'Open' | 'In Progress' | 'Resolved';
  clarificationStatus?: 'Sent' | 'Response Received' | 'Overdue';
  approvalState?: RegisterUpdate['approvalState'];
}

export interface AgentAlertDrawerProps {
  state: PlatformState;
  storageScope: 'client' | 'admin';
  onAcknowledgeNotification: (id: string) => Promise<void>;
  onToggleTask: (id: string) => Promise<void>;
  onReviewRegister: (id: string, approvalState: RegisterUpdate['approvalState'], note?: string) => Promise<void>;
  onToggleClarification?: (id: string) => Promise<void>;
  onAskAssistant?: (prompt: string) => void;
  onOpenAgentWorkspace?: (agentId: string) => void;
  onOpenSection?: (section: WorkspaceSection) => void;
}

const PRIORITY_RANK: Record<ItemPriority, number> = {
  Critical: 0,
  High: 1,
  Standard: 2,
};

function findAgentByNameOrId(state: PlatformState, ref: string | undefined) {
  if (!ref) return undefined;
  const lower = ref.toLowerCase();
  return state.agents.find(
    (a) => a.id.toLowerCase() === lower || a.name.toLowerCase() === lower || a.name.toLowerCase().includes(lower)
  );
}

export function AgentAlertDrawer({
  state,
  storageScope,
  onAcknowledgeNotification,
  onToggleTask,
  onReviewRegister,
  onToggleClarification,
  onAskAssistant,
  onOpenAgentWorkspace,
  onOpenSection,
}: AgentAlertDrawerProps) {
  const openStorageKey = `pmo-agent-drawer-open-${storageScope}`;
  const pinStorageKey = `pmo-agent-drawer-pinned-${storageScope}`;

  const [open, setOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(openStorageKey) === '1';
    } catch {
      return false;
    }
  });
  const [pinned, setPinned] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(pinStorageKey) === '1';
    } catch {
      return false;
    }
  });

  const [category, setCategory] = useState<DrawerCategory>('all');
  const [selectedAgentFilter, setSelectedAgentFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeOnly, setActiveOnly] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(openStorageKey, open ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [open, openStorageKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(pinStorageKey, pinned ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [pinned, pinStorageKey]);

  useEffect(() => {
    if (!open || pinned) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, pinned]);

  const allItems = useMemo<AggregatedAgentItem[]>(() => {
    const items: AggregatedAgentItem[] = [];

    // 1. Agent Notifications / Alerts
    for (const n of state.notifications) {
      const agt = findAgentByNameOrId(state, n.createdByAgent);
      const priority: ItemPriority =
        n.severity === 'Critical' ? 'Critical' : n.severity === 'Warning' ? 'High' : 'Standard';
      items.push({
        key: `notif-${n.id}`,
        kind: 'notification',
        category: 'alerts',
        priority,
        severityLabel: `${n.severity} Alert`,
        agentId: agt?.id,
        agentName: agt?.name || n.createdByAgent || 'PMO Agent',
        agentLayer: agt?.layer,
        code: n.id,
        title: n.subject,
        summary: n.summary,
        meta: `To: ${n.recipient} · ${n.channel}`,
        timestamp: n.timestamp,
        isResolved: n.acknowledged,
        rawId: n.id,
      });
    }

    // 2. High-Priority & Active PMO Tasks across all agents
    for (const t of state.tasks) {
      const agt = findAgentByNameOrId(state, t.createdByAgent);
      const priority: ItemPriority =
        t.priority === 'Critical' ? 'Critical' : t.priority === 'High' ? 'High' : 'Standard';
      items.push({
        key: `task-${t.id}`,
        kind: 'task',
        category: 'tasks',
        priority,
        severityLabel: `${t.priority} Task · ${t.status}`,
        agentId: agt?.id,
        agentName: agt?.name || t.createdByAgent || 'PMO Agent',
        agentLayer: agt?.layer,
        code: t.id,
        title: t.title,
        summary: `Assigned to ${t.assignedTo} · Due ${t.dueDate}`,
        meta: `Event ${t.sourceEventId}`,
        timestamp: t.dueDate,
        isResolved: t.status === 'Resolved',
        rawId: t.id,
        taskStatus: t.status,
      });
    }

    // 3. Pending Governance Register Approvals from agents
    for (const r of state.registerUpdates) {
      const agt = findAgentByNameOrId(state, r.updatedByAgent);
      const isPending = r.approvalState === 'Auto-Logged';
      items.push({
        key: `reg-${r.id}`,
        kind: 'register',
        category: 'approvals',
        priority: isPending ? 'High' : 'Standard',
        severityLabel: isPending ? 'Approval Needed' : r.approvalState,
        agentId: agt?.id,
        agentName: agt?.name || r.updatedByAgent || 'Governance Agent',
        agentLayer: agt?.layer,
        code: r.recordCode,
        title: r.changeSummary,
        summary: r.impactQuantification,
        meta: r.registerName,
        timestamp: r.timestamp,
        isResolved: !isPending,
        rawId: r.id,
        approvalState: r.approvalState,
      });
    }

    // 4. Overdue / Open Agent Clarifications & RFIs
    for (const c of state.clarifications) {
      const agt = findAgentByNameOrId(state, c.requestedByAgent);
      const isOverdue = c.status === 'Overdue';
      items.push({
        key: `clr-${c.id}`,
        kind: 'clarification',
        category: 'alerts',
        priority: isOverdue ? 'Critical' : c.status === 'Sent' ? 'High' : 'Standard',
        severityLabel: isOverdue ? 'Overdue RFI' : `RFI · ${c.status}`,
        agentId: agt?.id,
        agentName: agt?.name || c.requestedByAgent || 'Contract Agent',
        agentLayer: agt?.layer,
        code: c.refCode,
        title: c.question,
        summary: `Target: ${c.targetParty} · ${c.contractClauseRef}`,
        meta: `Due ${c.dueDate}`,
        timestamp: c.dueDate,
        isResolved: c.status === 'Response Received',
        rawId: c.id,
        clarificationStatus: c.status,
      });
    }

    // 5. Critical & Warning items aggregated across ALL 18/19 individual Agent Workspaces
    for (const ws of state.agentWorkspaces) {
      const agt = state.agents.find((a) => a.id === ws.agentId);
      for (const rec of ws.records) {
        if (rec.status !== 'Critical' && rec.status !== 'Warning') continue;
        items.push({
          key: `ws-${ws.agentId}-${rec.id}`,
          kind: 'workspace',
          category: 'agent_risks',
          priority: rec.status === 'Critical' ? 'Critical' : 'High',
          severityLabel: `${rec.status} · ${ws.registerLabel}`,
          agentId: ws.agentId,
          agentName: agt?.name || ws.workspaceTitle,
          agentLayer: agt?.layer,
          code: rec.code,
          title: rec.title,
          summary: `${rec.metricOrImpact} · Owner: ${rec.owner}`,
          meta: `${rec.category} · ${rec.areaOrRef}`,
          timestamp: rec.date,
          isResolved: false,
          rawId: rec.id,
        });
      }
    }

    return items.sort((a, b) => {
      if (a.isResolved !== b.isResolved) return a.isResolved ? 1 : -1;
      const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (pDiff !== 0) return pDiff;
      return b.timestamp.localeCompare(a.timestamp);
    });
  }, [state]);

  const activeItems = useMemo(() => allItems.filter((i) => !i.isResolved), [allItems]);
  const criticalCount = useMemo(
    () => activeItems.filter((i) => i.priority === 'Critical').length,
    [activeItems]
  );
  const highCount = useMemo(
    () => activeItems.filter((i) => i.priority === 'High').length,
    [activeItems]
  );

  const agentOptions = useMemo(() => {
    const counts = new Map<string, { name: string; count: number }>();
    for (const item of activeOnly ? activeItems : allItems) {
      const existing = counts.get(item.agentName);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(item.agentName, { name: item.agentName, count: 1 });
      }
    }
    return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [activeItems, allItems, activeOnly]);

  const categoryCounts = useMemo(() => {
    const source = activeOnly ? activeItems : allItems;
    return {
      all: source.length,
      alerts: source.filter((i) => i.category === 'alerts').length,
      tasks: source.filter((i) => i.category === 'tasks').length,
      approvals: source.filter((i) => i.category === 'approvals').length,
      agent_risks: source.filter((i) => i.category === 'agent_risks').length,
    };
  }, [activeItems, allItems, activeOnly]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allItems.filter((item) => {
      if (activeOnly && item.isResolved) return false;
      if (category !== 'all' && item.category !== category) return false;
      if (selectedAgentFilter !== 'all' && item.agentName !== selectedAgentFilter) return false;
      if (q) {
        const hay = `${item.title} ${item.summary} ${item.agentName} ${item.code} ${item.meta}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allItems, activeOnly, category, selectedAgentFilter, searchQuery]);

  const runAction = async (key: string, fn: () => Promise<void>, successMsg: string) => {
    setBusyKey(key);
    setFeedback(null);
    try {
      await fn();
      setFeedback(successMsg);
      window.setTimeout(() => setFeedback(null), 2800);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to complete action.');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <>
      {/* Persistent Right-Edge Floating Launcher (keeps header clean & never overlaps bottom-right chatbot) */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open Agent Alerts and Priority Tasks Drawer"
          className="fixed right-0 top-1/2 -translate-y-1/2 z-40 flex items-center gap-2 pl-3 pr-3.5 py-2.5 bg-white border border-r-0 border-slate-300 rounded-l-xl shadow-md hover:bg-slate-50 hover:border-slate-400 transition-colors text-xs font-semibold text-slate-900"
        >
          <Bell className={`w-4 h-4 shrink-0 ${criticalCount > 0 ? 'text-red-700' : 'text-blue-700'}`} />
          <span className="hidden sm:inline whitespace-nowrap">Agent Alerts</span>
          <span
            className={`font-mono tabular-nums font-bold ${
              criticalCount > 0 ? 'text-red-700' : activeItems.length > 0 ? 'text-blue-700' : 'text-slate-500'
            }`}
          >
            {activeItems.length}
          </span>
        </button>
      )}

      {/* Optional subtle backdrop when unpinned so user can click outside to dismiss */}
      {open && !pinned && (
        <div
          aria-hidden="true"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-slate-900/20 transition-opacity"
        />
      )}

      {/* Slide-Over Persistent Notification Sidebar / Floating Drawer */}
      <aside
        aria-label="Aggregated Project Agent Alerts and High-Priority Tasks"
        aria-hidden={!open}
        className={`fixed top-0 right-0 bottom-0 z-50 w-full sm:w-[440px] max-w-full bg-white border-l border-slate-200 shadow-2xl flex flex-col transition-transform duration-200 ease-out ${
          open ? 'translate-x-0' : 'translate-x-full pointer-events-none'
        }`}
      >
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 shrink-0 bg-white">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-700 shrink-0" />
              <h2 className="text-sm font-bold text-slate-900 truncate">
                Agent Alerts &amp; Priority Tasks
              </h2>
            </div>
            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
              <span className={criticalCount > 0 ? 'text-red-700 font-semibold' : 'text-slate-600'}>
                {criticalCount} Critical
              </span>
              <span aria-hidden="true">·</span>
              <span className={highCount > 0 ? 'text-amber-700 font-semibold' : 'text-slate-600'}>
                {highCount} High
              </span>
              <span aria-hidden="true">·</span>
              <span>{agentOptions.length} Active Agents</span>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setPinned((p) => !p)}
              title={pinned ? 'Unpin drawer (click outside closes)' : 'Pin sidebar open while working'}
              aria-label={pinned ? 'Unpin sidebar' : 'Pin sidebar open'}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                pinned
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{pinned ? 'Pinned' : 'Pin'}</span>
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close alerts drawer"
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Filter Toolbar */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 space-y-3 shrink-0">
          {/* Segmented Category Tabs */}
          <div className="grid grid-cols-5 gap-1 p-1 bg-slate-200/70 rounded-lg text-[11px]">
            {(
              [
                { id: 'all', label: `All (${categoryCounts.all})` },
                { id: 'alerts', label: `Alerts (${categoryCounts.alerts})` },
                { id: 'tasks', label: `Tasks (${categoryCounts.tasks})` },
                { id: 'approvals', label: `Sign-Off (${categoryCounts.approvals})` },
                { id: 'agent_risks', label: `Agents (${categoryCounts.agent_risks})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategory(tab.id)}
                className={`py-1.5 px-1 font-medium rounded-md transition-colors truncate ${
                  category === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Search + Agent Selector */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search alerts, tasks..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
              />
            </div>

            <select
              aria-label="Filter by Project Agent"
              value={selectedAgentFilter}
              onChange={(e) => setSelectedAgentFilter(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:border-blue-700 truncate"
            >
              <option value="all">All Project Agents ({state.agents.length})</option>
              {agentOptions.map((opt) => (
                <option key={opt.name} value={opt.name}>
                  {opt.name} ({opt.count})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-600">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={activeOnly}
                onChange={(e) => setActiveOnly(e.target.checked)}
                className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
              <span>Show unresolved high-priority items only</span>
            </label>
            <span className="font-mono tabular-nums text-slate-500">
              {filteredItems.length} shown
            </span>
          </div>
        </div>

        {/* Inline Action Confirmation */}
        {feedback && (
          <div className="px-5 py-2.5 bg-blue-50 border-b border-blue-100 text-xs font-medium text-blue-800 shrink-0">
            {feedback}
          </div>
        )}

        {/* Aggregated Feed */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
          {filteredItems.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <CheckCircle2 className="w-7 h-7 text-emerald-600 mx-auto" />
              <div className="text-sm font-semibold text-slate-900">All Clear in This View</div>
              <p className="text-xs text-slate-500 max-w-xs mx-auto leading-relaxed">
                {activeOnly
                  ? 'No unresolved alerts, high-priority tasks, or critical agent escalations match your current filters.'
                  : 'No agent items match your search or filter selection.'}
              </p>
              {(searchQuery || selectedAgentFilter !== 'all' || category !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedAgentFilter('all');
                    setCategory('all');
                  }}
                  className="mt-2 px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50"
                >
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            filteredItems.map((item) => {
              const busy = busyKey === item.key;
              const priorityColor = item.isResolved
                ? 'text-emerald-700'
                : item.priority === 'Critical'
                  ? 'text-red-700'
                  : item.priority === 'High'
                    ? 'text-amber-700'
                    : 'text-slate-600';

              return (
                <div
                  key={item.key}
                  className={`px-5 py-4 space-y-2 transition-colors ${
                    item.isResolved ? 'bg-slate-50/50 opacity-75' : 'bg-white hover:bg-slate-50/60'
                  }`}
                >
                  {/* Clean unboxed metadata row */}
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span className={`inline-flex items-center gap-1 font-semibold ${priorityColor}`}>
                        {item.priority === 'Critical' && !item.isResolved && (
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        )}
                        {item.priority === 'High' && !item.isResolved && (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        {item.isResolved && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                        {item.severityLabel}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-slate-700 truncate">{item.agentName}</span>
                    </div>
                    <span className="font-mono tabular-nums text-slate-400 shrink-0">{item.code}</span>
                  </div>

                  {/* Primary Title & Context */}
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-slate-900 leading-snug">{item.title}</div>
                    <div className="text-xs text-slate-600 leading-relaxed">{item.summary}</div>
                    <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5">
                      <span className="truncate">{item.meta}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums shrink-0">{item.timestamp}</span>
                    </div>
                  </div>

                  {/* Direct Inline Actions */}
                  <div className="pt-1.5 flex flex-wrap items-center gap-2">
                    {item.kind === 'notification' && !item.isResolved && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            item.key,
                            () => onAcknowledgeNotification(item.rawId),
                            `Acknowledged ${item.code}.`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Acknowledge
                      </button>
                    )}

                    {item.kind === 'task' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            item.key,
                            () => onToggleTask(item.rawId),
                            item.taskStatus === 'Open'
                              ? `Started task ${item.code}.`
                              : item.taskStatus === 'In Progress'
                                ? `Resolved task ${item.code}.`
                                : `Reopened task ${item.code}.`
                          )
                        }
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md disabled:opacity-50 whitespace-nowrap ${
                          item.taskStatus === 'In Progress'
                            ? 'text-white bg-emerald-700 hover:bg-emerald-800'
                            : 'text-slate-800 bg-white border border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <Check className="w-3 h-3" />
                        {item.taskStatus === 'Open'
                          ? 'Start Task'
                          : item.taskStatus === 'In Progress'
                            ? 'Mark Resolved'
                            : 'Reopen'}
                      </button>
                    )}

                    {item.kind === 'register' && !item.isResolved && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(
                              item.key,
                              () =>
                                onReviewRegister(
                                  item.rawId,
                                  'Approved',
                                  'Approved via Centralized Agent Alerts Drawer'
                                ),
                              `Approved ${item.code}.`
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                        >
                          <Check className="w-3 h-3" />
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void runAction(
                              item.key,
                              () =>
                                onReviewRegister(
                                  item.rawId,
                                  'Rejected',
                                  'Rejected via Centralized Agent Alerts Drawer'
                                ),
                              `Rejected ${item.code}.`
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                        >
                          <X className="w-3 h-3" />
                          Reject
                        </button>
                      </>
                    )}

                    {item.kind === 'clarification' && onToggleClarification && !item.isResolved && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            item.key,
                            () => onToggleClarification(item.rawId),
                            `Marked ${item.code} response received.`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Mark Received
                      </button>
                    )}

                    {onAskAssistant && (
                      <button
                        type="button"
                        onClick={() => {
                          onAskAssistant(
                            `Explain the current impact and recommended next action for [${item.code}] (${item.agentName}): "${item.title}".`
                          );
                          if (!pinned) setOpen(false);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 hover:text-blue-800 hover:bg-blue-50 rounded-md whitespace-nowrap"
                      >
                        <MessageSquare className="w-3 h-3" />
                        Ask Assistant
                      </button>
                    )}

                    {onOpenAgentWorkspace && item.agentId && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenAgentWorkspace(item.agentId!);
                          if (!pinned) setOpen(false);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-600 hover:text-blue-700 rounded-md whitespace-nowrap ml-auto"
                      >
                        Open Agent
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer Summary / Quick Link */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3 text-xs text-slate-500 shrink-0">
          <span className="truncate">
            Aggregating {state.agents.length} project agents · {state.projectCode}
          </span>
          {onOpenSection && (
            <button
              type="button"
              onClick={() => {
                onOpenSection('control');
                if (!pinned) setOpen(false);
              }}
              className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Control Hub
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </aside>
    </>
  );
}
