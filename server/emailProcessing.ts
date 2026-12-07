import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import AdmZip from 'adm-zip';
import type { GoogleGenAI, Part } from '@google/genai';
import type {
  EmailAttachmentInsight,
  EmailMessageRecord,
  KBDocument,
  KBFolderNumber,
  MeetingPlatform,
  SiteVisualEvidence,
} from '../src/types/pmo.ts';
import { isXerBufferOrFile, parsePrimaveraXerBuffer } from './xerParser.ts';

const execFileAsync = promisify(execFile);
let resolvedFfmpegBin: string | null | undefined;

async function getFfmpegBinary(): Promise<string | null> {
  if (resolvedFfmpegBin !== undefined) return resolvedFfmpegBin;
  const envBin = process.env.FFMPEG_PATH?.trim();
  if (envBin && fs.existsSync(envBin)) {
    resolvedFfmpegBin = envBin;
    return resolvedFfmpegBin;
  }
  if (process.platform !== 'win32' && fs.existsSync('/usr/bin/ffmpeg')) {
    resolvedFfmpegBin = '/usr/bin/ffmpeg';
    return resolvedFfmpegBin;
  }
  const candidate = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  try {
    await execFileAsync(candidate, ['-version'], { timeout: 5000 });
    resolvedFfmpegBin = candidate;
    return resolvedFfmpegBin;
  } catch {
    resolvedFfmpegBin = null;
    return null;
  }
}

export interface ParsedCalendarInvite {
  summary: string;
  startIso?: string;
  endIso?: string;
  location?: string;
  description?: string;
  organizerEmail?: string;
  joinUrl?: string;
  platform?: MeetingPlatform;
}

export interface RawEmailAttachmentInput {
  fileName: string;
  mimeType: string;
  content: Buffer;
  contentDisposition?: string;
  contentId?: string;
}

export interface ProcessedAttachmentBundle {
  insights: EmailAttachmentInsight[];
  createdKbDocs: KBDocument[];
  createdVisualEvidence: SiteVisualEvidence[];
  multimodalParts: Part[];
  detailedContextLines: string[];
  calendarInvites: ParsedCalendarInvite[];
}

export function normalizeMessageId(raw: string | undefined): string {
  if (!raw) return '';
  return raw.replace(/[\r\n\0]+/g, '').trim().replace(/^<|>$/g, '').toLowerCase();
}

