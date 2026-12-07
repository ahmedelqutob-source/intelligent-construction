import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { GoogleGenAI, ThinkingLevel, Type, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import { createEmptyProjectState, createInitialPlatformState } from './src/data/seedData.ts';
import { buildExecutiveReportPdfBuffer, buildTextDocumentPdfBuffer } from './server/reportPdf.ts';
import {
  buildOrgStructureExcelTemplateBuffer,
  normalizeOrgEntityGroup,
  normalizeOrgMemberStatus,
  parseOrgStructureSpreadsheetBuffer,
} from './server/orgStructureExcel.ts';
import type {
  AgentLayerName,
  AgentWorkspaceRecord,
  AutonomousNotification,
  AutonomousTask,
  BoqComparisonVerdict,
  ChatExecutedAction,
  ClarificationRequest,
  DuplicateCaptureRecord,
  EmailContact,
  EmailGatewayConfig,
  EmailGatewayRuntimeStatus,
  EmailMessageRecord,
  ExecutiveReport,
  InputCategoryCode,
  KBDocument,
  KBFolderNumber,
  LocalKbMirrorRuntimeStatus,
  LocalKbMirrorSettings,
  MaterialComplianceVerdict,
  MaterialRecognitionItem,
  MaterialTakeoffAssessment,
  MeetingSession,
  OrgEntityGroup,
  OrgMemberStatus,
  PlatformState,
  MeetingBotSettings,
  MeetingBrowserMode,
  ProgressEmailDispatchResult,
  ProjectControlVerdict,
  ProjectOrgMember,
  ProjectSummary,
  ProposedOrgMember,
  ReasoningChain,
  RegisterUpdate,
  ReportCadence,
  ScheduleAlignmentStatus,
  ScopeConformanceStatus,
  ScopeScheduleCrossCheck,
  SiteLocation,
  SiteVisualEvidence,
  TransactionAuditEntry,
  TransactionCategory,
  WhatsAppContact,
  WhatsAppGatewayConfig,
  WhatsAppMessageRecord,
  WhatsAppRuntimeStatus,
} from './src/types/pmo.ts';
import {
  buildChronologicalThreadContext,
  extractMeetingUrlsFromHtmlAndText,
  extractMeetingUrlsFromText,
  processInboundEmailAttachments,
  resolveEmailThreadId,
  splitLatestReplyAndQuoteTrail,
  type ParsedCalendarInvite,
  type ProcessedAttachmentBundle,
} from './server/emailProcessing.ts';
import {
  getActiveMeetingBotCount,
  getMeetingBrowserCapabilities,
  openMeetingProfileLoginBrowser,
  startMeetingBotSession,
  stopMeetingBotRuntime,
  validateAndNormalizeMeetingUrl,
} from './server/meetingBot.ts';
import {
  formatPhoneDisplay,
  isValidWhatsAppPhoneDigits,
  normalizeWhatsAppPhone,
  whatsappBridge,
  whatsappPhonesMatch,
  type InboundWhatsAppPayload,
} from './server/whatsappBridge.ts';
import {
  isXerBufferOrFile,
  parsePrimaveraXerBuffer,
  parsePrimaveraXerDetailed,
  type XerDetailedSchedule,
} from './server/xerParser.ts';
import {
  buildKbZipBuffer,
  getServerMirrorRuntimeStatus,
  sanitizeMirrorSubpath,
  syncServerLocalKbMirror,
} from './server/localKbMirror.ts';
import {
  buildZoningExcelTemplateBuffer,
  parseZoningSpreadsheetBuffer,
} from './server/zoningExcel.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, '.pmo-data');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const PROJECTS_INDEX_FILE = path.join(DATA_DIR, 'projects.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const EMAIL_ADDR_REGEX = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const HOST_NAME_REGEX = /^(?!\d+$)[a-zA-Z0-9.-]{3,180}$/;

interface StoredMedia {
  buffer: Buffer;
  mimeType: string;
  fileName?: string;
}

interface ProjectsRegistry {
  activeProjectId: string;
  projects: ProjectSummary[];
}

const mediaStore = new Map<string, StoredMedia>();
const evidenceVisualMap = new Map<string, { mimeType: string; data: string }>();

function ensureDataDirs() {
  try {
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
    fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  } catch (err) {
    console.warn('Could not create persistence directory:', err);
  }
}

const SERVER_DEFAULT_TIMEZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

let activeTimeZoneCache: string = SERVER_DEFAULT_TIMEZONE;

function isValidIanaTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function getActiveTimeZone(): string {
  return isValidIanaTimeZone(activeTimeZoneCache) ? activeTimeZoneCache : SERVER_DEFAULT_TIMEZONE;
}

function setActiveTimeZoneCache(tz: unknown): string {
  if (isValidIanaTimeZone(tz)) {
    activeTimeZoneCache = tz.trim();
  } else {
    activeTimeZoneCache = SERVER_DEFAULT_TIMEZONE;
  }
  return activeTimeZoneCache;
}

function getDatePartsInTimeZone(
  date: Date,
  timeZone: string
): { year: string; month: string; day: string; hour: string; minute: string } {
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : SERVER_DEFAULT_TIMEZONE;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const byType = new Map(parts.map((p) => [p.type, p.value]));
  return {
    year: byType.get('year') || String(date.getUTCFullYear()),
    month: byType.get('month') || String(date.getUTCMonth() + 1).padStart(2, '0'),
    day: byType.get('day') || String(date.getUTCDate()).padStart(2, '0'),
    hour: byType.get('hour') || String(date.getUTCHours()).padStart(2, '0'),
    minute: byType.get('minute') || String(date.getUTCMinutes()).padStart(2, '0'),
  };
}

function formatTimestampInTimeZone(date: Date = new Date(), timeZone?: string): string {
  const p = getDatePartsInTimeZone(date, timeZone || getActiveTimeZone());
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

function formatDateInTimeZone(date: Date = new Date(), timeZone?: string): string {
  const p = getDatePartsInTimeZone(date, timeZone || getActiveTimeZone());
  return `${p.year}-${p.month}-${p.day}`;
}

function getTimeZoneShortLabel(date: Date = new Date(), timeZone?: string): string {
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : getActiveTimeZone();
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      timeZoneName: 'short',
    }).formatToParts(date);
    return parts.find((p) => p.type === 'timeZoneName')?.value || safeTz;
  } catch {
    return safeTz;
  }
}

function normalizeParsedPlatformState(parsed: Partial<PlatformState>, fallbackId = 'prj-default'): PlatformState {
  if (isValidIanaTimeZone(parsed.timeZone)) {
    setActiveTimeZoneCache(parsed.timeZone);
  }
  const seed = createInitialPlatformState();
  const mergedFolders = Array.isArray(parsed.kbFolders) ? [...parsed.kbFolders] : [...seed.kbFolders];
  for (const seedFolder of seed.kbFolders) {
    if (!mergedFolders.some((f) => f.number === seedFolder.number)) {
      mergedFolders.push(seedFolder);
    }
  }
  const mergedLocations = Array.isArray(parsed.siteLocations)
    ? [...parsed.siteLocations]
    : [...seed.siteLocations];
  const mergedEvidence = Array.isArray(parsed.siteEvidence)
    ? parsed.siteEvidence.map((ev) => {
        if (ev.locationId) return ev;
        const matchedLoc = mergedLocations.find(
          (l) => l.name.toLowerCase() === (ev.area || '').toLowerCase()
        );
        return matchedLoc ? { ...ev, locationId: matchedLoc.id } : ev;
      })
    : [...seed.siteEvidence];
  const mergedEmailGateway: EmailGatewayConfig = {
    fromName:
      parsed.emailGateway?.fromName ||
      process.env.MAILBOX_FROM_NAME?.trim() ||
      seed.emailGateway?.fromName ||
      'PMO-Digital Twin',
    defaultRecipients:
      parsed.emailGateway?.defaultRecipients ??
      process.env.MAILBOX_DEFAULT_RECIPIENTS?.trim() ??
      '',
    autoPollEnabled:
      typeof parsed.emailGateway?.autoPollEnabled === 'boolean'
        ? parsed.emailGateway.autoPollEnabled
        : true,
    pollIntervalSeconds: Math.max(
      30,
      Number(parsed.emailGateway?.pollIntervalSeconds || process.env.MAILBOX_POLL_INTERVAL_SEC || 120) || 120
    ),
    autoReasonOnInbound:
      typeof parsed.emailGateway?.autoReasonOnInbound === 'boolean'
        ? parsed.emailGateway.autoReasonOnInbound
        : true,
    autoReplyEnabled:
      typeof parsed.emailGateway?.autoReplyEnabled === 'boolean'
        ? parsed.emailGateway.autoReplyEnabled
        : true,
    autoSendSiteProgressEmail:
      typeof parsed.emailGateway?.autoSendSiteProgressEmail === 'boolean'
        ? parsed.emailGateway.autoSendSiteProgressEmail
        : true,
    progressReportRecipients:
      typeof parsed.emailGateway?.progressReportRecipients === 'string'
        ? parsed.emailGateway.progressReportRecipients
        : '',
    reportedProgressKeys: Array.isArray(parsed.emailGateway?.reportedProgressKeys)
      ? parsed.emailGateway.reportedProgressKeys.filter((k): k is string => typeof k === 'string').slice(-300)
      : [],
    lastPollAt: parsed.emailGateway?.lastPollAt,
    lastPollSummary: parsed.emailGateway?.lastPollSummary,
    lastError: parsed.emailGateway?.lastError,
    clearedBeforeEpochMs:
      typeof parsed.emailGateway?.clearedBeforeEpochMs === 'number'
        ? parsed.emailGateway.clearedBeforeEpochMs
        : undefined,
    clearedMessageIds: Array.isArray(parsed.emailGateway?.clearedMessageIds)
      ? parsed.emailGateway.clearedMessageIds.slice(-400)
      : undefined,
  };
  const mergedEmailContacts: EmailContact[] = Array.isArray(parsed.emailContacts)
    ? parsed.emailContacts
    : parseRecipientEmails(mergedEmailGateway.defaultRecipients).map((addr, idx) => ({
        id: `CNT-${Date.now().toString().slice(-4)}-${idx + 1}`,
        name: addr.split('@')[0].replace(/[._-]+/g, ' '),
        email: addr.toLowerCase(),
        role: 'Authorized PMO Contact',
        canTriggerActions: true,
        addedAt: todayDate(),
      }));
  const mergedEmailMessages: EmailMessageRecord[] = Array.isArray(parsed.emailMessages)
    ? parsed.emailMessages
    : [];
  const mergedMeetingSessions: MeetingSession[] = Array.isArray(parsed.meetingSessions)
    ? parsed.meetingSessions.map((m) =>
        m.status === 'Joining' || m.status === 'Waiting in Lobby' || m.status === 'Admitted & Recording'
          ? {
              ...m,
              status: m.transcriptSegments?.length > 0 ? 'Completed' : 'Failed',
              endedAt: m.endedAt || todayDate(),
              statusDetail: 'Server restarted while meeting attendance session was active.',
            }
          : m
      )
    : [];
  const mergedAgents = Array.isArray(parsed.agents) ? [...parsed.agents] : [...seed.agents];
  for (const seedAgent of seed.agents) {
    if (!mergedAgents.some((a) => a.id === seedAgent.id)) {
      mergedAgents.push({ ...seedAgent });
    }
  }
  const mergedWorkspaces = Array.isArray(parsed.agentWorkspaces)
    ? [...parsed.agentWorkspaces]
    : [...seed.agentWorkspaces];
  for (const seedWs of seed.agentWorkspaces) {
    if (!mergedWorkspaces.some((w) => w.agentId === seedWs.agentId)) {
      mergedWorkspaces.push({ ...seedWs, records: [...seedWs.records] });
    }
  }
  const mergedOrganizationStructure: ProjectOrgMember[] = Array.isArray(parsed.organizationStructure)
    ? [...parsed.organizationStructure]
    : fallbackId === 'prj-default'
      ? [...(seed.organizationStructure ?? [])]
      : [];
  const mergedTransactionLog: TransactionAuditEntry[] = Array.isArray(parsed.transactionLog)
    ? [...parsed.transactionLog]
    : fallbackId === 'prj-default'
      ? [...(seed.transactionLog ?? [])]
      : [];
  return {
    ...seed,
    ...parsed,
    projectId: (typeof parsed.projectId === 'string' && parsed.projectId.trim()) || fallbackId,
    timeZone: isValidIanaTimeZone(parsed.timeZone) ? parsed.timeZone.trim() : undefined,
    timeZoneMode: parsed.timeZoneMode === 'manual' ? 'manual' : 'auto',
    agents: mergedAgents,
    agentWorkspaces: mergedWorkspaces,
    kbFolders: mergedFolders,
    siteLocations: mergedLocations,
    siteEvidence: mergedEvidence,
    organizationStructure: mergedOrganizationStructure,
    emailGateway: mergedEmailGateway,
    emailContacts: mergedEmailContacts,
    emailMessages: mergedEmailMessages,
    meetingSessions: mergedMeetingSessions,
    transactionLog: mergedTransactionLog,
  };
}

function getSafeProjectId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

function getProjectFilePath(projectId: string): string {
  return path.join(PROJECTS_DIR, `${getSafeProjectId(projectId)}.json`);
}

function buildProjectSummary(
  s: PlatformState,
  id: string,
  prev?: Partial<ProjectSummary>
): ProjectSummary {
  const nowIso = new Date().toISOString();
  return {
    id,
    projectName: s.projectName,
    projectCode: s.projectCode,
    createdAt: prev?.createdAt || nowIso,
    updatedAt: nowIso,
    isBlankWorkspace: prev?.isBlankWorkspace ?? s.kbDocuments.length === 0,
    kbDocCount: s.kbDocuments.length,
    locationCount: s.siteLocations.length,
  };
}

function loadInitialOrPersistedState(): { initialState: PlatformState; registry: ProjectsRegistry } {
  const seed = createInitialPlatformState();
  if (process.env.MAILBOX_FROM_NAME?.trim() && seed.emailGateway) {
    seed.emailGateway.fromName = process.env.MAILBOX_FROM_NAME.trim();
  }
  if (process.env.MAILBOX_DEFAULT_RECIPIENTS?.trim() && seed.emailGateway) {
    seed.emailGateway.defaultRecipients = process.env.MAILBOX_DEFAULT_RECIPIENTS.trim();
    seed.emailContacts = parseRecipientEmails(seed.emailGateway.defaultRecipients).map((addr, idx) => ({
      id: `CNT-${Date.now().toString().slice(-4)}-${idx + 1}`,
      name: addr.split('@')[0].replace(/[._-]+/g, ' '),
      email: addr.toLowerCase(),
      role: 'Authorized PMO Contact',
      canTriggerActions: true,
      addedAt: todayDate(),
    }));
  }
  if (process.env.MAILBOX_POLL_INTERVAL_SEC?.trim() && seed.emailGateway) {
    seed.emailGateway.pollIntervalSeconds = Math.max(
      30,
      Number(process.env.MAILBOX_POLL_INTERVAL_SEC) || 120
    );
  }

  try {
    if (fs.existsSync(PROJECTS_INDEX_FILE)) {
      const regRaw = fs.readFileSync(PROJECTS_INDEX_FILE, 'utf8');
      const regParsed = JSON.parse(regRaw) as Partial<ProjectsRegistry>;
      if (regParsed && typeof regParsed.activeProjectId === 'string' && Array.isArray(regParsed.projects) && regParsed.projects.length > 0) {
        const activeId = getSafeProjectId(regParsed.activeProjectId) || regParsed.projects[0].id;
        const projectFile = getProjectFilePath(activeId);
        if (fs.existsSync(projectFile)) {
          const projRaw = fs.readFileSync(projectFile, 'utf8');
          const projParsed = JSON.parse(projRaw) as Partial<PlatformState>;
          if (projParsed && Array.isArray(projParsed.agents) && Array.isArray(projParsed.agentWorkspaces)) {
            const loadedState = normalizeParsedPlatformState(projParsed, activeId);
            return {
              initialState: loadedState,
              registry: {
                activeProjectId: activeId,
                projects: regParsed.projects,
              },
            };
          }
        }
      }
    }
  } catch (err) {
    console.warn('Failed to load projects registry, checking legacy state.json:', err);
  }

  let initialState = seed;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PlatformState>;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.agents) && Array.isArray(parsed.agentWorkspaces)) {
        initialState = normalizeParsedPlatformState(parsed, parsed.projectId || 'prj-default');
      }
    }
  } catch (err) {
    console.warn('Failed to load persisted PMO state, falling back to seed:', err);
  }

  const activeId = initialState.projectId || 'prj-default';
  initialState.projectId = activeId;
  const summary = buildProjectSummary(initialState, activeId);
  const registry: ProjectsRegistry = {
    activeProjectId: activeId,
    projects: [summary],
  };

  try {
    ensureDataDirs();
    fs.writeFileSync(getProjectFilePath(activeId), JSON.stringify(initialState, null, 2), 'utf8');
    fs.writeFileSync(PROJECTS_INDEX_FILE, JSON.stringify(registry, null, 2), 'utf8');
  } catch (err) {
    console.warn('Failed to initialize projects registry on disk:', err);
  }

  return { initialState, registry };
}

const bootLoaded = loadInitialOrPersistedState();
const state: PlatformState = bootLoaded.initialState;
const projectsRegistry: ProjectsRegistry = bootLoaded.registry;
if (isValidIanaTimeZone(state.timeZone)) {
  setActiveTimeZoneCache(state.timeZone);
}

function persistProjectsRegistryOnly() {
  try {
    ensureDataDirs();
    const tmpIndex = `${PROJECTS_INDEX_FILE}.tmp`;
    fs.writeFileSync(tmpIndex, JSON.stringify(projectsRegistry, null, 2), 'utf8');
    fs.renameSync(tmpIndex, PROJECTS_INDEX_FILE);
  } catch (err) {
    console.warn('Failed to persist projects registry:', err);
  }
}

let localKbMirrorTimer: NodeJS.Timeout | null = null;
let isSyncingLocalKbMirror = false;

function ensureLocalKbMirrorSettings(): LocalKbMirrorSettings {
  if (!state.localKbMirror) {
    state.localKbMirror = {
      serverMirrorEnabled: false,
      folderSubpath: sanitizeMirrorSubpath(state.projectCode || 'PMO-Project-KB', state.projectCode || 'PMO-Project-KB'),
      includeCompanionNotes: true,
      skipDuplicates: true,
      lastSyncedDocCount: 0,
      lastSyncedBinaryCount: 0,
    };
  }
  return state.localKbMirror;
}

function getLocalKbMirrorStatus(): LocalKbMirrorRuntimeStatus {
  const settings = ensureLocalKbMirrorSettings();
  return getServerMirrorRuntimeStatus({
    appRootDir: __dirname,
    state,
    settings,
    syncing: isSyncingLocalKbMirror,
  });
}

function runServerLocalKbMirrorNow() {
  const settings = ensureLocalKbMirrorSettings();
  isSyncingLocalKbMirror = true;
  try {
    const result = syncServerLocalKbMirror({
      appRootDir: __dirname,
      state,
      settings,
      getMedia: getMediaFromStoreOrDisk,
      nowTimestamp,
    });
    persistState({ skipMirror: true });
    return result;
  } catch (err) {
    settings.lastError = err instanceof Error ? err.message : 'Local KB mirror sync failed.';
    persistState({ skipMirror: true });
    throw err;
  } finally {
    isSyncingLocalKbMirror = false;
  }
}

function scheduleServerLocalKbMirror() {
  if (!state.localKbMirror?.serverMirrorEnabled) return;
  if (localKbMirrorTimer) {
    clearTimeout(localKbMirrorTimer);
  }
  localKbMirrorTimer = setTimeout(() => {
    localKbMirrorTimer = null;
    if (!state.localKbMirror?.serverMirrorEnabled || isSyncingLocalKbMirror) return;
    try {
      runServerLocalKbMirrorNow();
    } catch (err) {
      console.warn('Scheduled local KB mirror sync failed:', err);
    }
  }, 900);
}

function persistState(options?: { skipMirror?: boolean }) {
  try {
    ensureDataDirs();
    const activeId = state.projectId || projectsRegistry.activeProjectId || 'prj-default';
    state.projectId = activeId;
    projectsRegistry.activeProjectId = activeId;

    const existingIdx = projectsRegistry.projects.findIndex((p) => p.id === activeId);
    const updatedSummary = buildProjectSummary(
      state,
      activeId,
      existingIdx >= 0 ? projectsRegistry.projects[existingIdx] : undefined
    );
    if (existingIdx >= 0) {
      projectsRegistry.projects[existingIdx] = updatedSummary;
    } else {
      projectsRegistry.projects.unshift(updatedSummary);
    }

    const serializedState = JSON.stringify(state, null, 2);
    const tmpFile = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, serializedState, 'utf8');
    fs.renameSync(tmpFile, STATE_FILE);

    const projFile = getProjectFilePath(activeId);
    const tmpProj = `${projFile}.tmp`;
    fs.writeFileSync(tmpProj, serializedState, 'utf8');
    fs.renameSync(tmpProj, projFile);

    persistProjectsRegistryOnly();
    if (!options?.skipMirror) {
      scheduleServerLocalKbMirror();
    }
  } catch (err) {
    console.warn('Failed to persist PMO state:', err);
  }
}

function replaceActiveStateInPlace(nextState: PlatformState) {
  evidenceVisualMap.clear();
  for (const key of Object.keys(state) as (keyof PlatformState)[]) {
    delete state[key];
  }
  Object.assign(state, nextState);
  if (isValidIanaTimeZone(state.timeZone)) {
    setActiveTimeZoneCache(state.timeZone);
  }
  backfillContentHashesForActiveState();
}

function saveMediaToDisk(id: string, media: StoredMedia) {
  mediaStore.set(id, media);
  try {
    ensureDataDirs();
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
    fs.writeFileSync(path.join(MEDIA_DIR, `${safeId}.bin`), media.buffer);
    fs.writeFileSync(
      path.join(MEDIA_DIR, `${safeId}.meta.json`),
      JSON.stringify({ mimeType: media.mimeType, fileName: media.fileName }),
      'utf8'
    );
  } catch (err) {
    console.warn('Failed to persist media file:', err);
  }
}

function getMediaFromStoreOrDisk(id: string): StoredMedia | undefined {
  const cached = mediaStore.get(id);
  if (cached) return cached;
  try {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
    const binPath = path.join(MEDIA_DIR, `${safeId}.bin`);
    const metaPath = path.join(MEDIA_DIR, `${safeId}.meta.json`);
    if (fs.existsSync(binPath) && fs.existsSync(metaPath)) {
      const buffer = fs.readFileSync(binPath);
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { mimeType?: string; fileName?: string };
      const loaded: StoredMedia = {
        buffer,
        mimeType: meta.mimeType || 'application/octet-stream',
        fileName: meta.fileName,
      };
      mediaStore.set(id, loaded);
      return loaded;
    }
  } catch (err) {
    console.warn('Failed to load media from disk:', err);
  }
  return undefined;
}

function computeBufferSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function resolveMediaHashForUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('/api/media/')) {
    const id = url.replace('/api/media/', '').split('?')[0].replace(/[^a-zA-Z0-9_-]/g, '');
    const media = getMediaFromStoreOrDisk(id);
    if (media && media.buffer.length > 0) {
      return computeBufferSha256(media.buffer);
    }
  }
  if (url.startsWith('/src/assets/images/')) {
    const safeRel = path.normalize(url.slice(1)).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.resolve(__dirname, safeRel);
    if (fullPath.startsWith(path.resolve(__dirname, 'src', 'assets', 'images')) && fs.existsSync(fullPath)) {
      return computeBufferSha256(fs.readFileSync(fullPath));
    }
  }
  return undefined;
}

function backfillContentHashesForActiveState(): void {
  if (!state) return;
  for (const ev of state.siteEvidence || []) {
    if (!ev.contentHash && ev.imageUrl) {
      ev.contentHash = resolveMediaHashForUrl(ev.imageUrl);
    }
  }
  for (const doc of state.kbDocuments || []) {
    if (!doc.contentHash && doc.fileUrl) {
      doc.contentHash = resolveMediaHashForUrl(doc.fileUrl);
    }
  }
}

function findExistingProjectDuplicateByHash(hash: string | undefined): {
  kind: 'evidence' | 'kb';
  id: string;
  kbRef: string;
  title: string;
  area: string;
  folderNumber?: string;
} | null {
  if (!hash) return null;
  backfillContentHashesForActiveState();

  const matchedEv = (state.siteEvidence || []).find(
    (ev) => ev.contentHash && ev.contentHash === hash
  );
  if (matchedEv) {
    return {
      kind: 'evidence',
      id: matchedEv.id,
      kbRef: matchedEv.kbRef,
      title: matchedEv.title,
      area: matchedEv.area,
    };
  }

  const matchedDoc = (state.kbDocuments || []).find(
    (doc) =>
      !doc.isDuplicate &&
      doc.status !== 'Duplicate' &&
      doc.contentHash &&
      doc.contentHash === hash
  );
  if (matchedDoc) {
    return {
      kind: 'kb',
      id: matchedDoc.id,
      kbRef: matchedDoc.id,
      title: matchedDoc.title,
      area: matchedDoc.area,
      folderNumber: matchedDoc.folderNumber,
    };
  }

  return null;
}

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractReadableError(err: unknown): { statusCode: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);

  const safeStatus = (code: number): number => {
    if (code === 502 || code === 503 || code === 504) return 429;
    return code >= 400 && code < 600 ? code : 500;
  };

  // Try parsing nested JSON error payloads returned by @google/genai
  try {
    const jsonStart = raw.indexOf('{');
    if (jsonStart !== -1) {
      const parsed = JSON.parse(raw.slice(jsonStart));
      const code = Number(parsed?.error?.code || parsed?.code || 500);
      const msg = String(parsed?.error?.message || parsed?.message || raw);
      if (code === 503 || parsed?.error?.status === 'UNAVAILABLE') {
        return {
          statusCode: 429,
          message:
            'AI model is temporarily experiencing high demand on the shared free tier. Click Retry, or select a billing-enabled API key in Settings > Secrets.',
        };
      }
      if (code === 429) {
        return {
          statusCode: 429,
          message:
            'Rate limit or quota reached on the current API key. Click Retry in a few seconds, or select a billing-enabled API key in Settings > Secrets.',
        };
      }
      if (code === 400 || code === 403) {
        return { statusCode: code, message: msg };
      }
      return { statusCode: safeStatus(code), message: msg };
    }
  } catch {
    // Fallback to raw inspection
  }

  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.toLowerCase().includes('high demand')) {
    return {
      statusCode: 429,
      message:
        'AI model is temporarily experiencing high demand on the shared free tier. Click Retry, or select a billing-enabled API key in Settings > Secrets.',
    };
  }
  if (raw.includes('GEMINI_API_KEY')) {
    return { statusCode: 400, message: raw };
  }
  return { statusCode: 500, message: raw || 'Unexpected server error.' };
}

function isTransientDemandError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return (
    text.includes('503') ||
    text.includes('429') ||
    text.includes('UNAVAILABLE') ||
    text.includes('RESOURCE_EXHAUSTED') ||
    text.toLowerCase().includes('high demand') ||
    text.toLowerCase().includes('temporarily unavailable')
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'> & { model?: string }
) {
  const { model: preferredModel, ...rest } = params;
  const modelSequence = preferredModel
    ? Array.from(new Set([preferredModel, 'gemini-4-hydrogen']))
    : ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  let lastError: unknown;

  for (const model of modelSequence) {
    const maxAttempts = 2;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const config =
          model === 'gemini-4-hydrogen'
            ? {
                ...(rest.config ?? {}),
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              }
            : rest.config;
        return await ai.models.generateContent({
          ...rest,
          config,
          model,
        });
      } catch (err) {
        lastError = err;
        if (!isTransientDemandError(err)) {
          throw err;
        }
        const backoffMs = 500 * attempt + Math.floor(Math.random() * 250);
        await sleep(backoffMs);
      }
    }
  }

  throw lastError;
}

function parseModelJson(raw: string | undefined): Record<string, unknown> {
  const cleaned = (raw ?? '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned || cleaned.startsWith('<')) {
    throw new Error('Model returned a non-JSON response. Please retry.');
  }
  return JSON.parse(cleaned) as Record<string, unknown>;
}

function nowTimestamp(date: Date = new Date()): string {
  return formatTimestampInTimeZone(date, getActiveTimeZone());
}

function todayDate(date: Date = new Date()): string {
  return formatDateInTimeZone(date, getActiveTimeZone());
}

function addDays(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return formatDateInTimeZone(d, getActiveTimeZone());
}

function pickFolderForCategory(cat: InputCategoryCode, title: string, payload: string): { number: KBFolderNumber; name: string } {
  const text = `${title} ${payload}`.toLowerCase();
  if (text.includes('ncr') || text.includes('defect') || text.includes('non-conformance')) return { number: '17', name: 'NCRs' };
  if (text.includes('claim') || text.includes('eot') || text.includes('extension of time')) return { number: '19', name: 'Claims' };
  if (text.includes('variation') || text.includes('change order') || text.includes('vo-')) return { number: '18', name: 'Change Orders' };
  if (text.includes('rfi') || text.includes('clarification')) return { number: '15', name: 'RFIs' };
  if (text.includes('submittal') || text.includes('material approval')) return { number: '16', name: 'Submittals' };
  if (text.includes('meeting') || text.includes('minutes') || text.includes('transcript')) return { number: '20', name: 'Meeting Minutes' };
  if (text.includes('photo') || text.includes('drone') || text.includes('image')) return { number: '12', name: 'Site Photos' };
  if (text.includes('video')) return { number: '13', name: 'Videos' };

  const map: Record<InputCategoryCode, { number: KBFolderNumber; name: string }> = {
    A: { number: '04', name: 'Construction' },
    B: { number: '03', name: 'Design' },
    C: { number: '07', name: 'Cost' },
    D: { number: '01', name: 'Contract' },
    E: { number: '08', name: 'Schedule' },
    F: { number: '05', name: 'Quality' },
    G: { number: '06', name: 'Safety' },
    H: { number: '04', name: 'Construction' },
    I: { number: '10', name: 'Communications' },
  };
  return map[cat] || { number: '10', name: 'Communications' };
}

function classifyLocalFileToFolder(
  fileName: string,
  relativePath: string,
  mimeType: string,
  overrideFolder?: string
): {
  number: KBFolderNumber;
  name: string;
  inputCategory: InputCategoryCode;
  classification: string;
  linkedAgents: string[];
} {
  const folderByNum = new Map(state.kbFolders.map((f) => [f.number, f.name]));
  const metadataForFolder = (
    num: KBFolderNumber
  ): {
    number: KBFolderNumber;
    name: string;
    inputCategory: InputCategoryCode;
    classification: string;
    linkedAgents: string[];
  } => {
    const name = folderByNum.get(num) ?? 'Communications';
    const metaMap: Record<KBFolderNumber, { cat: InputCategoryCode; cls: string; agents: string[] }> = {
      '01': { cat: 'D', cls: 'Contract Document', agents: ['Contract Agent', 'Commercial Agent', 'PMO Director Agent'] },
      '02': { cat: 'B', cls: 'Engineering Drawing', agents: ['Design Agent', 'BIM Agent', 'Technical Compliance Agent'] },
      '03': { cat: 'B', cls: 'Design Calculation / Spec', agents: ['Design Agent', 'Technical Compliance Agent'] },
      '04': { cat: 'A', cls: 'Construction Record', agents: ['Site Progress Agent', 'Resource Agent', 'Equipment Agent'] },
      '05': { cat: 'F', cls: 'Quality Inspection / ITP', agents: ['Quality Agent', 'Technical Compliance Agent'] },
      '06': { cat: 'G', cls: 'HSE / Safety Record', agents: ['Safety Agent', 'PMO Director Agent'] },
      '07': { cat: 'C', cls: 'Commercial / Cost Record', agents: ['Cost Agent', 'Commercial Agent'] },
      '08': { cat: 'E', cls: 'Planning / Schedule File', agents: ['Schedule Agent', 'Risk Agent', 'PMO Director Agent'] },
      '09': { cat: 'C', cls: 'Risk Register / Assessment', agents: ['Risk Agent', 'PMO Director Agent'] },
      '10': { cat: 'I', cls: 'Stakeholder Communication', agents: ['Communications Agent', 'Contract Agent'] },
      '11': { cat: 'A', cls: 'Lessons Learned Record', agents: ['PMO Director Agent', 'Quality Agent'] },
      '12': { cat: 'A', cls: 'Site Photograph / Survey', agents: ['Site Progress Agent', 'Safety Agent', 'Quality Agent'] },
      '13': { cat: 'A', cls: 'Site Video Capture', agents: ['Site Progress Agent', 'Safety Agent'] },
      '14': { cat: 'A', cls: 'Project Deliverable', agents: ['Scope Agent', 'PMO Director Agent'] },
      '15': { cat: 'B', cls: 'Request for Information (RFI)', agents: ['Design Agent', 'Schedule Agent', 'Contract Agent'] },
      '16': { cat: 'B', cls: 'Technical Submittal', agents: ['Technical Compliance Agent', 'Material Agent'] },
      '17': { cat: 'F', cls: 'Non-Conformance Report (NCR)', agents: ['Quality Agent', 'Cost Agent', 'Risk Agent'] },
      '18': { cat: 'C', cls: 'Change / Variation Order', agents: ['Commercial Agent', 'Cost Agent', 'Scope Agent'] },
      '19': { cat: 'D', cls: 'Contractual Claim / EOT', agents: ['Contract Agent', 'Schedule Agent', 'Risk Agent'] },
      '20': { cat: 'I', cls: 'Meeting Minutes / Transcript', agents: ['Meeting Agent', 'Communications Agent'] },
      '21': { cat: 'A', cls: 'Active Project Base Case', agents: ['Scope Agent', 'Site Progress Agent', 'PMO Director Agent'] },
      '22': { cat: 'A', cls: 'Site Engineer Field Upload', agents: ['Scope Agent', 'Site Progress Agent', 'Safety Agent', 'Quality Agent'] },
    };
    const m = metaMap[num];
    return { number: num, name, inputCategory: m.cat, classification: m.cls, linkedAgents: m.agents };
  };

  if (overrideFolder && folderByNum.has(overrideFolder as KBFolderNumber)) {
    return metadataForFolder(overrideFolder as KBFolderNumber);
  }

  const combined = `${relativePath} ${fileName}`.toLowerCase();
  const folderPrefixMatch = /(?:^|\/)(0[1-9]|1[0-9]|20|21|22)[\s_-]/i.exec(relativePath);
  if (folderPrefixMatch && folderByNum.has(folderPrefixMatch[1] as KBFolderNumber)) {
    return metadataForFolder(folderPrefixMatch[1] as KBFolderNumber);
  }

  if (combined.includes('site engineer') || combined.includes('field upload') || combined.includes('batch')) return metadataForFolder('22');
  if (combined.includes('base case') || combined.includes('base_case') || combined.includes('existing condition')) return metadataForFolder('21');
  if (combined.includes('ncr') || combined.includes('non-conformance') || combined.includes('defect')) return metadataForFolder('17');
  if (combined.includes('claim') || combined.includes('eot') || combined.includes('extension')) return metadataForFolder('19');
  if (combined.includes('variation') || combined.includes('change order') || /\bvo[\s_-]/i.test(combined)) return metadataForFolder('18');
  if (combined.includes('rfi')) return metadataForFolder('15');
  if (combined.includes('submittal') || combined.includes('material approval')) return metadataForFolder('16');
  if (combined.includes('meeting') || combined.includes('minutes') || combined.includes('mom')) return metadataForFolder('20');
  if (combined.includes('lesson')) return metadataForFolder('11');
  if (combined.includes('contract') || combined.includes('amendment') || combined.includes('notice')) return metadataForFolder('01');
  if (combined.includes('drawing') || combined.includes('ifc') || combined.includes('shop') || /\.(dwg|dxf|rvt)$/i.test(fileName)) return metadataForFolder('02');
  if (combined.includes('design') || combined.includes('spec') || combined.includes('calc') || combined.includes('bim')) return metadataForFolder('03');
  if (combined.includes('quality') || combined.includes('itp') || combined.includes('punch') || combined.includes('test')) return metadataForFolder('05');
  if (combined.includes('safety') || combined.includes('ptw') || combined.includes('hse') || combined.includes('incident') || combined.includes('toolbox')) return metadataForFolder('06');
  if (combined.includes('cost') || combined.includes('boq') || combined.includes('budget') || combined.includes('invoice') || combined.includes('payment')) return metadataForFolder('07');
  if (combined.includes('schedule') || combined.includes('p6') || combined.includes('primavera') || combined.includes('lookahead') || /\.(xer|mpp)$/i.test(fileName)) return metadataForFolder('08');
  if (combined.includes('risk') || combined.includes('register')) return metadataForFolder('09');
  if (combined.includes('deliverable')) return metadataForFolder('14');
  if (mimeType.startsWith('image/') || combined.includes('photo') || combined.includes('drone')) return metadataForFolder('12');
  if (mimeType.startsWith('video/') || combined.includes('video')) return metadataForFolder('13');
  if (combined.includes('letter') || combined.includes('email') || combined.includes('comm') || /\.(eml|msg)$/i.test(fileName)) return metadataForFolder('10');

  return metadataForFolder('04');
}

function isTextPreviewable(mimeType: string, fileName: string): boolean {
  if (mimeType.startsWith('text/')) return true;
  if (mimeType === 'application/json' || mimeType === 'application/xml') return true;
  return /\.(txt|md|csv|json|xml|log|eml|yaml|yml)$/i.test(fileName);
}

function normalizeLayer(raw: string): AgentLayerName {
  const valid: AgentLayerName[] = [
    'Executive Layer',
    'Project Controls Layer',
    'Engineering Layer',
    'Construction Layer',
    'Governance Layer',
    'Stakeholder Layer',
  ];
  const found = valid.find((v) => v.toLowerCase() === raw.toLowerCase());
  return found ?? 'Project Controls Layer';
}

function normalizeSeverity(raw: string): 'Nominal' | 'Warning' | 'Critical' {
  if (raw === 'Critical' || raw === 'Warning' || raw === 'Nominal') return raw;
  return 'Warning';
}

function normalizeRegisterName(
  raw: string
): 'Risk Register' | 'Delay & EOT Register' | 'Cost & VO Register' | 'Quality NCR Register' | 'Safety Action Register' {
  const valid = [
    'Risk Register',
    'Delay & EOT Register',
    'Cost & VO Register',
    'Quality NCR Register',
    'Safety Action Register',
  ] as const;
  const match = valid.find((v) => v.toLowerCase() === raw.toLowerCase());
  return match ?? 'Risk Register';
}

function syncRegisterUpdateToAgentWorkspace(reg: RegisterUpdate, area: string, contractor: string) {
  const targetAgentMap: Record<RegisterUpdate['registerName'], string[]> = {
    'Risk Register': ['agt-risk'],
    'Delay & EOT Register': ['agt-schedule', 'agt-contract'],
    'Cost & VO Register': ['agt-cost', 'agt-commercial'],
    'Quality NCR Register': ['agt-quality'],
    'Safety Action Register': ['agt-safety'],
  };

  const agentIds = targetAgentMap[reg.registerName] ?? ['agt-risk'];
  for (const agentId of agentIds) {
    const ws = state.agentWorkspaces.find((w) => w.agentId === agentId);
    if (!ws) continue;
    const entry: AgentWorkspaceRecord = {
      id: `WSP-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
      code: reg.recordCode,
      title: reg.changeSummary,
      category: reg.registerName,
      areaOrRef: area,
      metricOrImpact: reg.impactQuantification,
      owner: contractor,
      date: todayDate(),
      status: reg.registerName === 'Safety Action Register' || reg.registerName === 'Risk Register' ? 'Critical' : 'Warning',
    };
    ws.records.unshift(entry);
  }
}

const AGENT_CODE_PREFIX: Record<string, string> = {
  'agt-director': 'ESC',
  'agt-scope': 'WBS',
  'agt-schedule': 'SCH',
  'agt-cost': 'CC',
  'agt-risk': 'RSK',
  'agt-design': 'DSN',
  'agt-bim': 'BIM',
  'agt-compliance': 'CMP',
  'agt-progress': 'PRG',
  'agt-material': 'MAT',
  'agt-equipment': 'EQP',
  'agt-resource': 'RES',
  'agt-quality': 'NCR',
  'agt-safety': 'SAF',
  'agt-contract': 'CNT',
  'agt-commercial': 'COM',
  'agt-comms': 'CMM',
  'agt-meeting': 'MOM',
  'agt-config': 'CFG',
};

function resolveRequestActor(req: express.Request, fallback = 'PMO Reviewer'): string {
  const fromBody = typeof req.body?.actor === 'string' ? req.body.actor.trim().slice(0, 80) : '';
  if (fromBody) return fromBody;
  const rawHeader = req.headers['x-pmo-actor'];
  const fromHeader = typeof rawHeader === 'string' ? rawHeader.trim().slice(0, 80) : '';
  return fromHeader || fallback;
}

function recordTransaction(params: {
  actor: string;
  actorType?: TransactionAuditEntry['actorType'];
  category: TransactionCategory;
  action: string;
  targetType: string;
  targetId: string;
  targetTitle: string;
  decision?: string;
  details: string;
  mirrorToConfigWorkspace?: boolean;
}): TransactionAuditEntry {
  if (!Array.isArray(state.transactionLog)) {
    state.transactionLog = [];
  }
  const seq = state.transactionLog.length + 1;
  const entry: TransactionAuditEntry = {
    id: `TXN-${String(seq).padStart(4, '0')}-${Math.floor(10 + Math.random() * 89)}`,
    timestamp: nowTimestamp(),
    actor: (params.actor || 'System').slice(0, 80),
    actorType: params.actorType ?? 'User',
    category: params.category,
    action: params.action.slice(0, 100),
    targetType: params.targetType.slice(0, 60),
    targetId: params.targetId.slice(0, 80),
    targetTitle: params.targetTitle.slice(0, 140),
    decision: params.decision ? params.decision.slice(0, 60) : undefined,
    details: params.details.slice(0, 320),
  };
  state.transactionLog.unshift(entry);
  if (state.transactionLog.length > 600) {
    state.transactionLog.length = 600;
  }

  if (params.mirrorToConfigWorkspace !== false) {
    const cfgWs = state.agentWorkspaces.find((w) => w.agentId === 'agt-config');
    const cfgAgent = state.agents.find((a) => a.id === 'agt-config');
    if (cfgWs) {
      const wsStatus: AgentWorkspaceRecord['status'] =
        params.category === 'Rejection'
          ? 'Warning'
          : params.category === 'Approval'
            ? 'Nominal'
            : params.decision && /out of control|critical/i.test(params.decision)
              ? 'Critical'
              : 'Active';
      cfgWs.records.unshift({
        id: `CFG-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
        code: entry.id,
        title: `${entry.action}: ${entry.targetTitle}`.slice(0, 180),
        category: entry.category,
        areaOrRef: `${entry.targetType} · ${entry.targetId}`.slice(0, 80),
        metricOrImpact: (entry.decision || entry.details).slice(0, 80),
        owner: entry.actor,
        date: todayDate(),
        status: wsStatus,
      });
      if (cfgWs.records.length > 150) {
        cfgWs.records.length = 150;
      }
    }
    if (cfgAgent) {
      cfgAgent.actionsIssued += 1;
      cfgAgent.currentFocus = `${entry.action} by ${entry.actor} (${entry.targetId})`.slice(0, 110);
    }
  }
  return entry;
}

const AGENT_TO_GOVERNANCE_REGISTER: Record<string, RegisterUpdate['registerName']> = {
  'agt-risk': 'Risk Register',
  'agt-schedule': 'Delay & EOT Register',
  'agt-contract': 'Delay & EOT Register',
  'agt-cost': 'Cost & VO Register',
  'agt-commercial': 'Cost & VO Register',
  'agt-quality': 'Quality NCR Register',
  'agt-safety': 'Safety Action Register',
};

function generateNextWorkspaceCode(agentId: string): string {
  const prefix = AGENT_CODE_PREFIX[agentId] ?? 'REC';
  const ws = state.agentWorkspaces.find((w) => w.agentId === agentId);
  const existingCodes = new Set(
    [
      ...(ws?.records.map((r) => r.code.toUpperCase()) ?? []),
      ...state.registerUpdates.map((r) => r.recordCode.toUpperCase()),
    ].filter((c) => c.startsWith(`${prefix}-`))
  );

  let maxNum = 0;
  for (const c of existingCodes) {
    const match = /(\d+)$/.exec(c);
    if (match) {
      const n = parseInt(match[1], 10);
      if (!Number.isNaN(n) && n > maxNum && n < 9000) {
        maxNum = n;
      }
    }
  }

  let nextNum = Math.max(maxNum + 1, 100);
  if (prefix === 'RSK') nextNum = Math.max(maxNum + 1, 90);
  if (prefix === 'SAF') nextNum = Math.max(maxNum + 1, 205);
  if (prefix === 'NCR') nextNum = Math.max(maxNum + 1, 93);

  let candidate = `${prefix}-${String(nextNum).padStart(3, '0')}`;
  while (existingCodes.has(candidate.toUpperCase())) {
    nextNum += 1;
    candidate = `${prefix}-${String(nextNum).padStart(3, '0')}`;
  }
  return candidate;
}

function syncWorkspaceRecordToRegisterUpdate(
  agentId: string,
  agentName: string,
  record: AgentWorkspaceRecord
): RegisterUpdate | null {
  const regName = AGENT_TO_GOVERNANCE_REGISTER[agentId];
  if (!regName) return null;

  const existing = state.registerUpdates.find(
    (r) => r.registerName === regName && r.recordCode.toLowerCase() === record.code.toLowerCase()
  );
  if (existing) {
    existing.changeSummary = `${record.title} (${record.areaOrRef})`;
    existing.impactQuantification = `${record.metricOrImpact} · ${record.status}`;
    existing.timestamp = nowTimestamp();
    return existing;
  }

  const regUpdate: RegisterUpdate = {
    id: `REG-${901 + state.registerUpdates.length + 1}`,
    registerName: regName,
    recordCode: record.code,
    changeSummary: `${record.title} (${record.areaOrRef})`,
    impactQuantification: record.metricOrImpact,
    updatedByAgent: agentName,
    timestamp: nowTimestamp(),
    approvalState: 'Auto-Logged',
  };
  state.registerUpdates.unshift(regUpdate);
  return regUpdate;
}

function normalizeWorkspaceStatus(raw: string | undefined): AgentWorkspaceRecord['status'] {
  const validStatuses = ['Open', 'Active', 'Critical', 'Warning', 'Nominal', 'Closed'] as const;
  const trimmed = (raw ?? '').trim();
  const match = validStatuses.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  return match ?? 'Open';
}

function addAgentWorkspaceRecord(params: {
  agentId: string;
  code?: string;
  title: string;
  category?: string;
  areaOrRef?: string;
  metricOrImpact?: string;
  owner?: string;
  status?: string;
}): {
  record: AgentWorkspaceRecord;
  workspaceTitle: string;
  registerLabel: string;
  agentName: string;
  registerUpdate: RegisterUpdate | null;
} {
  const ws = state.agentWorkspaces.find((w) => w.agentId === params.agentId);
  if (!ws) {
    throw new Error(`Agent workspace "${params.agentId}" not found.`);
  }
  const agt = state.agents.find((a) => a.id === params.agentId);
  const agentName = agt?.name ?? 'PMO Agent';

  const code = params.code?.trim().slice(0, 40) || generateNextWorkspaceCode(params.agentId);
  const title = params.title.trim().slice(0, 180);
  const category = params.category?.trim().slice(0, 80) || agt?.monitors[0] || 'General';
  const areaOrRef = params.areaOrRef?.trim().slice(0, 80) || 'Project-Wide';
  const metricOrImpact = params.metricOrImpact?.trim().slice(0, 80) || 'Under Assessment';
  const owner = params.owner?.trim().slice(0, 80) || 'PMO Team';
  const status = normalizeWorkspaceStatus(params.status);

  const newRecord: AgentWorkspaceRecord = {
    id: `WSP-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
    code,
    title,
    category,
    areaOrRef,
    metricOrImpact,
    owner,
    date: todayDate(),
    status,
  };
  ws.records.unshift(newRecord);

  if (agt) {
    agt.actionsIssued += 1;
    if (status === 'Critical' || status === 'Warning') {
      agt.anomaliesDetected += 1;
    }
    agt.currentFocus = title.slice(0, 110);
  }

  const registerUpdate = syncWorkspaceRecordToRegisterUpdate(params.agentId, agentName, newRecord);

  return {
    record: newRecord,
    workspaceTitle: ws.workspaceTitle,
    registerLabel: ws.registerLabel,
    agentName,
    registerUpdate,
  };
}

function updateAgentWorkspaceRecord(params: {
  agentId: string;
  codeOrId: string;
  title?: string;
  category?: string;
  areaOrRef?: string;
  metricOrImpact?: string;
  owner?: string;
  status?: string;
}) {
  const ws = state.agentWorkspaces.find((w) => w.agentId === params.agentId);
  if (!ws) {
    throw new Error(`Agent workspace "${params.agentId}" not found.`);
  }
  const needle = params.codeOrId.trim().toLowerCase();
  const record = ws.records.find(
    (r) => r.code.toLowerCase() === needle || r.id.toLowerCase() === needle || r.title.toLowerCase().includes(needle)
  );
  if (!record) {
    throw new Error(`Record "${params.codeOrId}" not found in ${ws.registerLabel}.`);
  }

  if (params.title?.trim()) record.title = params.title.trim().slice(0, 180);
  if (params.category?.trim()) record.category = params.category.trim().slice(0, 80);
  if (params.areaOrRef?.trim()) record.areaOrRef = params.areaOrRef.trim().slice(0, 80);
  if (params.metricOrImpact?.trim()) record.metricOrImpact = params.metricOrImpact.trim().slice(0, 80);
  if (params.owner?.trim()) record.owner = params.owner.trim().slice(0, 80);
  if (params.status?.trim()) record.status = normalizeWorkspaceStatus(params.status);
  record.date = todayDate();

  const agt = state.agents.find((a) => a.id === params.agentId);
  const agentName = agt?.name ?? 'PMO Agent';
  if (agt) {
    agt.actionsIssued += 1;
    agt.currentFocus = `Updated ${record.code}: ${record.title}`.slice(0, 110);
  }

  const regUpdate = syncWorkspaceRecordToRegisterUpdate(params.agentId, agentName, record);
  return {
    record,
    registerLabel: ws.registerLabel,
    agentName,
    registerUpdate: regUpdate,
  };
}

const CHAT_TOOLS: FunctionDeclaration[] = [
  {
    name: 'add_workspace_record',
    description:
      'Add a new entry directly into any PMO agent workspace register (e.g. Risk Register, Safety Log, Schedule & Float Log, Cost Control Ledger, Quality NCR Register, Contract & Claims Log, Commercial Ledger, BIM Clash Register, Design Review Log, Compliance Matrix, Site Progress Log, Material Log, Equipment Log, Resource Log, Scope Register, Communications Log, Meeting Action Log, PMO Escalation Register). Also mirrors Risk, Schedule/Contract, Cost/Commercial, Quality, and Safety entries to PMO Control Registers.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        agentId: {
          type: Type.STRING,
          description:
            'Target agent ID (defaults to active agent if omitted). Valid IDs: agt-director, agt-scope, agt-schedule, agt-cost, agt-risk, agt-design, agt-bim, agt-compliance, agt-progress, agt-material, agt-equipment, agt-resource, agt-quality, agt-safety, agt-contract, agt-commercial, agt-comms, agt-meeting, agt-config.',
        },
        code: {
          type: Type.STRING,
          description: 'Optional record code (e.g. RSK-090, SAF-205, NCR-093). Leave empty to auto-generate the next sequential domain ID.',
        },
        title: {
          type: Type.STRING,
          description: 'Clear, specific title/description of the risk, safety finding, delay, cost item, NCR, clash, or action.',
        },
        category: {
          type: Type.STRING,
          description: 'Domain category, hazard type, clause, discipline, or workstream.',
        },
        areaOrRef: {
          type: Type.STRING,
          description: 'Affected site zone, milestone, drawing, package, or reference.',
        },
        metricOrImpact: {
          type: Type.STRING,
          description: 'Quantified probability/exposure, schedule float/slip, dollar impact, or metric.',
        },
        owner: {
          type: Type.STRING,
          description: 'Responsible owner, contractor, or lead.',
        },
        status: {
          type: Type.STRING,
          description: 'One of: Open, Active, Critical, Warning, Nominal, Closed.',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_workspace_record',
    description:
      'Update or close an existing record in an agent workspace register (e.g. close a risk, update probability/exposure, mark an NCR resolved, update schedule float).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        agentId: {
          type: Type.STRING,
          description: 'Target agent ID containing the record (defaults to active agent).',
        },
        codeOrId: {
          type: Type.STRING,
          description: 'Exact record code (e.g. RSK-089, SAF-204, NCR-092) or partial title.',
        },
        status: {
          type: Type.STRING,
          description: 'New status: Open, Active, Critical, Warning, Nominal, or Closed.',
        },
        metricOrImpact: {
          type: Type.STRING,
          description: 'Updated probability, cost exposure, float, or mitigation metric.',
        },
        title: {
          type: Type.STRING,
          description: 'Updated title or description if changed.',
        },
        areaOrRef: {
          type: Type.STRING,
          description: 'Updated zone or reference.',
        },
        owner: {
          type: Type.STRING,
          description: 'Updated responsible owner.',
        },
      },
      required: ['codeOrId'],
    },
  },
  {
    name: 'create_pmo_task',
    description: 'Create an actionable follow-up task in the PMO Control Hub assigned to a contractor, lead, or team.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Specific action task title.' },
        assignedTo: { type: Type.STRING, description: 'Assignee name, contractor, or role.' },
        priority: { type: Type.STRING, description: 'Critical, High, or Standard.' },
        dueDays: { type: Type.INTEGER, description: 'Number of days until due date (e.g. 1, 3, 7).' },
        agentId: { type: Type.STRING, description: 'Issuing agent ID (defaults to active agent).' },
      },
      required: ['title', 'assignedTo'],
    },
  },
  {
    name: 'update_pmo_task',
    description: 'Update the status (Open, In Progress, or Resolved) of an existing PMO Control task.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskIdOrTitle: { type: Type.STRING, description: 'Task ID (e.g. TSK-1041) or title keyword.' },
        status: { type: Type.STRING, description: 'Open, In Progress, or Resolved.' },
      },
      required: ['taskIdOrTitle', 'status'],
    },
  },
  {
    name: 'issue_clarification_request',
    description: 'Issue a formal Contractual Clarification or RFI to a contractor, consultant, or vendor.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetParty: { type: Type.STRING, description: 'Recipient party (e.g. Vanguard MEP Systems, Apex Civil & Structural).' },
        question: { type: Type.STRING, description: 'Specific engineering, contractual, or commercial clarification question.' },
        contractClauseRef: { type: Type.STRING, description: 'Relevant contract clause or spec reference.' },
        dueDays: { type: Type.INTEGER, description: 'Response turnaround in days.' },
        agentId: { type: Type.STRING, description: 'Issuing agent ID (defaults to active agent).' },
      },
      required: ['targetParty', 'question'],
    },
  },
  {
    name: 'dispatch_alert',
    description: 'Dispatch an executive notification or site alert into the PMO Control Hub alerts feed.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        recipient: { type: Type.STRING, description: 'Target recipient or distribution group.' },
        channel: { type: Type.STRING, description: 'Notification channel (e.g. Executive Brief + Email, Site HSE Alert).' },
        subject: { type: Type.STRING, description: 'Concise alert subject.' },
        summary: { type: Type.STRING, description: 'Detailed alert body and required action.' },
        severity: { type: Type.STRING, description: 'Critical, Warning, or Info.' },
        agentId: { type: Type.STRING, description: 'Issuing agent ID (defaults to active agent).' },
      },
      required: ['recipient', 'subject', 'summary'],
    },
  },
  {
    name: 'log_kb_entry',
    description: 'File a structured record, decision log, or meeting minutes summary directly into one of the 20 Knowledge Base folders.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        folderNumber: {
          type: Type.STRING,
          description: 'Two-digit KB folder number from 01 to 22 (e.g. 09 for Risk, 06 for Safety, 20 for Meeting Minutes, 21 for Scope Base Case, 22 for Site Engineer Uploads).',
        },
        title: { type: Type.STRING, description: 'Document or record title.' },
        classification: { type: Type.STRING, description: 'Document classification label.' },
        discipline: { type: Type.STRING, description: 'Engineering/PMO discipline.' },
        contractor: { type: Type.STRING, description: 'Related contractor or PMO.' },
        area: { type: Type.STRING, description: 'Affected site zone or Project-Wide.' },
        excerpt: { type: Type.STRING, description: 'Concise summary of the filed record or decision.' },
        status: { type: Type.STRING, description: 'Approved, Under Review, Flagged, Issued, or Open.' },
        agentId: { type: Type.STRING, description: 'Filing agent ID (defaults to active agent).' },
      },
      required: ['title', 'excerpt'],
    },
  },
  {
    name: 'set_agent_autonomy',
    description: 'Switch an AI PMO agent between Autonomous and Supervised mode.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        agentId: { type: Type.STRING, description: 'Target agent ID (defaults to active agent).' },
        autonomyMode: { type: Type.STRING, description: 'Autonomous or Supervised.' },
      },
      required: ['autonomyMode'],
    },
  },
  {
    name: 'generate_executive_report',
    description: 'Synthesize and publish a new live PMO Executive Report (Daily, Weekly, Monthly, or Real-Time cadence) from current project governance state.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        cadence: {
          type: Type.STRING,
          description: 'One of: Daily, Weekly, Monthly, Real-Time.',
        },
        agentId: { type: Type.STRING, description: 'Requesting agent ID (defaults to active agent).' },
      },
      required: ['cadence'],
    },
  },
  {
    name: 'send_pmo_email',
    description:
      'Send an outbound email from the project standalone SMTP mailbox ONLY to authorized Contacts Directory members. Only invoke when explicitly instructed to send an email.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        to: {
          type: Type.STRING,
          description: 'Comma-separated recipient email address(es) from the authorized Contacts Directory. Leave blank to use default directory recipients.',
        },
        subject: { type: Type.STRING, description: 'Email subject line.' },
        body: { type: Type.STRING, description: 'Plain-text email message body.' },
        agentId: { type: Type.STRING, description: 'Sending agent ID (defaults to active agent).' },
      },
      required: ['subject', 'body'],
    },
  },
  {
    name: 'schedule_or_join_meeting',
    description:
      'Dispatch or schedule the self-hosted headless browser bot (Option 1) to attend an online meeting URL (Zoom, Microsoft Teams, Google Meet, Webex, Jitsi).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        joinUrl: { type: Type.STRING, description: 'HTTPS online meeting URL.' },
        title: { type: Type.STRING, description: 'Meeting title or agenda.' },
        scheduledStart: {
          type: Type.STRING,
          description: 'Optional ISO timestamp for future start; leave empty to join immediately.',
        },
        agentId: { type: Type.STRING, description: 'Agent ID triggering attendance.' },
      },
      required: ['joinUrl'],
    },
  },
  {
    name: 'query_transaction_audit_log',
    description:
      'Query the Configuration Agent immutable Transaction Audit Log and KB/Register approval history to answer who approved or rejected items, when approvals/rejections occurred, who uploaded files, or when site progress was collected.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: {
          type: Type.STRING,
          description:
            'Optional category filter: Approval, Rejection, Document Upload, Progress Collection, AI Evaluation, Governance Action, Project Config, Email Dispatch, Meeting Action.',
        },
        actor: {
          type: Type.STRING,
          description: 'Optional user/reviewer or agent name filter.',
        },
        query: {
          type: Type.STRING,
          description: 'Optional keyword, document ID (e.g. KB-02-4012), register code, or decision search term.',
        },
        limit: {
          type: Type.INTEGER,
          description: 'Max entries to return (default 20, max 50).',
        },
      },
    },
  },
];

function resolveAgentOrFallback(rawAgentId: unknown, fallbackAgentId: string) {
  const id = typeof rawAgentId === 'string' && rawAgentId.trim() ? rawAgentId.trim() : fallbackAgentId;
  return state.agents.find((a) => a.id === id) ?? state.agents.find((a) => a.id === fallbackAgentId) ?? state.agents[0];
}

async function generateExecutiveReportCore(cadence: ReportCadence): Promise<ExecutiveReport> {
  const ai = getGeminiClient();

  const prompt = `Generate a crisp, authoritative ${cadence} PMO Executive Report for "${state.projectName}" (${state.projectCode}) based on the LIVE governance state below:
Open Tasks: ${state.tasks.filter((t) => t.status !== 'Resolved').length} (${state.tasks.slice(0, 4).map((t) => `${t.id}: ${t.title} [${t.priority}]`).join('; ')})
Active Alerts: ${state.notifications.filter((n) => !n.acknowledged).length} unacknowledged (${state.notifications.slice(0, 3).map((n) => n.subject).join('; ')})
Baselines: ${state.baselines.map((b) => `${b.domain}: ${b.currentActual} (${b.varianceText})`).join(' | ')}
Recent Register Updates: ${state.registerUpdates.slice(0, 4).map((r) => `${r.registerName} ${r.recordCode}: ${r.impactQuantification}`).join(' | ')}

Produce JSON with reportType, title, headlineStatus ("Nominal" | "Watch" | "Action Required"), summary, 4 metrics (label, value, delta), and 3-4 concrete highlights.`;

  const response = await generateContentWithRetry(ai, {
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          reportType: { type: Type.STRING },
          title: { type: Type.STRING },
          headlineStatus: { type: Type.STRING },
          summary: { type: Type.STRING },
          metrics: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                label: { type: Type.STRING },
                value: { type: Type.STRING },
                delta: { type: Type.STRING },
              },
              required: ['label', 'value', 'delta'],
            },
          },
          highlights: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['reportType', 'title', 'headlineStatus', 'summary', 'metrics', 'highlights'],
      },
    },
  });

  const parsed = parseModelJson(response.text);
  const status =
    parsed.headlineStatus === 'Nominal' ||
    parsed.headlineStatus === 'Watch' ||
    parsed.headlineStatus === 'Action Required'
      ? parsed.headlineStatus
      : 'Watch';

  const newReport: ExecutiveReport = {
    id: `RPT-LIVE-${Date.now().toString().slice(-5)}`,
    cadence,
    reportType: String(parsed.reportType || `${cadence} Autonomous PMO Brief`),
    title: String(parsed.title || `${cadence} Executive Report — ${todayDate()}`),
    generatedAt: nowTimestamp(),
    generatedBy: 'PMO Director Agent (Live Synthesis)',
    headlineStatus: status,
    summary: String(parsed.summary || ''),
    metrics: Array.isArray(parsed.metrics) ? parsed.metrics.slice(0, 4) : [],
    highlights: Array.isArray(parsed.highlights) ? parsed.highlights.map(String) : [],
  };

  state.reports.unshift(newReport);
  return newReport;
}

async function executeChatTool(
  name: string,
  args: Record<string, unknown>,
  defaultAgentId: string,
  chatActor = 'PMO Chatbot User'
): Promise<{ result: Record<string, unknown>; action: ChatExecutedAction; didMutate?: boolean }> {
  if (name === 'query_transaction_audit_log') {
    const categoryFilter = typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';
    const actorFilter = typeof args.actor === 'string' ? args.actor.trim().toLowerCase() : '';
    const queryFilter = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    const limit = Math.min(50, Math.max(1, Number(args.limit || 25) || 25));

    const allTxns = Array.isArray(state.transactionLog) ? state.transactionLog : [];
    const matchedTxns = allTxns
      .filter((t) => {
        if (categoryFilter && t.category.toLowerCase() !== categoryFilter) return false;
        if (actorFilter && !t.actor.toLowerCase().includes(actorFilter)) return false;
        if (queryFilter) {
          const hay = `${t.id} ${t.action} ${t.targetType} ${t.targetId} ${t.targetTitle} ${t.decision || ''} ${t.details} ${t.actor}`.toLowerCase();
          if (!hay.includes(queryFilter)) return false;
        }
        return true;
      })
      .slice(0, limit);

    const kbApprovals = state.kbDocuments
      .filter((d) => d.approvedBy || d.rejectedBy || d.status === 'Approved' || d.status === 'Rejected')
      .slice(0, 20)
      .map((d) => ({
        id: d.id,
        title: d.title,
        folder: `${d.folderNumber} ${d.folderName}`,
        status: d.status,
        approvedBy: d.approvedBy,
        approvedAt: d.approvedAt,
        rejectedBy: d.rejectedBy,
        rejectedAt: d.rejectedAt,
        reviewNote: d.reviewNote,
      }));

    const registerReviews = state.registerUpdates
      .filter((r) => r.reviewedBy || r.approvalState === 'Approved' || r.approvalState === 'Rejected' || r.approvalState === 'PMO Verified')
      .slice(0, 20)
      .map((r) => ({
        id: r.id,
        recordCode: r.recordCode,
        registerName: r.registerName,
        approvalState: r.approvalState,
        reviewedBy: r.reviewedBy,
        reviewedAt: r.reviewedAt,
        reviewNote: r.reviewNote,
      }));

    return {
      didMutate: false,
      result: {
        success: true,
        totalLoggedTransactions: allTxns.length,
        matchedCount: matchedTxns.length,
        transactions: matchedTxns,
        kbDocumentDecisions: kbApprovals,
        registerDecisions: registerReviews,
      },
      action: {
        tool: 'query_transaction_audit_log',
        summary: `Queried Configuration Agent audit ledger (${matchedTxns.length} matching records)`,
        agentId: 'agt-config',
        agentName: 'Configuration Agent',
        targetSection: 'agents',
      },
    };
  }

  if (name === 'add_workspace_record') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const title = String(args.title ?? '').trim();
    if (!title) {
      throw new Error('Cannot add workspace record without a title.');
    }
    const created = addAgentWorkspaceRecord({
      agentId: targetAgent.id,
      code: typeof args.code === 'string' ? args.code : undefined,
      title,
      category: typeof args.category === 'string' ? args.category : undefined,
      areaOrRef: typeof args.areaOrRef === 'string' ? args.areaOrRef : undefined,
      metricOrImpact: typeof args.metricOrImpact === 'string' ? args.metricOrImpact : undefined,
      owner: typeof args.owner === 'string' ? args.owner : undefined,
      status: typeof args.status === 'string' ? args.status : 'Open',
    });

    recordTransaction({
      actor: `${chatActor} via ${created.agentName}`,
      actorType: 'AI Agent',
      category: 'Governance Action',
      action: 'Add Workspace Record',
      targetType: created.registerLabel,
      targetId: created.record.code,
      targetTitle: created.record.title,
      decision: created.record.status,
      details: `Added via PMO Chatbot into ${created.registerLabel}.`,
    });

    return {
      didMutate: true,
      result: {
        success: true,
        agentId: targetAgent.id,
        agentName: created.agentName,
        registerLabel: created.registerLabel,
        record: created.record,
        syncedToGovernanceRegister: created.registerUpdate?.registerName ?? null,
      },
      action: {
        tool: 'add_workspace_record',
        summary: `Added ${created.record.code} to ${created.registerLabel}${created.registerUpdate ? ` & ${created.registerUpdate.registerName}` : ''}`,
        agentId: targetAgent.id,
        agentName: created.agentName,
        recordCode: created.record.code,
        targetSection: 'agents',
      },
    };
  }

  if (name === 'update_workspace_record') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const codeOrId = String(args.codeOrId ?? '').trim();
    const updated = updateAgentWorkspaceRecord({
      agentId: targetAgent.id,
      codeOrId,
      title: typeof args.title === 'string' ? args.title : undefined,
      category: typeof args.category === 'string' ? args.category : undefined,
      areaOrRef: typeof args.areaOrRef === 'string' ? args.areaOrRef : undefined,
      metricOrImpact: typeof args.metricOrImpact === 'string' ? args.metricOrImpact : undefined,
      owner: typeof args.owner === 'string' ? args.owner : undefined,
      status: typeof args.status === 'string' ? args.status : undefined,
    });

    return {
      result: {
        success: true,
        agentId: targetAgent.id,
        agentName: updated.agentName,
        registerLabel: updated.registerLabel,
        record: updated.record,
      },
      action: {
        tool: 'update_workspace_record',
        summary: `Updated ${updated.record.code} (${updated.record.status}) in ${updated.registerLabel}`,
        agentId: targetAgent.id,
        agentName: updated.agentName,
        recordCode: updated.record.code,
        targetSection: 'agents',
      },
    };
  }

  if (name === 'create_pmo_task') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const title = String(args.title ?? '').trim() || 'PMO Follow-Up Action';
    const assignedTo = String(args.assignedTo ?? '').trim() || 'PMO Team';
    const rawPri = String(args.priority ?? 'High');
    const priority: AutonomousTask['priority'] =
      rawPri === 'Critical' || rawPri === 'High' || rawPri === 'Standard' ? rawPri : 'High';
    const dueDays = typeof args.dueDays === 'number' && args.dueDays > 0 ? args.dueDays : 3;
    const id = `TSK-${1041 + state.tasks.length + 1}`;
    const task: AutonomousTask = {
      id,
      title: title.slice(0, 180),
      assignedTo: assignedTo.slice(0, 100),
      createdByAgent: targetAgent.name,
      priority,
      dueDate: addDays(dueDays),
      status: 'Open',
      sourceEventId: 'CHAT-ACTION',
    };
    state.tasks.unshift(task);
    targetAgent.actionsIssued += 1;
    targetAgent.currentFocus = `Issued task ${id}: ${task.title}`.slice(0, 110);

    return {
      result: { success: true, task },
      action: {
        tool: 'create_pmo_task',
        summary: `Created task ${id} assigned to ${task.assignedTo}`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: id,
        targetSection: 'control',
      },
    };
  }

  if (name === 'update_pmo_task') {
    const needle = String(args.taskIdOrTitle ?? '').trim().toLowerCase();
    const task = state.tasks.find(
      (t) => t.id.toLowerCase() === needle || t.title.toLowerCase().includes(needle)
    );
    if (!task) {
      throw new Error(`Task "${args.taskIdOrTitle}" not found.`);
    }
    const rawStatus = String(args.status ?? 'Resolved');
    const nextStatus: AutonomousTask['status'] =
      rawStatus === 'Open' || rawStatus === 'In Progress' || rawStatus === 'Resolved' ? rawStatus : 'Resolved';
    task.status = nextStatus;

    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    return {
      result: { success: true, task },
      action: {
        tool: 'update_pmo_task',
        summary: `Updated task ${task.id} to ${task.status}`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: task.id,
        targetSection: 'control',
      },
    };
  }

  if (name === 'issue_clarification_request') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const id = `CLR-${301 + state.clarifications.length + 1}`;
    const refCode = `Aconex-CLR-${100 + state.clarifications.length + 1}`;
    const dueDays = typeof args.dueDays === 'number' && args.dueDays > 0 ? args.dueDays : 3;
    const clar: ClarificationRequest = {
      id,
      targetParty: String(args.targetParty ?? 'Contractor').trim().slice(0, 100),
      refCode,
      question: String(args.question ?? '').trim().slice(0, 400),
      contractClauseRef: String(args.contractClauseRef ?? 'Main Contract General Conditions').trim().slice(0, 100),
      requestedByAgent: targetAgent.name,
      dueDate: addDays(dueDays),
      status: 'Sent',
    };
    state.clarifications.unshift(clar);
    targetAgent.actionsIssued += 1;

    return {
      result: { success: true, clarification: clar },
      action: {
        tool: 'issue_clarification_request',
        summary: `Issued clarification ${clar.refCode} to ${clar.targetParty}`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: clar.refCode,
        targetSection: 'control',
      },
    };
  }

  if (name === 'dispatch_alert') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const id = `NTF-${501 + state.notifications.length + 1}`;
    const rawSev = String(args.severity ?? 'Warning');
    const severity: AutonomousNotification['severity'] =
      rawSev === 'Critical' || rawSev === 'Warning' || rawSev === 'Info' ? rawSev : 'Warning';
    const notif: AutonomousNotification = {
      id,
      recipient: String(args.recipient ?? 'Project Leadership').trim().slice(0, 100),
      channel: String(args.channel ?? 'Executive Brief + Email').trim().slice(0, 80),
      subject: String(args.subject ?? 'PMO Alert').trim().slice(0, 140),
      summary: String(args.summary ?? '').trim().slice(0, 400),
      severity,
      createdByAgent: targetAgent.name,
      timestamp: nowTimestamp(),
      acknowledged: false,
    };
    state.notifications.unshift(notif);
    targetAgent.actionsIssued += 1;

    return {
      result: { success: true, notification: notif },
      action: {
        tool: 'dispatch_alert',
        summary: `Dispatched ${notif.severity} alert ${id} to ${notif.recipient}`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: id,
        targetSection: 'control',
      },
    };
  }

  if (name === 'log_kb_entry') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const rawFolder = String(args.folderNumber ?? '10').trim().padStart(2, '0');
    const folder = state.kbFolders.find((f) => f.number === rawFolder) ?? state.kbFolders.find((f) => f.number === '10')!;
    const kbId = `KB-${folder.number}-${Math.floor(1000 + Math.random() * 9000)}`;
    const rawStatus = String(args.status ?? 'Under Review');
    const validDocStatuses: KBDocument['status'][] = ['Approved', 'Under Review', 'Flagged', 'Issued', 'Superseded', 'Open'];
    const docStatus = validDocStatuses.includes(rawStatus as KBDocument['status'])
      ? (rawStatus as KBDocument['status'])
      : 'Under Review';

    const doc: KBDocument = {
      id: kbId,
      folderNumber: folder.number,
      folderName: folder.name,
      title: String(args.title ?? 'PMO Logged Record').trim().slice(0, 180),
      classification: String(args.classification ?? `${targetAgent.name} Record`).trim().slice(0, 80),
      metadataSummary: `Logged by ${targetAgent.name} via PMO Chatbot`,
      revision: 'Rev 00',
      discipline: String(args.discipline ?? 'PMO Governance').trim().slice(0, 80),
      contractor: String(args.contractor ?? 'Project Team').trim().slice(0, 100),
      area: String(args.area ?? 'Project-Wide').trim().slice(0, 100),
      date: todayDate(),
      status: docStatus,
      sourceChannel: 'PMO-Digital Twin Chatbot',
      inputCategory: 'I',
      linkedAgents: [targetAgent.name],
      excerpt: String(args.excerpt ?? '').trim().slice(0, 260),
    };
    state.kbDocuments.unshift(doc);
    targetAgent.actionsIssued += 1;

    recordTransaction({
      actor: `${chatActor} via ${targetAgent.name}`,
      actorType: 'AI Agent',
      category: 'Document Upload',
      action: 'File Knowledge Base Entry',
      targetType: 'KB Document',
      targetId: doc.id,
      targetTitle: doc.title,
      decision: doc.status,
      details: `Filed into Folder ${folder.number} (${folder.name}) via chatbot.`,
    });

    return {
      didMutate: true,
      result: { success: true, document: doc },
      action: {
        tool: 'log_kb_entry',
        summary: `Filed ${kbId} in Folder ${folder.number} (${folder.name})`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: kbId,
        targetSection: 'knowledge',
      },
    };
  }

  if (name === 'set_agent_autonomy') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const modeRaw = String(args.autonomyMode ?? '').trim().toLowerCase();
    targetAgent.autonomyMode = modeRaw === 'supervised' ? 'Supervised' : 'Autonomous';
    recordTransaction({
      actor: chatActor,
      actorType: 'User',
      category: 'Project Config',
      action: 'Set Agent Autonomy',
      targetType: 'PMO Agent',
      targetId: targetAgent.id,
      targetTitle: targetAgent.name,
      decision: targetAgent.autonomyMode,
      details: `Changed autonomy mode via chatbot.`,
    });
    return {
      didMutate: true,
      result: { success: true, agentId: targetAgent.id, agentName: targetAgent.name, autonomyMode: targetAgent.autonomyMode },
      action: {
        tool: 'set_agent_autonomy',
        summary: `Set ${targetAgent.name} mode to ${targetAgent.autonomyMode}`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        targetSection: 'agents',
      },
    };
  }

  if (name === 'generate_executive_report') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const cadenceRaw = String(args.cadence ?? 'Daily').trim();
    const validCadences: ReportCadence[] = ['Daily', 'Weekly', 'Monthly', 'Real-Time'];
    const cadence: ReportCadence = validCadences.includes(cadenceRaw as ReportCadence)
      ? (cadenceRaw as ReportCadence)
      : 'Daily';
    const report = await generateExecutiveReportCore(cadence);
    targetAgent.actionsIssued += 1;
    targetAgent.currentFocus = `Generated ${cadence} report ${report.id}`.slice(0, 110);
    recordTransaction({
      actor: `${chatActor} via ${targetAgent.name}`,
      actorType: 'AI Agent',
      category: 'AI Evaluation',
      action: 'Generate Executive Report',
      targetType: 'Executive Report',
      targetId: report.id,
      targetTitle: report.title,
      decision: report.headlineStatus,
      details: `${cadence} synthesis generated.`,
    });
    return {
      didMutate: true,
      result: { success: true, report },
      action: {
        tool: 'generate_executive_report',
        summary: `Generated ${cadence} executive report ${report.id}: ${report.title}`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: report.id,
        targetSection: 'reports',
      },
    };
  }

  if (name === 'send_pmo_email') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const toRaw = String(args.to ?? state.emailGateway?.defaultRecipients ?? '').trim();
    const subject = String(args.subject ?? '').trim();
    const body = String(args.body ?? '').trim();
    if (!subject || !body) {
      throw new Error('Email subject and body are required.');
    }
    const sent = await sendStandaloneEmail({
      to: toRaw,
      subject,
      textBody: body,
      sentByLabel: targetAgent.name,
    });
    targetAgent.actionsIssued += 1;
    targetAgent.currentFocus = `Sent email: ${subject}`.slice(0, 110);
    return {
      didMutate: true,
      result: { success: true, emailRecord: sent },
      action: {
        tool: 'send_pmo_email',
        summary: `Sent SMTP email "${subject}" to ${sent.to.join(', ')}`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: sent.id,
        targetSection: 'collection',
      },
    };
  }

  if (name === 'schedule_or_join_meeting') {
    const targetAgent = resolveAgentOrFallback(args.agentId, defaultAgentId);
    const joinUrl = String(args.joinUrl ?? '').trim();
    const title = String(args.title ?? 'Online Project Meeting').trim().slice(0, 160);
    const scheduledStart = typeof args.scheduledStart === 'string' && args.scheduledStart.trim()
      ? args.scheduledStart.trim()
      : undefined;
    const session = await createAndMaybeJoinMeeting({
      joinUrl,
      title,
      scheduledStart,
      source: 'Manual Join',
      botDisplayName: `${state.emailGateway?.fromName || 'PMO Director Twin'}`,
    });
    targetAgent.actionsIssued += 1;
    recordTransaction({
      actor: `${chatActor} via ${targetAgent.name}`,
      actorType: 'AI Agent',
      category: 'Meeting Action',
      action: session.status === 'Scheduled' ? 'Schedule Meeting Bot' : 'Dispatch Meeting Bot',
      targetType: 'Meeting Session',
      targetId: session.id,
      targetTitle: session.title,
      decision: session.status,
      details: `${session.platform} attendance initiated.`,
    });
    return {
      didMutate: true,
      result: { success: true, meetingSession: session },
      action: {
        tool: 'schedule_or_join_meeting',
        summary: `${session.status === 'Scheduled' ? 'Scheduled' : 'Dispatched'} meeting bot ${session.id} (${session.platform}) for "${session.title}"`,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
        recordCode: session.id,
        targetSection: 'meetings',
      },
    };
  }

  throw new Error(`Unsupported tool "${name}".`);
}


function parseBase64DataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  return { mimeType: match[1].toLowerCase(), base64: match[2] };
}

function loadVisualInlinePartByUrl(url: string | undefined): { inlineData: { mimeType: string; data: string } } | null {
  if (!url) return null;
  if (url.startsWith('/api/media/')) {
    const id = url.replace('/api/media/', '').split('?')[0].replace(/[^a-zA-Z0-9_-]/g, '');
    const media = getMediaFromStoreOrDisk(id);
    if (media && media.mimeType.startsWith('image/')) {
      return { inlineData: { mimeType: media.mimeType, data: media.buffer.toString('base64') } };
    }
  }
  if (url.startsWith('/src/assets/images/')) {
    const safeRel = path.normalize(url.slice(1)).replace(/^(\.\.(\/|\\|$))+/, '');
    const fullPath = path.resolve(__dirname, safeRel);
    if (fullPath.startsWith(path.resolve(__dirname, 'src', 'assets', 'images')) && fs.existsSync(fullPath)) {
      const buf = fs.readFileSync(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return { inlineData: { mimeType, data: buf.toString('base64') } };
    }
  }
  return null;
}

function resolveVisualPartForEvidence(ev: SiteVisualEvidence | undefined): { inlineData: { mimeType: string; data: string } } | null {
  if (!ev) return null;
  const cached = evidenceVisualMap.get(ev.id);
  if (cached) return { inlineData: cached };
  return loadVisualInlinePartByUrl(ev.imageUrl);
}

function finalizeVisualIngestionAndWorkspaces(params: {
  evidence: SiteVisualEvidence;
  kbDoc: KBDocument | undefined;
  baseCaseEvidence: SiteVisualEvidence | undefined;
  evaluations: SiteVisualEvidence['agentEvaluations'];
  summary: string;
  crossCheck?: ScopeScheduleCrossCheck;
  materialTakeoff?: MaterialTakeoffAssessment;
  controlStatus?: ProjectControlVerdict;
  controlRationale?: string;
  isReEvaluation?: boolean;
  promoteAsBaseCase?: boolean;
}) {
  const {
    evidence,
    kbDoc,
    baseCaseEvidence,
    evaluations,
    summary,
    crossCheck,
    materialTakeoff,
    controlStatus,
    controlRationale,
    isReEvaluation,
    promoteAsBaseCase = true,
  } = params;
  const hasCritical = evaluations.some((e) => e.severity === 'Critical');
  const scopeEval = evaluations.find((e) => e.agentName.toLowerCase().includes('scope'));

  const hasOutOfScope = crossCheck?.scopeConformance === 'Out-of-Scope / Unapproved';
  const hasScopeDeviation = hasOutOfScope || crossCheck?.scopeConformance === 'Partial / Deviation';
  const hasBehindSchedule = crossCheck?.scheduleAlignment === 'Behind Schedule';
  const hasAheadSchedule = crossCheck?.scheduleAlignment === 'Ahead of Schedule';
  const effectiveControlStatus =
    controlStatus ??
    deriveProjectControlStatus({
      crossCheck,
      materialTakeoff,
      evaluations,
    });
  const effectiveControlRationale =
    controlRationale ||
    crossCheck?.controlRationale ||
    (effectiveControlStatus === 'Out of Control'
      ? 'Out-of-scope work, material/BOQ deviation, behind-schedule critical progress, or critical hazard flagged against Project KB.'
      : effectiveControlStatus === 'Watch / Minor Variance'
        ? 'Minor scope, schedule, material, or warning-level field variance requiring close PMO monitoring.'
        : 'Observed site work, materials, and schedule progress align with the Project Knowledge Base.');

  const shouldFlagKb = hasCritical || hasOutOfScope || effectiveControlStatus === 'Out of Control';

  if (crossCheck) {
    crossCheck.controlStatus = effectiveControlStatus;
    crossCheck.controlRationale = effectiveControlRationale;
    evidence.crossCheck = crossCheck;
  }
  if (materialTakeoff) {
    evidence.materialTakeoff = materialTakeoff;
  }
  evidence.controlStatus = effectiveControlStatus;
  evidence.controlRationale = effectiveControlRationale;

  evidence.agentEvaluations = evaluations;
  evidence.changeDetectionSummary = summary || scopeEval?.finding || evidence.title;
  evidence.pendingBaseCaseId = undefined;

  const crossCheckTag = crossCheck
    ? `Control: ${effectiveControlStatus} · Scope: ${crossCheck.scopeConformance} · Schedule: ${crossCheck.scheduleAlignment}`
    : `Control: ${effectiveControlStatus}`;

  // Scope Agent role: index/archive previous Base Case and promote newly ingested image as Active Project Base Case ONLY when authorized
  if (!isReEvaluation) {
    if (baseCaseEvidence && baseCaseEvidence.id !== evidence.id) {
      evidence.beforeImageUrl = baseCaseEvidence.imageUrl;
      evidence.beforeKbRef = baseCaseEvidence.kbRef;
      baseCaseEvidence.baseCaseStatus = 'Indexed Archive';

      const prevKb = state.kbDocuments.find((d) => d.id === baseCaseEvidence.kbRef);
      if (prevKb) {
        const archiveFolderNum: KBFolderNumber = baseCaseEvidence.mediaKind === 'video' ? '13' : '12';
        prevKb.folderNumber = archiveFolderNum;
        prevKb.folderName = archiveFolderNum === '13' ? 'Videos' : 'Site Photos';
        prevKb.classification = 'Indexed Previous Base Case';
        prevKb.status = 'Superseded';
        prevKb.baseCaseStatus = 'Indexed Archive';
        prevKb.supersededById = kbDoc?.id ?? evidence.kbRef;
        prevKb.metadataSummary = `Indexed by Scope Agent · Superseded by ${kbDoc?.id ?? evidence.kbRef}`;
      }
    }

    if (promoteAsBaseCase) {
      evidence.baseCaseStatus = 'Active Base Case';
      evidence.needsBaseCaseReview = false;
    } else {
      evidence.baseCaseStatus = 'Unmatched Angle';
      evidence.isBaselineCapture = false;
      evidence.needsBaseCaseReview = true;
    }

    if (kbDoc) {
      if (promoteAsBaseCase) {
        kbDoc.folderNumber = '21';
        kbDoc.folderName = 'Scope Base Case';
        kbDoc.classification = baseCaseEvidence ? 'Active Project Base Case (Updated)' : 'Active Project Base Case';
        kbDoc.baseCaseStatus = 'Active Base Case';
      } else {
        const photoFolder: KBFolderNumber = evidence.mediaKind === 'video' ? '13' : '12';
        kbDoc.folderNumber = photoFolder;
        kbDoc.folderName = photoFolder === '13' ? 'Videos' : 'Site Photos';
        kbDoc.classification = 'Field Progress Capture (Unmatched Angle)';
        kbDoc.baseCaseStatus = undefined;
      }
      kbDoc.status = shouldFlagKb ? 'Flagged' : 'Approved';
      kbDoc.linkedAgents = Array.from(
        new Set(['Scope Agent', 'Site Progress Agent', 'Material Agent', ...evaluations.map((e) => e.agentName)])
      );
      kbDoc.excerpt = evidence.changeDetectionSummary.slice(0, 220);
      kbDoc.metadataSummary = [
        baseCaseEvidence
          ? `Scope Agent Before/After Change Detection vs ${baseCaseEvidence.kbRef} · Promoted to Active Base Case`
          : promoteAsBaseCase
            ? `Initial Project Base Case collected for ${evidence.area} · Governed by Scope Agent`
            : `Unmatched angle in ${evidence.area} (existing Base Cases preserved; review to promote if new baseline)`,
        crossCheckTag,
      ]
        .filter(Boolean)
        .join(' · ');
    }
  } else if (kbDoc) {
    kbDoc.status = shouldFlagKb ? 'Flagged' : kbDoc.status;
    kbDoc.excerpt = evidence.changeDetectionSummary.slice(0, 220);
    if (crossCheckTag && !kbDoc.metadataSummary.includes('Control:')) {
      kbDoc.metadataSummary = `${kbDoc.metadataSummary} · ${crossCheckTag}`;
    }
  }

  // Update Site Progress Agent workspace with visual capture record
  addAgentWorkspaceRecord({
    agentId: 'agt-progress',
    code: kbDoc?.id ?? evidence.kbRef,
    title: baseCaseEvidence
      ? `[Before/After · ${effectiveControlStatus}] ${evidence.title} — ${evidence.changeDetectionSummary}`.slice(0, 180)
      : `[Base Case · ${effectiveControlStatus}] ${evidence.title}`.slice(0, 180),
    category: evidence.discipline,
    areaOrRef: evidence.area,
    metricOrImpact: (crossCheckTag || scopeEval?.finding || evidence.changeDetectionSummary).slice(0, 75),
    owner: evidence.contractor,
    status:
      effectiveControlStatus === 'Out of Control' || hasCritical || hasOutOfScope
        ? 'Critical'
        : effectiveControlStatus === 'Watch / Minor Variance' || hasScopeDeviation || hasBehindSchedule
          ? 'Warning'
          : 'Nominal',
  });

  // Update each evaluated agent's own workspace with its task & finding
  const agentNameToId: Record<string, string> = {
    'scope agent': 'agt-scope',
    'schedule agent': 'agt-schedule',
    'safety agent': 'agt-safety',
    'quality agent': 'agt-quality',
    'cost agent': 'agt-cost',
    'material agent': 'agt-material',
    'risk agent': 'agt-risk',
    'pmo director agent': 'agt-director',
  };

  for (const ev of evaluations) {
    const targetAgentId = agentNameToId[ev.agentName.toLowerCase()];
    if (!targetAgentId) continue;

    let titleText = `${evidence.title}: ${ev.finding}`;
    let impactText = `${ev.severity} · Visual Check (${evidence.kbRef})`;
    let mappedStatus: AgentWorkspaceRecord['status'] =
      ev.severity === 'Critical' ? 'Critical' : ev.severity === 'Warning' ? 'Warning' : 'Nominal';

    if (targetAgentId === 'agt-scope') {
      const scopeTag = crossCheck ? `[${crossCheck.scopeConformance}] ` : '';
      titleText = baseCaseEvidence
        ? `${scopeTag}Before (${baseCaseEvidence.kbRef}) -> After (${evidence.kbRef}): ${crossCheck?.outOfScopeFindings || ev.finding}`
        : `${scopeTag}Base Case (${evidence.kbRef}): ${crossCheck?.scopeSummary || ev.finding}`;
      impactText = crossCheck
        ? `${crossCheck.scopeConformance} · ${crossCheck.scheduleAlignment}`
        : baseCaseEvidence
          ? `Base Case Rolled (${baseCaseEvidence.kbRef} Indexed)`
          : 'Active Base Case Baseline';
      if (hasOutOfScope) mappedStatus = 'Critical';
      else if ((hasScopeDeviation || hasBehindSchedule) && mappedStatus === 'Nominal') mappedStatus = 'Warning';
    } else if (targetAgentId === 'agt-schedule' && crossCheck) {
      const varLabel =
        typeof crossCheck.scheduleVarianceDays === 'number'
          ? ` (${crossCheck.scheduleVarianceDays > 0 ? `+${crossCheck.scheduleVarianceDays}` : crossCheck.scheduleVarianceDays}d)`
          : '';
      titleText = `[${crossCheck.scheduleAlignment}${varLabel}] ${evidence.title}: ${crossCheck.scheduleSummary || ev.finding}`;
      impactText = crossCheck.matchedActivityCodes.length
        ? `${crossCheck.scheduleAlignment}${varLabel} · ${crossCheck.matchedActivityCodes.slice(0, 3).join(', ')}`
        : `${crossCheck.scheduleAlignment}${varLabel}`;
      if (hasBehindSchedule && mappedStatus === 'Nominal') mappedStatus = 'Warning';
      else if (hasAheadSchedule && mappedStatus === 'Nominal') mappedStatus = 'Nominal';
    } else if (targetAgentId === 'agt-material' && materialTakeoff) {
      const matList = materialTakeoff.recognizedMaterials
        .slice(0, 3)
        .map((m) => `${m.materialName} (${m.estimatedQuantity} ${m.unit})`)
        .join(', ');
      titleText = `[${materialTakeoff.recognizedMaterials.length} Materials] ${evidence.title}: ${matList || materialTakeoff.summary}`;
      impactText = `${materialTakeoff.boqComparisonStatus} · ${materialTakeoff.materialComplianceStatus}`.slice(0, 80);
      if (materialTakeoff.materialComplianceStatus === 'Unapproved / Deviation') mappedStatus = 'Critical';
      else if (materialTakeoff.boqComparisonStatus === 'Variance / Exceeds BOQ' && mappedStatus === 'Nominal') {
        mappedStatus = 'Warning';
      }
    } else if (targetAgentId === 'agt-cost' && materialTakeoff) {
      impactText = `${materialTakeoff.boqComparisonStatus} · ${ev.severity}`.slice(0, 80);
    } else if (targetAgentId === 'agt-director') {
      if (effectiveControlStatus === 'Out of Control' || hasOutOfScope) {
        titleText = `[${effectiveControlStatus}] ${evidence.title}: ${effectiveControlRationale}`;
        mappedStatus = 'Critical';
      }
      impactText = `${effectiveControlStatus} · ${crossCheck?.scopeConformance || ev.severity}`.slice(0, 80);
    }

    addAgentWorkspaceRecord({
      agentId: targetAgentId,
      title: titleText.slice(0, 180),
      category:
        targetAgentId === 'agt-material'
          ? 'Material Recognition & BOQ Takeoff'
          : baseCaseEvidence
            ? 'Before/After Site Change Detection'
            : 'Project Base Case Visual Audit',
      areaOrRef: evidence.area,
      metricOrImpact: impactText.slice(0, 80),
      owner: evidence.contractor,
      status: mappedStatus,
    });
  }
}

function resolveSiteLocation(locationId?: string, area?: string): SiteLocation | undefined {
  if (locationId) {
    const byId = state.siteLocations.find((l) => l.id === locationId);
    if (byId) return byId;
  }
  if (area) {
    const lower = area.trim().toLowerCase();
    const byName = state.siteLocations.find((l) => l.name.toLowerCase() === lower);
    if (byName) return byName;
  }
  return undefined;
}

const xerScheduleCache = new Map<string, XerDetailedSchedule>();
function getParsedXerForDoc(doc: KBDocument): XerDetailedSchedule | null {
  if (!doc.fileUrl || !doc.fileUrl.startsWith('/api/media/')) return null;
  const mediaId = doc.fileUrl.replace('/api/media/', '').split('?')[0].replace(/[^a-zA-Z0-9_-]/g, '');
  if (!mediaId) return null;
  const cacheKey = `${doc.id}:${mediaId}`;
  const existing = xerScheduleCache.get(cacheKey);
  if (existing) return existing;

  const media = getMediaFromStoreOrDisk(mediaId);
  if (!media || !isXerBufferOrFile(doc.fileName || media.fileName || '', media.buffer)) {
    return null;
  }
  const detailed = parsePrimaveraXerDetailed(media.buffer, doc.fileName || media.fileName || `${doc.id}.xer`);
  if (!detailed.summary.isValidXer) return null;

  if (xerScheduleCache.size >= 5) {
    const oldestKey = xerScheduleCache.keys().next().value;
    if (oldestKey) xerScheduleCache.delete(oldestKey);
  }
  xerScheduleCache.set(cacheKey, detailed);
  return detailed;
}

function diffCalendarDays(fromIso: string, toIso: string): number | null {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})/.exec((fromIso || '').trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})/.exec((toIso || '').trim());
  if (!m1 || !m2) return null;
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.round((t2 - t1) / 86400000);
}

function normalizeScopeConformance(raw: string): ScopeConformanceStatus {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('out-of-scope') || lower.includes('out of scope') || lower.includes('unapproved')) {
    return 'Out-of-Scope / Unapproved';
  }
  if (lower.includes('partial') || lower.includes('deviation') || lower.includes('discrepancy')) {
    return 'Partial / Deviation';
  }
  if (lower.includes('insufficient') || lower.includes('missing') || lower.includes('unknown')) {
    return 'Insufficient Baseline';
  }
  if (lower.includes('in scope') || lower === 'compliant' || lower === 'nominal') {
    return 'In Scope';
  }
  return 'In Scope';
}

function normalizeScheduleAlignment(raw: string): ScheduleAlignmentStatus {
  const lower = raw.trim().toLowerCase();
  if (lower.includes('ahead') || lower.includes('advanced') || lower.includes('early')) {
    return 'Ahead of Schedule';
  }
  if (lower.includes('behind') || lower.includes('delay') || lower.includes('late') || lower.includes('slip')) {
    return 'Behind Schedule';
  }
  if (lower.includes('insufficient') || lower.includes('missing') || lower.includes('no schedule')) {
    return 'Insufficient Schedule';
  }
  if (lower.includes('on schedule') || lower.includes('on track') || lower.includes('aligned')) {
    return 'On Schedule';
  }
  return 'On Schedule';
}

function normalizeControlStatus(raw: string | undefined): ProjectControlVerdict | undefined {
  const lower = (raw || '').trim().toLowerCase();
  if (!lower) return undefined;
  if (lower.includes('out of control') || lower.includes('out-of-control') || lower.includes('critical')) {
    return 'Out of Control';
  }
  if (lower.includes('watch') || lower.includes('minor') || lower.includes('warning') || lower.includes('deviation')) {
    return 'Watch / Minor Variance';
  }
  if (lower.includes('under control') || lower.includes('nominal') || lower.includes('on track')) {
    return 'Under Control';
  }
  return undefined;
}

function normalizeBoqComparisonVerdict(raw: string | undefined, boqAvailable: boolean): BoqComparisonVerdict {
  if (!boqAvailable) return 'Comparison Not Applicable (Missing Project BOQ)';
  const lower = (raw || '').trim().toLowerCase();
  if (lower.includes('not applicable') || lower.includes('missing')) {
    return 'Comparison Not Applicable (Missing Project BOQ)';
  }
  if (lower.includes('exceed') || lower.includes('variance') || lower.includes('over') || lower.includes('unplanned')) {
    return 'Variance / Exceeds BOQ';
  }
  return 'Within BOQ Quantities';
}

function normalizeMaterialComplianceVerdict(
  raw: string | undefined,
  approvedMaterialsAvailable: boolean
): MaterialComplianceVerdict {
  if (!approvedMaterialsAvailable) {
    return 'Comparison Not Applicable (Missing Approved Material List)';
  }
  const lower = (raw || '').trim().toLowerCase();
  if (lower.includes('not applicable') || lower.includes('missing')) {
    return 'Comparison Not Applicable (Missing Approved Material List)';
  }
  if (lower.includes('unapproved') || lower.includes('deviation') || lower.includes('non-compliant') || lower.includes('reject')) {
    return 'Unapproved / Deviation';
  }
  return 'Approved Material';
}

function normalizeMaterialTakeoff(
  raw: unknown,
  ctx: ZoneCrossCheckContext
): MaterialTakeoffAssessment | undefined {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawItems = Array.isArray(obj.recognizedMaterials) ? obj.recognizedMaterials : [];

  const missingParts: string[] = [];
  if (!ctx.hasBoq) {
    missingParts.push('Project BOQ (KB Folder 07)');
  }
  if (!ctx.hasApprovedMaterials) {
    missingParts.push('Approved Material List / Submittals (KB Folder 16)');
  }
  const missingDataNotice =
    missingParts.length > 0
      ? `Comparison is not applicable for missing baseline data: ${missingParts.join(' and ')} not found in the active Project Knowledge Base. Visual material identifications and estimated quantities are listed below for field reference.`
      : undefined;

  const recognizedMaterials: MaterialRecognitionItem[] = rawItems
    .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
    .slice(0, 20)
    .map((it) => {
      const materialName = String(it.materialName || it.name || 'Observed Construction Material').trim().slice(0, 120);
      const category = String(it.category || 'Structural / Civil').trim().slice(0, 80);
      const estimatedQuantity = String(it.estimatedQuantity ?? it.quantity ?? 'Visual estimate pending').trim().slice(0, 60);
      const unit = String(it.unit || 'units').trim().slice(0, 32);
      const complianceStatus = normalizeMaterialComplianceVerdict(
        typeof it.complianceStatus === 'string' ? it.complianceStatus : undefined,
        ctx.hasApprovedMaterials
      );
      return {
        materialName,
        category,
        estimatedQuantity,
        unit,
        boqItemRef: ctx.hasBoq && typeof it.boqItemRef === 'string' && it.boqItemRef.trim() ? it.boqItemRef.trim().slice(0, 80) : ctx.hasBoq ? undefined : 'N/A (No BOQ in KB)',
        boqAuthorizedQty:
          ctx.hasBoq && typeof it.boqAuthorizedQty === 'string' && it.boqAuthorizedQty.trim()
            ? it.boqAuthorizedQty.trim().slice(0, 60)
            : undefined,
        boqVarianceSummary: ctx.hasBoq
          ? typeof it.boqVarianceSummary === 'string' && it.boqVarianceSummary.trim()
            ? it.boqVarianceSummary.trim().slice(0, 180)
            : undefined
          : 'Comparison not applicable (Project BOQ missing from KB Folder 07)',
        approvedSpecRef:
          ctx.hasApprovedMaterials && typeof it.approvedSpecRef === 'string' && it.approvedSpecRef.trim()
            ? it.approvedSpecRef.trim().slice(0, 80)
            : undefined,
        complianceStatus,
        notes: typeof it.notes === 'string' && it.notes.trim() ? it.notes.trim().slice(0, 200) : undefined,
      };
    });

  if (recognizedMaterials.length === 0 && !raw) {
    return undefined;
  }

  const boqComparisonStatus = normalizeBoqComparisonVerdict(
    typeof obj.boqComparisonStatus === 'string' ? obj.boqComparisonStatus : undefined,
    ctx.hasBoq
  );
  const materialComplianceStatus = normalizeMaterialComplianceVerdict(
    typeof obj.materialComplianceStatus === 'string' ? obj.materialComplianceStatus : undefined,
    ctx.hasApprovedMaterials
  );

  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 420)
      : recognizedMaterials.length > 0
        ? `Identified ${recognizedMaterials.length} construction material(s) visually (${recognizedMaterials.slice(0, 3).map((m) => `${m.materialName}: ${m.estimatedQuantity} ${m.unit}`).join('; ')}).${missingDataNotice ? ` ${missingDataNotice}` : ''}`
        : missingDataNotice || 'No primary bulk materials quantified in capture.';

  return {
    evaluatedAt: nowTimestamp(),
    boqAvailable: ctx.hasBoq,
    approvedMaterialsAvailable: ctx.hasApprovedMaterials,
    boqDocRefs: ctx.boqDocs.map((d) => `${d.id} (${d.title})`).slice(0, 6),
    approvedMaterialDocRefs: ctx.approvedMaterialDocs.map((d) => `${d.id} (${d.title})`).slice(0, 6),
    boqComparisonStatus,
    materialComplianceStatus,
    missingDataNotice,
    summary,
    recognizedMaterials,
  };
}

function deriveProjectControlStatus(params: {
  crossCheck?: ScopeScheduleCrossCheck;
  materialTakeoff?: MaterialTakeoffAssessment;
  evaluations?: { severity: 'Nominal' | 'Warning' | 'Critical' }[];
  aiSuggestedStatus?: string;
}): ProjectControlVerdict {
  const { crossCheck, materialTakeoff, evaluations = [], aiSuggestedStatus } = params;
  const criticalEval = evaluations.some((e) => e.severity === 'Critical');
  const warningEval = evaluations.some((e) => e.severity === 'Warning');

  if (
    crossCheck?.scopeConformance === 'Out-of-Scope / Unapproved' ||
    materialTakeoff?.materialComplianceStatus === 'Unapproved / Deviation' ||
    materialTakeoff?.boqComparisonStatus === 'Variance / Exceeds BOQ' ||
    (crossCheck?.scheduleAlignment === 'Behind Schedule' &&
      typeof crossCheck.scheduleVarianceDays === 'number' &&
      crossCheck.scheduleVarianceDays <= -5) ||
    criticalEval
  ) {
    return 'Out of Control';
  }

  const normalizedAi = normalizeControlStatus(aiSuggestedStatus);
  if (normalizedAi === 'Out of Control') {
    return 'Out of Control';
  }

  if (
    crossCheck?.scopeConformance === 'Partial / Deviation' ||
    crossCheck?.scheduleAlignment === 'Behind Schedule' ||
    crossCheck?.scheduleAlignment === 'Ahead of Schedule' ||
    warningEval ||
    normalizedAi === 'Watch / Minor Variance'
  ) {
    return 'Watch / Minor Variance';
  }

  return 'Under Control';
}

function normalizeCrossCheck(
  raw: unknown,
  ctx: {
    location?: SiteLocation;
    area: string;
    matchedDrawingRefs: string[];
    matchedActivityCodes: string[];
    matchedWbsNames: string[];
    kbEvidenceRefs?: string[];
  }
): ScopeScheduleCrossCheck | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const scopeRaw = typeof obj.scopeConformance === 'string' ? obj.scopeConformance : '';
  const scheduleRaw = typeof obj.scheduleAlignment === 'string' ? obj.scheduleAlignment : '';
  if (!scopeRaw && !scheduleRaw && !obj.scopeSummary && !obj.scheduleSummary) {
    return undefined;
  }

  const aiDrawings = Array.isArray(obj.matchedDrawingRefs)
    ? obj.matchedDrawingRefs.map(String).map((s) => s.trim()).filter(Boolean)
    : [];
  const aiActivities = Array.isArray(obj.matchedActivityCodes)
    ? obj.matchedActivityCodes.map(String).map((s) => s.trim()).filter(Boolean)
    : [];
  const aiWbs = Array.isArray(obj.matchedWbsNames)
    ? obj.matchedWbsNames.map(String).map((s) => s.trim()).filter(Boolean)
    : [];
  const aiKbRefs = Array.isArray(obj.kbEvidenceRefs)
    ? obj.kbEvidenceRefs.map(String).map((s) => s.trim()).filter(Boolean)
    : [];

  const rawVar = obj.scheduleVarianceDays;
  const scheduleVarianceDays =
    typeof rawVar === 'number' && Number.isFinite(rawVar) ? Math.round(rawVar) : null;

  const outOfScopeRaw = typeof obj.outOfScopeFindings === 'string' ? obj.outOfScopeFindings.trim() : '';
  const recommendedRaw = typeof obj.recommendedAction === 'string' ? obj.recommendedAction.trim() : '';
  const controlStatus = normalizeControlStatus(
    typeof obj.controlStatus === 'string' ? obj.controlStatus : undefined
  );
  const controlRationale =
    typeof obj.controlRationale === 'string' && obj.controlRationale.trim()
      ? obj.controlRationale.trim().slice(0, 320)
      : undefined;

  return {
    evaluatedAt: nowTimestamp(),
    locationId: ctx.location?.id,
    locationName: ctx.location?.name || ctx.area || 'Project-Wide',
    scopeConformance: normalizeScopeConformance(scopeRaw || 'In Scope'),
    scopeSummary: String(obj.scopeSummary || 'Evaluated against zone drawings and project scope baseline.').slice(0, 420),
    outOfScopeFindings: outOfScopeRaw ? outOfScopeRaw.slice(0, 320) : undefined,
    scheduleAlignment: normalizeScheduleAlignment(scheduleRaw || 'On Schedule'),
    scheduleVarianceDays,
    scheduleSummary: String(obj.scheduleSummary || 'Evaluated against active zone schedule activities and planned dates.').slice(0, 420),
    matchedDrawingRefs: Array.from(new Set(aiDrawings.length > 0 ? aiDrawings : ctx.matchedDrawingRefs)).slice(0, 8),
    matchedActivityCodes: Array.from(new Set(aiActivities.length > 0 ? aiActivities : ctx.matchedActivityCodes)).slice(0, 12),
    matchedWbsNames: Array.from(new Set(aiWbs.length > 0 ? aiWbs : ctx.matchedWbsNames)).slice(0, 8),
    recommendedAction: recommendedRaw ? recommendedRaw.slice(0, 280) : undefined,
    controlStatus,
    controlRationale,
    kbEvidenceRefs: Array.from(new Set(aiKbRefs.length > 0 ? aiKbRefs : ctx.kbEvidenceRefs || [])).slice(0, 12),
  };
}

interface ZoneCrossCheckContext {
  location?: SiteLocation;
  drawingDocs: KBDocument[];
  drawingImageParts: { doc: KBDocument; part: Part }[];
  scopeDocs: KBDocument[];
  boqDocs: KBDocument[];
  approvedMaterialDocs: KBDocument[];
  hasBoq: boolean;
  hasApprovedMaterials: boolean;
  kbEvidenceRefs: string[];
  kbIndexBlock: string;
  matchedDrawingRefs: string[];
  matchedActivityCodes: string[];
  matchedWbsNames: string[];
  promptBlock: string;
}

function buildZoneCrossCheckContext(params: {
  locationId?: string;
  area?: string;
  discipline?: string;
}): ZoneCrossCheckContext {
  const location = resolveSiteLocation(params.locationId, params.area);
  const effectiveArea = location?.name || params.area || '';
  const effectiveDiscipline = params.discipline || location?.defaultDiscipline || '';
  const areaTokens = Array.from(
    new Set(
      `${effectiveArea} ${location?.sector || ''} ${location?.level || ''} ${location?.zoneCode || ''} ${effectiveDiscipline}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3)
    )
  );

  const activeKbDocs = state.kbDocuments.filter(
    (d) => !d.isDuplicate && d.status !== 'Duplicate' && d.status !== 'Superseded'
  );

  // 1. Drawings & Engineering Specs (Folder 02 Drawings, Folder 03 Design, or CAD/BIM files)
  const linkedDrawingIdSet = new Set(location?.linkedDesignDocIds || []);
  const candidateDrawings = activeKbDocs.filter((d) => {
    if (d.folderNumber === '02' || d.folderNumber === '03') return true;
    if (d.fileName && /\.(dwg|dxf|rvt|ifc)$/i.test(d.fileName)) return true;
    if (
      d.fileName &&
      /\.pdf$/i.test(d.fileName) &&
      /drawing|plan|elevation|section|structural|mep|arch|ifc/i.test(`${d.title} ${d.classification}`)
    ) {
      return true;
    }
    return false;
  });

  const scoredDrawings = candidateDrawings
    .map((d) => {
      let score = linkedDrawingIdSet.has(d.id) ? 100 : 0;
      const hay = `${d.area} ${d.discipline} ${d.title} ${d.excerpt} ${d.classification}`.toLowerCase();
      for (const tok of areaTokens) {
        if (hay.includes(tok)) score += 6;
      }
      if (effectiveArea && d.area.toLowerCase().includes(effectiveArea.toLowerCase())) score += 20;
      if (effectiveDiscipline && d.discipline.toLowerCase() === effectiveDiscipline.toLowerCase()) score += 10;
      return { doc: d, score };
    })
    .filter((entry) => entry.score > 0 || linkedDrawingIdSet.has(entry.doc.id))
    .sort((a, b) => b.score - a.score);

  const drawingDocs = (
    scoredDrawings.length > 0 ? scoredDrawings.map((s) => s.doc) : candidateDrawings
  ).slice(0, 6);

  const drawingImageParts: { doc: KBDocument; part: Part }[] = [];
  for (const d of drawingDocs) {
    if (drawingImageParts.length >= 2) break;
    const visual = loadVisualInlinePartByUrl(d.fileUrl);
    if (visual) {
      drawingImageParts.push({ doc: d, part: visual });
    }
  }

  // 2. Project Scope Baseline, Change Orders (18), Deliverables (14), Contracts (01), Method Statements (04)
  const scopeBaselines = state.baselines.filter(
    (b) => b.domain === 'Scope Baseline' || b.domain === 'Schedule Baseline'
  );
  const scopeDocs = activeKbDocs
    .filter((d) => {
      if (!['01', '04', '14', '18'].includes(d.folderNumber)) return false;
      if (!effectiveArea) return true;
      const hay = `${d.area} ${d.discipline} ${d.title} ${d.excerpt}`.toLowerCase();
      return (
        hay.includes(effectiveArea.toLowerCase()) ||
        areaTokens.some((t) => hay.includes(t)) ||
        d.status === 'Flagged' ||
        d.folderNumber === '18'
      );
    })
    .slice(0, 5);

  const scopeWorkspaceRecs =
    state.agentWorkspaces
      .find((w) => w.agentId === 'agt-scope')
      ?.records.filter((r) => !effectiveArea || r.areaOrRef.toLowerCase().includes(effectiveArea.toLowerCase()))
      .slice(0, 4) ?? [];

  // 2B. Project BOQ (Folder 07 / BOQ documents) & Approved Material List (Folder 16 Submittals / Folder 05 Specs)
  const boqDocs = activeKbDocs
    .filter(
      (d) =>
        d.status !== 'Rejected' &&
        (d.folderNumber === '07' ||
          /boq|bill of quantit|priced schedule|quantity schedule|schedule of rates/i.test(
            `${d.title} ${d.classification} ${d.fileName || ''}`
          ))
    )
    .slice(0, 6);

  const approvedMaterialDocs = activeKbDocs
    .filter(
      (d) =>
        d.status !== 'Rejected' &&
        ((d.folderNumber === '16' &&
          !/rfi|clarification/i.test(`${d.title} ${d.classification}`)) ||
          ((d.folderNumber === '05' || d.folderNumber === '15') &&
            /approved material|material list|material submittal|mar\b|vendor list|concrete|steel|rebar|cable|pipe|material|spec/i.test(
              `${d.title} ${d.classification} ${d.fileName || ''} ${d.excerpt}`
            )) ||
          /approved material|material list|material submittal|mar\b/i.test(
            `${d.title} ${d.classification} ${d.fileName || ''}`
          ))
    )
    .slice(0, 8);

  const hasBoq = boqDocs.length > 0;
  const hasApprovedMaterials = approvedMaterialDocs.length > 0;

  // Full Project Knowledge Base index so EVERY agent always references the live KB
  const kbIndexLines = activeKbDocs.slice(0, 35).map((d) => {
    const snippet = (d.textPreview || d.excerpt || '').replace(/\s+/g, ' ').slice(0, 180);
    const gov = d.approvedBy
      ? ` | Approved by ${d.approvedBy} (${d.approvedAt || ''})`
      : d.rejectedBy
        ? ` | Rejected by ${d.rejectedBy} (${d.rejectedAt || ''})`
        : '';
    return `- [${d.id}] Folder ${d.folderNumber} (${d.folderName}) | ${d.title} | ${d.status} | ${d.discipline} | ${d.area}${gov}${snippet ? ` | Extract: ${snippet}` : ''}`;
  });
  const kbIndexBlock =
    kbIndexLines.length > 0
      ? kbIndexLines.join('\n')
      : '- No documents are currently indexed in the Project Knowledge Base.';

  // 3. Active Primavera P6 .xer Schedule WBS & Activities for this zone
  const scheduleDocs = state.kbDocuments.filter(
    (d) =>
      d.folderNumber === '08' ||
      d.classification === 'Primavera P6 Schedule (.xer)' ||
      Boolean(d.fileName && /\.xer$/i.test(d.fileName))
  );
  const activeScheduleDoc =
    scheduleDocs.find((d) => d.baseCaseStatus === 'Active Base Case' && getParsedXerForDoc(d)) ||
    scheduleDocs.find((d) => getParsedXerForDoc(d)) ||
    scheduleDocs[0] ||
    null;
  const parsedXer = activeScheduleDoc ? getParsedXerForDoc(activeScheduleDoc) : null;

  const refToday = todayDate();
  const linkedCodeSet = new Set(location?.linkedScheduleActivityCodes || []);
  const linkedWbsIdSet = new Set(location?.linkedScheduleWbsIds || []);
  const expandedWbsIds = new Set<string>(linkedWbsIdSet);

  if (parsedXer && linkedWbsIdSet.size > 0) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const w of parsedXer.wbsNodes) {
        if (w.parentWbsId && expandedWbsIds.has(w.parentWbsId) && !expandedWbsIds.has(w.wbsId)) {
          expandedWbsIds.add(w.wbsId);
          changed = true;
        }
      }
    }
  }

  const matchedWbsNodes = parsedXer
    ? parsedXer.wbsNodes.filter((w) => linkedWbsIdSet.has(w.wbsId) || (!w.isRoot && expandedWbsIds.has(w.wbsId))).slice(0, 8)
    : [];

  const matchedActivities = parsedXer
    ? parsedXer.activities
        .map((act) => {
          let score = 0;
          if (linkedCodeSet.has(act.code)) score += 120;
          if (expandedWbsIds.has(act.wbsId)) score += 80;
          const hay = `${act.name} ${act.wbsName}`.toLowerCase();
          for (const tok of areaTokens) {
            if (hay.includes(tok)) score += 8;
          }
          if (act.isCritical) score += 5;
          if (act.status === 'Active') score += 4;
          return { act, score };
        })
        .filter((x) => x.score >= (linkedCodeSet.size > 0 || linkedWbsIdSet.size > 0 ? 12 : 8))
        .sort((a, b) => b.score - a.score)
        .slice(0, 14)
        .map((x) => x.act)
    : [];

  const matchedDrawingRefs = drawingDocs.map((d) => `${d.id} (${d.revision})`);
  const matchedActivityCodes = matchedActivities.map((a) => a.code);
  const matchedWbsNames = Array.from(
    new Set([
      ...matchedWbsNodes.map((w) => `${w.shortName}: ${w.name}`),
      ...matchedActivities.map((a) => a.wbsName).filter(Boolean),
    ])
  ).slice(0, 8);
  const kbEvidenceRefs = Array.from(
    new Set([
      ...drawingDocs.map((d) => d.id),
      ...scopeDocs.map((d) => d.id),
      ...boqDocs.map((d) => d.id),
      ...approvedMaterialDocs.map((d) => d.id),
      ...(activeScheduleDoc ? [activeScheduleDoc.id] : []),
    ])
  ).slice(0, 12);

  const lines: string[] = [
    `ZONE & FULL PROJECT KB CONTEXT (Evaluation Date: ${refToday}):`,
    location
      ? `Canonical Zone: [${location.zoneCode || location.id}] ${location.name} | Sector: ${location.sector} | Level: ${location.level} | Discipline: ${location.defaultDiscipline} | Contractor: ${location.defaultContractor}`
      : `Zone / Area: ${effectiveArea || 'Unassigned Zone'} (No canonical SiteLocation record linked; matching by area & discipline)`,
    '',
    'ALL PROJECT BASELINES:',
    ...state.baselines.map(
      (b) => `- ${b.domain}: Baseline="${b.baselineValue}" | Actual="${b.currentActual}" | Variance="${b.varianceText}" (${b.status})`
    ),
    '',
    `PROJECT BOQ BASELINE AVAILABILITY: ${hasBoq ? `AVAILABLE (${boqDocs.length} doc(s))` : 'NOT AVAILABLE IN KB (Folder 07 missing) — visually list recognized materials & estimated quantities, and explicitly set boqComparisonStatus="Comparison Not Applicable (Missing Project BOQ)"'}`,
    ...(hasBoq
      ? boqDocs.map((d) => {
          const preview = (d.textPreview || d.excerpt || '').replace(/\s+/g, ' ').slice(0, 600);
          return `- [${d.id}] ${d.title} (${d.status}, ${d.area}) | Content: ${preview}`;
        })
      : ['- Missing Project BOQ in Folder 07.']),
    '',
    `APPROVED MATERIAL LIST / SUBMITTALS AVAILABILITY: ${hasApprovedMaterials ? `AVAILABLE (${approvedMaterialDocs.length} doc(s))` : 'NOT AVAILABLE IN KB (Folder 16 / Material Specs missing) — visually list recognized materials & estimated quantities, and explicitly set materialComplianceStatus="Comparison Not Applicable (Missing Approved Material List)"'}`,
    ...(hasApprovedMaterials
      ? approvedMaterialDocs.map((d) => {
          const preview = (d.textPreview || d.excerpt || '').replace(/\s+/g, ' ').slice(0, 450);
          return `- [${d.id}] Folder ${d.folderNumber} | ${d.title} (${d.status}) | Spec: ${preview}`;
        })
      : ['- Missing Approved Material List in Folder 16.']),
    '',
    `LINKED DRAWINGS & ENGINEERING SPECS (${drawingDocs.length} matched):`,
    ...(drawingDocs.length > 0
      ? drawingDocs.map((d) => {
          const isExplicit = linkedDrawingIdSet.has(d.id) ? '[EXPLICITLY LINKED TO ZONE]' : '[Area/Discipline Match]';
          const preview = (d.textPreview || d.excerpt || '').replace(/\s+/g, ' ').slice(0, 220);
          return `- [${d.id}] ${isExplicit} Folder ${d.folderNumber} ${d.folderName} | ${d.title} | ${d.revision} | ${d.discipline} | Status: ${d.status}${d.fileName ? ` | File: ${d.fileName}` : ''}\n  Detail: ${preview}`;
        })
      : ['- No Folder 02/03 drawings or specs currently linked or matched to this zone.']),
    '',
    `APPROVED SCOPE, CHANGE ORDERS & DELIVERABLES (${scopeDocs.length} docs):`,
    ...(scopeDocs.length > 0
      ? scopeDocs.map(
          (d) =>
            `- [${d.id}] Folder ${d.folderNumber} ${d.folderName} | ${d.title} (${d.status}, ${d.area}): ${d.excerpt.slice(0, 180)}`
        )
      : ['- No zone-specific Contract/Change Order/Deliverable docs matched beyond overall Scope Baseline.']),
    ...(scopeWorkspaceRecs.length > 0
      ? [
          'Recent Scope Agent Workspace Log for Zone:',
          ...scopeWorkspaceRecs.map((r) => `- [${r.code}] ${r.title} (${r.status} · ${r.metricOrImpact})`),
        ]
      : []),
    '',
    parsedXer
      ? `ACTIVE PROJECT SCHEDULE (Primavera P6 .xer — "${parsedXer.summary.projectTitle || activeScheduleDoc?.title}", Data Date: ${parsedXer.summary.dataDate || 'N/A'}):`
      : `ACTIVE PROJECT SCHEDULE (Document Fallback — ${activeScheduleDoc ? `${activeScheduleDoc.id} ${activeScheduleDoc.title}` : 'None uploaded'}):`,
    ...(matchedWbsNodes.length > 0
      ? [
          'Linked Zone WBS Summary:',
          ...matchedWbsNodes.map(
            (w) =>
              `- [${w.shortName}] ${w.name}: ${w.progressPct}% complete (${w.completedCount}/${w.totalActivities} done, ${w.criticalCount} critical) | Window: ${w.startDate || '?'} -> ${w.finishDate || '?'}`
          ),
        ]
      : []),
    ...(matchedActivities.length > 0
      ? [
          `Linked / Zone Schedule Activities (${matchedActivities.length}):`,
          ...matchedActivities.map((act) => {
            const linkTag =
              linkedCodeSet.has(act.code) || expandedWbsIds.has(act.wbsId) ? '[ZONE LINKED]' : '[Area Match]';
            let windowHint = 'Dates pending';
            if (act.status === 'Complete' || act.pct >= 100) {
              windowHint = 'COMPLETE (100%) — if rework or incomplete work is observed, flag discrepancy';
            } else if (act.finishDate && act.finishDate < refToday) {
              const pastDays = diffCalendarDays(act.finishDate, refToday);
              windowHint = `PLANNED FINISH PASSED (${pastDays ?? '?'}d past ${act.finishDate}, ${act.pct}% in schedule -> BEHIND SCHEDULE if work still incomplete)`;
            } else if (act.startDate && act.startDate > refToday) {
              const earlyDays = diffCalendarDays(refToday, act.startDate);
              windowHint = `FUTURE PLANNED WINDOW (starts in ${earlyDays ?? '?'}d on ${act.startDate} -> AHEAD OF SCHEDULE if physical work is already underway/done here)`;
            } else if (act.startDate || act.finishDate) {
              windowHint = `ACTIVE WINDOW (${act.startDate || '?'}..${act.finishDate || '?'}, ${act.pct}% reported -> ON SCHEDULE if observed stage matches planned window)`;
            }
            return `- [${act.code}] ${linkTag} ${act.name} (WBS: ${act.wbsName}) | Status: ${act.status} (${act.pct}%) | Plan: ${act.startDate || '?'}..${act.finishDate || '?'} | Float: ${act.totalFloatDays ?? 'N/A'}d${act.isCritical ? ' | CRITICAL PATH' : ''}${act.isMilestone ? ' | MILESTONE' : ''} | ${windowHint}`;
          }),
        ]
      : [
          activeScheduleDoc && !parsedXer
            ? `- Schedule doc [${activeScheduleDoc.id}] metadata: ${activeScheduleDoc.excerpt || activeScheduleDoc.metadataSummary}`
            : '- No parsed schedule activities linked or matched to this zone.',
        ]),
    '',
    `FULL PROJECT KNOWLEDGE BASE INDEX (${activeKbDocs.length} active docs):`,
    kbIndexBlock,
  ];

  // Suppress unused warning when baselines are used above
  void scopeBaselines;

  return {
    location,
    drawingDocs,
    drawingImageParts,
    scopeDocs,
    boqDocs,
    approvedMaterialDocs,
    hasBoq,
    hasApprovedMaterials,
    kbEvidenceRefs,
    kbIndexBlock,
    matchedDrawingRefs,
    matchedActivityCodes,
    matchedWbsNames,
    promptBlock: lines.join('\n'),
  };
}

async function findMatchingBaseCaseWithGemini(params: {
  ai: GoogleGenAI;
  newVisualPart: { inlineData: { mimeType: string; data: string } } | null;
  title: string;
  locationId?: string;
  viewpointTag?: string;
  areaHint: string;
  disciplineHint: string;
  fieldNote: string;
  candidates: SiteVisualEvidence[];
}): Promise<{
  matchedBaseCase: SiteVisualEvidence | undefined;
  matchClassification: 'duplicate_shot' | 'progress_update' | 'new_distinct_part';
  confidence: 'High' | 'Medium' | 'Low';
  reason: string;
}> {
  const { ai, newVisualPart, title, locationId, viewpointTag, areaHint, disciplineHint, fieldNote, candidates } = params;
  if (candidates.length === 0) {
    return {
      matchedBaseCase: undefined,
      matchClassification: 'new_distinct_part',
      confidence: 'High',
      reason: 'No existing Active Project Base Case in Folder 21; establishing initial zone baseline.',
    };
  }

  const resolvedLocation = resolveSiteLocation(locationId, areaHint);
  let scopedCandidates = candidates;

  if (resolvedLocation) {
    const locationMatched = candidates.filter(
      (bc) =>
        bc.locationId === resolvedLocation.id ||
        bc.area.trim().toLowerCase() === resolvedLocation.name.toLowerCase()
    );
    if (locationMatched.length === 0) {
      return {
        matchedBaseCase: undefined,
        matchClassification: 'new_distinct_part',
        confidence: 'High',
        reason: `No active Base Case exists in Folder 21 for "${resolvedLocation.name}" yet; eligible as initial Base Case for this location.`,
      };
    }
    scopedCandidates = locationMatched;
  }

  const boundedCandidates = scopedCandidates.slice(0, 8);
  const parts: Part[] = [];
  const manifestLines: string[] = [];

  for (let i = 0; i < boundedCandidates.length; i++) {
    const bc = boundedCandidates[i];
    const bcPart = resolveVisualPartForEvidence(bc);
    manifestLines.push(
      `CANDIDATE_${i}: id="${bc.id}" | kbRef="${bc.kbRef}" | area="${bc.area}" | viewpoint="${bc.viewpointTag || 'General'}" | discipline="${bc.discipline}" | title="${bc.title}" | capturedAt="${bc.capturedAt}"`
    );
    if (bcPart) {
      parts.push({ text: `CANDIDATE_${i} IMAGE (id=${bc.id}, area=${bc.area}, kbRef=${bc.kbRef}):` }, bcPart);
    }
  }

  if (newVisualPart) {
    parts.push({ text: 'NEW SITE ENGINEER UPLOADED IMAGE TO MATCH:' }, newVisualPart);
  }

  const matchPrompt = `You are the Scope Agent Visual Matcher for "${state.projectName}" (${state.projectCode}).
A site engineer just uploaded a new site image:
- Upload Title / Filename: "${title}"
- Selected Canonical Location: "${resolvedLocation?.name || areaHint || 'Not specified'}"
- Viewpoint / Camera Tag: "${viewpointTag || 'Not specified'}"
- Discipline: "${disciplineHint || 'Not specified'}"
- Optional Field Note: "${fieldNote || 'None'}"

Compare this NEW SITE ENGINEER UPLOADED IMAGE visually and contextually against the Active Project Base Case candidates in Folder 21 (Scope Base Case):
${manifestLines.join('\n')}

Classify this upload into EXACTLY ONE of three categories:
1. "duplicate_shot": The NEW image is the SAME photograph (including re-compressed, cropped, or re-saved copies) OR a redundant shot taken of the EXACT SAME scene, angle, and construction state with NO meaningful construction progress or time progression compared to the matched candidate.
2. "progress_update": The NEW image shows the SAME physical area/viewpoint/structure as a candidate Base Case, WITH observable construction work progress, changed materials/equipment/workers, or clearly later lighting/time state.
3. "new_distinct_part": The NEW image shows a genuinely DIFFERENT physical room, elevation, structural bay, opposite wall, or distinct viewpoint NOT represented by any candidate Base Case. (Return matchedBaseCaseId as "NONE".)

Return strict JSON:
- matchClassification: "duplicate_shot" | "progress_update" | "new_distinct_part"
- matchedBaseCaseId: exact candidate "id" string (e.g. "${boundedCandidates[0].id}") when matchClassification is "duplicate_shot" or "progress_update", or "NONE" when "new_distinct_part"
- confidence: "High" | "Medium" | "Low"
- matchReason: 1 concise sentence explaining the visual/structural landmarks, whether it is an identical/redundant duplicate, progress change, or a distinct angle.`;

  parts.push({ text: matchPrompt });

  const response = await generateContentWithRetry(ai, {
    contents: { parts },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          matchClassification: { type: Type.STRING },
          matchedBaseCaseId: { type: Type.STRING },
          confidence: { type: Type.STRING },
          matchReason: { type: Type.STRING },
        },
        required: ['matchClassification', 'matchedBaseCaseId', 'confidence', 'matchReason'],
      },
    },
  });

  const parsed = parseModelJson(response.text);
  const rawId = String(parsed.matchedBaseCaseId || '').trim();
  const matched =
    rawId && rawId.toUpperCase() !== 'NONE'
      ? boundedCandidates.find((c) => c.id.toLowerCase() === rawId.toLowerCase() || c.kbRef.toLowerCase() === rawId.toLowerCase())
      : undefined;

  const rawClass = String(parsed.matchClassification || '').trim().toLowerCase();
  const matchClassification: 'duplicate_shot' | 'progress_update' | 'new_distinct_part' =
    matched && rawClass === 'duplicate_shot'
      ? 'duplicate_shot'
      : matched
        ? 'progress_update'
        : 'new_distinct_part';

  const rawConf = String(parsed.confidence || 'Medium');
  const confidence: 'High' | 'Medium' | 'Low' =
    rawConf === 'High' || rawConf === 'Medium' || rawConf === 'Low' ? rawConf : 'Medium';

  return {
    matchedBaseCase: matched,
    matchClassification,
    confidence,
    reason: String(
      parsed.matchReason ||
        (matchClassification === 'duplicate_shot' && matched
          ? `Redundant duplicate of existing Base Case ${matched.kbRef} (${matched.area}).`
          : matched
            ? `Matched Base Case ${matched.kbRef} (${matched.area}).`
            : 'Shows a distinct site angle not matching existing Base Cases.')
    ),
  };
}

interface SessionCheckInputItem {
  index: number;
  title: string;
  locationKey: string;
  locationName: string;
  viewpointTag: string;
  visualPart: { inlineData: { mimeType: string; data: string } } | null;
  hash?: string;
}

interface SessionCheckOutputItem {
  index: number;
  isDuplicate: boolean;
  duplicateOfIndex?: number;
  duplicateOfExistingKbRef?: string;
  duplicateOfExistingTitle?: string;
  partLabel: string;
  reason: string;
}

async function detectSessionDuplicatesWithGemini(params: {
  ai: GoogleGenAI;
  items: SessionCheckInputItem[];
}): Promise<SessionCheckOutputItem[]> {
  const { ai, items } = params;
  const results = new Map<number, SessionCheckOutputItem>();

  // Step 1: Project-wide & cross-zone deterministic SHA-256 duplicate check BEFORE grouping by location
  const batchSeenHashToIndex = new Map<string, number>();
  const batchExactDupToPrimary = new Map<number, number>();
  const remainingItems: SessionCheckInputItem[] = [];

  for (const item of items) {
    if (item.hash) {
      const existingMatch = findExistingProjectDuplicateByHash(item.hash);
      if (existingMatch) {
        results.set(item.index, {
          index: item.index,
          isDuplicate: true,
          duplicateOfExistingKbRef: existingMatch.kbRef,
          duplicateOfExistingTitle: existingMatch.title,
          partLabel: item.viewpointTag || item.title,
          reason: `Exact duplicate of already-ingested project file "${existingMatch.title}" (${existingMatch.kbRef} · ${existingMatch.area}).`,
        });
        continue;
      }

      const earlierIdx = batchSeenHashToIndex.get(item.hash);
      if (earlierIdx !== undefined) {
        batchExactDupToPrimary.set(item.index, earlierIdx);
        continue;
      }
      batchSeenHashToIndex.set(item.hash, item.index);
    }
    remainingItems.push(item);
  }

  // Step 2: Group remaining non-identical items by locationKey for visual comparison (including against existing project photos!)
  const groups = new Map<string, SessionCheckInputItem[]>();
  for (const item of remainingItems) {
    const arr = groups.get(item.locationKey) ?? [];
    arr.push(item);
    groups.set(item.locationKey, arr);
  }

  for (const [, group] of groups.entries()) {
    // Gather up to 5 existing project photos for this location (or recent active Base Cases across project)
    const locKeyLower = group[0].locationKey.toLowerCase();
    const locNameLower = group[0].locationName.toLowerCase();
    const sameLocationExisting = (state.siteEvidence || []).filter(
      (ev) =>
        (ev.locationId && ev.locationId.toLowerCase() === locKeyLower) ||
        ev.area.trim().toLowerCase() === locNameLower
    );
    const existingCandidates = (sameLocationExisting.length > 0
      ? sameLocationExisting
      : (state.siteEvidence || []).filter((ev) => ev.baseCaseStatus === 'Active Base Case')
    ).slice(0, 5);

    const existingWithVisuals = existingCandidates
      .map((ev) => ({ ev, visualPart: resolveVisualPartForEvidence(ev) }))
      .filter((x): x is { ev: SiteVisualEvidence; visualPart: { inlineData: { mimeType: string; data: string } } } => Boolean(x.visualPart));

    // If only 1 new photo AND no existing project photos with visuals to compare against, mark distinct immediately
    if (group.length <= 1 && existingWithVisuals.length === 0) {
      const only = group[0];
      if (only) {
        results.set(only.index, {
          index: only.index,
          isDuplicate: false,
          partLabel: only.viewpointTag || only.title,
          reason: `Distinct part capture in ${only.locationName}.`,
        });
      }
      continue;
    }

    const parts: Part[] = [];
    const existingManifestLines: string[] = [];
    for (let e = 0; e < existingWithVisuals.length; e++) {
      const { ev, visualPart } = existingWithVisuals[e];
      existingManifestLines.push(
        `EXISTING_${e} (kbRef="${ev.kbRef}"): title="${ev.title}" | area="${ev.area}" | status="${ev.baseCaseStatus || 'Ingested'}" | capturedAt="${ev.capturedAt}"`
      );
      parts.push({ text: `EXISTING_${e} (kbRef=${ev.kbRef}, title="${ev.title}"):` }, visualPart);
    }

    const manifestLines: string[] = [];
    for (let k = 0; k < group.length; k++) {
      const item = group[k];
      manifestLines.push(
        `NEW_PHOTO_${k} (index=${item.index}): title="${item.title}" | viewpointHint="${item.viewpointTag || 'None'}"`
      );
      if (item.visualPart) {
        parts.push({ text: `NEW_PHOTO_${k} (index=${item.index}, title="${item.title}"):` }, item.visualPart);
      }
    }

    parts.push({
      text: `You are analyzing site photo uploads for "${group[0].locationName}".
${existingManifestLines.length > 0 ? `ALREADY-INGESTED PROJECT PHOTOS:\n${existingManifestLines.join('\n')}\n` : ''}
NEW UPLOADED PHOTOS IN THIS SESSION (${group.length}):
${manifestLines.join('\n')}

TASK:
For each NEW uploaded photo, decide whether it is:
(A) A REDUNDANT DUPLICATE of an ALREADY-INGESTED PROJECT PHOTO (same scene, same framing/angle, and NO meaningful physical construction change — e.g., re-uploaded, WhatsApp-compressed copy, or snapped moments apart with identical progress). If so, set isDuplicate: true, duplicateOfExistingKbRef to that EXISTING photo's exact kbRef, and duplicateOfIndex: null.
(B) A REDUNDANT DUPLICATE of an EARLIER NEW photo in this session (same subject, same part, same camera viewpoint/framing). If so, set isDuplicate: true, duplicateOfIndex to the earlier NEW photo's exact "index" (which must appear earlier and have isDuplicate: false), and duplicateOfExistingKbRef: null.
(C) A DISTINCT PART / ANGLE OR A GENUINE PROGRESS UPDATE (different bay/wall/viewpoint OR same angle showing real physical construction progress vs an existing photo). Set isDuplicate: false and give a concise 2-5 word "partLabel".

Return strict JSON:
{
  "decisions": [
    {
      "index": number,
      "isDuplicate": boolean,
      "duplicateOfIndex": number | null,
      "duplicateOfExistingKbRef": string | null,
      "partLabel": string,
      "reason": string
    }
  ]
}`,
    });

    const aiDecisionByIndex = new Map<
      number,
      {
        isDuplicate: boolean;
        duplicateOfIndex?: number;
        duplicateOfExistingKbRef?: string;
        partLabel: string;
        reason: string;
      }
    >();

    try {
      const response = await generateContentWithRetry(ai, {
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              decisions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    index: { type: Type.INTEGER },
                    isDuplicate: { type: Type.BOOLEAN },
                    duplicateOfIndex: { type: Type.INTEGER, nullable: true },
                    duplicateOfExistingKbRef: { type: Type.STRING, nullable: true },
                    partLabel: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['index', 'isDuplicate', 'partLabel', 'reason'],
                },
              },
            },
            required: ['decisions'],
          },
        },
      });

      const parsed = parseModelJson(response.text);
      const list = Array.isArray(parsed.decisions) ? (parsed.decisions as Record<string, unknown>[]) : [];
      for (const row of list) {
        const idx = Number(row.index);
        if (!Number.isInteger(idx)) continue;
        const rawExistingRef = typeof row.duplicateOfExistingKbRef === 'string' ? row.duplicateOfExistingKbRef.trim() : '';
        aiDecisionByIndex.set(idx, {
          isDuplicate: Boolean(row.isDuplicate),
          duplicateOfIndex:
            row.duplicateOfIndex !== null && row.duplicateOfIndex !== undefined && Number.isInteger(Number(row.duplicateOfIndex))
              ? Number(row.duplicateOfIndex)
              : undefined,
          duplicateOfExistingKbRef:
            rawExistingRef && rawExistingRef.toLowerCase() !== 'null' && rawExistingRef.toLowerCase() !== 'none'
              ? rawExistingRef
              : undefined,
          partLabel: String(row.partLabel || '').trim(),
          reason: String(row.reason || '').trim(),
        });
      }
    } catch {
      // If vision deduplication hits a transient rate limit, default distinct non-hash-matching captures as separate parts
    }

    // Normalize decisions strictly: allow matching existing project photos even for pos === 0, prevent invalid/forward batch chaining
    const validPrimaryIndices = new Set<number>();
    for (let pos = 0; pos < group.length; pos++) {
      const item = group[pos];
      const raw = aiDecisionByIndex.get(item.index);

      if (raw?.isDuplicate && raw.duplicateOfExistingKbRef) {
        const matchedExisting = existingWithVisuals.find(
          (x) => x.ev.kbRef.toLowerCase() === raw.duplicateOfExistingKbRef!.toLowerCase()
        )?.ev;
        if (matchedExisting) {
          results.set(item.index, {
            index: item.index,
            isDuplicate: true,
            duplicateOfExistingKbRef: matchedExisting.kbRef,
            duplicateOfExistingTitle: matchedExisting.title,
            partLabel: raw.partLabel || matchedExisting.viewpointTag || item.title,
            reason:
              raw.reason ||
              `Visual duplicate of already-ingested photo "${matchedExisting.title}" (${matchedExisting.kbRef}) with no observable construction change.`,
          });
          continue;
        }
      }

      const canBeBatchDup = pos > 0 && raw?.isDuplicate === true;
      let targetIdx = raw?.duplicateOfIndex;

      if (canBeBatchDup && (targetIdx === undefined || !validPrimaryIndices.has(targetIdx))) {
        const firstValid = Array.from(validPrimaryIndices)[0];
        targetIdx = firstValid;
      }

      if (canBeBatchDup && targetIdx !== undefined && validPrimaryIndices.has(targetIdx)) {
        const primaryItem = group.find((g) => g.index === targetIdx);
        results.set(item.index, {
          index: item.index,
          isDuplicate: true,
          duplicateOfIndex: targetIdx,
          partLabel: raw?.partLabel || primaryItem?.viewpointTag || item.title,
          reason:
            raw?.reason ||
            `Same part and viewpoint as "${primaryItem?.title || `Capture ${targetIdx + 1}`}" in this session.`,
        });
      } else {
        validPrimaryIndices.add(item.index);
        results.set(item.index, {
          index: item.index,
          isDuplicate: false,
          partLabel: raw?.partLabel || item.viewpointTag || `Part ${validPrimaryIndices.size}`,
          reason: raw?.reason || `Distinct part/angle inside ${item.locationName}.`,
        });
      }
    }
  }

  // Step 3: Resolve exact cross-zone/same-batch hash duplicates against normalized primaries
  for (const [dupIdx, primaryIdx] of batchExactDupToPrimary.entries()) {
    const resolvedPrimaryResult = results.get(primaryIdx);
    const primaryItem = items.find((g) => g.index === primaryIdx);
    if (resolvedPrimaryResult?.isDuplicate && resolvedPrimaryResult.duplicateOfExistingKbRef) {
      results.set(dupIdx, {
        index: dupIdx,
        isDuplicate: true,
        duplicateOfExistingKbRef: resolvedPrimaryResult.duplicateOfExistingKbRef,
        duplicateOfExistingTitle: resolvedPrimaryResult.duplicateOfExistingTitle,
        partLabel: resolvedPrimaryResult.partLabel || primaryItem?.title || 'Same Part',
        reason: `Identical capture matching existing project photo "${resolvedPrimaryResult.duplicateOfExistingTitle || resolvedPrimaryResult.duplicateOfExistingKbRef}".`,
      });
    } else {
      const finalPrimaryIdx =
        resolvedPrimaryResult?.isDuplicate && resolvedPrimaryResult.duplicateOfIndex !== undefined
          ? resolvedPrimaryResult.duplicateOfIndex
          : primaryIdx;
      const finalPrimaryItem = items.find((g) => g.index === finalPrimaryIdx);
      results.set(dupIdx, {
        index: dupIdx,
        isDuplicate: true,
        duplicateOfIndex: finalPrimaryIdx,
        partLabel: results.get(finalPrimaryIdx)?.partLabel || finalPrimaryItem?.title || 'Same Part',
        reason: `Identical image file matching "${finalPrimaryItem?.title || `Capture ${finalPrimaryIdx + 1}`}" in this upload batch.`,
      });
    }
  }

  return items.map(
    (it) =>
      results.get(it.index) ?? {
        index: it.index,
        isDuplicate: false,
        partLabel: it.viewpointTag || it.title,
        reason: 'Distinct capture.',
      }
  );
}

async function generateVisualIngestionReport(params: {
  ai: GoogleGenAI;
  batchId: string;
  processedItems: SiteVisualEvidence[];
  intakeKbDocs: KBDocument[];
  ignoredDuplicates?: DuplicateCaptureRecord[];
}): Promise<ExecutiveReport> {
  const { ai, batchId, processedItems, intakeKbDocs, ignoredDuplicates = [] } = params;
  const isBatch = processedItems.length > 1;

  const totalEvals = processedItems.flatMap((ev) => ev.agentEvaluations);
  const criticalCount = totalEvals.filter((e) => e.severity === 'Critical').length;
  const warningCount = totalEvals.filter((e) => e.severity === 'Warning').length;
  const workspaceUpdatesCount = processedItems.length * 9;
  const duplicateNote =
    ignoredDuplicates.length > 0
      ? `\nDEDUPLICATION AUDIT: ${ignoredDuplicates.length} redundant same-part session capture(s) (${ignoredDuplicates.map((d) => `${d.intakeKbRef}: "${d.title}" duplicate of "${d.duplicateOfTitle}"`).join('; ')}) were saved in KB Folder 22 with status "Duplicate" and excluded from ingestion and agent workspaces.`
      : '';

  const itemsSnapshot = processedItems
    .map((ev, idx) => {
      const topFindings = ev.agentEvaluations
        .filter((a) => a.severity !== 'Nominal')
        .slice(0, 4)
        .map((a) => `${a.agentName} [${a.severity}]: ${a.finding}`)
        .join(' | ');
      const crossCheckLine = ev.crossCheck
        ? ` | Control: ${ev.controlStatus || ev.crossCheck.controlStatus || 'Under Control'} | Scope Check: ${ev.crossCheck.scopeConformance}${ev.crossCheck.outOfScopeFindings ? ` (${ev.crossCheck.outOfScopeFindings})` : ''} | Schedule Check: ${ev.crossCheck.scheduleAlignment}${typeof ev.crossCheck.scheduleVarianceDays === 'number' ? ` (${ev.crossCheck.scheduleVarianceDays}d)` : ''} | Drawings: ${ev.crossCheck.matchedDrawingRefs.join(', ') || 'None'} | Activities: ${ev.crossCheck.matchedActivityCodes.join(', ') || 'None'}`
        : '';
      const materialLine = ev.materialTakeoff
        ? ` | Materials (${ev.materialTakeoff.recognizedMaterials.length}): ${ev.materialTakeoff.recognizedMaterials.slice(0, 4).map((m) => `${m.materialName} ~${m.estimatedQuantity} ${m.unit}`).join(', ') || 'None quantified'} | BOQ: ${ev.materialTakeoff.boqComparisonStatus} | Material Spec: ${ev.materialTakeoff.materialComplianceStatus}`
        : '';
      return `${idx + 1}. [${ev.kbRef}] "${ev.title}" (${ev.area}, ${ev.contractor}) | Intake Ref: ${ev.intakeKbRef || 'N/A'} | Compared vs Base Case: ${ev.beforeKbRef ? `${ev.beforeKbRef} (${ev.baseCaseMatchConfidence || 'Auto'})` : 'Initial Base Case'} | Scope Summary: ${ev.changeDetectionSummary || 'Evaluated'}${crossCheckLine}${materialLine} | Key Findings: ${topFindings || 'All evaluated dimensions nominal'}`;
    })
    .join('\n');

  const prompt = isBatch
    ? `Generate ONE CONSOLIDATED Site Engineer Batch Ingestion Report for "${state.projectName}" (${state.projectCode}) after ingesting ${processedItems.length} distinct site part images and updating all 8 evaluated agent workspaces (${workspaceUpdatesCount} workspace records logged).${duplicateNote}

INGESTED CAPTURES & WORKSPACE UPDATES (${batchId}):
${itemsSnapshot}

Return strict JSON with:
- title: Concise consolidated report title mentioning "${processedItems.length} Site Captures"
- headlineStatus: "Nominal" | "Watch" | "Action Required"
- summary: 2-4 crisp executive sentences summarizing cross-site Before/After progress changes, Scope conformance vs linked drawings (explicitly calling out any Out-of-Scope / Unapproved work), Schedule alignment (Behind Schedule vs Ahead of Schedule vs On Schedule), Base Case rollovers into KB Folder 21, critical safety/quality issues, and any ignored duplicate captures.
- metrics: Exactly 4 objects ({ label, value, delta }) summarizing distinct parts ingested, scope conformance verdicts, schedule alignment status, and critical/warning findings.
- highlights: 4 to 6 concrete bullet strings covering each key zone/part delta, out-of-scope or schedule-variance flags, and required contractor/PMO actions.`
    : `Generate a focused Single-Image Site Ingestion Findings Report for "${state.projectName}" (${state.projectCode}) after ingesting 1 site capture and updating all 8 evaluated agent workspaces.${duplicateNote}

INGESTED CAPTURE & WORKSPACE UPDATES (${batchId}):
${itemsSnapshot}

Return strict JSON with:
- title: Concise findings report title mentioning "${processedItems[0].title}"
- headlineStatus: "Nominal" | "Watch" | "Action Required"
- summary: 2-3 crisp sentences summarizing the matched Base Case, Before-vs-After physical delta, Scope conformance against linked zone drawings (flagging any Out-of-Scope / unapproved work), and Schedule alignment (Behind, On, or Ahead of Schedule).
- metrics: Exactly 4 objects ({ label, value, delta }) summarizing match status, scope conformance, schedule alignment, and critical/warning counts.
- highlights: 3 to 5 concrete findings & required actions across Scope, Schedule, Safety, Quality, Cost, Risk, and PMO Director.`;

  const response = await generateContentWithRetry(ai, {
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          headlineStatus: { type: Type.STRING },
          summary: { type: Type.STRING },
          metrics: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                label: { type: Type.STRING },
                value: { type: Type.STRING },
                delta: { type: Type.STRING },
              },
              required: ['label', 'value', 'delta'],
            },
          },
          highlights: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['title', 'headlineStatus', 'summary', 'metrics', 'highlights'],
      },
    },
  });

  const parsed = parseModelJson(response.text);
  const headlineStatus: ExecutiveReport['headlineStatus'] =
    parsed.headlineStatus === 'Nominal' ||
    parsed.headlineStatus === 'Watch' ||
    parsed.headlineStatus === 'Action Required'
      ? parsed.headlineStatus
      : criticalCount > 0
        ? 'Action Required'
        : warningCount > 0
          ? 'Watch'
          : 'Nominal';

  const report: ExecutiveReport = {
    id: `RPT-SITE-${Date.now().toString().slice(-5)}`,
    cadence: 'Real-Time',
    reportType: isBatch ? 'Consolidated Site Ingestion Batch Report' : 'Site Photo Ingestion Findings Report',
    title: String(
      parsed.title ||
        (isBatch
          ? `Consolidated Site Ingestion Report — ${processedItems.length} Captures (${todayDate()})`
          : `Site Capture Findings — ${processedItems[0].title}`)
    ),
    generatedAt: nowTimestamp(),
    generatedBy: isBatch
      ? 'Scope Agent & PMO Director Agent (Batch Consolidation)'
      : 'Scope Agent & PMO Director Agent (Visual Findings)',
    headlineStatus,
    summary: String(parsed.summary || ''),
    metrics: Array.isArray(parsed.metrics) ? parsed.metrics.slice(0, 4) : [],
    highlights: Array.isArray(parsed.highlights) ? parsed.highlights.map(String) : [],
  };

  state.reports.unshift(report);
  for (const ev of processedItems) {
    ev.reportId = report.id;
    ev.ingestionBatchId = batchId;
  }

  if (isBatch) {
    const batchKbId = `KB-22-${Math.floor(1000 + Math.random() * 9000)}`;
    state.kbDocuments.unshift({
      id: batchKbId,
      folderNumber: '22',
      folderName: 'Site Engineer Uploads',
      title: `Consolidated Site Batch Report (${processedItems.length} Captures) — ${report.id}`,
      classification: 'Consolidated Site Ingestion Report',
      metadataSummary: `Batch ${batchId} · ${processedItems.map((e) => e.kbRef).join(', ')} · Report ${report.id}`,
      revision: 'Batch 01',
      discipline: 'Multi-Discipline',
      contractor: Array.from(new Set(processedItems.map((e) => e.contractor))).join(', ').slice(0, 100),
      area: Array.from(new Set(processedItems.map((e) => e.area))).join(', ').slice(0, 100),
      date: todayDate(),
      status: criticalCount > 0 ? 'Flagged' : 'Approved',
      sourceChannel: 'Site Engineer Batch Upload',
      inputCategory: 'A',
      linkedAgents: ['Scope Agent', 'PMO Director Agent', 'Site Progress Agent', 'Safety Agent', 'Quality Agent'],
      excerpt: report.summary.slice(0, 220),
    });
  } else if (intakeKbDocs[0]) {
    intakeKbDocs[0].metadataSummary = `${intakeKbDocs[0].metadataSummary} · Report ${report.id}`;
  }

  return report;
}

const VALID_CATEGORIES = new Set<InputCategoryCode>(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']);

// ============================================================================
// DEDICATED STANDALONE MAILBOX ENGINE (IMAP INBOUND POLLING + SMTP OUTBOUND)
// ============================================================================

const PROVIDER_MAIL_PRESETS: Record<
  string,
  { label: string; imapHost: string; imapPort: number; smtpHost: string; smtpPort: number }
> = {
  'gmail.com': { label: 'Gmail (App Password)', imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465 },
  'googlemail.com': { label: 'Gmail (App Password)', imapHost: 'imap.gmail.com', imapPort: 993, smtpHost: 'smtp.gmail.com', smtpPort: 465 },
  'outlook.com': { label: 'Outlook / Microsoft 365', imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587 },
  'hotmail.com': { label: 'Outlook / Microsoft 365', imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587 },
  'live.com': { label: 'Outlook / Microsoft 365', imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587 },
  'office365.com': { label: 'Outlook / Microsoft 365', imapHost: 'outlook.office365.com', imapPort: 993, smtpHost: 'smtp.office365.com', smtpPort: 587 },
  'zoho.com': { label: 'Zoho Mail', imapHost: 'imap.zoho.com', imapPort: 993, smtpHost: 'smtp.zoho.com', smtpPort: 465 },
  'zohomail.com': { label: 'Zoho Mail', imapHost: 'imap.zoho.com', imapPort: 993, smtpHost: 'smtp.zoho.com', smtpPort: 465 },
  'fastmail.com': { label: 'Fastmail', imapHost: 'imap.fastmail.com', imapPort: 993, smtpHost: 'smtp.fastmail.com', smtpPort: 465 },
  'fastmail.fm': { label: 'Fastmail', imapHost: 'imap.fastmail.com', imapPort: 993, smtpHost: 'smtp.fastmail.com', smtpPort: 465 },
  'yahoo.com': { label: 'Yahoo Mail', imapHost: 'imap.mail.yahoo.com', imapPort: 993, smtpHost: 'smtp.mail.yahoo.com', smtpPort: 465 },
  'icloud.com': { label: 'iCloud Mail', imapHost: 'imap.mail.me.com', imapPort: 993, smtpHost: 'smtp.mail.mail.com'.replace('mail.mail', 'mail.me'), smtpPort: 587 },
  'me.com': { label: 'iCloud Mail', imapHost: 'imap.mail.me.com', imapPort: 993, smtpHost: 'smtp.mail.me.com', smtpPort: 587 },
};

function sanitizeHeaderField(raw: string, maxLen = 200): string {
  return raw.replace(/[\r\n\0]+/g, ' ').trim().slice(0, maxLen);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function htmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function maskEmailAddress(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '';
  const [local, domain] = parts;
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

function parseRecipientEmails(raw: string | string[]): string[] {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[,;\n]+/);
  const cleaned = list
    .map((s) => sanitizeHeaderField(String(s), 160))
    .map((s) => {
      const bracketMatch = /<([^<>]+)>/.exec(s);
      return (bracketMatch ? bracketMatch[1] : s).trim();
    })
    .filter((s) => EMAIL_ADDR_REGEX.test(s));
  return Array.from(new Set(cleaned)).slice(0, 20);
}

interface ResolvedMailboxCreds {
  configured: boolean;
  email: string;
  maskedEmail: string;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  providerLabel: string;
  missingEnvVars: string[];
}

function resolveMailboxEnvConfig(): ResolvedMailboxCreds {
  const email = (process.env.MAILBOX_EMAIL || '').trim();
  const password = (process.env.MAILBOX_APP_PASSWORD || '').trim();
  const domain = email.includes('@') ? email.split('@')[1].toLowerCase() : '';
  const preset = PROVIDER_MAIL_PRESETS[domain];

  const envImapHost = (process.env.MAILBOX_IMAP_HOST || '').trim();
  const envSmtpHost = (process.env.MAILBOX_SMTP_HOST || '').trim();
  const imapHost = envImapHost || preset?.imapHost || '';
  const smtpHost = envSmtpHost || preset?.smtpHost || '';

  const parsedImapPort = Number(process.env.MAILBOX_IMAP_PORT || preset?.imapPort || 993);
  const imapPort = Number.isInteger(parsedImapPort) && parsedImapPort >= 1 && parsedImapPort <= 65535 ? parsedImapPort : 993;

  const parsedSmtpPort = Number(process.env.MAILBOX_SMTP_PORT || preset?.smtpPort || 465);
  const smtpPort = Number.isInteger(parsedSmtpPort) && parsedSmtpPort >= 1 && parsedSmtpPort <= 65535 ? parsedSmtpPort : 465;

  const missingEnvVars: string[] = [];
  if (!email || !EMAIL_ADDR_REGEX.test(email)) missingEnvVars.push('MAILBOX_EMAIL');
  if (!password) missingEnvVars.push('MAILBOX_APP_PASSWORD');
  if (!imapHost || !HOST_NAME_REGEX.test(imapHost)) missingEnvVars.push('MAILBOX_IMAP_HOST');
  if (!smtpHost || !HOST_NAME_REGEX.test(smtpHost)) missingEnvVars.push('MAILBOX_SMTP_HOST');

  const providerLabel = preset
    ? preset.label
    : imapHost && smtpHost
      ? `Custom IMAP/SMTP (${smtpHost})`
      : 'Not Configured';

  return {
    configured: missingEnvVars.length === 0,
    email,
    maskedEmail: email ? maskEmailAddress(email) : '',
    password,
    imapHost,
    imapPort,
    smtpHost,
    smtpPort,
    providerLabel,
    missingEnvVars,
  };
}

function ensureEmailGatewayState(): EmailGatewayConfig {
  if (!state.emailGateway) {
    state.emailGateway = {
      fromName: process.env.MAILBOX_FROM_NAME?.trim() || 'PMO-Digital Twin',
      defaultRecipients: process.env.MAILBOX_DEFAULT_RECIPIENTS?.trim() || '',
      autoPollEnabled: true,
      pollIntervalSeconds: Math.max(30, Number(process.env.MAILBOX_POLL_INTERVAL_SEC || 120) || 120),
      autoReasonOnInbound: true,
      autoReplyEnabled: true,
      autoSendSiteProgressEmail: true,
      progressReportRecipients: '',
      reportedProgressKeys: [],
    };
  }
  if (typeof state.emailGateway.autoReplyEnabled !== 'boolean') {
    state.emailGateway.autoReplyEnabled = true;
  }
  if (typeof state.emailGateway.autoSendSiteProgressEmail !== 'boolean') {
    state.emailGateway.autoSendSiteProgressEmail = true;
  }
  if (typeof state.emailGateway.progressReportRecipients !== 'string') {
    state.emailGateway.progressReportRecipients = '';
  }
  if (!Array.isArray(state.emailGateway.reportedProgressKeys)) {
    state.emailGateway.reportedProgressKeys = [];
  }
  if (!Array.isArray(state.emailContacts)) {
    state.emailContacts = [];
  }
  if (!Array.isArray(state.emailMessages)) {
    state.emailMessages = [];
  }
  return state.emailGateway;
}

function getAuthorizedContacts(): EmailContact[] {
  ensureEmailGatewayState();
  return state.emailContacts ?? [];
}

function findAuthorizedContactByEmail(email: string): EmailContact | undefined {
  const needle = email.trim().toLowerCase();
  if (!needle) return undefined;
  return getAuthorizedContacts().find((c) => c.email.trim().toLowerCase() === needle);
}

function getPublicEmailStatus(): EmailGatewayRuntimeStatus {
  const creds = resolveMailboxEnvConfig();
  const cfg = ensureEmailGatewayState();
  return {
    configured: creds.configured,
    maskedEmail: creds.maskedEmail,
    imapHost: creds.imapHost,
    imapPort: creds.imapPort,
    smtpHost: creds.smtpHost,
    smtpPort: creds.smtpPort,
    providerLabel: creds.providerLabel,
    missingEnvVars: creds.missingEnvVars,
    config: cfg,
  };
}

function createSmtpTransporter(creds: ResolvedMailboxCreds) {
  return nodemailer.createTransport({
    host: creds.smtpHost,
    port: creds.smtpPort,
    secure: creds.smtpPort === 465,
    requireTLS: creds.smtpPort !== 465,
    auth: {
      user: creds.email,
      pass: creds.password,
    },
    connectionTimeout: 8000,
    greetingTimeout: 7000,
    socketTimeout: 10000,
  });
}

function createImapClient(creds: ResolvedMailboxCreds) {
  const client = new ImapFlow({
    host: creds.imapHost,
    port: creds.imapPort,
    secure: creds.imapPort === 993,
    auth: {
      user: creds.email,
      pass: creds.password,
    },
    connectionTimeout: 8000,
    greetingTimeout: 7000,
    socketTimeout: 15000,
    logger: false,
  });
  client.on('error', (err) => {
    console.warn('IMAP client error:', err instanceof Error ? err.message : err);
  });
  return client;
}

function recordEmailAuditEntry(entry: EmailMessageRecord) {
  ensureEmailGatewayState();
  state.emailMessages!.unshift(entry);
  if (state.emailMessages!.length > 200) {
    state.emailMessages = state.emailMessages!.slice(0, 200);
  }
}

async function sendStandaloneEmail(params: {
  to: string | string[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  attachments?: { filename: string; content: string | Buffer; contentType?: string }[];
  linkedReportId?: string;
  linkedMeetingId?: string;
  sentByLabel?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string | string[];
  repliedMessageId?: string;
}): Promise<EmailMessageRecord> {
  const creds = resolveMailboxEnvConfig();
  const cfg = ensureEmailGatewayState();

  const contacts = getAuthorizedContacts();
  if (contacts.length === 0) {
    throw new Error(
      'Contacts Directory is empty. Add at least one authorized contact (Name, Email, Role) before sending email.'
    );
  }

  const rawTargets =
    (typeof params.to === 'string' && params.to.trim()) ||
    (Array.isArray(params.to) && params.to.length > 0)
      ? params.to
      : cfg.defaultRecipients;

  const recipients = parseRecipientEmails(rawTargets);
  if (recipients.length === 0) {
    throw new Error('Select at least one authorized contact from the Contacts Directory.');
  }

  const allowedSet = new Set(contacts.map((c) => c.email.trim().toLowerCase()));
  const unauthorized = recipients.filter((addr) => !allowedSet.has(addr.toLowerCase()));
  if (unauthorized.length > 0) {
    throw new Error(
      `PMO Director policy blocked outbound email: ${unauthorized.join(', ')} not found in Contacts Directory.`
    );
  }

  if (!creds.configured) {
    throw new Error(
      `Standalone mailbox is not configured. Set ${creds.missingEnvVars.join(', ')} in Settings > Secrets.`
    );
  }

  const cleanSubject = sanitizeHeaderField(params.subject || 'PMO-Digital Twin Dispatch', 180);
  const cleanFromName = sanitizeHeaderField(cfg.fromName || 'PMO-Digital Twin', 80);
  const ts = nowTimestamp();
  const auditId = `EML-OUT-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`;

  const safeHtml =
    params.htmlBody ||
    `<div style="font-family:sans-serif;font-size:14px;line-height:1.5;color:#0f172a;max-width:680px;">
      <div style="font-size:12px;color:#1d4ed8;font-weight:600;margin-bottom:6px;">${escapeHtml(state.projectName)} (${escapeHtml(state.projectCode)})</div>
      <h2 style="font-size:18px;margin:0 0 12px 0;color:#0f172a;">${escapeHtml(cleanSubject)}</h2>
      <div style="white-space:pre-wrap;color:#334155;">${escapeHtml(params.textBody)}</div>
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;" />
      <div style="font-size:11px;color:#64748b;">Sent by ${escapeHtml(params.sentByLabel || cleanFromName)} via Standalone SMTP Mailbox</div>
    </div>`;

  const transporter = createSmtpTransporter(creds);
  const refList = Array.isArray(params.references)
    ? params.references.map((r) => sanitizeHeaderField(r, 220)).filter(Boolean)
    : params.references
      ? [sanitizeHeaderField(params.references, 600)].filter(Boolean)
      : [];

  try {
    const cleanInReplyTo = params.inReplyTo ? sanitizeHeaderField(params.inReplyTo, 220) : undefined;
    const info = await transporter.sendMail({
      from: `"${cleanFromName}" <${creds.email}>`,
      to: recipients.join(', '),
      subject: cleanSubject,
      text: params.textBody,
      html: safeHtml,
      inReplyTo: cleanInReplyTo,
      references: refList.length > 0 ? refList.join(' ') : undefined,
      headers: {
        'X-PMO-Twin-Outbound': '1',
      },
      attachments: params.attachments,
    });

    const outMsgId = String(info.messageId || auditId);
    const record: EmailMessageRecord = {
      id: auditId,
      direction: 'outbound',
      messageId: outMsgId,
      threadId: params.threadId || cleanInReplyTo || outMsgId,
      inReplyTo: cleanInReplyTo,
      references: refList.length > 0 ? refList : undefined,
      from: creds.email,
      to: recipients,
      subject: cleanSubject,
      bodyPreview: params.textBody.slice(0, 260),
      bodyFull: params.textBody.slice(0, 6000),
      timestamp: ts,
      status: 'Sent',
      attachmentNames: params.attachments?.map((a) => a.filename),
      linkedReportId: params.linkedReportId,
      linkedMeetingId: params.linkedMeetingId,
      repliedMessageId: params.repliedMessageId,
    };
    recordEmailAuditEntry(record);

    const emailConn = state.connectors.find((c) => c.id === 'src-email');
    if (emailConn) {
      emailConn.lastSync = ts;
      emailConn.status = 'Connected';
    }
    cfg.lastError = undefined;
    recordTransaction({
      actor: params.sentByLabel || cleanFromName,
      actorType: 'System',
      category: 'Email Dispatch',
      action: 'Send Outbound Email',
      targetType: 'Email Message',
      targetId: record.id,
      targetTitle: cleanSubject,
      decision: 'Sent',
      details: `Dispatched to ${recipients.join(', ')}${params.linkedReportId ? ` · Report ${params.linkedReportId}` : ''}.`,
    });
    return record;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const failedRec: EmailMessageRecord = {
      id: auditId,
      direction: 'outbound',
      messageId: auditId,
      threadId: params.threadId,
      inReplyTo: params.inReplyTo,
      references: refList.length > 0 ? refList : undefined,
      from: creds.email,
      to: recipients,
      subject: cleanSubject,
      bodyPreview: params.textBody.slice(0, 260),
      bodyFull: params.textBody.slice(0, 6000),
      timestamp: ts,
      status: 'Failed',
      linkedReportId: params.linkedReportId,
      linkedMeetingId: params.linkedMeetingId,
      repliedMessageId: params.repliedMessageId,
      error: msg.slice(0, 220),
    };
    recordEmailAuditEntry(failedRec);
    cfg.lastError = msg.slice(0, 220);
    throw new Error(`SMTP send failed: ${msg}`);
  }
}

function resolveApprovedProgressRecipients(): string[] {
  const cfg = ensureEmailGatewayState();
  const contacts = getAuthorizedContacts();
  if (contacts.length === 0) return [];
  const allowedSet = new Set(contacts.map((c) => c.email.trim().toLowerCase()));

  const specificProgress = parseRecipientEmails(cfg.progressReportRecipients || '').filter((addr) =>
    allowedSet.has(addr.toLowerCase())
  );
  if (specificProgress.length > 0) return specificProgress;

  const defaultExec = parseRecipientEmails(cfg.defaultRecipients || '').filter((addr) =>
    allowedSet.has(addr.toLowerCase())
  );
  if (defaultExec.length > 0) return defaultExec;

  return contacts.map((c) => c.email.trim()).filter((addr) => allowedSet.has(addr.toLowerCase()));
}

function recordReportedProgressKeys(keys: string[]) {
  const cfg = ensureEmailGatewayState();
  const existing = new Set(cfg.reportedProgressKeys ?? []);
  for (const k of keys) {
    if (k && k.trim()) existing.add(k.trim());
  }
  cfg.reportedProgressKeys = Array.from(existing).slice(-300);
}

function flagProgressAsReported(params: {
  evidenceItems?: SiteVisualEvidence[];
  report?: ExecutiveReport;
  kbDoc?: KBDocument;
  chain?: ReasoningChain;
  dedupeKeys: string[];
  reportedAt: string;
  emailStatus: 'Sent' | 'Skipped' | 'Failed';
  emailRecord?: EmailMessageRecord;
  note: string;
}) {
  const { evidenceItems = [], report, kbDoc, chain, dedupeKeys, reportedAt, emailStatus, emailRecord, note } = params;
  for (const ev of evidenceItems) {
    ev.progressReported = true;
    ev.progressReportedAt = reportedAt;
    ev.progressEmailStatus = emailStatus;
    if (emailRecord) {
      ev.progressEmailId = emailRecord.id;
      ev.progressEmailRecipients = emailRecord.to;
    }
    ev.progressEmailNote = note.slice(0, 220);
  }
  if (report) {
    report.progressReported = true;
    report.progressReportedAt = reportedAt;
    report.progressEmailSent = emailStatus === 'Sent';
    if (emailRecord) {
      report.progressEmailId = emailRecord.id;
      report.progressEmailSentAt = reportedAt;
      report.progressEmailRecipients = emailRecord.to;
    }
    report.progressEmailNote = note.slice(0, 220);
  }
  if (kbDoc) {
    kbDoc.progressReported = true;
    kbDoc.progressReportedAt = reportedAt;
    kbDoc.progressEmailStatus = emailStatus;
    if (emailRecord) {
      kbDoc.progressEmailId = emailRecord.id;
    }
  }
  if (chain) {
    chain.progressReported = true;
    chain.progressReportedAt = reportedAt;
    chain.progressEmailStatus = emailStatus;
    if (emailRecord) {
      chain.progressEmailId = emailRecord.id;
    }
  }
  recordReportedProgressKeys([
    ...dedupeKeys,
    ...evidenceItems.map((e) => `ev:${e.id}`),
    ...(report ? [`rpt:${report.id}`] : []),
    ...(kbDoc ? [`kb:${kbDoc.id}`] : []),
    ...(chain ? [`rsn:${chain.id}`] : []),
  ]);
}

async function dispatchSiteProgressEmailIfNeeded(params: {
  dedupeKeys: string[];
  batchId?: string;
  evidenceItems?: SiteVisualEvidence[];
  report?: ExecutiveReport;
  kbDoc?: KBDocument;
  chain?: ReasoningChain;
  sourceLabel?: string;
  summaryTitle?: string;
  summaryText?: string;
  area?: string;
  contractor?: string;
}): Promise<ProgressEmailDispatchResult> {
  const cfg = ensureEmailGatewayState();
  const creds = resolveMailboxEnvConfig();
  const evidenceItems = params.evidenceItems ?? [];
  const report = params.report;
  const kbDoc = params.kbDoc;
  const chain = params.chain;

  const reportedSet = new Set(cfg.reportedProgressKeys ?? []);
  const allKeys = [
    ...params.dedupeKeys,
    ...evidenceItems.map((e) => `ev:${e.id}`),
    ...(report ? [`rpt:${report.id}`] : []),
    ...(kbDoc ? [`kb:${kbDoc.id}`] : []),
    ...(chain ? [`rsn:${chain.id}`] : []),
  ].filter(Boolean);

  const alreadyFlagged =
    allKeys.some((k) => reportedSet.has(k)) ||
    Boolean(report?.progressReported || report?.progressEmailSent) ||
    Boolean(kbDoc?.progressReported) ||
    Boolean(chain?.progressReported) ||
    (evidenceItems.length > 0 && evidenceItems.every((e) => e.progressReported === true));

  if (alreadyFlagged) {
    const firstEv = evidenceItems.find((e) => e.progressReported);
    return {
      status: 'already_reported',
      recipients: report?.progressEmailRecipients ?? firstEv?.progressEmailRecipients ?? [],
      emailRecordId: report?.progressEmailId ?? firstEv?.progressEmailId ?? kbDoc?.progressEmailId ?? chain?.progressEmailId,
      reportId: report?.id,
      reportedAt: report?.progressReportedAt ?? firstEv?.progressReportedAt ?? kbDoc?.progressReportedAt ?? chain?.progressReportedAt,
      message: 'Site progress was already flagged as reported; duplicate email dispatch skipped.',
    };
  }

  const ts = nowTimestamp();
  const approvedRecipients = resolveApprovedProgressRecipients();

  if (cfg.autoSendSiteProgressEmail === false) {
    const note = 'Automatic site progress email is disabled in Mailbox Policy.';
    flagProgressAsReported({
      evidenceItems,
      report,
      kbDoc,
      chain,
      dedupeKeys: params.dedupeKeys,
      reportedAt: ts,
      emailStatus: 'Skipped',
      note,
    });
    return {
      status: 'skipped',
      recipients: approvedRecipients,
      reportId: report?.id,
      reportedAt: ts,
      message: `${note} Progress flagged as reported.`,
    };
  }

  if (approvedRecipients.length === 0) {
    const note = 'No approved recipients in Contacts Directory.';
    flagProgressAsReported({
      evidenceItems,
      report,
      kbDoc,
      chain,
      dedupeKeys: params.dedupeKeys,
      reportedAt: ts,
      emailStatus: 'Skipped',
      note,
    });
    return {
      status: 'skipped',
      recipients: [],
      reportId: report?.id,
      reportedAt: ts,
      message: `${note} Add authorized contacts in Data Collection > Email Gateway to enable email alerts.`,
    };
  }

  if (!creds.configured) {
    const note = `Standalone SMTP mailbox not configured (${creds.missingEnvVars.join(', ')}).`;
    flagProgressAsReported({
      evidenceItems,
      report,
      kbDoc,
      chain,
      dedupeKeys: params.dedupeKeys,
      reportedAt: ts,
      emailStatus: 'Skipped',
      note,
    });
    return {
      status: 'skipped',
      recipients: approvedRecipients,
      reportId: report?.id,
      reportedAt: ts,
      message: `${note} Progress flagged as reported.`,
    };
  }

  // Build subject, text body, escaped HTML body, and optional Markdown report attachment
  let subject = `[Site Progress Reported · ${state.projectCode}] `;
  let textBody = '';
  let htmlBody = '';
  const attachments: { filename: string; content: string | Buffer; contentType?: string }[] = [];

  if (report) {
    subject += `${report.headlineStatus}: ${report.title}`;
    const pdfReport = await buildExecutiveReportPdfBuffer({
      report,
      projectName: state.projectName,
      projectCode: state.projectCode,
      evidenceItems,
      batchId: params.batchId,
    });

    attachments.push({
      filename: pdfReport.fileName,
      content: pdfReport.buffer,
      contentType: 'application/pdf',
    });

    textBody = [
      `Site Progress Reported — ${state.projectName} (${state.projectCode})`,
      report.title,
      `Report ID: ${report.id} | Status: ${report.headlineStatus} | Source: ${params.sourceLabel || 'Site Progress Ingestion'}`,
      '',
      'Executive Summary:',
      report.summary,
      '',
      evidenceItems.length > 0
        ? `Ingested Captures (${evidenceItems.length}):\n${evidenceItems
            .map(
              (ev) =>
                `- [${ev.kbRef}] ${ev.title} (${ev.area}, ${ev.contractor}) — ${ev.changeDetectionSummary || 'Evaluated'}${
                  ev.crossCheck
                    ? `\n  Cross-Check: Scope = ${ev.crossCheck.scopeConformance} | Schedule = ${ev.crossCheck.scheduleAlignment}${
                        typeof ev.crossCheck.scheduleVarianceDays === 'number'
                          ? ` (${ev.crossCheck.scheduleVarianceDays > 0 ? `+${ev.crossCheck.scheduleVarianceDays}` : ev.crossCheck.scheduleVarianceDays}d)`
                          : ''
                      }`
                    : ''
                }`
            )
            .join('\n')}\n`
        : '',
      'Key Findings:',
      ...report.highlights.map((h, i) => `${i + 1}. ${h}`),
    ]
      .filter(Boolean)
      .join('\n');

    htmlBody = `<div style="font-family:sans-serif;max-width:680px;color:#0f172a;line-height:1.5;">
      <div style="font-size:12px;color:#1d4ed8;font-weight:600;">${escapeHtml(state.projectName)} · ${escapeHtml(state.projectCode)} · Site Progress Reported</div>
      <h2 style="font-size:18px;margin:6px 0 4px 0;">${escapeHtml(report.title)}</h2>
      <div style="font-size:12px;color:#64748b;margin-bottom:14px;">${escapeHtml(report.id)} · ${escapeHtml(params.batchId || report.cadence)} · Status: <strong>${escapeHtml(report.headlineStatus)}</strong></div>
      <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">
        <tr>
          ${report.metrics
            .map(
              (m) => `<td style="border:1px solid #e2e8f0;padding:8px 10px;background:#f8fafc;">
                <div style="font-size:11px;color:#64748b;">${escapeHtml(m.label)}</div>
                <div style="font-size:15px;font-weight:700;color:#0f172a;">${escapeHtml(m.value)}</div>
                <div style="font-size:11px;color:#475569;">${escapeHtml(m.delta)}</div>
              </td>`
            )
            .join('')}
        </tr>
      </table>
      <h3 style="font-size:13px;margin:0 0 6px 0;">Executive Summary</h3>
      <p style="font-size:13px;color:#334155;margin:0 0 14px 0;">${escapeHtml(report.summary)}</p>
      ${
        evidenceItems.length > 0
          ? `<h3 style="font-size:13px;margin:0 0 6px 0;">Ingested Site Captures (${evidenceItems.length})</h3>
             <ul style="font-size:12px;color:#334155;padding-left:18px;margin:0 0 14px 0;">
               ${evidenceItems
                 .map(
                   (ev) =>
                     `<li style="margin-bottom:6px;"><strong>${escapeHtml(ev.kbRef)}</strong> · ${escapeHtml(ev.title)} (${escapeHtml(ev.area)}) — ${escapeHtml(ev.changeDetectionSummary || 'Evaluated')}${
                       ev.crossCheck
                         ? `<br/><span style="color:#475569;">Cross-Check: <strong>${escapeHtml(ev.crossCheck.scopeConformance)}</strong> · <strong>${escapeHtml(ev.crossCheck.scheduleAlignment)}</strong>${
                             typeof ev.crossCheck.scheduleVarianceDays === 'number'
                               ? ` (${escapeHtml(String(ev.crossCheck.scheduleVarianceDays > 0 ? `+${ev.crossCheck.scheduleVarianceDays}` : ev.crossCheck.scheduleVarianceDays))}d)`
                               : ''
                           }</span>`
                         : ''
                     }</li>`
                 )
                 .join('')}
             </ul>`
          : ''
      }
      <h3 style="font-size:13px;margin:0 0 6px 0;">Key Findings &amp; Directives</h3>
      <ul style="font-size:13px;color:#334155;padding-left:18px;margin:0;">
        ${report.highlights.map((h) => `<li style="margin-bottom:4px;">${escapeHtml(h)}</li>`).join('')}
      </ul>
    </div>`;
  } else if (evidenceItems.length > 0) {
    const primary = evidenceItems[0];
    subject +=
      evidenceItems.length > 1
        ? `${evidenceItems.length} Site Captures Ingested (${primary.area})`
        : `${primary.title} (${primary.area})`;
    textBody = [
      `Site Progress Reported — ${state.projectName} (${state.projectCode})`,
      `Batch: ${params.batchId || 'Single Capture'} | Source: ${params.sourceLabel || 'Site Capture Workspace'}`,
      `Ingested Captures (${evidenceItems.length}):`,
      ...evidenceItems.map(
        (ev) =>
          `- [${ev.kbRef}] ${ev.title} | Area: ${ev.area} | Contractor: ${ev.contractor} | Status: ${ev.baseCaseStatus || 'Ingested'}\n  Summary: ${ev.changeDetectionSummary || 'Site progress capture ingested into Knowledge Base.'}${
            ev.crossCheck
              ? `\n  Cross-Check: Scope = ${ev.crossCheck.scopeConformance} | Schedule = ${ev.crossCheck.scheduleAlignment}${
                  typeof ev.crossCheck.scheduleVarianceDays === 'number'
                    ? ` (${ev.crossCheck.scheduleVarianceDays > 0 ? `+${ev.crossCheck.scheduleVarianceDays}` : ev.crossCheck.scheduleVarianceDays}d)`
                    : ''
                }`
              : ''
          }`
      ),
    ].join('\n');

    htmlBody = `<div style="font-family:sans-serif;max-width:680px;color:#0f172a;line-height:1.5;">
      <div style="font-size:12px;color:#1d4ed8;font-weight:600;">${escapeHtml(state.projectName)} · ${escapeHtml(state.projectCode)} · Site Progress Reported</div>
      <h2 style="font-size:18px;margin:6px 0 10px 0;">${escapeHtml(
        evidenceItems.length > 1 ? `${evidenceItems.length} Site Progress Captures Ingested` : primary.title
      )}</h2>
      <ul style="font-size:13px;color:#334155;padding-left:18px;margin:0;">
        ${evidenceItems
          .map(
            (ev) =>
              `<li style="margin-bottom:8px;"><strong>${escapeHtml(ev.kbRef)}</strong> · ${escapeHtml(ev.title)} (${escapeHtml(ev.area)} · ${escapeHtml(ev.contractor)})<br/>${escapeHtml(ev.changeDetectionSummary || 'Ingested into Knowledge Base.')}${
                ev.crossCheck
                  ? `<br/><span style="font-size:12px;color:#475569;">Cross-Check: <strong>${escapeHtml(ev.crossCheck.scopeConformance)}</strong> · <strong>${escapeHtml(ev.crossCheck.scheduleAlignment)}</strong></span>`
                  : ''
              }</li>`
          )
          .join('')}
      </ul>
    </div>`;
  } else {
    const cleanTitle = params.summaryTitle || kbDoc?.title || chain?.eventTitle || 'Site Progress Input Ingested';
    const cleanSummary = params.summaryText || kbDoc?.excerpt || chain?.executiveSummary || 'Site progress record ingested into Knowledge Base.';
    const cleanArea = params.area || kbDoc?.area || chain?.area || 'Project-Wide';
    const cleanContractor = params.contractor || kbDoc?.contractor || chain?.contractor || 'Project Team';
    const refId = kbDoc?.id || chain?.id || 'PROGRESS';
    const crossCheckText = chain?.crossCheck
      ? `Scope: ${chain.crossCheck.scopeConformance} | Schedule: ${chain.crossCheck.scheduleAlignment}${
          typeof chain.crossCheck.scheduleVarianceDays === 'number'
            ? ` (${chain.crossCheck.scheduleVarianceDays > 0 ? `+${chain.crossCheck.scheduleVarianceDays}` : chain.crossCheck.scheduleVarianceDays}d)`
            : ''
        }`
      : '';
    subject += cleanTitle;
    textBody = [
      `Site Progress Reported — ${state.projectName} (${state.projectCode})`,
      `Reference: ${refId} | Area: ${cleanArea} | Contractor: ${cleanContractor}`,
      `Source: ${params.sourceLabel || 'Project Knowledge Base'}`,
      ...(crossCheckText ? [`Scope & Schedule Cross-Check: ${crossCheckText}`] : []),
      '',
      'Summary:',
      cleanSummary,
    ].join('\n');
    htmlBody = `<div style="font-family:sans-serif;max-width:680px;color:#0f172a;line-height:1.5;">
      <div style="font-size:12px;color:#1d4ed8;font-weight:600;">${escapeHtml(state.projectName)} · ${escapeHtml(state.projectCode)} · Site Progress Reported</div>
      <h2 style="font-size:18px;margin:6px 0 4px 0;">${escapeHtml(cleanTitle)}</h2>
      <div style="font-size:12px;color:#64748b;margin-bottom:12px;">Ref: ${escapeHtml(refId)} · ${escapeHtml(cleanArea)} · ${escapeHtml(cleanContractor)}</div>
      ${
        crossCheckText
          ? `<div style="font-size:12px;color:#334155;margin-bottom:10px;"><strong>Cross-Check:</strong> ${escapeHtml(crossCheckText)}</div>`
          : ''
      }
      <p style="font-size:13px;color:#334155;margin:0;">${escapeHtml(cleanSummary)}</p>
    </div>`;
  }

  try {
    const record = await sendStandaloneEmail({
      to: approvedRecipients,
      subject,
      textBody,
      htmlBody,
      attachments: attachments.length > 0 ? attachments : undefined,
      linkedReportId: report?.id,
      sentByLabel: 'PMO Site Progress Dispatch',
    });

    flagProgressAsReported({
      evidenceItems,
      report,
      kbDoc,
      chain,
      dedupeKeys: params.dedupeKeys,
      reportedAt: ts,
      emailStatus: 'Sent',
      emailRecord: record,
      note: `Sent to ${record.to.join(', ')} (${record.id})`,
    });

    return {
      status: 'sent',
      recipients: record.to,
      emailRecordId: record.id,
      reportId: report?.id,
      reportedAt: ts,
      message: `Site progress reported & emailed to ${record.to.length} approved recipient(s): ${record.to.join(', ')} (Audit ID: ${record.id}).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    flagProgressAsReported({
      evidenceItems,
      report,
      kbDoc,
      chain,
      dedupeKeys: params.dedupeKeys,
      reportedAt: ts,
      emailStatus: 'Failed',
      note: msg,
    });
    return {
      status: 'failed',
      recipients: approvedRecipients,
      reportId: report?.id,
      reportedAt: ts,
      message: `Progress flagged as reported, but email delivery failed: ${msg}`,
    };
  }
}

function ensureMeetingSessionsState(): MeetingSession[] {
  if (!Array.isArray(state.meetingSessions)) {
    state.meetingSessions = [];
  }
  return state.meetingSessions;
}

function ensureMeetingBotSettings(): MeetingBotSettings {
  const caps = getMeetingBrowserCapabilities();
  if (!state.meetingBotSettings) {
    state.meetingBotSettings = {
      browserMode: caps.defaultMode,
      usePersistentProfile: true,
      preferredBrowser: 'auto',
    };
  }
  return state.meetingBotSettings;
}

async function createAndMaybeJoinMeeting(params: {
  joinUrl: string;
  title?: string;
  botDisplayName?: string;
  browserMode?: MeetingBrowserMode;
  scheduledStart?: string;
  scheduledEnd?: string;
  source: 'Email Invite' | 'Manual Join';
  organizerEmail?: string;
  organizerName?: string;
  sourceEmailId?: string;
  emailThreadId?: string;
  emailMessageId?: string;
}): Promise<MeetingSession> {
  const validated = validateAndNormalizeMeetingUrl(params.joinUrl);
  if (!validated.valid) {
    throw new Error(validated.error || 'Invalid online meeting link.');
  }

  const sessions = ensureMeetingSessionsState();
  const existingSame = sessions.find(
    (s) =>
      (s.joinUrl === validated.normalizedUrl || (params.emailMessageId && s.emailMessageId === params.emailMessageId)) &&
      (s.status === 'Scheduled' || s.status === 'Joining' || s.status === 'Waiting in Lobby' || s.status === 'Admitted & Recording')
  );
  if (existingSame) {
    return existingSame;
  }

  const startMs = params.scheduledStart ? Date.parse(params.scheduledStart) : NaN;
  const shouldScheduleForFuture = !Number.isNaN(startMs) && startMs > Date.now() + 3 * 60 * 1000;

  if (!shouldScheduleForFuture && getActiveMeetingBotCount() >= 2) {
    throw new Error(
      'Maximum concurrent meeting bot limit (2 active browser sessions) reached to protect container memory. Please leave an active session before starting another.'
    );
  }

  const botSettings = ensureMeetingBotSettings();
  const chosenMode: MeetingBrowserMode = params.browserMode ?? botSettings.browserMode;

  const id = `MTG-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`;

  const session: MeetingSession = {
    id,
    title: (params.title || `${validated.platform} Project Meeting`).trim().slice(0, 160),
    platform: validated.platform,
    joinUrl: validated.normalizedUrl,
    botDisplayName: (params.botDisplayName || state.emailGateway?.fromName || 'PMO Director Twin').trim().slice(0, 60),
    browserMode: chosenMode,
    organizerEmail: params.organizerEmail,
    organizerName: params.organizerName,
    scheduledStart: params.scheduledStart,
    scheduledEnd: params.scheduledEnd,
    status: shouldScheduleForFuture ? 'Scheduled' : 'Joining',
    statusDetail: shouldScheduleForFuture
      ? `Scheduled ${chosenMode === 'desktop' ? 'real desktop browser' : 'headless browser'} attendance for ${formatTimestampInTimeZone(new Date(startMs))} ${getTimeZoneShortLabel(new Date(startMs))}.`
      : `Dispatching ${chosenMode === 'desktop' ? 'real desktop browser' : 'headless Chromium'} bot to ${validated.platform}...`,
    source: params.source,
    sourceEmailId: params.sourceEmailId,
    emailThreadId: params.emailThreadId,
    emailMessageId: params.emailMessageId,
    transcriptSegments: [],
  };

  sessions.unshift(session);
  if (sessions.length > 40) {
    state.meetingSessions = sessions.slice(0, 40);
  }
  persistState();

  if (!shouldScheduleForFuture) {
    const ai = process.env.GEMINI_API_KEY?.trim() ? getGeminiClient() : null;
    void startMeetingBotSession({
      session,
      settings: { ...botSettings, browserMode: chosenMode },
      ai,
      generateWithRetry: generateContentWithRetry,
      saveMedia: saveMediaToDisk,
      nowTimestamp,
      onStateChanged: () => persistState(),
      onAutoFinalize: async (sid) => {
        await finalizeMeetingSessionCore(sid);
      },
    });
  }

  return session;
}

const finalizingMeetings = new Set<string>();

async function finalizeMeetingSessionCore(sessionId: string): Promise<MeetingSession> {
  const sessions = ensureMeetingSessionsState();
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) {
    throw new Error('Meeting session not found.');
  }

  if (finalizingMeetings.has(sessionId)) {
    return session;
  }
  finalizingMeetings.add(sessionId);

  try {
    const { finalScreenshotPart, combinedTranscript } = await stopMeetingBotRuntime({
      session,
      saveMedia: saveMediaToDisk,
      nowTimestamp,
    });

    if (session.momKbDocId) {
      persistState();
      return session;
    }

    const hasTranscript = combinedTranscript.trim().length > 0;
    if ((hasTranscript || finalScreenshotPart) && process.env.GEMINI_API_KEY?.trim()) {
      try {
        const ai = getGeminiClient();
        const promptParts: Part[] = [];
        if (finalScreenshotPart) promptParts.push(finalScreenshotPart);
        promptParts.push({
          text: `Synthesize formal PMO Minutes of Meeting (MoM) for "${session.title}" (${session.platform}) on project "${state.projectName}" (${state.projectCode}).
Meeting Source: ${session.source} ${session.organizerName ? `· Organizer: ${session.organizerName}` : ''}
Bot Status: ${session.status} (${session.statusDetail})

Captured Live Audio Transcript:
${combinedTranscript || '(No spoken audio captured before leaving; rely on captured screen state if visible.)'}

Return strict JSON with:
- executiveSummary (2-4 factual sentences based ONLY on transcript/screen)
- keyDecisions (array of strings)
- actionItems (array of objects: title, assignedTo, priority "Critical"|"High"|"Standard")
- risksOrImpacts (array of strings)`,
        });

        const resp = await generateContentWithRetry(ai, {
          contents: { parts: promptParts },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                executiveSummary: { type: Type.STRING },
                keyDecisions: { type: Type.ARRAY, items: { type: Type.STRING } },
                actionItems: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      assignedTo: { type: Type.STRING },
                      priority: { type: Type.STRING },
                    },
                    required: ['title', 'assignedTo', 'priority'],
                  },
                },
                risksOrImpacts: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['executiveSummary', 'keyDecisions', 'actionItems', 'risksOrImpacts'],
            },
          },
        });

        const parsed = parseModelJson(resp.text);
        const execSummary = String(parsed.executiveSummary || 'Meeting session concluded.');
        const decisions = Array.isArray(parsed.keyDecisions) ? parsed.keyDecisions.map(String) : [];
        const risks = Array.isArray(parsed.risksOrImpacts) ? parsed.risksOrImpacts.map(String) : [];
        const rawActions = Array.isArray(parsed.actionItems) ? parsed.actionItems : [];

        const createdTaskIds: string[] = [];
        for (const rawAct of rawActions.slice(0, 6)) {
          if (!rawAct || typeof rawAct !== 'object') continue;
          const actObj = rawAct as Record<string, unknown>;
          const actTitle = String(actObj.title || '').trim();
          if (!actTitle) continue;
          const actOwner = String(actObj.assignedTo || session.organizerName || 'PMO Team').trim().slice(0, 80);
          const rawPrio = String(actObj.priority || 'Standard');
          const priority: AutonomousTask['priority'] =
            rawPrio === 'Critical' || rawPrio === 'High' || rawPrio === 'Standard' ? rawPrio : 'Standard';
          const taskId = `TSK-${800 + state.tasks.length + 1}`;
          state.tasks.unshift({
            id: taskId,
            title: `[Meeting ${session.id}] ${actTitle}`.slice(0, 180),
            assignedTo: actOwner,
            createdByAgent: 'PMO Director Agent (Meeting Bot)',
            priority,
            dueDate: addDays(5),
            status: 'Open',
            sourceEventId: session.id,
          });
          createdTaskIds.push(taskId);
        }

        const momText = [
          `Minutes of Meeting — ${session.title}`,
          `Platform: ${session.platform} | Status: ${session.status} | Ended: ${session.endedAt || nowTimestamp()}`,
          '',
          `Executive Summary:\n${execSummary}`,
          decisions.length > 0 ? `\nKey Decisions:\n${decisions.map((d) => `- ${d}`).join('\n')}` : '',
          createdTaskIds.length > 0 ? `\nCreated PMO Tasks: ${createdTaskIds.join(', ')}` : '',
          risks.length > 0 ? `\nRisks / Schedule / Cost Impacts:\n${risks.map((r) => `- ${r}`).join('\n')}` : '',
          combinedTranscript ? `\nTranscript Log:\n${combinedTranscript.slice(0, 8000)}` : '',
        ]
          .filter(Boolean)
          .join('\n');

        const kbId = `KB-20-${Math.floor(1000 + Math.random() * 9000)}`;
        state.kbDocuments.unshift({
          id: kbId,
          folderNumber: '20',
          folderName: 'Meeting Minutes',
          title: `MoM: ${session.title} (${session.platform})`,
          classification: 'Online Meeting Minutes & Transcript',
          metadataSummary: `Attended by ${session.botDisplayName} · ${session.transcriptSegments.length} audio segment(s)`,
          revision: 'MoM 01',
          discipline: 'PMO Governance & Meetings',
          contractor: session.organizerName || 'Project Stakeholders',
          area: 'Project-Wide',
          date: todayDate(),
          status: 'Under Review',
          sourceChannel: `Meeting Bot (${session.platform})`,
          inputCategory: 'I',
          linkedAgents: ['Communications Agent', 'PMO Director Agent', 'Schedule Agent'],
          excerpt: execSummary.slice(0, 220),
          fileUrl: session.recordingAudioUrl || session.lastSnapshotUrl,
          textPreview: momText.slice(0, 14000),
        });

        session.momKbDocId = kbId;
        session.momSummary = execSummary;
        session.createdTaskIds = createdTaskIds;

        // Email MoM back to organizer / directory recipients if SMTP & autoReply are configured
        const cfg = ensureEmailGatewayState();
        const emailTarget = session.organizerEmail || cfg.defaultRecipients;
        if (cfg.autoReplyEnabled !== false && emailTarget && getAuthorizedContacts().length > 0) {
          try {
            const momPdf = await buildTextDocumentPdfBuffer({
              title: `Minutes of Meeting: ${session.title}`,
              subtitle: `Session ${session.id} · ${session.platform} · Organized by ${session.organizerName || 'Project Stakeholders'}`,
              refCode: session.id,
              projectName: state.projectName,
              projectCode: state.projectCode,
              bodyText: momText,
              fileNameSlug: `mom-${session.id.toLowerCase()}`,
            });
            const emailed = await sendStandaloneEmail({
              to: emailTarget,
              subject: `Minutes of Meeting (${session.id}): ${session.title}`,
              textBody: momText,
              attachments: [
                {
                  filename: momPdf.fileName,
                  content: momPdf.buffer,
                  contentType: 'application/pdf',
                },
              ],
              sentByLabel: 'PMO Director Agent (Meeting Bot)',
              threadId: session.emailThreadId,
              inReplyTo: session.emailMessageId,
              references: session.emailMessageId,
              linkedMeetingId: session.id,
            });
            session.emailedMinutesRecordId = emailed.id;
          } catch (mailErr) {
            console.warn('Could not email MoM summary:', mailErr instanceof Error ? mailErr.message : mailErr);
          }
        }
      } catch (synErr) {
        session.momSummary = `Meeting ended (${session.statusDetail}). Minutes synthesis note: ${synErr instanceof Error ? synErr.message : String(synErr)}`;
      }
    } else {
      session.momSummary = session.momSummary || session.statusDetail;
    }

    persistState();
    return session;
  } finally {
    finalizingMeetings.delete(sessionId);
  }
}

async function runMultiAgentReasoningCore(params: {
  title: string;
  sourceSystem: string;
  inputCategory: InputCategoryCode;
  contractor: string;
  area: string;
  discipline: string;
  payload: string;
  existingKbDoc?: KBDocument;
  actor?: string;
}): Promise<{ chain: ReasoningChain; kbDoc: KBDocument }> {
  const { title, sourceSystem, inputCategory, contractor, area, discipline, payload, existingKbDoc, actor } = params;
  const ai = getGeminiClient();

  const baselineSnapshot = state.baselines
    .map((b) => `${b.domain}: Baseline=${b.baselineValue}, Actual=${b.currentActual}, Variance=${b.varianceText}`)
    .join('\n');

  const zoneCtx = buildZoneCrossCheckContext({ area, discipline });

  const systemPrompt = `You are the Autonomous Multi-Agent AI PMO Governance Mesh for "${state.projectName}" (${state.projectCode}).
Your 19 specialized agents include:
- Executive Layer: PMO Director Agent
- Project Controls Layer: Scope Agent, Schedule Agent, Cost Agent, Risk Agent
- Engineering Layer: Design Agent, BIM Agent, Technical Compliance Agent
- Construction Layer: Site Progress Agent, Material Agent, Equipment Agent, Resource Agent
- Governance Layer: Quality Agent, Safety Agent, Contract Agent, Commercial Agent, Configuration Agent
- Stakeholder Layer: Communications Agent, Meeting Agent

MANDATORY RULES:
1. ALL agents MUST ALWAYS refer to the live Project Knowledge Base (drawings, contracts, schedule, BOQ Folder 07, Approved Material List Folder 16, submittals, NCRs, site progress) before analyzing or reporting.
2. Scope Agent and Schedule Agent MUST jointly cross-check site inputs against the zone's linked drawings, approved project scope baseline, and active schedule activities to flag: (a) Out-of-Scope / unapproved work deviating from drawings/baseline, (b) Behind Schedule work past planned finish dates, or (c) Ahead of Schedule work executing before its planned window.
3. Material Agent & Cost Agent MUST recognize any construction materials/quantities mentioned or observed and compare against the Project BOQ (Folder 07) and Approved Material List (Folder 16). If Project BOQ or Approved Material List is marked NOT AVAILABLE in the Project KB, STILL list all identified materials & estimated quantities in "materialTakeoff.recognizedMaterials" and explicitly report "Comparison Not Applicable (Missing Project BOQ)" / "Comparison Not Applicable (Missing Approved Material List)" — NEVER fabricate BOQ lines.
4. Conclude with a Project Control Verdict ("Under Control", "Watch / Minor Variance", or "Out of Control") and rationale grounded in cited KB document IDs.`;

  const userPrompt = `NEW INCOMING INPUT:
Title: ${title}
Source System: ${sourceSystem}
Input Category: ${inputCategory}
Contractor: ${contractor}
Area: ${area}
Discipline: ${discipline}
Payload: ${payload}

CURRENT PROJECT BASELINES:
${baselineSnapshot}

${zoneCtx.promptBlock}

Return a structured JSON multi-agent cross-source reasoning result with 3 to 6 sequential agent reasoning steps ending with PMO Director Agent, a structured "crossCheck" verdict (including controlStatus and cited kbEvidenceRefs), a "materialTakeoff" block listing any materials/quantities (stating N/A if BOQ/Approved Materials are absent from KB), plus autonomous tasks, notifications, clarification requests, and register updates.`;

  const response = await generateContentWithRetry(ai, {
    contents: userPrompt,
    config: {
      systemInstruction: systemPrompt,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          classification: { type: Type.STRING },
          executiveSummary: { type: Type.STRING },
          controlStatus: {
            type: Type.STRING,
            description: 'Must be one of: "Under Control", "Watch / Minor Variance", "Out of Control"',
          },
          controlRationale: { type: Type.STRING },
          crossCheck: {
            type: Type.OBJECT,
            properties: {
              scopeConformance: {
                type: Type.STRING,
                description: 'Must be one of: "In Scope", "Partial / Deviation", "Out-of-Scope / Unapproved", "Insufficient Baseline"',
              },
              scopeSummary: { type: Type.STRING },
              outOfScopeFindings: { type: Type.STRING },
              scheduleAlignment: {
                type: Type.STRING,
                description: 'Must be one of: "On Schedule", "Behind Schedule", "Ahead of Schedule", "Insufficient Schedule"',
              },
              scheduleVarianceDays: {
                type: Type.INTEGER,
                description: 'Negative integer if days behind schedule, positive integer if days ahead of schedule, 0 if on schedule.',
              },
              scheduleSummary: { type: Type.STRING },
              matchedDrawingRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
              matchedActivityCodes: { type: Type.ARRAY, items: { type: Type.STRING } },
              matchedWbsNames: { type: Type.ARRAY, items: { type: Type.STRING } },
              kbEvidenceRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
              controlStatus: { type: Type.STRING },
              controlRationale: { type: Type.STRING },
              recommendedAction: { type: Type.STRING },
            },
            required: ['scopeConformance', 'scopeSummary', 'scheduleAlignment', 'scheduleSummary', 'matchedDrawingRefs', 'matchedActivityCodes'],
          },
          materialTakeoff: {
            type: Type.OBJECT,
            properties: {
              boqComparisonStatus: { type: Type.STRING },
              materialComplianceStatus: { type: Type.STRING },
              summary: { type: Type.STRING },
              recognizedMaterials: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    materialName: { type: Type.STRING },
                    category: { type: Type.STRING },
                    estimatedQuantity: { type: Type.STRING },
                    unit: { type: Type.STRING },
                    boqItemRef: { type: Type.STRING },
                    boqAuthorizedQty: { type: Type.STRING },
                    boqVarianceSummary: { type: Type.STRING },
                    approvedSpecRef: { type: Type.STRING },
                    complianceStatus: { type: Type.STRING },
                    notes: { type: Type.STRING },
                  },
                  required: ['materialName', 'category', 'estimatedQuantity', 'unit'],
                },
              },
            },
            required: ['boqComparisonStatus', 'materialComplianceStatus', 'summary', 'recognizedMaterials'],
          },
          steps: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                agentName: { type: Type.STRING },
                layer: { type: Type.STRING },
                triggerSignal: { type: Type.STRING },
                crossSourceEvidence: { type: Type.ARRAY, items: { type: Type.STRING } },
                assessment: { type: Type.STRING },
                severity: { type: Type.STRING },
              },
              required: ['agentName', 'layer', 'triggerSignal', 'crossSourceEvidence', 'assessment', 'severity'],
            },
          },
          tasks: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                assignedTo: { type: Type.STRING },
                createdByAgent: { type: Type.STRING },
                priority: { type: Type.STRING },
                dueDays: { type: Type.INTEGER },
              },
              required: ['title', 'assignedTo', 'createdByAgent', 'priority', 'dueDays'],
            },
          },
          notifications: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                recipient: { type: Type.STRING },
                channel: { type: Type.STRING },
                subject: { type: Type.STRING },
                summary: { type: Type.STRING },
                severity: { type: Type.STRING },
                createdByAgent: { type: Type.STRING },
              },
              required: ['recipient', 'channel', 'subject', 'summary', 'severity', 'createdByAgent'],
            },
          },
          clarifications: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                targetParty: { type: Type.STRING },
                question: { type: Type.STRING },
                contractClauseRef: { type: Type.STRING },
                requestedByAgent: { type: Type.STRING },
                dueDays: { type: Type.INTEGER },
              },
              required: ['targetParty', 'question', 'contractClauseRef', 'requestedByAgent', 'dueDays'],
            },
          },
          registerUpdates: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                registerName: { type: Type.STRING },
                recordCode: { type: Type.STRING },
                changeSummary: { type: Type.STRING },
                impactQuantification: { type: Type.STRING },
                updatedByAgent: { type: Type.STRING },
              },
              required: ['registerName', 'recordCode', 'changeSummary', 'impactQuantification', 'updatedByAgent'],
            },
          },
        },
        required: ['classification', 'executiveSummary', 'controlStatus', 'crossCheck', 'materialTakeoff', 'steps', 'tasks', 'notifications', 'clarifications', 'registerUpdates'],
      },
    },
  });

  const parsed = parseModelJson(response.text);
  const crossCheck = normalizeCrossCheck(parsed.crossCheck, {
    location: zoneCtx.location,
    area,
    matchedDrawingRefs: zoneCtx.matchedDrawingRefs,
    matchedActivityCodes: zoneCtx.matchedActivityCodes,
    matchedWbsNames: zoneCtx.matchedWbsNames,
    kbEvidenceRefs: zoneCtx.kbEvidenceRefs,
  });
  const materialTakeoff = normalizeMaterialTakeoff(parsed.materialTakeoff, zoneCtx);
  const ts = nowTimestamp();
  const chainId = `RSN-${String(state.reasoningChains.length + 1).padStart(3, '0')}`;
  const folder = pickFolderForCategory(inputCategory, title, payload);
  const docId = existingKbDoc?.id ?? `KB-${folder.number}-${Math.floor(1000 + Math.random() * 9000)}`;

  const steps = Array.isArray(parsed.steps)
    ? parsed.steps.map((s: Record<string, unknown>, idx: number) => ({
        stepOrder: idx + 1,
        agentName: String(s.agentName || 'PMO Director Agent'),
        layer: normalizeLayer(String(s.layer || 'Project Controls Layer')),
        triggerSignal: String(s.triggerSignal || ''),
        crossSourceEvidence: Array.isArray(s.crossSourceEvidence) ? s.crossSourceEvidence.map(String) : [],
        assessment: String(s.assessment || ''),
        severity: normalizeSeverity(String(s.severity || 'Warning')),
      }))
    : [];

  const controlStatus = deriveProjectControlStatus({
    crossCheck,
    materialTakeoff,
    evaluations: steps,
    aiSuggestedStatus: String(parsed.controlStatus || crossCheck?.controlStatus || ''),
  });
  const controlRationale =
    String(parsed.controlRationale || crossCheck?.controlRationale || '').trim().slice(0, 320) ||
    `Evaluated against Project KB (${zoneCtx.kbEvidenceRefs.length} refs) -> ${controlStatus}.`;
  if (crossCheck) {
    crossCheck.controlStatus = controlStatus;
    crossCheck.controlRationale = controlRationale;
  }

  const createdTaskIds: string[] = [];
  if (Array.isArray(parsed.tasks)) {
    for (const t of parsed.tasks) {
      const id = `TSK-${1041 + state.tasks.length + 1}`;
      const priority = t.priority === 'Critical' || t.priority === 'High' || t.priority === 'Standard' ? t.priority : 'High';
      const task: AutonomousTask = {
        id,
        title: String(t.title || 'Follow up on anomaly'),
        assignedTo: String(t.assignedTo || contractor),
        createdByAgent: String(t.createdByAgent || 'PMO Director Agent'),
        priority,
        dueDate: addDays(typeof t.dueDays === 'number' && t.dueDays > 0 ? t.dueDays : 3),
        status: 'Open',
        sourceEventId: chainId,
      };
      state.tasks.unshift(task);
      createdTaskIds.push(id);
    }
  }

  const createdNotificationIds: string[] = [];
  if (Array.isArray(parsed.notifications)) {
    for (const n of parsed.notifications) {
      const id = `NTF-${501 + state.notifications.length + 1}`;
      const sev = n.severity === 'Critical' || n.severity === 'Warning' || n.severity === 'Info' ? n.severity : 'Warning';
      const notif: AutonomousNotification = {
        id,
        recipient: String(n.recipient || 'Project Leadership'),
        channel: String(n.channel || 'Executive Brief + Email'),
        subject: String(n.subject || title),
        summary: String(n.summary || ''),
        severity: sev,
        createdByAgent: String(n.createdByAgent || 'PMO Director Agent'),
        timestamp: ts,
        acknowledged: false,
      };
      state.notifications.unshift(notif);
      createdNotificationIds.push(id);
    }
  }

  const createdClarificationIds: string[] = [];
  if (Array.isArray(parsed.clarifications)) {
    for (const c of parsed.clarifications) {
      const id = `CLR-${301 + state.clarifications.length + 1}`;
      const clar: ClarificationRequest = {
        id,
        targetParty: String(c.targetParty || contractor),
        refCode: `Aconex-CLR-${100 + state.clarifications.length}`,
        question: String(c.question || ''),
        contractClauseRef: String(c.contractClauseRef || 'Main Contract General Conditions'),
        requestedByAgent: String(c.requestedByAgent || 'Contract Agent'),
        dueDate: addDays(typeof c.dueDays === 'number' && c.dueDays > 0 ? c.dueDays : 3),
        status: 'Sent',
      };
      state.clarifications.unshift(clar);
      createdClarificationIds.push(id);
    }
  }

  const createdRegisterIds: string[] = [];
  if (Array.isArray(parsed.registerUpdates)) {
    for (const r of parsed.registerUpdates) {
      const id = `REG-${901 + state.registerUpdates.length + 1}`;
      const reg: RegisterUpdate = {
        id,
        registerName: normalizeRegisterName(String(r.registerName || 'Risk Register')),
        recordCode: String(r.recordCode || `AUTO-${state.registerUpdates.length + 10}`),
        changeSummary: String(r.changeSummary || ''),
        impactQuantification: String(r.impactQuantification || 'Under Assessment'),
        updatedByAgent: String(r.updatedByAgent || 'Risk Agent'),
        timestamp: ts,
        approvalState: 'Auto-Logged',
      };
      state.registerUpdates.unshift(reg);
      syncRegisterUpdateToAgentWorkspace(reg, area, contractor);
      createdRegisterIds.push(id);
    }
  }

  const hasCriticalStep =
    steps.some((s: { severity: string }) => s.severity === 'Critical') ||
    crossCheck?.scopeConformance === 'Out-of-Scope / Unapproved' ||
    controlStatus === 'Out of Control';
  const linkedAgents = Array.from(
    new Set([
      ...steps.map((s: { agentName: string }) => s.agentName),
      ...(crossCheck ? ['Scope Agent', 'Schedule Agent'] : []),
      ...(materialTakeoff ? ['Material Agent'] : []),
    ])
  );
  let kbDoc: KBDocument;

  if (existingKbDoc) {
    existingKbDoc.classification = String(parsed.classification || existingKbDoc.classification);
    existingKbDoc.metadataSummary = `${existingKbDoc.metadataSummary} · ${steps.length} agents evaluated (${chainId}) · Control: ${controlStatus}${
      crossCheck ? ` · Scope: ${crossCheck.scopeConformance} · Schedule: ${crossCheck.scheduleAlignment}` : ''
    }`;
    existingKbDoc.status = hasCriticalStep ? 'Flagged' : existingKbDoc.status;
    existingKbDoc.linkedAgents = Array.from(new Set([...existingKbDoc.linkedAgents, ...linkedAgents]));
    kbDoc = existingKbDoc;
  } else {
    kbDoc = {
      id: docId,
      folderNumber: folder.number,
      folderName: folder.name,
      title,
      classification: String(parsed.classification || 'Ingested Project Record'),
      metadataSummary: `Auto-classified from ${sourceSystem} · ${steps.length} agents evaluated · Control: ${controlStatus}${
        crossCheck ? ` · Scope: ${crossCheck.scopeConformance} · Schedule: ${crossCheck.scheduleAlignment}` : ''
      }`,
      revision: 'Rev 00',
      discipline,
      contractor,
      area,
      date: todayDate(),
      status: hasCriticalStep ? 'Flagged' : 'Under Review',
      sourceChannel: sourceSystem,
      inputCategory,
      linkedAgents,
      excerpt: payload.slice(0, 180),
    };
    state.kbDocuments.unshift(kbDoc);

    const catObj = state.inputCategories.find((c) => c.code === inputCategory);
    if (catObj) {
      catObj.dailyCount += 1;
      catObj.totalCount += 1;
      catObj.lastReceived = ts;
    }
  }

  for (const s of steps) {
    const agt = state.agents.find((a) => a.name.toLowerCase() === s.agentName.toLowerCase());
    if (agt) {
      if (s.severity !== 'Nominal') agt.anomaliesDetected += 1;
      agt.actionsIssued += 1;
      agt.currentFocus = s.assessment.slice(0, 110);
    }
  }

  if (crossCheck) {
    if (
      crossCheck.scopeConformance === 'Out-of-Scope / Unapproved' ||
      crossCheck.scopeConformance === 'Partial / Deviation'
    ) {
      addAgentWorkspaceRecord({
        agentId: 'agt-scope',
        code: kbDoc.id,
        title: `[${crossCheck.scopeConformance}] ${title}: ${crossCheck.outOfScopeFindings || crossCheck.scopeSummary}`.slice(0, 180),
        category: 'Drawing & Scope Cross-Check',
        areaOrRef: crossCheck.locationName || area,
        metricOrImpact: crossCheck.matchedDrawingRefs.slice(0, 2).join(', ') || crossCheck.scopeConformance,
        owner: contractor,
        status: crossCheck.scopeConformance === 'Out-of-Scope / Unapproved' ? 'Critical' : 'Warning',
      });
    }
    if (
      crossCheck.scheduleAlignment === 'Behind Schedule' ||
      crossCheck.scheduleAlignment === 'Ahead of Schedule'
    ) {
      const varStr =
        typeof crossCheck.scheduleVarianceDays === 'number'
          ? ` (${crossCheck.scheduleVarianceDays > 0 ? `+${crossCheck.scheduleVarianceDays}` : crossCheck.scheduleVarianceDays}d)`
          : '';
      addAgentWorkspaceRecord({
        agentId: 'agt-schedule',
        code: kbDoc.id,
        title: `[${crossCheck.scheduleAlignment}${varStr}] ${title}: ${crossCheck.scheduleSummary}`.slice(0, 180),
        category: 'Schedule Activity Cross-Check',
        areaOrRef: crossCheck.locationName || area,
        metricOrImpact: crossCheck.matchedActivityCodes.slice(0, 3).join(', ') || crossCheck.scheduleAlignment,
        owner: contractor,
        status: crossCheck.scheduleAlignment === 'Behind Schedule' ? 'Warning' : 'Nominal',
      });
    }
  }

  const chain: ReasoningChain = {
    id: chainId,
    eventTitle: title,
    incomingSource: sourceSystem,
    inputCategory,
    contractor,
    area,
    timestamp: ts,
    rawPayload: payload,
    executiveSummary: String(parsed.executiveSummary || ''),
    steps,
    createdTaskIds,
    createdNotificationIds,
    createdClarificationIds,
    createdRegisterIds,
    isLiveAI: true,
    crossCheck,
    materialTakeoff,
    controlStatus,
    controlRationale,
  };
  state.reasoningChains.unshift(chain);

  recordTransaction({
    actor: actor || 'Multi-Agent Governance Mesh',
    actorType: 'AI Agent',
    category: 'AI Evaluation',
    action: 'Multi-Agent KB Cross-Check',
    targetType: 'Reasoning Chain',
    targetId: chainId,
    targetTitle: title,
    decision: controlStatus,
    details: `${steps.length} agents evaluated vs Project KB (${kbDoc.id}). ${controlRationale}`,
  });

  return { chain, kbDoc };
}

let isPollingMailbox = false;
let lastPollEpochMs = 0;
const ignoredInboundMessageIds = new Set<string>();

function rememberIgnoredMessageId(messageId: string) {
  ignoredInboundMessageIds.add(messageId);
  if (ignoredInboundMessageIds.size > 500) {
    const first = ignoredInboundMessageIds.values().next().value;
    if (first) ignoredInboundMessageIds.delete(first);
  }
}

function buildRichKBContextForEmail(queryText: string) {
  const keywords = Array.from(
    new Set(
      queryText
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    )
  ).slice(0, 24);

  const activeDocs = state.kbDocuments.filter((d) => !d.isDuplicate && d.status !== 'Duplicate');
  const scoredDocs = activeDocs.map((doc) => {
    const haystack = [
      doc.id,
      doc.folderNumber,
      doc.folderName,
      doc.title,
      doc.classification,
      doc.discipline,
      doc.contractor,
      doc.area,
      doc.metadataSummary,
      doc.excerpt,
      doc.textPreview || '',
    ]
      .join(' ')
      .toLowerCase();

    let score = 0;
    for (const kw of keywords) {
      if (haystack.includes(kw)) score += 1;
    }
    if (doc.textPreview) score += 0.5;
    return { doc, score };
  });

  scoredDocs.sort((a, b) => b.score - a.score);
  const detailedDocs = scoredDocs.slice(0, 12).map(({ doc }) => {
    const snippet = doc.textPreview ? `\n  Full Text Extract: ${doc.textPreview.slice(0, 1800)}` : '';
    const fileNote = doc.fileName ? ` | File: ${doc.fileName}` : '';
    return `- [${doc.id}] Folder ${doc.folderNumber} ${doc.folderName} | ${doc.title} (${doc.status}, ${doc.discipline}, ${doc.contractor}, ${doc.area}, ${doc.date})${fileNote}\n  Meta: ${doc.metadataSummary} | Excerpt: ${doc.excerpt}${snippet}`;
  });

  const catalogDocs = scoredDocs.slice(12, 60).map(({ doc }) =>
    `- [${doc.id}] Folder ${doc.folderNumber} ${doc.folderName} | ${doc.title} (${doc.status}, ${doc.discipline}, ${doc.area})`
  );

  const baselines = state.baselines
    .map((b) => `- ${b.domain}: Target=${b.baselineValue} | Actual=${b.currentActual} | Variance=${b.varianceText} [${b.status}]`)
    .join('\n');

  const tasks = state.tasks
    .slice(0, 15)
    .map((t) => `- [${t.id}] (${t.status}, ${t.priority}) ${t.title} — Assigned: ${t.assignedTo}, Due: ${t.dueDate}`)
    .join('\n');

  const alerts = state.notifications
    .slice(0, 10)
    .map((n) => `- [${n.id}] (${n.severity}) ${n.subject}: ${n.summary}`)
    .join('\n');

  const clarifications = state.clarifications
    .slice(0, 10)
    .map((c) => `- [${c.refCode}] (${c.status}) To: ${c.targetParty} | Clause: ${c.contractClauseRef} | ${c.question}`)
    .join('\n');

  const registers = state.registerUpdates
    .slice(0, 15)
    .map((r) => `- [${r.recordCode}] ${r.registerName}: ${r.changeSummary} | Impact: ${r.impactQuantification} [${r.approvalState}]`)
    .join('\n');

  const reports = state.reports
    .slice(0, 6)
    .map((r) => `- [${r.id}] (${r.cadence}, ${r.headlineStatus}) ${r.title}: ${r.summary}`)
    .join('\n');

  const workspaces = state.agentWorkspaces
    .map((w) => {
      const agtName = state.agents.find((a) => a.id === w.agentId)?.name ?? w.agentId;
      const rows = w.records.slice(0, 4).map((r) => `${r.code} (${r.status}): ${r.title} [${r.metricOrImpact}]`).join('; ');
      return `- ${agtName} [${w.agentId}] (${w.registerLabel}): ${rows || 'No records'}`;
    })
    .join('\n');

  const locations = state.siteLocations
    .map((l) => `- [${l.id}] ${l.name} (${l.sector}, ${l.level}, ${l.defaultDiscipline}, ${l.defaultContractor})`)
    .join('\n');

  const directory = getAuthorizedContacts()
    .map((c) => `- ${c.name} (${c.role}) <${c.email}> [Actions: ${c.canTriggerActions ? 'Enabled' : 'Q&A-Only'}]`)
    .join('\n');

  const orgMembers = state.organizationStructure ?? [];
  const orgById = new Map(orgMembers.map((m) => [m.id, m]));
  const organization = orgMembers
    .slice(0, 60)
    .map((m) => {
      const mgr = m.parentId ? orgById.get(m.parentId) : undefined;
      return `- [${m.positionCode || m.id}] ${m.roleTitle}: ${m.fullName} (${m.entityGroup} · ${m.companyName} · ${m.department}${mgr ? ` · Reports to: ${mgr.roleTitle}` : ''}${m.approvalAuthority ? ` · Authority: ${m.approvalAuthority}` : ''}${m.email ? ` · ${m.email}` : ''})`;
    })
    .join('\n');

  return {
    detailedDocsText: detailedDocs.join('\n') || 'None',
    catalogDocsText: catalogDocs.join('\n') || 'None',
    baselines,
    tasks,
    alerts,
    clarifications,
    registers,
    reports,
    workspaces,
    locations,
    organization: organization || 'No project organization structure defined yet.',
    directory,
  };
}

async function runPMOEmailDirectorProcessor(params: {
  contact: EmailContact;
  subject: string;
  latestMessage: string;
  quotedTrail: string;
  threadHistoryText: string;
  attachmentBundle: ProcessedAttachmentBundle;
  detectedMeetingNote?: string;
}): Promise<{
  replySubject: string;
  replyText: string;
  executedActions: ChatExecutedAction[];
  shouldCrossReason: boolean;
}> {
  const {
    contact,
    subject,
    latestMessage,
    quotedTrail,
    threadHistoryText,
    attachmentBundle,
    detectedMeetingNote,
  } = params;
  const ai = getGeminiClient();
  const director = state.agents.find((a) => a.id === 'agt-director') ?? state.agents[0];
  const attachmentSearchTerms = attachmentBundle.insights
    .map((i) => `${i.fileName} ${i.summaryOrTranscript || ''}`)
    .join(' ');
  const ctx = buildRichKBContextForEmail(`${subject} ${latestMessage} ${attachmentSearchTerms}`);

  const actionPolicyNote = contact.canTriggerActions
    ? `SENDER ACTION PERMISSION: ENABLED. If the sender instructs you in the latest email OR inside an attached voice note / document / video to perform any work within the app's capabilities (adding/updating risk/safety/NCR/schedule/cost/workspace records, creating/updating PMO tasks, issuing clarifications/RFIs, dispatching alerts, filing KB records, generating executive reports, changing agent autonomy, scheduling/joining online meetings, or emailing another Authorized Contacts Directory member), you MUST invoke the corresponding tool function(s) FIRST before writing the reply, then report the completed work and exact returned IDs/results.`
    : `SENDER ACTION PERMISSION: READ-ONLY Q&A. Do NOT invoke state-mutating tools for this sender. If they instructed a state change, inform them politely that their Contacts Directory role is set to Q&A-only and no project records were modified.`;

  const systemInstruction = `You are the PMO Director Agent (${director.name}) for "${state.projectName}" (${state.projectCode}).
You are replying via official project email to an authorized stakeholder in the Contacts Directory:
- Recipient Name: ${contact.name}
- Recipient Role: ${contact.role}
- Recipient Email: ${contact.email}

${actionPolicyNote}

EMAIL THREAD & ATTACHMENT DISCIPLINE (MANDATORY):
1. Respect the chronological email chain ("EMAIL THREAD HISTORY") like a human PMO Director:
   - Read earlier inbound and outbound messages in the thread to understand what was already asked, answered, recommended, attached, or executed.
   - Address the **CURRENT LATEST MESSAGE** directly in light of the full thread context (e.g., if the stakeholder replies "proceed with #2", "here is the updated photo/voice note", or "clarify the previous point", resolve references naturally from the thread).
   - Do NOT redundantly re-execute tools/actions that were ALREADY executed in an earlier turn of this thread unless the latest reply explicitly requests an update or a new action.
2. Thoroughly review ALL attachments (images, videos, voice recording transcripts, PDFs, Office documents, calendar invites) provided in the message and multimodal parts. Refer specifically to observations from those attachments (referencing the filed KB IDs such as [KB-12-...], [KB-13-...], [KB-07-...]) and carry out any instructions contained inside voice recordings, documents, or email text.
3. If an online meeting invite/URL was auto-detected and scheduled or dispatched by the Meeting Bot, confirm the meeting attendance status and Session ID clearly in your reply.

STRICT GROUNDING & ANTI-HALLUCINATION RULES (MANDATORY):
1. Analyze the email and attachments strictly against the PROJECT KNOWLEDGE BASE and LIVE PROJECT STATE provided below.
2. NEVER assume, guess, extrapolate, or fabricate any project-specific facts, dates, metrics, drawings, clauses, contractor statuses, or KB document IDs that are NOT explicitly present below or directly visible/heard in the current email & attachments.
3. If the Project Knowledge Base HAS the information needed to answer: answer clearly and cite the exact KB Document IDs, Register codes, Task IDs, or Baseline values.
4. If the Project Knowledge Base DOES NOT contain the answer to part or all of the email:
   - Explicitly state clearly near the top: "Note: The Project Knowledge Base does not currently contain project-specific data covering [topic]."
   - Then provide a clearly labeled section titled "General PMO Recommendations (Not from Project KB — General Advisory Only)" containing practical general engineering/PMO recommendations, explicitly reminding the sender to upload the relevant project files to the Knowledge Base for project-verified analysis.
5. If actions were executed via tools: include a "Completed App Actions & Results" section listing each action taken and its exact ID/code/outcome.
6. Format the email body as clean, professional plain text addressed to "Dear ${contact.name}," and signed "PMO Director Agent · ${state.projectName} (${state.projectCode})". Do not wrap the response in JSON or markdown code fences.

AUTHORIZED CONTACTS DIRECTORY (ONLY VALID EMAIL RECIPIENTS):
${ctx.directory}

LIVE 7 PROJECT BASELINES:
${ctx.baselines}

MOST RELEVANT KNOWLEDGE BASE DOCUMENTS (WITH FULL EXTRACTS):
${ctx.detailedDocsText}

ADDITIONAL KNOWLEDGE BASE CATALOG:
${ctx.catalogDocsText}

RECENT REPORTS:
${ctx.reports}

PMO CONTROL TASKS:
${ctx.tasks}

ACTIVE ALERTS:
${ctx.alerts}

CLARIFICATIONS & RFIs:
${ctx.clarifications}

REGISTER UPDATES:
${ctx.registers}

18 AGENT WORKSPACES:
${ctx.workspaces}

SITE LOCATIONS:
${ctx.locations}

PROJECT ORGANIZATION STRUCTURE:
${ctx.organization}`;

  const emailPrompt = `EMAIL THREAD CONTEXT & NEW INCOMING EMAIL:
From: ${contact.name} (${contact.role}) <${contact.email}>
Subject: ${subject}

${threadHistoryText ? `=== PRIOR EMAIL THREAD HISTORY (OLDEST TO NEWEST) ===\n${threadHistoryText.slice(0, 6000)}\n\n` : ''}=== CURRENT LATEST MESSAGE TO RESPOND TO ===
${latestMessage.slice(0, 4000)}
${quotedTrail ? `\n=== QUOTED TRAIL INCLUDED IN EMAIL ===\n${quotedTrail.slice(0, 2500)}` : ''}
${attachmentBundle.detailedContextLines.length > 0 ? `\n=== REVIEWED ATTACHMENTS (TRANSCRIPTS, VISUAL FINDINGS, DOCUMENT EXTRACTS & KB IDs) ===\n${attachmentBundle.detailedContextLines.join('\n\n').slice(0, 8000)}` : '\nAttachments: None'}
${detectedMeetingNote ? `\n=== ONLINE MEETING BOT DISPATCH ===\n${detectedMeetingNote}` : ''}`;

  const allowedTools = contact.canTriggerActions
    ? CHAT_TOOLS.filter((t) => t.name !== 'send_pmo_email')
    : [];

  const initialUserParts: Part[] = [{ text: emailPrompt }, ...attachmentBundle.multimodalParts];
  const loopContents: Content[] = [
    {
      role: 'user',
      parts: initialUserParts,
    },
  ];

  const executedActions: ChatExecutedAction[] = [];
  let replyText = '';

  for (let turn = 0; turn < 4; turn++) {
    const response = await generateContentWithRetry(ai, {
      contents: loopContents,
      config: {
        systemInstruction,
        ...(allowedTools.length > 0 ? { tools: [{ functionDeclarations: allowedTools }] } : {}),
      },
    });

    const functionCalls = response.functionCalls;
    if (functionCalls && functionCalls.length > 0 && contact.canTriggerActions) {
      const previousContent = response.candidates?.[0]?.content;
      if (previousContent) {
        loopContents.push(previousContent);
      }

      const functionResponseParts: Part[] = [];
      for (const fc of functionCalls) {
        const toolName = fc.name ?? '';
        if (toolName === 'send_pmo_email') {
          functionResponseParts.push({
            functionResponse: {
              id: fc.id,
              name: toolName,
              response: { success: false, error: 'Direct auto-reply is handled automatically to the sender.' },
            },
          });
          continue;
        }
        const toolArgs = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, unknown>;
        try {
          const { result, action } = await executeChatTool(toolName, toolArgs, 'agt-director');
          executedActions.push(action);
          functionResponseParts.push({
            functionResponse: {
              id: fc.id,
              name: toolName,
              response: result,
            },
          });
        } catch (toolErr) {
          functionResponseParts.push({
            functionResponse: {
              id: fc.id,
              name: toolName,
              response: {
                success: false,
                error: toolErr instanceof Error ? toolErr.message : String(toolErr),
              },
            },
          });
        }
      }

      loopContents.push({
        role: 'user',
        parts: functionResponseParts,
      });
      continue;
    }

    replyText = (response.text ?? '').trim();
    break;
  }

  if (!replyText && executedActions.length > 0) {
    replyText = [
      `Dear ${contact.name},`,
      '',
      'Your email instructions and attachments have been processed by the PMO Director Agent. Completed App Actions & Results:',
      ...executedActions.map((a) => `- ${a.summary}${a.recordCode ? ` (Ref: ${a.recordCode})` : ''}`),
      '',
      'Regards,',
      `PMO Director Agent · ${state.projectName} (${state.projectCode})`,
    ].join('\n');
  }

  if (!replyText) {
    replyText = [
      `Dear ${contact.name},`,
      '',
      `We received your email ("${subject}") and ingested it${attachmentBundle.createdKbDocs.length > 0 ? ` along with ${attachmentBundle.createdKbDocs.length} attachment(s)` : ''} into the Knowledge Base, but the automated analysis could not produce a full response. Please check the PMO Control Hub or resend with additional details.`,
      '',
      'Regards,',
      `PMO Director Agent · ${state.projectName} (${state.projectCode})`,
    ].join('\n');
  }

  const replySubject = /^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`;
  const lowerCombined = `${subject} ${latestMessage} ${attachmentSearchTerms}`.toLowerCase();
  const shouldCrossReason =
    executedActions.length === 0 &&
    /(delay|incident|safety|hazard|ncr|defect|claim|variation|eot|progress report|site update|accident)/i.test(lowerCombined);

  return {
    replySubject,
    replyText,
    executedActions,
    shouldCrossReason,
  };
}

async function pollStandaloneInboxOnce(options?: { maxMessages?: number }): Promise<{
  polledCount: number;
  ingested: EmailMessageRecord[];
  skippedDuplicates: number;
  ignoredUnauthorized: number;
}> {
  if (isPollingMailbox) {
    return { polledCount: 0, ingested: [], skippedDuplicates: 0, ignoredUnauthorized: 0 };
  }

  const creds = resolveMailboxEnvConfig();
  const cfg = ensureEmailGatewayState();
  if (!creds.configured) {
    throw new Error(
      `Standalone mailbox is not configured. Set ${creds.missingEnvVars.join(', ')} in Settings > Secrets.`
    );
  }

  isPollingMailbox = true;
  lastPollEpochMs = Date.now();
  const maxMessages = Math.min(20, Math.max(1, options?.maxMessages ?? 12));
  const client = createImapClient(creds);
  const ingested: EmailMessageRecord[] = [];
  let skippedDuplicates = 0;
  let ignoredUnauthorized = 0;
  let scannedCount = 0;

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const lookbackDate = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
      let uids = await client.search({ since: lookbackDate }, { uid: true });
      if (!Array.isArray(uids) || uids.length === 0) {
        const allUids = await client.search({ all: true }, { uid: true });
        uids = Array.isArray(allUids) ? allUids.slice(-maxMessages) : [];
      } else {
        uids = uids.slice(-maxMessages);
      }

      if (uids.length > 0) {
        const fetchedMessages: { uid: number; source: Buffer; internalDate?: Date | string }[] = [];
        for await (const msg of client.fetch(uids, { uid: true, source: true, internalDate: true }, { uid: true })) {
          if (msg.source) {
            fetchedMessages.push({ uid: msg.uid, source: msg.source, internalDate: msg.internalDate });
          }
        }

        // Process oldest-to-newest inside batch so thread history builds chronologically and KB leaves newest on top
        for (const rawMsg of fetchedMessages) {
          scannedCount += 1;
          const parsed = await simpleParser(rawMsg.source);

          // Skip app's own outbound emails to prevent echo loops
          const outboundHeader = parsed.headers.get('x-pmo-twin-outbound');
          if (outboundHeader) {
            skippedDuplicates += 1;
            continue;
          }

          const messageId =
            sanitizeHeaderField(parsed.messageId || `imap-uid-${rawMsg.uid}-${parsed.date?.toISOString() || ''}`, 220) ||
            `imap-uid-${rawMsg.uid}`;

          if (state.emailMessages!.some((m) => m.direction === 'inbound' && m.messageId === messageId)) {
            skippedDuplicates += 1;
            continue;
          }

          if (ignoredInboundMessageIds.has(messageId)) {
            skippedDuplicates += 1;
            continue;
          }

          if (Array.isArray(cfg.clearedMessageIds) && cfg.clearedMessageIds.includes(messageId)) {
            skippedDuplicates += 1;
            continue;
          }

          const parsedDateMs =
            parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.getTime() : null;
          const internalDateMs =
            rawMsg.internalDate instanceof Date && !Number.isNaN(rawMsg.internalDate.getTime())
              ? rawMsg.internalDate.getTime()
              : typeof rawMsg.internalDate === 'string' && rawMsg.internalDate.trim()
                ? (() => {
                    const t = Date.parse(rawMsg.internalDate);
                    return Number.isNaN(t) ? null : t;
                  })()
                : null;
          const msgEpochMs =
            parsedDateMs !== null && internalDateMs !== null
              ? Math.min(parsedDateMs, internalDateMs)
              : (parsedDateMs ?? internalDateMs);
          if (typeof cfg.clearedBeforeEpochMs === 'number' && msgEpochMs !== null && msgEpochMs <= cfg.clearedBeforeEpochMs) {
            skippedDuplicates += 1;
            continue;
          }

          const INBOUND_AUTO_REPLY_MAX_AGE_MS = 12 * 60 * 60 * 1000;
          const emailAgeMs = msgEpochMs !== null ? Date.now() - msgEpochMs : null;
          const isOlderThan12Hours = emailAgeMs !== null && emailAgeMs >= INBOUND_AUTO_REPLY_MAX_AGE_MS;

          const fromText =
            parsed.from?.text ||
            parsed.from?.value?.[0]?.address ||
            'Unknown Sender';
          const senderEmailRaw = parsed.from?.value?.[0]?.address || parseRecipientEmails(fromText)[0] || '';
          const senderEmail = senderEmailRaw.trim().toLowerCase();

          // Strict Contacts Directory Filter: ignore and do not ingest emails outside directory
          const matchedContact =
            senderEmail && senderEmail !== creds.email.toLowerCase()
              ? findAuthorizedContactByEmail(senderEmail)
              : undefined;
          if (!matchedContact) {
            rememberIgnoredMessageId(messageId);
            ignoredUnauthorized += 1;
            continue;
          }

          const toList = parseRecipientEmails(
            parsed.to
              ? Array.isArray(parsed.to)
                ? parsed.to.map((addr) => addr.text).join(', ')
                : parsed.to.text
              : creds.email
          );
          const subject = sanitizeHeaderField(parsed.subject || '(No Subject)', 180) || '(No Subject)';
          const plainBody =
            (parsed.text && parsed.text.trim()) ||
            (typeof parsed.html === 'string' && parsed.html.trim() ? htmlToPlainText(parsed.html) : '') ||
            '(Empty email body)';

          const inReplyTo = parsed.inReplyTo ? sanitizeHeaderField(parsed.inReplyTo, 220) : undefined;
          const incomingReferences = Array.isArray(parsed.references)
            ? parsed.references.map((r) => sanitizeHeaderField(String(r), 220)).filter(Boolean)
            : typeof parsed.references === 'string'
              ? parsed.references.split(/\s+/).map((r) => sanitizeHeaderField(r, 220)).filter(Boolean)
              : [];

          const threadId = resolveEmailThreadId({
            messageId,
            inReplyTo,
            references: incomingReferences,
            subject,
            senderEmail,
            existingMessages: state.emailMessages!,
          });

          const { latestMessage, quotedTrail } = splitLatestReplyAndQuoteTrail(plainBody);
          const threadHistoryText = buildChronologicalThreadContext(threadId, state.emailMessages!);

          const aiForAttachments = process.env.GEMINI_API_KEY?.trim() ? getGeminiClient() : null;
          const attachmentBundle = await processInboundEmailAttachments({
            ai: aiForAttachments,
            generateWithRetry: generateContentWithRetry,
            attachments: (parsed.attachments || []).map((att, idx) => ({
              fileName: sanitizeHeaderField(att.filename || `attachment_${idx + 1}.bin`, 140),
              mimeType: (att.contentType || 'application/octet-stream').toLowerCase(),
              content: att.content,
              contentDisposition: att.contentDisposition,
              contentId: att.contentId,
            })),
            senderName: matchedContact.name,
            senderRole: matchedContact.role,
            emailSubject: subject,
            emailLatestBody: latestMessage || plainBody,
            saveMedia: saveMediaToDisk,
            pickFolder: pickFolderForCategory,
            todayDate: todayDate(),
          });

          // File created attachment KB docs and SiteVisualEvidence into state
          for (const attDoc of attachmentBundle.createdKbDocs) {
            state.kbDocuments.unshift(attDoc);
          }
          for (const attEv of attachmentBundle.createdVisualEvidence) {
            state.siteEvidence.unshift(attEv);
          }

          const attachmentSummary = attachmentBundle.insights.map((a) => a.fileName);
          const primaryInsight = attachmentBundle.insights[0];
          const folder = pickFolderForCategory('I', subject, latestMessage || plainBody);
          const kbId = `KB-${folder.number}-${Math.floor(1000 + Math.random() * 9000)}`;
          const ts = nowTimestamp();
          const emailRecordId = `EML-IN-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`;

          const kbDoc: KBDocument = {
            id: kbId,
            folderNumber: folder.number,
            folderName: folder.name,
            title: `Email: ${subject}`,
            classification: threadHistoryText ? 'Email Thread Reply' : 'Inbound Email Communication',
            metadataSummary: `From ${matchedContact.name} (${matchedContact.role} · ${matchedContact.email}) · Thread ${threadId.slice(0, 24)}${attachmentSummary.length > 0 ? ` · ${attachmentSummary.length} attachment(s): ${attachmentSummary.join(', ')}` : ''}`,
            revision: threadHistoryText ? 'Thread Update' : 'Email 01',
            discipline: 'Stakeholder & PMO Communications',
            contractor: `${matchedContact.name} (${matchedContact.role})`.slice(0, 100),
            area: 'Project-Wide',
            date: todayDate(),
            status: 'Under Review',
            sourceChannel: 'Standalone IMAP Mailbox',
            inputCategory: 'I',
            linkedAgents: ['Communications Agent', 'PMO Director Agent'],
            excerpt: (latestMessage || plainBody).slice(0, 220),
            fileUrl: primaryInsight?.fileUrl,
            fileName: primaryInsight?.fileName,
            fileMimeType: primaryInsight?.mimeType,
            fileSizeBytes: primaryInsight?.sizeBytes,
            textPreview: [
              latestMessage.slice(0, 3000),
              attachmentBundle.detailedContextLines.length > 0
                ? `\n[Attachments Reviewed]\n${attachmentBundle.detailedContextLines.join('\n\n')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n')
              .slice(0, 12000),
          };
          state.kbDocuments.unshift(kbDoc);

          const catI = state.inputCategories.find((c) => c.code === 'I');
          if (catI) {
            catI.dailyCount += 1;
            catI.totalCount += 1;
            catI.lastReceived = ts;
          }

          // Detect online meeting invitation (.ics attachment or URL inside latest email body)
          let linkedMeeting: MeetingSession | undefined;
          let detectedMeetingNote: string | undefined;
          const icsWithUrl: ParsedCalendarInvite | undefined = attachmentBundle.calendarInvites.find((inv) =>
            Boolean(inv.joinUrl)
          );
          const bodyUrls = extractMeetingUrlsFromHtmlAndText(
            typeof parsed.html === 'string' ? parsed.html : undefined,
            latestMessage || plainBody
          );
          const targetMeetingUrl = icsWithUrl?.joinUrl || bodyUrls[0]?.url;

          if (targetMeetingUrl && matchedContact.canTriggerActions) {
            try {
              const forceImmediate = /\b(join now|attend now|connect now|live now)\b/i.test(latestMessage);
              linkedMeeting = await createAndMaybeJoinMeeting({
                joinUrl: targetMeetingUrl,
                title: icsWithUrl?.summary || subject,
                scheduledStart: forceImmediate ? undefined : icsWithUrl?.startIso,
                scheduledEnd: icsWithUrl?.endIso,
                source: 'Email Invite',
                organizerEmail: matchedContact.email,
                organizerName: matchedContact.name,
                sourceEmailId: emailRecordId,
                emailThreadId: threadId,
                emailMessageId: messageId,
              });
              detectedMeetingNote = `Meeting Bot Session ${linkedMeeting.id} (${linkedMeeting.platform}) created from this email invite. Current Status: ${linkedMeeting.status} — ${linkedMeeting.statusDetail}`;
            } catch (mtgErr) {
              detectedMeetingNote = `Detected meeting link (${targetMeetingUrl}) but could not auto-schedule: ${mtgErr instanceof Error ? mtgErr.message : String(mtgErr)}`;
            }
          }

          let chainId: string | undefined;
          let replyEmailId: string | undefined;
          let replySkippedReason: string | undefined;
          let executedActionsSummary: string[] | undefined;

          if (cfg.autoReplyEnabled !== false && isOlderThan12Hours && emailAgeMs !== null) {
            const ageHours = Math.floor(emailAgeMs / (60 * 60 * 1000));
            replySkippedReason = `Auto-reply skipped (email is ${ageHours}h old; >12h limit)`;
          }

          if (process.env.GEMINI_API_KEY?.trim()) {
            let shouldCrossReason = false;
            try {
              const directorRes = await runPMOEmailDirectorProcessor({
                contact: matchedContact,
                subject,
                latestMessage: latestMessage || plainBody,
                quotedTrail,
                threadHistoryText,
                attachmentBundle,
                detectedMeetingNote,
              });
              shouldCrossReason = directorRes.shouldCrossReason;
              if (directorRes.executedActions.length > 0) {
                executedActionsSummary = directorRes.executedActions.map((a) => a.summary);
              }

              if (cfg.autoReplyEnabled !== false && !isOlderThan12Hours) {
                const replyRefs = Array.from(new Set([...incomingReferences, messageId])).slice(-12);
                const replyAttachments: { filename: string; content: string | Buffer; contentType?: string }[] = [];
                const generatedReportActions = directorRes.executedActions.filter(
                  (a) => a.tool === 'generate_pmo_report' && a.recordCode
                );
                for (const rptAct of generatedReportActions) {
                  const rpt = state.reports.find((r) => r.id === rptAct.recordCode);
                  if (rpt) {
                    const pdf = await buildExecutiveReportPdfBuffer({
                      report: rpt,
                      projectName: state.projectName,
                      projectCode: state.projectCode,
                    });
                    replyAttachments.push({
                      filename: pdf.fileName,
                      content: pdf.buffer,
                      contentType: 'application/pdf',
                    });
                  }
                }
                const replyRec = await sendStandaloneEmail({
                  to: [matchedContact.email],
                  subject: directorRes.replySubject,
                  textBody: directorRes.replyText,
                  attachments: replyAttachments.length > 0 ? replyAttachments : undefined,
                  sentByLabel: 'PMO Director Agent',
                  threadId,
                  inReplyTo: messageId,
                  references: replyRefs,
                  repliedMessageId: messageId,
                  linkedMeetingId: linkedMeeting?.id,
                });
                replyEmailId = replyRec.id;
              }
            } catch (dirErr) {
              console.warn('PMO Director email reply error:', dirErr instanceof Error ? dirErr.message : dirErr);
            }

            if (cfg.autoReasonOnInbound && shouldCrossReason) {
              try {
                const combinedPayload = `From: ${matchedContact.name} (${matchedContact.role}) <${matchedContact.email}>\nSubject: ${subject}\n\n${(latestMessage || plainBody).slice(0, 2000)}${attachmentBundle.detailedContextLines.length > 0 ? `\n\nAttachments:\n${attachmentBundle.detailedContextLines.join('\n').slice(0, 1500)}` : ''}`;
                const reasoned = await runMultiAgentReasoningCore({
                  title: `Email: ${subject}`,
                  sourceSystem: 'Standalone IMAP Mailbox',
                  inputCategory: 'I',
                  contractor: matchedContact.name.slice(0, 100),
                  area: 'Project-Wide',
                  discipline: 'Multi-Discipline',
                  payload: combinedPayload.slice(0, 2500),
                  existingKbDoc: kbDoc,
                });
                chainId = reasoned.chain.id;
              } catch (aiErr) {
                console.warn('Inbound email AI reasoning skipped:', aiErr instanceof Error ? aiErr.message : aiErr);
              }
            }
          }

          const emailRec: EmailMessageRecord = {
            id: emailRecordId,
            direction: 'inbound',
            messageId,
            threadId,
            inReplyTo,
            references: incomingReferences.length > 0 ? incomingReferences : undefined,
            from: `${matchedContact.name} <${matchedContact.email}>`,
            to: toList.length > 0 ? toList : [creds.email],
            subject,
            bodyPreview: (latestMessage || plainBody).slice(0, 260),
            bodyFull: (latestMessage || plainBody).slice(0, 6000),
            timestamp: ts,
            status: 'Ingested',
            attachmentNames: attachmentSummary.length > 0 ? attachmentSummary : undefined,
            attachmentInsights: attachmentBundle.insights.length > 0 ? attachmentBundle.insights : undefined,
            kbDocId: kbDoc.id,
            reasoningChainId: chainId,
            linkedMeetingId: linkedMeeting?.id,
            replyEmailId,
            replySkippedReason,
            executedActionsSummary,
          };
          recordEmailAuditEntry(emailRec);
          ingested.push(emailRec);
        }
      }
    } finally {
      lock.release();
    }

    await client.logout().catch(() => {});

    const ts = nowTimestamp();
    cfg.lastPollAt = ts;
    cfg.lastError = undefined;
    cfg.lastPollSummary =
      ingested.length > 0
        ? `Ingested ${ingested.length} authorized email(s)${ignoredUnauthorized > 0 ? `, ignored ${ignoredUnauthorized} outside directory` : ''}`
        : `Checked inbox (${scannedCount} scanned, 0 new authorized${ignoredUnauthorized > 0 ? `, ${ignoredUnauthorized} ignored outside directory` : ''})`;

    const emailConn = state.connectors.find((c) => c.id === 'src-email');
    if (emailConn) {
      emailConn.recordsIngested += ingested.length;
      emailConn.lastSync = ts;
      emailConn.status = 'Connected';
    }

    persistState();
    return { polledCount: scannedCount, ingested, skippedDuplicates, ignoredUnauthorized };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cfg.lastPollAt = nowTimestamp();
    cfg.lastError = msg.slice(0, 220);
    const emailConn = state.connectors.find((c) => c.id === 'src-email');
    if (emailConn) {
      emailConn.status = 'Attention';
    }
    persistState();
    throw new Error(`IMAP inbox poll failed: ${msg}`);
  } finally {
    isPollingMailbox = false;
  }
}

function ensureWhatsAppState(): {
  config: WhatsAppGatewayConfig;
  contacts: WhatsAppContact[];
  messages: WhatsAppMessageRecord[];
} {
  if (!state.whatsappGateway) {
    state.whatsappGateway = {
      autoReplyEnabled: true,
      autoIngestToKb: true,
      ignoreGroupMessages: true,
      autoConnectOnBoot: true,
      ignoredUnauthorizedCount: 0,
    };
  }
  if (!Array.isArray(state.whatsappContacts)) {
    state.whatsappContacts = [];
  }
  if (!Array.isArray(state.whatsappMessages)) {
    state.whatsappMessages = [];
  }
  return {
    config: state.whatsappGateway,
    contacts: state.whatsappContacts,
    messages: state.whatsappMessages,
  };
}

function findAuthorizedWhatsAppContact(phoneOrJid: string): WhatsAppContact | undefined {
  const { contacts } = ensureWhatsAppState();
  return contacts.find((c) => whatsappPhonesMatch(c.normalizedPhone || c.phone, phoneOrJid));
}

function getWhatsAppRuntimeStatus(): WhatsAppRuntimeStatus {
  const { config } = ensureWhatsAppState();
  const snap = whatsappBridge.getSnapshot();
  return {
    ...snap,
    config,
  };
}

async function generateWhatsAppAutoReply(params: {
  contact: WhatsAppContact;
  inboundText: string;
  mediaKind?: 'image' | 'audio' | 'document';
  mediaBuffer?: Buffer;
  mediaMimeType?: string;
  mediaFileName?: string;
  kbDocId?: string;
}): Promise<{ replyText: string; executedActions: ChatExecutedAction[] }> {
  const { contact, inboundText, mediaKind, mediaBuffer, mediaMimeType, mediaFileName, kbDocId } = params;
  const ai = getGeminiClient();
  const { messages } = ensureWhatsAppState();

  const recentThread = messages
    .filter(
      (m) =>
        whatsappPhonesMatch(m.normalizedPhone || m.phone, contact.normalizedPhone) &&
        (m.status === 'Ingested' || m.status === 'Replied' || m.status === 'Sent')
    )
    .slice(0, 8)
    .reverse()
    .map((m) => `${m.direction === 'inbound' ? contact.name : 'PMO Director'} [${m.timestamp}]: ${m.body.slice(0, 400)}`)
    .join('\n');

  const baselinesContext = state.baselines
    .map((b) => `- ${b.domain}: Baseline=${b.baselineValue} | Actual=${b.currentActual} | Variance=${b.varianceText} [${b.status}]`)
    .join('\n');

  const tasksContext = state.tasks
    .slice(0, 12)
    .map((t) => `- [${t.id}] (${t.status}, ${t.priority}) ${t.title} — Assigned: ${t.assignedTo}, Due: ${t.dueDate}`)
    .join('\n');

  const alertsContext = state.notifications
    .slice(0, 10)
    .map((n) => `- [${n.id}] (${n.severity}, ${n.acknowledged ? 'Ack' : 'Open'}) ${n.subject}: ${n.summary}`)
    .join('\n');

  const registerContext = state.registerUpdates
    .slice(0, 10)
    .map((r) => `- [${r.recordCode}] ${r.registerName}: ${r.changeSummary} (${r.approvalState})`)
    .join('\n');

  const kbContext = state.kbDocuments
    .filter((d) => !d.isDuplicate && d.status !== 'Duplicate')
    .slice(0, 24)
    .map((d) => `- [${d.id}] Folder ${d.folderNumber} ${d.folderName} | ${d.title} (${d.status}) | ${d.excerpt}`)
    .join('\n');

  const recentTxnContext = (state.transactionLog || [])
    .slice(0, 15)
    .map((t) => `- [${t.id}] ${t.timestamp} | ${t.actor}: ${t.action} on ${t.targetId} (${t.targetTitle})${t.decision ? ` -> ${t.decision}` : ''}`)
    .join('\n');

  const systemInstruction = `You are the PMO Director Agent responding over WhatsApp for "${state.projectName}" (${state.projectCode}).
You are speaking with an AUTHORIZED stakeholder on the WhatsApp Authorized Reply List:
- Name: ${contact.name}
- Role: ${contact.role}
- Phone: ${contact.phone}
- App Actions Permission: ${contact.canTriggerActions ? 'ALLOWED (you may invoke tools to log risks, tasks, alerts, KB updates, etc.)' : 'READ-ONLY Q&A (do NOT mutate project records; answer strictly from Project KB & live state)'}

WHATSAPP STYLE & GROUNDING RULES:
1. Keep replies crisp, structured, and easy to read on a mobile WhatsApp screen (plain text, short bullet points, no markdown code fences or JSON).
2. Always ground answers strictly in the Project Knowledge Base, baselines, tasks, alerts, and audit log below. Cite exact KB IDs, Task IDs, or Register codes.
3. If the Project Knowledge Base does not contain data for a question, explicitly state that it is not yet in the Project KB, then provide concise general PMO guidance.
4. If the sender attached a site photo, voice note, or document, describe what you observed and cite its filed KB ID (${kbDocId || 'KB-10'}).
5. Never invent facts, numbers, or IDs. End with a short sign-off: "— PMO Director · ${state.projectCode}".

LIVE PROJECT BASELINES:
${baselinesContext || 'No baselines loaded yet.'}

OPEN TASKS:
${tasksContext || 'No tasks.'}

ACTIVE ALERTS:
${alertsContext || 'No active alerts.'}

REGISTER UPDATES:
${registerContext || 'No register updates.'}

KNOWLEDGE BASE SUMMARY:
${kbContext || 'No KB documents uploaded yet.'}

RECENT AUDIT TRANSACTIONS:
${recentTxnContext || 'No transactions recorded yet.'}`;

  const promptParts: Part[] = [
    {
      text: `${recentThread ? `RECENT WHATSAPP CONVERSATION:\n${recentThread}\n\n` : ''}NEW INBOUND WHATSAPP MESSAGE FROM ${contact.name} (${contact.role}):\n${inboundText || '(Media message without caption)'}${mediaKind ? `\nAttachment: ${mediaKind} (${mediaFileName || 'file'})${kbDocId ? ` filed as ${kbDocId}` : ''}` : ''}`,
    },
  ];

  if (mediaBuffer && mediaMimeType) {
    const supportedInline =
      mediaMimeType.startsWith('image/') ||
      mediaMimeType.startsWith('audio/') ||
      mediaMimeType === 'application/pdf';
    if (supportedInline) {
      promptParts.push({
        inlineData: {
          mimeType: mediaMimeType.split(';')[0].trim(),
          data: mediaBuffer.toString('base64'),
        },
      });
    }
  }

  const allowedTools = contact.canTriggerActions
    ? CHAT_TOOLS.filter((t) => t.name !== 'send_pmo_email')
    : [];

  const loopContents: Content[] = [{ role: 'user', parts: promptParts }];
  const executedActions: ChatExecutedAction[] = [];
  let replyText = '';

  for (let turn = 0; turn < 4; turn++) {
    const response = await generateContentWithRetry(ai, {
      contents: loopContents,
      config: {
        systemInstruction,
        ...(allowedTools.length > 0 ? { tools: [{ functionDeclarations: allowedTools }] } : {}),
      },
    });

    const functionCalls = response.functionCalls;
    if (functionCalls && functionCalls.length > 0 && contact.canTriggerActions) {
      const previousContent = response.candidates?.[0]?.content;
      if (previousContent) loopContents.push(previousContent);

      const functionResponseParts: Part[] = [];
      for (const fc of functionCalls) {
        const toolName = fc.name ?? '';
        if (toolName === 'send_pmo_email') {
          functionResponseParts.push({
            functionResponse: {
              id: fc.id,
              name: toolName,
              response: { success: false, error: 'Email dispatch is not triggered from WhatsApp reply loop.' },
            },
          });
          continue;
        }
        const toolArgs = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, unknown>;
        try {
          const { result, action } = await executeChatTool(
            toolName,
            toolArgs,
            'agt-director',
            `${contact.name} (WhatsApp)`
          );
          executedActions.push(action);
          functionResponseParts.push({
            functionResponse: { id: fc.id, name: toolName, response: result },
          });
        } catch (toolErr) {
          functionResponseParts.push({
            functionResponse: {
              id: fc.id,
              name: toolName,
              response: { success: false, error: toolErr instanceof Error ? toolErr.message : String(toolErr) },
            },
          });
        }
      }

      loopContents.push({ role: 'user', parts: functionResponseParts });
      continue;
    }

    replyText = (response.text ?? '').trim();
    break;
  }

  if (!replyText && executedActions.length > 0) {
    replyText = `Completed your request for ${state.projectCode}:\n${executedActions.map((a) => `• ${a.summary}`).join('\n')}\n— PMO Director · ${state.projectCode}`;
  }

  if (!replyText) {
    replyText = `Received your message for ${state.projectName} (${state.projectCode})${kbDocId ? ` and logged it as ${kbDocId}` : ''}. — PMO Director`;
  }

  return { replyText: replyText.slice(0, 3500), executedActions };
}

async function handleInboundWhatsAppMessage(payload: InboundWhatsAppPayload): Promise<void> {
  const { config, messages } = ensureWhatsAppState();

  if (payload.isGroup && config.ignoreGroupMessages) {
    return;
  }

  // Deduplicate by WhatsApp message ID
  if (payload.waMessageId && messages.some((m) => m.waMessageId === payload.waMessageId)) {
    return;
  }

  const ts = nowTimestamp();
  const normalizedPhone = payload.senderPhoneDigits || normalizeWhatsAppPhone(payload.senderDisplayPhone);
  const authorizedContact = normalizedPhone ? findAuthorizedWhatsAppContact(normalizedPhone) : undefined;

  if (!authorizedContact) {
    config.ignoredUnauthorizedCount = (config.ignoredUnauthorizedCount ?? 0) + 1;
    config.lastMessageAt = ts;
    const blockedRecord: WhatsAppMessageRecord = {
      id: `WA-BLK-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`,
      waMessageId: payload.waMessageId,
      direction: 'inbound',
      phone: payload.senderDisplayPhone,
      normalizedPhone,
      contactName: payload.pushName || undefined,
      body: (payload.text || (payload.mediaKind ? `[${payload.mediaKind} attachment]` : '')).slice(0, 1200),
      mediaKind: payload.mediaKind,
      mediaFileName: payload.mediaFileName,
      timestamp: ts,
      status: 'Blocked (Unauthorized)',
    };
    messages.unshift(blockedRecord);
    if (messages.length > 150) messages.length = 150;
    recordTransaction({
      actor: payload.pushName ? `${payload.pushName} (${payload.senderDisplayPhone})` : payload.senderDisplayPhone,
      actorType: 'System',
      category: 'WhatsApp Action',
      action: 'Blocked Unauthorized WhatsApp Sender',
      targetType: 'WhatsApp Gateway',
      targetId: blockedRecord.id,
      targetTitle: payload.senderDisplayPhone,
      decision: 'Ignored (Not on Authorized Reply List)',
      details: 'Sender phone number is not in the WhatsApp Authorized Reply List; no reply was sent and KB was not modified.',
    });
    persistState();
    return;
  }

  let mediaUrl: string | undefined;
  if (payload.mediaBuffer && payload.mediaMimeType) {
    const mediaId = `wa-media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    saveMediaToDisk(mediaId, {
      buffer: payload.mediaBuffer,
      mimeType: payload.mediaMimeType,
      fileName: payload.mediaFileName,
    });
    mediaUrl = `/api/media/${mediaId}`;
  }

  let kbDocId: string | undefined;
  if (config.autoIngestToKb) {
    kbDocId = `KB-10-${Date.now().toString().slice(-5)}`;
    const bodyPreview = (payload.text || `[WhatsApp ${payload.mediaKind || 'message'}]`).slice(0, 500);
    const newDoc: KBDocument = {
      id: kbDocId,
      folderNumber: '10',
      folderName: 'Communications',
      title: `WhatsApp from ${authorizedContact.name} (${authorizedContact.role})`,
      classification: 'WhatsApp Authorized Communication',
      metadataSummary: `From ${authorizedContact.name} (${authorizedContact.phone}) · ${payload.mediaKind ? `Includes ${payload.mediaKind}` : 'Text message'}`,
      revision: 'Rev 00',
      discipline: 'Project Management',
      contractor: authorizedContact.role || 'Authorized Stakeholder',
      area: 'Project-Wide',
      date: ts.slice(0, 10),
      status: 'Approved',
      sourceChannel: 'WhatsApp Web Link',
      inputCategory: 'I',
      linkedAgents: ['agt-director', 'agt-comm'],
      excerpt: bodyPreview,
      textPreview: payload.text.slice(0, 2000),
      fileUrl: mediaUrl,
      fileName: payload.mediaFileName,
      fileMimeType: payload.mediaMimeType,
      fileSizeBytes: payload.mediaBuffer?.length,
    };
    state.kbDocuments.unshift(newDoc);
  }

  const waConnector = state.connectors.find((c) => c.id === 'src-whatsapp');
  if (waConnector) {
    waConnector.recordsIngested += 1;
    waConnector.lastSync = 'Just now';
    waConnector.status = 'Connected';
  }
  const catI = state.inputCategories.find((c) => c.code === 'I');
  if (catI) {
    catI.dailyCount += 1;
    catI.totalCount += 1;
    catI.lastReceived = 'Just now';
  }

  const inboundRecord: WhatsAppMessageRecord = {
    id: `WA-IN-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`,
    waMessageId: payload.waMessageId,
    direction: 'inbound',
    phone: authorizedContact.phone,
    normalizedPhone: authorizedContact.normalizedPhone,
    contactName: authorizedContact.name,
    body: (payload.text || (payload.mediaKind ? `[${payload.mediaKind} attachment]` : '')).slice(0, 2000),
    mediaKind: payload.mediaKind,
    mediaUrl,
    mediaFileName: payload.mediaFileName,
    timestamp: ts,
    status: !config.autoReplyEnabled || !authorizedContact.allowAutoReply ? 'Muted (Auto-Reply Off)' : 'Ingested',
    kbDocId,
  };
  messages.unshift(inboundRecord);
  if (messages.length > 150) messages.length = 150;
  config.lastMessageAt = ts;
  config.lastError = undefined;

  recordTransaction({
    actor: `${authorizedContact.name} (${authorizedContact.phone})`,
    actorType: 'User',
    category: 'WhatsApp Action',
    action: 'Ingested Authorized WhatsApp Message',
    targetType: 'WhatsApp Gateway',
    targetId: kbDocId || inboundRecord.id,
    targetTitle: inboundRecord.body.slice(0, 90) || 'WhatsApp Media',
    decision: inboundRecord.status,
    details: `Authorized sender ${authorizedContact.name} (${authorizedContact.role})${payload.mediaKind ? ` with ${payload.mediaKind}` : ''}.`,
  });
  persistState();

  if (!config.autoReplyEnabled || !authorizedContact.allowAutoReply) {
    return;
  }

  try {
    const { replyText, executedActions } = await generateWhatsAppAutoReply({
      contact: authorizedContact,
      inboundText: payload.text,
      mediaKind: payload.mediaKind,
      mediaBuffer: payload.mediaBuffer,
      mediaMimeType: payload.mediaMimeType,
      mediaFileName: payload.mediaFileName,
      kbDocId,
    });

    const targetJid = payload.replyJid || `${authorizedContact.normalizedPhone}@s.whatsapp.net`;
    const sent = await whatsappBridge.sendText(targetJid, replyText);

    inboundRecord.status = 'Replied';
    inboundRecord.executedActionsSummary = executedActions.map((a) => a.summary);

    const outRecord: WhatsAppMessageRecord = {
      id: `WA-OUT-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`,
      waMessageId: sent.messageId,
      direction: 'outbound',
      phone: authorizedContact.phone,
      normalizedPhone: authorizedContact.normalizedPhone,
      contactName: authorizedContact.name,
      body: replyText,
      timestamp: nowTimestamp(),
      status: 'Sent',
      kbDocId,
      executedActionsSummary: executedActions.map((a) => a.summary),
    };
    messages.unshift(outRecord);
    if (messages.length > 150) messages.length = 150;
    config.lastMessageAt = outRecord.timestamp;

    recordTransaction({
      actor: 'PMO Director Agent',
      actorType: 'AI Agent',
      category: 'WhatsApp Action',
      action: 'Sent WhatsApp Auto-Reply',
      targetType: 'WhatsApp Contact',
      targetId: outRecord.id,
      targetTitle: `${authorizedContact.name} (${authorizedContact.phone})`,
      decision: 'Replied',
      details: executedActions.length > 0
        ? `Executed ${executedActions.length} app action(s) and sent KB-grounded WhatsApp reply.`
        : 'Sent KB-grounded WhatsApp reply to authorized contact.',
    });
    persistState();
  } catch (err) {
    const errText = err instanceof Error ? err.message : String(err);
    inboundRecord.status = 'Failed';
    inboundRecord.error = errText.slice(0, 220);
    config.lastError = errText.slice(0, 220);
    persistState();
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '40mb' }));

  app.get('/api/state', (_req, res) => {
    res.json(state);
  });

  app.get('/api/projects', (_req, res) => {
    res.json({
      activeProjectId: projectsRegistry.activeProjectId,
      projects: projectsRegistry.projects,
    });
  });

  app.post('/api/projects', (req, res) => {
    const projectName = typeof req.body?.projectName === 'string' ? req.body.projectName.trim().slice(0, 140) : '';
    const projectCode = typeof req.body?.projectCode === 'string' ? req.body.projectCode.trim().slice(0, 40) : '';
    const startEmpty = req.body?.startEmpty !== false;
    const copyEmailContacts = req.body?.copyEmailContacts !== false;

    if (!projectName) {
      res.status(400).json({ error: 'Project name is required.' });
      return;
    }

    // Save current active project snapshot cleanly first
    persistState();

    const newProjectId = `prj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    let nextState: PlatformState;

    if (startEmpty) {
      nextState = createEmptyProjectState({
        projectId: newProjectId,
        projectName,
        projectCode,
        timeZone: state.timeZone,
        timeZoneMode: state.timeZoneMode,
        emailGateway: state.emailGateway,
        emailContacts: copyEmailContacts ? state.emailContacts : [],
        whatsappGateway: state.whatsappGateway,
        whatsappContacts: copyEmailContacts ? state.whatsappContacts : [],
      });
    } else {
      const template = createInitialPlatformState();
      template.projectId = newProjectId;
      template.projectName = projectName;
      template.timeZone = state.timeZone;
      template.timeZoneMode = state.timeZoneMode ?? 'auto';
      if (projectCode) {
        template.projectCode = projectCode;
      } else {
        const slug = projectName
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 10) || 'NEW';
        template.projectCode = `PRJ-${slug}-${todayDate().slice(0, 4)}`;
      }
      template.emailGateway = {
        fromName: state.emailGateway?.fromName || 'PMO-Digital Twin',
        defaultRecipients: copyEmailContacts ? state.emailGateway?.defaultRecipients ?? '' : '',
        autoPollEnabled: state.emailGateway?.autoPollEnabled ?? true,
        pollIntervalSeconds: state.emailGateway?.pollIntervalSeconds ?? 120,
        autoReasonOnInbound: state.emailGateway?.autoReasonOnInbound ?? true,
        autoReplyEnabled: state.emailGateway?.autoReplyEnabled ?? true,
        autoSendSiteProgressEmail: state.emailGateway?.autoSendSiteProgressEmail ?? true,
        progressReportRecipients: copyEmailContacts ? state.emailGateway?.progressReportRecipients ?? '' : '',
        reportedProgressKeys: [],
        clearedBeforeEpochMs: Date.now(),
        clearedMessageIds: [],
      };
      template.emailContacts = copyEmailContacts ? structuredClone(state.emailContacts ?? []) : [];
      template.emailMessages = [];
      template.meetingSessions = [];
      template.whatsappGateway = {
        autoReplyEnabled: state.whatsappGateway?.autoReplyEnabled ?? true,
        autoIngestToKb: state.whatsappGateway?.autoIngestToKb ?? true,
        ignoreGroupMessages: state.whatsappGateway?.ignoreGroupMessages ?? true,
        autoConnectOnBoot: state.whatsappGateway?.autoConnectOnBoot ?? true,
        ignoredUnauthorizedCount: 0,
      };
      template.whatsappContacts = copyEmailContacts ? structuredClone(state.whatsappContacts ?? []) : [];
      template.whatsappMessages = [];
      nextState = template;
    }

    const summary = buildProjectSummary(nextState, newProjectId, {
      isBlankWorkspace: startEmpty,
    });
    projectsRegistry.projects.unshift(summary);
    projectsRegistry.activeProjectId = newProjectId;
    replaceActiveStateInPlace(nextState);
    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'Project Config',
      action: 'Create Project Workspace',
      targetType: 'Project',
      targetId: newProjectId,
      targetTitle: `${nextState.projectName} (${nextState.projectCode})`,
      decision: startEmpty ? 'Blank Workspace' : 'Template Workspace',
      details: `Provisioned new project workspace.`,
    });
    persistState();

    res.status(201).json({
      project: summary,
      activeProjectId: projectsRegistry.activeProjectId,
      projects: projectsRegistry.projects,
      state,
    });
  });

  app.post('/api/projects/:id/switch', (req, res) => {
    const requestedId = getSafeProjectId(String(req.params.id || ''));
    if (!requestedId) {
      res.status(400).json({ error: 'Valid project ID is required.' });
      return;
    }
    const targetSummary = projectsRegistry.projects.find((p) => p.id === requestedId);
    if (!targetSummary) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    if (requestedId === projectsRegistry.activeProjectId) {
      res.json({
        activeProjectId: projectsRegistry.activeProjectId,
        projects: projectsRegistry.projects,
        state,
      });
      return;
    }

    persistState();

    const filePath = getProjectFilePath(requestedId);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Project snapshot file was not found on disk.' });
      return;
    }

    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PlatformState>;
      const nextState = normalizeParsedPlatformState(parsed, requestedId);
      if (nextState.timeZoneMode !== 'manual' && isValidIanaTimeZone(state.timeZone)) {
        nextState.timeZone = state.timeZone;
        nextState.timeZoneMode = state.timeZoneMode ?? 'auto';
      }
      projectsRegistry.activeProjectId = requestedId;
      replaceActiveStateInPlace(nextState);
      persistState();
      res.json({
        activeProjectId: projectsRegistry.activeProjectId,
        projects: projectsRegistry.projects,
        state,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load selected project workspace.',
      });
    }
  });

  app.delete('/api/projects/:id', (req, res) => {
    const targetId = getSafeProjectId(String(req.params.id || ''));
    if (!targetId) {
      res.status(400).json({ error: 'Valid project ID is required.' });
      return;
    }
    if (projectsRegistry.projects.length <= 1) {
      res.status(400).json({ error: 'Cannot delete the only remaining project workspace.' });
      return;
    }
    const idx = projectsRegistry.projects.findIndex((p) => p.id === targetId);
    if (idx < 0) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    projectsRegistry.projects.splice(idx, 1);
    const filePath = getProjectFilePath(targetId);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (err) {
      console.warn('Could not delete project file:', err);
    }

    if (projectsRegistry.activeProjectId === targetId) {
      const nextProj = projectsRegistry.projects[0];
      const nextPath = getProjectFilePath(nextProj.id);
      if (fs.existsSync(nextPath)) {
        const raw = fs.readFileSync(nextPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PlatformState>;
        const nextState = normalizeParsedPlatformState(parsed, nextProj.id);
        projectsRegistry.activeProjectId = nextProj.id;
        replaceActiveStateInPlace(nextState);
      }
      persistState();
    } else {
      persistProjectsRegistryOnly();
    }

    res.json({
      deletedId: targetId,
      activeProjectId: projectsRegistry.activeProjectId,
      projects: projectsRegistry.projects,
      state,
    });
  });

  // Option 1: Self-Hosted Browser Meeting Bot Endpoints (Headless or Real Desktop Chrome/Edge)
  app.get('/api/meetings', (_req, res) => {
    res.json({
      meetingSessions: ensureMeetingSessionsState(),
      activeBots: getActiveMeetingBotCount(),
      settings: ensureMeetingBotSettings(),
      capabilities: getMeetingBrowserCapabilities(),
    });
  });

  app.patch('/api/meetings/settings', (req, res) => {
    const settings = ensureMeetingBotSettings();
    const actor =
      (typeof req.body?.actor === 'string' && req.body.actor.trim()) ||
      (typeof req.headers['x-pmo-actor'] === 'string' && req.headers['x-pmo-actor'].trim()) ||
      'PMO Reviewer';

    if (req.body?.browserMode === 'headless' || req.body?.browserMode === 'desktop') {
      settings.browserMode = req.body.browserMode;
    }
    if (typeof req.body?.usePersistentProfile === 'boolean') {
      settings.usePersistentProfile = req.body.usePersistentProfile;
    }
    if (
      req.body?.preferredBrowser === 'auto' ||
      req.body?.preferredBrowser === 'chrome' ||
      req.body?.preferredBrowser === 'msedge' ||
      req.body?.preferredBrowser === 'chromium'
    ) {
      settings.preferredBrowser = req.body.preferredBrowser;
    }

    recordTransaction({
      actor,
      actorType: 'User',
      category: 'Project Config',
      action: 'Updated Meeting Bot Browser Mode',
      targetType: 'MeetingBotSettings',
      targetId: 'meeting-bot-settings',
      targetTitle: `Meeting Bot (${settings.browserMode === 'desktop' ? 'Real Desktop Browser' : 'Headless Browser'})`,
      details: `Browser mode: ${settings.browserMode}, preferred browser: ${settings.preferredBrowser}, persistent profile: ${settings.usePersistentProfile ? 'enabled' : 'disabled'}.`,
    });
    persistState();
    res.json({
      settings,
      capabilities: getMeetingBrowserCapabilities(),
      state,
    });
  });

  app.post('/api/meetings/open-login-browser', async (req, res) => {
    try {
      const settings = ensureMeetingBotSettings();
      const startUrl = typeof req.body?.startUrl === 'string' ? req.body.startUrl.trim() : undefined;
      const result = await openMeetingProfileLoginBrowser({
        preferredBrowser: settings.preferredBrowser,
        startUrl,
      });
      res.json({
        ok: true,
        ...result,
        message: `Opened real desktop ${result.browserLabel} window. Sign into Microsoft Teams, Google Meet, or Zoom once and close the window when finished.`,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode === 500 ? 400 : statusCode).json({ error: message });
    }
  });

  app.post('/api/meetings/join', async (req, res) => {
    try {
      const joinUrl = typeof req.body?.joinUrl === 'string' ? req.body.joinUrl.trim() : '';
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const botDisplayName =
        typeof req.body?.botDisplayName === 'string' ? req.body.botDisplayName.trim() : '';
      const scheduledStart =
        typeof req.body?.scheduledStart === 'string' ? req.body.scheduledStart.trim() : '';
      const browserMode: MeetingBrowserMode | undefined =
        req.body?.browserMode === 'desktop' || req.body?.browserMode === 'headless'
          ? req.body.browserMode
          : undefined;
      if (!joinUrl) {
        res.status(400).json({ error: 'Online meeting HTTPS join URL is required.' });
        return;
      }
      const session = await createAndMaybeJoinMeeting({
        joinUrl,
        title: title || undefined,
        botDisplayName: botDisplayName || undefined,
        browserMode,
        scheduledStart: scheduledStart || undefined,
        source: 'Manual Join',
      });
      res.json({ session, meetingSessions: ensureMeetingSessionsState(), state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode === 500 ? 400 : statusCode).json({ error: message });
    }
  });

  app.post('/api/meetings/:id/leave', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const session = await finalizeMeetingSessionCore(id);
      res.json({ session, meetingSessions: ensureMeetingSessionsState(), state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode === 500 ? 404 : statusCode).json({ error: message });
    }
  });

  app.post('/api/meetings/:id/cancel', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const sessions = ensureMeetingSessionsState();
      const session = sessions.find((s) => s.id === id);
      if (!session) {
        res.status(404).json({ error: 'Meeting session not found.' });
        return;
      }
      if (session.status === 'Scheduled') {
        session.status = 'Cancelled';
        session.endedAt = nowTimestamp();
        session.statusDetail = 'Scheduled attendance cancelled by user.';
        persistState();
      } else {
        await finalizeMeetingSessionCore(id);
      }
      res.json({ session, meetingSessions: sessions, state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  app.delete('/api/meetings/:id', async (req, res) => {
    const id = String(req.params.id || '').trim();
    const sessions = ensureMeetingSessionsState();
    const idx = sessions.findIndex((s) => s.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Meeting session not found.' });
      return;
    }
    const target = sessions[idx];
    if (target.status === 'Joining' || target.status === 'Waiting in Lobby' || target.status === 'Admitted & Recording') {
      await stopMeetingBotRuntime({ session: target, saveMedia: saveMediaToDisk, nowTimestamp }).catch(() => undefined);
    }
    sessions.splice(idx, 1);
    persistState();
    res.json({ meetingSessions: sessions, state });
  });

  function resolveContactPhotoInput(
    rawPhotoDataUrl: unknown,
    rawPhotoUrl: unknown,
    prefix: string
  ): { provided: boolean; url?: string; error?: string } {
    if (typeof rawPhotoDataUrl === 'string' && rawPhotoDataUrl.trim()) {
      const parsed = parseBase64DataUrl(rawPhotoDataUrl.trim());
      if (!parsed || !ALLOWED_IMAGE_MIMES.has(parsed.mimeType.toLowerCase())) {
        return { provided: true, error: 'Contact photo must be a valid PNG, JPG, or WEBP image.' };
      }
      const buffer = Buffer.from(parsed.base64, 'base64');
      if (buffer.length === 0) {
        return { provided: true, error: 'Contact photo image is empty.' };
      }
      if (buffer.length > 4 * 1024 * 1024) {
        return { provided: true, error: 'Contact photo exceeds the 4 MB limit.' };
      }
      const ext = parsed.mimeType.includes('png')
        ? 'png'
        : parsed.mimeType.includes('webp')
          ? 'webp'
          : 'jpg';
      const mediaId = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`;
      saveMediaToDisk(mediaId, {
        buffer,
        mimeType: parsed.mimeType.toLowerCase(),
        fileName: `${mediaId}.${ext}`,
      });
      return { provided: true, url: `/api/media/${mediaId}` };
    }
    if (rawPhotoUrl === null || rawPhotoUrl === '' || rawPhotoDataUrl === '') {
      return { provided: true, url: undefined };
    }
    if (typeof rawPhotoUrl === 'string' && rawPhotoUrl.trim().startsWith('/api/media/')) {
      return { provided: true, url: rawPhotoUrl.trim().slice(0, 200) };
    }
    return { provided: false };
  }

  // Contacts Directory (Strict Allowlist for Standalone Email & PMO Director Communication)
  app.get('/api/email/contacts', (_req, res) => {
    res.json({ emailContacts: getAuthorizedContacts() });
  });

  app.post('/api/email/contacts', (req, res) => {
    const name = typeof req.body?.name === 'string' ? sanitizeHeaderField(req.body.name, 80) : '';
    const emailRaw = typeof req.body?.email === 'string' ? sanitizeHeaderField(req.body.email, 140).toLowerCase() : '';
    const role = typeof req.body?.role === 'string' ? sanitizeHeaderField(req.body.role, 80) : '';
    const canTriggerActions =
      typeof req.body?.canTriggerActions === 'boolean' ? req.body.canTriggerActions : true;
    const employmentNumber =
      typeof req.body?.employmentNumber === 'string' && req.body.employmentNumber.trim()
        ? sanitizeHeaderField(req.body.employmentNumber, 60)
        : undefined;
    const idNumber =
      typeof req.body?.idNumber === 'string' && req.body.idNumber.trim()
        ? sanitizeHeaderField(req.body.idNumber, 60)
        : undefined;

    if (!name || !role || !EMAIL_ADDR_REGEX.test(emailRaw)) {
      res.status(400).json({ error: 'Valid contact Name, Role, and Email address are required.' });
      return;
    }

    const photoResolved = resolveContactPhotoInput(req.body?.photoDataUrl, req.body?.photoUrl, 'avatar_email');
    if (photoResolved.error) {
      res.status(400).json({ error: photoResolved.error });
      return;
    }

    const contacts = getAuthorizedContacts();
    if (contacts.some((c) => c.email.toLowerCase() === emailRaw)) {
      res.status(400).json({ error: `${emailRaw} is already in the Contacts Directory.` });
      return;
    }

    const contact: EmailContact = {
      id: `CNT-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
      name,
      email: emailRaw,
      role,
      canTriggerActions,
      photoUrl: photoResolved.url,
      employmentNumber,
      idNumber,
      addedAt: todayDate(),
    };
    contacts.unshift(contact);
    // Clear any stale ignored message cache so newly authorized contacts can be polled immediately
    ignoredInboundMessageIds.clear();
    persistState();
    res.json({ contact, emailContacts: contacts, state });
  });

  app.patch('/api/email/contacts/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    const contacts = getAuthorizedContacts();
    const contact = contacts.find((c) => c.id === id);
    if (!contact) {
      res.status(404).json({ error: 'Contact not found in directory.' });
      return;
    }
    const previousEmail = contact.email.toLowerCase();
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      contact.name = sanitizeHeaderField(req.body.name, 80);
    }
    if (typeof req.body?.role === 'string' && req.body.role.trim()) {
      contact.role = sanitizeHeaderField(req.body.role, 80);
    }
    if (typeof req.body?.email === 'string' && req.body.email.trim()) {
      const nextEmail = sanitizeHeaderField(req.body.email, 140).toLowerCase();
      if (!EMAIL_ADDR_REGEX.test(nextEmail)) {
        res.status(400).json({ error: 'Invalid contact email address.' });
        return;
      }
      if (nextEmail !== previousEmail && contacts.some((c) => c.id !== id && c.email.toLowerCase() === nextEmail)) {
        res.status(400).json({ error: `${nextEmail} already exists in the Contacts Directory.` });
        return;
      }
      contact.email = nextEmail;
      // Update defaultRecipients and progressReportRecipients if they referenced the old email
      const cfg = ensureEmailGatewayState();
      const updatedDefaults = parseRecipientEmails(cfg.defaultRecipients)
        .map((a) => (a.toLowerCase() === previousEmail ? nextEmail : a));
      cfg.defaultRecipients = updatedDefaults.join(', ');
      const updatedProgress = parseRecipientEmails(cfg.progressReportRecipients || '')
        .map((a) => (a.toLowerCase() === previousEmail ? nextEmail : a));
      cfg.progressReportRecipients = updatedProgress.join(', ');
    }
    if (typeof req.body?.canTriggerActions === 'boolean') {
      contact.canTriggerActions = req.body.canTriggerActions;
    }
    if (req.body?.employmentNumber !== undefined) {
      contact.employmentNumber =
        typeof req.body.employmentNumber === 'string' && req.body.employmentNumber.trim()
          ? sanitizeHeaderField(req.body.employmentNumber, 60)
          : undefined;
    }
    if (req.body?.idNumber !== undefined) {
      contact.idNumber =
        typeof req.body.idNumber === 'string' && req.body.idNumber.trim()
          ? sanitizeHeaderField(req.body.idNumber, 60)
          : undefined;
    }
    const photoResolved = resolveContactPhotoInput(req.body?.photoDataUrl, req.body?.photoUrl, 'avatar_email');
    if (photoResolved.error) {
      res.status(400).json({ error: photoResolved.error });
      return;
    }
    if (photoResolved.provided) {
      contact.photoUrl = photoResolved.url;
    }
    ignoredInboundMessageIds.clear();
    persistState();
    res.json({ contact, emailContacts: contacts, status: getPublicEmailStatus(), state });
  });

  app.delete('/api/email/contacts/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    const contacts = getAuthorizedContacts();
    const idx = contacts.findIndex((c) => c.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Contact not found in directory.' });
      return;
    }
    const [removed] = contacts.splice(idx, 1);
    const cfg = ensureEmailGatewayState();
    const remainingAllowed = new Set(contacts.map((c) => c.email.toLowerCase()));
    cfg.defaultRecipients = parseRecipientEmails(cfg.defaultRecipients)
      .filter((addr) => addr.toLowerCase() !== removed.email.toLowerCase() && remainingAllowed.has(addr.toLowerCase()))
      .join(', ');
    cfg.progressReportRecipients = parseRecipientEmails(cfg.progressReportRecipients || '')
      .filter((addr) => addr.toLowerCase() !== removed.email.toLowerCase() && remainingAllowed.has(addr.toLowerCase()))
      .join(', ');
    persistState();
    res.json({ emailContacts: contacts, status: getPublicEmailStatus(), state });
  });

  // Dedicated Standalone Mailbox (IMAP / SMTP) Endpoints
  app.get('/api/email/status', (_req, res) => {
    res.json(getPublicEmailStatus());
  });

  app.patch('/api/email/settings', (req, res) => {
    const cfg = ensureEmailGatewayState();
    if (typeof req.body?.fromName === 'string' && req.body.fromName.trim()) {
      cfg.fromName = sanitizeHeaderField(req.body.fromName, 80);
    }
    const allowedSet = new Set(getAuthorizedContacts().map((c) => c.email.toLowerCase()));
    if (typeof req.body?.defaultRecipients === 'string') {
      const parsed = parseRecipientEmails(req.body.defaultRecipients);
      const unauthorized = parsed.filter((a) => !allowedSet.has(a.toLowerCase()));
      if (unauthorized.length > 0) {
        res.status(400).json({
          error: `Default recipients must belong to Contacts Directory. Not authorized: ${unauthorized.join(', ')}`,
        });
        return;
      }
      cfg.defaultRecipients = parsed.join(', ');
    }
    if (typeof req.body?.progressReportRecipients === 'string') {
      const parsedProgress = parseRecipientEmails(req.body.progressReportRecipients);
      const unauthorizedProgress = parsedProgress.filter((a) => !allowedSet.has(a.toLowerCase()));
      if (unauthorizedProgress.length > 0) {
        res.status(400).json({
          error: `Approved progress recipients must belong to Contacts Directory. Not authorized: ${unauthorizedProgress.join(', ')}`,
        });
        return;
      }
      cfg.progressReportRecipients = parsedProgress.join(', ');
    }
    if (typeof req.body?.autoPollEnabled === 'boolean') {
      cfg.autoPollEnabled = req.body.autoPollEnabled;
    }
    if (typeof req.body?.autoReasonOnInbound === 'boolean') {
      cfg.autoReasonOnInbound = req.body.autoReasonOnInbound;
    }
    if (typeof req.body?.autoReplyEnabled === 'boolean') {
      cfg.autoReplyEnabled = req.body.autoReplyEnabled;
    }
    if (typeof req.body?.autoSendSiteProgressEmail === 'boolean') {
      cfg.autoSendSiteProgressEmail = req.body.autoSendSiteProgressEmail;
    }
    if (req.body?.pollIntervalSeconds !== undefined) {
      const val = Number(req.body.pollIntervalSeconds);
      if (Number.isFinite(val)) {
        cfg.pollIntervalSeconds = Math.min(3600, Math.max(30, Math.round(val)));
      }
    }
    persistState();
    res.json({ status: getPublicEmailStatus(), state });
  });

  app.post('/api/email/test', async (_req, res) => {
    const creds = resolveMailboxEnvConfig();
    const cfg = ensureEmailGatewayState();
    if (!creds.configured) {
      res.status(400).json({
        error: `Mailbox credentials incomplete. Add ${creds.missingEnvVars.join(', ')} in Settings > Secrets.`,
        status: getPublicEmailStatus(),
      });
      return;
    }

    const [imapRes, smtpRes] = await Promise.all([
      (async () => {
        const client = createImapClient(creds);
        try {
          await client.connect();
          const status = await client.status('INBOX', { messages: true, unseen: true });
          const totalMsgs = status && typeof status === 'object' ? (status.messages ?? 0) : 0;
          const unseenMsgs = status && typeof status === 'object' ? (status.unseen ?? 0) : 0;
          await client.logout().catch(() => {});
          return {
            ok: true,
            detail: `Connected to ${creds.imapHost}:${creds.imapPort} (${totalMsgs} total, ${unseenMsgs} unseen)`,
          };
        } catch (err) {
          await client.close();
          return {
            ok: false,
            detail: err instanceof Error ? err.message : String(err),
          };
        }
      })(),
      (async () => {
        try {
          const transporter = createSmtpTransporter(creds);
          await transporter.verify();
          return {
            ok: true,
            detail: `Authenticated with ${creds.smtpHost}:${creds.smtpPort}`,
          };
        } catch (err) {
          return {
            ok: false,
            detail: err instanceof Error ? err.message : String(err),
          };
        }
      })(),
    ]);

    const imapOk = imapRes.ok;
    const smtpOk = smtpRes.ok;
    const imapDetail = imapRes.detail;
    const smtpDetail = smtpRes.detail;

    const emailConn = state.connectors.find((c) => c.id === 'src-email');
    if (emailConn) {
      emailConn.status = imapOk && smtpOk ? 'Connected' : 'Attention';
      emailConn.lastSync = nowTimestamp();
    }
    cfg.lastError = imapOk && smtpOk ? undefined : `${!imapOk ? `IMAP: ${imapDetail}` : ''} ${!smtpOk ? `SMTP: ${smtpDetail}` : ''}`.trim().slice(0, 220);
    persistState();

    if (!imapOk || !smtpOk) {
      res.status(502).json({
        error: `Connection verification incomplete — ${!imapOk ? `IMAP: ${imapDetail}` : 'IMAP OK'}; ${!smtpOk ? `SMTP: ${smtpDetail}` : 'SMTP OK'}`,
        imapOk,
        smtpOk,
        imapDetail,
        smtpDetail,
        status: getPublicEmailStatus(),
        state,
      });
      return;
    }

    res.json({
      imapOk,
      smtpOk,
      imapDetail,
      smtpDetail,
      status: getPublicEmailStatus(),
      state,
    });
  });

  app.post('/api/email/poll', async (req, res) => {
    try {
      const maxMessages = Number(req.body?.maxMessages || 12);
      const outcome = await pollStandaloneInboxOnce({ maxMessages });
      res.json({
        ...outcome,
        status: getPublicEmailStatus(),
        state,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode === 500 ? 502 : statusCode).json({
        error: message,
        status: getPublicEmailStatus(),
        state,
      });
    }
  });

  app.delete('/api/email/messages', (_req, res) => {
    const cfg = ensureEmailGatewayState();
    const current = Array.isArray(state.emailMessages) ? state.emailMessages : [];
    const clearedCount = current.length;
    const prevIds = Array.isArray(cfg.clearedMessageIds) ? cfg.clearedMessageIds : [];
    const newlyClearedIds = current
      .map((m) => m.messageId)
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    cfg.clearedMessageIds = Array.from(new Set([...prevIds, ...newlyClearedIds])).slice(-400);
    cfg.clearedBeforeEpochMs = Date.now();
    cfg.lastError = undefined;
    cfg.lastPollSummary = `Cleared ${clearedCount} logged email record(s) from standalone mailbox`;
    state.emailMessages = [];
    persistState();
    res.json({
      clearedCount,
      status: getPublicEmailStatus(),
      state,
    });
  });

  app.post('/api/email/send', async (req, res) => {
    try {
      const to = typeof req.body?.to === 'string' || Array.isArray(req.body?.to) ? req.body.to : '';
      const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
      const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
      if (!subject || !body) {
        res.status(400).json({ error: 'Email subject and message body are required.' });
        return;
      }

      const record = await sendStandaloneEmail({
        to,
        subject,
        textBody: body,
        sentByLabel: 'PMO Governance Console',
      });
      persistState();
      res.json({ record, status: getPublicEmailStatus(), state });
    } catch (err) {
      persistState();
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode === 500 ? 400 : statusCode).json({ error: message, state });
    }
  });

  app.post('/api/email/send-report', async (req, res) => {
    try {
      const reportId = typeof req.body?.reportId === 'string' ? req.body.reportId.trim() : '';
      const report = state.reports.find((r) => r.id === reportId);
      if (!report) {
        res.status(404).json({ error: 'Executive report not found.' });
        return;
      }

      const to = typeof req.body?.to === 'string' || Array.isArray(req.body?.to) ? req.body.to : '';
      const linkedEvidence = state.siteEvidence.filter((e) => e.reportId === report.id);
      const pdfReport = await buildExecutiveReportPdfBuffer({
        report,
        projectName: state.projectName,
        projectCode: state.projectCode,
        evidenceItems: linkedEvidence,
      });

      const textBody = `${report.title}\nStatus: ${report.headlineStatus} (${report.cadence} · ${report.generatedAt})\n\nExecutive Summary:\n${report.summary}\n\nKey Metrics:\n${report.metrics.map((m) => `- ${m.label}: ${m.value} (${m.delta})`).join('\n')}\n\nKey Findings:\n${report.highlights.map((h, i) => `${i + 1}. ${h}`).join('\n')}`;

      const htmlBody = `<div style="font-family:sans-serif;max-width:680px;color:#0f172a;line-height:1.5;">
        <div style="font-size:12px;color:#1d4ed8;font-weight:600;">${escapeHtml(state.projectName)} · ${escapeHtml(state.projectCode)}</div>
        <h2 style="font-size:18px;margin:6px 0 4px 0;">${escapeHtml(report.title)}</h2>
        <div style="font-size:12px;color:#64748b;margin-bottom:14px;">${escapeHtml(report.id)} · ${escapeHtml(report.cadence)} · Status: <strong>${escapeHtml(report.headlineStatus)}</strong></div>
        <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">
          <tr>
            ${report.metrics
              .map(
                (m) => `<td style="border:1px solid #e2e8f0;padding:8px 10px;background:#f8fafc;">
                  <div style="font-size:11px;color:#64748b;">${escapeHtml(m.label)}</div>
                  <div style="font-size:15px;font-weight:700;color:#0f172a;">${escapeHtml(m.value)}</div>
                  <div style="font-size:11px;color:#475569;">${escapeHtml(m.delta)}</div>
                </td>`
              )
              .join('')}
          </tr>
        </table>
        <h3 style="font-size:13px;margin:0 0 6px 0;">Executive Summary</h3>
        <p style="font-size:13px;color:#334155;margin:0 0 14px 0;">${escapeHtml(report.summary)}</p>
        <h3 style="font-size:13px;margin:0 0 6px 0;">Key Findings &amp; Directives</h3>
        <ul style="font-size:13px;color:#334155;padding-left:18px;margin:0;">
          ${report.highlights.map((h) => `<li style="margin-bottom:4px;">${escapeHtml(h)}</li>`).join('')}
        </ul>
      </div>`;

      const record = await sendStandaloneEmail({
        to,
        subject: `[PMO Report · ${report.headlineStatus}] ${report.title}`,
        textBody,
        htmlBody,
        attachments: [
          {
            filename: pdfReport.fileName,
            content: pdfReport.buffer,
            contentType: 'application/pdf',
          },
        ],
        linkedReportId: report.id,
        sentByLabel: report.generatedBy,
      });
      report.progressReported = true;
      report.progressReportedAt = record.timestamp;
      report.progressEmailSent = true;
      report.progressEmailId = record.id;
      report.progressEmailSentAt = record.timestamp;
      report.progressEmailRecipients = record.to;
      report.progressEmailNote = `Sent manually via SMTP (${record.id})`;
      recordReportedProgressKeys([`rpt:${report.id}`]);
      persistState();
      res.json({ record, status: getPublicEmailStatus(), state });
    } catch (err) {
      persistState();
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode === 500 ? 400 : statusCode).json({ error: message, state });
    }
  });

  app.post('/api/email/send-alert', async (req, res) => {
    try {
      const entityType = req.body?.entityType === 'clarification' ? 'clarification' : 'notification';
      const entityId = typeof req.body?.entityId === 'string' ? req.body.entityId.trim() : '';
      const to = typeof req.body?.to === 'string' || Array.isArray(req.body?.to) ? req.body.to : '';

      if (entityType === 'clarification') {
        const clar = state.clarifications.find((c) => c.id === entityId);
        if (!clar) {
          res.status(404).json({ error: 'Clarification request not found.' });
          return;
        }
        const subject = `[PMO RFI / Clarification ${clar.refCode}] To ${clar.targetParty}`;
        const textBody = `Ref: ${clar.refCode}\nTarget Party: ${clar.targetParty}\nClause Reference: ${clar.contractClauseRef}\nRequested By: ${clar.requestedByAgent}\nResponse Due: ${clar.dueDate}\n\nQuestion / Action Required:\n${clar.question}`;
        const record = await sendStandaloneEmail({
          to,
          subject,
          textBody,
          sentByLabel: clar.requestedByAgent,
        });
        persistState();
        res.json({ record, status: getPublicEmailStatus(), state });
        return;
      }

      const notif = state.notifications.find((n) => n.id === entityId);
      if (!notif) {
        res.status(404).json({ error: 'Alert notification not found.' });
        return;
      }
      const subject = `[PMO ${notif.severity} Alert · ${notif.id}] ${notif.subject}`;
      const textBody = `Alert ID: ${notif.id}\nSeverity: ${notif.severity}\nIntended Recipient: ${notif.recipient}\nIssued By: ${notif.createdByAgent}\nTimestamp: ${notif.timestamp}\n\nSummary:\n${notif.summary}`;
      const record = await sendStandaloneEmail({
        to,
        subject,
        textBody,
        sentByLabel: notif.createdByAgent,
      });
      persistState();
      res.json({ record, status: getPublicEmailStatus(), state });
    } catch (err) {
      persistState();
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode === 500 ? 400 : statusCode).json({ error: message, state });
    }
  });

  // =========================================================================
  // WHATSAPP WEB QR-CODE LINK & AUTHORIZED REPLY LIST API
  // =========================================================================
  app.get('/api/whatsapp/status', (_req, res) => {
    res.json(getWhatsAppRuntimeStatus());
  });

  app.post('/api/whatsapp/connect', async (req, res) => {
    try {
      const forceFreshQr = req.body?.forceFreshQr === true;
      await whatsappBridge.connect({ forceFreshQr });
      recordTransaction({
        actor: resolveRequestActor(req),
        actorType: 'User',
        category: 'WhatsApp Action',
        action: forceFreshQr ? 'Requested Fresh WhatsApp QR Code' : 'Initiated WhatsApp Web Link',
        targetType: 'WhatsApp Gateway',
        targetId: 'whatsapp-web-link',
        targetTitle: 'WhatsApp Web Multi-Device Session',
        decision: whatsappBridge.getSnapshot().status,
        details: 'Started WhatsApp Web QR pairing session.',
      });
      persistState();
      res.json({ status: getWhatsAppRuntimeStatus(), state });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to start WhatsApp Web connection.' });
    }
  });

  app.post('/api/whatsapp/disconnect', async (req, res) => {
    try {
      const clearAuth = req.body?.clearAuth !== false;
      await whatsappBridge.disconnect(clearAuth);
      const waConn = state.connectors.find((c) => c.id === 'src-whatsapp');
      if (waConn) {
        waConn.status = 'Attention';
      }
      recordTransaction({
        actor: resolveRequestActor(req),
        actorType: 'User',
        category: 'WhatsApp Action',
        action: clearAuth ? 'Unlinked WhatsApp Device' : 'Disconnected WhatsApp Session',
        targetType: 'WhatsApp Gateway',
        targetId: 'whatsapp-web-link',
        targetTitle: 'WhatsApp Web Multi-Device Session',
        decision: 'Disconnected',
        details: clearAuth
          ? 'Logged out WhatsApp Web session and removed local pairing keys.'
          : 'Closed active WhatsApp Web socket.',
      });
      persistState();
      res.json({ status: getWhatsAppRuntimeStatus(), state });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to disconnect WhatsApp.' });
    }
  });

  app.patch('/api/whatsapp/settings', (req, res) => {
    const { config } = ensureWhatsAppState();
    if (typeof req.body?.autoReplyEnabled === 'boolean') config.autoReplyEnabled = req.body.autoReplyEnabled;
    if (typeof req.body?.autoIngestToKb === 'boolean') config.autoIngestToKb = req.body.autoIngestToKb;
    if (typeof req.body?.ignoreGroupMessages === 'boolean') config.ignoreGroupMessages = req.body.ignoreGroupMessages;
    if (typeof req.body?.autoConnectOnBoot === 'boolean') config.autoConnectOnBoot = req.body.autoConnectOnBoot;
    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'WhatsApp Action',
      action: 'Updated WhatsApp Gateway Settings',
      targetType: 'WhatsApp Gateway',
      targetId: 'whatsapp-settings',
      targetTitle: 'WhatsApp Routing & Reply Policy',
      decision: config.autoReplyEnabled ? 'Auto-Reply Active' : 'Auto-Reply Paused',
      details: `Auto-reply=${config.autoReplyEnabled}, KB ingest=${config.autoIngestToKb}, Ignore groups=${config.ignoreGroupMessages}.`,
    });
    persistState();
    res.json({ status: getWhatsAppRuntimeStatus(), state });
  });

  app.post('/api/whatsapp/contacts', (req, res) => {
    const { contacts } = ensureWhatsAppState();
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 100) : '';
    const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim().slice(0, 40) : '';
    const role = typeof req.body?.role === 'string' ? req.body.role.trim().slice(0, 80) : 'Project Stakeholder';
    const allowAutoReply = req.body?.allowAutoReply !== false;
    const canTriggerActions = req.body?.canTriggerActions !== false;
    const receiveAlerts = req.body?.receiveAlerts !== false;
    const employmentNumber =
      typeof req.body?.employmentNumber === 'string' && req.body.employmentNumber.trim()
        ? req.body.employmentNumber.trim().slice(0, 60)
        : undefined;
    const idNumber =
      typeof req.body?.idNumber === 'string' && req.body.idNumber.trim()
        ? req.body.idNumber.trim().slice(0, 60)
        : undefined;

    const normalizedPhone = normalizeWhatsAppPhone(rawPhone);
    if (!name) {
      res.status(400).json({ error: 'Contact name is required.' });
      return;
    }
    if (!isValidWhatsAppPhoneDigits(normalizedPhone)) {
      res.status(400).json({
        error: 'Enter a valid WhatsApp number with international country code (7 to 15 digits, e.g. +971 50 123 4567).',
      });
      return;
    }
    const photoResolved = resolveContactPhotoInput(req.body?.photoDataUrl, req.body?.photoUrl, 'avatar_wa');
    if (photoResolved.error) {
      res.status(400).json({ error: photoResolved.error });
      return;
    }
    if (contacts.some((c) => whatsappPhonesMatch(c.normalizedPhone, normalizedPhone))) {
      res.status(409).json({ error: 'This WhatsApp number is already in the Authorized Reply List.' });
      return;
    }

    const contact: WhatsAppContact = {
      id: `WAC-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`,
      name,
      phone: rawPhone.startsWith('+') ? rawPhone : formatPhoneDisplay(normalizedPhone),
      normalizedPhone,
      role: role || 'Project Stakeholder',
      allowAutoReply,
      canTriggerActions,
      receiveAlerts,
      photoUrl: photoResolved.url,
      employmentNumber,
      idNumber,
      addedAt: nowTimestamp(),
    };
    contacts.unshift(contact);
    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'WhatsApp Action',
      action: 'Added Authorized WhatsApp Contact',
      targetType: 'WhatsApp Contact',
      targetId: contact.id,
      targetTitle: `${contact.name} (${contact.phone})`,
      decision: allowAutoReply ? 'Auto-Reply Enabled' : 'Auto-Reply Muted',
      details: `Role: ${contact.role} · App Actions: ${canTriggerActions ? 'Allowed' : 'Read-Only'}.`,
    });
    persistState();
    res.status(201).json({ contact, status: getWhatsAppRuntimeStatus(), state });
  });

  app.patch('/api/whatsapp/contacts/:id', (req, res) => {
    const { contacts } = ensureWhatsAppState();
    const contact = contacts.find((c) => c.id === req.params.id);
    if (!contact) {
      res.status(404).json({ error: 'Authorized WhatsApp contact not found.' });
      return;
    }
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      contact.name = req.body.name.trim().slice(0, 100);
    }
    if (typeof req.body?.role === 'string' && req.body.role.trim()) {
      contact.role = req.body.role.trim().slice(0, 80);
    }
    if (typeof req.body?.phone === 'string' && req.body.phone.trim()) {
      const normalized = normalizeWhatsAppPhone(req.body.phone);
      if (!isValidWhatsAppPhoneDigits(normalized)) {
        res.status(400).json({ error: 'Invalid international phone number.' });
        return;
      }
      contact.phone = req.body.phone.trim().slice(0, 40);
      contact.normalizedPhone = normalized;
    }
    if (typeof req.body?.allowAutoReply === 'boolean') contact.allowAutoReply = req.body.allowAutoReply;
    if (typeof req.body?.canTriggerActions === 'boolean') contact.canTriggerActions = req.body.canTriggerActions;
    if (typeof req.body?.receiveAlerts === 'boolean') contact.receiveAlerts = req.body.receiveAlerts;
    if (req.body?.employmentNumber !== undefined) {
      contact.employmentNumber =
        typeof req.body.employmentNumber === 'string' && req.body.employmentNumber.trim()
          ? req.body.employmentNumber.trim().slice(0, 60)
          : undefined;
    }
    if (req.body?.idNumber !== undefined) {
      contact.idNumber =
        typeof req.body.idNumber === 'string' && req.body.idNumber.trim()
          ? req.body.idNumber.trim().slice(0, 60)
          : undefined;
    }
    const photoResolved = resolveContactPhotoInput(req.body?.photoDataUrl, req.body?.photoUrl, 'avatar_wa');
    if (photoResolved.error) {
      res.status(400).json({ error: photoResolved.error });
      return;
    }
    if (photoResolved.provided) {
      contact.photoUrl = photoResolved.url;
    }

    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'WhatsApp Action',
      action: 'Updated Authorized WhatsApp Contact',
      targetType: 'WhatsApp Contact',
      targetId: contact.id,
      targetTitle: `${contact.name} (${contact.phone})`,
      decision: contact.allowAutoReply ? 'Auto-Reply Active' : 'Auto-Reply Muted',
      details: `Permissions updated: Auto-Reply=${contact.allowAutoReply}, Actions=${contact.canTriggerActions}, Alerts=${contact.receiveAlerts}.`,
    });
    persistState();
    res.json({ contact, status: getWhatsAppRuntimeStatus(), state });
  });

  app.delete('/api/whatsapp/contacts/:id', (req, res) => {
    const { contacts } = ensureWhatsAppState();
    const idx = contacts.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Authorized WhatsApp contact not found.' });
      return;
    }
    const [removed] = contacts.splice(idx, 1);
    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'WhatsApp Action',
      action: 'Removed Authorized WhatsApp Contact',
      targetType: 'WhatsApp Contact',
      targetId: removed.id,
      targetTitle: `${removed.name} (${removed.phone})`,
      decision: 'Removed',
      details: 'Number removed from WhatsApp Authorized Reply List.',
    });
    persistState();
    res.json({ removedId: removed.id, status: getWhatsAppRuntimeStatus(), state });
  });

  app.post('/api/whatsapp/send', async (req, res) => {
    try {
      const { contacts, messages, config } = ensureWhatsAppState();
      const contactId = typeof req.body?.contactId === 'string' ? req.body.contactId.trim() : '';
      const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
      const messageText = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 3500) : '';

      if (!messageText) {
        res.status(400).json({ error: 'Message text cannot be empty.' });
        return;
      }

      const contact =
        (contactId ? contacts.find((c) => c.id === contactId) : undefined) ||
        (rawPhone ? findAuthorizedWhatsAppContact(rawPhone) : undefined);

      if (!contact) {
        res.status(403).json({
          error: 'Recipient is not on the WhatsApp Authorized Reply List. Add the number to the authorized list before sending.',
        });
        return;
      }

      const sent = await whatsappBridge.sendText(contact.normalizedPhone, messageText);
      const ts = nowTimestamp();
      const record: WhatsAppMessageRecord = {
        id: `WA-OUT-${Date.now().toString().slice(-6)}-${Math.floor(10 + Math.random() * 89)}`,
        waMessageId: sent.messageId,
        direction: 'outbound',
        phone: contact.phone,
        normalizedPhone: contact.normalizedPhone,
        contactName: contact.name,
        body: messageText,
        timestamp: ts,
        status: 'Sent',
      };
      messages.unshift(record);
      if (messages.length > 150) messages.length = 150;
      config.lastMessageAt = ts;
      config.lastError = undefined;

      recordTransaction({
        actor: resolveRequestActor(req),
        actorType: 'User',
        category: 'WhatsApp Action',
        action: 'Sent Direct WhatsApp Message',
        targetType: 'WhatsApp Contact',
        targetId: record.id,
        targetTitle: `${contact.name} (${contact.phone})`,
        decision: 'Sent',
        details: messageText.slice(0, 140),
      });
      persistState();
      res.json({ record, status: getWhatsAppRuntimeStatus(), state });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to send WhatsApp message.' });
    }
  });

  app.delete('/api/whatsapp/messages', (req, res) => {
    const { messages, config } = ensureWhatsAppState();
    const clearedCount = messages.length;
    messages.length = 0;
    config.ignoredUnauthorizedCount = 0;
    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'WhatsApp Action',
      action: 'Cleared WhatsApp Activity Log',
      targetType: 'WhatsApp Gateway',
      targetId: 'whatsapp-log',
      targetTitle: `${clearedCount} logged message(s)`,
      decision: 'Cleared',
      details: 'Cleared WhatsApp activity log history for active project.',
    });
    persistState();
    res.json({ clearedCount, status: getWhatsAppRuntimeStatus(), state });
  });

  // Canonical Site Location Directory endpoints (controlled dropdown list for site engineers)
  app.get('/api/locations', (_req, res) => {
    res.json({ siteLocations: state.siteLocations });
  });

  app.post('/api/locations', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const sector = typeof req.body?.sector === 'string' && req.body.sector.trim() ? req.body.sector.trim().slice(0, 80) : 'General Sector';
    const level = typeof req.body?.level === 'string' && req.body.level.trim() ? req.body.level.trim().slice(0, 80) : 'All Levels';
    const defaultDiscipline =
      typeof req.body?.defaultDiscipline === 'string' && req.body.defaultDiscipline.trim()
        ? req.body.defaultDiscipline.trim().slice(0, 80)
        : 'Multi-Discipline';
    const defaultContractor =
      typeof req.body?.defaultContractor === 'string' && req.body.defaultContractor.trim()
        ? req.body.defaultContractor.trim().slice(0, 100)
        : 'Project Team';
    const viewpointHint =
      typeof req.body?.viewpointHint === 'string' && req.body.viewpointHint.trim()
        ? req.body.viewpointHint.trim().slice(0, 120)
        : undefined;
    const zoneCode =
      typeof req.body?.zoneCode === 'string' && req.body.zoneCode.trim()
        ? req.body.zoneCode.trim().slice(0, 32)
        : undefined;
    const linkedDesignDocIds = Array.isArray(req.body?.linkedDesignDocIds)
      ? req.body.linkedDesignDocIds.filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim())).slice(0, 40)
      : undefined;
    const linkedScheduleWbsIds = Array.isArray(req.body?.linkedScheduleWbsIds)
      ? req.body.linkedScheduleWbsIds.filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim())).slice(0, 40)
      : undefined;
    const linkedScheduleActivityCodes = Array.isArray(req.body?.linkedScheduleActivityCodes)
      ? req.body.linkedScheduleActivityCodes.filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim())).slice(0, 60)
      : undefined;
    const source: SiteLocation['source'] =
      req.body?.source === 'AI Suggested' || req.body?.source === 'System Seed' ? req.body.source : 'Manual';
    const rationale =
      typeof req.body?.rationale === 'string' && req.body.rationale.trim()
        ? req.body.rationale.trim().slice(0, 300)
        : undefined;

    if (!name) {
      res.status(400).json({ error: 'Location name is required.' });
      return;
    }

    const duplicate = state.siteLocations.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (duplicate) {
      res.status(400).json({ error: `Location "${duplicate.name}" already exists in the dropdown directory.` });
      return;
    }

    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'zone';
    const newLoc: SiteLocation = {
      id: `loc-${slug}-${Math.floor(100 + Math.random() * 900)}`,
      name,
      sector,
      level,
      defaultDiscipline,
      defaultContractor,
      viewpointHint,
      zoneCode,
      linkedDesignDocIds,
      linkedScheduleWbsIds,
      linkedScheduleActivityCodes,
      source,
      rationale,
    };

    state.siteLocations.push(newLoc);
    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'Project Config',
      action: 'Add Site Location Zone',
      targetType: 'Site Location',
      targetId: newLoc.id,
      targetTitle: newLoc.name,
      decision: newLoc.source,
      details: `Added zone (${newLoc.sector} · ${newLoc.level}) with ${newLoc.linkedDesignDocIds?.length || 0} drawing(s) & ${newLoc.linkedScheduleActivityCodes?.length || 0} activity link(s).`,
    });
    persistState();
    res.json({ location: newLoc, state });
  });

  app.patch('/api/locations/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    const loc = state.siteLocations.find((l) => l.id === id);
    if (!loc) {
      res.status(404).json({ error: 'Site location not found.' });
      return;
    }

    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      const nextName = req.body.name.trim().slice(0, 120);
      const conflict = state.siteLocations.find(
        (l) => l.id !== id && l.name.toLowerCase() === nextName.toLowerCase()
      );
      if (conflict) {
        res.status(400).json({ error: `Another location named "${conflict.name}" already exists.` });
        return;
      }
      loc.name = nextName;
    }
    if (typeof req.body?.sector === 'string' && req.body.sector.trim()) loc.sector = req.body.sector.trim().slice(0, 80);
    if (typeof req.body?.level === 'string' && req.body.level.trim()) loc.level = req.body.level.trim().slice(0, 80);
    if (typeof req.body?.defaultDiscipline === 'string' && req.body.defaultDiscipline.trim()) {
      loc.defaultDiscipline = req.body.defaultDiscipline.trim().slice(0, 80);
    }
    if (typeof req.body?.defaultContractor === 'string' && req.body.defaultContractor.trim()) {
      loc.defaultContractor = req.body.defaultContractor.trim().slice(0, 100);
    }
    if (typeof req.body?.viewpointHint === 'string') {
      loc.viewpointHint = req.body.viewpointHint.trim().slice(0, 120) || undefined;
    }
    if (typeof req.body?.zoneCode === 'string') {
      loc.zoneCode = req.body.zoneCode.trim().slice(0, 32) || undefined;
    }
    if (Array.isArray(req.body?.linkedDesignDocIds)) {
      loc.linkedDesignDocIds = req.body.linkedDesignDocIds
        .filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim()))
        .slice(0, 40);
    }
    if (Array.isArray(req.body?.linkedScheduleWbsIds)) {
      loc.linkedScheduleWbsIds = req.body.linkedScheduleWbsIds
        .filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim()))
        .slice(0, 40);
    }
    if (Array.isArray(req.body?.linkedScheduleActivityCodes)) {
      loc.linkedScheduleActivityCodes = req.body.linkedScheduleActivityCodes
        .filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim()))
        .slice(0, 60);
    }

    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'Project Config',
      action: 'Update Site Location Zone',
      targetType: 'Site Location',
      targetId: loc.id,
      targetTitle: loc.name,
      details: `Updated zone links (${loc.linkedDesignDocIds?.length || 0} drawings, ${loc.linkedScheduleActivityCodes?.length || 0} activities).`,
    });
    persistState();
    res.json({ location: loc, state });
  });

  app.delete('/api/locations/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    if (state.siteLocations.length <= 1) {
      res.status(400).json({ error: 'At least one canonical site location must remain configured.' });
      return;
    }
    const idx = state.siteLocations.findIndex((l) => l.id === id);
    if (idx === -1) {
      res.status(404).json({ error: 'Site location not found.' });
      return;
    }
    const [removed] = state.siteLocations.splice(idx, 1);
    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'Project Config',
      action: 'Remove Site Location Zone',
      targetType: 'Site Location',
      targetId: removed.id,
      targetTitle: removed.name,
      details: `Removed canonical zone from directory.`,
    });
    persistState();
    res.json({ state });
  });

  // Synthesize project zoning & canonical site locations from uploaded Drawings (Folder 02/03) + P6 .xer schedule
  app.post('/api/locations/propose-zoning', async (req, res) => {
    try {
      const requestedScheduleDocId =
        typeof req.body?.scheduleDocId === 'string' ? req.body.scheduleDocId.trim() : '';

      const designDocs = state.kbDocuments.filter(
        (d) =>
          d.folderNumber === '02' ||
          d.folderNumber === '03' ||
          (d.fileName && /\.(dwg|dxf|rvt|ifc)$/i.test(d.fileName))
      );

      const scheduleDocs = state.kbDocuments.filter(
        (d) =>
          d.folderNumber === '08' ||
          d.classification === 'Primavera P6 Schedule (.xer)' ||
          (d.fileName && /\.xer$/i.test(d.fileName))
      );

      const targetScheduleDoc =
        (requestedScheduleDocId ? scheduleDocs.find((d) => d.id === requestedScheduleDocId) : null) ||
        scheduleDocs.find((d) => d.baseCaseStatus === 'Active Base Case' && getParsedXerForDoc(d)) ||
        scheduleDocs.find((d) => getParsedXerForDoc(d)) ||
        scheduleDocs[0] ||
        null;

      if (designDocs.length === 0 && !targetScheduleDoc) {
        res.status(400).json({
          error:
            'Upload at least one engineering drawing (Folder 02/03) or Primavera P6 .xer schedule (Folder 08) before generating project zoning.',
        });
        return;
      }

      const parsedXer = targetScheduleDoc ? getParsedXerForDoc(targetScheduleDoc) : null;
      const validDesignIds = new Set(designDocs.map((d) => d.id));
      const validWbsIds = new Set((parsedXer?.wbsNodes || []).map((w) => w.wbsId));
      const validActivityCodes = new Set((parsedXer?.activities || []).map((a) => a.code));

      // Group sample activities by WBS for prompt context
      const activitiesByWbs = new Map<string, { code: string; name: string; isCritical: boolean }[]>();
      if (parsedXer) {
        for (const act of parsedXer.activities) {
          const list = activitiesByWbs.get(act.wbsId) || [];
          if (list.length < 4 || (act.isCritical && list.length < 6)) {
            list.push({ code: act.code, name: act.name, isCritical: act.isCritical });
            activitiesByWbs.set(act.wbsId, list);
          }
        }
      }

      const wbsContextLines: string[] = [];
      if (parsedXer) {
        const prioritizedWbs = parsedXer.wbsNodes
          .filter((w) => !w.isRoot && w.totalActivities > 0)
          .sort((a, b) => {
            const levelScoreA = a.level >= 1 && a.level <= 3 ? 0 : 1;
            const levelScoreB = b.level >= 1 && b.level <= 3 ? 0 : 1;
            return levelScoreA - levelScoreB || b.totalActivities - a.totalActivities;
          })
          .slice(0, 70);

        for (const w of prioritizedWbs) {
          const sampleActs = (activitiesByWbs.get(w.wbsId) || [])
            .slice(0, 4)
            .map((a) => `${a.code}:${a.name.slice(0, 55)}`)
            .join('; ');
          wbsContextLines.push(
            `- wbsId="${w.wbsId}" | code="${w.shortName}" | level=${w.level} | name="${w.name}" | tasks=${w.totalActivities} (${w.criticalCount} critical)${sampleActs ? ` | samples=[${sampleActs}]` : ''}`
          );
        }
      }

      const drawingsContextLines = designDocs.slice(0, 40).map((d) =>
        `- kbId="${d.id}" | title="${d.title}" | file="${d.fileName || 'n/a'}" | disc="${d.discipline}" | area="${d.area}" | meta="${d.metadataSummary}"${d.excerpt ? ` | excerpt="${d.excerpt.slice(0, 140)}"` : ''}`
      );

      // Attach up to 3 readable drawing PDF/image previews if uploaded on disk (<= 3.5 MB each)
      const drawingMediaParts: Part[] = [];
      for (const d of designDocs.slice(0, 10)) {
        if (drawingMediaParts.length >= 3) break;
        if (!d.fileUrl || !d.fileUrl.startsWith('/api/media/')) continue;
        const mId = d.fileUrl.replace('/api/media/', '').split('?')[0].replace(/[^a-zA-Z0-9_-]/g, '');
        const media = mId ? getMediaFromStoreOrDisk(mId) : undefined;
        if (!media || media.buffer.length > 3.5 * 1024 * 1024) continue;
        if (media.mimeType === 'application/pdf' || ALLOWED_IMAGE_MIMES.has(media.mimeType)) {
          drawingMediaParts.push({
            inlineData: {
              mimeType: media.mimeType,
              data: media.buffer.toString('base64'),
            },
          });
        }
      }

      const ai = getGeminiClient();
      const promptText = `You are a Principal PMO Planning & Engineering Director setting up canonical Project Zoning and Site Location Distribution.
Analyze the uploaded Engineering Drawings (Folder 02/03) and the Primavera P6 Schedule (.xer WBS & Activities) below to define 5 to 14 distinct physical Project Zones / Site Locations.

RULES:
1. Ground every zone strictly in the provided project drawings, areas, facility names, and P6 WBS/activity structures.
2. Each zone represents a physical construction area/sector/level/facility where field engineers will take site photos and track progress.
3. For each zone, link exact matching kbId values from ENGINEERING DRAWINGS into linkedDesignDocIds, exact wbsId values from SCHEDULE WBS into linkedScheduleWbsIds, and exact P6 task codes (from samples) into linkedScheduleActivityCodes. Never invent IDs that are not listed below.
4. Provide a short, grounded rationale explaining how the zone connects the design package(s) and schedule WBS/activities.

PROJECT CONTEXT:
Active Schedule: ${parsedXer ? `${parsedXer.summary.projectTitle} (${parsedXer.summary.projectCode}), ${parsedXer.summary.totalActivities} tasks, Data Date ${parsedXer.summary.dataDate}` : targetScheduleDoc ? `${targetScheduleDoc.title} — ${targetScheduleDoc.excerpt}` : 'None'}

ENGINEERING DRAWINGS (${designDocs.length}):
${drawingsContextLines.length > 0 ? drawingsContextLines.join('\n') : '(No drawings uploaded yet — derive zones from schedule WBS and facility structure.)'}

SCHEDULE WBS & SAMPLE ACTIVITIES:
${wbsContextLines.length > 0 ? wbsContextLines.join('\n') : '(No detailed .xer WBS parsed — use schedule document summary.)'}`;

      const response = await generateContentWithRetry(ai, {
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [...drawingMediaParts, { text: promptText }],
        },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              analysisSummary: {
                type: Type.STRING,
                description: '2-3 sentence executive summary of how the project zoning was structured from drawings and schedule.',
              },
              zones: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    zoneCode: { type: Type.STRING },
                    name: { type: Type.STRING },
                    sector: { type: Type.STRING },
                    level: { type: Type.STRING },
                    defaultDiscipline: { type: Type.STRING },
                    defaultContractor: { type: Type.STRING },
                    viewpointHint: { type: Type.STRING },
                    linkedDesignDocIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                    linkedScheduleWbsIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                    linkedScheduleActivityCodes: { type: Type.ARRAY, items: { type: Type.STRING } },
                    rationale: { type: Type.STRING },
                    confidence: { type: Type.STRING },
                  },
                  required: ['zoneCode', 'name', 'sector', 'level', 'defaultDiscipline', 'defaultContractor', 'rationale'],
                },
              },
            },
            required: ['analysisSummary', 'zones'],
          },
        },
      });

      const rawJson = (response.text || '{}').trim();
      const parsedOut = JSON.parse(rawJson) as {
        analysisSummary?: string;
        zones?: Array<{
          zoneCode?: string;
          name?: string;
          sector?: string;
          level?: string;
          defaultDiscipline?: string;
          defaultContractor?: string;
          viewpointHint?: string;
          linkedDesignDocIds?: string[];
          linkedScheduleWbsIds?: string[];
          linkedScheduleActivityCodes?: string[];
          rationale?: string;
          confidence?: string;
        }>;
      };

      const zones = (Array.isArray(parsedOut.zones) ? parsedOut.zones : [])
        .filter((z) => z && typeof z.name === 'string' && z.name.trim())
        .slice(0, 18)
        .map((z, idx) => {
          const filteredWbs = Array.isArray(z.linkedScheduleWbsIds)
            ? z.linkedScheduleWbsIds.filter((id) => validWbsIds.has(id))
            : [];
          let filteredActs = Array.isArray(z.linkedScheduleActivityCodes)
            ? z.linkedScheduleActivityCodes.filter((code) => validActivityCodes.has(code))
            : [];

          // Auto-populate representative activity codes from linked WBS if none listed explicitly
          if (filteredActs.length === 0 && filteredWbs.length > 0 && parsedXer) {
            const wbsSet = new Set(filteredWbs);
            filteredActs = parsedXer.activities
              .filter((a) => wbsSet.has(a.wbsId))
              .slice(0, 6)
              .map((a) => a.code);
          }

          const confRaw = (z.confidence || '').trim();
          const confidence: 'High' | 'Medium' | 'Low' =
            confRaw === 'High' || confRaw === 'Low' ? confRaw : 'Medium';

          return {
            tempId: `prop-${Date.now()}-${idx}`,
            zoneCode: (z.zoneCode || `Z-${String(idx + 1).padStart(2, '0')}`).trim().slice(0, 24),
            name: z.name!.trim().slice(0, 120),
            sector: (z.sector || 'General Sector').trim().slice(0, 80),
            level: (z.level || 'All Levels').trim().slice(0, 80),
            defaultDiscipline: (z.defaultDiscipline || 'Multi-Discipline').trim().slice(0, 80),
            defaultContractor: (z.defaultContractor || 'Project Team').trim().slice(0, 100),
            viewpointHint: z.viewpointHint?.trim().slice(0, 120) || undefined,
            linkedDesignDocIds: Array.isArray(z.linkedDesignDocIds)
              ? z.linkedDesignDocIds.filter((id) => validDesignIds.has(id))
              : [],
            linkedScheduleWbsIds: filteredWbs,
            linkedScheduleActivityCodes: filteredActs.slice(0, 15),
            rationale: (z.rationale || 'Derived from project drawings and schedule WBS.').trim().slice(0, 280),
            confidence,
          };
        });

      res.json({
        analysisSummary:
          parsedOut.analysisSummary ||
          `Proposed ${zones.length} project zones cross-referenced across ${designDocs.length} drawing records and ${parsedXer ? `${parsedXer.summary.totalActivities} .xer schedule activities` : 'schedule metadata'}.`,
        drawingsCount: designDocs.length,
        scheduleTitle: parsedXer?.summary.projectTitle || targetScheduleDoc?.title || 'Schedule',
        hasParsedXer: Boolean(parsedXer),
        zones,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Apply approved/edited Project Zones into canonical state.siteLocations
  app.post('/api/locations/apply-zoning', (req, res) => {
    try {
      const rawZones = Array.isArray(req.body?.zones) ? req.body.zones : [];
      const replaceExisting = Boolean(req.body?.replaceExisting);

      if (rawZones.length === 0) {
        res.status(400).json({ error: 'Select or define at least one zone to apply.' });
        return;
      }

      const rawSource = typeof req.body?.source === 'string' ? req.body.source.trim() : '';
      const validSource: SiteLocation['source'] =
        rawSource === 'Excel Import'
          ? 'Excel Import'
          : rawSource === 'Manual'
            ? 'Manual'
            : 'AI Suggested';

      const normalized: SiteLocation[] = [];
      const seenNames = new Set<string>();
      for (const z of rawZones) {
        const name = typeof z?.name === 'string' ? z.name.trim().slice(0, 120) : '';
        if (!name || seenNames.has(name.toLowerCase())) continue;
        seenNames.add(name.toLowerCase());

        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'zone';
        normalized.push({
          id: `loc-${slug}-${Math.floor(100 + Math.random() * 900)}`,
          zoneCode: typeof z?.zoneCode === 'string' && z.zoneCode.trim() ? z.zoneCode.trim().slice(0, 32) : undefined,
          name,
          sector: typeof z?.sector === 'string' && z.sector.trim() ? z.sector.trim().slice(0, 80) : 'General Sector',
          level: typeof z?.level === 'string' && z.level.trim() ? z.level.trim().slice(0, 80) : 'All Levels',
          defaultDiscipline:
            typeof z?.defaultDiscipline === 'string' && z.defaultDiscipline.trim()
              ? z.defaultDiscipline.trim().slice(0, 80)
              : 'Multi-Discipline',
          defaultContractor:
            typeof z?.defaultContractor === 'string' && z.defaultContractor.trim()
              ? z.defaultContractor.trim().slice(0, 100)
              : 'Project Team',
          viewpointHint:
            typeof z?.viewpointHint === 'string' && z.viewpointHint.trim()
              ? z.viewpointHint.trim().slice(0, 120)
              : undefined,
          linkedDesignDocIds: Array.isArray(z?.linkedDesignDocIds)
            ? z.linkedDesignDocIds.filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim())).slice(0, 40)
            : [],
          linkedScheduleWbsIds: Array.isArray(z?.linkedScheduleWbsIds)
            ? z.linkedScheduleWbsIds.filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim())).slice(0, 40)
            : [],
          linkedScheduleActivityCodes: Array.isArray(z?.linkedScheduleActivityCodes)
            ? z.linkedScheduleActivityCodes.filter((v: unknown): v is string => typeof v === 'string' && Boolean(v.trim())).slice(0, 60)
            : [],
          source: validSource,
          rationale:
            typeof z?.rationale === 'string' && z.rationale.trim() ? z.rationale.trim().slice(0, 300) : undefined,
        });
      }

      if (normalized.length === 0) {
        res.status(400).json({ error: 'No valid zone names provided.' });
        return;
      }

      if (replaceExisting) {
        state.siteLocations = normalized;
      } else {
        for (const loc of normalized) {
          const existing = state.siteLocations.find((e) => e.name.toLowerCase() === loc.name.toLowerCase());
          if (existing) {
            existing.zoneCode = loc.zoneCode || existing.zoneCode;
            existing.sector = loc.sector;
            existing.level = loc.level;
            existing.defaultDiscipline = loc.defaultDiscipline;
            existing.defaultContractor = loc.defaultContractor;
            existing.viewpointHint = loc.viewpointHint || existing.viewpointHint;
            existing.linkedDesignDocIds = loc.linkedDesignDocIds;
            existing.linkedScheduleWbsIds = loc.linkedScheduleWbsIds;
            existing.linkedScheduleActivityCodes = loc.linkedScheduleActivityCodes;
            existing.source = loc.source;
            existing.rationale = loc.rationale;
          } else {
            state.siteLocations.push(loc);
          }
        }
      }

      recordTransaction({
        actor: resolveRequestActor(req),
        actorType: 'User',
        category: 'Project Config',
        action: validSource === 'Excel Import' ? 'Import Project Zoning from Excel' : 'Apply Project Zoning Matrix',
        targetType: 'Project Zoning',
        targetId: state.projectId || 'prj-default',
        targetTitle: `${normalized.length} Zone(s) Applied`,
        decision: replaceExisting ? 'Replaced Zoning' : 'Merged Zoning',
        details: normalized.map((z) => z.name).slice(0, 6).join(', '),
      });

      persistState();
      res.json({ appliedCount: normalized.length, state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Download predefined Excel (.xlsx) template (or export current project zones into editable Excel template)
  app.get('/api/locations/excel-template', async (req, res) => {
    try {
      const includeCurrent = req.query?.includeCurrent === '1' || req.query?.includeCurrent === 'true';
      const encoding = typeof req.query?.encoding === 'string' ? req.query.encoding.trim().toLowerCase() : '';
      const { buffer, fileName } = await buildZoningExcelTemplateBuffer({
        projectName: state.projectName,
        projectCode: state.projectCode,
        existingLocations: state.siteLocations,
        includeCurrent,
      });
      const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (encoding === 'base64') {
        res.json({
          fileName,
          mimeType,
          byteLength: buffer.length,
          base64: buffer.toString('base64'),
        });
        return;
      }
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to generate zoning Excel template.',
      });
    }
  });

  // Parse uploaded Excel (.xlsx) or CSV (.csv) predefined zones & locations list for preview before applying
  app.post('/api/locations/parse-excel', async (req, res) => {
    try {
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
      const rawDataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl.trim() : '';

      if (!fileName || !rawDataUrl) {
        res.status(400).json({ error: 'Please select an Excel (.xlsx) or CSV (.csv) file to upload.' });
        return;
      }

      const base64Payload = rawDataUrl.includes(',') ? rawDataUrl.slice(rawDataUrl.indexOf(',') + 1) : rawDataUrl;
      const buffer = Buffer.from(base64Payload, 'base64');

      const parsed = await parseZoningSpreadsheetBuffer({ fileName, buffer });
      res.json(parsed);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to read the uploaded spreadsheet.',
      });
    }
  });

  // =========================================================================
  // PROJECT ORGANIZATION STRUCTURE (MANUAL CRUD + EXCEL/CSV/DOCUMENT IMPORT)
  // =========================================================================

  function ensureOrgStructureArray(): ProjectOrgMember[] {
    if (!Array.isArray(state.organizationStructure)) {
      state.organizationStructure = [];
    }
    return state.organizationStructure;
  }

  function wouldCreateOrgCycle(members: ProjectOrgMember[], memberId: string, candidateParentId: string | null): boolean {
    if (!candidateParentId) return false;
    if (candidateParentId === memberId) return true;
    const byId = new Map(members.map((m) => [m.id, m]));
    const visited = new Set<string>([memberId]);
    let cursor: string | null | undefined = candidateParentId;
    while (cursor) {
      if (visited.has(cursor)) return true;
      visited.add(cursor);
      cursor = byId.get(cursor)?.parentId ?? null;
    }
    return false;
  }

  app.get('/api/organization', (_req, res) => {
    res.json({
      organizationStructure: ensureOrgStructureArray(),
      organizationMeta: state.organizationMeta ?? null,
    });
  });

  app.get('/api/organization/excel-template', async (req, res) => {
    try {
      const includeCurrent = req.query?.includeCurrent === '1' || req.query?.includeCurrent === 'true';
      const encoding = typeof req.query?.encoding === 'string' ? req.query.encoding.trim().toLowerCase() : '';
      const { buffer, fileName } = await buildOrgStructureExcelTemplateBuffer({
        projectName: state.projectName,
        projectCode: state.projectCode,
        existingMembers: ensureOrgStructureArray(),
        includeCurrent,
      });
      const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (encoding === 'base64') {
        res.json({
          fileName,
          mimeType,
          byteLength: buffer.length,
          base64: buffer.toString('base64'),
        });
        return;
      }
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to generate organization Excel template.',
      });
    }
  });

  app.post('/api/organization/members', (req, res) => {
    const members = ensureOrgStructureArray();
    const roleTitle = typeof req.body?.roleTitle === 'string' ? req.body.roleTitle.trim().slice(0, 120) : '';
    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim().slice(0, 120) : '';
    if (!roleTitle && !fullName) {
      res.status(400).json({ error: 'Role title or full name is required.' });
      return;
    }

    const rawParentId = typeof req.body?.parentId === 'string' && req.body.parentId.trim() ? req.body.parentId.trim() : null;
    if (rawParentId && !members.some((m) => m.id === rawParentId)) {
      res.status(400).json({ error: 'Selected reporting manager does not exist.' });
      return;
    }

    const photoResolved = resolveContactPhotoInput(req.body?.photoDataUrl, req.body?.photoUrl, 'avatar_org');
    if (photoResolved.error) {
      res.status(400).json({ error: photoResolved.error });
      return;
    }

    const ts = nowTimestamp();
    const newMember: ProjectOrgMember = {
      id: `org-${Date.now().toString(36)}-${Math.floor(Math.random() * 900 + 100)}`,
      positionCode: typeof req.body?.positionCode === 'string' && req.body.positionCode.trim()
        ? req.body.positionCode.trim().slice(0, 32)
        : undefined,
      fullName: fullName || `TBD — ${roleTitle}`,
      roleTitle: roleTitle || 'Project Team Member',
      department: typeof req.body?.department === 'string' && req.body.department.trim()
        ? req.body.department.trim().slice(0, 100)
        : 'General PMO',
      entityGroup: normalizeOrgEntityGroup(typeof req.body?.entityGroup === 'string' ? req.body.entityGroup : undefined),
      companyName: typeof req.body?.companyName === 'string' && req.body.companyName.trim()
        ? req.body.companyName.trim().slice(0, 120)
        : 'Project Organization',
      parentId: rawParentId,
      email: typeof req.body?.email === 'string' && req.body.email.trim() ? req.body.email.trim().slice(0, 160) : undefined,
      phone: typeof req.body?.phone === 'string' && req.body.phone.trim() ? req.body.phone.trim().slice(0, 60) : undefined,
      photoUrl: photoResolved.url,
      employmentNumber: typeof req.body?.employmentNumber === 'string' && req.body.employmentNumber.trim()
        ? req.body.employmentNumber.trim().slice(0, 60)
        : undefined,
      idNumber: typeof req.body?.idNumber === 'string' && req.body.idNumber.trim()
        ? req.body.idNumber.trim().slice(0, 60)
        : undefined,
      locationOrZone: typeof req.body?.locationOrZone === 'string' && req.body.locationOrZone.trim()
        ? req.body.locationOrZone.trim().slice(0, 120)
        : undefined,
      responsibilities: typeof req.body?.responsibilities === 'string' && req.body.responsibilities.trim()
        ? req.body.responsibilities.trim().slice(0, 400)
        : undefined,
      approvalAuthority: typeof req.body?.approvalAuthority === 'string' && req.body.approvalAuthority.trim()
        ? req.body.approvalAuthority.trim().slice(0, 120)
        : undefined,
      status: normalizeOrgMemberStatus(typeof req.body?.status === 'string' ? req.body.status : (!fullName ? 'Vacant' : 'Active')),
      source: 'Manual',
      updatedAt: ts,
    };

    members.push(newMember);
    state.organizationMeta = {
      ...(state.organizationMeta ?? {}),
      lastUpdatedAt: ts,
    };

    recordTransaction({
      actor: resolveRequestActor(req, 'PMO Administrator'),
      actorType: 'User',
      category: 'Project Config',
      action: 'Add Organization Position',
      targetType: 'Organization Member',
      targetId: newMember.positionCode || newMember.id,
      targetTitle: `${newMember.roleTitle} (${newMember.fullName})`,
      decision: newMember.status,
      details: `${newMember.entityGroup} · ${newMember.companyName} · ${newMember.department}`,
    });

    persistState();
    res.json({ member: newMember, state });
  });

  app.patch('/api/organization/members/:id', (req, res) => {
    const members = ensureOrgStructureArray();
    const id = String(req.params.id || '').trim();
    const member = members.find((m) => m.id === id);
    if (!member) {
      res.status(404).json({ error: 'Organization member not found.' });
      return;
    }

    if (req.body?.parentId !== undefined) {
      const nextParentId = typeof req.body.parentId === 'string' && req.body.parentId.trim() ? req.body.parentId.trim() : null;
      if (nextParentId && !members.some((m) => m.id === nextParentId)) {
        res.status(400).json({ error: 'Selected reporting manager does not exist.' });
        return;
      }
      if (wouldCreateOrgCycle(members, id, nextParentId)) {
        res.status(400).json({ error: 'Cannot set reporting line to this person or one of their subordinates (circular hierarchy).' });
        return;
      }
      member.parentId = nextParentId;
    }

    if (typeof req.body?.roleTitle === 'string' && req.body.roleTitle.trim()) {
      member.roleTitle = req.body.roleTitle.trim().slice(0, 120);
    }
    if (typeof req.body?.fullName === 'string' && req.body.fullName.trim()) {
      member.fullName = req.body.fullName.trim().slice(0, 120);
    }
    if (req.body?.positionCode !== undefined) {
      member.positionCode = typeof req.body.positionCode === 'string' && req.body.positionCode.trim()
        ? req.body.positionCode.trim().slice(0, 32)
        : undefined;
    }
    if (typeof req.body?.department === 'string' && req.body.department.trim()) {
      member.department = req.body.department.trim().slice(0, 100);
    }
    if (typeof req.body?.entityGroup === 'string') {
      member.entityGroup = normalizeOrgEntityGroup(req.body.entityGroup);
    }
    if (typeof req.body?.companyName === 'string' && req.body.companyName.trim()) {
      member.companyName = req.body.companyName.trim().slice(0, 120);
    }
    if (req.body?.email !== undefined) {
      member.email = typeof req.body.email === 'string' && req.body.email.trim() ? req.body.email.trim().slice(0, 160) : undefined;
    }
    if (req.body?.phone !== undefined) {
      member.phone = typeof req.body.phone === 'string' && req.body.phone.trim() ? req.body.phone.trim().slice(0, 60) : undefined;
    }
    if (req.body?.employmentNumber !== undefined) {
      member.employmentNumber = typeof req.body.employmentNumber === 'string' && req.body.employmentNumber.trim()
        ? req.body.employmentNumber.trim().slice(0, 60)
        : undefined;
    }
    if (req.body?.idNumber !== undefined) {
      member.idNumber = typeof req.body.idNumber === 'string' && req.body.idNumber.trim()
        ? req.body.idNumber.trim().slice(0, 60)
        : undefined;
    }
    const photoResolved = resolveContactPhotoInput(req.body?.photoDataUrl, req.body?.photoUrl, 'avatar_org');
    if (photoResolved.error) {
      res.status(400).json({ error: photoResolved.error });
      return;
    }
    if (photoResolved.provided) {
      member.photoUrl = photoResolved.url;
    }
    if (req.body?.locationOrZone !== undefined) {
      member.locationOrZone = typeof req.body.locationOrZone === 'string' && req.body.locationOrZone.trim()
        ? req.body.locationOrZone.trim().slice(0, 120)
        : undefined;
    }
    if (req.body?.responsibilities !== undefined) {
      member.responsibilities = typeof req.body.responsibilities === 'string' && req.body.responsibilities.trim()
        ? req.body.responsibilities.trim().slice(0, 400)
        : undefined;
    }
    if (req.body?.approvalAuthority !== undefined) {
      member.approvalAuthority = typeof req.body.approvalAuthority === 'string' && req.body.approvalAuthority.trim()
        ? req.body.approvalAuthority.trim().slice(0, 120)
        : undefined;
    }
    if (typeof req.body?.status === 'string') {
      member.status = normalizeOrgMemberStatus(req.body.status);
    }

    const ts = nowTimestamp();
    member.updatedAt = ts;
    state.organizationMeta = {
      ...(state.organizationMeta ?? {}),
      lastUpdatedAt: ts,
    };

    recordTransaction({
      actor: resolveRequestActor(req, 'PMO Administrator'),
      actorType: 'User',
      category: 'Project Config',
      action: 'Update Organization Position',
      targetType: 'Organization Member',
      targetId: member.positionCode || member.id,
      targetTitle: `${member.roleTitle} (${member.fullName})`,
      decision: member.status,
      details: `${member.entityGroup} · ${member.companyName}`,
    });

    persistState();
    res.json({ member, state });
  });

  app.delete('/api/organization/members/:id', (req, res) => {
    const members = ensureOrgStructureArray();
    const id = String(req.params.id || '').trim();
    const idx = members.findIndex((m) => m.id === id);
    if (idx < 0) {
      res.status(404).json({ error: 'Organization member not found.' });
      return;
    }

    const [removed] = members.splice(idx, 1);
    // Re-parent direct reports to the removed member's manager so no sub-tree is orphaned
    for (const m of members) {
      if (m.parentId === removed.id) {
        m.parentId = removed.parentId ?? null;
      }
    }

    const ts = nowTimestamp();
    state.organizationMeta = {
      ...(state.organizationMeta ?? {}),
      lastUpdatedAt: ts,
    };

    recordTransaction({
      actor: resolveRequestActor(req, 'PMO Administrator'),
      actorType: 'User',
      category: 'Project Config',
      action: 'Remove Organization Position',
      targetType: 'Organization Member',
      targetId: removed.positionCode || removed.id,
      targetTitle: `${removed.roleTitle} (${removed.fullName})`,
      decision: 'Removed',
      details: 'Direct reports automatically reassigned to parent reporting line.',
    });

    persistState();
    res.json({ removedId: id, state });
  });

  // Upload & parse Organization Structure from Excel (.xlsx/.xlsm), CSV, JSON, PDF, Image (org chart diagram), or Text
  app.post('/api/organization/parse-upload', async (req, res) => {
    try {
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
      const mimeTypeRaw = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim().toLowerCase() : '';
      const rawDataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl.trim() : '';

      if (!fileName || !rawDataUrl) {
        res.status(400).json({ error: 'Please select an Excel, CSV, PDF, image, or text organization chart file to upload.' });
        return;
      }

      const parsedDataUrl = parseBase64DataUrl(rawDataUrl);
      const base64Payload = parsedDataUrl ? parsedDataUrl.base64 : rawDataUrl.includes(',') ? rawDataUrl.slice(rawDataUrl.indexOf(',') + 1) : rawDataUrl;
      const effectiveMime = (mimeTypeRaw || parsedDataUrl?.mimeType || 'application/octet-stream').toLowerCase();
      const buffer = Buffer.from(base64Payload, 'base64');

      if (buffer.length === 0) {
        res.status(400).json({ error: 'The uploaded file is empty.' });
        return;
      }
      if (buffer.length > 15 * 1024 * 1024) {
        res.status(400).json({ error: 'Uploaded file exceeds the 15 MB limit.' });
        return;
      }

      const lowerName = fileName.toLowerCase();

      // 1) Spreadsheet path (.xlsx, .xlsm, .csv)
      if (
        /\.(xlsx|xlsm|csv)$/i.test(lowerName) ||
        effectiveMime.includes('spreadsheet') ||
        effectiveMime.includes('excel') ||
        effectiveMime === 'text/csv'
      ) {
        const parsed = await parseOrgStructureSpreadsheetBuffer(buffer, fileName);
        res.json({
          ...parsed,
          sourceType: 'Excel Import' as const,
          sheetOrSourceName: parsed.sheetName,
        });
        return;
      }

      // 2) JSON path
      if (lowerName.endsWith('.json') || effectiveMime === 'application/json') {
        const rawJson = JSON.parse(buffer.toString('utf8'));
        const list: unknown[] = Array.isArray(rawJson)
          ? rawJson
          : Array.isArray((rawJson as { members?: unknown[] })?.members)
            ? (rawJson as { members: unknown[] }).members
            : [];
        if (list.length === 0) {
          res.status(400).json({ error: 'JSON file does not contain an array of organization members.' });
          return;
        }
        const members: ProposedOrgMember[] = list
          .map((item) => {
            const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
            const roleTitle = String(obj.roleTitle || obj.role || obj.title || '').trim().slice(0, 120);
            const fullName = String(obj.fullName || obj.name || '').trim().slice(0, 120);
            if (!roleTitle && !fullName) return null;
            return {
              positionCode: String(obj.positionCode || obj.code || '').trim().slice(0, 32) || undefined,
              roleTitle: roleTitle || 'Project Team Member',
              fullName: fullName || `TBD — ${roleTitle}`,
              reportsToRef: String(obj.reportsToRef || obj.reportsTo || obj.manager || '').trim().slice(0, 120) || undefined,
              entityGroup: normalizeOrgEntityGroup(String(obj.entityGroup || obj.entity || '')),
              companyName: String(obj.companyName || obj.company || '').trim().slice(0, 120) || 'Project Organization',
              department: String(obj.department || obj.discipline || '').trim().slice(0, 100) || 'General PMO',
              email: String(obj.email || '').trim().slice(0, 160) || undefined,
              phone: String(obj.phone || '').trim().slice(0, 60) || undefined,
              employmentNumber: String(obj.employmentNumber || obj.employeeNumber || obj.empNo || '').trim().slice(0, 60) || undefined,
              idNumber: String(obj.idNumber || obj.nationalId || obj.civilId || '').trim().slice(0, 60) || undefined,
              locationOrZone: String(obj.locationOrZone || obj.zone || obj.location || '').trim().slice(0, 120) || undefined,
              approvalAuthority: String(obj.approvalAuthority || obj.authority || '').trim().slice(0, 120) || undefined,
              responsibilities: String(obj.responsibilities || obj.scope || '').trim().slice(0, 400) || undefined,
              status: normalizeOrgMemberStatus(String(obj.status || (!fullName ? 'Vacant' : 'Active'))),
            } as ProposedOrgMember;
          })
          .filter((x): x is ProposedOrgMember => Boolean(x));

        res.json({
          members,
          warnings: [],
          totalRowsRead: list.length,
          sourceType: 'Excel Import' as const,
          sheetOrSourceName: fileName,
        });
        return;
      }

      // 3) AI Document / Diagram Extraction path (PDF, PNG, JPG, WEBP, TXT, MD)
      const isSupportedImage = ALLOWED_IMAGE_MIMES.has(effectiveMime) || /\.(png|jpe?g|webp)$/i.test(lowerName);
      const isPdf = effectiveMime === 'application/pdf' || lowerName.endsWith('.pdf');
      const isText = effectiveMime.startsWith('text/') || /\.(txt|md)$/i.test(lowerName);

      if (!isSupportedImage && !isPdf && !isText) {
        res.status(400).json({
          error: 'Unsupported file format. Upload an Excel (.xlsx), CSV (.csv), PDF org chart, image (.png/.jpg/.webp), JSON, or text file.',
        });
        return;
      }

      const ai = getGeminiClient();
      const prompt = `Extract the complete Project Organization Structure (organogram / staffing hierarchy) from this uploaded file "${fileName}" for construction project "${state.projectName}".

Return a JSON object containing:
- "warnings": array of short warning strings if any boxes/names were illegible or uncertain.
- "members": ordered array (top-level executives first, then managers, then engineers/leads) of every role/position shown in the document or diagram.

For each member, provide:
- "positionCode": short unique code (e.g. "EXEC-01", "PMO-01", "CTR-01") — use codes from the document if shown, otherwise invent clean sequential codes.
- "roleTitle": exact job title / position name.
- "fullName": person's name if shown, or "TBD — <roleTitle>" if vacant / unnamed.
- "reportsToRef": the "positionCode" (preferred) or "roleTitle" of the direct manager shown above this box in the hierarchy. Leave empty string "" for top-level root nodes.
- "entityGroup": one of "Owner / Client", "PMO / PMC", "Design Consultant", "Supervision Consultant", "Main Contractor", "Subcontractor / Specialist", "Authority / Third Party".
- "companyName": organization / firm name (infer from header/section if shown, otherwise "Project Organization").
- "department": department or discipline (e.g. "Project Controls", "QA/QC", "HSE", "MEP", "Commercial", "Construction").
- "email": email address if present, else "".
- "phone": phone number if present, else "".
- "employmentNumber": employee/employment/badge number if present, else "".
- "idNumber": national ID / civil ID / passport / iqama number if present, else "".
- "locationOrZone": site zone or office if present, else "".
- "approvalAuthority": signing/approval authority if mentioned, else "".
- "responsibilities": concise responsibilities/scope if mentioned, else "".
- "status": "Active" (named person), "Vacant" (TBD/open box), or "Mobilizing".

Preserve the exact hierarchy arrows/lines from the diagram or indentation from the text.`;

      const parts: Part[] = [{ text: prompt }];
      if (isText) {
        parts.push({ text: `\n--- DOCUMENT CONTENT ---\n${buffer.toString('utf8').slice(0, 24000)}` });
      } else {
        const inlineMime = isPdf
          ? 'application/pdf'
          : effectiveMime.startsWith('image/')
            ? effectiveMime
            : lowerName.endsWith('.png')
              ? 'image/png'
              : lowerName.endsWith('.webp')
                ? 'image/webp'
                : 'image/jpeg';
        parts.push({
          inlineData: {
            mimeType: inlineMime,
            data: buffer.toString('base64'),
          },
        });
      }

      const aiRes = await generateContentWithRetry(ai, {
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
              members: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    positionCode: { type: Type.STRING },
                    roleTitle: { type: Type.STRING },
                    fullName: { type: Type.STRING },
                    reportsToRef: { type: Type.STRING },
                    entityGroup: { type: Type.STRING },
                    companyName: { type: Type.STRING },
                    department: { type: Type.STRING },
                    email: { type: Type.STRING },
                    phone: { type: Type.STRING },
                    employmentNumber: { type: Type.STRING },
                    idNumber: { type: Type.STRING },
                    locationOrZone: { type: Type.STRING },
                    approvalAuthority: { type: Type.STRING },
                    responsibilities: { type: Type.STRING },
                    status: { type: Type.STRING },
                  },
                  required: ['roleTitle', 'fullName', 'entityGroup', 'companyName', 'department'],
                },
              },
            },
            required: ['members'],
          },
        },
      });

      const parsedJson = JSON.parse((aiRes.text || '{}').trim()) as {
        warnings?: string[];
        members?: Array<Record<string, unknown>>;
      };

      const rawMembers = Array.isArray(parsedJson.members) ? parsedJson.members : [];
      if (rawMembers.length === 0) {
        res.status(400).json({
          error: 'No organization roles or reporting lines could be extracted from this file. Try a clearer image/PDF or use the Excel template.',
        });
        return;
      }

      const members: ProposedOrgMember[] = rawMembers.slice(0, 250).map((m) => {
        const roleTitle = String(m.roleTitle ?? '').trim().slice(0, 120) || 'Project Team Member';
        const fullName = String(m.fullName ?? '').trim().slice(0, 120) || `TBD — ${roleTitle}`;
        return {
          positionCode: String(m.positionCode ?? '').trim().slice(0, 32) || undefined,
          roleTitle,
          fullName,
          reportsToRef: String(m.reportsToRef ?? '').trim().slice(0, 120) || undefined,
          entityGroup: normalizeOrgEntityGroup(String(m.entityGroup ?? '')),
          companyName: String(m.companyName ?? '').trim().slice(0, 120) || 'Project Organization',
          department: String(m.department ?? '').trim().slice(0, 100) || 'General PMO',
          email: String(m.email ?? '').trim().slice(0, 160) || undefined,
          phone: String(m.phone ?? '').trim().slice(0, 60) || undefined,
          employmentNumber: String(m.employmentNumber ?? '').trim().slice(0, 60) || undefined,
          idNumber: String(m.idNumber ?? '').trim().slice(0, 60) || undefined,
          locationOrZone: String(m.locationOrZone ?? '').trim().slice(0, 120) || undefined,
          approvalAuthority: String(m.approvalAuthority ?? '').trim().slice(0, 120) || undefined,
          responsibilities: String(m.responsibilities ?? '').trim().slice(0, 400) || undefined,
          status: normalizeOrgMemberStatus(String(m.status ?? (/^tbd\b/i.test(fullName) ? 'Vacant' : 'Active'))),
        };
      });

      res.json({
        members,
        warnings: Array.isArray(parsedJson.warnings) ? parsedJson.warnings.map((w) => String(w)) : [],
        totalRowsRead: members.length,
        sourceType: 'AI Extracted' as const,
        sheetOrSourceName: fileName,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Apply reviewed uploaded organization structure (merge or replace) and optionally archive file to KB Folder 01
  app.post('/api/organization/apply-import', (req, res) => {
    try {
      const rawMembers = Array.isArray(req.body?.members) ? (req.body.members as ProposedOrgMember[]) : [];
      const mode: 'merge' | 'replace' = req.body?.mode === 'replace' ? 'replace' : 'merge';
      const sourceType: 'Excel Import' | 'AI Extracted' =
        req.body?.sourceType === 'AI Extracted' ? 'AI Extracted' : 'Excel Import';
      const sourceFileName = typeof req.body?.sourceFileName === 'string' ? req.body.sourceFileName.trim().slice(0, 180) : '';
      const archiveToKb = req.body?.archiveToKb !== false;
      const sourceFileDataUrl = typeof req.body?.sourceFileDataUrl === 'string' ? req.body.sourceFileDataUrl : '';
      const sourceFileMimeType = typeof req.body?.sourceFileMimeType === 'string' ? req.body.sourceFileMimeType : '';

      if (rawMembers.length === 0) {
        res.status(400).json({ error: 'At least one organization member is required to apply import.' });
        return;
      }

      const ts = nowTimestamp();
      const baseList: ProjectOrgMember[] = mode === 'replace' ? [] : [...ensureOrgStructureArray()];
      const pendingRefs: Array<{ member: ProjectOrgMember; reportsToRef?: string }> = [];
      let addedCount = 0;
      let updatedCount = 0;

      for (const item of rawMembers.slice(0, 500)) {
        const roleTitle = String(item.roleTitle ?? '').trim().slice(0, 120);
        const fullName = String(item.fullName ?? '').trim().slice(0, 120);
        if (!roleTitle && !fullName) continue;

        const code = String(item.positionCode ?? '').trim().slice(0, 32) || undefined;
        const email = String(item.email ?? '').trim().slice(0, 160) || undefined;
        const entityGroup: OrgEntityGroup = normalizeOrgEntityGroup(item.entityGroup);
        const status: OrgMemberStatus = normalizeOrgMemberStatus(item.status || (!fullName ? 'Vacant' : 'Active'));

        const existingMatch =
          mode === 'merge'
            ? baseList.find(
                (m) =>
                  (code && m.positionCode && m.positionCode.toLowerCase() === code.toLowerCase()) ||
                  (email && m.email && m.email.toLowerCase() === email.toLowerCase()) ||
                  (m.roleTitle.toLowerCase() === (roleTitle || 'Project Team Member').toLowerCase() &&
                    m.fullName.toLowerCase() === (fullName || `TBD — ${roleTitle}`).toLowerCase())
              )
            : undefined;

        if (existingMatch) {
          existingMatch.positionCode = code || existingMatch.positionCode;
          existingMatch.roleTitle = roleTitle || existingMatch.roleTitle;
          existingMatch.fullName = fullName || existingMatch.fullName;
          existingMatch.department = String(item.department ?? '').trim().slice(0, 100) || existingMatch.department;
          existingMatch.entityGroup = entityGroup;
          existingMatch.companyName = String(item.companyName ?? '').trim().slice(0, 120) || existingMatch.companyName;
          existingMatch.email = email ?? existingMatch.email;
          existingMatch.phone = String(item.phone ?? '').trim().slice(0, 60) || existingMatch.phone;
          existingMatch.employmentNumber = String(item.employmentNumber ?? '').trim().slice(0, 60) || existingMatch.employmentNumber;
          existingMatch.idNumber = String(item.idNumber ?? '').trim().slice(0, 60) || existingMatch.idNumber;
          existingMatch.locationOrZone = String(item.locationOrZone ?? '').trim().slice(0, 120) || existingMatch.locationOrZone;
          existingMatch.approvalAuthority = String(item.approvalAuthority ?? '').trim().slice(0, 120) || existingMatch.approvalAuthority;
          existingMatch.responsibilities = String(item.responsibilities ?? '').trim().slice(0, 400) || existingMatch.responsibilities;
          existingMatch.status = status;
          existingMatch.source = sourceType;
          existingMatch.updatedAt = ts;
          pendingRefs.push({ member: existingMatch, reportsToRef: item.reportsToRef });
          updatedCount += 1;
        } else {
          const created: ProjectOrgMember = {
            id: `org-${Date.now().toString(36)}-${Math.floor(Math.random() * 9000 + 1000)}`,
            positionCode: code,
            roleTitle: roleTitle || 'Project Team Member',
            fullName: fullName || `TBD — ${roleTitle}`,
            department: String(item.department ?? '').trim().slice(0, 100) || 'General PMO',
            entityGroup,
            companyName: String(item.companyName ?? '').trim().slice(0, 120) || 'Project Organization',
            parentId: null,
            email,
            phone: String(item.phone ?? '').trim().slice(0, 60) || undefined,
            employmentNumber: String(item.employmentNumber ?? '').trim().slice(0, 60) || undefined,
            idNumber: String(item.idNumber ?? '').trim().slice(0, 60) || undefined,
            locationOrZone: String(item.locationOrZone ?? '').trim().slice(0, 120) || undefined,
            approvalAuthority: String(item.approvalAuthority ?? '').trim().slice(0, 120) || undefined,
            responsibilities: String(item.responsibilities ?? '').trim().slice(0, 400) || undefined,
            status,
            source: sourceType,
            updatedAt: ts,
          };
          baseList.push(created);
          pendingRefs.push({ member: created, reportsToRef: item.reportsToRef });
          addedCount += 1;
        }
      }

      // Resolve reportsToRef -> parentId (positionCode -> roleTitle -> fullName -> partial match) with cycle protection
      for (const { member, reportsToRef } of pendingRefs) {
        const ref = String(reportsToRef ?? '').trim();
        if (!ref) continue;
        const lowerRef = ref.toLowerCase();
        const match =
          baseList.find((c) => c.id !== member.id && c.positionCode && c.positionCode.toLowerCase() === lowerRef) ||
          baseList.find((c) => c.id !== member.id && c.roleTitle.toLowerCase() === lowerRef) ||
          baseList.find((c) => c.id !== member.id && c.fullName.toLowerCase() === lowerRef) ||
          baseList.find(
            (c) =>
              c.id !== member.id &&
              (c.roleTitle.toLowerCase().includes(lowerRef) ||
                c.fullName.toLowerCase().includes(lowerRef) ||
                lowerRef.includes(c.roleTitle.toLowerCase()))
          );
        if (match && !wouldCreateOrgCycle(baseList, member.id, match.id)) {
          member.parentId = match.id;
        }
      }

      state.organizationStructure = baseList;

      // Optionally archive uploaded source file into Knowledge Base Folder 01
      let archivedKbDocId: string | undefined;
      if (archiveToKb && sourceFileName && sourceFileDataUrl) {
        const parsedFile = parseBase64DataUrl(sourceFileDataUrl);
        if (parsedFile) {
          const buf = Buffer.from(parsedFile.base64, 'base64');
          const contentHash = computeBufferSha256(buf);
          const existingHashDup = findExistingProjectDuplicateByHash(contentHash);
          if (existingHashDup) {
            archivedKbDocId = existingHashDup.kbRef;
          } else if (buf.length > 0 && buf.length <= 25 * 1024 * 1024) {
            const mediaId = `org_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`;
            const mime = sourceFileMimeType || parsedFile.mimeType || 'application/octet-stream';
            saveMediaToDisk(mediaId, { buffer: buf, mimeType: mime, fileName: sourceFileName });
            const kbId = `KB-01-${Math.floor(1000 + Math.random() * 9000)}`;
            const orgDoc: KBDocument = {
              id: kbId,
              folderNumber: '01',
              folderName: 'Contract & Governance',
              title: `Project Organization Structure — ${sourceFileName.replace(/\.[^.]+$/, '')}`,
              classification: 'Project Organization Structure / Organogram',
              metadataSummary: `Imported ${addedCount + updatedCount} role(s) (${mode}) from ${sourceFileName} · ${(buf.length / 1024).toFixed(1)} KB`,
              revision: 'Current',
              discipline: 'PMO Governance',
              contractor: 'Project-Wide',
              area: 'Project-Wide',
              date: todayDate(),
              status: 'Approved',
              sourceChannel: sourceType,
              inputCategory: 'D',
              linkedAgents: ['PMO Director Agent', 'Communications Agent', 'Resource Agent'],
              excerpt: `Project organization chart with ${baseList.length} roles imported (${addedCount} added, ${updatedCount} updated).`,
              fileUrl: `/api/media/${mediaId}`,
              fileName: sourceFileName,
              fileSizeBytes: buf.length,
              fileMimeType: mime,
              contentHash,
            };
            state.kbDocuments.unshift(orgDoc);
            archivedKbDocId = kbId;
          }
        }
      }

      state.organizationMeta = {
        ...(state.organizationMeta ?? {}),
        sourceFileName: sourceFileName || state.organizationMeta?.sourceFileName,
        sourceKbDocId: archivedKbDocId || state.organizationMeta?.sourceKbDocId,
        lastUpdatedAt: ts,
      };

      recordTransaction({
        actor: resolveRequestActor(req, 'PMO Administrator'),
        actorType: 'User',
        category: 'Project Config',
        action: `Import Organization Structure (${mode})`,
        targetType: 'Organization Structure',
        targetId: archivedKbDocId || `ORG-${Date.now().toString().slice(-5)}`,
        targetTitle: sourceFileName || `${baseList.length} project roles`,
        decision: `${addedCount} added · ${updatedCount} updated`,
        details: `Applied ${sourceType} in ${mode} mode. Total positions: ${baseList.length}.`,
      });

      persistState();
      res.json({
        addedCount,
        updatedCount,
        totalCount: baseList.length,
        archivedKbDocId,
        state,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Sync one or all organization members with emails into Authorized Email Contacts Directory
  app.post('/api/organization/sync-contacts', (req, res) => {
    const members = ensureOrgStructureArray();
    const memberIds = Array.isArray(req.body?.memberIds) ? new Set(req.body.memberIds.map((x: unknown) => String(x))) : null;
    const contacts = getAuthorizedContacts();
    const existingEmails = new Set(contacts.map((c) => c.email.toLowerCase()));
    let addedCount = 0;

    for (const m of members) {
      if (memberIds && !memberIds.has(m.id)) continue;
      const email = (m.email || '').trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
      const existing = contacts.find((c) => c.email.toLowerCase() === email);
      if (existing) {
        let enriched = false;
        if (!existing.photoUrl && m.photoUrl) {
          existing.photoUrl = m.photoUrl;
          enriched = true;
        }
        if (!existing.employmentNumber && m.employmentNumber) {
          existing.employmentNumber = m.employmentNumber;
          enriched = true;
        }
        if (!existing.idNumber && m.idNumber) {
          existing.idNumber = m.idNumber;
          enriched = true;
        }
        if (enriched) persistState();
        continue;
      }
      contacts.push({
        id: `CNT-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 900 + 100)}`,
        name: m.fullName,
        email,
        role: `${m.roleTitle} (${m.companyName})`.slice(0, 100),
        canTriggerActions: m.entityGroup === 'Owner / Client' || m.entityGroup === 'PMO / PMC',
        photoUrl: m.photoUrl,
        employmentNumber: m.employmentNumber,
        idNumber: m.idNumber,
        addedAt: todayDate(),
      });
      existingEmails.add(email);
      addedCount += 1;
    }

    if (addedCount > 0) {
      state.emailContacts = contacts;
      persistState();
    }
    res.json({ addedCount, totalContacts: contacts.length, state });
  });

  // Resolve site locations, associated drawings, and active schedule WBS/activities for Project Zoning Dashboard
  app.get('/api/zoning/graph-data', (_req, res) => {
    try {
      const designDocs = state.kbDocuments
        .filter(
          (d) =>
            d.folderNumber === '02' ||
            d.folderNumber === '03' ||
            Boolean(d.fileName && /\.(dwg|dxf|rvt|ifc)$/i.test(d.fileName))
        )
        .map((d) => ({
          id: d.id,
          folderNumber: d.folderNumber,
          title: d.title,
          fileName: d.fileName,
          revision: d.revision,
          discipline: d.discipline,
          area: d.area,
          status: d.status,
          fileUrl: d.fileUrl,
        }));

      const scheduleDocs = state.kbDocuments.filter(
        (d) =>
          d.folderNumber === '08' ||
          d.classification === 'Primavera P6 Schedule (.xer)' ||
          Boolean(d.fileName && /\.xer$/i.test(d.fileName))
      );
      const activeScheduleDoc =
        scheduleDocs.find((d) => d.baseCaseStatus === 'Active Base Case' && getParsedXerForDoc(d)) ||
        scheduleDocs.find((d) => getParsedXerForDoc(d)) ||
        scheduleDocs[0] ||
        null;

      const parsedXer = activeScheduleDoc ? getParsedXerForDoc(activeScheduleDoc) : null;

      const referencedWbsIds = new Set<string>();
      const referencedActivityCodes = new Set<string>();
      for (const loc of state.siteLocations) {
        for (const wid of loc.linkedScheduleWbsIds || []) referencedWbsIds.add(wid);
        for (const code of loc.linkedScheduleActivityCodes || []) referencedActivityCodes.add(code);
      }

      const wbsMap: Record<
        string,
        {
          wbsId: string;
          shortName: string;
          name: string;
          totalActivities: number;
          criticalCount: number;
          startDate: string;
          finishDate: string;
        }
      > = {};

      const activitiesMap: Record<
        string,
        {
          id: string;
          code: string;
          name: string;
          wbsId: string;
          wbsName: string;
          status: string;
          isCritical: boolean;
          isMilestone: boolean;
          totalFloatDays: number | null;
          startDate: string;
          finishDate: string;
        }
      > = {};

      const unlinkedSampleActivities: Array<(typeof activitiesMap)[string]> = [];

      if (parsedXer) {
        let topLevelAdded = 0;
        for (const w of parsedXer.wbsNodes) {
          if (referencedWbsIds.has(w.wbsId) || (!w.isRoot && w.level === 1 && w.totalActivities > 0 && topLevelAdded < 10)) {
            wbsMap[w.wbsId] = {
              wbsId: w.wbsId,
              shortName: w.shortName,
              name: w.name,
              totalActivities: w.totalActivities,
              criticalCount: w.criticalCount,
              startDate: w.startDate,
              finishDate: w.finishDate,
            };
            if (!referencedWbsIds.has(w.wbsId) && w.level === 1) topLevelAdded++;
          }
        }

        for (const act of parsedXer.activities) {
          if (referencedActivityCodes.has(act.code)) {
            activitiesMap[act.code] = {
              id: act.id,
              code: act.code,
              name: act.name,
              wbsId: act.wbsId,
              wbsName: act.wbsName,
              status: act.status,
              isCritical: act.isCritical,
              isMilestone: act.isMilestone,
              totalFloatDays: act.totalFloatDays,
              startDate: act.startDate,
              finishDate: act.finishDate,
            };
          } else if (act.isCritical && unlinkedSampleActivities.length < 8) {
            unlinkedSampleActivities.push({
              id: act.id,
              code: act.code,
              name: act.name,
              wbsId: act.wbsId,
              wbsName: act.wbsName,
              status: act.status,
              isCritical: act.isCritical,
              isMilestone: act.isMilestone,
              totalFloatDays: act.totalFloatDays,
              startDate: act.startDate,
              finishDate: act.finishDate,
            });
          }
        }
      }

      const evidenceCountByLocation: Record<string, number> = {};
      for (const ev of state.siteEvidence) {
        if (ev.locationId) {
          evidenceCountByLocation[ev.locationId] = (evidenceCountByLocation[ev.locationId] || 0) + 1;
        }
      }

      res.json({
        drawings: designDocs,
        locations: state.siteLocations,
        hasParsedXer: Boolean(parsedXer),
        scheduleTitle: parsedXer?.summary.projectTitle || activeScheduleDoc?.title || '',
        dataDate: parsedXer?.summary.dataDate || activeScheduleDoc?.revision || '',
        totalScheduleActivities: parsedXer?.summary.totalActivities || 0,
        wbsById: wbsMap,
        activitiesByCode: activitiesMap,
        unlinkedSampleActivities,
        evidenceCountByLocation,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // AI-assisted suggestion of canonical Site Location from an uploaded photo
  app.post('/api/site-evidence/suggest-location', async (req, res) => {
    try {
      const mediaDataUrl = typeof req.body?.mediaDataUrl === 'string' ? req.body.mediaDataUrl : '';
      const keyframeDataUrl = typeof req.body?.keyframeDataUrl === 'string' ? req.body.keyframeDataUrl : '';
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 160) : '';

      const payloadUrl = mediaDataUrl || keyframeDataUrl;
      if (!payloadUrl) {
        res.status(400).json({ error: 'Select a photo or video frame first for AI location suggestion.' });
        return;
      }

      const parsedMedia = parseBase64DataUrl(payloadUrl);
      if (!parsedMedia || !ALLOWED_IMAGE_MIMES.has(parsedMedia.mimeType)) {
        res.status(400).json({ error: 'Invalid image payload for AI location suggestion.' });
        return;
      }

      const ai = getGeminiClient();
      const parts: Part[] = [];
      const activeBaseCases = state.siteEvidence.filter((e) => e.baseCaseStatus === 'Active Base Case').slice(0, 6);
      for (const bc of activeBaseCases) {
        const bcPart = resolveVisualPartForEvidence(bc);
        if (bcPart) {
          parts.push({ text: `REFERENCE BASE CASE (${bc.locationId || bc.area} — ${bc.area}):` }, bcPart);
        }
      }
      parts.push({ text: 'UPLOADED FIELD PHOTO TO CLASSIFY:' }, { inlineData: { mimeType: parsedMedia.mimeType, data: parsedMedia.base64 } });

      const locationsManifest = state.siteLocations
        .map((l) => `- id="${l.id}" | name="${l.name}" | sector="${l.sector}" | level="${l.level}" | discipline="${l.defaultDiscipline}" | hint="${l.viewpointHint || ''}"`)
        .join('\n');

      parts.push({
        text: `Identify which canonical project site location below best matches the UPLOADED FIELD PHOTO (filename: "${fileName || 'unknown'}").
CANONICAL SITE LOCATIONS:
${locationsManifest}

Return strict JSON:
- locationId: exact "id" from CANONICAL SITE LOCATIONS above
- confidence: "High" | "Medium" | "Low"
- reason: 1 short sentence citing the visual cues or structural elements`,
      });

      const response = await generateContentWithRetry(ai, {
        contents: { parts },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              locationId: { type: Type.STRING },
              confidence: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ['locationId', 'confidence', 'reason'],
          },
        },
      });

      const parsed = parseModelJson(response.text);
      const rawId = String(parsed.locationId || '').trim();
      const matched =
        state.siteLocations.find((l) => l.id === rawId) ?? state.siteLocations[0];

      res.json({
        locationId: matched.id,
        locationName: matched.name,
        confidence: String(parsed.confidence || 'Medium'),
        reason: String(parsed.reason || `Suggested ${matched.name} based on site visual features.`),
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Pre-ingestion Session Part & Duplicate Differentiation endpoint
  app.post('/api/site-evidence/check-duplicates', async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'Provide at least one capture to inspect for session duplicates.' });
        return;
      }
      if (rawItems.length > 12) {
        res.status(400).json({ error: 'Maximum 12 site captures per session check.' });
        return;
      }

      const defaultLocationId =
        typeof req.body?.defaultLocationId === 'string' ? req.body.defaultLocationId.trim() : '';

      const checkInputs: SessionCheckInputItem[] = [];
      for (let i = 0; i < rawItems.length; i++) {
        const item = (rawItems[i] ?? {}) as Record<string, unknown>;
        const title =
          typeof item.title === 'string' && item.title.trim()
            ? item.title.trim().slice(0, 160)
            : `Site Capture ${i + 1}`;
        const locationId =
          typeof item.locationId === 'string' && item.locationId.trim()
            ? item.locationId.trim().slice(0, 80)
            : defaultLocationId;
        const area = typeof item.area === 'string' ? item.area.trim().slice(0, 100) : '';
        const viewpointTag = typeof item.viewpointTag === 'string' ? item.viewpointTag.trim().slice(0, 120) : '';
        const mediaDataUrl = typeof item.mediaDataUrl === 'string' ? item.mediaDataUrl : '';
        const keyframeDataUrl = typeof item.keyframeDataUrl === 'string' ? item.keyframeDataUrl : '';

        const resolvedLocation = resolveSiteLocation(locationId, area);
        const locationName = resolvedLocation?.name || area || 'General Site';
        const locationKey = resolvedLocation?.id || locationName.toLowerCase();

        const payloadUrl = keyframeDataUrl || mediaDataUrl;
        const parsedImg = payloadUrl ? parseBase64DataUrl(payloadUrl) : null;
        const visualPart =
          parsedImg && ALLOWED_IMAGE_MIMES.has(parsedImg.mimeType)
            ? { inlineData: { mimeType: parsedImg.mimeType, data: parsedImg.base64 } }
            : null;
        const hash = parsedImg ? computeBufferSha256(Buffer.from(parsedImg.base64, 'base64')) : undefined;

        checkInputs.push({
          index: i,
          title,
          locationKey,
          locationName,
          viewpointTag,
          visualPart,
          hash,
        });
      }

      const ai = getGeminiClient();
      const decisions = await detectSessionDuplicatesWithGemini({ ai, items: checkInputs });
      res.json({ items: decisions });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Stream uploaded photos and videos with Range support for video seeking
  app.get('/api/media/:id', (req, res) => {
    const id = String(req.params.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const media = getMediaFromStoreOrDisk(id);
    if (!media) {
      res.status(404).json({ error: 'Media asset not found.' });
      return;
    }

    const total = media.buffer.length;
    const range = req.headers.range;
    if (range && media.mimeType.startsWith('video/')) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
      if (Number.isNaN(start) || start >= total || end >= total || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': media.mimeType,
      });
      res.end(media.buffer.subarray(start, end + 1));
      return;
    }

    const safeFileName = (media.fileName || `${id}`).replace(/["\r\n]/g, '');
    const dispositionType = req.query.download === '1' ? 'attachment' : 'inline';

    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('Content-Length', total);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', `${dispositionType}; filename="${safeFileName}"`);
    res.send(media.buffer);
  });

  app.post('/api/connectors/sync', (req, res) => {
    const connectorId = typeof req.body?.connectorId === 'string' ? req.body.connectorId.trim() : '';
    const connector = state.connectors.find((c) => c.id === connectorId);
    if (!connector) {
      res.status(404).json({ error: 'Connector not found.' });
      return;
    }

    const added = Math.floor(Math.random() * 6) + 2;
    connector.recordsIngested += added;
    connector.lastSync = 'Just now';
    connector.status = 'Connected';

    for (const catCode of connector.mappedCategories) {
      const cat = state.inputCategories.find((c) => c.code === catCode);
      if (cat) {
        cat.dailyCount += 1;
        cat.totalCount += 1;
        cat.lastReceived = nowTimestamp();
      }
    }

    persistState();
    res.json({ connector, inputCategories: state.inputCategories });
  });

  app.post('/api/reason', async (req, res) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 180) : '';
      const sourceSystem = typeof req.body?.sourceSystem === 'string' ? req.body.sourceSystem.trim().slice(0, 80) : 'Email Forwarding Gateway';
      const rawCat = typeof req.body?.inputCategory === 'string' ? req.body.inputCategory.trim().toUpperCase() : 'I';
      const inputCategory: InputCategoryCode = VALID_CATEGORIES.has(rawCat as InputCategoryCode)
        ? (rawCat as InputCategoryCode)
        : 'I';
      const contractor = typeof req.body?.contractor === 'string' ? req.body.contractor.trim().slice(0, 100) : 'Vanguard MEP Systems';
      const area = typeof req.body?.area === 'string' ? req.body.area.trim().slice(0, 100) : 'Central Utility Plant — Sector B';
      const discipline = typeof req.body?.discipline === 'string' ? req.body.discipline.trim().slice(0, 80) : 'Mechanical / MEP';
      const payload = typeof req.body?.payload === 'string' ? req.body.payload.trim().slice(0, 2500) : '';

      if (!title || !payload) {
        res.status(400).json({ error: 'Event title and payload details are required.' });
        return;
      }

      const actor = resolveRequestActor(req, 'PMO Analyst');
      const { chain } = await runMultiAgentReasoningCore({
        title,
        sourceSystem,
        inputCategory,
        contractor,
        area,
        discipline,
        payload,
        actor,
      });

      let emailDispatch: ProgressEmailDispatchResult | undefined;
      if (inputCategory === 'A' && !req.body?.skipProgressEmail) {
        emailDispatch = await dispatchSiteProgressEmailIfNeeded({
          dedupeKeys: [`rsn:${chain.id}`],
          chain,
          sourceLabel: sourceSystem,
          summaryTitle: title,
          summaryText: chain.executiveSummary,
          area,
          contractor,
        });
      }

      persistState();
      res.json({ chain, emailDispatch, state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  async function ingestSingleVisualCapture(params: {
    ai: GoogleGenAI;
    title: string;
    locationId?: string;
    viewpointTag?: string;
    area: string;
    discipline: string;
    contractor: string;
    captureTypeRaw: string;
    fieldNote: string;
    mediaDataUrl: string;
    keyframeDataUrl: string;
    isVideoHint: boolean;
    uploadMode: 'base_case' | 'change_detection';
    matchingMode: 'auto' | 'manual';
    requestedBaseCaseId: string;
    batchId: string;
    captureSource?: string;
    candidateBaseCases?: SiteVisualEvidence[];
    alreadyMatchedBaseCaseMap?: Map<string, { title: string; kbRef: string }>;
  }): Promise<{
    evidence?: SiteVisualEvidence;
    intakeKbDoc?: KBDocument;
    matchedBaseCaseId?: string;
    duplicateOf?: { kbRef: string; title: string; reason: string };
    aiWarning?: string;
  }> {
    const {
      ai,
      title,
      locationId: rawLocationId,
      viewpointTag: rawViewpointTag,
      area: rawArea,
      discipline: rawDiscipline,
      contractor: rawContractor,
      captureTypeRaw,
      fieldNote,
      mediaDataUrl,
      keyframeDataUrl,
      isVideoHint,
      uploadMode,
      matchingMode,
      requestedBaseCaseId,
      batchId,
      captureSource,
      candidateBaseCases,
      alreadyMatchedBaseCaseMap,
    } = params;

    const resolvedLocation = resolveSiteLocation(rawLocationId, rawArea);
    const effectiveAreaHint = resolvedLocation?.name || rawArea;

    let isImage = false;
    let isVideo = isVideoHint;
    let mediaUrl: string | undefined;
    let uploadedMime: string | undefined;
    let uploadedBytes: number | undefined;
    let contentHash: string | undefined;
    let mediaBufferToSave: { id: string; buffer: Buffer; mimeType: string; fileName: string } | null = null;
    let frameBufferToSave: { id: string; buffer: Buffer; mimeType: string } | null = null;
    let previewImageUrl = '/src/assets/images/site_photo_steel_erection_1795523126936.jpg';
    let visualPart: { inlineData: { mimeType: string; data: string } } | null = null;

    if (mediaDataUrl) {
      const parsedMedia = parseBase64DataUrl(mediaDataUrl);
      if (!parsedMedia) {
        throw new Error('Invalid base64 media payload.');
      }

      isImage = ALLOWED_IMAGE_MIMES.has(parsedMedia.mimeType);
      isVideo = ALLOWED_VIDEO_MIMES.has(parsedMedia.mimeType);
      if (!isImage && !isVideo) {
        throw new Error(`Unsupported media MIME type: ${parsedMedia.mimeType}`);
      }

      const mediaBuffer = Buffer.from(parsedMedia.base64, 'base64');
      if (mediaBuffer.length > 22 * 1024 * 1024) {
        throw new Error('Uploaded file exceeds 22 MB limit.');
      }

      contentHash = computeBufferSha256(mediaBuffer);
      const ext = parsedMedia.mimeType.split('/')[1]?.replace('quicktime', 'mov') || 'bin';
      const safeSlug = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'site_capture';
      const mediaId = `med_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`;
      mediaBufferToSave = { id: mediaId, buffer: mediaBuffer, mimeType: parsedMedia.mimeType, fileName: `${safeSlug}.${ext}` };
      mediaUrl = `/api/media/${mediaId}`;
      uploadedMime = parsedMedia.mimeType;
      uploadedBytes = mediaBuffer.length;

      if (isImage) {
        previewImageUrl = mediaUrl;
        visualPart = { inlineData: { mimeType: parsedMedia.mimeType, data: parsedMedia.base64 } };
      }
    }

    if (!isImage && keyframeDataUrl) {
      const parsedFrame = parseBase64DataUrl(keyframeDataUrl);
      if (parsedFrame && ALLOWED_IMAGE_MIMES.has(parsedFrame.mimeType)) {
        const frameBuf = Buffer.from(parsedFrame.base64, 'base64');
        if (!contentHash) contentHash = computeBufferSha256(frameBuf);
        const frameId = `frm_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`;
        frameBufferToSave = { id: frameId, buffer: frameBuf, mimeType: parsedFrame.mimeType };
        previewImageUrl = `/api/media/${frameId}`;
        visualPart = { inlineData: { mimeType: parsedFrame.mimeType, data: parsedFrame.base64 } };
      }
    }

    const activeBaseCases =
      candidateBaseCases ?? state.siteEvidence.filter((e) => e.baseCaseStatus === 'Active Base Case');
    let baseCaseEvidence: SiteVisualEvidence | undefined;
    let baseCaseMatchConfidence: SiteVisualEvidence['baseCaseMatchConfidence'];
    let baseCaseMatchReason: string | undefined;

    if (uploadMode === 'change_detection') {
      if (matchingMode === 'manual' && requestedBaseCaseId) {
        baseCaseEvidence = state.siteEvidence.find((e) => e.id === requestedBaseCaseId);
        if (baseCaseEvidence) {
          baseCaseMatchConfidence = 'Manual';
          baseCaseMatchReason = `Manually paired with Base Case ${baseCaseEvidence.kbRef} (${baseCaseEvidence.area}).`;
        }
      } else {
        const matchResult = await findMatchingBaseCaseWithGemini({
          ai,
          newVisualPart: visualPart,
          title,
          locationId: resolvedLocation?.id ?? rawLocationId,
          viewpointTag: rawViewpointTag,
          areaHint: effectiveAreaHint,
          disciplineHint: rawDiscipline || resolvedLocation?.defaultDiscipline || '',
          fieldNote,
          candidates: activeBaseCases,
        });

        // If AI identifies this photo as an identical/redundant duplicate shot of an existing Base Case, quarantine it instead of ingesting!
        if (matchResult.matchClassification === 'duplicate_shot' && matchResult.matchedBaseCase) {
          return {
            duplicateOf: {
              kbRef: matchResult.matchedBaseCase.kbRef,
              title: matchResult.matchedBaseCase.title,
              reason: matchResult.reason || `Redundant duplicate of existing Base Case ${matchResult.matchedBaseCase.kbRef}.`,
            },
          };
        }

        // If another photo in this same batch already matched this exact Base Case, quarantine the second photo as a duplicate of that angle
        if (matchResult.matchedBaseCase && alreadyMatchedBaseCaseMap?.has(matchResult.matchedBaseCase.id)) {
          const prior = alreadyMatchedBaseCaseMap.get(matchResult.matchedBaseCase.id)!;
          return {
            duplicateOf: {
              kbRef: prior.kbRef,
              title: prior.title,
              reason: `Same Base Case viewpoint (${matchResult.matchedBaseCase.kbRef}) was already updated by "${prior.title}" in this upload batch.`,
            },
          };
        }

        baseCaseEvidence = matchResult.matchedBaseCase;
        baseCaseMatchConfidence = matchResult.confidence;
        baseCaseMatchReason = matchResult.reason;
      }
    } else {
      baseCaseMatchReason = `Collected explicitly as initial Project Base Case in Folder 21${resolvedLocation ? ` for ${resolvedLocation.name}` : ''}.`;
    }

    // Persist binaries only after passing duplicate checks
    if (mediaBufferToSave) {
      saveMediaToDisk(mediaBufferToSave.id, {
        buffer: mediaBufferToSave.buffer,
        mimeType: mediaBufferToSave.mimeType,
        fileName: mediaBufferToSave.fileName,
      });
    }
    if (frameBufferToSave) {
      saveMediaToDisk(frameBufferToSave.id, {
        buffer: frameBufferToSave.buffer,
        mimeType: frameBufferToSave.mimeType,
      });
    }

    const area =
      resolvedLocation?.name ||
      (rawArea && rawArea.toLowerCase() !== 'auto-detect' ? rawArea : '') ||
      baseCaseEvidence?.area ||
      'Site Zone (Auto-Matched)';
    const effectiveLocationId =
      resolvedLocation?.id ?? baseCaseEvidence?.locationId ?? resolveSiteLocation(undefined, area)?.id;
    const discipline =
      rawDiscipline || resolvedLocation?.defaultDiscipline || baseCaseEvidence?.discipline || 'General Construction';
    const contractor =
      rawContractor || resolvedLocation?.defaultContractor || baseCaseEvidence?.contractor || 'Apex Civil & Structural';

    const locationHasExistingBaseCase = activeBaseCases.some(
      (bc) =>
        (effectiveLocationId && bc.locationId === effectiveLocationId) ||
        bc.area.trim().toLowerCase() === area.trim().toLowerCase()
    );
    // Only auto-promote as Active Base Case when explicitly in Base Case mode, when updating a matched Base Case, OR when the zone has 0 Base Cases yet
    const shouldPromoteAsBaseCase =
      uploadMode === 'base_case' || Boolean(baseCaseEvidence) || !locationHasExistingBaseCase;
    const isBaselineCapture = uploadMode === 'base_case' || (!baseCaseEvidence && !locationHasExistingBaseCase);

    const ts = nowTimestamp();
    const kbId = shouldPromoteAsBaseCase
      ? `KB-21-${Math.floor(1000 + Math.random() * 9000)}`
      : `KB-${isVideo ? '13' : '12'}-${Math.floor(1000 + Math.random() * 9000)}`;
    const intakeKbId = `KB-22-${Math.floor(1000 + Math.random() * 9000)}`;
    const evidenceId = `vis-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`;

    const captureType: SiteVisualEvidence['captureType'] = isVideo
      ? 'Site Video'
      : captureTypeRaw === 'Drone Survey' || captureTypeRaw === '360° Scan'
        ? captureTypeRaw
        : 'Site Photo';

    if (visualPart) {
      evidenceVisualMap.set(evidenceId, visualPart.inlineData);
    }

    const uploadedFileName = mediaUrl
      ? `${title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'site_capture'}.${(uploadedMime?.split('/')[1] || 'jpg').replace('quicktime', 'mov')}`
      : undefined;

    // File raw site engineer intake record into KB Folder 22 (Site Engineer Uploads)
    const intakeKbDoc: KBDocument = {
      id: intakeKbId,
      folderNumber: '22',
      folderName: 'Site Engineer Uploads',
      title: `Site Upload: ${title}`,
      classification: baseCaseEvidence
        ? 'Field Upload (Auto-Matched Before/After)'
        : shouldPromoteAsBaseCase
          ? 'Field Upload (New Zone Base Case)'
          : 'Field Upload (Unmatched Angle — Review)',
      metadataSummary: `Batch ${batchId} · ${area}${rawViewpointTag ? ` (${rawViewpointTag})` : ''} · ${captureType}${baseCaseEvidence ? ` · Matched ${baseCaseEvidence.kbRef}` : ''}`,
      revision: 'Field 01',
      discipline,
      contractor,
      area,
      date: todayDate(),
      status: 'Under Review',
      sourceChannel: captureSource || 'Site Engineer Upload',
      inputCategory: 'A',
      linkedAgents: ['Scope Agent', 'Site Progress Agent', 'Safety Agent', 'Quality Agent'],
      excerpt: String(fieldNote || baseCaseMatchReason || title).slice(0, 180),
      fileUrl: mediaUrl ?? previewImageUrl,
      fileName: uploadedFileName,
      fileMimeType: uploadedMime,
      fileSizeBytes: uploadedBytes,
      contentHash,
    };
    state.kbDocuments.unshift(intakeKbDoc);

    const newEvidence: SiteVisualEvidence = {
      id: evidenceId,
      title,
      mediaKind: isVideo ? 'video' : 'image',
      captureType,
      imageUrl: previewImageUrl,
      videoUrl: isVideo ? mediaUrl : undefined,
      locationId: effectiveLocationId,
      viewpointTag: rawViewpointTag || undefined,
      area,
      discipline,
      contractor,
      capturedAt: ts,
      kbRef: kbId,
      intakeKbRef: intakeKbId,
      ingestionBatchId: batchId,
      isBaselineCapture,
      needsBaseCaseReview: !shouldPromoteAsBaseCase,
      contentHash,
      pendingBaseCaseId: !isBaselineCapture && baseCaseEvidence ? baseCaseEvidence.id : undefined,
      beforeImageUrl: !isBaselineCapture && baseCaseEvidence ? baseCaseEvidence.imageUrl : undefined,
      beforeKbRef: !isBaselineCapture && baseCaseEvidence ? baseCaseEvidence.kbRef : undefined,
      baseCaseMatchConfidence,
      baseCaseMatchReason,
      agentEvaluations: [],
    };
    state.siteEvidence.unshift(newEvidence);

    const kbDoc: KBDocument = {
      id: kbId,
      folderNumber: shouldPromoteAsBaseCase ? '21' : isVideo ? '13' : '12',
      folderName: shouldPromoteAsBaseCase ? 'Scope Base Case' : isVideo ? 'Videos' : 'Site Photos',
      title,
      classification: baseCaseEvidence
        ? 'New Capture (Pending Change Detection)'
        : shouldPromoteAsBaseCase
          ? 'Project Base Case (Pending AI Check)'
          : 'Field Progress Capture (Unmatched Angle)',
      metadataSummary: `${captureType} uploaded · Intake ${intakeKbId} · Pending Scope Agent & 7-agent evaluation`,
      revision: isBaselineCapture ? 'Base Case 01' : 'Progress Update',
      discipline,
      contractor,
      area,
      date: todayDate(),
      status: 'Under Review',
      sourceChannel: 'Site Mobile / Web Upload',
      inputCategory: 'A',
      linkedAgents: ['Scope Agent', 'Site Progress Agent', 'Safety Agent', 'Quality Agent'],
      excerpt: String(fieldNote || title).slice(0, 180),
      fileUrl: mediaUrl ?? previewImageUrl,
      fileName: uploadedFileName,
      fileMimeType: uploadedMime,
      fileSizeBytes: uploadedBytes,
      contentHash,
    };
    state.kbDocuments.unshift(kbDoc);

    const catA = state.inputCategories.find((c) => c.code === 'A');
    if (catA) {
      catA.dailyCount += 1;
      catA.totalCount += 1;
      catA.lastReceived = ts;
    }

    const beforeVisualPart = !isBaselineCapture ? resolveVisualPartForEvidence(baseCaseEvidence) : null;
    const zoneCtx = buildZoneCrossCheckContext({
      locationId: effectiveLocationId,
      area,
      discipline,
    });

    const textPrompt = beforeVisualPart && baseCaseEvidence
      ? `Compare TWO construction site images for "${state.projectName}" (${state.projectCode}) and evaluate observed physical progress, construction materials, estimated quantities, and overall project control against the ENTIRE Project Knowledge Base below:
- IMAGE 1 (BEFORE): Matched Active Project Base Case [${baseCaseEvidence.kbRef}] — "${baseCaseEvidence.title}" captured at ${baseCaseEvidence.capturedAt} in ${baseCaseEvidence.area}.
- IMAGE 2 (AFTER): Newly ingested ${isVideo ? 'site video frame' : 'site photograph'} [${kbId}] — "${title}" in ${area} (${discipline}, Contractor: ${contractor}).
Match Context: ${baseCaseMatchReason || 'Auto-matched visually'}
Inspector Context: ${fieldNote || 'Detect physical construction changes between BEFORE and AFTER, recognize materials and estimate quantities, compare against Project BOQ, Approved Material List, drawings, scope, and schedule.'}

${zoneCtx.promptBlock}

MANDATORY REQUIREMENTS (ALL 8 AGENTS REFER TO PROJECT KB):
1. Scope Agent + Schedule Agent: Cross-check observed physical work against linked zone drawings, scope baseline, and active schedule activities (${todayDate()}) to classify "In Scope" vs "Partial / Deviation" vs "Out-of-Scope / Unapproved" and "On Schedule" vs "Behind Schedule" vs "Ahead of Schedule".
2. Material Agent + Cost Agent (Material Recognition & BOQ Quantity Takeoff):
   - Visually inspect the image and identify ALL distinct construction materials/elements used (e.g. structural steel, rebar, ready-mix concrete, masonry/CMU, chilled water piping, ductwork, cable trays, glazing, formwork, finishes) with realistic estimated visual quantities and units in "materialTakeoff.recognizedMaterials".
   - If Project BOQ (Folder 07) is AVAILABLE above, compare observed quantities/items against it; if NOT AVAILABLE, set "boqComparisonStatus": "Comparison Not Applicable (Missing Project BOQ)" and STILL list all recognized materials and estimated quantities.
   - If Approved Material List (Folder 16) is AVAILABLE above, check compliance; if NOT AVAILABLE, set "materialComplianceStatus": "Comparison Not Applicable (Missing Approved Material List)" on both the summary and each recognized item.
3. Project Control Verdict (PMO Director): Based on all Project KB references, classify whether this zone/activity is "Under Control", "Watch / Minor Variance", or "Out of Control" with cited KB doc IDs in "kbEvidenceRefs".

Produce:
1. "summary": Crisp 1-2 sentence Scope & Material delta summary.
2. "controlStatus": "Under Control" | "Watch / Minor Variance" | "Out of Control"
3. "controlRationale": Concise explanation referencing Project KB doc IDs.
4. "crossCheck": Structured Scope & Schedule verdict referencing drawing IDs, activity codes, and "kbEvidenceRefs".
5. "materialTakeoff": Material recognition & BOQ comparison assessment.
6. "evaluations": Exactly 8 agent evaluations:
   1. Scope Agent ("What changed between Base Case and new capture, and does observed work conform to linked drawings & approved scope?")
   2. Schedule Agent ("Does observed progress align with, lag behind, or advance ahead of linked schedule activities?")
   3. Material Agent ("What materials and estimated quantities are observed, and how do they compare to Project BOQ & Approved Material List in KB?")
   4. Safety Agent ("Any new or persistent PPE/unsafe conditions?")
   5. Quality Agent ("Any visible defects or rework conditions?")
   6. Cost Agent ("Potential rework, out-of-scope cost, or BOQ quantity variance?")
   7. Risk Agent ("Emerging schedule/scope/material risks identified from visual change?")
   8. PMO Director Agent ("Is the project Under Control or Out of Control vs Project KB, and what escalation is needed?")`
      : `Inspect this Project Base Case (existing site conditions) ${isVideo ? 'site video frame' : 'site photograph'} for "${state.projectName}" (${state.projectCode}) against the ENTIRE Project Knowledge Base below:
Title: ${title}
Capture Type: ${captureTypeRaw}
Area: ${area}
Discipline: ${discipline}
Contractor: ${contractor}
Inspector Context: ${fieldNote || 'Document existing baseline site conditions, identify materials & estimated quantities, and cross-check against Project KB.'}

${zoneCtx.promptBlock}

MANDATORY REQUIREMENTS (ALL 8 AGENTS REFER TO PROJECT KB):
1. Scope Agent + Schedule Agent: Cross-check observed work against linked zone drawings, scope baseline, and schedule activities (${todayDate()}).
2. Material Agent + Cost Agent (Material Recognition & BOQ Quantity Takeoff):
   - Visually inspect the image and identify ALL distinct construction materials/elements with estimated visual quantities & units in "materialTakeoff.recognizedMaterials".
   - If Project BOQ (Folder 07) is NOT AVAILABLE above, set "boqComparisonStatus": "Comparison Not Applicable (Missing Project BOQ)" and STILL list all recognized materials and estimated quantities.
   - If Approved Material List (Folder 16) is NOT AVAILABLE above, set "materialComplianceStatus": "Comparison Not Applicable (Missing Approved Material List)" and STILL list all recognized materials and estimated quantities.
3. Project Control Verdict (PMO Director): Classify whether this zone is "Under Control", "Watch / Minor Variance", or "Out of Control" citing KB evidence refs.

Produce:
1. "summary", "controlStatus", "controlRationale", "crossCheck", "materialTakeoff", and "evaluations" for exactly 8 agents:
   1. Scope Agent ("Existing site conditions & conformance against linked drawings / approved scope?")
   2. Schedule Agent ("Baseline schedule readiness: on schedule, behind, or ahead of planned dates?")
   3. Material Agent ("What materials and estimated quantities are observed, and how do they compare to Project BOQ & Approved Material List in KB?")
   4. Safety Agent ("Existing PPE / hazard baseline?")
   5. Quality Agent ("Existing quality / defect baseline?")
   6. Cost Agent ("Baseline cost / BOQ / out-of-scope exposure?")
   7. Risk Agent ("Baseline emerging risks?")
   8. PMO Director Agent ("Is the project Under Control or Out of Control vs Project KB?")`;

    const parts: Part[] = [];
    if (beforeVisualPart) {
      parts.push({ text: 'IMAGE 1 (BEFORE — MATCHED PROJECT BASE CASE):' }, beforeVisualPart);
    }
    if (visualPart) {
      parts.push({ text: beforeVisualPart ? 'IMAGE 2 (AFTER — NEW SITE ENGINEER CAPTURE):' : 'PROJECT BASE CASE IMAGE:' }, visualPart);
    }
    for (const dPart of zoneCtx.drawingImageParts) {
      parts.push(
        { text: `LINKED ENGINEERING DRAWING REFERENCE [${dPart.doc.id}]: ${dPart.doc.title} (${dPart.doc.revision})` },
        dPart.part
      );
    }
    parts.push({ text: textPrompt });

    try {
      const response = await generateContentWithRetry(ai, {
        contents: parts.length > 1 ? { parts } : textPrompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              controlStatus: {
                type: Type.STRING,
                description: 'Must be one of: "Under Control", "Watch / Minor Variance", "Out of Control"',
              },
              controlRationale: { type: Type.STRING },
              crossCheck: {
                type: Type.OBJECT,
                properties: {
                  scopeConformance: {
                    type: Type.STRING,
                    description: 'Must be one of: "In Scope", "Partial / Deviation", "Out-of-Scope / Unapproved", "Insufficient Baseline"',
                  },
                  scopeSummary: { type: Type.STRING },
                  outOfScopeFindings: { type: Type.STRING },
                  scheduleAlignment: {
                    type: Type.STRING,
                    description: 'Must be one of: "On Schedule", "Behind Schedule", "Ahead of Schedule", "Insufficient Schedule"',
                  },
                  scheduleVarianceDays: {
                    type: Type.INTEGER,
                    description: 'Negative integer if behind schedule, positive integer if ahead of schedule, 0 if on schedule.',
                  },
                  scheduleSummary: { type: Type.STRING },
                  matchedDrawingRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
                  matchedActivityCodes: { type: Type.ARRAY, items: { type: Type.STRING } },
                  matchedWbsNames: { type: Type.ARRAY, items: { type: Type.STRING } },
                  kbEvidenceRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
                  controlStatus: { type: Type.STRING },
                  controlRationale: { type: Type.STRING },
                  recommendedAction: { type: Type.STRING },
                },
                required: ['scopeConformance', 'scopeSummary', 'scheduleAlignment', 'scheduleSummary', 'matchedDrawingRefs', 'matchedActivityCodes'],
              },
              materialTakeoff: {
                type: Type.OBJECT,
                properties: {
                  boqComparisonStatus: { type: Type.STRING },
                  materialComplianceStatus: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  recognizedMaterials: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        materialName: { type: Type.STRING },
                        category: { type: Type.STRING },
                        estimatedQuantity: { type: Type.STRING },
                        unit: { type: Type.STRING },
                        boqItemRef: { type: Type.STRING },
                        boqAuthorizedQty: { type: Type.STRING },
                        boqVarianceSummary: { type: Type.STRING },
                        approvedSpecRef: { type: Type.STRING },
                        complianceStatus: { type: Type.STRING },
                        notes: { type: Type.STRING },
                      },
                      required: ['materialName', 'category', 'estimatedQuantity', 'unit'],
                    },
                  },
                },
                required: ['boqComparisonStatus', 'materialComplianceStatus', 'summary', 'recognizedMaterials'],
              },
              evaluations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    agentName: { type: Type.STRING },
                    question: { type: Type.STRING },
                    finding: { type: Type.STRING },
                    severity: { type: Type.STRING },
                  },
                  required: ['agentName', 'question', 'finding', 'severity'],
                },
              },
            },
            required: ['summary', 'controlStatus', 'controlRationale', 'crossCheck', 'materialTakeoff', 'evaluations'],
          },
        },
      });

      const parsed = parseModelJson(response.text);
      const crossCheck = normalizeCrossCheck(parsed.crossCheck, {
        location: zoneCtx.location,
        area,
        matchedDrawingRefs: zoneCtx.matchedDrawingRefs,
        matchedActivityCodes: zoneCtx.matchedActivityCodes,
        matchedWbsNames: zoneCtx.matchedWbsNames,
        kbEvidenceRefs: zoneCtx.kbEvidenceRefs,
      });
      const materialTakeoff = normalizeMaterialTakeoff(parsed.materialTakeoff, zoneCtx);
      const evaluations = Array.isArray(parsed.evaluations)
        ? parsed.evaluations.map((ev: Record<string, unknown>) => ({
            agentName: String(ev.agentName || 'Scope Agent'),
            question: String(ev.question || ''),
            finding: String(ev.finding || ''),
            severity: normalizeSeverity(String(ev.severity || 'Nominal')),
          }))
        : [];
      const controlStatus = deriveProjectControlStatus({
        crossCheck,
        materialTakeoff,
        evaluations,
        aiSuggestedStatus: String(parsed.controlStatus || crossCheck?.controlStatus || ''),
      });
      const controlRationale =
        String(parsed.controlRationale || crossCheck?.controlRationale || '').trim().slice(0, 320) ||
        `Evaluated against Project KB -> ${controlStatus}.`;

      finalizeVisualIngestionAndWorkspaces({
        evidence: newEvidence,
        kbDoc,
        baseCaseEvidence: !isBaselineCapture ? baseCaseEvidence : undefined,
        evaluations,
        summary: String(parsed.summary || fieldNote || title),
        crossCheck,
        materialTakeoff,
        controlStatus,
        controlRationale,
        isReEvaluation: false,
        promoteAsBaseCase: shouldPromoteAsBaseCase,
      });

      const hasCritical =
        evaluations.some((e: { severity: string }) => e.severity === 'Critical') ||
        crossCheck?.scopeConformance === 'Out-of-Scope / Unapproved' ||
        controlStatus === 'Out of Control';
      intakeKbDoc.status = hasCritical ? 'Flagged' : 'Approved';
      intakeKbDoc.excerpt = String(newEvidence.changeDetectionSummary || title).slice(0, 220);
      intakeKbDoc.metadataSummary = `${
        baseCaseEvidence
          ? `Batch ${batchId} · Auto-matched ${baseCaseEvidence.kbRef} -> Promoted to ${kbId} in Folder 21`
          : shouldPromoteAsBaseCase
            ? `Batch ${batchId} · Stored as initial Base Case ${kbId} in Folder 21`
            : `Batch ${batchId} · Stored as Unmatched Angle ${kbId} (existing Base Cases preserved)`
      } · Control: ${controlStatus}${crossCheck ? ` · Scope: ${crossCheck.scopeConformance} · Schedule: ${crossCheck.scheduleAlignment}` : ''}`;

      return { evidence: newEvidence, intakeKbDoc, matchedBaseCaseId: baseCaseEvidence?.id };
    } catch (aiErr) {
      const { statusCode, message } = extractReadableError(aiErr);
      if (statusCode === 429) {
        return { evidence: newEvidence, intakeKbDoc, matchedBaseCaseId: baseCaseEvidence?.id, aiWarning: message };
      }
      throw aiErr;
    }
  }

  // Batch or single Site Engineer ingestion: differentiates distinct parts vs session duplicates first, auto-finds Base Cases, updates all workspaces, and logs ignored duplicates in KB Folder 22 only
  app.post('/api/site-evidence/ingest', async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        res.status(400).json({ error: 'Select at least one site photo or video to ingest.' });
        return;
      }
      if (rawItems.length > 12) {
        res.status(400).json({ error: 'Maximum 12 site captures per batch.' });
        return;
      }

      const uploadMode: 'base_case' | 'change_detection' =
        req.body?.uploadMode === 'base_case' ? 'base_case' : 'change_detection';
      const matchingMode: 'auto' | 'manual' =
        req.body?.matchingMode === 'manual' ? 'manual' : 'auto';
      const requestedBaseCaseId =
        typeof req.body?.baseCaseEvidenceId === 'string' ? req.body.baseCaseEvidenceId.trim() : '';
      const defaultLocationId =
        typeof req.body?.defaultLocationId === 'string' ? req.body.defaultLocationId.trim() : '';
      const captureSource =
        typeof req.body?.captureSource === 'string' && req.body.captureSource.trim()
          ? req.body.captureSource.trim().slice(0, 80)
          : 'Site Capture Workspace';

      const ai = getGeminiClient();
      const batchId = `BATCH-${Date.now().toString().slice(-5)}`;
      const evidenceList: SiteVisualEvidence[] = [];
      const evaluatedItems: SiteVisualEvidence[] = [];
      const intakeKbDocs: KBDocument[] = [];
      const ignoredDuplicates: DuplicateCaptureRecord[] = [];
      const warnings: string[] = [];

      interface NormalizedBatchItem {
        index: number;
        title: string;
        locationId: string;
        locationName: string;
        locationKey: string;
        viewpointTag: string;
        area: string;
        discipline: string;
        contractor: string;
        captureTypeRaw: string;
        fieldNote: string;
        mediaDataUrl: string;
        keyframeDataUrl: string;
        isVideoHint: boolean;
        sessionRole: 'auto' | 'unique' | 'duplicate';
        duplicateOfIndex?: number;
        duplicateOfTitle?: string;
        duplicateReason?: string;
        partLabel?: string;
        visualPart: { inlineData: { mimeType: string; data: string } } | null;
        hash?: string;
      }

      const validItems: NormalizedBatchItem[] = [];
      for (let i = 0; i < rawItems.length; i++) {
        const item = (rawItems[i] ?? {}) as Record<string, unknown>;
        const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 160) : `Site Capture ${i + 1}`;
        const locationId =
          typeof item.locationId === 'string' && item.locationId.trim()
            ? item.locationId.trim().slice(0, 80)
            : defaultLocationId;
        const viewpointTag = typeof item.viewpointTag === 'string' ? item.viewpointTag.trim().slice(0, 120) : '';
        const area = typeof item.area === 'string' ? item.area.trim().slice(0, 100) : '';
        const discipline = typeof item.discipline === 'string' ? item.discipline.trim().slice(0, 80) : '';
        const contractor = typeof item.contractor === 'string' ? item.contractor.trim().slice(0, 100) : '';
        const captureTypeRaw = typeof item.captureType === 'string' ? item.captureType.trim() : 'Site Photo';
        const fieldNote = typeof item.fieldNote === 'string' ? item.fieldNote.trim().slice(0, 800) : '';
        const mediaDataUrl = typeof item.mediaDataUrl === 'string' ? item.mediaDataUrl : '';
        const keyframeDataUrl = typeof item.keyframeDataUrl === 'string' ? item.keyframeDataUrl : '';
        const isVideoHint = captureTypeRaw === 'Site Video' || item.mediaKind === 'video';

        if (!mediaDataUrl && !keyframeDataUrl) {
          warnings.push(`${title}: missing photo/video file payload.`);
          continue;
        }

        const resolvedLocation = resolveSiteLocation(locationId, area);
        const locationName = resolvedLocation?.name || area || 'General Site';
        const locationKey = resolvedLocation?.id || locationName.toLowerCase();

        const rawRole = typeof item.sessionRole === 'string' ? item.sessionRole : 'auto';
        const sessionRole: 'auto' | 'unique' | 'duplicate' =
          rawRole === 'unique' || rawRole === 'duplicate' ? rawRole : 'auto';

        const payloadUrl = keyframeDataUrl || mediaDataUrl;
        const parsedImg = payloadUrl ? parseBase64DataUrl(payloadUrl) : null;
        const visualPart =
          parsedImg && ALLOWED_IMAGE_MIMES.has(parsedImg.mimeType)
            ? { inlineData: { mimeType: parsedImg.mimeType, data: parsedImg.base64 } }
            : null;
        const hash = parsedImg ? computeBufferSha256(Buffer.from(parsedImg.base64, 'base64')) : undefined;

        validItems.push({
          index: i,
          title,
          locationId,
          locationName,
          locationKey,
          viewpointTag,
          area,
          discipline,
          contractor,
          captureTypeRaw,
          fieldNote,
          mediaDataUrl,
          keyframeDataUrl,
          isVideoHint,
          sessionRole,
          duplicateOfIndex:
            item.duplicateOfIndex !== undefined && item.duplicateOfIndex !== null && Number.isInteger(Number(item.duplicateOfIndex))
              ? Number(item.duplicateOfIndex)
              : undefined,
          duplicateOfTitle: typeof item.duplicateOfTitle === 'string' ? item.duplicateOfTitle.trim().slice(0, 160) : undefined,
          duplicateReason: typeof item.duplicateReason === 'string' ? item.duplicateReason.trim().slice(0, 260) : undefined,
          partLabel: typeof item.partLabel === 'string' ? item.partLabel.trim().slice(0, 80) : undefined,
          visualPart,
          hash,
        });
      }

      if (validItems.length === 0) {
        res.status(400).json({ error: warnings[0] || 'No valid photo or video captures were provided.' });
        return;
      }

      // Run project-wide + batch duplicate differentiation for ALL auto uploads (even single-photo uploads!)
      const needsAutoCheck = validItems.some((it) => it.sessionRole === 'auto');
      const autoDecisions = new Map<number, SessionCheckOutputItem>();
      if (needsAutoCheck) {
        const decisions = await detectSessionDuplicatesWithGemini({
          ai,
          items: validItems.map((it) => ({
            index: it.index,
            title: it.title,
            locationKey: it.locationKey,
            locationName: it.locationName,
            viewpointTag: it.viewpointTag,
            visualPart: it.visualPart,
            hash: it.hash,
          })),
        });
        for (const d of decisions) {
          autoDecisions.set(d.index, d);
        }
      }

      const uniqueQueue: { item: NormalizedBatchItem; effectivePartLabel: string }[] = [];
      const duplicateQueue: {
        item: NormalizedBatchItem;
        duplicateOfIndex?: number;
        duplicateOfKbRef?: string;
        duplicateOfTitle: string;
        duplicateReason: string;
      }[] = [];

      for (const it of validItems) {
        const aiDecision = autoDecisions.get(it.index);
        let isDup = false;
        let dupOfIndex = it.duplicateOfIndex;
        let dupOfExistingKbRef = aiDecision?.duplicateOfExistingKbRef;
        let dupOfExistingTitle = aiDecision?.duplicateOfExistingTitle;
        let dupReason = it.duplicateReason || '';
        let effectivePartLabel = it.partLabel || it.viewpointTag || '';

        if (it.sessionRole === 'duplicate') {
          isDup = true;
          dupReason = dupReason || 'Marked by site engineer as a redundant duplicate shot in this session.';
        } else if (it.sessionRole === 'unique') {
          isDup = false;
          if (!effectivePartLabel && aiDecision && !aiDecision.isDuplicate) {
            effectivePartLabel = aiDecision.partLabel;
          }
        } else if (aiDecision) {
          isDup = aiDecision.isDuplicate;
          dupOfIndex = aiDecision.duplicateOfIndex;
          dupReason = dupReason || aiDecision.reason;
          if (!effectivePartLabel && !isDup) {
            effectivePartLabel = aiDecision.partLabel;
          }
        }

        if (isDup) {
          const targetItem = dupOfIndex !== undefined ? validItems.find((v) => v.index === dupOfIndex) : undefined;
          duplicateQueue.push({
            item: it,
            duplicateOfIndex: targetItem?.index,
            duplicateOfKbRef: dupOfExistingKbRef,
            duplicateOfTitle:
              dupOfExistingTitle || it.duplicateOfTitle || targetItem?.title || 'Existing Project Capture',
            duplicateReason: dupReason || 'Redundant duplicate capture matching an existing photo.',
          });
        } else {
          uniqueQueue.push({ item: it, effectivePartLabel });
        }
      }

      // Snapshot Active Base Cases BEFORE batch loop; do NOT hide matched Base Cases from subsequent items (detect collisions as duplicates instead of minting fake Base Cases)
      const preBatchBaseCases = state.siteEvidence.filter((e) => e.baseCaseStatus === 'Active Base Case');
      const alreadyMatchedBaseCaseMap = new Map<string, { title: string; kbRef: string }>();
      const primaryKbRefByIndex = new Map<number, string>();

      for (const { item, effectivePartLabel } of uniqueQueue) {
        const effectiveViewpoint =
          item.viewpointTag && effectivePartLabel && item.viewpointTag.toLowerCase() !== effectivePartLabel.toLowerCase()
            ? `${item.viewpointTag} · ${effectivePartLabel}`
            : item.viewpointTag || effectivePartLabel;

        const result = await ingestSingleVisualCapture({
          ai,
          title: item.title,
          locationId: item.locationId,
          viewpointTag: effectiveViewpoint,
          area: item.area,
          discipline: item.discipline,
          contractor: item.contractor,
          captureTypeRaw: item.captureTypeRaw,
          fieldNote: item.fieldNote,
          mediaDataUrl: item.mediaDataUrl,
          keyframeDataUrl: item.keyframeDataUrl,
          isVideoHint: item.isVideoHint,
          uploadMode,
          matchingMode,
          requestedBaseCaseId,
          batchId,
          captureSource,
          candidateBaseCases: preBatchBaseCases,
          alreadyMatchedBaseCaseMap,
        });

        if (result.duplicateOf) {
          duplicateQueue.push({
            item,
            duplicateOfKbRef: result.duplicateOf.kbRef,
            duplicateOfTitle: result.duplicateOf.title,
            duplicateReason: result.duplicateOf.reason,
          });
          continue;
        }

        if (result.evidence && result.intakeKbDoc) {
          if (result.matchedBaseCaseId) {
            alreadyMatchedBaseCaseMap.set(result.matchedBaseCaseId, {
              title: item.title,
              kbRef: result.evidence.kbRef,
            });
          }
          primaryKbRefByIndex.set(item.index, result.evidence.kbRef);

          evidenceList.push(result.evidence);
          intakeKbDocs.push(result.intakeKbDoc);
          if (result.evidence.agentEvaluations.length > 0) {
            evaluatedItems.push(result.evidence);
          }
        }
        if (result.aiWarning) {
          warnings.push(`${item.title}: ${result.aiWarning}`);
        }
      }

      // Save ignored duplicates ONLY as annotated KB Folder 22 records — do NOT add to siteEvidence, Folder 21, Input Categories, or Agent Workspaces
      for (const dup of duplicateQueue) {
        const { item } = dup;
        const resolvedLocation = resolveSiteLocation(item.locationId, item.area);
        const dupArea = resolvedLocation?.name || item.locationName || item.area || 'Site Zone';
        const dupDiscipline = item.discipline || resolvedLocation?.defaultDiscipline || 'General Construction';
        const dupContractor = item.contractor || resolvedLocation?.defaultContractor || 'Project Team';
        const ts = nowTimestamp();
        const dupKbId = `KB-22-DUP-${Math.floor(1000 + Math.random() * 9000)}`;
        const primaryKbRef =
          dup.duplicateOfKbRef ||
          (dup.duplicateOfIndex !== undefined ? primaryKbRefByIndex.get(dup.duplicateOfIndex) : undefined);

        let savedPreviewUrl = '/src/assets/images/site_photo_steel_erection_1795523126936.jpg';
        let uploadedMime: string | undefined;
        let uploadedBytes: number | undefined;
        let uploadedFileName: string | undefined;

        const mediaPayload = item.mediaDataUrl || item.keyframeDataUrl;
        if (mediaPayload) {
          const parsedMedia = parseBase64DataUrl(mediaPayload);
          if (parsedMedia) {
            const mediaBuffer = Buffer.from(parsedMedia.base64, 'base64');
            if (mediaBuffer.length <= 22 * 1024 * 1024) {
              const ext = parsedMedia.mimeType.split('/')[1]?.replace('quicktime', 'mov') || 'jpg';
              const safeSlug =
                item.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) ||
                'duplicate_capture';
              const mediaId = `dup_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`;
              saveMediaToDisk(mediaId, {
                buffer: mediaBuffer,
                mimeType: parsedMedia.mimeType,
                fileName: `${safeSlug}.${ext}`,
              });
              savedPreviewUrl = `/api/media/${mediaId}`;
              uploadedMime = parsedMedia.mimeType;
              uploadedBytes = mediaBuffer.length;
              uploadedFileName = `${safeSlug}.${ext}`;
            }
          }
        }

        const dupDoc: KBDocument = {
          id: dupKbId,
          folderNumber: '22',
          folderName: 'Site Engineer Uploads',
          title: `Duplicate Capture (Ignored): ${item.title}`,
          classification: 'Duplicate Session Capture (Ignored)',
          metadataSummary: `Batch ${batchId} · ${dupArea} · Duplicate of "${dup.duplicateOfTitle}"${primaryKbRef ? ` (${primaryKbRef})` : ''} · Ignored from Ingestion & Agents`,
          revision: 'Duplicate',
          discipline: dupDiscipline,
          contractor: dupContractor,
          area: dupArea,
          date: todayDate(),
          status: 'Duplicate',
          sourceChannel: captureSource || 'Site Engineer Upload',
          inputCategory: 'A',
          linkedAgents: [],
          excerpt: `IGNORED DUPLICATE: ${dup.duplicateReason}`.slice(0, 220),
          fileUrl: savedPreviewUrl,
          fileName: uploadedFileName,
          fileMimeType: uploadedMime,
          fileSizeBytes: uploadedBytes,
          isDuplicate: true,
          duplicateOfKbRef: primaryKbRef,
          duplicateOfTitle: dup.duplicateOfTitle,
          duplicateReason: dup.duplicateReason,
        };
        state.kbDocuments.unshift(dupDoc);

        ignoredDuplicates.push({
          id: `dup-rec-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
          title: item.title,
          area: dupArea,
          locationId: resolvedLocation?.id ?? item.locationId,
          intakeKbRef: dupKbId,
          duplicateOfTitle: dup.duplicateOfTitle,
          duplicateOfKbRef: primaryKbRef,
          reason: dup.duplicateReason,
          imageUrl: savedPreviewUrl,
          capturedAt: ts,
          ingestionBatchId: batchId,
        });
      }

      let report: ExecutiveReport | undefined;
      if (evaluatedItems.length > 0) {
        try {
          report = await generateVisualIngestionReport({
            ai,
            batchId,
            processedItems: evaluatedItems,
            intakeKbDocs,
            ignoredDuplicates,
          });
        } catch (rptErr) {
          const { message } = extractReadableError(rptErr);
          warnings.push(`Report synthesis warning: ${message}`);
        }
      }

      let emailDispatch: ProgressEmailDispatchResult | undefined;
      if (evidenceList.length > 0) {
        emailDispatch = await dispatchSiteProgressEmailIfNeeded({
          dedupeKeys: [
            `batch:${batchId}`,
            ...evidenceList.map((e) => `ev:${e.id}`),
            ...(report ? [`rpt:${report.id}`] : []),
          ],
          batchId,
          evidenceItems: evidenceList,
          report,
          sourceLabel: captureSource,
        });
      }

      const actor = resolveRequestActor(req, 'Field Engineer');
      for (const ev of evidenceList) {
        recordTransaction({
          actor,
          actorType: 'User',
          category: 'Progress Collection',
          action: 'Ingest Site Progress Capture',
          targetType: 'Site Evidence',
          targetId: ev.kbRef,
          targetTitle: ev.title,
          decision: ev.controlStatus || ev.crossCheck?.scopeConformance || 'Ingested',
          details: `${ev.area} · Batch ${batchId}${ev.materialTakeoff ? ` · ${ev.materialTakeoff.recognizedMaterials.length} materials recognized (${ev.materialTakeoff.boqComparisonStatus})` : ''}`,
        });
      }

      persistState();
      res.json({
        batchId,
        evidenceList,
        ignoredDuplicates,
        report,
        emailDispatch,
        warnings,
        state,
      });
    } catch (err) {
      persistState();
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Single-capture endpoint (supports auto-matching or manual Base Case selection & generates findings report)
  app.post('/api/site-evidence/upload', async (req, res) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 160) : '';
      const locationId = typeof req.body?.locationId === 'string' ? req.body.locationId.trim().slice(0, 80) : '';
      const viewpointTag = typeof req.body?.viewpointTag === 'string' ? req.body.viewpointTag.trim().slice(0, 120) : '';
      const area = typeof req.body?.area === 'string' ? req.body.area.trim().slice(0, 100) : '';
      const discipline = typeof req.body?.discipline === 'string' ? req.body.discipline.trim().slice(0, 80) : '';
      const contractor = typeof req.body?.contractor === 'string' ? req.body.contractor.trim().slice(0, 100) : '';
      const captureTypeRaw = typeof req.body?.captureType === 'string' ? req.body.captureType.trim() : 'Site Photo';
      const fieldNote = typeof req.body?.fieldNote === 'string' ? req.body.fieldNote.trim().slice(0, 800) : '';
      const mediaDataUrl = typeof req.body?.mediaDataUrl === 'string' ? req.body.mediaDataUrl : '';
      const keyframeDataUrl = typeof req.body?.keyframeDataUrl === 'string' ? req.body.keyframeDataUrl : '';
      const isVideoHint = captureTypeRaw === 'Site Video' || req.body?.mediaKind === 'video';
      const uploadMode = req.body?.uploadMode === 'base_case' ? 'base_case' : 'change_detection';
      const requestedBaseCaseId = typeof req.body?.baseCaseEvidenceId === 'string' ? req.body.baseCaseEvidenceId.trim() : '';
      const matchingMode: 'auto' | 'manual' =
        req.body?.matchingMode === 'manual' || requestedBaseCaseId ? 'manual' : 'auto';

      if (!title || (!mediaDataUrl && !keyframeDataUrl)) {
        res.status(400).json({ error: 'Title and photo/video file are required.' });
        return;
      }

      const ai = getGeminiClient();
      const batchId = `BATCH-${Date.now().toString().slice(-5)}`;
      const result = await ingestSingleVisualCapture({
        ai,
        title,
        locationId,
        viewpointTag,
        area,
        discipline,
        contractor,
        captureTypeRaw,
        fieldNote,
        mediaDataUrl,
        keyframeDataUrl,
        isVideoHint,
        uploadMode,
        matchingMode,
        requestedBaseCaseId,
        batchId,
      });

      if (result.duplicateOf || !result.evidence || !result.intakeKbDoc) {
        const dupInfo = result.duplicateOf ?? {
          kbRef: '',
          title: 'Existing project capture',
          reason: 'Duplicate capture detected and quarantined to KB Folder 22.',
        };
        const resolvedLoc = resolveSiteLocation(locationId, area);
        const dupArea = resolvedLoc?.name || area || 'Site Zone';
        const dupKbId = `KB-22-DUP-${Math.floor(1000 + Math.random() * 9000)}`;
        const dupDoc: KBDocument = {
          id: dupKbId,
          folderNumber: '22',
          folderName: 'Site Engineer Uploads',
          title: `Duplicate Capture (Ignored): ${title}`,
          classification: 'Duplicate Session Capture (Ignored)',
          metadataSummary: `Ignored duplicate of ${dupInfo.title}${dupInfo.kbRef ? ` (${dupInfo.kbRef})` : ''} · Batch ${batchId}`,
          revision: 'Duplicate',
          discipline: discipline || resolvedLoc?.defaultDiscipline || 'General Construction',
          contractor: contractor || resolvedLoc?.defaultContractor || 'Project Team',
          area: dupArea,
          date: todayDate(),
          status: 'Duplicate',
          sourceChannel: 'Site Capture Upload',
          inputCategory: 'A',
          linkedAgents: ['Scope Agent'],
          excerpt: dupInfo.reason,
          isDuplicate: true,
          duplicateOfKbRef: dupInfo.kbRef || undefined,
          duplicateOfTitle: dupInfo.title,
          duplicateReason: dupInfo.reason,
        };
        state.kbDocuments.unshift(dupDoc);
        persistState();
        res.json({
          duplicate: true,
          duplicateOf: dupInfo,
          ignoredDuplicate: {
            id: dupKbId,
            title,
            area: dupArea,
            locationId: resolvedLoc?.id,
            imageUrl: '',
            intakeKbRef: dupKbId,
            duplicateOfTitle: dupInfo.title,
            duplicateOfKbRef: dupInfo.kbRef || undefined,
            reason: dupInfo.reason,
            capturedAt: nowTimestamp(),
          } as DuplicateCaptureRecord,
          state,
        });
        return;
      }

      let report: ExecutiveReport | undefined;
      if (result.evidence.agentEvaluations.length > 0) {
        try {
          report = await generateVisualIngestionReport({
            ai,
            batchId,
            processedItems: [result.evidence],
            intakeKbDocs: [result.intakeKbDoc],
          });
        } catch {
          // Non-fatal if rate-limited after capture ingestion
        }
      }

      const emailDispatch = await dispatchSiteProgressEmailIfNeeded({
        dedupeKeys: [
          `batch:${batchId}`,
          `ev:${result.evidence.id}`,
          ...(report ? [`rpt:${report.id}`] : []),
        ],
        batchId,
        evidenceItems: [result.evidence],
        report,
        sourceLabel: 'Site Capture Upload',
      });

      recordTransaction({
        actor: resolveRequestActor(req, 'Field Engineer'),
        actorType: 'User',
        category: 'Progress Collection',
        action: 'Upload Site Progress Capture',
        targetType: 'Site Evidence',
        targetId: result.evidence.kbRef,
        targetTitle: result.evidence.title,
        decision: result.evidence.controlStatus || result.evidence.crossCheck?.scopeConformance || 'Ingested',
        details: `${result.evidence.area}${result.evidence.materialTakeoff ? ` · ${result.evidence.materialTakeoff.recognizedMaterials.length} materials (${result.evidence.materialTakeoff.boqComparisonStatus})` : ''}`,
      });

      persistState();
      res.json({
        evidence: result.evidence,
        report,
        emailDispatch,
        aiWarning: result.aiWarning,
        state,
      });
    } catch (err) {
      persistState();
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Explicitly promote an Unmatched Angle site capture to Active Base Case (Folder 21)
  app.post('/api/site-evidence/:id/promote-base-case', (req, res) => {
    const id = String(req.params.id || '').trim();
    const ev = state.siteEvidence.find((v) => v.id === id);
    if (!ev) {
      res.status(404).json({ error: 'Site evidence item not found.' });
      return;
    }

    ev.baseCaseStatus = 'Active Base Case';
    ev.needsBaseCaseReview = false;
    ev.baseCaseMatchReason = `Explicitly promoted to Active Base Case (Folder 21) by ${resolveRequestActor(req, 'PMO Reviewer')}.`;

    const linkedDoc = state.kbDocuments.find((d) => d.id === ev.kbRef);
    if (linkedDoc) {
      linkedDoc.folderNumber = '21';
      linkedDoc.folderName = 'Scope Base Case';
      linkedDoc.baseCaseStatus = 'Active Base Case';
      linkedDoc.classification = 'Active Site Visual Base Case (Scope Agent)';
      linkedDoc.status = linkedDoc.status === 'Duplicate' ? 'Under Review' : linkedDoc.status;
    }

    recordTransaction({
      actor: resolveRequestActor(req, 'PMO Reviewer'),
      actorType: 'User',
      category: 'Progress Collection',
      action: 'Promote Capture to Active Base Case',
      targetType: 'Site Evidence',
      targetId: ev.kbRef,
      targetTitle: ev.title,
      decision: 'Active Base Case',
      details: `Promoted ${ev.title} (${ev.area}) into KB Folder 21 as Active Base Case.`,
    });

    persistState();
    res.json({ evidence: ev, state });
  });

  // Scan & clean existing duplicate photos/documents across Site Capture & Knowledge Base
  app.post('/api/site-evidence/clean-duplicates', async (req, res) => {
    try {
      backfillContentHashesForActiveState();
      const includeVisualAi = req.body?.includeVisualAi === true;
      const cleanedItems: {
        kind: 'evidence' | 'kb';
        id: string;
        kbRef: string;
        title: string;
        duplicateOfKbRef: string;
        duplicateOfTitle: string;
        reason: string;
      }[] = [];

      // 1) Exact SHA-256 deduplication across SiteVisualEvidence (oldest record preserved as canonical)
      const seenEvHash = new Map<string, SiteVisualEvidence>();
      const evIdsToRemove = new Set<string>();
      const evOrderedOldestFirst = [...state.siteEvidence].reverse();

      for (const ev of evOrderedOldestFirst) {
        const hash = ev.contentHash || resolveMediaHashForUrl(ev.imageUrl);
        if (hash) {
          ev.contentHash = hash;
          const canonical = seenEvHash.get(hash);
          if (canonical) {
            evIdsToRemove.add(ev.id);
            cleanedItems.push({
              kind: 'evidence',
              id: ev.id,
              kbRef: ev.kbRef,
              title: ev.title,
              duplicateOfKbRef: canonical.kbRef,
              duplicateOfTitle: canonical.title,
              reason: `Exact SHA-256 duplicate of existing capture "${canonical.title}" (${canonical.kbRef}).`,
            });
            for (const docId of [ev.kbRef, ev.intakeKbRef].filter(Boolean)) {
              const kbDoc = state.kbDocuments.find((d) => d.id === docId);
              if (kbDoc) {
                kbDoc.folderNumber = '22';
                kbDoc.folderName = 'Site Engineer Uploads';
                kbDoc.status = 'Duplicate';
                kbDoc.isDuplicate = true;
                kbDoc.baseCaseStatus = undefined;
                kbDoc.duplicateOfKbRef = canonical.kbRef;
                kbDoc.duplicateOfTitle = canonical.title;
                kbDoc.duplicateReason = `Exact SHA-256 duplicate of "${canonical.title}" (${canonical.kbRef}) — quarantined by Duplicate Cleaner.`;
              }
            }
          } else {
            seenEvHash.set(hash, ev);
          }
        }
      }

      if (evIdsToRemove.size > 0) {
        state.siteEvidence = state.siteEvidence.filter((ev) => !evIdsToRemove.has(ev.id));
      }

      // 2) Optional Gemini visual scan across multiple Active Base Cases within the same zone
      if (includeVisualAi && process.env.GEMINI_API_KEY?.trim()) {
        const ai = getGeminiClient();
        const byZone = new Map<string, SiteVisualEvidence[]>();
        for (const ev of [...state.siteEvidence].reverse()) {
          if (ev.baseCaseStatus !== 'Active Base Case') continue;
          const zoneKey = ev.locationId || ev.area.trim().toLowerCase();
          const list = byZone.get(zoneKey) ?? [];
          list.push(ev);
          byZone.set(zoneKey, list);
        }

        const aiRemovedIds = new Set<string>();
        for (const [, zoneItems] of byZone.entries()) {
          if (zoneItems.length < 2) continue;
          const kept: SiteVisualEvidence[] = [zoneItems[0]];
          for (let i = 1; i < Math.min(zoneItems.length, 6); i += 1) {
            const candidate = zoneItems[i];
            const part = resolveVisualPartForEvidence(candidate);
            if (!part) {
              kept.push(candidate);
              continue;
            }
            try {
              const verdict = await findMatchingBaseCaseWithGemini({
                ai,
                newVisualPart: part,
                title: candidate.title,
                locationId: candidate.locationId,
                viewpointTag: candidate.viewpointTag,
                areaHint: candidate.area,
                disciplineHint: candidate.discipline,
                fieldNote: 'Duplicate Base Case audit — check if this photo is a duplicate/re-upload of an existing Active Base Case.',
                candidates: kept.slice(0, 4),
              });
              if (verdict.matchedBaseCase && verdict.matchClassification === 'duplicate_shot') {
                aiRemovedIds.add(candidate.id);
                cleanedItems.push({
                  kind: 'evidence',
                  id: candidate.id,
                  kbRef: candidate.kbRef,
                  title: candidate.title,
                  duplicateOfKbRef: verdict.matchedBaseCase.kbRef,
                  duplicateOfTitle: verdict.matchedBaseCase.title,
                  reason: `Visual AI duplicate of Base Case "${verdict.matchedBaseCase.title}" (${verdict.matchedBaseCase.kbRef}): ${verdict.reason}`,
                });
                for (const docId of [candidate.kbRef, candidate.intakeKbRef].filter(Boolean)) {
                  const kbDoc = state.kbDocuments.find((d) => d.id === docId);
                  if (kbDoc) {
                    kbDoc.folderNumber = '22';
                    kbDoc.folderName = 'Site Engineer Uploads';
                    kbDoc.status = 'Duplicate';
                    kbDoc.isDuplicate = true;
                    kbDoc.baseCaseStatus = undefined;
                    kbDoc.duplicateOfKbRef = verdict.matchedBaseCase.kbRef;
                    kbDoc.duplicateOfTitle = verdict.matchedBaseCase.title;
                    kbDoc.duplicateReason = `Visual AI duplicate of "${verdict.matchedBaseCase.title}" (${verdict.matchedBaseCase.kbRef}): ${verdict.reason}`;
                  }
                }
              } else {
                kept.push(candidate);
              }
            } catch {
              kept.push(candidate);
            }
          }
        }
        if (aiRemovedIds.size > 0) {
          state.siteEvidence = state.siteEvidence.filter((ev) => !aiRemovedIds.has(ev.id));
        }
      }

      // 3) Exact SHA-256 deduplication across KBDocuments (exempting active evidence primary + intake mirror pairs)
      const activeEvidenceIntakePairs = new Set<string>();
      for (const ev of state.siteEvidence) {
        if (ev.kbRef && ev.intakeKbRef && ev.kbRef !== ev.intakeKbRef) {
          activeEvidenceIntakePairs.add(ev.intakeKbRef);
        }
      }

      const seenKbHash = new Map<string, { id: string; title: string }>();
      const kbOrderedOldestFirst = [...state.kbDocuments].reverse();
      let cleanedKbCount = 0;

      for (const doc of kbOrderedOldestFirst) {
        if (doc.isDuplicate || doc.status === 'Duplicate') continue;
        if (activeEvidenceIntakePairs.has(doc.id)) continue;
        const hash = doc.contentHash || resolveMediaHashForUrl(doc.fileUrl);
        if (!hash) continue;
        doc.contentHash = hash;
        const existing = seenKbHash.get(hash);
        if (existing) {
          doc.isDuplicate = true;
          doc.status = 'Duplicate';
          doc.baseCaseStatus = undefined;
          if (doc.folderNumber === '21') {
            doc.folderNumber = '22';
            doc.folderName = 'Site Engineer Uploads';
          }
          doc.duplicateOfKbRef = existing.id;
          doc.duplicateOfTitle = existing.title;
          doc.duplicateReason = `Exact SHA-256 duplicate of KB document "${existing.title}" (${existing.id}) — quarantined by Duplicate Cleaner.`;
          cleanedKbCount += 1;
          cleanedItems.push({
            kind: 'kb',
            id: doc.id,
            kbRef: doc.id,
            title: doc.title,
            duplicateOfKbRef: existing.id,
            duplicateOfTitle: existing.title,
            reason: doc.duplicateReason,
          });
        } else {
          seenKbHash.set(hash, { id: doc.id, title: doc.title });
        }
      }

      const cleanedEvidenceCount = cleanedItems.filter((c) => c.kind === 'evidence').length;
      if (cleanedItems.length > 0) {
        recordTransaction({
          actor: resolveRequestActor(req, 'PMO Reviewer'),
          actorType: 'User',
          category: 'Document Upload',
          action: 'Scan & Clean Project Duplicates',
          targetType: 'Project KB & Site Capture',
          targetId: `CLEAN-${Date.now().toString().slice(-5)}`,
          targetTitle: `${cleanedItems.length} duplicate item(s) quarantined`,
          decision: 'Quarantined to Folder 22',
          details: `Removed ${cleanedEvidenceCount} duplicate site capture(s) and flagged ${cleanedKbCount} duplicate KB document(s).`,
        });
        persistState();
      }

      res.json({
        duplicatesFound: cleanedItems.length,
        cleanedEvidenceCount,
        cleanedKbCount,
        cleanedItems,
        state,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  app.post('/api/site-evidence/analyze', async (req, res) => {
    try {
      const evidenceId = typeof req.body?.evidenceId === 'string' ? req.body.evidenceId.trim() : '';
      const fieldNote = typeof req.body?.fieldNote === 'string' ? req.body.fieldNote.trim().slice(0, 800) : '';
      const item = state.siteEvidence.find((v) => v.id === evidenceId);
      if (!item) {
        res.status(404).json({ error: 'Site evidence item not found.' });
        return;
      }

      const ai = getGeminiClient();
      const wasPending = item.agentEvaluations.length === 0;
      const baseCaseEvidence = item.pendingBaseCaseId
        ? state.siteEvidence.find((v) => v.id === item.pendingBaseCaseId)
        : undefined;
      const beforeVisualPart =
        resolveVisualPartForEvidence(baseCaseEvidence) ?? loadVisualInlinePartByUrl(item.beforeImageUrl);
      const currentVisualPart = resolveVisualPartForEvidence(item);
      const zoneCtx = buildZoneCrossCheckContext({
        locationId: item.locationId,
        area: item.area,
        discipline: item.discipline,
      });

      const prompt = beforeVisualPart
        ? `Evaluate Before-vs-After changes between these two site images for "${state.projectName}" and evaluate materials, estimated quantities, and project control against the ENTIRE Project Knowledge Base below:
- IMAGE 1 (BEFORE): Previous Base Case [${item.beforeKbRef || baseCaseEvidence?.kbRef || 'Base Case'}]
- IMAGE 2 (AFTER): Current Capture [${item.kbRef}] — ${item.title} (${item.area}, ${item.discipline}, ${item.contractor})
Previous Findings: ${item.agentEvaluations.map((e) => `${e.agentName}: ${e.finding}`).join(' | ') || 'Pending initial comparison'}
Additional Inspector Note / Update: ${fieldNote || 'Quantify physical site changes between Before and After, recognize materials & estimate quantities, verify against Project BOQ/Approved Material List/drawings/scope, evaluate Behind/On/Ahead of Schedule alignment, and check all 8 agent dimensions.'}

${zoneCtx.promptBlock}

Return JSON with:
1. "summary" (1-2 sentence Scope Agent Before/After delta including scope conformance & schedule verdict)
2. "controlStatus": "Under Control" | "Watch / Minor Variance" | "Out of Control"
3. "controlRationale": Concise rationale citing Project KB IDs
4. "crossCheck" (Scope Agent + Schedule Agent verdict vs zone linked drawings, approved scope baseline, and planned schedule dates on ${todayDate()})
5. "materialTakeoff": Identify observed materials & estimated quantities; if Project BOQ or Approved Material List is missing from KB, STILL list recognized materials/quantities and mark comparison as "Comparison Not Applicable (Missing Project BOQ)" / "Comparison Not Applicable (Missing Approved Material List)".
6. "evaluations" for exactly these 8 agents:
   1. Scope Agent ("What changed between Base Case and new capture, and does observed work conform to linked drawings & scope?")
   2. Schedule Agent ("Is progress On Schedule, Behind Schedule, or Ahead of Schedule vs linked activities?")
   3. Material Agent ("What materials and estimated quantities are observed vs Project BOQ and Approved Material List?")
   4. Safety Agent ("PPE missing or unsafe condition?")
   5. Quality Agent ("Visible defects?")
   6. Cost Agent ("Potential rework, out-of-scope cost, or BOQ variance impact?")
   7. Risk Agent ("Emerging risk?")
   8. PMO Director Agent ("Is project Under Control or Out of Control vs Project KB, and what escalation is needed?")`
        : `Evaluate this construction site visual record against the ENTIRE Project Knowledge Base across all 8 specialized agents:
Visual Record: ${item.title} (${item.captureType})
Area: ${item.area}
Discipline: ${item.discipline}
Contractor: ${item.contractor}
Previous Findings: ${item.agentEvaluations.map((e) => `${e.agentName}: ${e.finding}`).join(' | ') || 'None yet'}
Additional Inspector Note / Update: ${fieldNote || `Run fresh evaluation against Project KB, identify materials & estimated quantities, and check drawings/scope/schedule as of ${todayDate()}.`}

${zoneCtx.promptBlock}

Return JSON with "summary", "controlStatus", "controlRationale", "crossCheck", "materialTakeoff" (list recognized materials & estimated quantities even if Project BOQ / Approved Material List is missing from KB), and "evaluations" for exactly these 8 agents:
1. Scope Agent ("Does observed site work match linked drawings and approved project scope?")
2. Schedule Agent ("Is progress On Schedule, Behind Schedule, or Ahead of Schedule?")
3. Material Agent ("What materials and estimated quantities are observed vs Project BOQ and Approved Material List?")
4. Safety Agent ("PPE missing or unsafe condition?")
5. Quality Agent ("Visible defects?")
6. Cost Agent ("Potential rework, BOQ variance, or out-of-scope cost exposure?")
7. Risk Agent ("Emerging risk?")
8. PMO Director Agent ("Is project Under Control or Out of Control vs Project KB?")`;

      const parts: Part[] = [];
      if (beforeVisualPart) {
        parts.push({ text: 'IMAGE 1 (BEFORE — PROJECT BASE CASE):' }, beforeVisualPart);
      }
      if (currentVisualPart) {
        parts.push({ text: beforeVisualPart ? 'IMAGE 2 (AFTER — CURRENT SITE CAPTURE):' : 'SITE IMAGE:' }, currentVisualPart);
      }
      for (const dPart of zoneCtx.drawingImageParts) {
        parts.push(
          { text: `LINKED ENGINEERING DRAWING REFERENCE [${dPart.doc.id}]: ${dPart.doc.title} (${dPart.doc.revision})` },
          dPart.part
        );
      }
      parts.push({ text: prompt });

      const response = await generateContentWithRetry(ai, {
        contents: parts.length > 1 ? { parts } : prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              controlStatus: { type: Type.STRING },
              controlRationale: { type: Type.STRING },
              crossCheck: {
                type: Type.OBJECT,
                properties: {
                  scopeConformance: {
                    type: Type.STRING,
                    description: 'Must be one of: "In Scope", "Partial / Deviation", "Out-of-Scope / Unapproved", "Insufficient Baseline"',
                  },
                  scopeSummary: { type: Type.STRING },
                  outOfScopeFindings: { type: Type.STRING },
                  scheduleAlignment: {
                    type: Type.STRING,
                    description: 'Must be one of: "On Schedule", "Behind Schedule", "Ahead of Schedule", "Insufficient Schedule"',
                  },
                  scheduleVarianceDays: { type: Type.INTEGER },
                  scheduleSummary: { type: Type.STRING },
                  matchedDrawingRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
                  matchedActivityCodes: { type: Type.ARRAY, items: { type: Type.STRING } },
                  matchedWbsNames: { type: Type.ARRAY, items: { type: Type.STRING } },
                  kbEvidenceRefs: { type: Type.ARRAY, items: { type: Type.STRING } },
                  controlStatus: { type: Type.STRING },
                  controlRationale: { type: Type.STRING },
                  recommendedAction: { type: Type.STRING },
                },
                required: ['scopeConformance', 'scopeSummary', 'scheduleAlignment', 'scheduleSummary', 'matchedDrawingRefs', 'matchedActivityCodes'],
              },
              materialTakeoff: {
                type: Type.OBJECT,
                properties: {
                  boqComparisonStatus: { type: Type.STRING },
                  materialComplianceStatus: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  recognizedMaterials: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        materialName: { type: Type.STRING },
                        category: { type: Type.STRING },
                        estimatedQuantity: { type: Type.STRING },
                        unit: { type: Type.STRING },
                        boqItemRef: { type: Type.STRING },
                        boqAuthorizedQty: { type: Type.STRING },
                        boqVarianceSummary: { type: Type.STRING },
                        approvedSpecRef: { type: Type.STRING },
                        complianceStatus: { type: Type.STRING },
                        notes: { type: Type.STRING },
                      },
                      required: ['materialName', 'category', 'estimatedQuantity', 'unit'],
                    },
                  },
                },
                required: ['boqComparisonStatus', 'materialComplianceStatus', 'summary', 'recognizedMaterials'],
              },
              evaluations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    agentName: { type: Type.STRING },
                    question: { type: Type.STRING },
                    finding: { type: Type.STRING },
                    severity: { type: Type.STRING },
                  },
                  required: ['agentName', 'question', 'finding', 'severity'],
                },
              },
            },
            required: ['summary', 'controlStatus', 'controlRationale', 'crossCheck', 'materialTakeoff', 'evaluations'],
          },
        },
      });

      const parsed = parseModelJson(response.text);
      const crossCheck = normalizeCrossCheck(parsed.crossCheck, {
        location: zoneCtx.location,
        area: item.area,
        matchedDrawingRefs: zoneCtx.matchedDrawingRefs,
        matchedActivityCodes: zoneCtx.matchedActivityCodes,
        matchedWbsNames: zoneCtx.matchedWbsNames,
        kbEvidenceRefs: zoneCtx.kbEvidenceRefs,
      });
      const materialTakeoff = normalizeMaterialTakeoff(parsed.materialTakeoff, zoneCtx);
      if (Array.isArray(parsed.evaluations) && parsed.evaluations.length > 0) {
        const evaluations = parsed.evaluations.map((ev: Record<string, unknown>) => ({
          agentName: String(ev.agentName || 'Scope Agent'),
          question: String(ev.question || ''),
          finding: String(ev.finding || ''),
          severity: normalizeSeverity(String(ev.severity || 'Nominal')),
        }));
        const controlStatus = deriveProjectControlStatus({
          crossCheck,
          materialTakeoff,
          evaluations,
          aiSuggestedStatus: String(parsed.controlStatus || crossCheck?.controlStatus || ''),
        });
        const controlRationale =
          String(parsed.controlRationale || crossCheck?.controlRationale || '').trim().slice(0, 320) ||
          `Evaluated against Project KB -> ${controlStatus}.`;
        item.capturedAt = nowTimestamp();
        const kbDoc = state.kbDocuments.find((d) => d.id === item.kbRef);
        const sameAreaActive = state.siteEvidence.find(
          (e) => e.id !== item.id && e.baseCaseStatus === 'Active Base Case' && e.area.toLowerCase() === item.area.toLowerCase()
        );
        finalizeVisualIngestionAndWorkspaces({
          evidence: item,
          kbDoc,
          baseCaseEvidence: baseCaseEvidence ?? (wasPending && item.isBaselineCapture ? sameAreaActive : undefined),
          evaluations,
          summary: String(parsed.summary || fieldNote || item.title),
          crossCheck,
          materialTakeoff,
          controlStatus,
          controlRationale,
          isReEvaluation: !wasPending,
        });
      }

      let emailDispatch: ProgressEmailDispatchResult | undefined;
      if (item.agentEvaluations.length > 0) {
        emailDispatch = await dispatchSiteProgressEmailIfNeeded({
          dedupeKeys: [`ev:${item.id}`],
          evidenceItems: [item],
          sourceLabel: 'Site Capture Visual Inspection',
        });
      }

      recordTransaction({
        actor: resolveRequestActor(req, 'Site Inspector'),
        actorType: 'User',
        category: 'AI Evaluation',
        action: 'Run 8-Agent Visual & BOQ Inspection',
        targetType: 'Site Evidence',
        targetId: item.kbRef,
        targetTitle: item.title,
        decision: item.controlStatus || 'Evaluated',
        details: `${item.area}${item.materialTakeoff ? ` · ${item.materialTakeoff.recognizedMaterials.length} material(s) · ${item.materialTakeoff.boqComparisonStatus}` : ''}`,
      });

      persistState();
      res.json({ evidence: item, emailDispatch, state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  app.post('/api/agents/:agentId/records', (req, res) => {
    const agentId = String(req.params.agentId || '').trim();
    const ws = state.agentWorkspaces.find((w) => w.agentId === agentId);
    if (!ws) {
      res.status(404).json({ error: 'Agent workspace not found.' });
      return;
    }

    const code = typeof req.body?.code === 'string' ? req.body.code.trim().slice(0, 40) : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 180) : '';
    const category = typeof req.body?.category === 'string' ? req.body.category.trim().slice(0, 80) : 'General';
    const areaOrRef = typeof req.body?.areaOrRef === 'string' ? req.body.areaOrRef.trim().slice(0, 80) : 'Project-Wide';
    const metricOrImpact = typeof req.body?.metricOrImpact === 'string' ? req.body.metricOrImpact.trim().slice(0, 80) : 'Logged';
    const owner = typeof req.body?.owner === 'string' ? req.body.owner.trim().slice(0, 80) : 'PMO Team';
    const statusRaw = typeof req.body?.status === 'string' ? req.body.status.trim() : 'Open';

    if (!code || !title) {
      res.status(400).json({ error: 'Record code and description are required.' });
      return;
    }

    const created = addAgentWorkspaceRecord({
      agentId,
      code,
      title,
      category,
      areaOrRef,
      metricOrImpact,
      owner,
      status: statusRaw,
    });

    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'Governance Action',
      action: 'Add Agent Workspace Record',
      targetType: created.registerLabel,
      targetId: created.record.code,
      targetTitle: created.record.title,
      decision: created.record.status,
      details: `Logged manually in ${created.agentName}.`,
    });

    persistState();
    res.json({ record: created.record, state });
  });

  app.post('/api/reports/generate', async (req, res) => {
    try {
      const cadenceRaw = typeof req.body?.cadence === 'string' ? req.body.cadence.trim() : 'Daily';
      const validCadences: ReportCadence[] = ['Daily', 'Weekly', 'Monthly', 'Real-Time'];
      const cadence: ReportCadence = validCadences.includes(cadenceRaw as ReportCadence)
        ? (cadenceRaw as ReportCadence)
        : 'Daily';

      const newReport = await generateExecutiveReportCore(cadence);
      recordTransaction({
        actor: resolveRequestActor(req, 'PMO Executive'),
        actorType: 'User',
        category: 'AI Evaluation',
        action: 'Generate Executive Report',
        targetType: 'Executive Report',
        targetId: newReport.id,
        targetTitle: newReport.title,
        decision: newReport.headlineStatus,
        details: `${cadence} synthesis report generated from live governance & KB state.`,
      });
      persistState();
      res.json({ report: newReport, reports: state.reports });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Download any Executive / Site Progress Report as a branded PDF (supports ?encoding=base64 for iframe-safe Blob downloads)
  app.get('/api/reports/:id/pdf', async (req, res) => {
    try {
      const reportId = String(req.params.id || '').trim();
      const report = state.reports.find((r) => r.id === reportId);
      if (!report) {
        res.status(404).json({ error: `Report ${reportId} not found.` });
        return;
      }

      const batchMatch = report.title.match(/BATCH-\d+/i) || report.summary.match(/BATCH-\d+/i);
      const batchId = batchMatch?.[0];
      const matchedEvidence = batchId
        ? state.siteEvidence.filter((ev) => ev.ingestionBatchId === batchId)
        : /site|visual|progress|capture/i.test(`${report.reportType} ${report.title}`)
          ? state.siteEvidence.slice(0, 6)
          : [];

      const { buffer, fileName } = await buildExecutiveReportPdfBuffer({
        report,
        projectName: state.projectName,
        projectCode: state.projectCode,
        evidenceItems: matchedEvidence,
        batchId,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (String(req.query.encoding || '').toLowerCase() === 'base64') {
        res.json({
          fileName,
          mimeType: 'application/pdf',
          sizeBytes: buffer.length,
          base64: buffer.toString('base64'),
        });
        return;
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Upload & link local files (single or batch drag-and-drop / folder sync) directly to KB
  app.post('/api/kb/upload', async (req, res) => {
    try {
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 220) : '';
      const relativePath = typeof req.body?.relativePath === 'string' ? req.body.relativePath.trim().slice(0, 320) : '';
      const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
      const overrideFolder = typeof req.body?.folderNumber === 'string' ? req.body.folderNumber.trim() : '';
      const discipline = typeof req.body?.discipline === 'string' && req.body.discipline.trim() ? req.body.discipline.trim().slice(0, 80) : 'Multi-Discipline';
      const contractor = typeof req.body?.contractor === 'string' && req.body.contractor.trim() ? req.body.contractor.trim().slice(0, 100) : 'Project Team / Local Upload';
      const area = typeof req.body?.area === 'string' && req.body.area.trim() ? req.body.area.trim().slice(0, 100) : 'Project-Wide';
      const revision = typeof req.body?.revision === 'string' && req.body.revision.trim() ? req.body.revision.trim().slice(0, 40) : 'Local File';

      if (!fileName || !dataUrl) {
        res.status(400).json({ error: 'Local file name and content payload are required.' });
        return;
      }

      const parsed = parseBase64DataUrl(dataUrl);
      if (!parsed) {
        res.status(400).json({ error: 'Invalid base64 file payload.' });
        return;
      }

      const fileBuffer = Buffer.from(parsed.base64, 'base64');
      if (fileBuffer.length > 25 * 1024 * 1024) {
        res.status(400).json({ error: `${fileName} exceeds the 25 MB upload limit.` });
        return;
      }

      const mimeType =
        (typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()) ||
        parsed.mimeType ||
        'application/octet-stream';

      const contentHash = computeBufferSha256(fileBuffer);
      const allowDuplicate = req.body?.allowDuplicate === true;
      if (!allowDuplicate) {
        const existingDup = findExistingProjectDuplicateByHash(contentHash);
        if (existingDup) {
          const existingDoc = state.kbDocuments.find((d) => d.id === existingDup.kbRef) ?? state.kbDocuments[0];
          res.json({
            duplicate: true,
            existingDuplicate: existingDup,
            document: existingDoc,
            message: `Skipped duplicate file "${fileName}" — exact match already indexed as "${existingDup.title}" (${existingDup.kbRef}).`,
            state,
          });
          return;
        }
      }

      const fileId = `kbf_${Date.now()}_${Math.floor(Math.random() * 9000 + 1000)}`;
      saveMediaToDisk(fileId, { buffer: fileBuffer, mimeType, fileName });

      const isXerFile = isXerBufferOrFile(fileName, fileBuffer);
      const xerParsed = isXerFile ? parsePrimaveraXerBuffer(fileBuffer, fileName) : null;
      const folderMeta = classifyLocalFileToFolder(
        isXerFile && xerParsed?.isValidXer && !/\.xer$/i.test(fileName) ? `${fileName}.xer` : fileName,
        relativePath,
        mimeType,
        overrideFolder
      );
      const kbId = `KB-${folderMeta.number}-${Math.floor(1000 + Math.random() * 9000)}`;
      const cleanTitle =
        (xerParsed?.isValidXer && xerParsed.projectTitle) ||
        fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() ||
        fileName;

      let textPreview: string | undefined;
      let excerpt = `Linked local file "${fileName}" (${(fileBuffer.length / 1024).toFixed(1)} KB).`;
      let metadataSummary = `Linked local file (${mimeType}) · ${(fileBuffer.length / 1024).toFixed(1)} KB${relativePath ? ` · ${relativePath}` : ''}`;
      let classification = folderMeta.classification;
      let finalDiscipline = discipline;
      let finalRevision = revision;

      if (xerParsed) {
        textPreview = xerParsed.formattedReport.slice(0, 16000);
        excerpt = xerParsed.summaryExcerpt;
        metadataSummary = `${xerParsed.metadataSummary}${relativePath ? ` · ${relativePath}` : ''}`;
        if (xerParsed.isValidXer) {
          classification = 'Primavera P6 Schedule (.xer)';
          if (typeof req.body?.discipline !== 'string' || !req.body.discipline.trim()) {
            finalDiscipline = 'Planning & Project Controls';
          }
          if ((typeof req.body?.revision !== 'string' || !req.body.revision.trim()) && xerParsed.dataDate && xerParsed.dataDate !== 'Not specified') {
            finalRevision = `DD ${xerParsed.dataDate}`;
          }
        }
      } else if (isTextPreviewable(mimeType, fileName)) {
        const decoded = fileBuffer.toString('utf8').replace(/\0/g, '').trim();
        if (decoded) {
          textPreview = decoded.slice(0, 4000);
          excerpt = decoded.slice(0, 220).replace(/\s+/g, ' ');
        }
      }

      const newDoc: KBDocument = {
        id: kbId,
        folderNumber: folderMeta.number,
        folderName: folderMeta.name,
        title: cleanTitle,
        classification,
        metadataSummary,
        revision: finalRevision,
        discipline: finalDiscipline,
        contractor,
        area,
        date: todayDate(),
        status: 'Under Review',
        sourceChannel: relativePath ? 'Local Folder Link' : 'Drag & Drop Local File',
        inputCategory: folderMeta.inputCategory,
        linkedAgents: folderMeta.linkedAgents,
        excerpt,
        fileUrl: `/api/media/${fileId}`,
        fileName,
        fileSizeBytes: fileBuffer.length,
        fileMimeType: mimeType,
        localRelativePath: relativePath || fileName,
        textPreview,
        contentHash,
      };

      state.kbDocuments.unshift(newDoc);

      const catObj = state.inputCategories.find((c) => c.code === folderMeta.inputCategory);
      if (catObj) {
        catObj.dailyCount += 1;
        catObj.totalCount += 1;
        catObj.lastReceived = nowTimestamp();
      }

      let emailDispatch: ProgressEmailDispatchResult | undefined;
      if (folderMeta.inputCategory === 'A') {
        emailDispatch = await dispatchSiteProgressEmailIfNeeded({
          dedupeKeys: [`kb:${newDoc.id}`],
          kbDoc: newDoc,
          sourceLabel: newDoc.sourceChannel,
          summaryTitle: newDoc.title,
          summaryText: newDoc.excerpt,
          area: newDoc.area,
          contractor: newDoc.contractor,
        });
      }

      recordTransaction({
        actor: resolveRequestActor(req, 'Document Controller'),
        actorType: 'User',
        category: 'Document Upload',
        action: 'Upload Knowledge Base File',
        targetType: 'KB Document',
        targetId: newDoc.id,
        targetTitle: newDoc.title,
        decision: newDoc.status,
        details: `Uploaded "${fileName}" to Folder ${newDoc.folderNumber} (${newDoc.folderName}).`,
      });

      persistState();
      const hasDesignDocs = state.kbDocuments.some((d) => d.folderNumber === '02' || d.folderNumber === '03');
      const hasScheduleDocs = state.kbDocuments.some(
        (d) => d.folderNumber === '08' || Boolean(d.fileName && /\.xer$/i.test(d.fileName))
      );
      res.json({ document: newDoc, emailDispatch, zoningReady: hasDesignDocs && hasScheduleDocs, state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Link or replace a local file on an existing Knowledge Base document record
  app.post('/api/kb/:docId/attach', (req, res) => {
    try {
      const docId = String(req.params.docId || '').trim();
      const doc = state.kbDocuments.find((d) => d.id === docId);
      if (!doc) {
        res.status(404).json({ error: 'Knowledge Base record not found.' });
        return;
      }

      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim().slice(0, 220) : '';
      const relativePath = typeof req.body?.relativePath === 'string' ? req.body.relativePath.trim().slice(0, 320) : '';
      const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';

      if (!fileName || !dataUrl) {
        res.status(400).json({ error: 'Local file name and content payload are required.' });
        return;
      }

      const parsed = parseBase64DataUrl(dataUrl);
      if (!parsed) {
        res.status(400).json({ error: 'Invalid base64 file payload.' });
        return;
      }

      const fileBuffer = Buffer.from(parsed.base64, 'base64');
      if (fileBuffer.length > 25 * 1024 * 1024) {
        res.status(400).json({ error: `${fileName} exceeds the 25 MB upload limit.` });
        return;
      }

      const mimeType =
        (typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()) ||
        parsed.mimeType ||
        'application/octet-stream';

      const fileId = `kbf_${Date.now()}_${Math.floor(Math.random() * 9000 + 1000)}`;
      saveMediaToDisk(fileId, { buffer: fileBuffer, mimeType, fileName });

      doc.fileUrl = `/api/media/${fileId}`;
      doc.fileName = fileName;
      doc.fileSizeBytes = fileBuffer.length;
      doc.fileMimeType = mimeType;
      doc.localRelativePath = relativePath || fileName;
      doc.contentHash = computeBufferSha256(fileBuffer);
      doc.metadataSummary = `Linked local file: ${fileName} (${(fileBuffer.length / 1024).toFixed(1)} KB)`;

      if (isXerBufferOrFile(fileName, fileBuffer)) {
        const xerParsed = parsePrimaveraXerBuffer(fileBuffer, fileName);
        doc.textPreview = xerParsed.formattedReport.slice(0, 16000);
        doc.metadataSummary = `${xerParsed.metadataSummary}${relativePath ? ` · ${relativePath}` : ''}`;
        if (xerParsed.isValidXer) {
          doc.excerpt = xerParsed.summaryExcerpt;
          doc.classification = 'Primavera P6 Schedule (.xer)';
          if (xerParsed.dataDate && xerParsed.dataDate !== 'Not specified') {
            doc.revision = `DD ${xerParsed.dataDate}`;
          }
        }
      } else if (isTextPreviewable(mimeType, fileName)) {
        const decoded = fileBuffer.toString('utf8').replace(/\0/g, '').trim();
        if (decoded) {
          doc.textPreview = decoded.slice(0, 4000);
        }
      } else {
        doc.textPreview = undefined;
      }

      recordTransaction({
        actor: resolveRequestActor(req, 'Document Controller'),
        actorType: 'User',
        category: 'Document Upload',
        action: 'Attach File to KB Document',
        targetType: 'KB Document',
        targetId: doc.id,
        targetTitle: doc.title,
        decision: doc.status,
        details: `Linked local file "${fileName}" in Folder ${doc.folderNumber}.`,
      });

      persistState();
      res.json({ document: doc, state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  // Explicit KB Document Approval / Rejection / Status Update (logged immutably to Configuration Agent ledger)
  app.patch('/api/kb/:docId/status', (req, res) => {
    const docId = String(req.params.docId || '').trim();
    const doc = state.kbDocuments.find((d) => d.id === docId);
    if (!doc) {
      res.status(404).json({ error: 'Knowledge Base document not found.' });
      return;
    }

    const rawStatus = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
    const allowedStatuses: KBDocument['status'][] = [
      'Approved',
      'Rejected',
      'Under Review',
      'Flagged',
      'Issued',
      'Open',
    ];
    if (!allowedStatuses.includes(rawStatus as KBDocument['status'])) {
      res.status(400).json({ error: 'Valid document status (Approved, Rejected, Under Review, Flagged, Issued, Open) is required.' });
      return;
    }

    const actor = resolveRequestActor(req, 'PMO Reviewer');
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 260) : '';
    const ts = nowTimestamp();
    const nextStatus = rawStatus as KBDocument['status'];
    doc.status = nextStatus;

    if (nextStatus === 'Approved') {
      doc.approvedBy = actor;
      doc.approvedAt = ts;
      doc.rejectedBy = undefined;
      doc.rejectedAt = undefined;
    } else if (nextStatus === 'Rejected') {
      doc.rejectedBy = actor;
      doc.rejectedAt = ts;
      doc.approvedBy = undefined;
      doc.approvedAt = undefined;
    }
    if (note) {
      doc.reviewNote = note;
    }

    const txnCategory: TransactionCategory =
      nextStatus === 'Approved' ? 'Approval' : nextStatus === 'Rejected' ? 'Rejection' : 'Governance Action';
    const txn = recordTransaction({
      actor,
      actorType: 'User',
      category: txnCategory,
      action:
        nextStatus === 'Approved'
          ? 'Approve KB Document'
          : nextStatus === 'Rejected'
            ? 'Reject KB Document'
            : `Set KB Status to ${nextStatus}`,
      targetType: 'KB Document',
      targetId: doc.id,
      targetTitle: doc.title,
      decision: nextStatus,
      details: `Folder ${doc.folderNumber} (${doc.folderName}) · ${nextStatus} by ${actor}${note ? ` — "${note}"` : ''}.`,
    });

    persistState();
    res.json({ document: doc, transaction: txn, state });
  });

  // =========================================================================
  // LOCAL LINKED KB FOLDER MIRROR & FULL 22-FOLDER ZIP EXPORT
  // =========================================================================
  app.get('/api/kb/mirror/status', (_req, res) => {
    try {
      res.json(getLocalKbMirrorStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to read local KB mirror status.' });
    }
  });

  app.patch('/api/kb/mirror/settings', (req, res) => {
    try {
      const settings = ensureLocalKbMirrorSettings();
      if (typeof req.body?.serverMirrorEnabled === 'boolean') {
        settings.serverMirrorEnabled = req.body.serverMirrorEnabled;
      }
      if (typeof req.body?.folderSubpath === 'string') {
        settings.folderSubpath = sanitizeMirrorSubpath(
          req.body.folderSubpath,
          state.projectCode || 'PMO-Project-KB'
        );
      }
      if (typeof req.body?.includeCompanionNotes === 'boolean') {
        settings.includeCompanionNotes = req.body.includeCompanionNotes;
      }
      if (typeof req.body?.skipDuplicates === 'boolean') {
        settings.skipDuplicates = req.body.skipDuplicates;
      }

      let syncOutcome: { writtenCount: number; docCount: number; binaryCount: number } | null = null;
      if (settings.serverMirrorEnabled) {
        const resSync = runServerLocalKbMirrorNow();
        syncOutcome = {
          writtenCount: resSync.writtenCount,
          docCount: resSync.docCount,
          binaryCount: resSync.binaryCount,
        };
      } else {
        persistState({ skipMirror: true });
      }

      recordTransaction({
        actor: resolveRequestActor(req),
        actorType: 'User',
        category: 'KB Mirror Sync',
        action: settings.serverMirrorEnabled ? 'Enabled Server Local KB Mirror' : 'Updated Server Local KB Mirror Settings',
        targetType: 'Local KB Mirror',
        targetId: settings.folderSubpath,
        targetTitle: `22-Folder Mirror (${settings.folderSubpath})`,
        decision: settings.serverMirrorEnabled ? 'Auto-Mirror Active' : 'Auto-Mirror Paused',
        details: syncOutcome
          ? `Synced ${syncOutcome.docCount} KB records (${syncOutcome.binaryCount} binary files) into ${settings.folderSubpath}.`
          : `Subfolder: ${settings.folderSubpath} · Companion notes: ${settings.includeCompanionNotes}.`,
      });
      persistState({ skipMirror: true });
      res.json({
        status: getLocalKbMirrorStatus(),
        syncOutcome,
        state,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update local KB mirror settings.' });
    }
  });

  app.post('/api/kb/mirror/sync', (req, res) => {
    try {
      const outcome = runServerLocalKbMirrorNow();
      recordTransaction({
        actor: resolveRequestActor(req),
        actorType: 'User',
        category: 'KB Mirror Sync',
        action: 'Ran Full 22-Folder Local KB Mirror Sync',
        targetType: 'Local KB Mirror',
        targetId: outcome.status.settings.folderSubpath,
        targetTitle: `22-Folder Mirror (${outcome.status.settings.folderSubpath})`,
        decision: 'Synced',
        details: `Mirrored ${outcome.docCount} KB records and ${outcome.binaryCount} original files (${outcome.writtenCount} file(s) written/updated).`,
      });
      persistState({ skipMirror: true });
      res.json({
        status: outcome.status,
        writtenCount: outcome.writtenCount,
        docCount: outcome.docCount,
        binaryCount: outcome.binaryCount,
        state,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Local KB mirror sync failed.' });
    }
  });

  app.get('/api/kb/export-zip', (req, res) => {
    try {
      const settings = ensureLocalKbMirrorSettings();
      const includeCompanionNotes =
        req.query?.notes === '0' ? false : settings.includeCompanionNotes;
      const skipDuplicates =
        req.query?.duplicates === '1' ? false : settings.skipDuplicates;
      const archive = buildKbZipBuffer({
        state,
        includeCompanionNotes,
        skipDuplicates,
        getMedia: getMediaFromStoreOrDisk,
        nowTimestamp,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${archive.fileName}"`);
      res.setHeader('Content-Length', String(archive.buffer.length));
      res.send(archive.buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build Local KB ZIP archive.' });
    }
  });

  // Configuration Agent Immutable Transaction Audit Log query endpoint
  app.get('/api/transactions', (req, res) => {
    const allTxns = Array.isArray(state.transactionLog) ? state.transactionLog : [];
    const category = typeof req.query?.category === 'string' ? req.query.category.trim().toLowerCase() : '';
    const actor = typeof req.query?.actor === 'string' ? req.query.actor.trim().toLowerCase() : '';
    const decision = typeof req.query?.decision === 'string' ? req.query.decision.trim().toLowerCase() : '';
    const search = typeof req.query?.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const limit = Math.min(300, Math.max(1, Number(req.query?.limit || 120) || 120));

    const filtered = allTxns
      .filter((t) => {
        if (category && category !== 'all' && t.category.toLowerCase() !== category) return false;
        if (actor && !t.actor.toLowerCase().includes(actor)) return false;
        if (decision && !(t.decision || '').toLowerCase().includes(decision)) return false;
        if (search) {
          const hay = `${t.id} ${t.actor} ${t.category} ${t.action} ${t.targetType} ${t.targetId} ${t.targetTitle} ${t.decision || ''} ${t.details}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .slice(0, limit);

    res.json({
      transactions: filtered,
      total: allTxns.length,
    });
  });

  // Query active project schedule (parsed from Folder 08 Primavera P6 .xer or baseline fallback)
  app.get('/api/schedule/active', (req, res) => {
    try {
      const requestedDocId = typeof req.query?.kbDocId === 'string' ? req.query.kbDocId.trim() : '';
      const view = typeof req.query?.view === 'string' ? req.query.view.trim() : 'all';
      const wbsId = typeof req.query?.wbsId === 'string' ? req.query.wbsId.trim() : '';
      const statusFilter = typeof req.query?.status === 'string' ? req.query.status.trim() : 'ALL';
      const search = typeof req.query?.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const sort = typeof req.query?.sort === 'string' ? req.query.sort.trim() : 'start';
      const pageRaw = Number(req.query?.page || 1);
      const limitRaw = Number(req.query?.limit || 100);
      const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
      const limit = Number.isFinite(limitRaw) && limitRaw >= 1 ? Math.min(250, Math.floor(limitRaw)) : 100;

      const scheduleDocs = state.kbDocuments.filter(
        (d) =>
          d.folderNumber === '08' ||
          d.classification === 'Primavera P6 Schedule (.xer)' ||
          (d.fileName && /\.xer$/i.test(d.fileName))
      );

      const docHasBinaryXer = new Map<string, boolean>();
      for (const d of scheduleDocs) {
        docHasBinaryXer.set(d.id, Boolean(d.fileUrl && d.fileUrl.startsWith('/api/media/') && getParsedXerForDoc(d)));
      }

      const defaultActiveDoc =
        scheduleDocs.find((d) => d.baseCaseStatus === 'Active Base Case' && docHasBinaryXer.get(d.id)) ||
        scheduleDocs.find((d) => docHasBinaryXer.get(d.id)) ||
        scheduleDocs.find((d) => d.baseCaseStatus === 'Active Base Case') ||
        scheduleDocs[0] ||
        null;

      const selectedDoc =
        (requestedDocId ? scheduleDocs.find((d) => d.id === requestedDocId) : null) || defaultActiveDoc;

      const availableScheduleDocs = scheduleDocs.map((d) => ({
        id: d.id,
        title: d.title,
        fileName: d.fileName,
        revision: d.revision,
        date: d.date,
        status: d.status,
        baseCaseStatus: d.baseCaseStatus,
        hasBinaryXer: docHasBinaryXer.get(d.id) || false,
        isActive: defaultActiveDoc?.id === d.id,
      }));

      const scheduleBaseline = state.baselines.find((b) => b.domain === 'Schedule Baseline') ?? null;

      if (!selectedDoc) {
        res.json({
          availableScheduleDocs,
          activeDoc: null,
          hasParsedXer: false,
          summary: null,
          wbsNodes: [],
          timelineBounds: { minDate: '', maxDate: '' },
          scheduleBaseline,
          activities: { items: [], totalMatched: 0, page: 1, limit, totalPages: 1 },
        });
        return;
      }

      const detailed = getParsedXerForDoc(selectedDoc);
      if (!detailed) {
        res.json({
          availableScheduleDocs,
          activeDoc: {
            id: selectedDoc.id,
            title: selectedDoc.title,
            fileName: selectedDoc.fileName,
            fileUrl: selectedDoc.fileUrl,
            revision: selectedDoc.revision,
            date: selectedDoc.date,
            status: selectedDoc.status,
            contractor: selectedDoc.contractor,
            sourceChannel: selectedDoc.sourceChannel,
            baseCaseStatus: selectedDoc.baseCaseStatus,
            excerpt: selectedDoc.excerpt,
            metadataSummary: selectedDoc.metadataSummary,
            textPreview: selectedDoc.textPreview,
          },
          hasParsedXer: false,
          summary: null,
          wbsNodes: [],
          timelineBounds: { minDate: '', maxDate: '' },
          scheduleBaseline,
          activities: { items: [], totalMatched: 0, page: 1, limit, totalPages: 1 },
        });
        return;
      }

      // Compute WBS subtree if filtering by wbsId
      let allowedWbsIds: Set<string> | null = null;
      if (wbsId) {
        allowedWbsIds = new Set<string>([wbsId]);
        let added = true;
        while (added) {
          added = false;
          for (const node of detailed.wbsNodes) {
            if (node.parentWbsId && allowedWbsIds.has(node.parentWbsId) && !allowedWbsIds.has(node.wbsId)) {
              allowedWbsIds.add(node.wbsId);
              added = true;
            }
          }
        }
      }

      let filtered = detailed.activities.filter((act) => {
        if (allowedWbsIds && !allowedWbsIds.has(act.wbsId)) return false;
        if (view === 'critical' && !act.isCritical) return false;
        if (view === 'milestones' && !act.isMilestone) return false;
        if (statusFilter !== 'ALL' && act.status !== statusFilter) return false;
        if (search) {
          const hay = `${act.code} ${act.name} ${act.wbsName}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });

      filtered = [...filtered].sort((a, b) => {
        if (sort === 'float') {
          const fa = a.totalFloatDays ?? 999999;
          const fb = b.totalFloatDays ?? 999999;
          return fa - fb || (a.startDate || '9999').localeCompare(b.startDate || '9999');
        }
        if (sort === 'duration') {
          return b.origDurationDays - a.origDurationDays || a.code.localeCompare(b.code);
        }
        if (sort === 'code') {
          return a.code.localeCompare(b.code);
        }
        // default: start date then float then code
        return (
          (a.startDate || '9999').localeCompare(b.startDate || '9999') ||
          (a.totalFloatDays ?? 999999) - (b.totalFloatDays ?? 999999) ||
          a.code.localeCompare(b.code)
        );
      });

      const totalMatched = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalMatched / limit));
      const safePage = Math.min(page, totalPages);
      const startIdx = (safePage - 1) * limit;
      const items = filtered.slice(startIdx, startIdx + limit);

      res.json({
        availableScheduleDocs,
        activeDoc: {
          id: selectedDoc.id,
          title: selectedDoc.title,
          fileName: selectedDoc.fileName,
          fileUrl: selectedDoc.fileUrl,
          revision: selectedDoc.revision,
          date: selectedDoc.date,
          status: selectedDoc.status,
          contractor: selectedDoc.contractor,
          sourceChannel: selectedDoc.sourceChannel,
          baseCaseStatus: selectedDoc.baseCaseStatus,
          excerpt: selectedDoc.excerpt,
          metadataSummary: selectedDoc.metadataSummary,
        },
        hasParsedXer: true,
        summary: detailed.summary,
        wbsNodes: detailed.wbsNodes,
        timelineBounds: detailed.timelineBounds,
        scheduleBaseline,
        activities: {
          items,
          totalMatched,
          page: safePage,
          limit,
          totalPages,
        },
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  app.post('/api/schedule/set-active', (req, res) => {
    try {
      const kbDocId = typeof req.body?.kbDocId === 'string' ? req.body.kbDocId.trim() : '';
      const target = state.kbDocuments.find((d) => d.id === kbDocId);
      if (!target) {
        res.status(404).json({ error: 'Schedule document not found in Knowledge Base.' });
        return;
      }

      for (const doc of state.kbDocuments) {
        if (
          doc.folderNumber === '08' ||
          doc.classification === 'Primavera P6 Schedule (.xer)' ||
          (doc.fileName && /\.xer$/i.test(doc.fileName))
        ) {
          doc.baseCaseStatus = doc.id === target.id ? 'Active Base Case' : 'Indexed Archive';
        }
      }
      persistState();
      res.json({ activeDocId: target.id, state });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 2000) : '';
      const agentId = typeof req.body?.agentId === 'string' ? req.body.agentId.trim() : '';
      const rawHistory: unknown[] = Array.isArray(req.body?.history) ? req.body.history : [];

      if (!message) {
        res.status(400).json({ error: 'Chat message cannot be empty.' });
        return;
      }

      const ai = getGeminiClient();
      const selectedAgent =
        state.agents.find((a) => a.id === agentId) ??
        state.agents.find((a) => a.id === 'agt-director') ??
        state.agents[0];
      const workspace = state.agentWorkspaces.find((w) => w.agentId === selectedAgent?.id);

      const baselinesContext = state.baselines
        .map((b) => `- ${b.domain}: Baseline=${b.baselineValue} | Actual=${b.currentActual} | Variance=${b.varianceText} [${b.status}]`)
        .join('\n');

      const tasksContext = state.tasks
        .slice(0, 12)
        .map((t) => `- [${t.id}] (${t.status}, ${t.priority}) ${t.title} — Assigned: ${t.assignedTo}, Due: ${t.dueDate}`)
        .join('\n');

      const alertsContext = state.notifications
        .slice(0, 8)
        .map((n) => `- [${n.id}] (${n.severity}) ${n.subject}: ${n.summary}`)
        .join('\n');

      const clarificationsContext = state.clarifications
        .slice(0, 8)
        .map((c) => `- [${c.refCode}] (${c.status}) To: ${c.targetParty} | Clause: ${c.contractClauseRef} | ${c.question}`)
        .join('\n');

      const chatZoneCtx = buildZoneCrossCheckContext({});

      const registerUpdatesContext = state.registerUpdates
        .slice(0, 15)
        .map(
          (r) =>
            `- [${r.recordCode}] ${r.registerName}: ${r.changeSummary} | Impact: ${r.impactQuantification} [${r.approvalState}${r.reviewedBy ? ` by ${r.reviewedBy} at ${r.reviewedAt || ''}` : ''}${r.reviewNote ? ` · Note: ${r.reviewNote}` : ''}]`
        )
        .join('\n');

      const kbContext = state.kbDocuments
        .filter((d) => !d.isDuplicate && d.status !== 'Duplicate')
        .slice(0, 28)
        .map((d) => {
          const fileNote = d.fileName ? ` | Local File: ${d.fileName}` : '';
          const reviewInfo = d.approvedBy
            ? ` | Approved by ${d.approvedBy} at ${d.approvedAt || d.date}`
            : d.rejectedBy
              ? ` | Rejected by ${d.rejectedBy} at ${d.rejectedAt || d.date}`
              : '';
          const reviewNote = d.reviewNote ? ` | Review Note: ${d.reviewNote}` : '';
          const previewNote = d.textPreview ? ` | Content Snippet: ${d.textPreview.slice(0, 220).replace(/\s+/g, ' ')}` : '';
          return `- [${d.id}] Folder ${d.folderNumber} ${d.folderName} | ${d.title} (${d.status}, ${d.discipline}, ${d.contractor}, ${d.area})${fileNote}${reviewInfo}${reviewNote} | Summary: ${d.excerpt}${previewNote}`;
        })
        .join('\n');

      const siteProgressContext = state.siteEvidence
        .slice(0, 10)
        .map((ev) => {
          const matCount = ev.materialTakeoff?.recognizedMaterials.length || 0;
          const boqNote = ev.materialTakeoff ? ` | BOQ: ${ev.materialTakeoff.boqComparisonStatus}` : '';
          return `- [${ev.kbRef}] ${ev.title} (${ev.area} · ${ev.contractor}) | Captured: ${ev.capturedAt} | Control: ${ev.controlStatus || ev.crossCheck?.controlStatus || 'Pending'}${boqNote}${matCount ? ` | Materials: ${matCount}` : ''}${ev.progressReportedAt ? ` | Reported: ${ev.progressReportedAt}` : ''}`;
        })
        .join('\n') || 'No site captures logged yet.';

      const recentTxnContext = (state.transactionLog || [])
        .slice(0, 30)
        .map(
          (t) =>
            `- [${t.id}] ${t.timestamp} | Actor: ${t.actor} (${t.actorType}) | ${t.category} | ${t.action} on ${t.targetType} ${t.targetId} ("${t.targetTitle}")${t.decision ? ` -> ${t.decision}` : ''} | ${t.details}`
        )
        .join('\n') || 'No transactions recorded yet.';

      const workspaceContext = workspace
        ? workspace.records
            .map((r) => `- [${r.code}] (${r.status}) ${r.title} | Category: ${r.category} | Area: ${r.areaOrRef} | Impact: ${r.metricOrImpact} | Owner: ${r.owner} | Date: ${r.date}`)
            .join('\n')
        : 'No dedicated register records.';

      const otherWorkspacesContext = state.agentWorkspaces
        .filter((w) => w.agentId !== selectedAgent.id)
        .map((w) => {
          const agtName = state.agents.find((a) => a.id === w.agentId)?.name ?? w.agentId;
          const topRows = w.records
            .slice(0, 3)
            .map((r) => `${r.code} (${r.status}): ${r.title}`)
            .join('; ');
          return `- ${agtName} [${w.agentId}] (${w.registerLabel}, ${w.records.length} rows): ${topRows}`;
        })
        .join('\n');

      const contactsContext =
        getAuthorizedContacts().length > 0
          ? getAuthorizedContacts()
              .map((c) => `- ${c.name} (${c.role}) <${c.email}>`)
              .join('\n')
          : 'No contacts configured (email dispatch disabled until contacts are added).';

      const outOfControlItems = state.siteEvidence.filter((e) => e.controlStatus === 'Out of Control');
      const watchItems = state.siteEvidence.filter((e) => e.controlStatus === 'Watch / Minor Variance');
      const projectControlPosture =
        outOfControlItems.length > 0
          ? `Out of Control (${outOfControlItems.length} capture(s) flagged: ${outOfControlItems.map((e) => e.kbRef).join(', ')})`
          : watchItems.length > 0
            ? `Watch / Minor Variance (${watchItems.length} capture(s) under watch)`
            : 'Under Control';

      const systemInstruction = `You are ${selectedAgent.name} (agentId: "${selectedAgent.id}", ${selectedAgent.layer}) operating inside the PMO-Digital Twin Governance Platform for "${state.projectName}" (${state.projectCode}).
Your role summary: ${selectedAgent.roleSummary}
Your monitored areas: ${selectedAgent.monitors.join(', ')}
Your current autonomy mode: ${selectedAgent.autonomyMode}
Current application local date & time: ${nowTimestamp()} (${getActiveTimeZone()}, ${getTimeZoneShortLabel(new Date())})

CRITICAL ACTION & INTEGRITY RULES:
1. You have REAL persistent tool functions to write directly into your Agent Workspace Register, other agents' workspaces, PMO Control Hub tasks, alerts, clarifications, executive reports, and the Knowledge Base, PLUS "query_transaction_audit_log" to inspect the Configuration Agent Transaction Audit Log.
2. ALWAYS refer to the Project Knowledge Base below (including BOQ Folder 07 availability: ${chatZoneCtx.hasBoq ? 'Available' : 'Missing'}, Approved Material List Folder 16 availability: ${chatZoneCtx.hasApprovedMaterials ? 'Available' : 'Missing'}) and Project Control Posture (${projectControlPosture}).
3. Whenever asked WHO approved or rejected an item, WHEN it was approved or rejected, WHO uploaded a file, or WHEN site progress was collected: consult the TRANSACTION AUDIT LOG, KB Document approval/rejection metadata, Register approval metadata, and/or invoke "query_transaction_audit_log" to give exact actor names, timestamps, and target IDs.
4. Whenever the user asks you to add, log, record, register, escalate, update, close, resolve, create a task, issue an RFI/clarification, dispatch an alert, file a KB record/minutes, generate a report, or change autonomy mode: you MUST invoke the corresponding tool function FIRST before answering!
5. NEVER claim or confirm that a risk, safety log, NCR, schedule slip, cost item, task, clarification, or KB document was added/updated/closed unless the tool call actually executed and returned success: true. Cite the exact code/ID returned by the tool!
6. EMAIL POLICY: Outbound emails via send_pmo_email are strictly restricted to contacts listed in the Authorized Contacts Directory below. Never attempt to send emails to any address outside this list.
7. When answering read-only questions, rely ONLY on the live project state provided below or returned by query_transaction_audit_log. Never invent IDs, timestamps, or actor names.

OVERALL PROJECT CONTROL & KB READINESS:
- Control Posture: ${projectControlPosture}
- Project BOQ (KB Folder 07): ${chatZoneCtx.hasBoq ? `Available (${chatZoneCtx.boqDocs.map((d) => d.id).join(', ')})` : 'Not available in KB (BOQ comparisons reported as N/A)'}
- Approved Material List (KB Folder 16): ${chatZoneCtx.hasApprovedMaterials ? `Available (${chatZoneCtx.approvedMaterialDocs.map((d) => d.id).join(', ')})` : 'Not available in KB (Material spec comparisons reported as N/A)'}

AUTHORIZED CONTACTS DIRECTORY:
${contactsContext}

LIVE 7 PROJECT BASELINES:
${baselinesContext}

${selectedAgent.name.toUpperCase()} DEDICATED WORKSPACE (${workspace?.registerLabel ?? 'Register'} — ${workspace?.records.length ?? 0} records):
${workspaceContext}

OTHER ${Math.max(0, state.agentWorkspaces.length - 1)} AGENT WORKSPACES (Cross-Functional Snapshot):
${otherWorkspacesContext}

SITE PROGRESS & MATERIAL RECOGNITION HISTORY:
${siteProgressContext}

CONFIGURATION AGENT TRANSACTION AUDIT LOG (Latest ${Math.min(30, (state.transactionLog || []).length)} of ${(state.transactionLog || []).length}):
${recentTxnContext}

RECENT PMO CONTROL TASKS:
${tasksContext}

ACTIVE ALERTS:
${alertsContext}

CLARIFICATIONS & RFIs:
${clarificationsContext}

GOVERNANCE REGISTER UPDATES (with Approval/Rejection Attribution):
${registerUpdatesContext}

KNOWLEDGE BASE & APPROVAL ATTRIBUTION:
${kbContext}`;

      const sanitizedHistory: { role: 'user' | 'model'; text: string }[] = rawHistory
        .filter(
          (item: unknown): item is { role: 'user' | 'model'; text: string } =>
            typeof item === 'object' &&
            item !== null &&
            ((item as { role?: unknown }).role === 'user' || (item as { role?: unknown }).role === 'model') &&
            typeof (item as { text?: unknown }).text === 'string' &&
            (item as { text: string }).text.trim().length > 0
        )
        .slice(-12);

      const loopContents: Content[] = [
        ...sanitizedHistory.map((m) => ({
          role: m.role,
          parts: [{ text: m.text.slice(0, 2000) }],
        })),
        {
          role: 'user',
          parts: [{ text: message }],
        },
      ];

      const executedActions: ChatExecutedAction[] = [];
      let mutated = false;
      let finalReply = '';
      const chatActor = resolveRequestActor(req, 'PMO Chatbot User');

      for (let turn = 0; turn < 4; turn++) {
        const response = await generateContentWithRetry(ai, {
          contents: loopContents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: CHAT_TOOLS }],
          },
        });

        const functionCalls = response.functionCalls;
        if (functionCalls && functionCalls.length > 0) {
          const previousContent = response.candidates?.[0]?.content;
          if (previousContent) {
            loopContents.push(previousContent);
          }

          const functionResponseParts: Part[] = [];
          for (const fc of functionCalls) {
            const toolName = fc.name ?? '';
            const toolArgs = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, unknown>;
            try {
              const { result, action, didMutate } = await executeChatTool(
                toolName,
                toolArgs,
                selectedAgent.id,
                chatActor
              );
              executedActions.push(action);
              if (didMutate !== false) {
                mutated = true;
              }
              functionResponseParts.push({
                functionResponse: {
                  id: fc.id,
                  name: toolName,
                  response: result,
                },
              });
            } catch (toolErr) {
              functionResponseParts.push({
                functionResponse: {
                  id: fc.id,
                  name: toolName,
                  response: {
                    success: false,
                    error: toolErr instanceof Error ? toolErr.message : String(toolErr),
                  },
                },
              });
            }
          }

          loopContents.push({
            role: 'user',
            parts: functionResponseParts,
          });
          continue;
        }

        finalReply = (response.text ?? '').trim();
        break;
      }

      if (!finalReply && executedActions.length > 0) {
        finalReply = executedActions.map((a) => `Completed: ${a.summary}.`).join('\n');
      }

      if (!finalReply) {
        throw new Error('Model returned an empty response. Please retry.');
      }

      if (mutated) {
        persistState();
      }

      res.json({
        reply: finalReply,
        agentId: selectedAgent.id,
        agentName: selectedAgent.name,
        timestamp: nowTimestamp(),
        executedActions,
        state: mutated ? state : undefined,
      });
    } catch (err) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
    }
  });

  app.patch('/api/project', (req, res) => {
    const projectName = typeof req.body?.projectName === 'string' ? req.body.projectName.trim().slice(0, 140) : '';
    const projectCode = typeof req.body?.projectCode === 'string' ? req.body.projectCode.trim().slice(0, 40) : '';

    if (!projectName) {
      res.status(400).json({ error: 'Project name is required.' });
      return;
    }

    state.projectName = projectName;
    if (projectCode) {
      state.projectCode = projectCode;
    }

    recordTransaction({
      actor: resolveRequestActor(req),
      actorType: 'User',
      category: 'Project Config',
      action: 'Update Project Identity',
      targetType: 'Project',
      targetId: state.projectId || 'prj-default',
      targetTitle: `${state.projectName} (${state.projectCode})`,
      details: 'Updated active project display name/code.',
    });
    persistState();
    res.json({
      projectName: state.projectName,
      projectCode: state.projectCode,
      state,
    });
  });

  app.patch('/api/settings/timezone', (req, res) => {
    const rawTimeZone = typeof req.body?.timeZone === 'string' ? req.body.timeZone.trim() : '';
    const requestedMode = req.body?.mode === 'manual' ? 'manual' : 'auto';
    const silent = req.body?.silent === true;

    if (!isValidIanaTimeZone(rawTimeZone)) {
      res.status(400).json({ error: 'Valid IANA timezone identifier is required (e.g. Asia/Dubai, Europe/London, America/New_York).' });
      return;
    }

    const prevTimeZone = state.timeZone || SERVER_DEFAULT_TIMEZONE;
    const prevMode = state.timeZoneMode || 'auto';
    const changed = prevTimeZone !== rawTimeZone || prevMode !== requestedMode;

    state.timeZone = rawTimeZone;
    state.timeZoneMode = requestedMode;
    setActiveTimeZoneCache(rawTimeZone);

    if (changed && !silent) {
      recordTransaction({
        actor: resolveRequestActor(req),
        actorType: 'User',
        category: 'Project Config',
        action: 'Update Application Timezone',
        targetType: 'Project',
        targetId: state.projectId || 'prj-default',
        targetTitle: `${state.projectName} (${state.projectCode})`,
        decision: `${rawTimeZone} (${requestedMode})`,
        details: `Updated application time setting from ${prevTimeZone} (${prevMode}) to ${rawTimeZone} (${requestedMode}).`,
      });
    }

    if (changed) {
      persistState();
    }

    res.json({
      timeZone: state.timeZone,
      timeZoneMode: state.timeZoneMode,
      shortLabel: getTimeZoneShortLabel(new Date(), state.timeZone),
      currentTime: nowTimestamp(),
      todayDate: todayDate(),
      state,
    });
  });

  app.patch('/api/actions/:type/:id', (req, res) => {
    const type = req.params.type;
    const id = req.params.id;
    const actor = resolveRequestActor(req, 'PMO Reviewer');

    if (type === 'task') {
      const task = state.tasks.find((t) => t.id === id);
      if (!task) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }
      const nextStatus = req.body?.status;
      if (nextStatus === 'Open' || nextStatus === 'In Progress' || nextStatus === 'Resolved') {
        task.status = nextStatus;
      } else {
        task.status = task.status === 'Resolved' ? 'Open' : 'Resolved';
      }
      recordTransaction({
        actor,
        actorType: 'User',
        category: 'Governance Action',
        action: 'Update PMO Task Status',
        targetType: 'PMO Task',
        targetId: task.id,
        targetTitle: task.title,
        decision: task.status,
        details: `Assigned to ${task.assignedTo} -> ${task.status}.`,
      });
      persistState();
      res.json({ task, state });
      return;
    }

    if (type === 'notification') {
      const notif = state.notifications.find((n) => n.id === id);
      if (!notif) {
        res.status(404).json({ error: 'Notification not found.' });
        return;
      }
      notif.acknowledged = typeof req.body?.acknowledged === 'boolean' ? req.body.acknowledged : !notif.acknowledged;
      recordTransaction({
        actor,
        actorType: 'User',
        category: 'Governance Action',
        action: notif.acknowledged ? 'Acknowledge Alert' : 'Reopen Alert',
        targetType: 'Alert',
        targetId: notif.id,
        targetTitle: notif.subject,
        decision: notif.acknowledged ? 'Acknowledged' : 'Open',
        details: `Severity: ${notif.severity}.`,
      });
      persistState();
      res.json({ notification: notif, state });
      return;
    }

    if (type === 'clarification') {
      const clar = state.clarifications.find((c) => c.id === id);
      if (!clar) {
        res.status(404).json({ error: 'Clarification not found.' });
        return;
      }
      const nextStatus = req.body?.status;
      if (nextStatus === 'Sent' || nextStatus === 'Response Received' || nextStatus === 'Overdue') {
        clar.status = nextStatus;
      } else {
        clar.status = clar.status === 'Response Received' ? 'Sent' : 'Response Received';
      }
      recordTransaction({
        actor,
        actorType: 'User',
        category: 'Governance Action',
        action: 'Update Clarification Status',
        targetType: 'Clarification',
        targetId: clar.refCode,
        targetTitle: clar.targetParty,
        decision: clar.status,
        details: clar.question.slice(0, 140),
      });
      persistState();
      res.json({ clarification: clar, state });
      return;
    }

    if (type === 'register') {
      const reg = state.registerUpdates.find((r) => r.id === id);
      if (!reg) {
        res.status(404).json({ error: 'Register update not found.' });
        return;
      }
      const requestedState = typeof req.body?.approvalState === 'string' ? req.body.approvalState.trim() : '';
      const validStates: RegisterUpdate['approvalState'][] = ['Auto-Logged', 'PMO Verified', 'Approved', 'Rejected'];
      if (validStates.includes(requestedState as RegisterUpdate['approvalState'])) {
        reg.approvalState = requestedState as RegisterUpdate['approvalState'];
      } else {
        reg.approvalState = reg.approvalState === 'PMO Verified' || reg.approvalState === 'Approved' ? 'Auto-Logged' : 'PMO Verified';
      }
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 240) : '';
      const ts = nowTimestamp();
      reg.reviewedBy = actor;
      reg.reviewedAt = ts;
      if (note) reg.reviewNote = note;

      const txnCat: TransactionCategory =
        reg.approvalState === 'Approved' || reg.approvalState === 'PMO Verified'
          ? 'Approval'
          : reg.approvalState === 'Rejected'
            ? 'Rejection'
            : 'Governance Action';
      recordTransaction({
        actor,
        actorType: 'User',
        category: txnCat,
        action:
          reg.approvalState === 'Approved'
            ? `Approve ${reg.registerName}`
            : reg.approvalState === 'Rejected'
              ? `Reject ${reg.registerName}`
              : reg.approvalState === 'PMO Verified'
                ? `Verify ${reg.registerName}`
                : `Revert ${reg.registerName}`,
        targetType: reg.registerName,
        targetId: reg.recordCode,
        targetTitle: reg.changeSummary,
        decision: reg.approvalState,
        details: `${reg.impactQuantification}${note ? ` — "${note}"` : ''}`,
      });
      persistState();
      res.json({ registerUpdate: reg, state });
      return;
    }

    if (type === 'agent') {
      const agt = state.agents.find((a) => a.id === id);
      if (!agt) {
        res.status(404).json({ error: 'Agent not found.' });
        return;
      }
      agt.autonomyMode = agt.autonomyMode === 'Autonomous' ? 'Supervised' : 'Autonomous';
      recordTransaction({
        actor,
        actorType: 'User',
        category: 'Project Config',
        action: 'Toggle Agent Autonomy Mode',
        targetType: 'PMO Agent',
        targetId: agt.id,
        targetTitle: agt.name,
        decision: agt.autonomyMode,
        details: `Switched governance mode to ${agt.autonomyMode}.`,
      });
      persistState();
      res.json({ agent: agt, state });
      return;
    }

    res.status(400).json({ error: 'Unsupported action entity type.' });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api')) {
      const { statusCode, message } = extractReadableError(err);
      res.status(statusCode).json({ error: message });
      return;
    }
    next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  // Background IMAP polling loop (only active when credentials are set and autoPollEnabled is true)
  const pollTimer = setInterval(() => {
    const creds = resolveMailboxEnvConfig();
    const cfg = ensureEmailGatewayState();
    if (!creds.configured || !cfg.autoPollEnabled || isPollingMailbox) return;
    const elapsedSec = (Date.now() - lastPollEpochMs) / 1000;
    if (elapsedSec >= cfg.pollIntervalSeconds) {
      void pollStandaloneInboxOnce({ maxMessages: 10 }).catch((err) => {
        console.warn('Scheduled IMAP poll warning:', err instanceof Error ? err.message : err);
      });
    }
  }, 15000);
  pollTimer.unref?.();

  // Option 1 Meeting Bot Scheduler: automatically launches Scheduled meetings within 2 minutes of start time
  const meetingSchedulerTimer = setInterval(() => {
    const sessions = ensureMeetingSessionsState();
    const nowMs = Date.now();
    for (const s of sessions) {
      if (s.status !== 'Scheduled' || !s.scheduledStart) continue;
      const startMs = Date.parse(s.scheduledStart);
      if (Number.isNaN(startMs)) continue;
      if (startMs < nowMs - 2 * 60 * 60 * 1000) {
        s.status = 'Failed';
        s.statusDetail = 'Scheduled meeting start window elapsed (> 2 hours ago).';
        persistState();
        continue;
      }
      if (startMs <= nowMs + 2 * 60 * 1000) {
        const ai = process.env.GEMINI_API_KEY?.trim() ? getGeminiClient() : null;
        void startMeetingBotSession({
          session: s,
          settings: ensureMeetingBotSettings(),
          ai,
          generateWithRetry: generateContentWithRetry,
          saveMedia: saveMediaToDisk,
          nowTimestamp,
          onStateChanged: () => persistState(),
          onAutoFinalize: async (sid) => {
            await finalizeMeetingSessionCore(sid);
          },
        });
      }
    }
  }, 20000);
  meetingSchedulerTimer.unref?.();

  // Configure WhatsApp Web Multi-Device Bridge & auto-reconnect if a paired session exists
  whatsappBridge.configure({
    dataDir: DATA_DIR,
    onInboundMessage: handleInboundWhatsAppMessage,
    onStatusChange: (snap) => {
      const waConn = state.connectors.find((c) => c.id === 'src-whatsapp');
      if (waConn) {
        if (snap.status === 'connected') {
          waConn.status = 'Connected';
          waConn.lastSync = 'Live';
        } else if (snap.status === 'connecting' || snap.status === 'reconnecting' || snap.status === 'qr_ready') {
          waConn.status = 'Syncing';
        } else {
          waConn.status = 'Attention';
        }
      }
    },
  });

  const waCfg = ensureWhatsAppState().config;
  if (whatsappBridge.hasSavedSession() && waCfg.autoConnectOnBoot) {
    void whatsappBridge.connect().catch((err) => {
      console.warn('WhatsApp auto-reconnect warning:', err instanceof Error ? err.message : err);
    });
  }

  backfillContentHashesForActiveState();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PMO-Digital Twin server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
