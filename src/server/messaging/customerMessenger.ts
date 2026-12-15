import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  CustomerMessageChannel,
  CustomerMessageLog,
  MessagingConfig,
} from '../../shared/types.ts';
import {
  buildSmsLink,
  buildWhatsAppLink,
  getDefaultPaymentTemplate,
  getDefaultTicketTemplate,
  normalizeBdSmsTarget,
  normalizeBdWhatsAppDigits,
  renderCustomerTemplate,
  type TemplateContext,
} from '../../shared/messagingLinks.ts';
import { getTenantDir } from '../config/store.ts';

function getMessagesPath(uid: string): string {
  return path.join(getTenantDir(uid), 'messages.json');
}

export function loadCustomerMessages(uid: string): CustomerMessageLog[] {
  const filePath = getMessagesPath(uid);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CustomerMessageLog[]) : [];
  } catch {
    return [];
  }
}

export function saveCustomerMessages(
  uid: string,
  messages: CustomerMessageLog[]
): CustomerMessageLog[] {
  const filePath = getMessagesPath(uid);
  const trimmed = messages.slice(0, 300);
  fs.writeFileSync(filePath, JSON.stringify(trimmed, null, 2), {
    mode: 0o600,
  });
  return trimmed;
}

export function clearCustomerMessagesFile(uid: string): CustomerMessageLog[] {
  return saveCustomerMessages(uid, []);
}

export function getDefaultMessagingConfig(): MessagingConfig {
  return {
    whatsappAutoAfterCall: false,
    smsAutoAfterCall: false,
    whatsappAiBotEnabled: false,
    reminderFunnelEnabled: false,
    reminderWaDaysBefore: 3,
    reminderSmsDaysBefore: 1,
    whatsappWebhookUrl: '',
    whatsappWebhookSecret: '',
    smsGatewayUrl: '',
    smsGatewaySecret: '',
    smsGatewayMethod: 'POST',
    bkashMerchantNumber: '',
    nagadNumber: '',
    paymentMessageTemplate: getDefaultPaymentTemplate(),
    ticketMessageTemplate: getDefaultTicketTemplate(),
    csatFollowUpEnabled: true,
    csatDelayMinutes: 2,
    csatOnCallEndEnabled: true,
    webchatEnabled: true,
    webchatTitle: 'Live ISP Support Chat',
    webchatWelcomeMessage:
      'আসসালামু আলাইকুম! আমি AI সাপোর্ট অ্যাসিস্ট্যান্ট। ইন্টারনেট লাইন, প্যাকেজ, বিল বা যেকোনো সমস্যায় আমাকে মেসেজ করুন।',
    messengerEnabled: false,
    messengerAiBotEnabled: true,
    messengerPageId: '',
    messengerPageName: '',
    messengerVerifyToken: `isp_fb_${crypto.randomBytes(6).toString('hex')}`,
    messengerPageAccessToken: '',
    messengerAppSecret: '',
  };
}

