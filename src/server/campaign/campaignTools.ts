import type {
  CallHistoryRecord,
  CallOutcomeTag,
  CallSentiment,
  CampaignContact,
  ComplaintRecord,
  InboundCallerProfile,
  TranscriptEntry,
} from '../../shared/types.ts';

/**
 * Matches Bangladeshi & English telecom operator / voicemail / switched-off recordings.
 * Used during the early window of outbound calls to disconnect immediately & save tokens/minutes.
 */
const OPERATOR_VOICEMAIL_REGEX =
  /আপনার\s*(ডায়াল\s*করা|কাঙ্ক্ষিত)\s*নম্বর|ডায়ালকৃত\s*নম্বর|কাঙ্ক্ষিত\s*নম্বর|নম্বরটি\s*(বর্তমানে\s*|এই\s*মুহূর্তে\s*|এখন\s*)?(বন্ধ|ব্যস্ত|অকার্যকর|সঠিক\s*নয়)|সংযোগ\s*দেওয়া\s*সম্ভব\s*হচ্ছে\s*না|সংযোগ\s*দেয়া\s*সম্ভব\s*হচ্ছে\s*না|ফোনটি\s*(বর্তমানে\s*|এই\s*মুহূর্তে\s*|এখন\s*)?বন্ধ|দয়া\s*করে\s*কিছুক্ষণ\s*পর\s*আবার\s*চেষ্টা|switched\s*off|currently\s*(switched\s*off|busy|unavailable|out\s*of\s*reach)|not\s*reachable|cannot\s*be\s*reached|number\s*you\s*have\s*dialed|please\s*try\s*again\s*later|leave\s*a\s*message|voice\s*mail|voicemail|the\s*subscriber\s*is\s*busy|call\s*forwarded\s*to\s*an\s*automated/i;

const ANGRY_SENTIMENT_REGEX =
  /বাজে\s*সার্ভিস|ফালতু|বিরক্ত|রাগ|লাইন\s*কেটে\s*দিব|বন্ধ\s*করে\s*দিব|টাকা\s*ফেরত|প্রতারণা|বার\s*বার\s*কল|কমপ্লেইন|খারাপ|খুবই\s*খারাপ|worst\s*service|terrible|angry|cancel\s*my|disconnect\s*my|stop\s*calling|harassment|useless|pathetic|refund/i;

const POSITIVE_SENTIMENT_REGEX =
  /ধন্যবাদ|থ্যাংকস|ভালো|ঠিক\s*আছে|বিকাশ\s*করছি|পাঠিয়ে\s*দিচ্ছি|দিয়ে\s*দিব|দিয়ে\s*দিছি|খুশি|সুন্দর|thank\s*you|thanks|great|good|will\s*pay|already\s*paid|appreciate/i;

export function isOperatorOrVoicemailSpeech(text: string): boolean {
  return OPERATOR_VOICEMAIL_REGEX.test(text);
}

export function detectCallSentiment(
  transcript: TranscriptEntry[],
  complaints?: ComplaintRecord[]
): CallSentiment {
  const callerText = transcript
    .filter((t) => t.speaker === 'caller')
    .map((t) => t.text)
    .join(' ');

  if (
    ANGRY_SENTIMENT_REGEX.test(callerText) ||
    complaints?.some((c) => c.severity === 'urgent' || c.severity === 'high')
  ) {
    return 'angry';
  }
  if (POSITIVE_SENTIMENT_REGEX.test(callerText)) {
    return 'positive';
  }
  return 'neutral';
}

