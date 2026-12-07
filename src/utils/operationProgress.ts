export interface ActiveOperation {
  id: string;
  label: string;
  detail?: string;
  group?: string;
  /** Explicit 0..100 percent when known; undefined means smooth asymptotic auto-progress */
  determinatePercent?: number;
  startedAt: number;
}

export interface OperationProgressSnapshot {
  visible: boolean;
  completing: boolean;
  percent: number;
  label: string;
  detail?: string;
  activeCount: number;
}

type Listener = () => void;

const operations = new Map<string, ActiveOperation>();
const listeners = new Set<Listener>();

let nextOpSeq = 1;
let completingTimer: number | null = null;
let tickTimer: number | null = null;
let isCompleting = false;
let lastCompletedLabel = '';

let cachedSnapshot: OperationProgressSnapshot = {
  visible: false,
  completing: false,
  percent: 0,
  label: '',
  activeCount: 0,
};

function computeAsymptoticPercent(startedAt: number, now: number): number {
  const elapsedSec = Math.max(0, (now - startedAt) / 1000);
  // Smoothly climbs from 12% toward 90% so long AI / sync calls always feel alive
  const pct = 12 + 78 * (1 - Math.exp(-elapsedSec / 3.2));
  return Math.min(90, Math.max(12, Math.round(pct)));
}

function recomputeSnapshot() {
  const active = Array.from(operations.values());
  if (active.length === 0) {
    if (isCompleting) {
      cachedSnapshot = {
        visible: true,
        completing: true,
        percent: 100,
        label: lastCompletedLabel || 'Completed',
        activeCount: 0,
      };
    } else {
      cachedSnapshot = {
        visible: false,
        completing: false,
        percent: 0,
        label: '',
        activeCount: 0,
      };
    }
    return;
  }

  // Prefer the most recent determinate operation if present, otherwise most recent operation
  const determinateOps = active.filter((op) => typeof op.determinatePercent === 'number');
  const primary = determinateOps.length > 0 ? determinateOps[determinateOps.length - 1] : active[active.length - 1];

  const now = Date.now();
  const percent =
    typeof primary.determinatePercent === 'number'
      ? Math.min(99, Math.max(2, Math.round(primary.determinatePercent)))
      : computeAsymptoticPercent(primary.startedAt, now);

  cachedSnapshot = {
    visible: true,
    completing: false,
    percent,
    label: primary.label,
    detail: primary.detail,
    activeCount: active.length,
  };
}

