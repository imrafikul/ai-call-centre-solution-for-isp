import fs from 'fs';
import path from 'path';
import type { WASocket } from '@whiskeysockets/baileys';
import type {
  WhatsAppConnectionState,
  WhatsAppSessionSnapshot,
} from '../../shared/types.ts';
import { normalizeBdWhatsAppDigits } from '../../shared/messagingLinks.ts';
import { getTenantDir } from '../config/store.ts';

export interface IncomingWhatsAppMessage {
  id: string;
  replyJid: string;
  senderPhone: string;
  pushName: string;
  text: string;
  timestampMs: number;
  mediaDataUrl?: string;
  mediaType?: 'image' | 'document';
}

type StatusListener = (snapshot: WhatsAppSessionSnapshot) => void;
type IncomingMessageListener = (msg: IncomingWhatsAppMessage) => void;

const silentLogger = {
  level: 'silent',
  child() {
    return this;
  },
  trace() {},
  debug() {},
  info() {},
  warn() {},
  error() {},
};

function parsePhoneFromJid(jid?: string | null): string | null {
  if (!jid) return null;
  const raw = jid.split('@')[0]?.split(':')[0]?.replace(/[^\d]/g, '') || '';
  if (!raw) return null;
  return `+${raw}`;
}

export class TenantWhatsAppSession {
  private readonly uid: string;
  private readonly authDir: string;
  private sock: WASocket | null = null;
  private state: WhatsAppConnectionState = 'disconnected';
  private qrDataUrl: string | null = null;
  private phoneNumber: string | null = null;
  private pushName: string | null = null;
  private lastError: string | null = null;
  private updatedAt: string = new Date().toISOString();
  private listeners = new Set<StatusListener>();
  private messageListeners = new Set<IncomingMessageListener>();
  private connectInFlight: Promise<WhatsAppSessionSnapshot> | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private manualDisconnect = false;
  private destroyed = false;
  private wasEverOpen = false;
  private qrCount = 0;
  private reconnectAttempts = 0;

  constructor(uid: string) {
    this.uid = uid;
    this.authDir = path.join(getTenantDir(uid), 'whatsapp-auth');
  }

  getSnapshot(): WhatsAppSessionSnapshot {
    return {
      state: this.state,
      qrDataUrl: this.qrDataUrl,
      phoneNumber: this.phoneNumber,
      pushName: this.pushName,
      lastError: this.lastError,
      updatedAt: this.updatedAt,
    };
  }

  isConnected(): boolean {
    return this.state === 'connected' && this.sock !== null;
  }