export function normalizeThreadSubject(subject: string): string {
  return subject
    .replace(/^(\s*(re|fwd?|fw|aw|sv|vs)\s*(\[\d+\])?:\s*)+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function splitLatestReplyAndQuoteTrail(plainBody: string): {
  latestMessage: string;
  quotedTrail: string;
} {
  const normalized = (plainBody || '').replace(/\r\n/g, '\n');
  const markerRegex =
    /(?:\n|^)(?:On\s+[^\n]{6,140}\s+wrote:|-----Original Message-----|________________________________|From:\s+[^\n]+\n(?:Sent|Date):\s+[^\n]+|\-{2,}\s*Forwarded message\s*\-{2,}|Begin forwarded message:)/i;
  const match = markerRegex.exec(normalized);
  if (match && typeof match.index === 'number' && match.index > 0) {
    const latest = normalized.slice(0, match.index).trim();
    const quoted = normalized.slice(match.index).trim();
    if (latest.length >= 2) {
      return { latestMessage: latest, quotedTrail: quoted };
    }
  }

  // Fallback: strip trailing '>' quoted lines if a clear non-quoted top block exists
  const lines = normalized.split('\n');
  const firstQuoteIdx = lines.findIndex((line, idx) => idx > 0 && /^\s*>/.test(line));
  if (firstQuoteIdx > 0) {
    const top = lines.slice(0, firstQuoteIdx).join('\n').trim();
    const bottom = lines.slice(firstQuoteIdx).join('\n').trim();
    if (top.length >= 2) {
      return { latestMessage: top, quotedTrail: bottom };
    }
  }

  return { latestMessage: normalized.trim(), quotedTrail: '' };
}

export function resolveEmailThreadId(params: {
  messageId: string;
  inReplyTo?: string;
  references?: string[];
  subject: string;
  senderEmail: string;
  existingMessages: EmailMessageRecord[];
}): string {
  const { messageId, inReplyTo, references = [], subject, senderEmail, existingMessages } = params;
  const candidateIds = new Set<string>();
  const normInReplyTo = normalizeMessageId(inReplyTo);
  if (normInReplyTo) candidateIds.add(normInReplyTo);
  for (const ref of references) {
    const n = normalizeMessageId(ref);
    if (n) candidateIds.add(n);
  }

  // 1. Strict RFC-5322 linkage via In-Reply-To / References
  if (candidateIds.size > 0) {
    for (const msg of existingMessages) {
      const msgNorm = normalizeMessageId(msg.messageId);
      const threadNorm = normalizeMessageId(msg.threadId);
      const replyNorm = normalizeMessageId(msg.repliedMessageId);
      if (
        (msgNorm && candidateIds.has(msgNorm)) ||
        (threadNorm && candidateIds.has(threadNorm)) ||
        (replyNorm && candidateIds.has(replyNorm))
      ) {
        return msg.threadId || msg.messageId;
      }
    }
    const oldestRef = references.find((r) => normalizeMessageId(r)) || inReplyTo;
    if (oldestRef) return oldestRef.trim();
  }

  // 2. Fallback subject linkage for replies (Re:/Fwd:) from/to the same stakeholder
  const isReplyOrFwd = /^(\s*(re|fwd?|fw)\s*:)/i.test(subject.trim());
  const normSubj = normalizeThreadSubject(subject);
  if (isReplyOrFwd && normSubj && normSubj !== '(no subject)') {
    const lowerSender = senderEmail.trim().toLowerCase();
    const matchBySubj = existingMessages.find((m) => {
      if (normalizeThreadSubject(m.subject) !== normSubj) return false;
      const fromMatches = m.from.toLowerCase().includes(lowerSender);
      const toMatches = m.to.some((t) => t.toLowerCase() === lowerSender);
      return fromMatches || toMatches;
    });
    if (matchBySubj) {
      return matchBySubj.threadId || matchBySubj.messageId;
    }
  }

  return messageId;
}

export function buildChronologicalThreadContext(
  threadId: string,
  existingMessages: EmailMessageRecord[]
): string {
  const normTarget = normalizeMessageId(threadId);
  if (!normTarget) return '';

  const related = existingMessages
    .filter((m) => normalizeMessageId(m.threadId || m.messageId) === normTarget)
    .slice()
    .reverse(); // stored newest-first -> reverse to oldest-first chronological order

  if (related.length === 0) return '';

  return related
    .slice(-10)
    .map((m, idx) => {
      const dirLabel = m.direction === 'inbound' ? 'INBOUND FROM STAKEHOLDER' : 'OUTBOUND FROM PMO DIRECTOR';
      const bodyText = (m.bodyFull || m.bodyPreview || '').slice(0, 1400);
      const attNotes =
        m.attachmentInsights && m.attachmentInsights.length > 0
          ? `\n  Attachments Reviewed: ${m.attachmentInsights
              .map((a) => `${a.fileName} [${a.kind}${a.kbDocId ? ` -> ${a.kbDocId}` : ''}]: ${(a.summaryOrTranscript || '').slice(0, 260)}`)
              .join('; ')}`
          : m.attachmentNames && m.attachmentNames.length > 0
            ? `\n  Attachments: ${m.attachmentNames.join(', ')}`
            : '';
      const actionsNote =
        m.executedActionsSummary && m.executedActionsSummary.length > 0
          ? `\n  Actions Already Executed in This Turn: ${m.executedActionsSummary.join(' | ')}`
          : '';
      return `[Thread Email #${idx + 1} · ${dirLabel} · ${m.timestamp}]
  From: ${m.from}
  To: ${m.to.join(', ')}
  Subject: ${m.subject}
  Content: ${bodyText}${attNotes}${actionsNote}`;
    })
    .join('\n\n');
}

export function detectMeetingPlatform(urlStr: string): MeetingPlatform | null {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (host === 'zoom.us' || host.endsWith('.zoom.us')) return 'Zoom';
    if (host === 'teams.microsoft.com' || host === 'teams.live.com') return 'Microsoft Teams';
    if (host === 'meet.google.com') return 'Google Meet';
    if (host === 'webex.com' || host.endsWith('.webex.com')) return 'Webex';
    if (host === 'meet.jit.si' || host === '8x8.vc') return 'Jitsi / WebRTC';
    if (host === 'whereby.com' || host.endsWith('.whereby.com')) return 'Other';
    return null;
  } catch {
    return null;
  }
}

export function extractMeetingUrlsFromText(text: string): { url: string; platform: MeetingPlatform }[] {
  // Handle mobile clients (e.g. Samsung/Teams) where "https://teams.microsoft.com/meet/...?p=XXXTap on the link" loses whitespace before "Tap"
  const sanitizedText = (text || '').replace(
    /(https:\/\/teams\.microsoft\.com\/[^\s<>"')\]]+?)Tap(?=\s+on\s+the\s+link\b)/gi,
    '$1 '
  );
  const matches = sanitizedText.match(/https:\/\/[^\s<>"')\]]+/gi) || [];
  const seen = new Set<string>();
  const results: { url: string; platform: MeetingPlatform }[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;!?]+$/, '');
    const platform = detectMeetingPlatform(cleaned);
    if (platform && !seen.has(cleaned)) {
      seen.add(cleaned);
      results.push({ url: cleaned, platform });
    }
  }
  return results;
}

export function extractMeetingUrlsFromHtmlAndText(
  html: string | undefined,
  text: string
): { url: string; platform: MeetingPlatform }[] {
  const seen = new Set<string>();
  const results: { url: string; platform: MeetingPlatform }[] = [];

  if (typeof html === 'string' && html.trim()) {
    const hrefRegex = /href\s*=\s*["'](https:\/\/[^"']+)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = hrefRegex.exec(html)) !== null) {
      const decoded = m[1].replace(/&amp;/gi, '&').trim().replace(/[.,;!?]+$/, '');
      const platform = detectMeetingPlatform(decoded);
      if (platform && !seen.has(decoded)) {
        seen.add(decoded);
        results.push({ url: decoded, platform });
      }
    }
  }

  for (const item of extractMeetingUrlsFromText(text)) {
    if (!seen.has(item.url)) {
      seen.add(item.url);
      results.push(item);
    }
  }

  return results;
}

function parseIcsTimestampToIso(rawVal: string | undefined): string | undefined {
  if (!rawVal) return undefined;
  const val = rawVal.trim();
  // Format: 20261128T140000Z or 20261128T140000
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(val);
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] || ''}`;
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(val);
  if (dateOnly) {
    return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T09:00:00.000Z`;
  }
  return undefined;
}

