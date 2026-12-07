import { useState, type FormEvent } from 'react';
import { Download, FileSpreadsheet, Mail, Send, Sparkles } from 'lucide-react';
import type { EmailMessageRecord, ExecutiveReport, PlatformState, ReportCadence } from '../types/pmo.ts';
import { downloadApiBinaryFile } from '../utils/fileDownload.ts';

interface ExecutiveReportsViewProps {
  state: PlatformState;
  defaultEmailRecipients?: string;
  onGenerateReport: (cadence: ReportCadence) => Promise<ExecutiveReport>;
  onEmailReport?: (reportId: string, to: string) => Promise<EmailMessageRecord>;
}

const CADENCE_MATRIX: { cadence: ReportCadence; outputs: string[] }[] = [
  { cadence: 'Daily', outputs: ['Daily project dashboard', 'Safety alerts', 'Critical issues list'] },
  { cadence: 'Weekly', outputs: ['Progress report', '2-week look ahead', 'Risk report'] },
  { cadence: 'Monthly', outputs: ['Executive report', 'KPI report', 'Earned value report'] },
  {
    cadence: 'Real-Time',
    outputs: ['Red flag alerts', 'Delay alerts', 'Cost overrun alerts', 'Safety incidents', 'Quality concerns', 'Contractual notices'],
  },
];

