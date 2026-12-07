import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Link2,
  Loader2,
  MessageCircle,
  Paperclip,
  Pencil,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
  Unlink,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type {
  PlatformState,
  WhatsAppContact,
  WhatsAppGatewayConfig,
  WhatsAppMessageRecord,
  WhatsAppRuntimeStatus,
} from '../types/pmo.ts';
import { getContactInitials, readContactPhotoAsDataUrl } from '../utils/contactPhoto.ts';

export interface WhatsAppGatewayPanelProps {
  state: PlatformState;
  whatsappStatus: WhatsAppRuntimeStatus | null;
  onRefreshStatus: () => Promise<void>;
  onConnect: (forceFreshQr?: boolean) => Promise<void>;
  onDisconnect: (clearAuth?: boolean) => Promise<void>;
  onUpdateSettings: (
    patch: Partial<
      Pick<
        WhatsAppGatewayConfig,
        'autoReplyEnabled' | 'autoIngestToKb' | 'ignoreGroupMessages' | 'autoConnectOnBoot'
      >
    >
  ) => Promise<void>;
  onAddContact: (payload: {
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
  onUpdateContact: (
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
  onDeleteContact: (id: string) => Promise<void>;
  onSendMessage: (payload: { contactId: string; message: string }) => Promise<WhatsAppMessageRecord>;
  onClearMessages: () => Promise<{ clearedCount: number }>;
}

export function WhatsAppGatewayPanel({
  state,
  whatsappStatus,
  onRefreshStatus,
  onConnect,
  onDisconnect,
  onUpdateSettings,
  onAddContact,
  onUpdateContact,
  onDeleteContact,
  onSendMessage,
  onClearMessages,
}: WhatsAppGatewayPanelProps) {
  const contacts = state.whatsappContacts ?? [];
  const messages = state.whatsappMessages ?? [];
  const cfg = whatsappStatus?.config ?? state.whatsappGateway;
  const connStatus = whatsappStatus?.status ?? 'disconnected';

  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [linkNotice, setLinkNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Authorized Reply List form
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState('');
  const [employmentNumber, setEmploymentNumber] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>(undefined);
  const [allowAutoReply, setAllowAutoReply] = useState(true);
  const [canTriggerActions, setCanTriggerActions] = useState(true);
  const [receiveAlerts, setReceiveAlerts] = useState(true);
  const [savingContact, setSavingContact] = useState(false);
  const [contactNotice, setContactNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const newPhotoRef = useRef<HTMLInputElement | null>(null);

  const [editingWaContact, setEditingWaContact] = useState<WhatsAppContact | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editRole, setEditRole] = useState('');
  const [editEmploymentNumber, setEditEmploymentNumber] = useState('');
  const [editIdNumber, setEditIdNumber] = useState('');
  const [editPhotoUrl, setEditPhotoUrl] = useState<string | undefined>(undefined);
  const [editPhotoDataUrl, setEditPhotoDataUrl] = useState<string | undefined>(undefined);
  const [editPhotoCleared, setEditPhotoCleared] = useState(false);
  const [savingEditWa, setSavingEditWa] = useState(false);
  const editPhotoRef = useRef<HTMLInputElement | null>(null);

  // Policy Settings
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(cfg?.autoReplyEnabled ?? true);
  const [autoIngestToKb, setAutoIngestToKb] = useState(cfg?.autoIngestToKb ?? true);
  const [ignoreGroupMessages, setIgnoreGroupMessages] = useState(cfg?.ignoreGroupMessages ?? true);
  const [autoConnectOnBoot, setAutoConnectOnBoot] = useState(cfg?.autoConnectOnBoot ?? true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Outbound Direct Composer
  const [selectedContactId, setSelectedContactId] = useState('');
  const [outboundText, setOutboundText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [sendNotice, setSendNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Activity Log filter
  const [logFilter, setLogFilter] = useState<'all' | 'authorized' | 'blocked'>('all');
  const [clearingLog, setClearingLog] = useState(false);

  useEffect(() => {
    if (!cfg) return;
    setAutoReplyEnabled(cfg.autoReplyEnabled);
    setAutoIngestToKb(cfg.autoIngestToKb);
    setIgnoreGroupMessages(cfg.ignoreGroupMessages);
    setAutoConnectOnBoot(cfg.autoConnectOnBoot);
  }, [cfg?.autoReplyEnabled, cfg?.autoIngestToKb, cfg?.ignoreGroupMessages, cfg?.autoConnectOnBoot]);

  useEffect(() => {
    if (!selectedContactId && contacts.length > 0) {
      setSelectedContactId(contacts[0].id);
    } else if (selectedContactId && !contacts.some((c) => c.id === selectedContactId)) {
      setSelectedContactId(contacts[0]?.id ?? '');
    }
  }, [contacts, selectedContactId]);

  // Poll WhatsApp bridge status frequently while awaiting QR generation or phone scan
  useEffect(() => {
    void onRefreshStatus();
  }, []);

  useEffect(() => {
    if (connStatus !== 'connecting' && connStatus !== 'qr_ready' && connStatus !== 'reconnecting') {
      return;
    }
    const timer = window.setInterval(() => {
      void onRefreshStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [connStatus, onRefreshStatus]);

  const handleConnect = async (forceFreshQr = false) => {
    setConnecting(true);
    setLinkNotice(null);
    try {
      await onConnect(forceFreshQr);
      setLinkNotice({
        kind: 'success',
        text: forceFreshQr
          ? 'Generated a fresh WhatsApp QR code. Scan it with your phone under Linked Devices.'
          : 'WhatsApp Web session started. Scan the QR code below if prompted.',
      });
    } catch (err) {
      setLinkNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to start WhatsApp Web session.',
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setLinkNotice(null);
    try {
      await onDisconnect(true);
      setLinkNotice({
        kind: 'success',
        text: 'WhatsApp device unlinked and saved session cleared.',
      });
    } catch (err) {
      setLinkNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to unlink WhatsApp device.',
      });
    } finally {
      setDisconnecting(false);
    }
  };

  const handleAddContact = async (e: FormEvent) => {
    e.preventDefault();
    setSavingContact(true);
    setContactNotice(null);
    try {
      const created = await onAddContact({
        name: name.trim(),
        phone: phone.trim(),
        role: role.trim() || 'Project Stakeholder',
        allowAutoReply,
        canTriggerActions,
        receiveAlerts,
        photoDataUrl,
        employmentNumber: employmentNumber.trim() || undefined,
        idNumber: idNumber.trim() || undefined,
      });
      setName('');
      setPhone('');
      setRole('');
      setEmploymentNumber('');
      setIdNumber('');
      setPhotoDataUrl(undefined);
      setAllowAutoReply(true);
      setCanTriggerActions(true);
      setReceiveAlerts(true);
      setContactNotice({
        kind: 'success',
        text: `Authorized ${created.name} (${created.phone}) on the WhatsApp Reply List.`,
      });
    } catch (err) {
      setContactNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to add WhatsApp contact.',
      });
    } finally {
      setSavingContact(false);
    }
  };

  const openEditWaContact = (c: WhatsAppContact) => {
    setEditingWaContact(c);
    setEditName(c.name);
    setEditPhone(c.phone);
    setEditRole(c.role);
    setEditEmploymentNumber(c.employmentNumber || '');
    setEditIdNumber(c.idNumber || '');
    setEditPhotoUrl(c.photoUrl);
    setEditPhotoDataUrl(undefined);
    setEditPhotoCleared(false);
  };

  const handleSaveEditWaContact = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingWaContact) return;
    setSavingEditWa(true);
    setContactNotice(null);
    try {
      await onUpdateContact(editingWaContact.id, {
        name: editName.trim(),
        phone: editPhone.trim(),
        role: editRole.trim(),
        employmentNumber: editEmploymentNumber.trim(),
        idNumber: editIdNumber.trim(),
        ...(editPhotoDataUrl
          ? { photoDataUrl: editPhotoDataUrl }
          : editPhotoCleared
            ? { photoUrl: '' }
            : {}),
      });
      setEditingWaContact(null);
      setContactNotice({ kind: 'success', text: `Updated WhatsApp contact profile for ${editName.trim()}.` });
    } catch (err) {
      setContactNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update WhatsApp contact.',
      });
    } finally {
      setSavingEditWa(false);
    }
  };

  const handleQuickAuthorizeBlocked = async (msg: WhatsAppMessageRecord) => {
    setContactNotice(null);
    try {
      const created = await onAddContact({
        name: msg.contactName || `Stakeholder ${msg.phone}`,
        phone: msg.phone,
        role: 'Authorized Contact',
        allowAutoReply: true,
        canTriggerActions: false,
        receiveAlerts: true,
      });
      setContactNotice({
        kind: 'success',
        text: `Added ${created.name} (${created.phone}) to the Authorized Reply List (KB Q&A Only).`,
      });
    } catch (err) {
      setContactNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to authorize sender.',
      });
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsNotice(null);
    try {
      await onUpdateSettings({
        autoReplyEnabled,
        autoIngestToKb,
        ignoreGroupMessages,
        autoConnectOnBoot,
      });
      setSettingsNotice({ kind: 'success', text: 'WhatsApp reply & ingestion policy saved.' });
    } catch (err) {
      setSettingsNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save WhatsApp settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSendDirect = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedContactId || !outboundText.trim()) return;
    setSendingMsg(true);
    setSendNotice(null);
    try {
      const rec = await onSendMessage({
        contactId: selectedContactId,
        message: outboundText.trim(),
      });
      setOutboundText('');
      setSendNotice({
        kind: 'success',
        text: `Sent WhatsApp message to ${rec.contactName || rec.phone} (Audit ID: ${rec.id}).`,
      });
    } catch (err) {
      setSendNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to send WhatsApp message.',
      });
    } finally {
      setSendingMsg(false);
    }
  };

