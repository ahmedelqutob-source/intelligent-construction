import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  RefreshCw,
  Database,
  Send,
  Camera,
  Mail,
  CheckCircle2,
  AlertTriangle,
  Inbox,
  ShieldCheck,
  Paperclip,
  Users,
  Trash2,
  UserPlus,
  MessageCircle,
  Pencil,
  X,
} from 'lucide-react';
import type {
  EmailContact,
  EmailGatewayConfig,
  EmailGatewayRuntimeStatus,
  EmailMessageRecord,
  InputCategoryCode,
  PlatformState,
  SourceGroup,
  WhatsAppContact,
  WhatsAppGatewayConfig,
  WhatsAppMessageRecord,
  WhatsAppRuntimeStatus,
} from '../types/pmo.ts';
import { WhatsAppGatewayPanel } from './WhatsAppGatewayPanel.tsx';
import { getContactInitials, readContactPhotoAsDataUrl } from '../utils/contactPhoto.ts';

interface DataCollectionViewProps {
  state: PlatformState;
  emailStatus: EmailGatewayRuntimeStatus | null;
  onSyncConnector: (connectorId: string) => Promise<void>;
  onIngestCategory: (category: InputCategoryCode) => void;
  onOpenSiteCapture: () => void;
  onUpdateEmailSettings: (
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
  ) => Promise<void>;
  onTestEmailConnection: () => Promise<{ imapDetail: string; smtpDetail: string }>;
  onPollInbox: () => Promise<{
    polledCount: number;
    ingested: EmailMessageRecord[];
    skippedDuplicates: number;
    ignoredUnauthorized: number;
  }>;
  onClearEmails: () => Promise<{ clearedCount: number }>;
  onSendEmail: (payload: { to: string; subject: string; body: string }) => Promise<EmailMessageRecord>;
  onAddEmailContact: (payload: {
    name: string;
    email: string;
    role: string;
    canTriggerActions: boolean;
    photoDataUrl?: string;
    employmentNumber?: string;
    idNumber?: string;
  }) => Promise<EmailContact>;
  onUpdateEmailContact: (
    id: string,
    patch: Partial<
      Pick<EmailContact, 'name' | 'email' | 'role' | 'canTriggerActions' | 'photoUrl' | 'employmentNumber' | 'idNumber'>
    > & { photoDataUrl?: string }
  ) => Promise<void>;
  onDeleteEmailContact: (id: string) => Promise<void>;
  whatsappStatus: WhatsAppRuntimeStatus | null;
  onRefreshWhatsAppStatus: () => Promise<void>;
  onConnectWhatsApp: (forceFreshQr?: boolean) => Promise<void>;
  onDisconnectWhatsApp: (clearAuth?: boolean) => Promise<void>;
  onUpdateWhatsAppSettings: (
    patch: Partial<
      Pick<
        WhatsAppGatewayConfig,
        'autoReplyEnabled' | 'autoIngestToKb' | 'ignoreGroupMessages' | 'autoConnectOnBoot'
      >
    >
  ) => Promise<void>;
  onAddWhatsAppContact: (payload: {
    name: string;
    phone: string;
    role: string;
    allowAutoReply: boolean;
    canTriggerActions: boolean;
    receiveAlerts: boolean;
    photoDataUrl?: string;
    employmentNumber?: string;
    idNumber?: string;
  }) => Promise<WhatsAppContact>;
  onUpdateWhatsAppContact: (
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
  ) => Promise<void>;
  onDeleteWhatsAppContact: (id: string) => Promise<void>;
  onSendWhatsAppMessage: (payload: { contactId: string; message: string }) => Promise<WhatsAppMessageRecord>;
  onClearWhatsAppMessages: () => Promise<{ clearedCount: number }>;
}

type TabKey = 'inputs' | 'sources' | 'email' | 'whatsapp';