export function ExecutiveReportsView({
  state,
  defaultEmailRecipients = '',
  onGenerateReport,
  onEmailReport,
}: ExecutiveReportsViewProps) {
  const [cadenceFilter, setCadenceFilter] = useState<'ALL' | ReportCadence>('ALL');
  const [selectedReportId, setSelectedReportId] = useState<string>(state.reports[0]?.id ?? '');
  const [synthCadence, setSynthCadence] = useState<ReportCadence>('Daily');
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [emailPanelOpen, setEmailPanelOpen] = useState(false);
  const contacts = state.emailContacts ?? [];
  const [selectedEmails, setSelectedEmails] = useState<string[]>(() =>
    defaultEmailRecipients
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const [sendingEmail, setSendingEmail] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [emailStatusMsg, setEmailStatusMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const visibleReports =
    cadenceFilter === 'ALL' ? state.reports : state.reports.filter((r) => r.cadence === cadenceFilter);

  const selectedReport =
    visibleReports.find((r) => r.id === selectedReportId) ??
    state.reports.find((r) => r.id === selectedReportId) ??
    visibleReports[0] ??
    null;

  const handleSynthesize = async () => {
    setGenerating(true);
    setErrorMsg(null);
    try {
      const report = await onGenerateReport(synthCadence);
      setSelectedReportId(report.id);
      setCadenceFilter('ALL');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate report.');
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadPdf = async (report: ExecutiveReport) => {
    setDownloadingPdf(true);
    setErrorMsg(null);
    try {
      await downloadApiBinaryFile({
        url: `/api/reports/${encodeURIComponent(report.id)}/pdf?encoding=base64`,
        fallbackFileName: `${report.id.toLowerCase()}.pdf`,
        expectedMimeType: 'application/pdf',
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to download PDF report.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  const toggleContactEmail = (addr: string) => {
    const lower = addr.toLowerCase();
    setSelectedEmails((prev) =>
      prev.includes(lower) ? prev.filter((x) => x !== lower) : [...prev, lower]
    );
  };

  const handleDispatchReportEmail = async (e: FormEvent, report: ExecutiveReport) => {
    e.preventDefault();
    if (!onEmailReport) return;
    setSendingEmail(true);
    setEmailStatusMsg(null);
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
      const rec = await onEmailReport(report.id, target);
      setEmailStatusMsg({
        kind: 'success',
        text: `Report ${report.id} sent via SMTP to ${rec.to.join(', ')} with PDF attachment.`,
      });
    } catch (err) {
      setEmailStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to send report email.',
      });
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="text-xs font-mono text-blue-700">Level 5 · Executive Reporting Layer</div>
          <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
            Automated Daily, Weekly, Monthly & Real-Time PMO Reporting
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={synthCadence}
            onChange={(e) => setSynthCadence(e.target.value as ReportCadence)}
            aria-label="Report Cadence"
            className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
          >
            <option value="Daily">Daily Cadence</option>
            <option value="Weekly">Weekly Cadence</option>
            <option value="Monthly">Monthly Cadence</option>
            <option value="Real-Time">Real-Time Alerts</option>
          </select>
          <button
            type="button"
            disabled={generating}
            onClick={handleSynthesize}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {generating ? 'Synthesizing Live Brief...' : 'Generate Live Report'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-md bg-red-50 border border-red-200 flex items-center justify-between gap-3 text-xs text-red-800">
          <span>{errorMsg}</span>
          <button
            type="button"
            disabled={generating}
            onClick={handleSynthesize}
            className="px-2.5 py-1 text-xs font-medium text-red-800 bg-white border border-red-300 rounded hover:bg-red-100/60 disabled:opacity-50 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Cadence Coverage Matrix */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {CADENCE_MATRIX.map((item) => (
          <button
            key={item.cadence}
            type="button"
            onClick={() => setCadenceFilter(item.cadence)}
            className={`text-left bg-white border rounded-lg p-4 transition-colors ${
              cadenceFilter === item.cadence
                ? 'border-blue-700 ring-1 ring-blue-700/20'
                : 'border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="text-xs font-mono font-semibold text-blue-700">{item.cadence} Outputs</div>
            <div className="mt-2 text-xs text-slate-600 leading-relaxed">{item.outputs.join(' · ')}</div>
          </button>
        ))}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Report Archive List */}
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-900">Published Briefs</span>
            <button
              type="button"
              onClick={() => setCadenceFilter('ALL')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800"
            >
              Show All ({state.reports.length})
            </button>
          </div>
          <div className="divide-y divide-slate-200 max-h-[520px] overflow-y-auto">
            {visibleReports.map((rpt) => (
              <button
                key={rpt.id}
                type="button"
                onClick={() => setSelectedReportId(rpt.id)}
                className={`w-full text-left px-4 py-3 transition-colors ${
                  selectedReport?.id === rpt.id ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                  <span>{rpt.cadence}</span>
                  <span className="tabular-nums">{rpt.generatedAt}</span>
                </div>
                <div className="text-xs font-semibold text-slate-900 mt-0.5">{rpt.title}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{rpt.reportType}</div>
              </button>
            ))}
          </div>
        </aside>

        {/* Active Executive Report Reader */}
        <div className="lg:col-span-8">
          {selectedReport ? (
            <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="space-y-1">
                  <div className="text-xs font-mono text-slate-500">
                    {selectedReport.id} · {selectedReport.cadence} · {selectedReport.generatedAt}
                  </div>
                  <h2 className="text-lg font-semibold text-slate-900">{selectedReport.title}</h2>
                  <div className="text-xs text-slate-500">
                    {selectedReport.reportType} · Generated by {selectedReport.generatedBy}
                  </div>
                  {selectedReport.progressReported && (
                    <div className="text-[11px] font-medium text-emerald-700">
                      Progress Reported
                      {selectedReport.progressEmailSent && selectedReport.progressEmailRecipients?.length
                        ? ` · Sent to ${selectedReport.progressEmailRecipients.join(', ')}`
                        : selectedReport.progressEmailNote
                          ? ` · ${selectedReport.progressEmailNote}`
                          : ''}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <span
                    className={`text-xs font-semibold whitespace-nowrap ${
                      selectedReport.headlineStatus === 'Action Required'
                        ? 'text-red-700'
                        : selectedReport.headlineStatus === 'Watch'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    {selectedReport.headlineStatus}
                  </span>
                  {onEmailReport && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmailPanelOpen((prev) => !prev);
                        setEmailStatusMsg(null);
                        if (selectedEmails.length === 0 && defaultEmailRecipients) {
                          setSelectedEmails(
                            defaultEmailRecipients
                              .split(',')
                              .map((s) => s.trim().toLowerCase())
                              .filter(Boolean)
                          );
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 whitespace-nowrap shrink-0"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      Email Brief
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={downloadingPdf}
                    onClick={() => void handleDownloadPdf(selectedReport)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {downloadingPdf ? 'Generating PDF...' : 'Download PDF'}
                  </button>
                </div>
              </div>

              {emailPanelOpen && onEmailReport && (
                <form
                  onSubmit={(e) => handleDispatchReportEmail(e, selectedReport)}
                  className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-3 text-xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="flex-1 space-y-1.5">
                      <div className="font-medium text-slate-700">
                        Select Authorized Contacts Directory Recipient(s):
                      </div>
                      {contacts.length === 0 ? (
                        <div className="text-amber-800">
                          Contacts Directory is empty. Add contacts in Data Collection &rarr; Standalone Email first.
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {contacts.map((c) => {
                            const checked = selectedEmails.includes(c.email.toLowerCase());
                            return (
                              <label
                                key={c.id}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border cursor-pointer ${
                                  checked
                                    ? 'bg-blue-50 border-blue-300 text-blue-900'
                                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleContactEmail(c.email)}
                                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                                />
                                <span className="font-medium">{c.name}</span>
                                <span className="text-slate-500">({c.role})</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="submit"
                        disabled={sendingEmail || contacts.length === 0}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {sendingEmail ? 'Sending...' : 'Send via SMTP'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEmailPanelOpen(false)}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                  {emailStatusMsg && (
                    <div
                      className={`p-2 rounded border ${
                        emailStatusMsg.kind === 'success'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-800'
                      }`}
                    >
                      {emailStatusMsg.text}
                    </div>
                  )}
                </form>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-4 border-b border-slate-200">
                {selectedReport.metrics.map((m) => (
                  <div key={m.label}>
                    <div className="text-xs text-slate-500">{m.label}</div>
                    <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">{m.value}</div>
                    <div className="text-xs font-mono tabular-nums text-slate-500">{m.delta}</div>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-900">Executive Summary</h3>
                <p className="text-sm text-slate-700 leading-relaxed">{selectedReport.summary}</p>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-900">Key Findings & Governance Directives</h3>
                <ul className="space-y-2 border-t border-slate-100 pt-2">
                  {selectedReport.highlights.map((h, i) => (
                    <li key={i} className="text-xs text-slate-700 leading-relaxed flex items-start gap-2.5">
                      <span className="font-mono text-slate-400 tabular-nums shrink-0">0{i + 1}.</span>
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          ) : (
            <section className="bg-white border border-slate-200 rounded-lg p-12 text-center">
              <FileSpreadsheet className="w-6 h-6 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-900 mt-2">No reports in this cadence filter.</p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
