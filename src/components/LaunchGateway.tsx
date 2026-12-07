import { useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  AlertTriangle,
  ShieldAlert,
  MessageSquare,
  Camera,
  LayoutDashboard,
  Cpu,
  FolderKanban,
  Activity,
} from 'lucide-react';
import type { PlatformState, ProjectControlVerdict, ProjectSummary } from '../types/pmo.ts';

interface LaunchGatewayProps {
  state: PlatformState | null;
  loading: boolean;
  loadError: string | null;
  projects: ProjectSummary[];
  activeProjectId: string;
  switchingProject: boolean;
  onSwitchProject: (projectId: string) => Promise<void>;
  onSelectPortal: (portal: 'client' | 'admin') => void;
}

function deriveControlSummary(state: PlatformState | null): {
  verdict: ProjectControlVerdict;
  pendingDecisions: number;
  openAlerts: number;
} {
  if (!state) {
    return { verdict: 'Under Control', pendingDecisions: 0, openAlerts: 0 };
  }

  const pendingRegisters = state.registerUpdates.filter((r) => r.approvalState === 'Auto-Logged').length;
  const pendingDocs = state.kbDocuments.filter((d) => d.status === 'Under Review' || d.status === 'Flagged').length;
  const unackNotifs = state.notifications.filter((n) => !n.acknowledged).length;

  const hasOutOfControlSite = state.siteEvidence.some(
    (ev) => ev.controlStatus === 'Out of Control' || ev.crossCheck?.controlStatus === 'Out of Control'
  );
  const criticalBaselines = state.baselines.filter((b) => b.status === 'Critical').length;
  const warningBaselines = state.baselines.filter((b) => b.status === 'Warning').length;
  const criticalTasks = state.tasks.filter((t) => t.status !== 'Resolved' && t.priority === 'Critical').length;

  let verdict: ProjectControlVerdict = 'Under Control';
  if (hasOutOfControlSite || criticalBaselines >= 2 || (criticalBaselines >= 1 && criticalTasks >= 2)) {
    verdict = 'Out of Control';
  } else if (criticalBaselines >= 1 || warningBaselines >= 1 || pendingRegisters > 0) {
    verdict = 'Watch / Minor Variance';
  }

  return {
    verdict,
    pendingDecisions: pendingRegisters + pendingDocs,
    openAlerts: unackNotifs,
  };
}

