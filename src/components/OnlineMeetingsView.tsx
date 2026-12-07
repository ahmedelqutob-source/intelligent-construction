import { useEffect, useState, type FormEvent } from 'react';
import {
  Video,
  PhoneOff,
  Trash2,
  Calendar,
  Clock,
  FileText,
  ExternalLink,
  RefreshCw,
  Monitor,
  LogIn,
} from 'lucide-react';
import type {
  MeetingBotSettings,
  MeetingBrowserCapabilities,
  MeetingBrowserMode,
  MeetingSession,
  PlatformState,
} from '../types/pmo.ts';
import { formatScheduledDisplay, resolveEffectiveTimeZone } from '../utils/timeZone.ts';

interface OnlineMeetingsViewProps {
  state: PlatformState;
  onJoinMeeting: (payload: {
    joinUrl: string;
    title?: string;
    botDisplayName?: string;
    browserMode?: MeetingBrowserMode;
    scheduledStart?: string;
  }) => Promise<MeetingSession>;
  onUpdateMeetingSettings: (patch: Partial<MeetingBotSettings>) => Promise<{
    settings: MeetingBotSettings;
    capabilities: MeetingBrowserCapabilities;
  }>;
  onOpenLoginBrowser: (startUrl?: string) => Promise<{ message: string }>;
  onLeaveMeeting: (id: string) => Promise<void>;
  onCancelMeeting: (id: string) => Promise<void>;
  onDeleteMeeting: (id: string) => Promise<void>;
  onRefreshState: () => Promise<void>;
}

const LIVE_STATUSES = new Set(['Joining', 'Waiting in Lobby', 'Admitted & Recording']);