export function sanitizeMessagingConfig(
  input: Partial<MessagingConfig> | undefined,
  fallback: MessagingConfig = getDefaultMessagingConfig()
): MessagingConfig {
  if (!input || typeof input !== 'object') return fallback;
  const cleanUrl = (val: unknown, fb: string): string => {
    if (typeof val !== 'string') return fb;
    const trimmed = val.trim().slice(0, 500);
    if (!trimmed) return '';
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return fb;
      }
      return parsed.toString();
    } catch {
      return fb;
    }
  };
  const clampDays = (
    val: unknown,
    min: number,
    max: number,
    fb: number
  ): number => {
    if (val === undefined || val === null || val === '') return fb;
    const n = Number(val);
    if (!Number.isFinite(n)) return fb;
    return Math.max(min, Math.min(max, Math.round(n)));
  };

  return {
    whatsappAutoAfterCall:
      typeof input.whatsappAutoAfterCall === 'boolean'
        ? input.whatsappAutoAfterCall
        : fallback.whatsappAutoAfterCall,
    smsAutoAfterCall:
      typeof input.smsAutoAfterCall === 'boolean'
        ? input.smsAutoAfterCall
        : fallback.smsAutoAfterCall,
    whatsappAiBotEnabled:
      typeof input.whatsappAiBotEnabled === 'boolean'
        ? input.whatsappAiBotEnabled
        : fallback.whatsappAiBotEnabled,
    reminderFunnelEnabled:
      typeof input.reminderFunnelEnabled === 'boolean'
        ? input.reminderFunnelEnabled
        : fallback.reminderFunnelEnabled,
    reminderWaDaysBefore: clampDays(
      input.reminderWaDaysBefore,
      1,
      15,
      fallback.reminderWaDaysBefore ?? 3
    ),
    reminderSmsDaysBefore: clampDays(
      input.reminderSmsDaysBefore,
      0,
      10,
      fallback.reminderSmsDaysBefore ?? 1
    ),
    whatsappWebhookUrl:
      input.whatsappWebhookUrl !== undefined
        ? cleanUrl(input.whatsappWebhookUrl, fallback.whatsappWebhookUrl)
        : fallback.whatsappWebhookUrl,
    whatsappWebhookSecret:
      typeof input.whatsappWebhookSecret === 'string' &&
      input.whatsappWebhookSecret.trim().length > 0
        ? input.whatsappWebhookSecret.trim().slice(0, 200)
        : fallback.whatsappWebhookSecret,
    smsGatewayUrl:
      input.smsGatewayUrl !== undefined
        ? cleanUrl(input.smsGatewayUrl, fallback.smsGatewayUrl)
        : fallback.smsGatewayUrl,
    smsGatewaySecret:
      typeof input.smsGatewaySecret === 'string' &&
      input.smsGatewaySecret.trim().length > 0
        ? input.smsGatewaySecret.trim().slice(0, 200)
        : fallback.smsGatewaySecret,
    smsGatewayMethod:
      input.smsGatewayMethod === 'GET' || input.smsGatewayMethod === 'POST'
        ? input.smsGatewayMethod
        : fallback.smsGatewayMethod || 'POST',
    bkashMerchantNumber:
      typeof input.bkashMerchantNumber === 'string'
        ? input.bkashMerchantNumber.trim().slice(0, 40)
        : fallback.bkashMerchantNumber,
    nagadNumber:
      typeof input.nagadNumber === 'string'
        ? input.nagadNumber.trim().slice(0, 40)
        : fallback.nagadNumber,
    paymentMessageTemplate:
      typeof input.paymentMessageTemplate === 'string' &&
      input.paymentMessageTemplate.trim().length > 0
        ? input.paymentMessageTemplate.trim().slice(0, 1000)
        : fallback.paymentMessageTemplate || getDefaultPaymentTemplate(),
    ticketMessageTemplate:
      typeof input.ticketMessageTemplate === 'string' &&
      input.ticketMessageTemplate.trim().length > 0
        ? input.ticketMessageTemplate.trim().slice(0, 1000)
        : fallback.ticketMessageTemplate || getDefaultTicketTemplate(),
    csatFollowUpEnabled:
      typeof input.csatFollowUpEnabled === 'boolean'
        ? input.csatFollowUpEnabled
        : fallback.csatFollowUpEnabled ?? true,
    csatDelayMinutes: clampDays(
      input.csatDelayMinutes,
      0,
      1440,
      fallback.csatDelayMinutes ?? 2
    ),
    csatOnCallEndEnabled:
      typeof input.csatOnCallEndEnabled === 'boolean'
        ? input.csatOnCallEndEnabled
        : fallback.csatOnCallEndEnabled ?? true,
    webchatEnabled:
      typeof input.webchatEnabled === 'boolean'
        ? input.webchatEnabled
        : fallback.webchatEnabled ?? true,
    webchatTitle:
      typeof input.webchatTitle === 'string' && input.webchatTitle.trim().length > 0
        ? input.webchatTitle.trim().slice(0, 80)
        : fallback.webchatTitle || 'Live ISP Support Chat',
    webchatWelcomeMessage:
      typeof input.webchatWelcomeMessage === 'string' &&
      input.webchatWelcomeMessage.trim().length > 0
        ? input.webchatWelcomeMessage.trim().slice(0, 500)
        : fallback.webchatWelcomeMessage ||
          'আসসালামু আলাইকুম! আমি AI সাপোর্ট অ্যাসিস্ট্যান্ট। ইন্টারনেট লাইন, প্যাকেজ, বিল বা যেকোনো সমস্যায় আমাকে মেসেজ করুন।',
    messengerEnabled:
      typeof input.messengerEnabled === 'boolean'
        ? input.messengerEnabled
        : fallback.messengerEnabled ?? false,
    messengerAiBotEnabled:
      typeof input.messengerAiBotEnabled === 'boolean'
        ? input.messengerAiBotEnabled
        : fallback.messengerAiBotEnabled ?? true,
    messengerPageId:
      typeof input.messengerPageId === 'string'
        ? input.messengerPageId.trim().replace(/[^0-9]/g, '').slice(0, 40)
        : fallback.messengerPageId || '',
    messengerPageName:
      typeof input.messengerPageName === 'string'
        ? input.messengerPageName.trim().slice(0, 100)
        : fallback.messengerPageName || '',
    messengerVerifyToken:
      typeof input.messengerVerifyToken === 'string' &&
      input.messengerVerifyToken.trim().length >= 4
        ? input.messengerVerifyToken.trim().slice(0, 120)
        : fallback.messengerVerifyToken ||
          `isp_fb_${crypto.randomBytes(6).toString('hex')}`,
    messengerPageAccessToken:
      typeof input.messengerPageAccessToken === 'string' &&
      input.messengerPageAccessToken.trim().length > 0
        ? input.messengerPageAccessToken.trim().slice(0, 500)
        : fallback.messengerPageAccessToken || '',
    messengerAppSecret:
      typeof input.messengerAppSecret === 'string' &&
      input.messengerAppSecret.trim().length > 0
        ? input.messengerAppSecret.trim().slice(0, 200)
        : fallback.messengerAppSecret || '',
  };
}

function assertSafeGatewayUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Gateway URL must start with http:// or https://');
  }
  const host = url.hostname.toLowerCase();
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.internal')
  ) {
    throw new Error('Metadata hostnames are not allowed.');
  }
  return url;
}

async function postToWhatsAppWebhook(
  messaging: MessagingConfig,
  phoneNumber: string,
  customerName: string,
  text: string,
  username?: string
): Promise<void> {
  const url = assertSafeGatewayUrl(messaging.whatsappWebhookUrl);
  const digits = normalizeBdWhatsAppDigits(phoneNumber);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (messaging.whatsappWebhookSecret) {
    headers['Authorization'] = `Bearer ${messaging.whatsappWebhookSecret}`;
    headers['X-Api-Key'] = messaging.whatsappWebhookSecret;
  }

  // Compatible with WAHA (/api/sendText), Evolution API, Baileys REST, and custom webhooks
  const payload = {
    phone: digits,
    number: digits,
    to: digits,
    chatId: `${digits}@c.us`,
    customerName,
    username: username || '',
    text,
    message: text,
  };

  const res = await fetch(url.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `WhatsApp webhook returned HTTP ${res.status}${body ? `: ${body.slice(0, 120)}` : ''}`
    );
  }
}

async function dispatchToSmsGateway(
  messaging: MessagingConfig,
  phoneNumber: string,
  customerName: string,
  text: string
): Promise<void> {
  const baseUrl = assertSafeGatewayUrl(messaging.smsGatewayUrl);
  const target = normalizeBdSmsTarget(phoneNumber) || phoneNumber.trim();

  if (messaging.smsGatewayMethod === 'GET') {
    const reqUrl = new URL(baseUrl.toString());
    if (!reqUrl.searchParams.has('phone') && !reqUrl.searchParams.has('to') && !reqUrl.searchParams.has('number')) {
      reqUrl.searchParams.set('phone', target);
      reqUrl.searchParams.set('number', target);
    } else {
      if (reqUrl.searchParams.has('phone')) reqUrl.searchParams.set('phone', target);
      if (reqUrl.searchParams.has('to')) reqUrl.searchParams.set('to', target);
      if (reqUrl.searchParams.has('number')) reqUrl.searchParams.set('number', target);
    }
    if (reqUrl.searchParams.has('msg')) {
      reqUrl.searchParams.set('msg', text);
    } else {
      reqUrl.searchParams.set('message', text);
      reqUrl.searchParams.set('text', text);
    }
    const headers: Record<string, string> = {};
    if (messaging.smsGatewaySecret) {
      headers['Authorization'] = `Bearer ${messaging.smsGatewaySecret}`;
      headers['X-Api-Key'] = messaging.smsGatewaySecret;
    }
    const res = await fetch(reqUrl.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `SMS gateway GET returned HTTP ${res.status}${body ? `: ${body.slice(0, 120)}` : ''}`
      );
    }
    return;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (messaging.smsGatewaySecret) {
    headers['Authorization'] = `Bearer ${messaging.smsGatewaySecret}`;
    headers['X-Api-Key'] = messaging.smsGatewaySecret;
  }
  const res = await fetch(baseUrl.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      phone: target,
      phoneNumber: target,
      number: target,
      to: target,
      phoneNumbers: [target],
      customerName,
      message: text,
      text,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `SMS gateway POST returned HTTP ${res.status}${body ? `: ${body.slice(0, 120)}` : ''}`
    );
  }
}