export function LaunchGateway({
  state,
  loading,
  loadError,
  projects,
  activeProjectId,
  switchingProject,
  onSwitchProject,
  onSelectPortal,
}: LaunchGatewayProps) {
  const [copiedClientLink, setCopiedClientLink] = useState(false);

  const summary = deriveControlSummary(state);

  const handleCopyClientLink = async () => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    url.pathname = '/';
    url.search = '?portal=client&locked=1';
    try {
      await navigator.clipboard.writeText(url.toString());
      setCopiedClientLink(true);
      window.setTimeout(() => setCopiedClientLink(false), 2400);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const verdictStyles =
    summary.verdict === 'Out of Control'
      ? { color: 'text-red-700', Icon: ShieldAlert, label: 'Out of Control' }
      : summary.verdict === 'Watch / Minor Variance'
        ? { color: 'text-amber-700', Icon: AlertTriangle, label: 'Watch · Minor Variance' }
        : { color: 'text-emerald-700', Icon: CheckCircle2, label: 'Under Control' };
  const VerdictIcon = verdictStyles.Icon;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="h-16 bg-white border-b border-slate-200 px-6 sm:px-10 flex items-center justify-between gap-8 shrink-0">
        <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          PMO-Digital Twin
        </span>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={() => onSelectPortal('client')}
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            Client Workspace
          </button>
          <button
            type="button"
            onClick={() => onSelectPortal('admin')}
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            Autonomous Console
          </button>
        </nav>

        <button
          type="button"
          onClick={handleCopyClientLink}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
        >
          {copiedClientLink ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600" />
              Client Link Copied
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 text-slate-500" />
              Copy Client Link
            </>
          )}
        </button>
      </header>

      <main className="flex-1 w-full max-w-[1200px] mx-auto px-6 sm:px-10 py-12 sm:py-16 flex flex-col justify-center">
        {/* Hero Intro */}
        <div className="max-w-2xl space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Workspace Gateway</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-slate-700">{state?.projectName ?? 'Loading project...'}</span>
            {state && (
              <>
                <span aria-hidden="true">·</span>
                <span className={`inline-flex items-center gap-1 font-semibold ${verdictStyles.color}`}>
                  <VerdictIcon className="w-3.5 h-3.5" />
                  {verdictStyles.label}
                </span>
              </>
            )}
          </div>

          <h1
            className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-tight"
            style={{ textWrap: 'balance' }}
          >
            Select Your PMO Workspace
          </h1>

          <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
            Clients and field teams work inside a calm communication and site capture portal, while PMO administrators
            retain full access to the autonomous multi-agent engine behind it.
          </p>
        </div>

        {/* Project Selector Bar (when multiple projects exist) */}
        {projects.length > 1 && (
          <div className="mt-8 flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <label htmlFor="gateway-project-select" className="font-medium text-slate-700">
              Active Project:
            </label>
            <select
              id="gateway-project-select"
              disabled={switchingProject}
              value={activeProjectId}
              onChange={(e) => void onSwitchProject(e.target.value)}
              className="px-3 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.projectName} ({p.projectCode}) · {p.kbDocCount} KB Docs
                </option>
              ))}
            </select>
          </div>
        )}

        {loadError && (
          <div className="mt-8 bg-white border border-red-200 rounded-xl p-5 text-sm text-red-800">{loadError}</div>
        )}

        {/* Two-Column Balanced Gateway Cards */}
        <div className="mt-10 grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
          {/* Primary Focal Anchor: Client Workspace (Frontend) */}
          <section className="bg-white border border-slate-200 rounded-xl p-8 flex flex-col justify-between gap-8">
            <div className="space-y-6">
              <div className="space-y-2">
                <div className="text-xs font-medium text-blue-700">Frontend · Client &amp; Field Portal</div>
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">Client Workspace</h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  A clean, distraction-free communication platform between project stakeholders and the autonomous PMO
                  engine. Complexity stays hidden while decisions stay immediate.
                </p>
              </div>

              <div className="border-t border-slate-100 pt-5 space-y-4">
                <div className="flex items-start gap-3">
                  <LayoutDashboard className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900">Executive Control Dashboard</div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Live under-control verdict, progress, schedule and BOQ variance, plus one-click client approvals.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <MessageSquare className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900">PMO Assistant Chatbot</div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Ask natural questions, attach documents or photos, and get instant answers backed by the live KB.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Camera className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900">Streamlined Site Capture</div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Snap or upload site media for instant scope, schedule, material recognition, and BOQ evaluation.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="pt-6 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
              <div className="text-xs text-slate-500 font-mono tabular-nums">
                {loading
                  ? 'Syncing live state...'
                  : `${summary.pendingDecisions} pending approvals · ${state?.siteEvidence.length ?? 0} site captures`}
              </div>
              <button
                type="button"
                disabled={loading || !state}
                onClick={() => onSelectPortal('client')}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                Open Client Workspace
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </section>

          {/* Secondary Card: Autonomous PMO Console (Backend) */}
          <section className="bg-white border border-slate-200 rounded-xl p-8 flex flex-col justify-between gap-8">
            <div className="space-y-6">
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-500">Backend · Operations &amp; Governance</div>
                <h2 className="text-2xl font-bold tracking-tight text-slate-900">Autonomous PMO Console</h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  The full multi-agent engineering control room for PMO directors, planners, and system administrators
                  managing baselines, connectors, and governance.
                </p>
              </div>

              <div className="border-t border-slate-100 pt-5 space-y-4">
                <div className="flex items-start gap-3">
                  <Cpu className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      {state?.agents.length ?? 19} Autonomous Agents &amp; Reasoning Engine
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Cross-source anomaly detection across Scope, Schedule, Cost, Material, Quality, Safety, and Risk.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <FolderKanban className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900">22-Folder Knowledge Base &amp; Baselines</div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      IFC drawings, Primavera P6 schedules, BOQ registers, zone links, and document review workflows.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <Activity className="w-4 h-4 text-slate-700 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      Email Gateway, Meeting Bots &amp; Configuration Audit
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Live IMAP/SMTP ingestion, automated Teams/Zoom attendance, and immutable transaction audit ledger.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="pt-6 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
              <div className="text-xs text-slate-500 font-mono tabular-nums">
                {loading
                  ? 'Syncing live state...'
                  : `${state?.kbDocuments.length ?? 0} KB docs · ${state?.siteLocations.length ?? 0} zones · ${state?.transactionLog?.length ?? 0} audit entries`}
              </div>
              <button
                type="button"
                disabled={loading || !state}
                onClick={() => onSelectPortal('admin')}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                Open Autonomous Console
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </section>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white px-6 sm:px-10 py-4 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-4">
        <span>Shared Live Knowledge Base · Both portals synchronize in real time</span>
        <span className="font-mono tabular-nums">
          {state ? `${state.projectCode} · ${state.projectName}` : 'Connecting...'}
        </span>
      </footer>
    </div>
  );
}