export function parseIcsCalendarText(icsRaw: string): ParsedCalendarInvite[] {
  // Unfold RFC 5545 folded lines (CRLF/LF followed by space or tab)
  const unfolded = icsRaw.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);
  const invites: ParsedCalendarInvite[] = [];
  let current: ParsedCalendarInvite | null = null;
  let inEvent = false;

  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      inEvent = true;
      current = { summary: 'Project Online Meeting' };
      continue;
    }
    if (upper === 'END:VEVENT') {
      if (current) {
        const combined = `${current.location || ''} ${current.description || ''}`;
        const urls = extractMeetingUrlsFromText(combined);
        if (!current.joinUrl && urls.length > 0) {
          current.joinUrl = urls[0].url;
          current.platform = urls[0].platform;
        }
        invites.push(current);
      }
      inEvent = false;
      current = null;
      continue;
    }
    if (!inEvent || !current) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const keyPart = line.slice(0, colonIdx).toUpperCase();
    const keyName = keyPart.split(';')[0];
    const value = line
      .slice(colonIdx + 1)
      .replace(/\\n/g, '\n')
      .replace(/\\,/g, ',')
      .replace(/\\;/g, ';')
      .trim();

    if (keyName === 'SUMMARY' && value) current.summary = value.slice(0, 180);
    if (keyName === 'DTSTART') current.startIso = parseIcsTimestampToIso(value);
    if (keyName === 'DTEND') current.endIso = parseIcsTimestampToIso(value);
    if (keyName === 'LOCATION') current.location = value;
    if (keyName === 'DESCRIPTION') current.description = value;
    if (keyName === 'ORGANIZER') {
      const mailto = value.replace(/^mailto:/i, '').trim().toLowerCase();
      if (mailto.includes('@')) current.organizerEmail = mailto;
    }
    if (keyName === 'URL' || keyName === 'X-MICROSOFT-SKYPETEAMSMEETINGURL') {
      const platform = detectMeetingPlatform(value);
      if (platform) {
        current.joinUrl = value;
        current.platform = platform;
      }
    }
  }

  return invites;
}

function classifyAttachmentKind(mimeType: string, fileName: string): EmailAttachmentInsight['kind'] {
  const m = mimeType.toLowerCase();
  const f = fileName.toLowerCase();
  if (m === 'text/calendar' || /\.(ics)$/i.test(f)) return 'calendar';
  if (m.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(f)) return 'image';
  if (m.startsWith('video/') || /\.(mp4|mov|webm|avi|mkv|m4v)$/i.test(f)) return 'video';
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|opus|aac|amr|flac)$/i.test(f)) return 'audio';
  if (
    m === 'application/pdf' ||
    m.startsWith('text/') ||
    m.includes('wordprocessingml') ||
    m.includes('spreadsheetml') ||
    m.includes('presentationml') ||
    m === 'application/json' ||
    /\.(pdf|docx|xlsx|pptx|xer|txt|md|csv|json|xml|vtt|srt|log|eml)$/i.test(f)
  ) {
    return 'document';
  }
  return 'other';
}

function extractOfficeXmlText(buffer: Buffer, fileName: string): string {
  try {
    const zip = new AdmZip(buffer);
    const entries = zip.getEntries();
    const lower = fileName.toLowerCase();

    const stripXml = (xml: string) =>
      xml
        .replace(/<\/(w:p|w:tr|p|row|si|a:p|t)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    if (lower.endsWith('.docx')) {
      const targets = entries.filter((e) =>
        /^word\/(document|header\d+|footer\d+|comments)\.xml$/i.test(e.entryName)
      );
      return targets
        .map((e) => stripXml(e.getData().toString('utf8')))
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 20000);
    }

    if (lower.endsWith('.xlsx')) {
      const sharedEntry = entries.find((e) => e.entryName.toLowerCase() === 'xl/sharedstrings.xml');
      const sharedStrings = sharedEntry ? stripXml(sharedEntry.getData().toString('utf8')) : '';
      const sheetEntries = entries
        .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.entryName))
        .slice(0, 6);
      const sheetText = sheetEntries.map((e) => `[${e.entryName}]\n${stripXml(e.getData().toString('utf8'))}`).join('\n');
      return `${sharedStrings}\n${sheetText}`.trim().slice(0, 20000);
    }

    if (lower.endsWith('.pptx')) {
      const slides = entries
        .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.entryName))
        .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }))
        .slice(0, 25);
      return slides
        .map((e, i) => `[Slide ${i + 1}]\n${stripXml(e.getData().toString('utf8'))}`)
        .join('\n\n')
        .slice(0, 20000);
    }
  } catch (err) {
    console.warn(`Office ZIP extraction failed for ${fileName}:`, err instanceof Error ? err.message : err);
  }
  return '';
}