export function DataCollectionView({
  state,
  emailStatus,
  onSyncConnector,
  onIngestCategory,
  onOpenSiteCapture,
  onUpdateEmailSettings,
  onTestEmailConnection,
  onPollInbox,
  onClearEmails,
  onSendEmail,
  onAddEmailContact,
  onUpdateEmailContact,
  onDeleteEmailContact,
  whatsappStatus,
  onRefreshWhatsAppStatus,
  onConnectWhatsApp,
  onDisconnectWhatsApp,
  onUpdateWhatsAppSettings,
  onAddWhatsAppContact,
  onUpdateWhatsAppContact,
  onDeleteWhatsAppContact,
  onSendWhatsAppMessage,
  onClearWhatsAppMessages,
}: DataCollectionViewProps) {
  const [activeTab, setActiveTab] = useState<TabKey>('inputs');
  const [sourceGroupFilter, setSourceGroupFilter] = useState<'All' | SourceGroup>('All');
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const contacts = state.emailContacts ?? [];
  const activeConfig = emailStatus?.config ?? state.emailGateway;
  const [fromName, setFromName] = useState<string>(activeConfig?.fromName ?? 'PMO-Digital Twin');
  const [selectedDefaultEmails, setSelectedDefaultEmails] = useState<string[]>(() =>
    (activeConfig?.defaultRecipients ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const [selectedProgressEmails, setSelectedProgressEmails] = useState<string[]>(() =>
    (activeConfig?.progressReportRecipients ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const [pollIntervalSeconds, setPollIntervalSeconds] = useState<number>(activeConfig?.pollIntervalSeconds ?? 120);
  const [autoPollEnabled, setAutoPollEnabled] = useState<boolean>(activeConfig?.autoPollEnabled ?? true);
  const [autoReasonOnInbound, setAutoReasonOnInbound] = useState<boolean>(activeConfig?.autoReasonOnInbound ?? true);
  const [autoReplyEnabled, setAutoReplyEnabled] = useState<boolean>(activeConfig?.autoReplyEnabled ?? true);
  const [autoSendSiteProgressEmail, setAutoSendSiteProgressEmail] = useState<boolean>(
    activeConfig?.autoSendSiteProgressEmail ?? true
  );

  const [newContactName, setNewContactName] = useState('');
  const [newContactEmail, setNewContactEmail] = useState('');
  const [newContactRole, setNewContactRole] = useState('');
  const [newContactEmploymentNo, setNewContactEmploymentNo] = useState('');
  const [newContactIdNo, setNewContactIdNo] = useState('');
  const [newContactPhotoDataUrl, setNewContactPhotoDataUrl] = useState<string | undefined>(undefined);
  const [newContactCanAct, setNewContactCanAct] = useState(true);
  const [savingContact, setSavingContact] = useState(false);
  const [contactNotice, setContactNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const newContactPhotoRef = useRef<HTMLInputElement | null>(null);

  const [editingEmailContact, setEditingEmailContact] = useState<EmailContact | null>(null);
  const [editContactName, setEditContactName] = useState('');
  const [editContactEmail, setEditContactEmail] = useState('');
  const [editContactRole, setEditContactRole] = useState('');
  const [editContactEmploymentNo, setEditContactEmploymentNo] = useState('');
  const [editContactIdNo, setEditContactIdNo] = useState('');
  const [editContactPhotoUrl, setEditContactPhotoUrl] = useState<string | undefined>(undefined);
  const [editContactPhotoDataUrl, setEditContactPhotoDataUrl] = useState<string | undefined>(undefined);
  const [editContactPhotoCleared, setEditContactPhotoCleared] = useState(false);
  const [savingEditContact, setSavingEditContact] = useState(false);
  const editContactPhotoRef = useRef<HTMLInputElement | null>(null);

  const [selectedComposeEmails, setSelectedComposeEmails] = useState<string[]>([]);
  const [composeSubject, setComposeSubject] = useState<string>('');
  const [composeBody, setComposeBody] = useState<string>('');

  const [testingConn, setTestingConn] = useState(false);
  const [pollingInbox, setPollingInbox] = useState(false);
  const [clearingEmails, setClearingEmails] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [sendingMail, setSendingMail] = useState(false);

  const [gatewayNotice, setGatewayNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [settingsNotice, setSettingsNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [composeNotice, setComposeNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!activeConfig) return;
    setFromName(activeConfig.fromName);
    setSelectedDefaultEmails(
      (activeConfig.defaultRecipients ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    setSelectedProgressEmails(
      (activeConfig.progressReportRecipients ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    setPollIntervalSeconds(activeConfig.pollIntervalSeconds);
    setAutoPollEnabled(activeConfig.autoPollEnabled);
    setAutoReasonOnInbound(activeConfig.autoReasonOnInbound);
    setAutoReplyEnabled(activeConfig.autoReplyEnabled ?? true);
    setAutoSendSiteProgressEmail(activeConfig.autoSendSiteProgressEmail ?? true);
  }, [
    activeConfig?.fromName,
    activeConfig?.defaultRecipients,
    activeConfig?.progressReportRecipients,
    activeConfig?.pollIntervalSeconds,
    activeConfig?.autoPollEnabled,
    activeConfig?.autoReasonOnInbound,
    activeConfig?.autoReplyEnabled,
    activeConfig?.autoSendSiteProgressEmail,
  ]);

  useEffect(() => {
    const allowed = new Set(contacts.map((c) => c.email.toLowerCase()));
    setSelectedComposeEmails((prev) => prev.filter((addr) => allowed.has(addr)));
  }, [contacts]);

  const toggleSelection = (list: string[], setList: (next: string[]) => void, email: string) => {
    const lower = email.toLowerCase();
    setList(list.includes(lower) ? list.filter((x) => x !== lower) : [...list, lower]);
  };

  const handleSync = async (id: string) => {
    setSyncingId(id);
    try {
      await onSyncConnector(id);
    } finally {
      setSyncingId(null);
    }
  };

  const handleTest = async () => {
    setTestingConn(true);
    setGatewayNotice(null);
    try {
      const res = await onTestEmailConnection();
      setGatewayNotice({
        kind: 'success',
        text: `IMAP & SMTP verified. ${res.imapDetail} · ${res.smtpDetail}`,
      });
    } catch (err) {
      setGatewayNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Mailbox connection test failed.',
      });
    } finally {
      setTestingConn(false);
    }
  };

  const handlePoll = async () => {
    setPollingInbox(true);
    setGatewayNotice(null);
    try {
      const outcome = await onPollInbox();
      const ignoredPart =
        outcome.ignoredUnauthorized > 0
          ? `, ${outcome.ignoredUnauthorized} ignored outside Contacts Directory`
          : '';
      setGatewayNotice({
        kind: 'success',
        text: `Scanned ${outcome.polledCount} message(s): ${outcome.ingested.length} authorized email(s) ingested & processed, ${outcome.skippedDuplicates} skipped${ignoredPart}.`,
      });
    } catch (err) {
      setGatewayNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to poll standalone inbox.',
      });
    } finally {
      setPollingInbox(false);
    }
  };

  const handleAddContact = async (e: FormEvent) => {
    e.preventDefault();
    setSavingContact(true);
    setContactNotice(null);
    try {
      const created = await onAddEmailContact({
        name: newContactName.trim(),
        email: newContactEmail.trim(),
        role: newContactRole.trim(),
        canTriggerActions: newContactCanAct,
        photoDataUrl: newContactPhotoDataUrl,
        employmentNumber: newContactEmploymentNo.trim() || undefined,
        idNumber: newContactIdNo.trim() || undefined,
      });
      setNewContactName('');
      setNewContactEmail('');
      setNewContactRole('');
      setNewContactEmploymentNo('');
      setNewContactIdNo('');
      setNewContactPhotoDataUrl(undefined);
      setNewContactCanAct(true);
      setContactNotice({
        kind: 'success',
        text: `Added ${created.name} (${created.role}) <${created.email}> to Authorized Contacts Directory.`,
      });
    } catch (err) {
      setContactNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to add contact.',
      });
    } finally {
      setSavingContact(false);
    }
  };

  const openEditEmailContact = (c: EmailContact) => {
    setEditingEmailContact(c);
    setEditContactName(c.name);
    setEditContactEmail(c.email);
    setEditContactRole(c.role);
    setEditContactEmploymentNo(c.employmentNumber || '');
    setEditContactIdNo(c.idNumber || '');
    setEditContactPhotoUrl(c.photoUrl);
    setEditContactPhotoDataUrl(undefined);
    setEditContactPhotoCleared(false);
  };

  const handleSaveEditEmailContact = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingEmailContact) return;
    setSavingEditContact(true);
    setContactNotice(null);
    try {
      await onUpdateEmailContact(editingEmailContact.id, {
        name: editContactName.trim(),
        email: editContactEmail.trim(),
        role: editContactRole.trim(),
        employmentNumber: editContactEmploymentNo.trim(),
        idNumber: editContactIdNo.trim(),
        ...(editContactPhotoDataUrl
          ? { photoDataUrl: editContactPhotoDataUrl }
          : editContactPhotoCleared
            ? { photoUrl: '' }
            : {}),
      });
      setEditingEmailContact(null);
      setContactNotice({ kind: 'success', text: `Updated contact profile for ${editContactName.trim()}.` });
    } catch (err) {
      setContactNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update contact.',
      });
    } finally {
      setSavingEditContact(false);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsNotice(null);
    try {
      await onUpdateEmailSettings({
        fromName: fromName.trim() || 'PMO-Digital Twin',
        defaultRecipients: selectedDefaultEmails.join(', '),
        progressReportRecipients: selectedProgressEmails.join(', '),
        pollIntervalSeconds: Math.min(3600, Math.max(30, Number(pollIntervalSeconds) || 120)),
        autoPollEnabled,
        autoReasonOnInbound,
        autoReplyEnabled,
        autoSendSiteProgressEmail,
      });
      setSettingsNotice({ kind: 'success', text: 'Standalone mailbox routing settings saved.' });
    } catch (err) {
      setSettingsNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save mailbox settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    setSendingMail(true);
    setComposeNotice(null);
    try {
      const targets =
        selectedComposeEmails.length > 0 ? selectedComposeEmails : selectedDefaultEmails;
      if (targets.length === 0) {
        throw new Error('Select at least one authorized contact from the Contacts Directory.');
      }
      const rec = await onSendEmail({
        to: targets.join(', '),
        subject: composeSubject.trim(),
        body: composeBody.trim(),
      });
      setComposeSubject('');
      setComposeBody('');
      setComposeNotice({
        kind: 'success',
        text: `Dispatched via SMTP to ${rec.to.join(', ')} (Audit ID: ${rec.id}).`,
      });
    } catch (err) {
      setComposeNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to send email via SMTP.',
      });
    } finally {
      setSendingMail(false);
    }
  };

  const filteredConnectors =
    sourceGroupFilter === 'All'
      ? state.connectors
      : state.connectors.filter((c) => c.group === sourceGroupFilter);

  const emailMessages = state.emailMessages ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="text-xs font-mono text-blue-700">Level 1 · Data Collection Layer</div>
          <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
            Project Input Categories (A–I) &amp; Source Connectors
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 self-start">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('inputs')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'inputs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Input Categories (A–I)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('sources')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'sources' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Data Sources (20)
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('email')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'email' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              Standalone Email
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('whatsapp')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'whatsapp' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5" />
              WhatsApp Web Link
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenSiteCapture}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 whitespace-nowrap shrink-0"
          >
            <Camera className="w-3.5 h-3.5" />
            Site Capture &amp; Field Link
          </button>
        </div>
      </div>

      {activeTab === 'inputs' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {state.inputCategories.map((cat) => (
            <section
              key={cat.code}
              className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-blue-700">Category {cat.code}</span>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {cat.dailyCount} today · {cat.totalCount.toLocaleString()} total
                  </span>
                </div>
                <h2 className="text-base font-semibold text-slate-900 mt-1">{cat.name}</h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{cat.description}</p>
                <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-700 leading-relaxed">
                  {cat.subtypes.join(' · ')}
                </div>
              </div>
              <div className="flex items-center justify-between pt-3 border-t border-slate-200 text-xs gap-2">
                <span className="font-mono tabular-nums text-slate-500 truncate">Last: {cat.lastReceived}</span>
                <div className="flex items-center gap-3 shrink-0">
                  {cat.code === 'A' && (
                    <button
                      type="button"
                      onClick={onOpenSiteCapture}
                      className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-blue-700 whitespace-nowrap"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      Site Capture
                    </button>
                  )}
                  {cat.code === 'I' && (
                    <>
                      <button
                        type="button"
                        onClick={() => setActiveTab('email')}
                        className="inline-flex items-center gap-1 font-medium text-slate-700 hover:text-blue-700 whitespace-nowrap"
                      >
                        <Mail className="w-3.5 h-3.5" />
                        Mailbox
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveTab('whatsapp')}
                        className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:text-emerald-800 whitespace-nowrap"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        WhatsApp
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => onIngestCategory(cat.code)}
                    className="inline-flex items-center gap-1.5 font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Ingest Input
                  </button>
                </div>
              </div>
            </section>
          ))}
        </div>
      )}

      {activeTab === 'sources' && (
        <section className="bg-white border border-slate-200 rounded-lg">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Database className="w-4 h-4 text-blue-700" />
              <span>Structured, Unstructured &amp; Enterprise Project Systems</span>
            </div>
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {(['All', 'Structured Inputs', 'Unstructured Inputs', 'Project Systems'] as const).map((grp) => (
                <button
                  key={grp}
                  type="button"
                  onClick={() => setSourceGroupFilter(grp)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    sourceGroupFilter === grp ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {grp}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6">Source System</th>
                  <th className="py-2.5 px-4">Source Layer</th>
                  <th className="py-2.5 px-4">Protocol</th>
                  <th className="py-2.5 px-4">Mapped Inputs</th>
                  <th className="py-2.5 px-4 text-right">Records</th>
                  <th className="py-2.5 px-4">Last Sync</th>
                  <th className="py-2.5 px-4">State</th>
                  <th className="py-2.5 px-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredConnectors.map((conn) => (
                  <tr key={conn.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-6 font-medium text-slate-900">{conn.name}</td>
                    <td className="py-2.5 px-4 text-slate-600">{conn.group}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">{conn.protocol}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">Cat {conn.mappedCategories.join(', ')}</td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                      {conn.recordsIngested.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">{conn.lastSync}</td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`font-medium ${
                          conn.status === 'Connected'
                            ? 'text-emerald-700'
                            : conn.status === 'Attention'
                              ? 'text-amber-700'
                              : 'text-blue-700'
                        }`}
                      >
                        {conn.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-6 text-right">
                      <div className="inline-flex items-center justify-end gap-3">
                        {conn.id === 'src-email' && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('email')}
                            className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-700 font-medium whitespace-nowrap shrink-0"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Open Mailbox
                          </button>
                        )}
                        {conn.id === 'src-whatsapp' && (
                          <button
                            type="button"
                            onClick={() => setActiveTab('whatsapp')}
                            className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-800 font-medium whitespace-nowrap shrink-0"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            Open WhatsApp
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={syncingId === conn.id}
                          onClick={() => handleSync(conn.id)}
                          className="inline-flex items-center gap-1.5 text-blue-700 hover:text-blue-800 font-medium disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${syncingId === conn.id ? 'animate-spin' : ''}`} />
                          {syncingId === conn.id ? 'Syncing' : 'Sync Now'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeTab === 'email' && (
        <div className="space-y-6">
          {/* Connection Status & Server Secrets Overview */}
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Mail className="w-4 h-4 text-blue-700" />
                  <h2 className="text-base font-semibold text-slate-900">
                    Dedicated Standalone Mailbox (IMAP Inbound / SMTP Outbound)
                  </h2>
                </div>
                <p className="text-xs text-slate-600">
                  Isolated project mailbox restricted strictly to the Authorized Contacts Directory. Inbound emails from directory contacts are analyzed against the Project Knowledge Base and answered automatically by the PMO Director Agent.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={testingConn}
                  onClick={handleTest}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {testingConn ? 'Testing IMAP & SMTP...' : 'Test IMAP & SMTP'}
                </button>
                <button
                  type="button"
                  disabled={pollingInbox}
                  onClick={handlePoll}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Inbox className={`w-3.5 h-3.5 ${pollingInbox ? 'animate-pulse' : ''}`} />
                  {pollingInbox ? 'Polling & Replying...' : 'Poll Inbox Now'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                <div className="text-slate-500">Mailbox Secrets Status</div>
                <div className={`font-semibold ${emailStatus?.configured ? 'text-emerald-700' : 'text-amber-700'}`}>
                  {emailStatus?.configured ? 'Configured & Ready' : 'Secrets Not Set'}
                </div>
                <div className="font-mono text-slate-700 truncate">
                  {emailStatus?.maskedEmail || 'Add MAILBOX_EMAIL'}
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                <div className="text-slate-500">Inbound IMAP Server</div>
                <div className="font-semibold text-slate-900">{emailStatus?.providerLabel || 'Auto-Detect'}</div>
                <div className="font-mono tabular-nums text-slate-700 truncate">
                  {emailStatus?.imapHost ? `${emailStatus.imapHost}:${emailStatus.imapPort}` : 'Pending host'}
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                <div className="text-slate-500">Outbound SMTP Server</div>
                <div className="font-semibold text-slate-900">TLS / SSL Relay</div>
                <div className="font-mono tabular-nums text-slate-700 truncate">
                  {emailStatus?.smtpHost ? `${emailStatus.smtpHost}:${emailStatus.smtpPort}` : 'Pending host'}
                </div>
              </div>

              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
                <div className="text-slate-500">Last IMAP Poll</div>
                <div className="font-mono tabular-nums font-semibold text-slate-900">
                  {activeConfig?.lastPollAt || 'Not polled yet'}
                </div>
                <div className="text-slate-600 truncate">
                  {activeConfig?.lastPollSummary || 'No messages scanned yet'}
                </div>
              </div>
            </div>

            {!emailStatus?.configured && (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-950 space-y-1.5">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>Configure Mailbox Credentials in Server Environment Secrets</span>
                </div>
                <p className="text-amber-900 leading-relaxed">
                  For security, mailbox passwords are never entered or stored in the browser UI. Add{' '}
                  <span className="font-mono font-semibold">MAILBOX_EMAIL</span> and{' '}
                  <span className="font-mono font-semibold">MAILBOX_APP_PASSWORD</span> in{' '}
                  <span className="font-semibold">Settings &rarr; Secrets</span> (Gmail, Outlook/M365, Zoho, Fastmail, Yahoo, and iCloud hosts are detected automatically; add{' '}
                  <span className="font-mono">MAILBOX_IMAP_HOST</span> and{' '}
                  <span className="font-mono">MAILBOX_SMTP_HOST</span> only for custom mail servers).
                </p>
                {emailStatus && emailStatus.missingEnvVars.length > 0 && (
                  <div className="font-mono text-[11px] text-amber-800">
                    Missing server variables: {emailStatus.missingEnvVars.join(', ')}
                  </div>
                )}
              </div>
            )}

            {activeConfig?.lastError && !gatewayNotice && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
                Last gateway error: {activeConfig.lastError}
              </div>
            )}

            {gatewayNotice && (
              <div
                className={`p-3 rounded-md border text-xs flex items-center gap-2 ${
                  gatewayNotice.kind === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-800'
                }`}
              >
                {gatewayNotice.kind === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
                )}
                <span>{gatewayNotice.text}</span>
              </div>
            )}
          </section>

          {/* Authorized Contacts Directory (Strict Allowlist) */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-blue-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Authorized Contacts Directory (Strict Allowlist)
                  </h3>
                </div>
                <p className="text-xs text-slate-500">
                  PMO Director only sends emails to contacts listed here. Inbound emails from addresses outside this directory are ignored without ingestion.
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                {contacts.length} Authorized Contact{contacts.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="p-6 border-b border-slate-200 bg-slate-50/50">
              <form onSubmit={handleAddContact} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 text-xs items-end">
                <label className="lg:col-span-3 block space-y-1">
                  <span className="font-medium text-slate-700">Full Name</span>
                  <input
                    type="text"
                    required
                    value={newContactName}
                    onChange={(e) => setNewContactName(e.target.value)}
                    placeholder="e.g., Ahmed Elqutob"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <label className="lg:col-span-4 block space-y-1">
                  <span className="font-medium text-slate-700">Email Address</span>
                  <input
                    type="email"
                    required
                    value={newContactEmail}
                    onChange={(e) => setNewContactEmail(e.target.value)}
                    placeholder="ahmed@interface-imcs.com"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <label className="lg:col-span-3 block space-y-1">
                  <span className="font-medium text-slate-700">Project Role</span>
                  <input
                    type="text"
                    required
                    value={newContactRole}
                    onChange={(e) => setNewContactRole(e.target.value)}
                    placeholder="e.g., Project Director, HSE Lead"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <div className="lg:col-span-2 flex items-center justify-end">
                  <button
                    type="submit"
                    disabled={savingContact}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    {savingContact ? 'Adding...' : 'Add Contact'}
                  </button>
                </div>

                {/* Optional Photo, Employment Number & ID Number */}
                <label className="lg:col-span-3 block space-y-1">
                  <span className="font-medium text-slate-700">Employment # (Optional)</span>
                  <input
                    type="text"
                    value={newContactEmploymentNo}
                    onChange={(e) => setNewContactEmploymentNo(e.target.value)}
                    placeholder="e.g., EMP-2041"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <label className="lg:col-span-4 block space-y-1">
                  <span className="font-medium text-slate-700">ID Number (Optional)</span>
                  <input
                    type="text"
                    value={newContactIdNo}
                    onChange={(e) => setNewContactIdNo(e.target.value)}
                    placeholder="National ID / Iqama / Passport"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <div className="lg:col-span-5 flex items-center gap-2.5">
                  {newContactPhotoDataUrl ? (
                    <img
                      src={newContactPhotoDataUrl}
                      alt="Contact preview"
                      className="w-9 h-9 rounded-full object-cover border border-slate-300 shrink-0"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-full bg-white border border-slate-300 text-slate-400 text-[11px] font-semibold flex items-center justify-center shrink-0">
                      {getContactInitials(newContactName || 'NA')}
                    </div>
                  )}
                  <input
                    ref={newContactPhotoRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      try {
                        setNewContactPhotoDataUrl(await readContactPhotoAsDataUrl(f));
                      } catch (err) {
                        setContactNotice({
                          kind: 'error',
                          text: err instanceof Error ? err.message : 'Unable to load contact photo.',
                        });
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => newContactPhotoRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Camera className="w-3.5 h-3.5 text-slate-500" />
                    {newContactPhotoDataUrl ? 'Change Photo' : 'Photo (Optional)'}
                  </button>
                  {newContactPhotoDataUrl && (
                    <button
                      type="button"
                      onClick={() => setNewContactPhotoDataUrl(undefined)}
                      className="text-xs font-medium text-red-700 hover:underline whitespace-nowrap"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <label className="sm:col-span-2 lg:col-span-12 flex items-center gap-2 text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={newContactCanAct}
                    onChange={(e) => setNewContactCanAct(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                  />
                  <span>Allow this contact to instruct PMO Director to execute app actions via email</span>
                </label>
              </form>

              {contactNotice && (
                <div
                  className={`mt-3 p-2.5 rounded-md border text-xs ${
                    contactNotice.kind === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-800'
                  }`}
                >
                  {contactNotice.text}
                </div>
              )}
            </div>

            {contacts.length === 0 ? (
              <div className="p-6 text-center text-xs text-amber-800 bg-amber-50/50">
                No contacts in the directory yet. Outbound email sending and inbound email ingestion are disabled until you add at least one authorized contact above.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-6">Contact</th>
                      <th className="py-2.5 px-4">Role</th>
                      <th className="py-2.5 px-4">Email</th>
                      <th className="py-2.5 px-4">Emp # &amp; ID #</th>
                      <th className="py-2.5 px-4">Inbound Instruction Access</th>
                      <th className="py-2.5 px-4">Added</th>
                      <th className="py-2.5 px-6 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {contacts.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-2.5 px-6 font-semibold text-slate-900 whitespace-nowrap">
                          <div className="flex items-center gap-2.5">
                            {c.photoUrl ? (
                              <img
                                src={c.photoUrl}
                                alt={c.name}
                                className="w-7 h-7 rounded-full object-cover border border-slate-200 shrink-0"
                              />
                            ) : (
                              <div className="w-7 h-7 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-semibold flex items-center justify-center shrink-0">
                                {getContactInitials(c.name)}
                              </div>
                            )}
                            <span>{c.name}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">{c.role}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-600">{c.email}</td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-[11px] text-slate-600 whitespace-nowrap">
                          {c.employmentNumber && <div>Emp: {c.employmentNumber}</div>}
                          {c.idNumber && <div className="text-slate-500">ID: {c.idNumber}</div>}
                          {!c.employmentNumber && !c.idNumber && <span className="text-slate-400 font-sans">—</span>}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onUpdateEmailContact(c.id, { canTriggerActions: !c.canTriggerActions })}
                            className={`font-medium ${
                              c.canTriggerActions ? 'text-emerald-700 hover:text-emerald-800' : 'text-amber-700 hover:text-amber-800'
                            }`}
                          >
                            {c.canTriggerActions ? 'KB + App Actions Allowed' : 'KB Q&A Only'}
                          </button>
                        </td>
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {c.addedAt}
                        </td>
                        <td className="py-2.5 px-6 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => openEditEmailContact(c)}
                              className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-700 font-medium"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteEmailContact(c.id)}
                              className="inline-flex items-center gap-1 text-red-700 hover:text-red-800 font-medium"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Edit Email Contact Modal */}
            {editingEmailContact && (
              <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
                <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
                    <h4 className="text-sm font-semibold text-slate-900">Edit Email Contact Profile</h4>
                    <button
                      type="button"
                      onClick={() => setEditingEmailContact(null)}
                      aria-label="Close modal"
                      className="p-1 text-slate-500 hover:text-slate-900"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <form onSubmit={handleSaveEditEmailContact} className="p-5 space-y-4 text-xs">
                    <div className="flex items-center gap-3">
                      {editContactPhotoDataUrl || (!editContactPhotoCleared && editContactPhotoUrl) ? (
                        <img
                          src={editContactPhotoDataUrl || editContactPhotoUrl}
                          alt={editContactName}
                          className="w-12 h-12 rounded-full object-cover border border-slate-300"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-300 text-slate-600 text-xs font-semibold flex items-center justify-center">
                          {getContactInitials(editContactName)}
                        </div>
                      )}
                      <input
                        ref={editContactPhotoRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (!f) return;
                          try {
                            setEditContactPhotoDataUrl(await readContactPhotoAsDataUrl(f));
                            setEditContactPhotoCleared(false);
                          } catch (err) {
                            setContactNotice({
                              kind: 'error',
                              text: err instanceof Error ? err.message : 'Unable to load contact photo.',
                            });
                          }
                        }}
                      />
                      <div className="space-y-1">
                        <div className="font-medium text-slate-700">Photo (Optional)</div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => editContactPhotoRef.current?.click()}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                          >
                            <Camera className="w-3 h-3" />
                            Upload Photo
                          </button>
                          {(editContactPhotoDataUrl || (!editContactPhotoCleared && editContactPhotoUrl)) && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditContactPhotoDataUrl(undefined);
                                setEditContactPhotoCleared(true);
                              }}
                              className="text-[11px] font-medium text-red-700 hover:underline"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block space-y-1">
                        <span className="font-medium text-slate-700">Full Name</span>
                        <input
                          type="text"
                          required
                          value={editContactName}
                          onChange={(e) => setEditContactName(e.target.value)}
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="font-medium text-slate-700">Project Role</span>
                        <input
                          type="text"
                          required
                          value={editContactRole}
                          onChange={(e) => setEditContactRole(e.target.value)}
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md"
                        />
                      </label>
                    </div>

                    <label className="block space-y-1">
                      <span className="font-medium text-slate-700">Email Address</span>
                      <input
                        type="email"
                        required
                        value={editContactEmail}
                        onChange={(e) => setEditContactEmail(e.target.value)}
                        className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono"
                      />
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block space-y-1">
                        <span className="font-medium text-slate-700">Employment Number (Optional)</span>
                        <input
                          type="text"
                          value={editContactEmploymentNo}
                          onChange={(e) => setEditContactEmploymentNo(e.target.value)}
                          placeholder="e.g., EMP-2041"
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="font-medium text-slate-700">ID Number (Optional)</span>
                        <input
                          type="text"
                          value={editContactIdNo}
                          onChange={(e) => setEditContactIdNo(e.target.value)}
                          placeholder="National ID / Iqama / Passport"
                          className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono"
                        />
                      </label>
                    </div>

                    <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingEmailContact(null)}
                        className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingEditContact}
                        className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                      >
                        {savingEditContact ? 'Saving...' : 'Save Profile'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </section>

          {/* Routing Settings + Outbound Composer */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
              <h3 className="text-sm font-semibold text-slate-900">Polling &amp; PMO Director Auto-Reply Policy</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose default executive distribution contacts from the directory and govern automatic KB-grounded replies.
              </p>

              <form onSubmit={handleSaveSettings} className="mt-4 space-y-4 text-xs">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Outbound Sender Display Name</span>
                  <input
                    type="text"
                    value={fromName}
                    onChange={(e) => setFromName(e.target.value)}
                    placeholder="PMO-Digital Twin"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <div className="space-y-1.5">
                  <span className="block font-medium text-slate-700">Default Executive Recipients (Select from Directory)</span>
                  {contacts.length === 0 ? (
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-md text-slate-500">
                      Add contacts to the Contacts Directory above to select default recipients.
                    </div>
                  ) : (
                    <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
                      {contacts.map((c) => {
                        const checked = selectedDefaultEmails.includes(c.email.toLowerCase());
                        return (
                          <label key={c.id} className="flex items-center gap-2.5 px-3 py-2 hover:bg-slate-50 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleSelection(selectedDefaultEmails, setSelectedDefaultEmails, c.email)
                              }
                              className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                            />
                            <span className="text-slate-900 font-medium">{c.name}</span>
                            <span className="text-slate-500">({c.role})</span>
                            <span className="ml-auto font-mono text-[11px] text-slate-500 truncate">{c.email}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="block font-medium text-slate-700">
                      Approved Site Progress Recipients
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {selectedProgressEmails.length > 0
                        ? `${selectedProgressEmails.length} selected`
                        : 'Uses Default Recipients / Directory'}
                    </span>
                  </div>
                  {contacts.length === 0 ? (
                    <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-md text-slate-500">
                      Add approved contacts above to enable automatic site progress email alerts.
                    </div>
                  ) : (
                    <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-md divide-y divide-slate-100">
                      {contacts.map((c) => {
                        const checked = selectedProgressEmails.includes(c.email.toLowerCase());
                        return (
                          <label key={`prg-${c.id}`} className="flex items-center gap-2.5 px-3 py-2 hover:bg-slate-50 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleSelection(selectedProgressEmails, setSelectedProgressEmails, c.email)
                              }
                              className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                            />
                            <span className="text-slate-900 font-medium">{c.name}</span>
                            <span className="text-slate-500">({c.role})</span>
                            <span className="ml-auto font-mono text-[11px] text-slate-500 truncate">{c.email}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Background IMAP Poll Interval (Seconds)</span>
                  <input
                    type="number"
                    min={30}
                    max={3600}
                    value={pollIntervalSeconds}
                    onChange={(e) => setPollIntervalSeconds(Number(e.target.value))}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono tabular-nums text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <div className="space-y-2.5 pt-1">
                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoSendSiteProgressEmail}
                      onChange={(e) => setAutoSendSiteProgressEmail(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                    />
                    <span className="text-slate-700 leading-relaxed">
                      Auto-email approved list when site progress is reported &amp; ingested (flagged once to prevent duplicates)
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoPollEnabled}
                      onChange={(e) => setAutoPollEnabled(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                    />
                    <span className="text-slate-700 leading-relaxed">
                      Enable scheduled background IMAP inbox polling while credentials are active
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoReplyEnabled}
                      onChange={(e) => setAutoReplyEnabled(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                    />
                    <span className="text-slate-700 leading-relaxed">
                      PMO Director Auto-Reply: analyze inbound directory emails against Project KB, execute requested app actions, and reply via SMTP (emails 12+ hours old are not replied to)
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoReasonOnInbound}
                      onChange={(e) => setAutoReasonOnInbound(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                    />
                    <span className="text-slate-700 leading-relaxed">
                      Run 18-agent cross-source reasoning on project event / incident emails
                    </span>
                  </label>
                </div>

                {settingsNotice && (
                  <div
                    className={`p-2.5 rounded-md border ${
                      settingsNotice.kind === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-800'
                    }`}
                  >
                    {settingsNotice.text}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {savingSettings ? 'Saving Policy...' : 'Save Mailbox Settings'}
                </button>
              </form>
            </section>

            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6">
              <h3 className="text-sm font-semibold text-slate-900">Compose &amp; Dispatch Outbound Email (SMTP)</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Select authorized recipients from the Contacts Directory to dispatch notices, RFIs, or instructions.
              </p>

              <form onSubmit={handleSend} className="mt-4 space-y-4 text-xs">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-700">
                      Select Recipient(s) from Contacts Directory
                    </span>
                    {contacts.length > 0 && (
                      <div className="flex items-center gap-3 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setSelectedComposeEmails(contacts.map((c) => c.email.toLowerCase()))}
                          className="text-blue-700 hover:text-blue-800 font-medium"
                        >
                          Select All
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedComposeEmails([])}
                          className="text-slate-500 hover:text-slate-700 font-medium"
                        >
                          Clear
                        </button>
                      </div>
                    )}
                  </div>
                  {contacts.length === 0 ? (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-amber-900">
                      Add contacts in the Authorized Contacts Directory above before composing emails.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto p-2 border border-slate-200 rounded-md bg-slate-50/40">
                      {contacts.map((c) => {
                        const checked = selectedComposeEmails.includes(c.email.toLowerCase());
                        return (
                          <label
                            key={c.id}
                            className={`flex items-start gap-2 p-2 rounded-md border cursor-pointer transition-colors ${
                              checked
                                ? 'bg-blue-50/70 border-blue-300'
                                : 'bg-white border-slate-200 hover:border-slate-300'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleSelection(selectedComposeEmails, setSelectedComposeEmails, c.email)
                              }
                              className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">
                                {c.name} <span className="font-normal text-slate-500">· {c.role}</span>
                              </div>
                              <div className="font-mono text-[11px] text-slate-600 truncate">{c.email}</div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {selectedComposeEmails.length === 0 && selectedDefaultEmails.length > 0 && (
                    <div className="text-[11px] text-slate-500">
                      No recipient checked — will use Default Executive Recipients ({selectedDefaultEmails.join(', ')}).
                    </div>
                  )}
                </div>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Subject</span>
                  <input
                    type="text"
                    required
                    value={composeSubject}
                    onChange={(e) => setComposeSubject(e.target.value)}
                    placeholder="e.g., Action Required: Substation Concrete Pour Schedule Recovery Plan"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">Message Body</span>
                  <textarea
                    rows={5}
                    required
                    value={composeBody}
                    onChange={(e) => setComposeBody(e.target.value)}
                    placeholder="Enter project notice, RFI follow-up, or executive briefing..."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </label>

                {composeNotice && (
                  <div
                    className={`p-2.5 rounded-md border ${
                      composeNotice.kind === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-800'
                    }`}
                  >
                    {composeNotice.text}
                  </div>
                )}

                <div className="flex items-center justify-between gap-4">
                  <span className="text-slate-500">
                    Outbound messages are strictly limited to Contacts Directory members.
                  </span>
                  <button
                    type="submit"
                    disabled={sendingMail || contacts.length === 0}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sendingMail ? 'Sending via SMTP...' : 'Send Email via SMTP'}
                  </button>
                </div>
              </form>
            </section>
          </div>

          {/* Standalone Email Audit Log */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Standalone Mailbox Audit Log</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Authorized inbound emails (with automated PMO Director KB replies &amp; executed actions) and outbound SMTP dispatches.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs font-mono tabular-nums text-slate-500">{emailMessages.length} Records</span>
                <button
                  type="button"
                  disabled={emailMessages.length === 0 || clearingEmails}
                  onClick={async () => {
                    setClearingEmails(true);
                    try {
                      const res = await onClearEmails();
                      setGatewayNotice({
                        kind: 'success',
                        text: `Cleared ${res.clearedCount} email record(s) from the standalone mailbox log.`,
                      });
                    } catch (err) {
                      setGatewayNotice({
                        kind: 'error',
                        text: err instanceof Error ? err.message : 'Failed to clear email records.',
                      });
                    } finally {
                      setClearingEmails(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-md hover:bg-rose-100/70 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {clearingEmails ? 'Clearing...' : 'Clear All Emails'}
                </button>
              </div>
            </div>

            {emailMessages.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 space-y-1">
                <div className="font-medium text-slate-700">No IMAP or SMTP messages logged yet.</div>
                <div>
                  Poll the inbox to process emails from Authorized Contacts Directory members, or send an executive report / notice via SMTP.
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-6">Direction</th>
                      <th className="py-2.5 px-4">From / Recipients</th>
                      <th className="py-2.5 px-4">Subject &amp; Excerpt</th>
                      <th className="py-2.5 px-4">Links &amp; Executed Work</th>
                      <th className="py-2.5 px-4">Timestamp</th>
                      <th className="py-2.5 px-6 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {emailMessages.map((msg) => (
                      <tr key={msg.id} className="hover:bg-slate-50/80 transition-colors align-top">
                        <td className="py-3 px-6 whitespace-nowrap">
                          <span
                            className={`font-mono font-semibold ${
                              msg.direction === 'inbound' ? 'text-blue-700' : 'text-slate-700'
                            }`}
                          >
                            {msg.direction === 'inbound' ? 'INBOUND' : 'OUTBOUND'}
                          </span>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">{msg.id}</div>
                        </td>
                        <td className="py-3 px-4 text-slate-700 max-w-[200px] break-words">
                          {msg.direction === 'inbound' ? (
                            <span>From: {msg.from}</span>
                          ) : (
                            <span>To: {msg.to.join(', ')}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 max-w-md">
                          <div className="font-semibold text-slate-900">{msg.subject}</div>
                          {msg.threadId && (
                            <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                              Thread: {msg.threadId.slice(0, 28)}
                            </div>
                          )}
                          <div className="text-slate-600 mt-0.5 line-clamp-2">{msg.bodyPreview}</div>
                          {msg.attachmentInsights && msg.attachmentInsights.length > 0 && (
                            <div className="mt-1.5 space-y-1">
                              {msg.attachmentInsights.map((att, idx) => (
                                <div key={`${msg.id}-att-${idx}`} className="text-[11px] text-slate-600 border-t border-slate-100 pt-1">
                                  <span className="font-mono text-slate-800 uppercase">{att.kind}</span>{' '}
                                  <a
                                    href={att.fileUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-medium text-blue-700 hover:underline"
                                  >
                                    {att.fileName}
                                  </a>
                                  {att.kbDocId ? <span className="font-mono text-slate-500"> · {att.kbDocId}</span> : null}
                                  {att.summaryOrTranscript ? (
                                    <div className="text-slate-500 line-clamp-2 mt-0.5">
                                      {att.summaryOrTranscript}
                                    </div>
                                  ) : null}
                                </div>
                              ))}
                            </div>
                          )}
                          {msg.executedActionsSummary && msg.executedActionsSummary.length > 0 && (
                            <div className="mt-1 text-[11px] text-emerald-700">
                              Actions executed: {msg.executedActionsSummary.join(' · ')}
                            </div>
                          )}
                          {msg.error && <div className="text-red-700 mt-1">{msg.error}</div>}
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-600 space-y-1 whitespace-nowrap">
                          {msg.attachmentNames && msg.attachmentNames.length > 0 && (
                            <div className="inline-flex items-center gap-1 text-slate-700">
                              <Paperclip className="w-3 h-3" />
                              <span>{msg.attachmentNames.length} file(s)</span>
                            </div>
                          )}
                          {msg.kbDocId && <div className="text-blue-700">KB: {msg.kbDocId}</div>}
                          {msg.linkedMeetingId && <div className="text-blue-700">Meeting: {msg.linkedMeetingId}</div>}
                          {msg.replyEmailId && <div className="text-emerald-700">Replied: {msg.replyEmailId}</div>}
                          {msg.replySkippedReason && (
                            <div className="text-amber-700 whitespace-normal max-w-[200px]">{msg.replySkippedReason}</div>
                          )}
                          {msg.repliedMessageId && <div className="text-slate-600">Auto-Reply Thread</div>}
                          {msg.reasoningChainId && <div className="text-slate-700">Chain: {msg.reasoningChainId}</div>}
                          {msg.linkedReportId && <div className="text-slate-700">Report: {msg.linkedReportId}</div>}
                          {!msg.attachmentNames?.length &&
                            !msg.kbDocId &&
                            !msg.linkedMeetingId &&
                            !msg.replyEmailId &&
                            !msg.replySkippedReason &&
                            !msg.repliedMessageId &&
                            !msg.reasoningChainId &&
                            !msg.linkedReportId && <span className="text-slate-400">None</span>}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {msg.timestamp}
                        </td>
                        <td className="py-3 px-6 text-right whitespace-nowrap">
                          <span
                            className={`font-medium ${
                              msg.status === 'Failed'
                                ? 'text-red-700'
                                : msg.status === 'Ingested'
                                  ? 'text-blue-700'
                                  : 'text-emerald-700'
                            }`}
                          >
                            {msg.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === 'whatsapp' && (
        <WhatsAppGatewayPanel
          state={state}
          whatsappStatus={whatsappStatus}
          onRefreshStatus={onRefreshWhatsAppStatus}
          onConnect={onConnectWhatsApp}
          onDisconnect={onDisconnectWhatsApp}
          onUpdateSettings={onUpdateWhatsAppSettings}
          onAddContact={onAddWhatsAppContact}
          onUpdateContact={onUpdateWhatsAppContact}
          onDeleteContact={onDeleteWhatsAppContact}
          onSendMessage={onSendWhatsAppMessage}
          onClearMessages={onClearWhatsAppMessages}
        />
      )}
    </div>
  );
}