  hasSavedCredentials(): boolean {
    return fs.existsSync(path.join(this.authDir, 'creds.json'));
  }

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onIncomingMessage(listener: IncomingMessageListener): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  private emitUpdate(
    patch: Partial<Omit<WhatsAppSessionSnapshot, 'updatedAt'>>
  ) {
    if (patch.state !== undefined) this.state = patch.state;
    if (patch.qrDataUrl !== undefined) this.qrDataUrl = patch.qrDataUrl;
    if (patch.phoneNumber !== undefined) this.phoneNumber = patch.phoneNumber;
    if (patch.pushName !== undefined) this.pushName = patch.pushName;
    if (patch.lastError !== undefined) this.lastError = patch.lastError;
    this.updatedAt = new Date().toISOString();
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // ignore listener failures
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
        this.sock.end(undefined);
      } catch {
        // ignore socket close errors
      }
      this.sock = null;
    }
  }

  private wipeAuthFolder() {
    try {
      if (fs.existsSync(this.authDir)) {
        fs.rmSync(this.authDir, { recursive: true, force: true });
      }
    } catch {
      // ignore fs cleanup error
    }
  }

  async connect(freshQr = false): Promise<WhatsAppSessionSnapshot> {
    if (this.destroyed) return this.getSnapshot();
    if (!freshQr && this.isConnected()) {
      return this.getSnapshot();
    }
    if (this.connectInFlight) {
      return this.connectInFlight;
    }

    this.connectInFlight = (async () => {
      this.clearReconnectTimer();
      this.manualDisconnect = false;
      this.qrCount = 0;
      this.reconnectAttempts = 0;

      if (freshQr) {
        this.cleanupSocket();
        this.wipeAuthFolder();
      }

      await this.openSocket();
      return this.getSnapshot();
    })();

    try {
      return await this.connectInFlight;
    } finally {
      this.connectInFlight = null;
    }
  }

  private async openSocket(): Promise<void> {
    if (this.destroyed || this.manualDisconnect) return;
    this.cleanupSocket();

    this.emitUpdate({
      state: 'connecting',
      qrDataUrl: null,
      lastError: null,
    });

    try {
      fs.mkdirSync(this.authDir, { recursive: true, mode: 0o700 });
      const baileys = await import('@whiskeysockets/baileys');
      const qrMod = await import('qrcode');
      const toDataUrl =
        qrMod.toDataURL ||
        (qrMod as unknown as { default?: { toDataURL?: typeof qrMod.toDataURL } })
          .default?.toDataURL;

      const { state, saveCreds } = await baileys.useMultiFileAuthState(
        this.authDir
      );

      let waVersion: [number, number, number] | undefined;
      try {
        const fetched = await baileys.fetchLatestWaWebVersion({
          signal: AbortSignal.timeout(4000),
        });
        if (!fetched.error && Array.isArray(fetched.version)) {
          waVersion = fetched.version;
        }
      } catch {
        waVersion = undefined;
      }

      const sock = baileys.makeWASocket({
        ...(waVersion ? { version: waVersion } : {}),
        auth: state,
        logger: silentLogger,
        browser: baileys.Browsers.ubuntu('Chrome'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 30_000,
      });

      this.sock = sock;
      this.wasEverOpen = Boolean(sock.authState?.creds?.registered);

      sock.ev.on('creds.update', async () => {
        try {
          await saveCreds();
        } catch {
          // ignore credential write error
        }
      });

      sock.ev.on('messages.upsert', async (upsert) => {
        if (this.sock !== sock || this.destroyed) return;
        if (upsert.type !== 'notify') return;
        const nowMs = Date.now();
        for (const msg of upsert.messages || []) {
          if (!msg.key || msg.key.fromMe) continue;
          const remoteJid = msg.key.remoteJid || '';
          if (
            !remoteJid ||
            remoteJid === 'status@broadcast' ||
            remoteJid.endsWith('@g.us') ||
            remoteJid.endsWith('@newsletter') ||
            remoteJid.endsWith('@broadcast')
          ) {
            continue;
          }
          const rawTs = msg.messageTimestamp as
            | number
            | { low?: number; toNumber?: () => number }
            | undefined;
          const tsSec =
            typeof rawTs === 'number'
              ? rawTs
              : typeof rawTs?.toNumber === 'function'
                ? rawTs.toNumber()
                : typeof rawTs?.low === 'number'
                  ? rawTs.low
                  : 0;
          if (tsSec > 0 && nowMs - tsSec * 1000 > 120_000) {
            continue;
          }

          const content = msg.message;
          const rawText = (
            content?.conversation ||
            content?.extendedTextMessage?.text ||
            content?.imageMessage?.caption ||
            content?.videoMessage?.caption ||
            content?.documentMessage?.caption ||
            ''
          ).trim();

          let mediaDataUrl: string | undefined;
          let mediaType: 'image' | 'document' | undefined;
          if (content?.imageMessage) {
            mediaType = 'image';
            try {
              const downloaded = await baileys.downloadMediaMessage(
                msg as never,
                'buffer',
                {}
              );
              if (Buffer.isBuffer(downloaded) && downloaded.length > 0 && downloaded.length <= 1_500_000) {
                const rawMime = String(content.imageMessage.mimetype || 'image/jpeg').split(';')[0].trim();
                const safeMime = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(rawMime)
                  ? rawMime.toLowerCase()
                  : 'image/jpeg';
                mediaDataUrl = `data:${safeMime};base64,${downloaded.toString('base64')}`;
              }
            } catch {
              // keep caption/placeholder if media download fails
            }
          } else if (content?.documentMessage) {
            mediaType = 'document';
          }

          const text = rawText || (mediaType === 'image' ? '[Photo / Screenshot sent]' : '');
          if (!text && !mediaDataUrl) continue;

          const altJid = (msg.key as { remoteJidAlt?: string }).remoteJidAlt;
          const senderPhone =
            parsePhoneFromJid(altJid) ||
            parsePhoneFromJid(
              remoteJid.endsWith('@s.whatsapp.net') ? remoteJid : null
            ) ||
            '';

          const incoming: IncomingWhatsAppMessage = {
            id: msg.key.id || `${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
            replyJid: remoteJid,
            senderPhone,
            pushName: (msg.pushName || '').trim(),
            text,
            timestampMs: tsSec > 0 ? tsSec * 1000 : nowMs,
            ...(mediaDataUrl ? { mediaDataUrl } : {}),
            ...(mediaType ? { mediaType } : {}),
          };

          for (const listener of this.messageListeners) {
            try {
              listener(incoming);
            } catch {
              // ignore listener errors
            }
          }
        }
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock || this.destroyed) return;

        if (update.qr) {
          this.qrCount += 1;
          try {
            const dataUrl = toDataUrl
              ? await toDataUrl(update.qr, { width: 260, margin: 2 })
              : null;
            this.emitUpdate({
              state: 'qr',
              qrDataUrl: dataUrl,
              lastError: null,
            });
          } catch (err) {
            this.emitUpdate({
              state: 'error',
              qrDataUrl: null,
              lastError:
                err instanceof Error
                  ? err.message
                  : 'Failed rendering WhatsApp QR image.',
            });
          }
        }

        if (update.connection === 'open') {
          this.wasEverOpen = true;
          this.reconnectAttempts = 0;
          this.qrCount = 0;
          this.emitUpdate({
            state: 'connected',
            qrDataUrl: null,
            phoneNumber: parsePhoneFromJid(sock.user?.id) || this.phoneNumber,
            pushName: sock.user?.name || this.pushName || 'WhatsApp Linked',
            lastError: null,
          });
          return;
        }

        if (update.connection === 'close') {
          this.sock = null;
          if (this.manualDisconnect || this.destroyed) {
            this.emitUpdate({
              state: 'disconnected',
              qrDataUrl: null,
            });
            return;
          }

          const statusCode = (
            update.lastDisconnect?.error as {
              output?: { statusCode?: number };
            }
          )?.output?.statusCode;

          if (
            statusCode === baileys.DisconnectReason.loggedOut ||
            statusCode === 401
          ) {
            this.wipeAuthFolder();
            this.wasEverOpen = false;
            this.emitUpdate({
              state: 'disconnected',
              qrDataUrl: null,
              phoneNumber: null,
              pushName: null,
              lastError:
                'WhatsApp was unlinked from your phone. Click Connect WhatsApp to scan a new QR code.',
            });
            return;
          }

          if (statusCode === baileys.DisconnectReason.restartRequired) {
            this.clearReconnectTimer();
            this.reconnectTimer = setTimeout(() => {
              void this.openSocket();
            }, 1000);
            return;
          }

          if (!this.wasEverOpen && this.qrCount >= 3) {
            this.emitUpdate({
              state: 'disconnected',
              qrDataUrl: null,
              lastError:
                'QR code expired before scanning. Click Connect WhatsApp to generate a new QR.',
            });
            return;
          }

          if (this.reconnectAttempts < 5) {
            this.reconnectAttempts += 1;
            const delayMs = 2500 * this.reconnectAttempts;
            this.emitUpdate({
              state: 'connecting',
              qrDataUrl: null,
              lastError: null,
            });
            this.clearReconnectTimer();
            this.reconnectTimer = setTimeout(() => {
              void this.openSocket();
            }, delayMs);
            return;
          }

          this.emitUpdate({
            state: 'error',
            qrDataUrl: null,
            lastError:
              update.lastDisconnect?.error?.message ||
              'WhatsApp Web connection closed. Click Connect WhatsApp to retry.',
          });
        }
      });
    } catch (err) {
      this.sock = null;
      this.emitUpdate({
        state: 'error',
        qrDataUrl: null,
        lastError:
          err instanceof Error
            ? err.message
            : 'Failed initializing WhatsApp Web session.',
      });
    }
  }

  async disconnect(clearSession = true): Promise<WhatsAppSessionSnapshot> {
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    if (clearSession && this.sock && this.state === 'connected') {
      try {
        await this.sock.logout();
      } catch {
        // ignore logout failure on close
      }
    }
    this.cleanupSocket();
    if (clearSession) {
      this.wipeAuthFolder();
      this.wasEverOpen = false;
    }
    this.emitUpdate({
      state: 'disconnected',
      qrDataUrl: null,
      ...(clearSession ? { phoneNumber: null, pushName: null } : {}),
      lastError: null,
    });
    return this.getSnapshot();
  }

  async shutdown(): Promise<void> {
    this.destroyed = true;
    await this.disconnect(false);
  }

  async sendText(
    phoneNumberOrJid: string,
    text: string
  ): Promise<{ messageId?: string; jid: string }> {
    if (!this.sock || this.state !== 'connected') {
      throw new Error(
        'WhatsApp QR session is not connected. Scan the QR code in Configuration first.'
      );
    }

    const raw = String(phoneNumberOrJid || '').trim();
    if (raw.includes('@')) {
      const sent = await this.sock.sendMessage(raw, { text });
      return {
        messageId: sent?.key?.id || undefined,
        jid: raw,
      };
    }

    const digits = normalizeBdWhatsAppDigits(raw);
    if (!digits || digits.length < 8) {
      throw new Error('Invalid customer phone number for WhatsApp.');
    }

    let targetJid = `${digits}@s.whatsapp.net`;
    try {
      const check = await this.sock.onWhatsApp(digits);
      if (Array.isArray(check) && check.length > 0) {
        if (check[0]?.exists === false) {
          throw new Error(
            `Number ${phoneNumberOrJid} is not registered on WhatsApp.`
          );
        }
        if (check[0]?.jid) {
          targetJid = check[0].jid;
        }
      }
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.includes('not registered on WhatsApp')
      ) {
        throw err;
      }
      // fallback cleanly to standard @s.whatsapp.net JID if lookup times out
    }

    const sent = await this.sock.sendMessage(targetJid, { text });
    return {
      messageId: sent?.key?.id || undefined,
      jid: targetJid,
    };
  }
}

const sessionRegistry = new Map<string, TenantWhatsAppSession>();

export function getTenantWhatsAppSession(uid: string): TenantWhatsAppSession {
  let existing = sessionRegistry.get(uid);
  if (!existing) {
    existing = new TenantWhatsAppSession(uid);
    sessionRegistry.set(uid, existing);
  }
  return existing;
}
