import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  InboxChannel,
  PaymentProvider,
  PaymentSmsInboxRecord,
  PaymentTransactionRecord,
  WhatsAppChatThread,
  WhatsAppInboxMessage,
} from '../../shared/types.ts';
import { getTenantDir } from '../config/store.ts';

function getPaymentsPath(uid: string): string {
  return path.join(getTenantDir(uid), 'payments.json');
}

function getPaymentSmsPath(uid: string): string {
  return path.join(getTenantDir(uid), 'payment_sms_inbox.json');
}

function getWhatsAppInboxPath(uid: string): string {
  return path.join(getTenantDir(uid), 'whatsapp_inbox.json');
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function normalizeTrxId(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 24);
}

export function detectPaymentProviderFromText(
  text: string,
  senderHeader?: string
): PaymentProvider {
  const hay = `${senderHeader || ''} ${text || ''}`.toLowerCase();
  if (hay.includes('nagad') || hay.includes('নগদ')) return 'nagad';
  if (hay.includes('rocket') || hay.includes('রকেট') || hay.includes('dbbl')) {
    return 'rocket';
  }
  if (hay.includes('bkash') || hay.includes('বিকাশ')) return 'bkash';
  return 'bkash';
}

export interface ParsedPaymentSms {
  provider: PaymentProvider;
  trxId: string;
  amount: number;
  senderPhone?: string;
}

/**
 * Parses Bangladesh bKash / Nagad / Rocket SMS formats:
 * - "You have received Tk 800.00 from 01711000001. Fee Tk 0.00. Balance Tk ... TrxID BGH4X92K10 at ..."
 * - "Cash In Tk 500.00 from 018... TrxID ... "
 * - "Money Received. Amount: Tk 1000.00 Sender: 019... Ref: ... TxnID: 72AB91K2"
 */
export function parseMobileBankingSms(
  rawText: string,
  senderHeader?: string
): ParsedPaymentSms | null {
  const text = String(rawText || '').trim();
  if (!text) return null;

  const trxMatch = text.match(
    /(?:trx\s*id|trxid|txnid|txn\s*id|trans(?:action)?\s*id)\s*[:=#-]?\s*([A-Z0-9]{6,20})/i
  );
  let trxId = trxMatch?.[1] ? normalizeTrxId(trxMatch[1]) : '';
  if (!trxId) {
    const tokens = text.match(/\b[A-Z0-9]{8,14}\b/gi) || [];
    const candidate = tokens.find(
      (t) => /[A-Z]/i.test(t) && /\d/.test(t) && !/^01\d+$/.test(t)
    );
    if (candidate) trxId = normalizeTrxId(candidate);
  }
  if (!trxId || trxId.length < 6) return null;

  const amountMatch =
    text.match(
      /(?:received|cash\s*in|payment|amount|paid|tk|bdt|৳)\s*[:=#-]?\s*(?:tk|bdt|৳)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i
    ) || text.match(/(?:tk|bdt|৳)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i);

  const amountNum = amountMatch?.[1]
    ? Number(amountMatch[1].replace(/,/g, ''))
    : 0;
  const amount = Number.isFinite(amountNum) && amountNum > 0 ? amountNum : 0;

  const phoneMatch = text.match(/(?:\+?88)?(01[3-9]\d{8})/);
  const senderPhone = phoneMatch ? phoneMatch[1] : undefined;

  return {
    provider: detectPaymentProviderFromText(text, senderHeader),
    trxId,
    amount,
    ...(senderPhone ? { senderPhone } : {}),
  };
}

export function loadPayments(uid: string): PaymentTransactionRecord[] {
  const filePath = getPaymentsPath(uid);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as PaymentTransactionRecord[]) : [];
  } catch {
    return [];
  }
}

export function savePayments(
  uid: string,
  items: PaymentTransactionRecord[]
): PaymentTransactionRecord[] {
  const trimmed = items.slice(0, 500);
  writeJsonAtomic(getPaymentsPath(uid), trimmed);
  return trimmed;
}