export function OnlineMeetingsView({
  state,
  onJoinMeeting,
  onUpdateMeetingSettings,
  onOpenLoginBrowser,
  onLeaveMeeting,
  onCancelMeeting,
  onDeleteMeeting,
  onRefreshState,
}: OnlineMeetingsViewProps) {
  const sessions = state.meetingSessions ?? [];
  const settings: MeetingBotSettings = state.meetingBotSettings ?? {
    browserMode: 'headless',
    usePersistentProfile: true,
    preferredBrowser: 'auto',
  };
  const [capabilities, setCapabilities] = useState<MeetingBrowserCapabilities | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [openingLoginWindow, setOpeningLoginWindow] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(sessions[0]?.id ?? '');
  const [joinUrl, setJoinUrl] = useState('');
  const [title, setTitle] = useState('');
  const [botDisplayName, setBotDisplayName] = useState(
    state.emailGateway?.fromName || 'PMO Director Twin'
  );
  const [scheduledStart, setScheduledStart] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const hasLiveSession = sessions.some((s) => LIVE_STATUSES.has(s.status));

  useEffect(() => {
    let active = true;
    fetch('/api/meetings', { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data?.capabilities) {
          setCapabilities(data.capabilities as MeetingBrowserCapabilities);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedId && sessions[0]?.id) {
      setSelectedId(sessions[0].id);
    }
  }, [sessions, selectedId]);

  useEffect(() => {
    if (!hasLiveSession) return;
    const timer = window.setInterval(() => {
      void onRefreshState();
    }, 4500);
    return () => window.clearInterval(timer);
  }, [hasLiveSession, onRefreshState]);

  const selectedSession =
    sessions.find((s) => s.id === selectedId) ?? sessions[0] ?? null;

  const handleSettingsChange = async (patch: Partial<MeetingBotSettings>) => {
    setSavingSettings(true);
    setNotice(null);
    try {
      const res = await onUpdateMeetingSettings(patch);
      if (res.capabilities) setCapabilities(res.capabilities);
      setNotice({
        kind: 'success',
        text:
          res.settings.browserMode === 'desktop'
            ? 'Real Desktop Browser mode enabled for upcoming and emailed meetings.'
            : 'Headless Browser mode enabled for meeting bot sessions.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update browser mode settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleOpenDesktopSignIn = async () => {
    setOpeningLoginWindow(true);
    setNotice(null);
    try {
      const res = await onOpenLoginBrowser('https://teams.microsoft.com/');
      setNotice({ kind: 'success', text: res.message });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not open desktop sign-in browser.',
      });
    } finally {
      setOpeningLoginWindow(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const isoStart = scheduledStart ? new Date(scheduledStart).toISOString() : undefined;
      const created = await onJoinMeeting({
        joinUrl: joinUrl.trim(),
        title: title.trim() || undefined,
        botDisplayName: botDisplayName.trim() || 'PMO Director Twin',
        browserMode: settings.browserMode,
        scheduledStart: isoStart,
      });
      setSelectedId(created.id);
      setJoinUrl('');
      setTitle('');
      setScheduledStart('');
      setNotice({
        kind: 'success',
        text:
          created.status === 'Scheduled'
            ? `Scheduled meeting bot (${created.id}) for ${created.platform}.`
            : `${settings.browserMode === 'desktop' ? 'Real desktop browser' : 'Headless browser'} bot dispatched (${created.id}) to join ${created.platform}.`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to start meeting attendance.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleLeave = async (id: string) => {
    setActionBusyId(id);
    setNotice(null);
    try {
      await onLeaveMeeting(id);
      setNotice({
        kind: 'success',
        text: 'Meeting bot exited and Minutes of Meeting synthesis completed.',
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to leave meeting.',
      });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCancel = async (id: string) => {
    setActionBusyId(id);
    try {
      await onCancelMeeting(id);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setActionBusyId(id);
    try {
      await onDeleteMeeting(id);
      if (selectedId === id) {
        setSelectedId('');
      }
    } finally {
      setActionBusyId(null);
    }
  };

  const statusToneClass = (status: MeetingSession['status']) => {
    if (status === 'Admitted & Recording') return 'text-emerald-700';
    if (status === 'Joining' || status === 'Waiting in Lobby') return 'text-blue-700';
    if (status === 'Blocked (Login/CAPTCHA)' || status === 'Failed') return 'text-red-700';
    if (status === 'Scheduled') return 'text-amber-700';
    return 'text-slate-700';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="text-xs font-mono text-blue-700">Option 1 · Autonomous Meeting Attendance</div>
          <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
            Online Meetings Bot (Real Desktop or Headless Browser)
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Joins Zoom Web, Teams Web, Google Meet, Webex, or Jitsi via HTTPS invite links, captures WebRTC audio &amp; screen frames, transcribes speech, and files Minutes of Meeting to the KB.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onRefreshState()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 self-start"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Status
        </button>
      </div>

      {/* Browser Execution Mode: Real Desktop Chrome/Edge vs. Headless */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Monitor className="w-4 h-4 text-blue-700 shrink-0" />
              <span>Browser Execution Mode</span>
            </div>
            <p className="text-xs text-slate-500">
              Use a real Chrome or Microsoft Edge desktop window on Windows/macOS to avoid headless crashes and keep your Teams/Meet login saved.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start shrink-0">
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleSettingsChange({ browserMode: 'headless' })}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                settings.browserMode === 'headless'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Headless Browser
            </button>
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleSettingsChange({ browserMode: 'desktop' })}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                settings.browserMode === 'desktop'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Real Desktop Browser
            </button>
          </div>
        </div>

        {settings.browserMode === 'desktop' && (
          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-slate-700">
                <span className="font-medium">Desktop Browser</span>
                <select
                  disabled={savingSettings}
                  value={settings.preferredBrowser}
                  onChange={(e) =>
                    void handleSettingsChange({
                      preferredBrowser: e.target.value as MeetingBotSettings['preferredBrowser'],
                    })
                  }
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-blue-700"
                >
                  <option value="auto">Auto (Chrome, then Edge)</option>
                  <option value="chrome">Google Chrome</option>
                  <option value="msedge">Microsoft Edge</option>
                  <option value="chromium">Playwright Chromium</option>
                </select>
              </label>

              <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={savingSettings}
                  checked={settings.usePersistentProfile}
                  onChange={(e) => void handleSettingsChange({ usePersistentProfile: e.target.checked })}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-700"
                />
                <span>Keep signed-in profile across meetings</span>
              </label>
            </div>

            <button
              type="button"
              disabled={openingLoginWindow || (capabilities !== null && !capabilities.supportsDesktopBrowser)}
              onClick={() => void handleOpenDesktopSignIn()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5 text-slate-600" />
              {openingLoginWindow ? 'Opening Desktop Browser...' : 'Open Desktop Browser to Sign In'}
            </button>
          </div>
        )}

        {capabilities && !capabilities.supportsDesktopBrowser && settings.browserMode === 'desktop' && (
          <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900">
            This server is currently running on cloud Linux without a desktop screen ({capabilities.platform}). Real Desktop Browser mode is saved and activates automatically when you run this app locally on Windows or macOS; cloud meetings will safely fall back to headless Chromium.
          </div>
        )}
      </section>

      {/* Dispatch / Schedule Form */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Dispatch or Schedule Meeting Bot</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Authorized Contacts Directory members can also email a calendar invite (.ics) or meeting link directly to the app mailbox for automatic scheduling.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 whitespace-nowrap">
            {sessions.filter((s) => LIVE_STATUSES.has(s.status)).length} Active · {sessions.length} Total
          </span>
        </div>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs items-end">
          <label className="md:col-span-5 space-y-1">
            <span className="font-medium text-slate-700">Online Meeting HTTPS Link</span>
            <input
              type="url"
              required
              value={joinUrl}
              onChange={(e) => setJoinUrl(e.target.value)}
              placeholder="https://zoom.us/j/... or https://teams.microsoft.com/... or https://meet.jit.si/..."
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
            />
          </label>

          <label className="md:col-span-3 space-y-1">
            <span className="font-medium text-slate-700">Meeting Title (Optional)</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Weekly MEP Coordination"
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
            />
          </label>

          <label className="md:col-span-2 space-y-1">
            <span className="font-medium text-slate-700">Guest Name</span>
            <input
              type="text"
              value={botDisplayName}
              onChange={(e) => setBotDisplayName(e.target.value)}
              placeholder="PMO Director Twin"
              className="w-full px-3 py-2 bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:border-blue-700"
            />
          </label>

          <label className="md:col-span-2 space-y-1">
            <span className="font-medium text-slate-700">Start Time (Blank = Now)</span>
            <input
              type="datetime-local"
              value={scheduledStart}
              onChange={(e) => setScheduledStart(e.target.value)}
              className="w-full px-2.5 py-2 bg-white border border-slate-300 rounded-md font-mono text-slate-900 focus:outline-none focus:border-blue-700"
            />
          </label>

          <div className="md:col-span-12 flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-[11px] text-slate-500">
              Supported Web Clients: Zoom Web · Microsoft Teams Web · Google Meet · Webex · Jitsi / 8x8 · Whereby
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Video className="w-3.5 h-3.5" />
              {submitting
                ? 'Dispatching Bot...'
                : scheduledStart
                  ? 'Schedule Meeting Bot'
                  : 'Join Meeting Now'}
            </button>
          </div>
        </form>

        {notice && (
          <div
            className={`p-3 rounded-md border text-xs ${
              notice.kind === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {notice.text}
          </div>
        )}
      </section>

      {/* Sessions Archive + Live Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-900">Meeting Sessions</span>
            <span className="text-xs font-mono tabular-nums text-slate-500">{sessions.length}</span>
          </div>

          {sessions.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 space-y-1.5">
              <Calendar className="w-5 h-5 text-slate-400 mx-auto" />
              <div className="font-medium text-slate-700">No meeting sessions yet.</div>
              <div>
                Paste a meeting link above to join immediately, or email an invite (.ics / link) from an authorized contact.
              </div>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 max-h-[540px] overflow-y-auto">
              {sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedId(s.id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    selectedSession?.id === s.id ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span className="text-slate-500">
                      {s.platform} · {s.browserMode === 'desktop' ? 'Desktop' : 'Headless'}
                    </span>
                    <span className={`font-semibold ${statusToneClass(s.status)}`}>{s.status}</span>
                  </div>
                  <div className="text-xs font-semibold text-slate-900 mt-1 truncate">{s.title}</div>
                  <div className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                    {s.startedAt || formatScheduledDisplay(s.scheduledStart, resolveEffectiveTimeZone(state)) || s.id} · {s.source} · {s.transcriptSegments.length} segments
                  </div>
                </button>
              ))}
            </div>
          )}
        </aside>

        <div className="lg:col-span-8">
          {selectedSession ? (
            <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-slate-200">
                <div className="space-y-1 min-w-0">
                  <div className="text-xs font-mono text-slate-500">
                    {selectedSession.id} · {selectedSession.platform} · {selectedSession.source}
                    {selectedSession.organizerName ? ` · Organizer: ${selectedSession.organizerName}` : ''}
                  </div>
                  <h2 className="text-base font-semibold text-slate-900">{selectedSession.title}</h2>
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span className={`font-semibold ${statusToneClass(selectedSession.status)}`}>
                      {selectedSession.status}
                    </span>
                    <span className="text-slate-400" aria-hidden="true">·</span>
                    <a
                      href={selectedSession.joinUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-800 font-mono truncate max-w-xs"
                    >
                      <ExternalLink className="w-3 h-3 shrink-0" />
                      <span className="truncate">{selectedSession.joinUrl}</span>
                    </a>
                  </div>
                  <p className="text-xs text-slate-600 pt-1">{selectedSession.statusDetail}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {LIVE_STATUSES.has(selectedSession.status) && (
                    <button
                      type="button"
                      disabled={actionBusyId === selectedSession.id}
                      onClick={() => void handleLeave(selectedSession.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <PhoneOff className="w-3.5 h-3.5" />
                      {actionBusyId === selectedSession.id ? 'Finalizing...' : 'Leave & Generate MoM'}
                    </button>
                  )}
                  {selectedSession.status === 'Scheduled' && (
                    <button
                      type="button"
                      disabled={actionBusyId === selectedSession.id}
                      onClick={() => void handleCancel(selectedSession.id)}
                      className="px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100/70 whitespace-nowrap shrink-0"
                    >
                      Cancel Schedule
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={actionBusyId === selectedSession.id}
                    onClick={() => void handleDelete(selectedSession.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                </div>
              </div>

              {/* Live Headless Browser Viewport Snapshot + Audio Playback */}
              {(selectedSession.lastSnapshotUrl || selectedSession.recordingAudioUrl) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-4 border-b border-slate-200">
                  {selectedSession.lastSnapshotUrl && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-slate-500">
                        <span className="font-medium text-slate-700">Live Browser Screen Capture</span>
                        <span className="font-mono tabular-nums">{selectedSession.lastSnapshotAt}</span>
                      </div>
                      <img
                        src={selectedSession.lastSnapshotUrl}
                        alt={`Live browser view for ${selectedSession.title}`}
                        referrerPolicy="no-referrer"
                        className="w-full h-48 object-cover rounded-md border border-slate-200 bg-slate-900"
                      />
                    </div>
                  )}

                  <div className="space-y-3 text-xs">
                    <div className="font-medium text-slate-700">Session Telemetry &amp; Outputs</div>
                    <div className="space-y-1.5 text-slate-600">
                      <div className="flex items-center gap-2">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        <span className="font-mono tabular-nums">
                          Start: {selectedSession.startedAt || formatScheduledDisplay(selectedSession.scheduledStart, resolveEffectiveTimeZone(state)) || 'Pending'}
                        </span>
                      </div>
                      {selectedSession.endedAt && (
                        <div className="font-mono tabular-nums text-slate-600">
                          Ended: {selectedSession.endedAt}
                        </div>
                      )}
                      {selectedSession.momKbDocId && (
                        <div className="inline-flex items-center gap-1.5 text-blue-700 font-mono">
                          <FileText className="w-3.5 h-3.5" />
                          <span>Filed MoM to Knowledge Base: {selectedSession.momKbDocId}</span>
                        </div>
                      )}
                      {selectedSession.createdTaskIds && selectedSession.createdTaskIds.length > 0 && (
                        <div className="text-emerald-700 font-mono">
                          Created PMO Tasks: {selectedSession.createdTaskIds.join(', ')}
                        </div>
                      )}
                      {selectedSession.emailedMinutesRecordId && (
                        <div className="text-emerald-700 font-mono">
                          Emailed MoM: {selectedSession.emailedMinutesRecordId}
                        </div>
                      )}
                    </div>

                    {selectedSession.recordingAudioUrl && (
                      <div className="pt-2 space-y-1">
                        <div className="font-medium text-slate-700">Captured Meeting Audio Recording</div>
                        <audio controls src={selectedSession.recordingAudioUrl} className="w-full h-9" />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Synthesized MoM Summary */}
              {selectedSession.momSummary && (
                <div className="space-y-1.5 pb-4 border-b border-slate-200">
                  <h3 className="text-xs font-semibold text-slate-900">Minutes of Meeting (MoM) Summary</h3>
                  <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                    {selectedSession.momSummary}
                  </p>
                </div>
              )}

              {/* Live Transcript Feed */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <h3 className="font-semibold text-slate-900">Live Spoken Audio Transcript</h3>
                  <span className="font-mono tabular-nums text-slate-500">
                    {selectedSession.transcriptSegments.length} Segment(s)
                  </span>
                </div>
                {selectedSession.transcriptSegments.length === 0 ? (
                  <div className="p-4 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-500">
                    {LIVE_STATUSES.has(selectedSession.status)
                      ? 'Listening for spoken WebRTC meeting audio in 20-second segments...'
                      : 'No spoken speech segments were captured in this session.'}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-md max-h-64 overflow-y-auto">
                    {selectedSession.transcriptSegments.map((seg) => (
                      <div key={seg.id} className="px-3.5 py-2.5 text-xs space-y-0.5">
                        <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                          #{seg.chunkIndex} · {seg.timestamp}
                        </div>
                        <div className="text-slate-800 leading-relaxed">{seg.text}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          ) : (
            <section className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-2">
              <Video className="w-6 h-6 text-slate-400 mx-auto" />
              <div className="text-sm font-medium text-slate-900">Select or Dispatch a Meeting Session</div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Paste any Zoom Web, Microsoft Teams, Google Meet, Webex, or Jitsi meeting URL above, or invite the app via Standalone Email.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
