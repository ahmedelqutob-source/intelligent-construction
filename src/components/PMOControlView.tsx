import { useState, type FormEvent } from 'react';
import { CheckCircle2, Mail, Send, ShieldCheck, XCircle } from 'lucide-react';
import type { EmailMessageRecord, PlatformState, RegisterUpdate } from '../types/pmo.ts';
import { TransactionAuditLedger } from './TransactionAuditLedger.tsx';

interface PMOControlViewProps {
  state: PlatformState;
  defaultEmailRecipients?: string;
  onToggleTask: (id: string) => Promise<void>;
  onAcknowledgeNotification: (id: string) => Promise<void>;
  onToggleClarification: (id: string) => Promise<void>;
  onVerifyRegister: (id: string) => Promise<void>;
  onReviewRegister?: (
    id: string,
    approvalState: RegisterUpdate['approvalState'],
    note?: string
  ) => Promise<void>;
  onEmailControlItem?: (
    entityType: 'notification' | 'clarification',
    entityId: string,
    to: string
  ) => Promise<EmailMessageRecord>;
}

type ControlTab = 'actions' | 'baselines' | 'audit';

export function PMOControlView({
  state,
  defaultEmailRecipients = '',
  onToggleTask,
  onAcknowledgeNotification,
  onToggleClarification,
  onVerifyRegister,
  onReviewRegister,
  onEmailControlItem,
}: PMOControlViewProps) {
  const [activeTab, setActiveTab] = useState<ControlTab>('actions');
  const [registerReviewNote, setRegisterReviewNote] = useState('');
  const [reviewingRegisterId, setReviewingRegisterId] = useState<string | null>(null);
  const contacts = state.emailContacts ?? [];
  const [composeTarget, setComposeTarget] = useState<{
    entityType: 'notification' | 'clarification';
    entityId: string;
  } | null>(null);
  const [selectedEmails, setSelectedEmails] = useState<string[]>(() =>
    defaultEmailRecipients
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const [sendingEmail, setSendingEmail] = useState(false);
  const [emailFeedback, setEmailFeedback] = useState<{
    entityId: string;
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const handleRegisterAction = async (
    id: string,
    approvalState: RegisterUpdate['approvalState']
  ) => {
    setReviewingRegisterId(id);
    try {
      if (onReviewRegister) {
        await onReviewRegister(id, approvalState, registerReviewNote.trim() || undefined);
      } else {
        await onVerifyRegister(id);
      }
      setRegisterReviewNote('');
    } finally {
      setReviewingRegisterId(null);
    }
  };

  const toggleContactEmail = (addr: string) => {
    const lower = addr.toLowerCase();
    setSelectedEmails((prev) =>
      prev.includes(lower) ? prev.filter((x) => x !== lower) : [...prev, lower]
    );
  };

  const openEmailComposer = (entityType: 'notification' | 'clarification', entityId: string) => {
    if (composeTarget?.entityId === entityId && composeTarget.entityType === entityType) {
      setComposeTarget(null);
      return;
    }
    setComposeTarget({ entityType, entityId });
    setEmailFeedback(null);
    if (selectedEmails.length === 0 && defaultEmailRecipients) {
      setSelectedEmails(
        defaultEmailRecipients
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
      );
    }
  };

  const handleDispatchControlEmail = async (
    e: FormEvent,
    entityType: 'notification' | 'clarification',
    entityId: string
  ) => {
    e.preventDefault();
    if (!onEmailControlItem) return;
    setSendingEmail(true);
    setEmailFeedback(null);
    try {
      const validSet = new Set(contacts.map((c) => c.email.toLowerCase()));
      const validSelected = selectedEmails.filter((em) => validSet.has(em));
      const target =
        validSelected.length > 0
          ? validSelected.join(', ')
          : defaultEmailRecipients
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter((em) => validSet.has(em))
              .join(', ');
      if (!target.trim()) {
        throw new Error('Select at least one authorized contact from the Contacts Directory.');
      }
      const rec = await onEmailControlItem(entityType, entityId, target);
      setEmailFeedback({
        entityId,
        kind: 'success',
        text: `Dispatched via SMTP to ${rec.to.join(', ')} (${rec.id}).`,
      });
      setComposeTarget(null);
    } catch (err) {
      setEmailFeedback({
        entityId,
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to send email.',
      });
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="text-xs font-mono text-blue-700">Level 4 · PMO Control Layer</div>
          <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
            Autonomous PMO Governance Hub & 7 Project Baselines
          </h1>
        </div>
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setActiveTab('actions')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'actions' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Autonomous Actions & Registers
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('baselines')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'baselines' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Project Baselines (7)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'audit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Transaction Audit Log ({state.transactionLog?.length ?? 0})
          </button>
        </div>
      </div>

      {activeTab === 'audit' && (
        <TransactionAuditLedger transactions={state.transactionLog ?? []} />
      )}

      {activeTab === 'baselines' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Governing Project Baselines</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Reference baselines monitored continuously by AI PMO consultants against incoming live data.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500">7 Active Domains</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6">Baseline Domain</th>
                  <th className="py-2.5 px-4">Required Artifacts</th>
                  <th className="py-2.5 px-4">Control Metric</th>
                  <th className="py-2.5 px-4">Baseline Target</th>
                  <th className="py-2.5 px-4">Current Actual</th>
                  <th className="py-2.5 px-4">Variance</th>
                  <th className="py-2.5 px-4">Owning Agent</th>
                  <th className="py-2.5 px-6">State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {state.baselines.map((bsl) => (
                  <tr key={bsl.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-6 font-semibold text-slate-900 whitespace-nowrap">{bsl.domain}</td>
                    <td className="py-3 px-4 text-slate-600 max-w-xs">{bsl.artifacts.join(' · ')}</td>
                    <td className="py-3 px-4 text-slate-700">{bsl.baselineMetricLabel}</td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {bsl.baselineValue}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                      {bsl.currentActual}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600">{bsl.varianceText}</td>
                    <td className="py-3 px-4 text-blue-700 font-medium whitespace-nowrap">{bsl.ownerAgent}</td>
                    <td className="py-3 px-6 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          bsl.status === 'Critical'
                            ? 'text-red-700'
                            : bsl.status === 'Warning'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {bsl.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeTab === 'actions' && (
        <div className="space-y-6">
          {/* 1. Autonomous Register Updates */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">Autonomous Project Register Updates</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Risk, Delay/EOT, Cost/VO, Quality NCR, and Safety registers updated automatically by agents.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <input
                  type="text"
                  value={registerReviewNote}
                  onChange={(e) => setRegisterReviewNote(e.target.value)}
                  placeholder="Optional approval / rejection note..."
                  className="w-60 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
                <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                  {state.registerUpdates.length} Logs
                </span>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-6">Register</th>
                    <th className="py-2.5 px-4">Record Code</th>
                    <th className="py-2.5 px-4">Autonomous Entry</th>
                    <th className="py-2.5 px-4">Quantified Impact</th>
                    <th className="py-2.5 px-4">Agent</th>
                    <th className="py-2.5 px-4">Logged</th>
                    <th className="py-2.5 px-6 text-right">Governance &amp; Attribution</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {state.registerUpdates.map((reg) => (
                    <tr key={reg.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-6 font-semibold text-slate-900 whitespace-nowrap align-top">{reg.registerName}</td>
                      <td className="py-2.5 px-4 font-mono text-blue-700 whitespace-nowrap align-top">{reg.recordCode}</td>
                      <td className="py-2.5 px-4 text-slate-700 max-w-md align-top">{reg.changeSummary}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-900 whitespace-nowrap align-top">
                        {reg.impactQuantification}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap align-top">{reg.updatedByAgent}</td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap align-top">
                        {reg.timestamp}
                      </td>
                      <td className="py-2.5 px-6 text-right align-top">
                        <div className="flex flex-col items-end gap-1">
                          <span
                            className={`font-semibold ${
                              reg.approvalState === 'Approved' || reg.approvalState === 'PMO Verified'
                                ? 'text-emerald-700'
                                : reg.approvalState === 'Rejected'
                                  ? 'text-red-700'
                                  : 'text-slate-700'
                            }`}
                          >
                            {reg.approvalState}
                          </span>
                          {(reg.reviewedBy || reg.reviewNote) && (
                            <div className="text-[11px] text-slate-500 max-w-[240px] text-right">
                              {reg.reviewedBy ? `${reg.reviewedBy}` : ''}
                              {reg.reviewedAt ? ` · ${reg.reviewedAt}` : ''}
                              {reg.reviewNote ? ` — "${reg.reviewNote}"` : ''}
                            </div>
                          )}
                          <div className="inline-flex items-center gap-2 pt-0.5">
                            <button
                              type="button"
                              disabled={reviewingRegisterId === reg.id}
                              onClick={() => handleRegisterAction(reg.id, 'Approved')}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:text-emerald-800 disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={reviewingRegisterId === reg.id}
                              onClick={() => handleRegisterAction(reg.id, 'Rejected')}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-red-700 hover:text-red-800 disabled:opacity-50"
                            >
                              <XCircle className="w-3 h-3" />
                              Reject
                            </button>
                            <button
                              type="button"
                              disabled={reviewingRegisterId === reg.id}
                              onClick={() => handleRegisterAction(reg.id, 'PMO Verified')}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:text-blue-800 disabled:opacity-50"
                            >
                              <ShieldCheck className="w-3 h-3" />
                              Verify
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 2. Autonomous Tasks & Assigned Actions */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Autonomous Tasks & Assignments</h2>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {state.tasks.filter((t) => t.status !== 'Resolved').length} Open
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-6">Task ID</th>
                    <th className="py-2.5 px-4">Action Description</th>
                    <th className="py-2.5 px-4">Assigned Owner</th>
                    <th className="py-2.5 px-4">Created By</th>
                    <th className="py-2.5 px-4">Priority</th>
                    <th className="py-2.5 px-4">Due Date</th>
                    <th className="py-2.5 px-6 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {state.tasks.map((task) => (
                    <tr key={task.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-6 font-mono text-slate-500 whitespace-nowrap">{task.id}</td>
                      <td className="py-2.5 px-4 font-medium text-slate-900">{task.title}</td>
                      <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{task.assignedTo}</td>
                      <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{task.createdByAgent}</td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            task.priority === 'Critical'
                              ? 'text-red-700'
                              : task.priority === 'High'
                                ? 'text-amber-700'
                                : 'text-slate-700'
                          }`}
                        >
                          {task.priority}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {task.dueDate}
                      </td>
                      <td className="py-2.5 px-6 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onToggleTask(task.id)}
                          className={`inline-flex items-center gap-1 font-medium ${
                            task.status === 'Resolved'
                              ? 'text-emerald-700'
                              : 'text-blue-700 hover:text-blue-800'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {task.status}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 3. Clarifications & Notifications */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Autonomous Clarification Requests (RFIs / Notices)</h2>
                <span className="text-xs font-mono tabular-nums text-slate-500">{state.clarifications.length}</span>
              </div>
              <div className="divide-y divide-slate-200">
                {state.clarifications.map((clr) => (
                  <div key={clr.id} className="px-6 py-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-blue-700">
                        {clr.refCode} · {clr.targetParty}
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        {onEmailControlItem && (
                          <button
                            type="button"
                            onClick={() => openEmailComposer('clarification', clr.id)}
                            className="inline-flex items-center gap-1 font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Email RFI
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onToggleClarification(clr.id)}
                          className={`font-medium whitespace-nowrap ${
                            clr.status === 'Response Received'
                              ? 'text-emerald-700'
                              : clr.status === 'Overdue'
                                ? 'text-red-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {clr.status}
                        </button>
                      </div>
                    </div>
                    <p className="text-slate-800 leading-relaxed">{clr.question}</p>
                    <div className="text-slate-500">
                      {clr.requestedByAgent} · {clr.contractClauseRef} · Due {clr.dueDate}
                    </div>
                    {composeTarget?.entityType === 'clarification' && composeTarget.entityId === clr.id && (
                      <form
                        onSubmit={(e) => handleDispatchControlEmail(e, 'clarification', clr.id)}
                        className="pt-2 space-y-2"
                      >
                        {contacts.length === 0 ? (
                          <div className="p-2 bg-amber-50 border border-amber-200 rounded text-amber-900">
                            Add authorized contacts in Data Collection &rarr; Standalone Email first.
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {contacts.map((c) => {
                              const checked = selectedEmails.includes(c.email.toLowerCase());
                              return (
                                <label
                                  key={c.id}
                                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border cursor-pointer ${
                                    checked
                                      ? 'bg-blue-50 border-blue-300 text-blue-900'
                                      : 'bg-white border-slate-300 text-slate-700'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleContactEmail(c.email)}
                                    className="rounded border-slate-300 text-blue-700"
                                  />
                                  <span>{c.name} ({c.role})</span>
                                </label>
                              );
                            })}
                            <button
                              type="submit"
                              disabled={sendingEmail}
                              className="inline-flex items-center justify-center gap-1 px-3 py-1 font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0 ml-auto"
                            >
                              <Send className="w-3 h-3" />
                              {sendingEmail ? 'Sending...' : 'Send'}
                            </button>
                          </div>
                        )}
                      </form>
                    )}
                    {emailFeedback?.entityId === clr.id && (
                      <div
                        className={`p-2 rounded border ${
                          emailFeedback.kind === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-800'
                        }`}
                      >
                        {emailFeedback.text}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Dispatched Notifications & Alerts</h2>
                <span className="text-xs font-mono tabular-nums text-slate-500">{state.notifications.length}</span>
              </div>
              <div className="divide-y divide-slate-200">
                {state.notifications.map((ntf) => (
                  <div key={ntf.id} className="px-6 py-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-semibold ${
                          ntf.severity === 'Critical'
                            ? 'text-red-700'
                            : ntf.severity === 'Warning'
                              ? 'text-amber-700'
                              : 'text-blue-700'
                        }`}
                      >
                        {ntf.severity} · {ntf.channel}
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        {onEmailControlItem && (
                          <button
                            type="button"
                            onClick={() => openEmailComposer('notification', ntf.id)}
                            className="inline-flex items-center gap-1 font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Email Alert
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onAcknowledgeNotification(ntf.id)}
                          className={`font-medium whitespace-nowrap ${
                            ntf.acknowledged ? 'text-emerald-700' : 'text-blue-700 hover:text-blue-800'
                          }`}
                        >
                          {ntf.acknowledged ? 'Acknowledged' : 'Acknowledge'}
                        </button>
                      </div>
                    </div>
                    <div className="font-semibold text-slate-900">{ntf.subject}</div>
                    <p className="text-slate-600 leading-relaxed">{ntf.summary}</p>
                    <div className="text-slate-500">
                      To: {ntf.recipient} · {ntf.createdByAgent} · {ntf.timestamp}
                    </div>
                    {composeTarget?.entityType === 'notification' && composeTarget.entityId === ntf.id && (
                      <form
                        onSubmit={(e) => handleDispatchControlEmail(e, 'notification', ntf.id)}
                        className="pt-2 space-y-2"
                      >
                        {contacts.length === 0 ? (
                          <div className="p-2 bg-amber-50 border border-amber-200 rounded text-amber-900">
                            Add authorized contacts in Data Collection &rarr; Standalone Email first.
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {contacts.map((c) => {
                              const checked = selectedEmails.includes(c.email.toLowerCase());
                              return (
                                <label
                                  key={c.id}
                                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border cursor-pointer ${
                                    checked
                                      ? 'bg-blue-50 border-blue-300 text-blue-900'
                                      : 'bg-white border-slate-300 text-slate-700'
                                  }`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleContactEmail(c.email)}
                                    className="rounded border-slate-300 text-blue-700"
                                  />
                                  <span>{c.name} ({c.role})</span>
                                </label>
                              );
                            })}
                            <button
                              type="submit"
                              disabled={sendingEmail}
                              className="inline-flex items-center justify-center gap-1 px-3 py-1 font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0 ml-auto"
                            >
                              <Send className="w-3 h-3" />
                              {sendingEmail ? 'Sending...' : 'Send'}
                            </button>
                          </div>
                        )}
                      </form>
                    )}
                    {emailFeedback?.entityId === ntf.id && (
                      <div
                        className={`p-2 rounded border ${
                          emailFeedback.kind === 'success'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-red-50 border-red-200 text-red-800'
                        }`}
                      >
                        {emailFeedback.text}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
