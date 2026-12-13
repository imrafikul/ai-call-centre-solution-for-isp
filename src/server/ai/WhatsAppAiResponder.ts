import { ThinkingLevel, Type } from '@google/genai';
import type { AgentConfig } from '../../shared/types.ts';
import {
  getCachedStandardAiClient,
  orderCandidateKeys,
  reportKeyFailure,
  reportKeySuccess,
  type CandidateGeminiKey,
} from './GeminiKeyPool.ts';

export interface WhatsAppCustomerContext {
  found: boolean;
  source: string;
  username: string;
  customerName?: string;
  phoneNumber?: string;
  billingStatus?: string;
  onlineStatus: 'online' | 'offline' | 'unknown';
  onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
  uptime?: string;
  lastLogout?: string;
  ipAddress?: string;
  dueAmount?: string;
  expiredDate?: string;
  packageName?: string;
  zone?: string;
}

export interface WhatsAppAiReplyPlan {
  replyText: string;
  createTicket: boolean;
  ticketCategory: string;
  ticketSeverity: 'low' | 'medium' | 'high' | 'urgent';
  ticketSummary: string;
  trxIdSubmitted?: string;
  detectedAmount?: number;
  detectedProvider?: 'bkash' | 'nagad' | 'rocket';
  mikrotikAction?: 'none' | 'kick_session' | 'clear_mac';
  detectedCustomerName?: string;
  detectedAddress?: string;
}

interface ChatTurn {
  role: 'customer' | 'agent';
  text: string;
  ts: number;
}

const CONVERSATION_TTL_MS = 2 * 60 * 60 * 1000;
const conversations = new Map<string, ChatTurn[]>();

function getConversationHistory(key: string): ChatTurn[] {
  const now = Date.now();
  const list = (conversations.get(key) || []).filter(
    (t) => now - t.ts <= CONVERSATION_TTL_MS
  );
  conversations.set(key, list);
  return list;
}

function appendConversationTurn(
  key: string,
  role: 'customer' | 'agent',
  text: string
): void {
  const list = getConversationHistory(key);
  list.push({ role, text: text.slice(0, 700), ts: Date.now() });
  conversations.set(key, list.slice(-10));
  if (conversations.size > 1500) {
    const oldest = conversations.keys().next().value;
    if (oldest) conversations.delete(oldest);
  }
}