export function normalizePhoneKey(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

export function isPhoneInDndList(phone: string, dndNumbers: string[]): boolean {
  const key = normalizePhoneKey(phone);
  if (!key || key.length < 6) return false;
  return dndNumbers.some((d) => normalizePhoneKey(d) === key);
}

export function lookupCustomerByPhone(
  callerNumber: string,
  contacts: CampaignContact[]
): InboundCallerProfile | null {
  const targetKey = normalizePhoneKey(callerNumber);
  if (!targetKey || targetKey.length < 7) return null;

  const match = contacts.find(
    (c) => normalizePhoneKey(c.phoneNumber) === targetKey
  );
  if (!match) return null;

  return {
    name: match.name,
    username: match.username,
    phoneNumber: match.phoneNumber,
    expiredDate: match.expiredDate,
    billAmount: match.billAmount,
    status: match.status,
    lastResult: match.lastResult,
  };
}

export function normalizeOutcomeTag(raw?: string): CallOutcomeTag {
  const v = String(raw || '')
    .toLowerCase()
    .trim();
  if (v === 'will_pay' || v === 'promised_to_pay') return 'will_pay';
  if (v === 'already_paid' || v === 'paid') return 'already_paid';
  if (v === 'dnd' || v === 'do_not_call') return 'dnd';
  if (v === 'callback_requested' || v === 'callback') return 'callback_requested';
  if (v === 'billing_dispute' || v === 'dispute') return 'billing_dispute';
  if (v === 'wrong_number') return 'wrong_number';
  if (v === 'voicemail_cut' || v === 'voicemail') return 'voicemail_cut';
  if (v.includes('sales') || v.includes('lead') || v.includes('new_connection')) {
    return 'new_lead';
  }
  if (v.includes('complaint') || v.includes('outage') || v.includes('technical')) {
    return 'complaint';
  }
  if (
    v === 'left_review' ||
    v === 'exit_review' ||
    v === 'exit_survey' ||
    v === 'review' ||
    v === 'feedback'
  ) {
    return 'left_review';
  }
  if (v === 'resolved') return 'resolved';
  return 'other';
}

/**
 * Validates and converts a shared Google Sheets URL into its direct CSV export URL.
 * Strictly allows ONLY https://docs.google.com/spreadsheets/d/<id>/... to block SSRF.
 */
export function buildSafeGoogleSheetCsvUrl(rawUrl: string): {
  canonicalUrl: string;
  csvExportUrl: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(
      'Invalid Google Sheets URL. Paste a link like https://docs.google.com/spreadsheets/d/...'
    );
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'docs.google.com') {
    throw new Error(
      'Only HTTPS links from docs.google.com/spreadsheets/d/... are allowed.'
    );
  }

  const match = parsed.pathname.match(
    /^\/spreadsheets\/d\/([a-zA-Z0-9_\-]{10,120})(?:\/|$)/
  );
  if (!match) {
    throw new Error(
      'Could not find spreadsheet ID in URL. Make sure it contains /spreadsheets/d/<ID>.'
    );
  }

  const sheetId = match[1];
  let gid = parsed.searchParams.get('gid') || '';
  if (!gid && parsed.hash) {
    const hashGid = parsed.hash.match(/gid=(\d+)/);
    if (hashGid) gid = hashGid[1];
  }
  const safeGid = /^\d{1,20}$/.test(gid) ? gid : '';

  const csvExportUrl = safeGid
    ? `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${safeGid}`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv`;

  const canonicalUrl = safeGid
    ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit#gid=${safeGid}`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/edit`;

  return { canonicalUrl, csvExportUrl };
}

export async function fetchGoogleSheetCsvBuffer(
  rawUrl: string
): Promise<{ canonicalUrl: string; buffer: Buffer }> {
  const { canonicalUrl, csvExportUrl } = buildSafeGoogleSheetCsvUrl(rawUrl);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(csvExportUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        Accept: 'text/csv,text/plain;q=0.9,*/*;q=0.1',
      },
    });

    // Verify final redirected URL did not leave Google domains
    if (res.url) {
      const finalHost = new URL(res.url).hostname;
      if (
        finalHost !== 'docs.google.com' &&
        !finalHost.endsWith('.googleusercontent.com')
      ) {
        throw new Error(
          'Google Sheet redirected to an unexpected host. Ensure the sheet is shared as "Anyone with the link can view".'
        );
      }
    }

    if (!res.ok) {
      throw new Error(
        `Could not download Google Sheet (HTTP ${res.status}). Make sure sharing is set to "Anyone with the link -> Viewer".`
      );
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    if (buffer.length === 0 || buffer.length > 8 * 1024 * 1024) {
      throw new Error('Google Sheet CSV must be between 1 byte and 8 MB.');
    }

    const head = buffer.subarray(0, 200).toString('utf-8').trim().toLowerCase();
    if (
      contentType.includes('text/html') ||
      head.startsWith('<!doctype html') ||
      head.startsWith('<html')
    ) {
      throw new Error(
        'Google returned a sign-in HTML page instead of CSV. Share the Google Sheet as "Anyone with the link -> Viewer" and retry.'
      );
    }

    return { canonicalUrl, buffer };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Neutralize spreadsheet formula injection when exporting CSV opened in Excel/Sheets.
 */
function csvCell(value: unknown): string {
  let str = String(value ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportCampaignContactsToCsv(
  contacts: CampaignContact[]
): string {
  const headers = [
    'Name',
    'Username',
    'Phone Number',
    'Expired Date',
    'Bill Amount',
    'Status',
    'Outcome Tag',
    'Promise Date',
    'Left Reason',
    'Review Score',
    'Reconnect Interest',
    'Review Feedback',
    'Telegram Sent',
    'Attempts',
    'Duration (sec)',
    'Next Retry At',
    'Last Called At',
    'Result / Notes',
  ];

  const rows = contacts.map((c) =>
    [
      c.name,
      c.username,
      c.phoneNumber,
      c.expiredDate,
      c.billAmount || '',
      c.status,
      c.outcomeTag || '',
      c.promiseDate || '',
      c.leftReason || '',
      typeof c.reviewScore === 'number' ? `${c.reviewScore}/5` : '',
      c.reconnectInterest || '',
      c.reviewFeedback || '',
      c.telegramReviewSent ? 'Yes' : '',
      c.attempts,
      c.durationSec ?? '',
      c.nextRetryAt || '',
      c.lastCalledAt || '',
      c.lastResult || c.notes || '',
    ]
      .map(csvCell)
      .join(',')
  );

  // UTF-8 BOM ensures Excel opens Bengali names/notes cleanly without mojibake
  return `\uFEFF${[headers.map(csvCell).join(','), ...rows].join('\n')}`;
}

export function buildDailySummaryMetrics(params: {
  history: CallHistoryRecord[];
  contacts: CampaignContact[];
  tickets: ComplaintRecord[];
  timezone: string;
}): {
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
} {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: params.timezone || 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const todayISO = fmt.format(new Date());

  const todayCalls = params.history.filter((h) => {
    try {
      return fmt.format(new Date(h.startedAt)) === todayISO;
    } catch {
      return false;
    }
  });

  const todayTickets = params.tickets.filter((t) => {
    try {
      return fmt.format(new Date(t.createdAt)) === todayISO;
    } catch {
      return false;
    }
  });

  const totalTalkSec = todayCalls.reduce((sum, c) => sum + (c.durationSec || 0), 0);
  const savedSamples = todayCalls
    .map((c) => c.silenceSavedPct)
    .filter((v): v is number => typeof v === 'number' && v >= 0);

  return {
    dateLabel: todayISO,
    totalCallsToday: todayCalls.length,
    completedCallsToday: todayCalls.filter(
      (c) => c.status === 'completed' || c.status === 'transferred'
    ).length,
    totalTalkMinutesToday: Math.round((totalTalkSec / 60) * 10) / 10,
    promisedToPay: params.contacts.filter((c) => c.outcomeTag === 'will_pay').length,
    alreadyPaid: params.contacts.filter((c) => c.outcomeTag === 'already_paid').length,
    dndCount: params.contacts.filter((c) => c.outcomeTag === 'dnd').length,
    voicemailCut:
      todayCalls.filter((c) => c.outcomeTag === 'voicemail_cut').length,
    pendingContacts: params.contacts.filter(
      (c) =>
        c.status === 'pending' ||
        ((c.status === 'no_answer' || c.status === 'busy') && Boolean(c.nextRetryAt))
    ).length,
    newLeadsOrTicketsToday: todayTickets.length,
    avgSilenceSavedPct:
      savedSamples.length > 0
        ? Math.round(
            savedSamples.reduce((a, b) => a + b, 0) / savedSamples.length
          )
        : 0,
  };
}