export function loadPaymentSmsInbox(uid: string): PaymentSmsInboxRecord[] {
  const filePath = getPaymentSmsPath(uid);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as PaymentSmsInboxRecord[]) : [];
  } catch {
    return [];
  }
}

export function savePaymentSmsInbox(
  uid: string,
  items: PaymentSmsInboxRecord[]
): PaymentSmsInboxRecord[] {
  const trimmed = items.slice(0, 500);
  writeJsonAtomic(getPaymentSmsPath(uid), trimmed);
  return trimmed;
}

export function loadWhatsAppInbox(uid: string): WhatsAppChatThread[] {
  const filePath = getWhatsAppInboxPath(uid);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed)
      ? (parsed as WhatsAppChatThread[]).map((thread) => ({
          ...thread,
          channel:
            thread.channel === 'webchat' || thread.channel === 'messenger'
              ? thread.channel
              : 'whatsapp',
        }))
      : [];
  } catch {
    return [];
  }
}

export function saveWhatsAppInbox(
  uid: string,
  threads: WhatsAppChatThread[]
): WhatsAppChatThread[] {
  const sanitized = threads
    .slice(0, 80)
    .map((thread) => ({
      ...thread,
      channel:
        thread.channel === 'webchat' || thread.channel === 'messenger'
          ? thread.channel
          : ('whatsapp' as InboxChannel),
      messages: (thread.messages || []).slice(-40).map((m) => ({
        ...m,
        mediaDataUrl:
          m.mediaDataUrl && m.mediaDataUrl.length <= 2_200_000
            ? m.mediaDataUrl
            : undefined,
      })),
    }))
    .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt));

  writeJsonAtomic(getWhatsAppInboxPath(uid), sanitized);
  return sanitized;
}

export function appendMessageToWhatsAppInbox(
  threads: WhatsAppChatThread[],
  params: {
    threadId: string;
    channel?: InboxChannel;
    externalId?: string;
    customerName: string;
    phoneNumber: string;
    username?: string;
    message: WhatsAppInboxMessage;
    incrementUnread?: boolean;
    clearUnread?: boolean;
  }
): WhatsAppChatThread[] {
  const idx = threads.findIndex((t) => t.threadId === params.threadId);
  const preview = params.message.text
    ? params.message.text.slice(0, 110)
    : params.message.mediaDataUrl
      ? '[Image Attachment]'
      : '';
  const resolvedChannel: InboxChannel =
    params.channel ||
    params.message.channel ||
    (params.threadId.startsWith('web_')
      ? 'webchat'
      : params.threadId.startsWith('fb_')
        ? 'messenger'
        : 'whatsapp');

  if (idx === -1) {
    const fresh: WhatsAppChatThread = {
      threadId: params.threadId,
      channel: resolvedChannel,
      ...(params.externalId ? { externalId: params.externalId } : {}),
      customerName: params.customerName || params.phoneNumber || params.threadId,
      phoneNumber: params.phoneNumber || '',
      ...(params.username ? { username: params.username } : {}),
      aiPaused: false,
      unreadCount: params.incrementUnread ? 1 : 0,
      lastMessageAt: params.message.timestamp,
      lastMessagePreview: preview,
      messages: [params.message],
    };
    return [fresh, ...threads];
  }

  const existing = threads[idx];
  const updated: WhatsAppChatThread = {
    ...existing,
    channel: existing.channel || resolvedChannel,
    ...(params.externalId || existing.externalId
      ? { externalId: params.externalId || existing.externalId }
      : {}),
    customerName:
      params.customerName && params.customerName !== existing.phoneNumber
        ? params.customerName
        : existing.customerName,
    phoneNumber: params.phoneNumber || existing.phoneNumber,
    ...(params.username ? { username: params.username } : {}),
    unreadCount: params.clearUnread
      ? 0
      : params.incrementUnread
        ? (existing.unreadCount || 0) + 1
        : existing.unreadCount || 0,
    lastMessageAt: params.message.timestamp,
    lastMessagePreview: preview,
    messages: [...(existing.messages || []).slice(-39), params.message],
  };

  return [updated, ...threads.filter((_, i) => i !== idx)];
}