async function runFfmpegSafe(ffmpegBin: string, args: string[]): Promise<void> {
  await execFileAsync(ffmpegBin, args, { timeout: 35000, maxBuffer: 4 * 1024 * 1024 });
}

export async function transcodeAudioBufferToMp3(buffer: Buffer, extHint = '.bin'): Promise<Buffer | null> {
  const ffmpegBin = await getFfmpegBinary();
  if (!ffmpegBin) return null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmo-aud-'));
  const inPath = path.join(tmpDir, `input${extHint}`);
  const outPath = path.join(tmpDir, 'output.mp3');
  try {
    fs.writeFileSync(inPath, buffer);
    await runFfmpegSafe(ffmpegBin, ['-y', '-i', inPath, '-vn', '-ar', '16000', '-ac', '1', '-b:a', '48k', outPath]);
    if (fs.existsSync(outPath)) {
      return fs.readFileSync(outPath);
    }
    return null;
  } catch (err) {
    console.warn('ffmpeg audio transcode failed:', err instanceof Error ? err.message : err);
    return null;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function extractVideoArtifactsViaFfmpeg(
  buffer: Buffer,
  fileName: string
): Promise<{ thumbnailJpeg?: Buffer; frames: Buffer[]; audioMp3?: Buffer }> {
  const ffmpegBin = await getFfmpegBinary();
  if (!ffmpegBin) return { frames: [] };
  const ext = path.extname(fileName) || '.mp4';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmo-vid-'));
  const inPath = path.join(tmpDir, `video${ext}`);
  const thumbPath = path.join(tmpDir, 'thumb.jpg');
  const audioPath = path.join(tmpDir, 'audio.mp3');
  const frames: Buffer[] = [];
  try {
    fs.writeFileSync(inPath, buffer);

    // 1. Extract representative thumbnail frame at 0.5s (or 0s fallback)
    try {
      await runFfmpegSafe(ffmpegBin, ['-y', '-ss', '0.5', '-i', inPath, '-frames:v', '1', '-q:v', '4', thumbPath]);
    } catch {
      await runFfmpegSafe(ffmpegBin, ['-y', '-i', inPath, '-frames:v', '1', '-q:v', '4', thumbPath]).catch(() => undefined);
    }
    const thumbnailJpeg = fs.existsSync(thumbPath) ? fs.readFileSync(thumbPath) : undefined;

    // 2. Extract up to 4 evenly sampled keyframes for multi-frame visual inspection
    try {
      await runFfmpegSafe(ffmpegBin, [
        '-y',
        '-i',
        inPath,
        '-vf',
        'fps=0.25,scale=1024:-1',
        '-frames:v',
        '4',
        '-q:v',
        '5',
        path.join(tmpDir, 'frame_%02d.jpg'),
      ]);
      for (const f of fs.readdirSync(tmpDir).filter((x) => x.startsWith('frame_')).sort()) {
        frames.push(fs.readFileSync(path.join(tmpDir, f)));
      }
    } catch {
      // ignore frame sampling failure
    }

    // 3. Extract speech/audio track if video has an audio stream
    try {
      await runFfmpegSafe(ffmpegBin, ['-y', '-i', inPath, '-vn', '-ar', '16000', '-ac', '1', '-b:a', '48k', audioPath]);
    } catch {
      // silent drone videos will fail audio extraction cleanly
    }
    const audioMp3 = fs.existsSync(audioPath) && fs.statSync(audioPath).size > 400 ? fs.readFileSync(audioPath) : undefined;

    return { thumbnailJpeg, frames, audioMp3 };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function transcribeAudioWithGemini(
  ai: GoogleGenAI,
  generateWithRetry: (ai: GoogleGenAI, req: any) => Promise<any>,
  audioBuffer: Buffer,
  mimeType: string,
  fileName: string,
  contextHint: string
): Promise<string> {
  const nativeSupported = ['audio/mp3', 'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/webm'].includes(
    mimeType.toLowerCase()
  );
  let targetBuf = audioBuffer;
  let targetMime = nativeSupported ? mimeType.toLowerCase() : 'audio/mp3';

  if (!nativeSupported || audioBuffer.length > 12 * 1024 * 1024) {
    const ext = path.extname(fileName) || '.ogg';
    const mp3 = await transcodeAudioBufferToMp3(audioBuffer, ext);
    if (mp3) {
      targetBuf = mp3;
      targetMime = 'audio/mp3';
    }
  }

  const resp = await generateWithRetry(ai, {
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: targetMime === 'audio/mpeg' ? 'audio/mp3' : targetMime,
            data: targetBuf.toString('base64'),
          },
        },
        {
          text: `Transcribe all spoken words accurately and cleanly for this construction/PMO audio (${contextHint}). Preserve all numbers, asset tags, areas, dates, quantities, contractor names, safety hazards, and action instructions verbatim.`,
        },
      ],
    },
  });
  return String(resp?.text || '').trim();
}