export async function dispatchCustomerMessage(params: {
  messaging: MessagingConfig;
  channel: CustomerMessageChannel;
  phoneNumber: string;
  customerName?: string;
  username?: string;
  text?: string;
  templateKind?: 'payment' | 'ticket';
  templateCtx?: TemplateContext;
  callId?: string;
  whatsappQrSender?: (
    phoneNumber: string,
    text: string
  ) => Promise<{ messageId?: string; jid: string }>;
}): Promise<CustomerMessageLog> {
  const phone = String(params.phoneNumber || '').trim();
  if (!phone) {
    throw new Error('Customer phone number is required.');
  }
  const customerName = params.customerName?.trim() || phone;
  const tpl =
    params.templateKind === 'ticket'
      ? params.messaging.ticketMessageTemplate || getDefaultTicketTemplate()
      : params.messaging.paymentMessageTemplate || getDefaultPaymentTemplate();

  const text =
    params.text?.trim() ||
    renderCustomerTemplate(tpl, {
      name: customerName,
      username: params.username,
      phone,
      bkash: params.messaging.bkashMerchantNumber || '-',
      nagad: params.messaging.nagadNumber || '-',
      ...(params.templateCtx || {}),
    });

  const waUrl = buildWhatsAppLink(phone, text);
  const smsUrl = buildSmsLink(phone, text);
  const nowIso = new Date().toISOString();

  const log: CustomerMessageLog = {
    id: `msg_${crypto.randomBytes(5).toString('hex')}`,
    ...(params.callId ? { callId: params.callId } : {}),
    channel: params.channel,
    customerName,
    phoneNumber: phone,
    ...(params.username ? { username: params.username } : {}),
    text,
    status: 'queued',
    gatewayUsed: 'manual_link',
    waUrl,
    smsUrl,
    createdAt: nowIso,
  };

  if (params.channel === 'whatsapp' && params.whatsappQrSender) {
    try {
      await params.whatsappQrSender(phone, text);
      log.status = 'sent';
      log.gatewayUsed = 'whatsapp_qr';
      log.sentAt = new Date().toISOString();
      return log;
    } catch (err) {
      if (!params.messaging.whatsappWebhookUrl?.trim()) {
        log.status = 'failed';
        log.gatewayUsed = 'whatsapp_qr';
        log.error = err instanceof Error ? err.message : String(err);
        return log;
      }
    }
  }

  if (
    params.channel === 'whatsapp' &&
    params.messaging.whatsappWebhookUrl?.trim()
  ) {
    try {
      await postToWhatsAppWebhook(
        params.messaging,
        phone,
        customerName,
        text,
        params.username
      );
      log.status = 'sent';
      log.gatewayUsed = 'webhook';
      log.sentAt = new Date().toISOString();
    } catch (err) {
      log.status = 'failed';
      log.gatewayUsed = 'webhook';
      log.error = err instanceof Error ? err.message : String(err);
    }
  } else if (
    params.channel === 'sms' &&
    params.messaging.smsGatewayUrl?.trim()
  ) {
    try {
      await dispatchToSmsGateway(params.messaging, phone, customerName, text);
      log.status = 'sent';
      log.gatewayUsed = 'sms_gateway';
      log.sentAt = new Date().toISOString();
    } catch (err) {
      log.status = 'failed';
      log.gatewayUsed = 'sms_gateway';
      log.error = err instanceof Error ? err.message : String(err);
    }
  }

  return log;
}
