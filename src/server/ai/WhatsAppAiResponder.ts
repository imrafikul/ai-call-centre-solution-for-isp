import { ThinkingLevel, Type } from '@google/genai';
import type { AgentConfig } from '../../shared/types.ts';
import {
  getCachedStandardAiClient,
  orderCandidateKeys,
  reportKeyFailure,
  reportKeySuccess,
  type CandidateGeminiKey,
} from './GeminiKeyPool.ts';
import {
  convertBanglaDigitsToEnglish,
  generateLocalBrainReply,
  type LocalCustomerContext,
} from './LocalBrainEngine.ts';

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
  oltName?: string;
  onuMac?: string;
  ponPort?: string;
  onuDistance?: string;
  onuUpdatedAt?: string;
  uptime?: string;
  lastLogout?: string;
  ipAddress?: string;
  routerBrand?: string;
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

export function extractQueryHintsFromText(rawText: string): string[] {
  const text = convertBanglaDigitsToEnglish(rawText);
  const hints: string[] = [];
  const phoneMatch = text.match(/(?:\+?88)?01[3-9]\d{8}/);
  if (phoneMatch) hints.push(phoneMatch[0]);

  const userMatch = text.match(
    /(?:user(?:name)?|id|pppoe|acct|ac|ইউজারনেম|আইডি)\s*[:=#-]?\s*([a-zA-Z0-9._-]{3,32})/i
  );
  if (userMatch?.[1]) hints.push(userMatch[1]);

  return hints;
}

export function extractTrxIdFromText(rawText: string): string | undefined {
  const text = convertBanglaDigitsToEnglish(rawText);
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
        ...(customerCtx.ponPort ? [`- OLT / PON: ${customerCtx.oltName ? `${customerCtx.oltName} · ` : ''}${customerCtx.ponPort}`] : customerCtx.oltName ? [`- OLT: ${customerCtx.oltName}`] : []),
        ...(customerCtx.onuMac ? [`- ONU MAC: ${customerCtx.onuMac}`] : []),
        ...(customerCtx.routerBrand ? [`- Router/ONU Brand: ${customerCtx.routerBrand}`] : []),
        ...(customerCtx.onuDistance ? [`- ONU Distance: ${customerCtx.onuDistance}`] : []),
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
      ? 'Reply in polite, natural Bangladeshi Bengali (বাংলাদেশি স্বাভাবিক ও ভদ্র কথ্য বাংলা).'
      : config.languageMode === 'en'
        ? 'Reply in polite concise English.'
        : 'Default to polite, natural Bangladeshi Bengali script (বাংলা) for both Bengali and Banglish messages (e.g. "vai net slow" -> reply in natural Bengali). Reply in English only when the customer writes in full English.';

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

  const useDirectServerOnly = config.aiEngineMode === 'direct_server';
  const candidates = useDirectServerOnly
    ? []
    : orderCandidateKeys(keyPool, undefined, {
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

  // Direct Server Mode & Zero-API Trained Brain fallback (uses AI Trainer rules, packages, coverage, live status, TrxID & MikroTik)
  const localPlan = generateLocalBrainReply({
    config,
    userText: messageText,
    customerContext: customerContext as LocalCustomerContext | null,
    callerLabel: pushName || senderPhone,
  });

  appendConversationTurn(convKey, 'agent', localPlan.replyText);
  return {
    replyText: localPlan.replyText,
    createTicket: localPlan.createTicket,
    ticketCategory: localPlan.ticketCategory,
    ticketSeverity: localPlan.ticketSeverity,
    ticketSummary: localPlan.ticketSummary,
    ...(localPlan.trxIdSubmitted
      ? { trxIdSubmitted: localPlan.trxIdSubmitted }
      : {}),
    ...(localPlan.detectedAmount
      ? { detectedAmount: localPlan.detectedAmount }
      : {}),
    ...(localPlan.detectedProvider
      ? { detectedProvider: localPlan.detectedProvider }
      : {}),
    ...(localPlan.mikrotikAction
      ? { mikrotikAction: localPlan.mikrotikAction }
      : {}),
    ...(localPlan.detectedCustomerName
      ? { detectedCustomerName: localPlan.detectedCustomerName }
      : {}),
    ...(localPlan.detectedAddress
      ? { detectedAddress: localPlan.detectedAddress }
      : {}),
  };
}