function emitChange() {
  recomputeSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

function ensureTickTimer() {
  if (typeof window === 'undefined') return;
  const hasIndeterminate = Array.from(operations.values()).some((op) => typeof op.determinatePercent !== 'number');
  if (hasIndeterminate && tickTimer === null) {
    tickTimer = window.setInterval(() => {
      if (operations.size === 0) {
        if (tickTimer !== null) {
          window.clearInterval(tickTimer);
          tickTimer = null;
        }
        return;
      }
      emitChange();
    }, 180);
  } else if (!hasIndeterminate && tickTimer !== null) {
    window.clearInterval(tickTimer);
    tickTimer = null;
  }
}

export function subscribeOperationProgress(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOperationProgressSnapshot(): OperationProgressSnapshot {
  return cachedSnapshot;
}

export function hasActiveOperationInGroup(group: string): boolean {
  for (const op of operations.values()) {
    if (op.group === group) return true;
  }
  return false;
}

export function startOperation(
  label: string,
  options?: { detail?: string; percent?: number; group?: string }
): string {
  if (completingTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(completingTimer);
    completingTimer = null;
  }
  isCompleting = false;

  const id = `op-${nextOpSeq++}`;
  operations.set(id, {
    id,
    label,
    detail: options?.detail,
    group: options?.group,
    determinatePercent: typeof options?.percent === 'number' ? options.percent : undefined,
    startedAt: Date.now(),
  });
  ensureTickTimer();
  emitChange();
  return id;
}

export function updateOperation(
  id: string,
  patch: { label?: string; detail?: string; percent?: number }
): void {
  const existing = operations.get(id);
  if (!existing) return;
  if (typeof patch.label === 'string') existing.label = patch.label;
  if (patch.detail !== undefined) existing.detail = patch.detail;
  if (typeof patch.percent === 'number') existing.determinatePercent = patch.percent;
  ensureTickTimer();
  emitChange();
}

export function finishOperation(id: string): void {
  const existing = operations.get(id);
  if (!existing) return;
  lastCompletedLabel = existing.label;
  operations.delete(id);

  if (operations.size === 0) {
    if (tickTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
    isCompleting = true;
    emitChange();
    if (typeof window !== 'undefined') {
      if (completingTimer !== null) window.clearTimeout(completingTimer);
      completingTimer = window.setTimeout(() => {
        completingTimer = null;
        isCompleting = false;
        emitChange();
      }, 420);
    }
  } else {
    ensureTickTimer();
    emitChange();
  }
}

interface FetchRouteRule {
  label: string;
  group?: string;
}

function classifyApiFetch(pathname: string, method: string): FetchRouteRule | null {
  const m = method.toUpperCase();

  // Strictly exclude all chat endpoints per user requirement ("except for the chat")
  if (pathname === '/api/chat' || pathname.startsWith('/api/chat/')) {
    return null;
  }

  // Exclude silent background polling GETs & binary media fetches
  if (m === 'GET') {
    if (
      pathname === '/api/state' ||
      pathname === '/api/projects' ||
      pathname === '/api/email/status' ||
      pathname === '/api/whatsapp/status' ||
      pathname === '/api/kb/mirror/status' ||
      pathname === '/api/meetings' ||
      pathname.startsWith('/api/media/')
    ) {
      return null;
    }
    if (pathname === '/api/kb/export-zip') {
      return { label: 'Building 22-folder Knowledge Base ZIP...' };
    }
    if (pathname === '/api/locations/excel-template') {
      return { label: 'Generating Excel zoning template...' };
    }
    if (pathname === '/api/organization/excel-template') {
      return { label: 'Generating organization Excel workbook...' };
    }
    if (pathname.startsWith('/api/schedule/')) {
      return { label: 'Loading project schedule...' };
    }
    if (pathname.startsWith('/api/zoning/')) {
      return { label: 'Loading project zoning data...' };
    }
    if (pathname.startsWith('/api/reports/') && pathname.endsWith('/pdf')) {
      return { label: 'Generating executive PDF report...' };
    }
    if (pathname.startsWith('/api/reports')) {
      return { label: 'Loading executive report...' };
    }
    return null;
  }

  // Mutations (POST / PATCH / PUT / DELETE)
  if (pathname === '/api/kb/upload') {
    if (hasActiveOperationInGroup('kb-upload')) return null;
    return { label: 'Uploading & classifying file into Knowledge Base...', group: 'kb-upload' };
  }
  if (pathname.startsWith('/api/kb/') && pathname.endsWith('/attach')) {
    if (hasActiveOperationInGroup('kb-upload')) return null;
    return { label: 'Attaching file to Knowledge Base record...', group: 'kb-upload' };
  }
  if (pathname.startsWith('/api/kb/') && pathname.endsWith('/status')) {
    return { label: 'Updating document review status...' };
  }
  if (pathname === '/api/kb/mirror/sync') {
    return { label: 'Mirroring 22-folder Knowledge Base to disk...', group: 'server-kb-mirror' };
  }
  if (pathname === '/api/kb/mirror/settings') {
    return { label: 'Saving local KB mirror settings...', group: 'server-kb-mirror' };
  }
  if (pathname === '/api/site-evidence/analyze') {
    if (hasActiveOperationInGroup('site-capture')) return null;
    return { label: 'Running 8-agent AI visual site inspection...', group: 'site-capture' };
  }
  if (pathname === '/api/site-evidence/ingest') {
    if (hasActiveOperationInGroup('site-capture')) return null;
    return { label: 'Uploading & analyzing site visual evidence...', group: 'site-capture' };
  }
  if (pathname === '/api/site-evidence/check-duplicates') {
    return { label: 'Checking for duplicate site captures across project...' };
  }
  if (pathname === '/api/site-evidence/clean-duplicates') {
    return { label: 'Scanning & cleaning duplicate site photos...' };
  }
  if (pathname.startsWith('/api/site-evidence/') && pathname.endsWith('/promote-base-case')) {
    return { label: 'Promoting capture to Active Base Case...' };
  }
  if (pathname === '/api/site-evidence/suggest-location') {
    return { label: 'Detecting site location & zone...' };
  }
  if (pathname === '/api/locations/propose-zoning') {
    return { label: 'Generating AI project zoning plan...' };
  }
  if (pathname === '/api/locations/parse-excel') {
    return { label: 'Reading zones & locations from Excel sheet...' };
  }
  if (pathname === '/api/locations/apply-zoning') {
    return { label: 'Applying project zoning structure...' };
  }
  if (pathname.startsWith('/api/locations')) {
    return { label: 'Updating project site locations...' };
  }
  if (pathname === '/api/organization/parse-upload') {
    return { label: 'Parsing organization structure file...' };
  }
  if (pathname === '/api/organization/apply-import') {
    return { label: 'Applying project organization structure...' };
  }
  if (pathname === '/api/organization/sync-contacts') {
    return { label: 'Syncing organization emails to directory...' };
  }
  if (pathname.startsWith('/api/organization')) {
    return { label: 'Updating project organization structure...' };
  }
  if (pathname === '/api/reason') {
    return { label: 'Running cross-source PMO reasoning engine...' };
  }
  if (pathname === '/api/reports/generate') {
    return { label: 'Generating executive PMO report...' };
  }
  if (pathname === '/api/connectors/sync') {
    return { label: 'Syncing project data connector...' };
  }
  if (pathname === '/api/ingest') {
    return { label: 'Ingesting & classifying project data...' };
  }
  if (pathname.startsWith('/api/schedule/')) {
    return { label: 'Updating active project schedule...' };
  }
  if (pathname.includes('/switch') && pathname.startsWith('/api/projects/')) {
    return { label: 'Switching active project workspace...' };
  }
  if (pathname.startsWith('/api/projects') || pathname === '/api/project') {
    return { label: 'Updating project settings...' };
  }
  if (pathname === '/api/settings/timezone') {
    return { label: 'Updating application time setting...' };
  }
  if (pathname === '/api/email/poll') {
    return { label: 'Checking email inbox for new messages...' };
  }
  if (pathname === '/api/email/test') {
    return { label: 'Testing email server connection...' };
  }
  if (pathname.startsWith('/api/email/send')) {
    return { label: 'Sending project email...' };
  }
  if (pathname.startsWith('/api/email/')) {
    return { label: 'Updating email gateway...' };
  }
  if (pathname === '/api/whatsapp/connect') {
    return { label: 'Connecting WhatsApp & generating QR code...' };
  }
  if (pathname === '/api/whatsapp/disconnect') {
    return { label: 'Disconnecting WhatsApp session...' };
  }
  if (pathname === '/api/whatsapp/send') {
    return { label: 'Sending WhatsApp message...' };
  }
  if (pathname.startsWith('/api/whatsapp/')) {
    return { label: 'Updating WhatsApp gateway...' };
  }
  if (pathname === '/api/meetings/join') {
    return { label: 'Launching online meeting bot...' };
  }
  if (pathname === '/api/meetings/open-login-browser') {
    return { label: 'Opening desktop browser for meeting sign-in...' };
  }
  if (pathname.startsWith('/api/meetings')) {
    return { label: 'Updating meeting session...' };
  }
  if (pathname.startsWith('/api/actions/')) {
    return { label: 'Applying PMO control action...' };
  }
  if (pathname.startsWith('/api/agents/')) {
    return { label: 'Updating agent workspace...' };
  }

  return { label: 'Processing request...' };
}

export async function trackedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  if (typeof window === 'undefined') {
    return nativeFetch(input, init);
  }

  let urlString = '';
  let method = init?.method || 'GET';
  let skipHeader = false;

  if (typeof input === 'string') {
    urlString = input;
  } else if (input instanceof URL) {
    urlString = input.toString();
  } else if (input instanceof Request) {
    urlString = input.url;
    if (!init?.method) method = input.method || 'GET';
    if (input.headers.get('X-Skip-Progress') === '1') skipHeader = true;
  }

  if (init?.headers) {
    const h = new Headers(init.headers);
    if (h.get('X-Skip-Progress') === '1') skipHeader = true;
  }

  let pathname = '';
  try {
    const parsed = new URL(urlString, window.location.origin);
    if (parsed.origin === window.location.origin) {
      pathname = parsed.pathname;
    }
  } catch {
    pathname = '';
  }

  if (skipHeader || !pathname.startsWith('/api/')) {
    return nativeFetch(input, init);
  }

  const rule = classifyApiFetch(pathname, method);
  if (!rule) {
    return nativeFetch(input, init);
  }

  const opId = startOperation(rule.label, { group: rule.group });
  try {
    return await nativeFetch(input, init);
  } finally {
    finishOperation(opId);
  }
}

export function installFetchProgressTracker(): void {
  // Intentionally does not mutate window.fetch because sandboxed/iframe environments
  // define Window.fetch as a getter-only property. API modules use trackedFetch directly.
}