export async function processInboundEmailAttachments(params: {
  ai: GoogleGenAI | null;
  generateWithRetry: (ai: GoogleGenAI, req: any) => Promise<any>;
  attachments: RawEmailAttachmentInput[];
  senderName: string;
  senderRole: string;
  emailSubject: string;
  emailLatestBody: string;
  saveMedia: (id: string, media: { buffer: Buffer; mimeType: string; fileName?: string }) => void;
  pickFolder: (cat: 'I' | 'G' | 'H', title: string, body: string) => { number: KBFolderNumber; name: string };
  todayDate: string;
}): Promise<ProcessedAttachmentBundle> {
  const {
    ai,
    generateWithRetry,
    attachments,
    senderName,
    senderRole,
    emailSubject,
    emailLatestBody,
    saveMedia,
    pickFolder,
    todayDate,
  } = params;

  const insights: EmailAttachmentInsight[] = [];
  const createdKbDocs: KBDocument[] = [];
  const createdVisualEvidence: SiteVisualEvidence[] = [];
  const multimodalParts: Part[] = [];
  const detailedContextLines: string[] = [];
  const calendarInvites: ParsedCalendarInvite[] = [];

  for (const att of attachments.slice(0, 8)) {
    if (!att.content || att.content.length === 0 || att.content.length > 20 * 1024 * 1024) continue;
    // Skip tiny inline signature icons (< 4 KB inline GIF/PNG) unless it's the only attachment
    if (att.contentDisposition === 'inline' && att.content.length < 4096 && att.mimeType.startsWith('image/')) {
      continue;
    }

    const cleanName = att.fileName.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 140) || `attachment_${insights.length + 1}`;
    const mimeType = (att.mimeType || 'application/octet-stream').toLowerCase();
    const kind = isXerBufferOrFile(cleanName, att.content) ? 'document' : classifyAttachmentKind(mimeType, cleanName);
    const mediaId = `eml_${Date.now()}_${Math.floor(Math.random() * 9000 + 1000)}`;
    saveMedia(mediaId, { buffer: att.content, mimeType, fileName: cleanName });
    const fileUrl = `/api/media/${mediaId}`;

    let summaryOrTranscript = '';
    let kbDoc: KBDocument | undefined;
    let evidence: SiteVisualEvidence | undefined;

    if (kind === 'calendar') {
      const icsText = att.content.toString('utf8');
      const parsedInvites = parseIcsCalendarText(icsText);
      calendarInvites.push(...parsedInvites);
      summaryOrTranscript = parsedInvites
        .map(
          (inv) =>
            `Calendar Invite: "${inv.summary}" | Start: ${inv.startIso || 'Unspecified'} | Platform: ${inv.platform || 'Unknown'} | URL: ${inv.joinUrl || 'None'}`
        )
        .join('\n') || icsText.slice(0, 1500);

      const kbId = `KB-20-${Math.floor(1000 + Math.random() * 9000)}`;
      kbDoc = {
        id: kbId,
        folderNumber: '20',
        folderName: 'Meeting Minutes',
        title: `Calendar Invite: ${parsedInvites[0]?.summary || cleanName}`,
        classification: 'Email Calendar Invitation',
        metadataSummary: `From ${senderName} (${senderRole}) · ${cleanName}`,
        revision: 'ICS 01',
        discipline: 'Stakeholder & PMO Communications',
        contractor: `${senderName} (${senderRole})`.slice(0, 100),
        area: 'Project-Wide',
        date: todayDate,
        status: 'Under Review',
        sourceChannel: 'Standalone IMAP Mailbox',
        inputCategory: 'I',
        linkedAgents: ['Communications Agent', 'PMO Director Agent'],
        excerpt: summaryOrTranscript.slice(0, 220),
        fileUrl,
        fileName: cleanName,
        fileMimeType: mimeType,
        fileSizeBytes: att.content.length,
        textPreview: summaryOrTranscript.slice(0, 4000),
      };
    } else if (kind === 'image') {
      const normalizedImgMime =
        mimeType === 'image/jpg'
          ? 'image/jpeg'
          : ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType)
            ? mimeType
            : 'image/jpeg';

      if (att.content.length <= 10 * 1024 * 1024 && multimodalParts.length < 6) {
        multimodalParts.push({
          inlineData: {
            mimeType: normalizedImgMime,
            data: att.content.toString('base64'),
          },
        });
      }

      if (ai) {
        try {
          const visResp = await generateWithRetry(ai, {
            model: 'gemini-4-hydrogen',
            contents: {
              parts: [
                { inlineData: { mimeType: normalizedImgMime, data: att.content.toString('base64') } },
                {
                  text: `Inspect this engineering/construction image sent by ${senderName} (${senderRole}) in email "${emailSubject}". Email note: "${emailLatestBody.slice(0, 400)}". Describe concisely: (1) what physical progress, workfront, materials, or equipment is visible, (2) any safety hazards, quality defects, or non-conformances, and (3) any visible text, tags, or annotations.`,
                },
              ],
            },
          });
          summaryOrTranscript = String(visResp?.text || '').trim().slice(0, 1800);
        } catch (err) {
          summaryOrTranscript = `Image attached (${cleanName}); direct multimodal image included for Director review.`;
          console.warn('Email image pre-analysis skipped:', err instanceof Error ? err.message : err);
        }
      }

      const kbId = `KB-12-${Math.floor(1000 + Math.random() * 9000)}`;
      kbDoc = {
        id: kbId,
        folderNumber: '12',
        folderName: 'Site Photos',
        title: `Email Site Photo: ${cleanName.replace(/\.[^.]+$/, '')}`,
        classification: 'Email Site Photo Evidence',
        metadataSummary: `Emailed by ${senderName} (${senderRole}) · ${cleanName}`,
        revision: 'Photo 01',
        discipline: 'Site Progress & Field Engineering',
        contractor: `${senderName} (${senderRole})`.slice(0, 100),
        area: 'Project-Wide',
        date: todayDate,
        status: 'Under Review',
        sourceChannel: 'Standalone IMAP Mailbox',
        inputCategory: 'G',
        linkedAgents: ['Site Progress Agent', 'Quality Agent', 'Safety Agent', 'Scope Agent'],
        excerpt: (summaryOrTranscript || `Site photo attached to email "${emailSubject}"`).slice(0, 220),
        fileUrl,
        fileName: cleanName,
        fileMimeType: mimeType,
        fileSizeBytes: att.content.length,
        textPreview: summaryOrTranscript || undefined,
      };

      evidence = {
        id: `EV-EML-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
        title: `Email Capture: ${emailSubject.slice(0, 60)} (${cleanName})`,
        mediaKind: 'image',
        captureType: 'Site Photo',
        imageUrl: fileUrl,
        area: 'Project-Wide (Email Attachment)',
        discipline: 'Field Engineering',
        contractor: `${senderName} (${senderRole})`.slice(0, 80),
        capturedAt: todayDate,
        kbRef: kbId,
        changeDetectionSummary: summaryOrTranscript.slice(0, 240) || undefined,
        agentEvaluations: [
          {
            agentName: 'Site Progress Agent',
            question: `Email review of ${cleanName}`,
            finding: summaryOrTranscript.slice(0, 220) || 'Received via authorized stakeholder email.',
            severity: /hazard|unsafe|defect|crack|missing|critical|stop/i.test(summaryOrTranscript)
              ? 'Warning'
              : 'Nominal',
          },
        ],
      };
    } else if (kind === 'audio') {
      if (ai) {
        try {
          const transcript = await transcribeAudioWithGemini(
            ai,
            generateWithRetry,
            att.content,
            mimeType,
            cleanName,
            `Voice message from ${senderName} (${senderRole}) regarding "${emailSubject}"`
          );
          summaryOrTranscript = transcript ? `[Voice Note Transcript]\n${transcript}` : 'Audio attachment was silent or unclear.';
        } catch (err) {
          summaryOrTranscript = `Voice attachment (${cleanName}) saved, transcription failed: ${err instanceof Error ? err.message : 'Error'}`;
        }
      } else {
        summaryOrTranscript = `Voice recording attached (${cleanName}); transcription requires GEMINI_API_KEY.`;
      }

      const kbId = `KB-07-${Math.floor(1000 + Math.random() * 9000)}`;
      kbDoc = {
        id: kbId,
        folderNumber: '07',
        folderName: 'Daily & Weekly Reports',
        title: `Voice Note: ${cleanName.replace(/\.[^.]+$/, '')} — ${emailSubject.slice(0, 60)}`,
        classification: 'Site Engineer Voice Report',
        metadataSummary: `Voice recording from ${senderName} (${senderRole}) · ${cleanName}`,
        revision: 'Audio 01',
        discipline: 'Site Progress & Field Reporting',
        contractor: `${senderName} (${senderRole})`.slice(0, 100),
        area: 'Project-Wide',
        date: todayDate,
        status: 'Under Review',
        sourceChannel: 'Standalone IMAP Mailbox',
        inputCategory: 'I',
        linkedAgents: ['Site Progress Agent', 'Communications Agent', 'PMO Director Agent'],
        excerpt: summaryOrTranscript.slice(0, 220),
        fileUrl,
        fileName: cleanName,
        fileMimeType: mimeType,
        fileSizeBytes: att.content.length,
        textPreview: summaryOrTranscript.slice(0, 12000),
      };
    } else if (kind === 'video') {
      const extracted = await extractVideoArtifactsViaFfmpeg(att.content, cleanName);
      let thumbUrl = fileUrl;
      if (extracted.thumbnailJpeg) {
        const thumbId = `eml_th_${Date.now()}_${Math.floor(Math.random() * 900 + 100)}`;
        saveMedia(thumbId, {
          buffer: extracted.thumbnailJpeg,
          mimeType: 'image/jpeg',
          fileName: `${cleanName}.thumb.jpg`,
        });
        thumbUrl = `/api/media/${thumbId}`;
      }

      let audioTranscript = '';
      if (ai && extracted.audioMp3) {
        try {
          audioTranscript = await transcribeAudioWithGemini(
            ai,
            generateWithRetry,
            extracted.audioMp3,
            'audio/mp3',
            `${cleanName}.mp3`,
            `Spoken commentary inside site video "${cleanName}"`
          );
        } catch {
          audioTranscript = '';
        }
      }

      let visualFindings = '';
      if (ai) {
        try {
          const videoParts: Part[] = [];
          const canSendVideoDirect =
            att.content.length <= 10 * 1024 * 1024 &&
            ['video/mp4', 'video/webm', 'video/quicktime'].includes(mimeType);
          if (canSendVideoDirect) {
            videoParts.push({
              inlineData: {
                mimeType: mimeType === 'video/quicktime' ? 'video/mp4' : mimeType,
                data: att.content.toString('base64'),
              },
            });
          } else {
            for (const frame of extracted.frames.slice(0, 4)) {
              videoParts.push({
                inlineData: { mimeType: 'image/jpeg', data: frame.toString('base64') },
              });
            }
          }

          if (videoParts.length > 0) {
            const vidResp = await generateWithRetry(ai, {
              model: 'gemini-4-hydrogen',
              contents: {
                parts: [
                  ...videoParts,
                  {
                    text: `Review this project site video (${cleanName}) emailed by ${senderName} (${senderRole}) with subject "${emailSubject}". Summarize construction progress observed, active works, equipment, quality/safety issues, and any requested follow-ups.`,
                  },
                ],
              },
            });
            visualFindings = String(vidResp?.text || '').trim().slice(0, 1800);
          }
        } catch (err) {
          visualFindings = `Video saved (${cleanName}); visual analysis encountered an error: ${err instanceof Error ? err.message : 'Error'}`;
        }
      }

      // Also attach thumbnail frame(s) to Director prompt if small enough
      if (extracted.thumbnailJpeg && multimodalParts.length < 6) {
        multimodalParts.push({
          inlineData: { mimeType: 'image/jpeg', data: extracted.thumbnailJpeg.toString('base64') },
        });
      }

      summaryOrTranscript = [
        visualFindings ? `[Video Visual Inspection]\n${visualFindings}` : '',
        audioTranscript ? `[Video Spoken Audio Transcript]\n${audioTranscript}` : '',
      ]
        .filter(Boolean)
        .join('\n\n') || `Video attached (${cleanName})`;

      const kbId = `KB-13-${Math.floor(1000 + Math.random() * 9000)}`;
      kbDoc = {
        id: kbId,
        folderNumber: '13',
        folderName: 'Videos',
        title: `Email Site Video: ${cleanName.replace(/\.[^.]+$/, '')}`,
        classification: 'Email Site Video Evidence',
        metadataSummary: `Emailed by ${senderName} (${senderRole}) · ${cleanName}`,
        revision: 'Video 01',
        discipline: 'Site Progress & Drone/Field Video',
        contractor: `${senderName} (${senderRole})`.slice(0, 100),
        area: 'Project-Wide',
        date: todayDate,
        status: 'Under Review',
        sourceChannel: 'Standalone IMAP Mailbox',
        inputCategory: 'H',
        linkedAgents: ['Site Progress Agent', 'Safety Agent', 'Quality Agent', 'Scope Agent'],
        excerpt: summaryOrTranscript.slice(0, 220),
        fileUrl,
        fileName: cleanName,
        fileMimeType: mimeType,
        fileSizeBytes: att.content.length,
        textPreview: summaryOrTranscript.slice(0, 12000),
      };

      evidence = {
        id: `EV-VID-${Date.now().toString().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
        title: `Email Video: ${emailSubject.slice(0, 55)} (${cleanName})`,
        mediaKind: 'video',
        captureType: 'Site Video',
        imageUrl: thumbUrl,
        videoUrl: fileUrl,
        area: 'Project-Wide (Email Attachment)',
        discipline: 'Field Engineering',
        contractor: `${senderName} (${senderRole})`.slice(0, 80),
        capturedAt: todayDate,
        kbRef: kbId,
        changeDetectionSummary: summaryOrTranscript.slice(0, 240),
        agentEvaluations: [
          {
            agentName: 'Site Progress Agent',
            question: `Video review of ${cleanName}`,
            finding: summaryOrTranscript.slice(0, 220),
            severity: /hazard|unsafe|defect|delay|stop|critical/i.test(summaryOrTranscript) ? 'Warning' : 'Nominal',
          },
        ],
      };
    } else if (kind === 'document') {
      if (mimeType === 'application/pdf' || cleanName.toLowerCase().endsWith('.pdf')) {
        if (att.content.length <= 12 * 1024 * 1024 && multimodalParts.length < 6) {
          multimodalParts.push({
            inlineData: {
              mimeType: 'application/pdf',
              data: att.content.toString('base64'),
            },
          });
        }
        if (ai && att.content.length <= 15 * 1024 * 1024) {
          try {
            const pdfResp = await generateWithRetry(ai, {
              model: 'gemini-4-hydrogen',
              contents: {
                parts: [
                  { inlineData: { mimeType: 'application/pdf', data: att.content.toString('base64') } },
                  {
                    text: `Read and extract all key engineering/commercial/schedule facts, figures, tables, dates, specifications, and any action instructions from this PDF ("${cleanName}") emailed by ${senderName} (${senderRole}). Provide a thorough structured text extract.`,
                  },
                ],
              },
            });
            summaryOrTranscript = String(pdfResp?.text || '').trim().slice(0, 16000);
          } catch (err) {
            summaryOrTranscript = `PDF document attached (${cleanName}); included directly for Director review.`;
            console.warn('Email PDF extract skipped:', err instanceof Error ? err.message : err);
          }
        }
      } else if (/\.(docx|xlsx|pptx)$/i.test(cleanName)) {
        summaryOrTranscript = extractOfficeXmlText(att.content, cleanName);
      } else if (isXerBufferOrFile(cleanName, att.content)) {
        const xerParsed = parsePrimaveraXerBuffer(att.content, cleanName);
        summaryOrTranscript = xerParsed.formattedReport;
        if (xerParsed.isValidXer) {
          const kbId = `KB-08-${Math.floor(1000 + Math.random() * 9000)}`;
          kbDoc = {
            id: kbId,
            folderNumber: '08',
            folderName: 'Schedule',
            title: `Email P6 Schedule: ${xerParsed.projectTitle || cleanName.replace(/\.[^.]+$/, '')}`,
            classification: 'Primavera P6 Schedule (.xer)',
            metadataSummary: `From ${senderName} (${senderRole}) · ${xerParsed.metadataSummary}`,
            revision: xerParsed.dataDate && xerParsed.dataDate !== 'Not specified' ? `DD ${xerParsed.dataDate}` : 'P6 .xer',
            discipline: 'Planning & Project Controls',
            contractor: `${senderName} (${senderRole})`.slice(0, 100),
            area: 'Project-Wide',
            date: todayDate,
            status: 'Under Review',
            sourceChannel: 'Standalone IMAP Mailbox',
            inputCategory: 'E',
            linkedAgents: ['Schedule Agent', 'Risk Agent', 'PMO Director Agent'],
            excerpt: xerParsed.summaryExcerpt,
            fileUrl,
            fileName: cleanName,
            fileMimeType: mimeType,
            fileSizeBytes: att.content.length,
            textPreview: xerParsed.formattedReport.slice(0, 16000),
          };
        }
      } else {
        summaryOrTranscript = att.content.toString('utf8').replace(/\0/g, '').trim().slice(0, 20000);
      }

      if (!kbDoc) {
        const docFolder = pickFolder('I', `${emailSubject} ${cleanName}`, summaryOrTranscript);
        const kbId = `KB-${docFolder.number}-${Math.floor(1000 + Math.random() * 9000)}`;
        kbDoc = {
          id: kbId,
          folderNumber: docFolder.number,
          folderName: docFolder.name,
          title: `Email Doc: ${cleanName.replace(/\.[^.]+$/, '')} (${emailSubject.slice(0, 50)})`,
          classification: 'Email Document Attachment',
          metadataSummary: `From ${senderName} (${senderRole}) · ${cleanName} (${(att.content.length / 1024).toFixed(1)} KB)`,
          revision: 'Email Doc 01',
          discipline: 'Document Control & PMO',
          contractor: `${senderName} (${senderRole})`.slice(0, 100),
          area: 'Project-Wide',
          date: todayDate,
          status: 'Under Review',
          sourceChannel: 'Standalone IMAP Mailbox',
          inputCategory: 'I',
          linkedAgents: ['Document Control Agent', 'PMO Director Agent'],
          excerpt: (summaryOrTranscript || `Attached document ${cleanName}`).slice(0, 220),
          fileUrl,
          fileName: cleanName,
          fileMimeType: mimeType,
          fileSizeBytes: att.content.length,
          textPreview: summaryOrTranscript.slice(0, 16000) || undefined,
        };
      }
    }

    if (kbDoc) createdKbDocs.push(kbDoc);
    if (evidence) createdVisualEvidence.push(evidence);

    insights.push({
      fileName: cleanName,
      mimeType,
      sizeBytes: att.content.length,
      kind,
      fileUrl,
      kbDocId: kbDoc?.id,
      evidenceId: evidence?.id,
      summaryOrTranscript: summaryOrTranscript.slice(0, 1000) || undefined,
    });

    detailedContextLines.push(
      `[Attachment: ${cleanName} | Type: ${kind.toUpperCase()} (${mimeType}, ${(att.content.length / 1024).toFixed(1)} KB)${kbDoc ? ` | Filed KB: ${kbDoc.id} (Folder ${kbDoc.folderNumber})` : ''}${evidence ? ` | Site Evidence: ${evidence.id}` : ''}]
${summaryOrTranscript ? summaryOrTranscript.slice(0, 4000) : '(No extractable text/media summary)'}`
    );
  }

  return {
    insights,
    createdKbDocs,
    createdVisualEvidence,
    multimodalParts,
    detailedContextLines,
    calendarInvites,
  };
}