export function extractQueryHintsFromText(text: string): string[] {
  const hints: string[] = [];
  const phoneMatch = text.match(/(?:\+?88)?01[3-9]\d{8}/);
  if (phoneMatch) hints.push(phoneMatch[0]);

  const userMatch = text.match(
    /(?:user(?:name)?|id|pppoe|acct|ac)\s*[:=#-]?\s*([a-zA-Z0-9._-]{3,32})/i
  );
  if (userMatch?.[1]) hints.push(userMatch[1]);

  return hints;
}

export function extractTrxIdFromText(text: string): string | undefined {
  const explicit = text.match(
    /(?:trx\s*id|trxid|txnid|transaction\s*id|ref)\s*[:=#-]?\s*([A-Z0-9]{7,16})/i
  );
  if (explicit?.[1]) return explicit[1].toUpperCase();

  // Standalone 10-char bKash/Nagad style alphanumeric TrxID (contains both letters & digits)
  const tokens = text.match(/\b[A-Z0-9]{8,12}\b/gi) || [];
  for (const token of tokens) {
    if (/[A-Z]/i.test(token) && /\d/.test(token) && !/^01\d+$/.test(token)) {
      return token.toUpperCase();
    }
  }
  return undefined;
}

function buildBusinessContext(
  config: AgentConfig,
  customerCtx: WhatsAppCustomerContext | null
): string {
  const parts: string[] = [];
  const biz = config.trainerProfile?.businessName?.trim() || 'ISP Support';
  const persona = config.trainerProfile?.agentPersona?.trim() || 'AI Support Executive';
  parts.push(`Business: ${biz} | Role: ${persona}`);

  if (config.messaging?.bkashMerchantNumber || config.messaging?.nagadNumber) {
    parts.push(
      `Payment Numbers -> bKash: ${config.messaging.bkashMerchantNumber || 'N/A'}, Nagad: ${config.messaging.nagadNumber || 'N/A'}`
    );
  }

  if (config.outageNotice?.enabled) {
    parts.push(
      `ACTIVE AREA OUTAGE BROADCAST -> Area: ${config.outageNotice.area || 'General'} | Reason: ${config.outageNotice.message || 'Maintenance'} | ETA: ${config.outageNotice.eta || 'Updating soon'}`
    );
  }

  const activePkgs = (config.ispPackages || []).filter((p) => p.active);
  if (activePkgs.length > 0) {
    parts.push(
      'Active Packages:\n' +
        activePkgs
          .slice(0, 12)
          .map(
            (p) =>
              `- ${p.name}: ${p.speedMbps} Mbps, ${p.monthlyPrice} BDT/mo${p.setupFee ? `, Setup: ${p.setupFee}` : ''}${p.features ? ` (${p.features})` : ''}`
          )
          .join('\n')
    );
  }

  if ((config.coverageAreas || []).length > 0) {
    parts.push(`Coverage Areas: ${config.coverageAreas.join(', ')}`);
  }

  const activeRules = (config.trainingItems || []).filter((r) => r.enabled);
  if (activeRules.length > 0) {
    parts.push(
      'Trained Q&A Rules:\n' +
        activeRules
          .slice(0, 20)
          .map((r) => `Q: ${r.question}\nA: ${r.answer}`)
          .join('\n')
    );
  }

  if (customerCtx && customerCtx.found) {
    parts.push(
      [
        'Matched Customer Profile (Live Billing/ONU Check):',
        `- Name: ${customerCtx.customerName || '-'}`,
        `- PPPoE Username: ${customerCtx.username || '-'}`,
        `- Billing Status: ${customerCtx.billingStatus || '-'}`,
        `- Package: ${customerCtx.packageName || '-'}`,
        `- Due/Bill: ${customerCtx.dueAmount || '-'}`,
        `- Expiry Date: ${customerCtx.expiredDate || '-'}`,
        `- Zone: ${customerCtx.zone || '-'}`,
        `- Live User Online: ${customerCtx.onlineStatus}`,
        `- Live ONU Status: ${customerCtx.onuStatus}${customerCtx.onuPower ? ` (${customerCtx.onuPower})` : ''}`,
        ...(customerCtx.uptime ? [`- Session Uptime: ${customerCtx.uptime}`] : []),
      ].join('\n')
    );
  } else {
    parts.push(
      'Matched Customer Profile: Not matched yet from WhatsApp phone number. Ask for their PPPoE username or registered mobile number if they want account/line check.'
    );
  }

  if (config.trainerProfile?.generalRules?.trim()) {
    parts.push(`Extra Rules: ${config.trainerProfile.generalRules.trim().slice(0, 800)}`);
  }

  return parts.join('\n\n');
}

export async function generateWhatsAppAiReply(params: {
  tenantUid: string;
  config: AgentConfig;
  keyPool: CandidateGeminiKey[];
  senderKey: string;
  senderPhone: string;
  pushName: string;
  messageText: string;
  mediaDataUrl?: string;
  customerContext: WhatsAppCustomerContext | null;
}): Promise<WhatsAppAiReplyPlan> {
  const {
    tenantUid,
    config,
    keyPool,
    senderKey,
    senderPhone,
    pushName,
    messageText,
    mediaDataUrl,
    customerContext,
  } = params;

  const convKey = `${tenantUid}:${senderKey}`;
  const priorTurns = getConversationHistory(convKey);
  appendConversationTurn(convKey, 'customer', messageText);

  const detectedTrx = extractTrxIdFromText(messageText);
  const contextBlock = buildBusinessContext(config, customerContext);
  const historyBlock =
    priorTurns.length > 0
      ? priorTurns
          .slice(-6)
          .map((t) => `${t.role === 'customer' ? 'Customer' : 'Agent'}: ${t.text}`)
          .join('\n')
      : '(First message in thread)';

  const languageRule =
    config.languageMode === 'bn'
      ? 'Reply in polite natural Bengali (বাংলা).'
      : config.languageMode === 'en'
        ? 'Reply in polite concise English.'
        : 'Match the customer language naturally (Bengali, Banglish, or English). Use Bengali script for Bengali queries, English for English, or clear Banglish/Bengali when appropriate.';

  const allowMikrotikAutoHeal = Boolean(
    config.mikrotik?.enabled && config.mikrotik?.allowAiControl && customerContext?.found && customerContext.username
  );

  const prompt = [
    `Customer WhatsApp Name: ${pushName || 'Customer'} | Phone: ${senderPhone || 'unknown'}`,
    detectedTrx ? `Detected possible payment TrxID: ${detectedTrx}` : '',
    mediaDataUrl ? 'Note: Customer attached an image/screenshot (inspect it carefully for bKash/Nagad/Rocket TrxID & amount OR router/ONU LED status like red LOS light).' : '',
    '',
    'Recent Chat:',
    historyBlock,
    '',
    `Latest Customer Message: "${messageText}"`,
    '',
    'Business & Live Account Context:',
    contextBlock,
  ]
    .filter(Boolean)
    .join('\n');

  const parsedImageMatch = mediaDataUrl
    ? mediaDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/)
    : null;
  const geminiContents = parsedImageMatch
    ? [
        {
          role: 'user',
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: parsedImageMatch[1],
                data: parsedImageMatch[2],
              },
            },
          ],
        },
      ]
    : prompt;

  const candidates = orderCandidateKeys(keyPool, undefined, {
    rotateHealthy: true,
  }).slice(0, 3);

  for (const candidate of candidates) {
    try {
      const ai = getCachedStandardAiClient(candidate.apiKey);
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: geminiContents,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction: [
            'You are a helpful ISP WhatsApp Self-Service & Customer Support Assistant.',
            languageRule,
            'Keep replies concise, friendly, and practical for WhatsApp (2-4 short sentences max, bullet points ok only for package lists). Never invent prices, packages, or account balances not listed in the context.',
            'Capabilities:',
            '1) Answer internet package pricing, coverage area, and bKash/Nagad payment questions accurately.',
            '2) If Live Billing/ONU Context is matched, tell the customer their exact bill/due, expiry date, and PPPoE/ONU line status clearly.',
            '3) If there is an active area outage broadcast matching them, inform them politely with reason and ETA.',
            '4) Set createTicket=true if the customer reports no internet / red LOS light / slow speed / router issue, asks for a new connection (sales_lead), requests a human callback, OR submits a bKash/Nagad TrxID / payment screenshot (payment_verification).',
            '5) If a TrxID or payment screenshot is provided, extract trxIdSubmitted, detectedAmount (numeric BDT), and detectedProvider (bkash/nagad/rocket), and confirm our billing system is verifying it right away.',
            allowMikrotikAutoHeal
              ? '6) Safe MikroTik self-healing is ENABLED for this account: if the customer complains of slow speed, stuck session, or new router not connecting (caller-id/MAC lock), set mikrotikAction="kick_session" (for slow/stuck session) or "clear_mac" (for MAC/router change) and mention you refreshed their line.'
              : '6) Set mikrotikAction="none".',
          ].join('\n'),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              replyText: { type: Type.STRING },
              createTicket: { type: Type.BOOLEAN },
              ticketCategory: {
                type: Type.STRING,
                description:
                  'One of: technical_support, sales_lead, billing_followup, payment_verification, service_outage, callback_request',
              },
              ticketSeverity: {
                type: Type.STRING,
                description: 'One of: low, medium, high, urgent',
              },
              ticketSummary: { type: Type.STRING },
              trxIdSubmitted: { type: Type.STRING },
              detectedAmount: { type: Type.NUMBER },
              detectedProvider: {
                type: Type.STRING,
                description: 'One of: bkash, nagad, rocket',
              },
              mikrotikAction: {
                type: Type.STRING,
                description: 'One of: none, kick_session, clear_mac',
              },
              detectedCustomerName: { type: Type.STRING },
              detectedAddress: { type: Type.STRING },
            },
            required: ['replyText', 'createTicket'],
          },
        },
      });

      reportKeySuccess(candidate.keyHash);
      const raw = (response.text || '').trim();
      if (!raw) continue;

      const parsed = JSON.parse(raw) as Partial<WhatsAppAiReplyPlan>;
      const replyText = (parsed.replyText || '').trim();
      if (!replyText) continue;

      appendConversationTurn(convKey, 'agent', replyText);

      const rawSev = (parsed.ticketSeverity || 'medium').toLowerCase().trim();
      const ticketSeverity: 'low' | 'medium' | 'high' | 'urgent' =
        rawSev === 'low' || rawSev === 'high' || rawSev === 'urgent'
          ? rawSev
          : 'medium';
      const rawProv = String(parsed.detectedProvider || '').toLowerCase().trim();
      const detectedProvider: 'bkash' | 'nagad' | 'rocket' | undefined =
        rawProv === 'bkash' || rawProv === 'nagad' || rawProv === 'rocket'
          ? rawProv
          : undefined;
      const rawMtAction = String(parsed.mikrotikAction || 'none').toLowerCase().trim();
      const mikrotikAction: 'none' | 'kick_session' | 'clear_mac' =
        allowMikrotikAutoHeal &&
        (rawMtAction === 'kick_session' || rawMtAction === 'clear_mac')
          ? rawMtAction
          : 'none';
      const trxId = (parsed.trxIdSubmitted?.trim() || detectedTrx || '').toUpperCase() || undefined;
      const detectedAmount =
        typeof parsed.detectedAmount === 'number' &&
        Number.isFinite(parsed.detectedAmount) &&
        parsed.detectedAmount > 0
          ? Math.round(parsed.detectedAmount)
          : undefined;

      return {
        replyText,
        createTicket: Boolean(parsed.createTicket || trxId),
        ticketCategory:
          parsed.ticketCategory?.trim() ||
          (trxId ? 'payment_verification' : 'technical_support'),
        ticketSeverity,
        ticketSummary:
          parsed.ticketSummary?.trim() ||
          (trxId
            ? `WhatsApp payment confirmation TrxID: ${trxId} — "${messageText.slice(0, 200)}"`
            : `WhatsApp inquiry: "${messageText.slice(0, 250)}"`),
        ...(trxId ? { trxIdSubmitted: trxId } : {}),
        ...(detectedAmount ? { detectedAmount } : {}),
        ...(detectedProvider ? { detectedProvider } : {}),
        mikrotikAction,
        detectedCustomerName: parsed.detectedCustomerName?.trim() || undefined,
        detectedAddress: parsed.detectedAddress?.trim() || undefined,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reportKeyFailure(candidate.keyHash, msg);
    }
  }

  // Deterministic self-service fallback if all AI keys fail or none are configured
  const biz = config.trainerProfile?.businessName?.trim() || 'ISP Support';
  let fallbackReply = '';
  let createTicket = false;
  let ticketCategory = 'technical_support';

  if (detectedTrx) {
    fallbackReply = `ধন্যবাদ! আপনার পেমেন্ট TrxID (${detectedTrx}) পাওয়া গেছে। আমাদের বিলিং টিম যাচাই করে শীঘ্রই আপডেট জানিয়ে দেবে। — ${biz}`;
    createTicket = true;
    ticketCategory = 'payment_verification';
  } else if (/প্যাকেজ|package|price|plan|mbps|রেট/i.test(messageText)) {
    const activePkgs = (config.ispPackages || []).filter((p) => p.active);
    if (activePkgs.length > 0) {
      fallbackReply =
        `${biz} ইন্টারনেট প্যাকেজসমূহ:\n` +
        activePkgs
          .slice(0, 8)
          .map((p) => `• ${p.name}: ${p.speedMbps} Mbps — ৳${p.monthlyPrice}/মাস`)
          .join('\n') +
        `\nনতুন সংযোগের জন্য আপনার এলাকা ও নাম্বার জানান।`;
    } else {
      fallbackReply = `${biz}-এ স্বাগতম! প্যাকেজ ও নতুন সংযোগের তথ্যের জন্য আপনার এলাকা লিখুন, আমাদের টিম শীঘ্রই জানাবে।`;
    }
  } else if (customerContext?.found && /বিল|bill|due|status|net|লাইন|check|মেয়াদ/i.test(messageText)) {
    fallbackReply =
      `অ্যাকাউন্ট তথ্য (${customerContext.username}):\n` +
      `• অবস্থা: ${customerContext.billingStatus || '-'} (লাইন: ${customerContext.onlineStatus}, ONU: ${customerContext.onuStatus})\n` +
      `• বকেয়া/বিল: ${customerContext.dueAmount || '-'}\n` +
      `• মেয়াদ: ${customerContext.expiredDate || '-'}` +
      (config.messaging?.bkashMerchantNumber
        ? `\nbKash: ${config.messaging.bkashMerchantNumber}`
        : '');
  } else if (/লাল\s*বাতি|নেট\s*নাই|নেট\s*চলছে\s*না|slow|los|complaint|problem|সমস্যা/i.test(messageText)) {
    fallbackReply = `দুঃখিত সমস্যার জন্য। আপনার মেসেজটি আমাদের টেকনিক্যাল সাপোর্ট টিমের কাছে টিকেট হিসেবে পাঠানো হয়েছে — শীঘ্রই টেকনিশিয়ান যোগাযোগ করবে।`;
    createTicket = true;
    ticketCategory = 'technical_support';
  } else if (config.outageNotice?.enabled) {
    fallbackReply = `${config.outageNotice.area ? `${config.outageNotice.area} এলাকায় ` : ''}${config.outageNotice.message}${config.outageNotice.eta ? ` (সম্ভাব্য সমাধান: ${config.outageNotice.eta})` : ''}।`;
  } else {
    fallbackReply = `আসসালামু আলাইকুম, ${biz}-এ যোগাযোগ করার জন্য ধন্যবাদ! আপনার PPPoE ইউজারনেম বা কী সহায়তা লাগবে (বিল, লাইন চেক, নতুন প্যাকেজ, বা সাপোর্ট) তা লিখুন।`;
  }

  appendConversationTurn(convKey, 'agent', fallbackReply);
  return {
    replyText: fallbackReply,
    createTicket,
    ticketCategory,
    ticketSeverity: createTicket ? 'high' : 'low',
    ticketSummary: `WhatsApp message from ${pushName || senderPhone}: ${messageText.slice(0, 260)}`,
    ...(detectedTrx ? { trxIdSubmitted: detectedTrx } : {}),
  };
}