  const handleClearLog = async () => {
    setClearingLog(true);
    try {
      await onClearMessages();
    } finally {
      setClearingLog(false);
    }
  };

  const filteredMessages = messages.filter((m) => {
    if (logFilter === 'authorized') return m.status !== 'Blocked (Unauthorized)';
    if (logFilter === 'blocked') return m.status === 'Blocked (Unauthorized)';
    return true;
  });

  const safeQrDataUrl =
    whatsappStatus?.qrDataUrl && whatsappStatus.qrDataUrl.startsWith('data:image/png;base64,')
      ? whatsappStatus.qrDataUrl
      : null;

  const statusMeta =
    connStatus === 'connected'
      ? { label: 'Connected & Live', color: 'text-emerald-700' }
      : connStatus === 'qr_ready'
        ? { label: 'QR Ready — Scan With Phone', color: 'text-blue-700' }
        : connStatus === 'connecting' || connStatus === 'reconnecting'
          ? { label: connStatus === 'reconnecting' ? 'Reconnecting...' : 'Connecting...', color: 'text-amber-700' }
          : connStatus === 'error'
            ? { label: 'Connection Error', color: 'text-red-700' }
            : { label: 'Not Linked', color: 'text-slate-600' };

  return (
    <div className="space-y-6">
      {/* Section 1: WhatsApp Web QR-Code Pairing & Live Connection */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <MessageCircle className="w-4 h-4 text-emerald-700" />
              <h2 className="text-base font-semibold text-slate-900">
                WhatsApp Web Link (QR-Code Pairing)
              </h2>
            </div>
            <p className="text-xs text-slate-600 max-w-3xl">
              Link a dedicated WhatsApp number by scanning a live QR code from your phone. Only numbers listed in your
              Authorized Reply List below receive automated KB-grounded PMO replies or can trigger project updates.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {connStatus !== 'connected' ? (
              <button
                type="button"
                disabled={connecting}
                onClick={() => void handleConnect(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <QrCode className="w-3.5 h-3.5" />}
                {connecting ? 'Generating QR...' : connStatus === 'qr_ready' ? 'Refresh QR Code' : 'Connect & Show QR Code'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void onRefreshStatus()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh Status
              </button>
            )}

            {(connStatus !== 'disconnected' || whatsappStatus?.hasSavedSession) && (
              <button
                type="button"
                disabled={disconnecting}
                onClick={() => void handleDisconnect()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Unlink className="w-3.5 h-3.5" />
                {disconnecting ? 'Unlinking...' : 'Unlink Device'}
              </button>
            )}
          </div>
        </div>

        {/* 4-Tile Status Overview */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
            <div className="text-slate-500">WhatsApp Link Status</div>
            <div className={`font-semibold ${statusMeta.color}`}>{statusMeta.label}</div>
            <div className="text-slate-600 truncate">
              {whatsappStatus?.hasSavedSession ? 'Saved session on server' : 'No linked device saved'}
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
            <div className="text-slate-500">Linked Phone Number</div>
            <div className="font-mono tabular-nums font-semibold text-slate-900 truncate">
              {whatsappStatus?.connectedPhone || 'Not linked yet'}
            </div>
            <div className="text-slate-600 truncate">
              {whatsappStatus?.connectedName || 'Scan QR code to link'}
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
            <div className="text-slate-500">Authorized Reply List</div>
            <div className="font-mono tabular-nums font-semibold text-slate-900">
              {contacts.length} Contact{contacts.length === 1 ? '' : 's'}
            </div>
            <div className="text-slate-600 truncate">
              {contacts.filter((c) => c.allowAutoReply).length} with AI auto-reply enabled
            </div>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1">
            <div className="text-slate-500">Strict Gatekeeper</div>
            <div className="font-mono tabular-nums font-semibold text-slate-900">
              {cfg?.ignoredUnauthorizedCount ?? 0} Blocked
            </div>
            <div className="text-slate-600 truncate">
              {cfg?.lastMessageAt ? `Last activity: ${cfg.lastMessageAt}` : 'No WhatsApp messages yet'}
            </div>
          </div>
        </div>

        {/* Live QR Code Pairing Panel */}
        {connStatus !== 'connected' && (
          <div className="p-5 bg-slate-50 border border-slate-200 rounded-lg flex flex-col md:flex-row items-center gap-6">
            <div className="w-[240px] h-[240px] shrink-0 bg-white border border-slate-200 rounded-lg flex items-center justify-center p-3">
              {safeQrDataUrl ? (
                <img
                  src={safeQrDataUrl}
                  alt="Scan this QR code with WhatsApp Linked Devices"
                  className="w-full h-full object-contain"
                />
              ) : connStatus === 'connecting' || connStatus === 'reconnecting' ? (
                <div className="text-center space-y-2 text-xs text-slate-500 px-3">
                  <Loader2 className="w-7 h-7 animate-spin text-emerald-700 mx-auto" />
                  <div className="font-medium text-slate-800">Connecting to WhatsApp Web...</div>
                  <div>Generating live pairing QR code</div>
                </div>
              ) : (
                <div className="text-center space-y-2 text-xs text-slate-500 px-3">
                  <QrCode className="w-10 h-10 text-slate-300 mx-auto" />
                  <div className="font-medium text-slate-700">QR Code Ready On Demand</div>
                  <div>Click &ldquo;Connect &amp; Show QR Code&rdquo; to pair a WhatsApp account.</div>
                </div>
              )}
            </div>

            <div className="flex-1 space-y-3 text-xs">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Smartphone className="w-4 h-4 text-emerald-700" />
                <span>How to Link Your WhatsApp Number in 30 Seconds</span>
              </div>
              <ol className="space-y-2 text-slate-700 list-decimal list-inside leading-relaxed">
                <li>
                  Click <span className="font-semibold text-slate-900">Connect &amp; Show QR Code</span> above (use a
                  dedicated project SIM/WhatsApp Business number rather than a personal number).
                </li>
                <li>
                  Open <span className="font-semibold text-slate-900">WhatsApp</span> on your phone, tap{' '}
                  <span className="font-semibold text-slate-900">Settings &rarr; Linked Devices &rarr; Link a Device</span>.
                </li>
                <li>
                  Scan the QR code on the left. Once linked, add approved team phone numbers to the{' '}
                  <span className="font-semibold text-slate-900">Authorized Reply List</span> below so only approved
                  contacts receive AI replies.
                </li>
              </ol>

              <div className="pt-1 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => void handleConnect(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${connecting ? 'animate-spin' : ''}`} />
                  Generate New QR Code
                </button>
                {whatsappStatus?.qrUpdatedAt && (
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    QR refreshed automatically · Ready to scan
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {connStatus === 'connected' && (
          <div className="p-4 bg-emerald-50/70 border border-emerald-200 rounded-md flex flex-wrap items-center justify-between gap-3 text-xs text-emerald-950">
            <div className="flex items-center gap-2">
              <Link2 className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>
                WhatsApp Web is actively linked to{' '}
                <span className="font-mono font-semibold">{whatsappStatus?.connectedPhone}</span>
                {whatsappStatus?.connectedName ? ` (${whatsappStatus.connectedName})` : ''}. Inbound messages from the
                Authorized Reply List are processed automatically.
              </span>
            </div>
            <span className="font-mono text-emerald-800 font-semibold">Live Session</span>
          </div>
        )}

        {(whatsappStatus?.lastError || cfg?.lastError) && !linkNotice && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
            <span>{whatsappStatus?.lastError || cfg?.lastError}</span>
          </div>
        )}

        {linkNotice && (
          <div
            className={`p-3 rounded-md border text-xs flex items-center gap-2 ${
              linkNotice.kind === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {linkNotice.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
            )}
            <span>{linkNotice.text}</span>
          </div>
        )}
      </section>

      {/* Section 2: Authorized Reply List (Strict Allowlist) */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                WhatsApp Authorized Reply List (Strict Phone Allowlist)
              </h3>
            </div>
            <p className="text-xs text-slate-500">
              The PMO Director Agent ONLY replies to and accepts commands from phone numbers added below. All unlisted
              WhatsApp numbers are silently ignored so personal or unknown chats are never answered by AI.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
            {contacts.length} Authorized Number{contacts.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="p-6 border-b border-slate-200 bg-slate-50/50">
          <form onSubmit={handleAddContact} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 text-xs items-end">
            <label className="lg:col-span-3 block space-y-1">
              <span className="font-medium text-slate-700">Full Name</span>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Ahmed Elqutob"
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
              />
            </label>

            <label className="lg:col-span-4 block space-y-1">
              <span className="font-medium text-slate-700">WhatsApp Number (With Country Code)</span>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+971 50 123 4567"
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono text-slate-900 focus:outline-none focus:border-blue-700"
              />
            </label>

            <label className="lg:col-span-3 block space-y-1">
              <span className="font-medium text-slate-700">Project Role</span>
              <input
                type="text"
                required
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="e.g., Project Director, Site Eng."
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
                {savingContact ? 'Adding...' : 'Add Number'}
              </button>
            </div>

            {/* Optional Photo, Employment Number & ID Number */}
            <label className="lg:col-span-3 block space-y-1">
              <span className="font-medium text-slate-700">Employment # (Optional)</span>
              <input
                type="text"
                value={employmentNumber}
                onChange={(e) => setEmploymentNumber(e.target.value)}
                placeholder="e.g., EMP-2041"
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono text-slate-900 focus:outline-none focus:border-blue-700"
              />
            </label>

            <label className="lg:col-span-4 block space-y-1">
              <span className="font-medium text-slate-700">ID Number (Optional)</span>
              <input
                type="text"
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="National ID / Iqama / Passport"
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono text-slate-900 focus:outline-none focus:border-blue-700"
              />
            </label>

            <div className="lg:col-span-5 flex items-center gap-2.5">
              {photoDataUrl ? (
                <img
                  src={photoDataUrl}
                  alt="Contact preview"
                  className="w-9 h-9 rounded-full object-cover border border-slate-300 shrink-0"
                />
              ) : (
                <div className="w-9 h-9 rounded-full bg-white border border-slate-300 text-slate-400 text-[11px] font-semibold flex items-center justify-center shrink-0">
                  {getContactInitials(name || 'NA')}
                </div>
              )}
              <input
                ref={newPhotoRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  try {
                    setPhotoDataUrl(await readContactPhotoAsDataUrl(f));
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
                onClick={() => newPhotoRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
              >
                <Camera className="w-3.5 h-3.5 text-slate-500" />
                {photoDataUrl ? 'Change Photo' : 'Photo (Optional)'}
              </button>
              {photoDataUrl && (
                <button
                  type="button"
                  onClick={() => setPhotoDataUrl(undefined)}
                  className="text-xs font-medium text-red-700 hover:underline whitespace-nowrap"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="sm:col-span-2 lg:col-span-12 flex flex-wrap items-center gap-5 pt-1 text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowAutoReply}
                  onChange={(e) => setAllowAutoReply(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>Allow automated PMO replies</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={canTriggerActions}
                  onChange={(e) => setCanTriggerActions(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>Allow contact to create tasks, log risks &amp; update KB via WhatsApp</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={receiveAlerts}
                  onChange={(e) => setReceiveAlerts(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>Eligible for proactive project alerts</span>
              </label>
            </div>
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
            No numbers in the Authorized Reply List yet. All inbound WhatsApp messages will be ignored and direct
            outbound sending is locked until you add at least one authorized number above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6">Contact</th>
                  <th className="py-2.5 px-4">Role</th>
                  <th className="py-2.5 px-4">WhatsApp Number</th>
                  <th className="py-2.5 px-4">Emp # &amp; ID #</th>
                  <th className="py-2.5 px-4">Auto-Reply</th>
                  <th className="py-2.5 px-4">Permissions</th>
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
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">{c.phone}</td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-[11px] text-slate-600 whitespace-nowrap">
                      {c.employmentNumber && <div>Emp: {c.employmentNumber}</div>}
                      {c.idNumber && <div className="text-slate-500">ID: {c.idNumber}</div>}
                      {!c.employmentNumber && !c.idNumber && <span className="text-slate-400 font-sans">—</span>}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void onUpdateContact(c.id, { allowAutoReply: !c.allowAutoReply })}
                        className={`font-medium ${
                          c.allowAutoReply
                            ? 'text-emerald-700 hover:text-emerald-800'
                            : 'text-slate-500 hover:text-slate-700'
                        }`}
                      >
                        {c.allowAutoReply ? 'Auto-Reply Active' : 'Muted (Ingest Only)'}
                      </button>
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void onUpdateContact(c.id, { canTriggerActions: !c.canTriggerActions })}
                        className={`font-medium ${
                          c.canTriggerActions
                            ? 'text-blue-700 hover:text-blue-800'
                            : 'text-amber-700 hover:text-amber-800'
                        }`}
                      >
                        {c.canTriggerActions ? 'KB + App Actions' : 'KB Q&A Only'}
                      </button>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {c.addedAt}
                    </td>
                    <td className="py-2.5 px-6 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => openEditWaContact(c)}
                          className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-700 font-medium"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteContact(c.id)}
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

        {/* Edit WhatsApp Contact Modal */}
        {editingWaContact && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
            <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
                <h4 className="text-sm font-semibold text-slate-900">Edit WhatsApp Contact Profile</h4>
                <button
                  type="button"
                  onClick={() => setEditingWaContact(null)}
                  aria-label="Close modal"
                  className="p-1 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <form onSubmit={handleSaveEditWaContact} className="p-5 space-y-4 text-xs">
                <div className="flex items-center gap-3">
                  {editPhotoDataUrl || (!editPhotoCleared && editPhotoUrl) ? (
                    <img
                      src={editPhotoDataUrl || editPhotoUrl}
                      alt={editName}
                      className="w-12 h-12 rounded-full object-cover border border-slate-300"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-300 text-slate-600 text-xs font-semibold flex items-center justify-center">
                      {getContactInitials(editName)}
                    </div>
                  )}
                  <input
                    ref={editPhotoRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (!f) return;
                      try {
                        setEditPhotoDataUrl(await readContactPhotoAsDataUrl(f));
                        setEditPhotoCleared(false);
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
                        onClick={() => editPhotoRef.current?.click()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
                      >
                        <Camera className="w-3 h-3" />
                        Upload Photo
                      </button>
                      {(editPhotoDataUrl || (!editPhotoCleared && editPhotoUrl)) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditPhotoDataUrl(undefined);
                            setEditPhotoCleared(true);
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
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">Project Role</span>
                    <input
                      type="text"
                      required
                      value={editRole}
                      onChange={(e) => setEditRole(e.target.value)}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-700">WhatsApp Number</span>
                  <input
                    type="tel"
                    required
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">Employment Number (Optional)</span>
                    <input
                      type="text"
                      value={editEmploymentNumber}
                      onChange={(e) => setEditEmploymentNumber(e.target.value)}
                      placeholder="e.g., EMP-2041"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-slate-700">ID Number (Optional)</span>
                    <input
                      type="text"
                      value={editIdNumber}
                      onChange={(e) => setEditIdNumber(e.target.value)}
                      placeholder="National ID / Iqama / Passport"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md font-mono"
                    />
                  </label>
                </div>

                <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingWaContact(null)}
                    className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingEditWa}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                  >
                    {savingEditWa ? 'Saving...' : 'Save Profile'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </section>

      {/* Section 3: Policy Settings + Direct Outbound WhatsApp Composer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-700" />
            <h3 className="text-sm font-semibold text-slate-900">WhatsApp Governance &amp; Reply Policy</h3>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Control how the PMO Director handles incoming authorized WhatsApp messages, media, and group chats.
          </p>

          <form onSubmit={handleSaveSettings} className="mt-4 space-y-3 text-xs">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={autoReplyEnabled}
                onChange={(e) => setAutoReplyEnabled(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
              <span className="text-slate-700 leading-relaxed">
                Enable PMO Director AI auto-reply for contacts on the Authorized Reply List (analyzes text, site photos,
                voice notes, and PDFs against the 22-folder KB)
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={autoIngestToKb}
                onChange={(e) => setAutoIngestToKb(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
              <span className="text-slate-700 leading-relaxed">
                Automatically archive authorized WhatsApp messages &amp; attachments into KB Folder 10 (Communications)
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={ignoreGroupMessages}
                onChange={(e) => setIgnoreGroupMessages(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
              <span className="text-slate-700 leading-relaxed">
                Ignore WhatsApp group chats (only reply to direct 1-to-1 chats with authorized numbers)
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={autoConnectOnBoot}
                onChange={(e) => setAutoConnectOnBoot(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-700"
              />
              <span className="text-slate-700 leading-relaxed">
                Automatically restore linked WhatsApp session when the server restarts
              </span>
            </label>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingSettings}
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
              >
                {savingSettings ? 'Saving...' : 'Save WhatsApp Policy'}
              </button>
            </div>

            {settingsNotice && (
              <div
                className={`p-2.5 rounded-md border text-xs ${
                  settingsNotice.kind === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-800'
                }`}
              >
                {settingsNotice.text}
              </div>
            )}
          </form>
        </section>

        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6">
          <div className="flex items-center gap-2">
            <Send className="w-4 h-4 text-emerald-700" />
            <h3 className="text-sm font-semibold text-slate-900">Send Direct WhatsApp Message</h3>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Dispatch an update, approval notice, or test message directly to any contact in your Authorized Reply List.
          </p>

          <form onSubmit={handleSendDirect} className="mt-4 space-y-4 text-xs">
            <label className="block space-y-1">
              <span className="font-medium text-slate-700">Authorized Recipient</span>
              <select
                value={selectedContactId}
                onChange={(e) => setSelectedContactId(e.target.value)}
                disabled={contacts.length === 0}
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700 disabled:bg-slate-50"
              >
                {contacts.length === 0 ? (
                  <option value="">Add an authorized WhatsApp number above first</option>
                ) : (
                  contacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.role}) · {c.phone}
                    </option>
                  ))
                )}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-slate-700">Message</span>
              <textarea
                rows={4}
                required
                value={outboundText}
                onChange={(e) => setOutboundText(e.target.value)}
                placeholder="e.g., PMO Twin update: Zone B2 concrete pour approved. Reply with site photos when ready."
                className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-slate-500">
                {connStatus === 'connected'
                  ? `Sending from ${whatsappStatus?.connectedPhone}`
                  : 'Link WhatsApp via QR code above before sending.'}
              </span>
              <button
                type="submit"
                disabled={sendingMsg || connStatus !== 'connected' || contacts.length === 0 || !outboundText.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                {sendingMsg ? 'Sending...' : 'Send WhatsApp Message'}
              </button>
            </div>

            {sendNotice && (
              <div
                className={`p-2.5 rounded-md border text-xs ${
                  sendNotice.kind === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-800'
                }`}
              >
                {sendNotice.text}
              </div>
            )}
          </form>
        </section>
      </div>

      {/* Section 4: WhatsApp Message & Activity Log */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">WhatsApp Activity &amp; Gatekeeper Log</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every authorized message, AI auto-reply, and blocked unlisted sender is audited here.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              {(
                [
                  { id: 'all', label: `All (${messages.length})` },
                  {
                    id: 'authorized',
                    label: `Authorized (${messages.filter((m) => m.status !== 'Blocked (Unauthorized)').length})`,
                  },
                  {
                    id: 'blocked',
                    label: `Blocked (${messages.filter((m) => m.status === 'Blocked (Unauthorized)').length})`,
                  },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setLogFilter(f.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    logFilter === f.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {messages.length > 0 && (
              <button
                type="button"
                disabled={clearingLog}
                onClick={() => void handleClearLog()}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear Log
              </button>
            )}
          </div>
        </div>

        {filteredMessages.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No WhatsApp messages recorded in this view yet. Once linked, incoming messages from authorized contacts and
            replies will appear here automatically.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {filteredMessages.slice(0, 40).map((msg) => {
              const isBlocked = msg.status === 'Blocked (Unauthorized)';
              const statusColor =
                msg.status === 'Replied' || msg.status === 'Sent' || msg.status === 'Ingested'
                  ? 'text-emerald-700'
                  : isBlocked
                    ? 'text-amber-700'
                    : msg.status === 'Failed'
                      ? 'text-red-700'
                      : 'text-slate-600';
              const alreadyAuthorized = contacts.some(
                (c) => c.normalizedPhone && msg.normalizedPhone && c.normalizedPhone === msg.normalizedPhone
              );

              return (
                <div key={msg.id} className="px-6 py-4 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-slate-500">
                      <span className="font-semibold text-slate-900">
                        {msg.direction === 'inbound' ? 'Inbound' : 'Outbound'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-slate-800">{msg.contactName || 'Unlisted Sender'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{msg.phone}</span>
                      <span aria-hidden="true">·</span>
                      <span className={`font-semibold ${statusColor}`}>{msg.status}</span>
                      {msg.kbDocId && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-blue-700">{msg.kbDocId}</span>
                        </>
                      )}
                    </div>
                    <span className="font-mono tabular-nums text-slate-400">{msg.timestamp}</span>
                  </div>

                  <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">{msg.body}</p>

                  {msg.mediaUrl && (
                    <a
                      href={msg.mediaUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800 font-medium"
                    >
                      <Paperclip className="w-3.5 h-3.5" />
                      View {msg.mediaKind || 'attachment'} ({msg.mediaFileName || 'file'})
                    </a>
                  )}

                  {msg.executedActionsSummary && msg.executedActionsSummary.length > 0 && (
                    <div className="text-[11px] text-emerald-800">
                      Executed Actions: {msg.executedActionsSummary.join(' · ')}
                    </div>
                  )}

                  {msg.error && <div className="text-[11px] text-red-700">Error: {msg.error}</div>}

                  {isBlocked && !alreadyAuthorized && msg.normalizedPhone && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => void handleQuickAuthorizeBlocked(msg)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        Add {msg.phone} to Authorized Reply List
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
