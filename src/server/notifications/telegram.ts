import type { ComplaintRecord } from '../../shared/types.ts';
import { formatBstDateTime } from '../../shared/dateTime.ts';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function stripHtmlTags(value: string): string {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export function normalizeTelegramChatId(chatId: string): string {
  const trimmed = String(chatId || '').trim();
  if (!trimmed) return '';
  if (/^[\-–—]+\d+$/.test(trimmed)) {
    return `-${trimmed.replace(/^[\-–—]+/, '')}`;
  }
  return trimmed;
}

function validateTelegramCredentials(
  botToken: string,
  chatId: string
): { token: string; chat: string } {
  const token = botToken.trim();
  const chat = normalizeTelegramChatId(chatId);

  if (!token || !/^[0-9]{5,16}:[A-Za-z0-9_\-]{20,80}$/.test(token)) {
    throw new Error(
      'Invalid Telegram Bot Token format. Expected e.g. 123456789:ABCdef...'
    );
  }
  if (!chat || /[\s\r\n]/.test(chat) || chat.length > 100) {
    throw new Error(
      'Invalid Telegram Chat ID. Enter a numeric user/group ID (e.g. -1001234567890) or @channel.'
    );
  }

  return { token, chat };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface TelegramInlineButton {
  text: string;
  callback_data: string;
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: TelegramInlineButton[][];
}

async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlMessage: string,
  replyMarkup?: TelegramInlineKeyboardMarkup
): Promise<void> {
  const { token, chat } = validateTelegramCredentials(botToken, chatId);
  const endpoint = `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`;

  let usePlainText = false;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    try {
      const payload = usePlainText
        ? {
            chat_id: chat,
            text: stripHtmlTags(htmlMessage).slice(0, 4000),
            disable_web_page_preview: true,
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          }
        : {
            chat_id: chat,
            text: htmlMessage.slice(0, 4000),
            parse_mode: 'HTML',
            disable_web_page_preview: true,
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (res.ok) {
        return;
      }

      const errBody = (await res.json().catch(() => null)) as {
        description?: string;
        parameters?: { retry_after?: number };
      } | null;
      const errDesc =
        errBody?.description || `Telegram API returned HTTP ${res.status}`;

      // If Telegram rejects HTML entity parsing, immediately retry once in plain text
      if (
        res.status === 400 &&
        !usePlainText &&
        /parse|entities|tag/i.test(errDesc)
      ) {
        usePlainText = true;
        continue;
      }

      const formattedDesc = /chat not found/i.test(errDesc)
        ? `Telegram chat "${chat}" not found. Verify the Chat/Group ID and ensure the bot is added to the group (or /start was sent).`
        : errDesc;

      lastError = new Error(formattedDesc);

      // Retry transient 429 / 5xx errors with backoff
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        const retryAfterSec = errBody?.parameters?.retry_after;
        const backoffMs =
          typeof retryAfterSec === 'number' && retryAfterSec > 0
            ? Math.min(5000, retryAfterSec * 1000)
            : attempt * 1000;
        await sleep(backoffMs);
        continue;
      }

      throw lastError;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const isNetworkOrAbort =
        lastError.name === 'AbortError' ||
        /fetch|network|timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(
          lastError.message
        );
      if (isNetworkOrAbort && attempt < 3) {
        await sleep(attempt * 900);
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || new Error('Failed sending Telegram message after retries');
}

function formatAlertHeading(category: string, severityLabel: string): string {
  const normalized = category.toLowerCase();
  if (
    normalized.includes('sales') ||
    normalized.includes('new_connection') ||
    normalized.includes('reseller')
  ) {
    return `New Sales / Connection Lead (${escapeHtml(severityLabel)})`;
  }
  if (normalized.includes('callback') || normalized.includes('team_message')) {
    return `Customer Callback / Team Request (${escapeHtml(severityLabel)})`;
  }
  if (normalized.includes('billing')) {
    return `Billing Support Alert (${escapeHtml(severityLabel)})`;
  }
  return `Customer Support & Complaint Alert (${escapeHtml(severityLabel)})`;
}

export async function sendTelegramComplaintAlert(params: {
  botToken: string;
  chatId: string;
  complaint: ComplaintRecord;
  channelMode:
    | 'sip'
    | 'browser-test'
    | 'whatsapp-bot'
    | 'webchat-bot'
    | 'messenger-bot'
    | 'proactive_care'
    | 'customer_portal'
    | 'tech_mobile_portal';
  sipExtension?: string;
}): Promise<void> {
  const { botToken, chatId, complaint, channelMode, sipExtension } = params;
  const severityLabel = complaint.severity.toUpperCase();
  const heading = formatAlertHeading(complaint.category, severityLabel);
  const timeStr = `${formatBstDateTime(complaint.createdAt)} BST`;
  const channelLabel =
    channelMode === 'sip'
      ? `SIP Ext ${escapeHtml(sipExtension || '-')}`
      : channelMode === 'whatsapp-bot'
        ? 'WhatsApp AI Bot'
        : channelMode === 'webchat-bot'
          ? 'Website Live Chat AI'
          : channelMode === 'messenger-bot'
            ? 'Facebook Messenger AI'
            : channelMode === 'proactive_care'
              ? 'Proactive Low-Signal / LOS Monitor'
              : channelMode === 'customer_portal'
                ? 'Customer Self-Service Portal'
                : channelMode === 'tech_mobile_portal'
                  ? 'Field Technician Mobile Portal'
                  : 'Browser Mic Test';

  const lines = [
    `<b>${heading}</b>`,
    '',
    `<b>Caller Number:</b> <code>${escapeHtml(complaint.callerNumber)}</code>`,
    ...(complaint.phoneNumber &&
    complaint.phoneNumber.trim() !== complaint.callerNumber.trim()
      ? [
          `<b>Callback Number:</b> <code>${escapeHtml(complaint.phoneNumber.trim())}</code>`,
        ]
      : []),
    ...(complaint.customerName
      ? [`<b>Customer Name:</b> ${escapeHtml(complaint.customerName)}`]
      : []),
    ...(complaint.address
      ? [`<b>Address / Area:</b> ${escapeHtml(complaint.address)}`]
      : []),
    ...(complaint.assignedTechnician
      ? [
          `<b>Assigned Technician:</b> ${escapeHtml(complaint.assignedTechnician)}${complaint.assignedTechnicianPhone ? ` (<code>${escapeHtml(complaint.assignedTechnicianPhone)}</code>)` : ''}`,
        ]
      : []),
    `<b>Type / Category:</b> ${escapeHtml(complaint.category)}`,
    `<b>Channel:</b> ${channelLabel}`,
    `<b>Time:</b> ${escapeHtml(timeStr)}`,
    '',
    `<b>Details &amp; Summary:</b>`,
    escapeHtml(complaint.summary),
  ];

  const replyMarkup: TelegramInlineKeyboardMarkup = {
    inline_keyboard: [
      [
        {
          text: 'Start Work',
          callback_data: `tk:in_progress:${complaint.id}`,
        },
        {
          text: 'Mark Resolved',
          callback_data: `tk:resolved:${complaint.id}`,
        },
      ],
    ],
  };

  await sendTelegramMessage(botToken, chatId, lines.join('\n'), replyMarkup);
}

export async function sendTelegramTestAlert(
  botToken: string,
  chatId: string
): Promise<void> {
  const message = [
    '<b>AI SIP Voice Agent — Test Notification</b>',
    '',
    'Telegram notifications for complaints, sales leads, daily summaries, and callback requests are configured and working.',
    `Verified at ${escapeHtml(formatBstDateTime(new Date(), true))} BST`,
  ].join('\n');

  await sendTelegramMessage(botToken, chatId, message);
}

export async function sendTelegramDailySummary(params: {
  botToken: string;
  chatId: string;
  businessName?: string;
  dateLabel: string;
  totalCallsToday: number;
  completedCallsToday: number;
  totalTalkMinutesToday: number;
  promisedToPay: number;
  alreadyPaid: number;
  dndCount: number;
  voicemailCut: number;
  pendingContacts: number;
  newLeadsOrTicketsToday: number;
  avgSilenceSavedPct: number;
}): Promise<void> {
  const title = params.businessName?.trim()
    ? `${escapeHtml(params.businessName.trim())} — Daily Voice Report`
    : 'AI SIP Voice Agent — Daily Voice Report';

  const lines = [
    `<b>${title} (${escapeHtml(params.dateLabel)})</b>`,
    '',
    `<b>Total Calls Today:</b> ${params.totalCallsToday} (Completed/Transferred: ${params.completedCallsToday})`,
    `<b>Total Talk Time:</b> ${params.totalTalkMinutesToday} min`,
    `<b>Promised to Pay:</b> ${params.promisedToPay}`,
    `<b>Already Paid (Auto-Skipped):</b> ${params.alreadyPaid}`,
    `<b>DND / Opt-Out:</b> ${params.dndCount}`,
    `<b>Voicemail/Operator Auto-Cut:</b> ${params.voicemailCut}`,
    `<b>New Leads &amp; Complaints Logged:</b> ${params.newLeadsOrTicketsToday}`,
    `<b>Pending Queue Remaining:</b> ${params.pendingContacts}`,
    ...(params.avgSilenceSavedPct > 0
      ? [`<b>Token Saver Audio Skipped:</b> ~${params.avgSilenceSavedPct}%`]
      : []),
  ];

  await sendTelegramMessage(params.botToken, params.chatId, lines.join('\n'));
}

export async function sendTelegramPopOutageAlert(params: {
  botToken: string;
  chatId: string;
  zone: string;
  offlineCount: number;
  totalCount: number;
  offlinePercent: number;
  losCount: number;
  autoOutageEnabled: boolean;
  sampleUsernames: string[];
}): Promise<void> {
  const lines = [
    `<b>CRITICAL FIBER / POP OUTAGE DETECTED</b>`,
    '',
    `<b>Zone / POP:</b> ${escapeHtml(params.zone)}`,
    `<b>Offline Users:</b> ${params.offlineCount} / ${params.totalCount} (${params.offlinePercent}%)`,
    ...(params.losCount > 0 ? [`<b>LOS Signal:</b> ${params.losCount} ONU(s)`] : []),
    `<b>Auto Outage Notice:</b> ${params.autoOutageEnabled ? 'Turned ON' : 'Manual review'}`,
    ...(params.sampleUsernames.length > 0
      ? [`<b>Sample Users:</b> <code>${escapeHtml(params.sampleUsernames.slice(0, 6).join(', '))}</code>`]
      : []),
    `<b>Time:</b> ${escapeHtml(formatBstDateTime(new Date(), true))} BST`,
  ];
  await sendTelegramMessage(params.botToken, params.chatId, lines.join('\n'));
}

export async function sendTelegramPaymentAlert(params: {
  botToken: string;
  chatId: string;
  provider: string;
  trxId: string;
  amount: number;
  username?: string;
  customerName?: string;
  phoneNumber?: string;
  status: string;
  mikrotikResult?: string;
}): Promise<void> {
  const heading =
    params.status === 'reconnected'
      ? 'Payment Verified &amp; MikroTik Auto-Reconnected'
      : 'Payment Verified via TrxID';
  const lines = [
    `<b>${heading}</b>`,
    '',
    `<b>Method:</b> ${escapeHtml(params.provider.toUpperCase())}`,
    `<b>TrxID:</b> <code>${escapeHtml(params.trxId)}</code>`,
    `<b>Amount:</b> ${params.amount > 0 ? `${params.amount} BDT` : '-'}`,
    ...(params.customerName ? [`<b>Customer:</b> ${escapeHtml(params.customerName)}`] : []),
    ...(params.username ? [`<b>PPPoE User:</b> <code>${escapeHtml(params.username)}</code>`] : []),
    ...(params.phoneNumber ? [`<b>Phone:</b> <code>${escapeHtml(params.phoneNumber)}</code>`] : []),
    ...(params.mikrotikResult ? [`<b>MikroTik Action:</b> ${escapeHtml(params.mikrotikResult)}`] : []),
    `<b>Time:</b> ${escapeHtml(formatBstDateTime(new Date(), true))} BST`,
  ];
  await sendTelegramMessage(params.botToken, params.chatId, lines.join('\n'));
}

export async function sendTelegramTicketReopenedAlert(params: {
  botToken: string;
  chatId: string;
  complaint: ComplaintRecord;
  csatScore?: number;
  customerMessage: string;
}): Promise<void> {
  const shortId = params.complaint.id.slice(-6).toUpperCase();
  const lines = [
    `<b>TICKET RE-OPENED BY CUSTOMER CSAT (#${escapeHtml(shortId)})</b>`,
    '',
    `<b>Customer:</b> ${escapeHtml(params.complaint.customerName || params.complaint.callerNumber)}`,
    `<b>Phone:</b> <code>${escapeHtml(params.complaint.phoneNumber || params.complaint.callerNumber)}</code>`,
    ...(params.complaint.address
      ? [`<b>Area / Zone:</b> ${escapeHtml(params.complaint.address)}`]
      : []),
    ...(params.csatScore !== undefined
      ? [`<b>CSAT Rating:</b> ${params.csatScore}/5`]
      : []),
    `<b>Customer Reply:</b> ${escapeHtml(params.customerMessage.slice(0, 300))}`,
    `<b>Original Issue:</b> ${escapeHtml(params.complaint.summary.slice(0, 260))}`,
  ];
  const replyMarkup: TelegramInlineKeyboardMarkup = {
    inline_keyboard: [
      [
        { text: 'Start Work', callback_data: `tk:in_progress:${params.complaint.id}` },
        { text: 'Mark Resolved', callback_data: `tk:resolved:${params.complaint.id}` },
      ],
    ],
  };
  await sendTelegramMessage(params.botToken, params.chatId, lines.join('\n'), replyMarkup);
}

export async function sendTelegramLeftCustomerReview(params: {
  botToken: string;
  chatId: string;
  businessName?: string;
  customerName: string;
  username?: string;
  phoneNumber: string;
  zone?: string;
  expiredDate?: string;
  leftReason?: string;
  reviewScore?: number;
  reconnectInterest?: 'yes' | 'maybe' | 'no';
  feedbackSummary: string;
  outcomeTag?: string;
  durationSec?: number;
}): Promise<void> {
  const titlePrefix = params.businessName?.trim()
    ? `${escapeHtml(params.businessName.trim())} — `
    : '';
  const stars =
    typeof params.reviewScore === 'number' && params.reviewScore >= 1 && params.reviewScore <= 5
      ? `${'★'.repeat(Math.round(params.reviewScore))}${'☆'.repeat(5 - Math.round(params.reviewScore))} (${params.reviewScore}/5)`
      : null;
  const interestLabel =
    params.reconnectInterest === 'yes'
      ? 'Yes (Interested in reconnecting)'
      : params.reconnectInterest === 'maybe'
        ? 'Maybe / Needs offer'
        : params.reconnectInterest === 'no'
          ? 'No (Not interested now)'
          : null;

  const lines = [
    `<b>${titlePrefix}Left Customer Exit Review</b>`,
    '',
    `<b>Customer:</b> ${escapeHtml(params.customerName || params.phoneNumber)}`,
    `<b>Phone:</b> <code>${escapeHtml(params.phoneNumber)}</code>`,
    ...(params.username && params.username !== '-'
      ? [`<b>Username:</b> <code>${escapeHtml(params.username)}</code>`]
      : []),
    ...(params.zone ? [`<b>Area / Zone:</b> ${escapeHtml(params.zone)}`] : []),
    ...(params.expiredDate && params.expiredDate !== 'N/A'
      ? [`<b>Left / Expired:</b> ${escapeHtml(params.expiredDate)}`]
      : []),
    ...(params.leftReason
      ? [`<b>Reason for Leaving:</b> ${escapeHtml(params.leftReason)}`]
      : []),
    ...(stars ? [`<b>Service Rating:</b> ${escapeHtml(stars)}`] : []),
    ...(interestLabel ? [`<b>Reconnect Interest:</b> ${escapeHtml(interestLabel)}`] : []),
    ...(params.outcomeTag ? [`<b>Outcome:</b> ${escapeHtml(params.outcomeTag)}`] : []),
    ...(typeof params.durationSec === 'number' && params.durationSec > 0
      ? [`<b>Call Duration:</b> ${params.durationSec}s`]
      : []),
    '',
    `<b>Customer Review &amp; Feedback:</b>`,
    escapeHtml(params.feedbackSummary || 'Customer spoke on exit survey call.'),
    '',
    `<b>Time:</b> ${escapeHtml(formatBstDateTime(new Date(), true))} BST`,
  ];

  await sendTelegramMessage(params.botToken, params.chatId, lines.join('\n'));
}

export async function sendTelegramNetwatchAlert(params: {
  botToken: string;
  chatId: string;
  businessName?: string;
  targetName: string;
  zone: string;
  kind: 'mikrotik' | 'olt';
  host: string;
  port: number;
  status: 'online' | 'offline';
  latencyMs?: number;
  error?: string;
}): Promise<void> {
  const titlePrefix = params.businessName?.trim()
    ? `${escapeHtml(params.businessName.trim())} — `
    : '';
  const heading =
    params.status === 'offline'
      ? `${titlePrefix}POP / OLT Device OFFLINE Alert`
      : `${titlePrefix}POP / OLT Device Back ONLINE`;
  const kindLabel = params.kind === 'olt' ? 'OLT / Fiber Management' : 'MikroTik POP Router';

  const lines = [
    `<b>${heading}</b>`,
    '',
    `<b>Device:</b> ${escapeHtml(params.targetName)} (${kindLabel})`,
    `<b>Zone:</b> ${escapeHtml(params.zone || 'General')}`,
    `<b>Host:</b> <code>${escapeHtml(params.host)}:${params.port}</code>`,
    `<b>Status:</b> ${params.status === 'offline' ? 'UNREACHABLE / DOWN' : `ONLINE (${params.latencyMs ?? '-'} ms)`}`,
    ...(params.error && params.status === 'offline'
      ? [`<b>Detail:</b> ${escapeHtml(params.error)}`]
      : []),
    `<b>Time:</b> ${escapeHtml(formatBstDateTime(new Date(), true))} BST`,
  ];

  await sendTelegramMessage(params.botToken, params.chatId, lines.join('\n'));
}


