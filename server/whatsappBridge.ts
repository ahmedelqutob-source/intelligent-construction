import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeWASocket,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { WhatsAppConnectionStatus } from '../src/types/pmo.ts';

const MAX_INBOUND_MEDIA_BYTES = 12 * 1024 * 1024; // 12 MB cap

export interface InboundWhatsAppPayload {
  waMessageId: string;
  replyJid: string;
  senderPhoneDigits: string;
  senderDisplayPhone: string;
  pushName: string;
  isGroup: boolean;
  text: string;
  mediaKind?: 'image' | 'audio' | 'document';
  mediaBuffer?: Buffer;
  mediaMimeType?: string;
  mediaFileName?: string;
  receivedAtIso: string;
}

export interface WhatsAppBridgeSnapshot {
  status: WhatsAppConnectionStatus;
  connectedPhone: string | null;
  connectedName: string | null;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  hasSavedSession: boolean;
  lastError: string | null;
}

export function normalizeWhatsAppPhone(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  // Strip JID suffixes if present (e.g., 971501234567:12@s.whatsapp.net -> 971501234567)
  const beforeAt = trimmed.split('@')[0] || '';
  const beforeColon = beforeAt.split(':')[0] || '';
  let digits = beforeColon.replace(/\D+/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  return digits;
}

export function formatPhoneDisplay(raw: string): string {
  const digits = normalizeWhatsAppPhone(raw);
  if (!digits) return String(raw || '').trim();
  return `+${digits}`;
}

export function isValidWhatsAppPhoneDigits(digits: string): boolean {
  return /^\d{7,15}$/.test(digits);
}

export function whatsappPhonesMatch(aRaw: string, bRaw: string): boolean {
  const a = normalizeWhatsAppPhone(aRaw);
  const b = normalizeWhatsAppPhone(bRaw);
  if (!a || !b) return false;
  if (a === b) return true;
  // Handle minor leading-zero local vs international variance when both >= 9 digits
  if (a.length >= 9 && b.length >= 9) {
    const tailA = a.slice(-9);
    const tailB = b.slice(-9);
    if (tailA === tailB && Math.abs(a.length - b.length) <= 4) {
      return true;
    }
  }
  return false;
}

function extractPhoneFromJid(jid: string | null | undefined): string {
  if (!jid || typeof jid !== 'string') return '';
  if (jid.endsWith('@g.us') || jid === 'status@broadcast') return '';
  if (jid.endsWith('@lid')) return '';
  const digits = normalizeWhatsAppPhone(jid);
  return isValidWhatsAppPhoneDigits(digits) ? digits : '';
}

function resolveSenderPhoneDigits(msg: WAMessage): { phoneDigits: string; replyJid: string; isGroup: boolean } {
  const key = msg.key as unknown as {
    remoteJid?: string | null;
    remoteJidAlt?: string | null;
    participant?: string | null;
    participantAlt?: string | null;
  };
  const remoteJid = key.remoteJid || '';
  const isGroup = remoteJid.endsWith('@g.us');

  const candidateJids = isGroup
    ? [key.participantAlt, key.participant, key.remoteJidAlt]
    : [key.remoteJidAlt, key.remoteJid, key.participantAlt, key.participant];

  let phoneDigits = '';
  for (const jid of candidateJids) {
    const extracted = extractPhoneFromJid(jid);
    if (extracted) {
      phoneDigits = extracted;
      break;
    }
  }

  // Fallback: if only LID exists, keep raw LID prefix for display/tracking
  const replyJid =
    (!isGroup && key.remoteJidAlt && key.remoteJidAlt.endsWith('@s.whatsapp.net') ? key.remoteJidAlt : remoteJid) ||
    (phoneDigits ? `${phoneDigits}@s.whatsapp.net` : '');

  return { phoneDigits, replyJid, isGroup };
}

function unwrapMessageContent(msg: WAMessage): Record<string, unknown> | null {
  let content = msg.message as Record<string, unknown> | undefined;
  if (!content) return null;

  // Unwrap ephemeral / viewOnce / documentWithCaption wrappers
  for (let i = 0; i < 4; i++) {
    const ephem = content.ephemeralMessage as { message?: Record<string, unknown> } | undefined;
    if (ephem?.message) {
      content = ephem.message;
      continue;
    }
    const viewOnce = content.viewOnceMessage as { message?: Record<string, unknown> } | undefined;
    if (viewOnce?.message) {
      content = viewOnce.message;
      continue;
    }
    const viewOnceV2 = content.viewOnceMessageV2 as { message?: Record<string, unknown> } | undefined;
    if (viewOnceV2?.message) {
      content = viewOnceV2.message;
      continue;
    }
    const docCap = content.documentWithCaptionMessage as { message?: Record<string, unknown> } | undefined;
    if (docCap?.message) {
      content = docCap.message;
      continue;
    }
    break;
  }

  return content;
}

class WhatsAppWebBridge {
  private authDir = '';
  private sock: WASocket | null = null;
  private status: WhatsAppConnectionStatus = 'disconnected';
  private connectedPhone: string | null = null;
  private connectedName: string | null = null;
  private qrDataUrl: string | null = null;
  private qrUpdatedAt: string | null = null;
  private lastError: string | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private manualDisconnect = false;
  private connectingPromise: Promise<WhatsAppBridgeSnapshot> | null = null;
  private inboundHandler: ((payload: InboundWhatsAppPayload) => Promise<void>) | null = null;
  private statusChangeHandler: ((snapshot: WhatsAppBridgeSnapshot) => void) | null = null;
  private logger = pino({ level: 'silent' });

  configure(options: {
    dataDir: string;
    onInboundMessage: (payload: InboundWhatsAppPayload) => Promise<void>;
    onStatusChange?: (snapshot: WhatsAppBridgeSnapshot) => void;
  }) {
    const baseDir = path.resolve(options.dataDir);
    const resolvedAuth = path.resolve(baseDir, 'whatsapp-auth');
    if (!resolvedAuth.startsWith(baseDir + path.sep)) {
      throw new Error('Invalid WhatsApp auth directory path.');
    }
    this.authDir = resolvedAuth;
    this.inboundHandler = options.onInboundMessage;
    this.statusChangeHandler = options.onStatusChange ?? null;
  }

  hasSavedSession(): boolean {
    if (!this.authDir) return false;
    return fs.existsSync(path.join(this.authDir, 'creds.json'));
  }

  getSnapshot(): WhatsAppBridgeSnapshot {
    return {
      status: this.status,
      connectedPhone: this.connectedPhone,
      connectedName: this.connectedName,
      qrDataUrl: this.qrDataUrl,
      qrUpdatedAt: this.qrUpdatedAt,
      hasSavedSession: this.hasSavedSession(),
      lastError: this.lastError,
    };
  }

  private emitStatus() {
    if (this.statusChangeHandler) {
      try {
        this.statusChangeHandler(this.getSnapshot());
      } catch {
        // Ignore callback errors
      }
    }
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private cleanupSocket() {
    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.ev.removeAllListeners('messages.upsert');
        this.sock.ws?.close?.();
      } catch {
        // Ignore socket teardown errors
      }
      this.sock = null;
    }
  }

  async connect(options?: { forceFreshQr?: boolean }): Promise<WhatsAppBridgeSnapshot> {
    if (!this.authDir) {
      throw new Error('WhatsApp bridge has not been configured.');
    }

    if (this.status === 'connected' && this.sock && !options?.forceFreshQr) {
      return this.getSnapshot();
    }

    if (this.connectingPromise && !options?.forceFreshQr) {
      return this.connectingPromise;
    }

    this.connectingPromise = this.performConnect(Boolean(options?.forceFreshQr)).finally(() => {
      this.connectingPromise = null;
    });

    return this.connectingPromise;
  }

  private async performConnect(forceFreshQr: boolean): Promise<WhatsAppBridgeSnapshot> {
    this.clearReconnectTimer();
    this.manualDisconnect = false;
    this.lastError = null;

    if (forceFreshQr) {
      this.cleanupSocket();
      this.wipeAuthDir();
    } else if (this.sock) {
      this.cleanupSocket();
    }

    fs.mkdirSync(this.authDir, { recursive: true });
    this.status = 'connecting';
    this.qrDataUrl = null;
    this.qrUpdatedAt = null;
    this.emitStatus();

    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      let version: [number, number, number] | undefined;
      try {
        const waWebLatest = await Promise.race([
          fetchLatestWaWebVersion(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
        ]);
        if (waWebLatest && Array.isArray(waWebLatest.version)) {
          version = waWebLatest.version;
        }
      } catch {
        version = undefined;
      }
      if (!version) {
        try {
          const fallbackLatest = await Promise.race([
            fetchLatestBaileysVersion(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
          ]);
          if (fallbackLatest && Array.isArray(fallbackLatest.version)) {
            version = fallbackLatest.version;
          }
        } catch {
          version = undefined;
        }
      }

      const sock = makeWASocket({
        auth: state,
        ...(version ? { version } : {}),
        logger: this.logger,
        browser: Browsers.ubuntu('Chrome'),
        syncFullHistory: false,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
      });

      this.sock = sock;

      sock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch {
          // Ignore transient credential flush error
        }
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const dataUrl = await QRCode.toDataURL(qr, {
              width: 280,
              margin: 2,
              color: { dark: '#0f172a', light: '#ffffff' },
            });
            this.qrDataUrl = dataUrl;
            this.qrUpdatedAt = new Date().toISOString();
            this.status = 'qr_ready';
            this.lastError = null;
            this.emitStatus();
          } catch (err) {
            this.lastError = err instanceof Error ? err.message : 'Failed to render QR code.';
            this.emitStatus();
          }
        }

        if (connection === 'open') {
          this.reconnectAttempts = 0;
          this.qrDataUrl = null;
          this.qrUpdatedAt = null;
          this.lastError = null;
          const userId = sock.user?.id || '';
          const digits = normalizeWhatsAppPhone(userId);
          this.connectedPhone = digits ? `+${digits}` : userId || null;
          this.connectedName = sock.user?.name || 'Linked WhatsApp Account';
          this.status = 'connected';
          this.emitStatus();
        }

        if (connection === 'close') {
          const statusCode = (
            lastDisconnect?.error as { output?: { statusCode?: number } } | undefined
          )?.output?.statusCode;
          const errMsg =
            (lastDisconnect?.error as { message?: string } | undefined)?.message ||
            'WhatsApp Web connection closed.';

          this.cleanupSocket();

          if (this.manualDisconnect) {
            this.status = 'disconnected';
            this.qrDataUrl = null;
            this.connectedPhone = null;
            this.connectedName = null;
            this.emitStatus();
            return;
          }

          if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
            this.wipeAuthDir();
            this.status = 'disconnected';
            this.qrDataUrl = null;
            this.connectedPhone = null;
            this.connectedName = null;
            this.lastError = 'WhatsApp device was logged out or unlinked. Click Connect to generate a new QR code.';
            this.emitStatus();
            return;
          }

          // Status 515 (restartRequired) happens normally right after scanning a QR code
          const isRestartRequired = statusCode === DisconnectReason.restartRequired || statusCode === 515;
          if (isRestartRequired || this.reconnectAttempts < 5) {
            this.reconnectAttempts += 1;
            this.status = 'reconnecting';
            this.lastError = isRestartRequired ? null : `Reconnecting to WhatsApp Web (${this.reconnectAttempts}/5)...`;
            this.emitStatus();
            const delayMs = isRestartRequired ? 1000 : Math.min(12000, 2000 * this.reconnectAttempts);
            this.reconnectTimer = setTimeout(() => {
              void this.connect().catch(() => {
                // Handled by connect error state
              });
            }, delayMs);
            return;
          }

          this.status = 'error';
          this.qrDataUrl = null;
          this.lastError = errMsg;
          this.emitStatus();
        }
      });

      sock.ev.on('messages.upsert', async (event) => {
        if (this.sock !== sock) return;
        if (event.type !== 'notify') return;

        for (const msg of event.messages || []) {
          try {
            if (!msg.key || msg.key.fromMe) continue;
            if (!msg.key.remoteJid || msg.key.remoteJid === 'status@broadcast') continue;

            const content = unwrapMessageContent(msg);
            if (!content) continue;

            // Skip protocol / reaction / receipt notifications
            if (content.protocolMessage || content.reactionMessage || content.senderKeyDistributionMessage) {
              if (!content.conversation && !content.extendedTextMessage && !content.imageMessage && !content.audioMessage && !content.documentMessage) {
                continue;
              }
            }

            const { phoneDigits, replyJid, isGroup } = resolveSenderPhoneDigits(msg);
            const waMessageId = msg.key.id || `wa-${Date.now()}`;
            const pushName = (msg.pushName || '').trim();

            let text = '';
            let mediaKind: 'image' | 'audio' | 'document' | undefined;
            let mediaBuffer: Buffer | undefined;
            let mediaMimeType: string | undefined;
            let mediaFileName: string | undefined;

            if (typeof content.conversation === 'string') {
              text = content.conversation.trim();
            } else if (content.extendedTextMessage && typeof (content.extendedTextMessage as { text?: unknown }).text === 'string') {
              text = ((content.extendedTextMessage as { text: string }).text || '').trim();
            } else if (content.imageMessage) {
              const img = content.imageMessage as { caption?: string; mimetype?: string; fileLength?: number | { toNumber?: () => number } };
              text = (img.caption || '').trim();
              mediaKind = 'image';
              mediaMimeType = img.mimetype || 'image/jpeg';
              mediaFileName = `whatsapp-photo-${Date.now()}.jpg`;
              const sizeNum = typeof img.fileLength === 'number' ? img.fileLength : img.fileLength?.toNumber?.() ?? 0;
              if (sizeNum <= MAX_INBOUND_MEDIA_BYTES) {
                const downloaded = await downloadMediaMessage(msg, 'buffer', {}, { logger: this.logger, reuploadRequest: sock.updateMediaMessage });
                if (Buffer.isBuffer(downloaded) && downloaded.length <= MAX_INBOUND_MEDIA_BYTES) {
                  mediaBuffer = downloaded;
                }
              }
            } else if (content.audioMessage) {
              const aud = content.audioMessage as { mimetype?: string; fileLength?: number | { toNumber?: () => number } };
              mediaKind = 'audio';
              mediaMimeType = aud.mimetype || 'audio/ogg';
              mediaFileName = `whatsapp-voice-${Date.now()}.ogg`;
              const sizeNum = typeof aud.fileLength === 'number' ? aud.fileLength : aud.fileLength?.toNumber?.() ?? 0;
              if (sizeNum <= MAX_INBOUND_MEDIA_BYTES) {
                const downloaded = await downloadMediaMessage(msg, 'buffer', {}, { logger: this.logger, reuploadRequest: sock.updateMediaMessage });
                if (Buffer.isBuffer(downloaded) && downloaded.length <= MAX_INBOUND_MEDIA_BYTES) {
                  mediaBuffer = downloaded;
                }
              }
            } else if (content.documentMessage) {
              const doc = content.documentMessage as { caption?: string; mimetype?: string; fileName?: string; fileLength?: number | { toNumber?: () => number } };
              text = (doc.caption || '').trim();
              mediaKind = 'document';
              mediaMimeType = doc.mimetype || 'application/pdf';
              mediaFileName = (doc.fileName || `whatsapp-doc-${Date.now()}.pdf`).replace(/[^\w.\-() ]+/g, '_').slice(0, 120);
              const sizeNum = typeof doc.fileLength === 'number' ? doc.fileLength : doc.fileLength?.toNumber?.() ?? 0;
              if (sizeNum <= MAX_INBOUND_MEDIA_BYTES) {
                const downloaded = await downloadMediaMessage(msg, 'buffer', {}, { logger: this.logger, reuploadRequest: sock.updateMediaMessage });
                if (Buffer.isBuffer(downloaded) && downloaded.length <= MAX_INBOUND_MEDIA_BYTES) {
                  mediaBuffer = downloaded;
                }
              }
            }

            if (!text && !mediaKind) continue;

            if (this.inboundHandler) {
              await this.inboundHandler({
                waMessageId,
                replyJid,
                senderPhoneDigits: phoneDigits,
                senderDisplayPhone: phoneDigits ? `+${phoneDigits}` : (msg.key.remoteJid || 'Unknown'),
                pushName,
                isGroup,
                text,
                mediaKind,
                mediaBuffer,
                mediaMimeType,
                mediaFileName,
                receivedAtIso: new Date().toISOString(),
              });
            }
          } catch (err) {
            console.error('[WhatsAppBridge] Failed to process inbound message:', err);
          }
        }
      });

      // Wait briefly (up to 4s) for either QR or open connection so the HTTP response often returns the QR immediately
      const waitStart = Date.now();
      while (
        Date.now() - waitStart < 4000 &&
        this.status === 'connecting' &&
        !this.qrDataUrl
      ) {
        await new Promise((r) => setTimeout(r, 200));
      }

      return this.getSnapshot();
    } catch (err) {
      this.cleanupSocket();
      this.status = 'error';
      this.qrDataUrl = null;
      this.lastError = err instanceof Error ? err.message : 'Unable to connect to WhatsApp Web.';
      this.emitStatus();
      return this.getSnapshot();
    }
  }

  async disconnect(clearAuth = true): Promise<WhatsAppBridgeSnapshot> {
    this.clearReconnectTimer();
    this.manualDisconnect = true;
    this.reconnectAttempts = 0;

    if (clearAuth && this.sock && this.status === 'connected') {
      try {
        await this.sock.logout();
      } catch {
        // Continue disconnecting even if remote logout fails
      }
    }

    this.cleanupSocket();

    if (clearAuth) {
      this.wipeAuthDir();
    }

    this.status = 'disconnected';
    this.qrDataUrl = null;
    this.qrUpdatedAt = null;
    this.connectedPhone = null;
    this.connectedName = null;
    this.lastError = null;
    this.emitStatus();
    return this.getSnapshot();
  }

  async sendText(targetPhoneOrJid: string, text: string): Promise<{ messageId: string; jid: string }> {
    if (!this.sock || this.status !== 'connected') {
      throw new Error('WhatsApp Web is not connected. Scan the QR code first to link your WhatsApp account.');
    }
    const cleanText = String(text || '').trim().slice(0, 4000);
    if (!cleanText) {
      throw new Error('Message text cannot be empty.');
    }

    let jid = targetPhoneOrJid.trim();
    if (!jid.includes('@')) {
      const digits = normalizeWhatsAppPhone(jid);
      if (!isValidWhatsAppPhoneDigits(digits)) {
        throw new Error('Invalid recipient phone number. Include full international country code (e.g., +971501234567).');
      }
      jid = `${digits}@s.whatsapp.net`;
    }

    const sent = await this.sock.sendMessage(jid, { text: cleanText });
    return {
      messageId: sent?.key?.id || `wa-out-${Date.now()}`,
      jid,
    };
  }

  private wipeAuthDir() {
    if (!this.authDir) return;
    try {
      if (fs.existsSync(this.authDir)) {
        fs.rmSync(this.authDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}

export const whatsappBridge = new WhatsAppWebBridge();
