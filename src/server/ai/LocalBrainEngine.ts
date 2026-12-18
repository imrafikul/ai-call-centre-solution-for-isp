import type {
  AgentConfig,
  AiTrainingItem,
  InboundCallerProfile,
  OutboundCallContext,
} from '../../shared/types.ts';
import {
  DEFAULT_BENGALI_FALLBACK,
  LEGACY_ENGLISH_FALLBACK,
} from '../../shared/bengaliPresets.ts';

export interface LocalCustomerContext {
  found: boolean;
  source?: string;
  username?: string;
  customerName?: string;
  phoneNumber?: string;
  billingStatus?: string;
  onlineStatus?: 'online' | 'offline' | 'unknown';
  onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
  uptime?: string;
  lastLogout?: string;
  ipAddress?: string;
  routerBrand?: string;
  dueAmount?: string;
  expiredDate?: string;
  packageName?: string;
  zone?: string;
}

export interface LocalBrainReplyPlan {
  replyText: string;
  matchedRuleId?: string;
  matchedRuleQuestion?: string;
  matchSource:
    | 'trained_rule'
    | 'payment_trx'
    | 'human_transfer'
    | 'live_status'
    | 'outage_notice'
    | 'packages_coverage'
    | 'complaint'
    | 'sales_lead'
    | 'outbound_outcome'
    | 'fallback';
  createTicket: boolean;
  ticketCategory: string;
  ticketSeverity: 'low' | 'medium' | 'high' | 'urgent';
  ticketSummary: string;
  transferRequested?: boolean;
  transferDepartment?: 'sales' | 'technical' | 'billing' | 'default';
  trxIdSubmitted?: string;
  detectedAmount?: number;
  detectedProvider?: 'bkash' | 'nagad' | 'rocket';
  mikrotikAction?: 'none' | 'kick_session' | 'clear_mac';
  sendPaymentSmsOrWa?: 'whatsapp' | 'sms';
  outboundOutcome?: {
    outcome: string;
    note: string;
    promiseDate?: string;
    callbackDelayMinutes?: number;
    doNotCall?: boolean;
    leftReason?: string;
    reviewScore?: number;
    reviewFeedback?: string;
    reconnectInterest?: 'yes' | 'maybe' | 'no';
  };
  detectedCustomerName?: string;
  detectedAddress?: string;
}

const BANGLA_DIGIT_MAP: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

export function convertBanglaDigitsToEnglish(text: string): string {
  return String(text || '').replace(/[০-৯]/g, (ch) => BANGLA_DIGIT_MAP[ch] ?? ch);
}

export function normalizeBengaliUnicode(text: string): string {
  return String(text || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/য়/g, 'য়')
    .replace(/ড়/g, 'ড়')
    .replace(/ঢ়/g, 'ঢ়')
    .replace(/ো/g, 'ো')
    .replace(/ৌ/g, 'ৌ');
}

const CONCEPT_GROUPS: Array<{ tag: string; terms: string[] }> = [
  {
    tag: 'concept_bill',
    terms: [
      'bill',
      'bil',
      'due',
      'bokeya',
      'baki',
      'amount',
      'fee',
      'pay',
      'payment',
      'koto',
      'kto',
      'tk',
      'taka',
      'meyad',
      'mehad',
      'sesh',
      'date',
      'মেয়াদ',
      'বিল',
      'বকেয়া',
      'বাকি',
      'টাকা',
      'পরিশোধ',
      'পেমেন্ট',
      'রিনিউ',
      'কতো',
      'কত',
      'এক্সপায়ার',
      'renew',
      'expire',
      'expired',
      'kivabe',
      'kmne',
      'kemne',
      'কিভাবে',
      'কেমনে',
    ],
  },
  {
    tag: 'concept_bkash',
    terms: [
      'bkash',
      'bikash',
      'bikas',
      'nagad',
      'nogod',
      'rocket',
      'roket',
      'merchant',
      'send money',
      'trxid',
      'trx',
      'txnid',
      'pathaisi',
      'pathiyechi',
      'বিকাশ',
      'নগদ',
      'রকেট',
      'মার্চেন্ট',
      'নাম্বার',
      'নম্বর',
      'number',
      'পাঠিয়েছি',
      'পাঠাইছি',
    ],
  },
  {
    tag: 'concept_down',
    terms: [
      'down',
      'offline',
      'disconnect',
      'disconnected',
      'nai',
      'ne',
      'bondho',
      'bandho',
      'katse',
      'katsi',
      'cut',
      'los',
      'red',
      'lal',
      'laal',
      'bati',
      'alo',
      'jolche',
      'jole',
      'onu',
      'router',
      'rautar',
      'slow',
      'slo',
      'buffering',
      'ghurche',
      'ping',
      'lag',
      'pubg',
      'free fire',
      'youtube',
      'facebook',
      'net',
      'internet',
      'wifi',
      'cholche na',
      'chole na',
      'cholteche na',
      'pacchi na',
      'ase na',
      'ashe na',
      'নেট',
      'ইন্টারনেট',
      'ওয়াইফাই',
      'চলছে না',
      'চলতেছে না',
      'চলে না',
      'পাচ্ছি না',
      'আসে না',
      'নাই',
      'বন্ধ',
      'লাল',
      'বাতি',
      'আলো',
      'লস',
      'জ্বলছে',
      'জ্বলে',
      'স্লো',
      'ধীর',
      'স্পিড কম',
      'বাফারিং',
      'ঘুরছে',
      'পিং',
      'গেম',
      'ইউটিউব',
      'ফেসবুক',
      'রাউটার',
      'ওএনইউ',
      'তার',
      'ফাইবার',
      'ছিড়ে',
      'কাটা',
      'সমস্যা',
      'problem',
      'issue',
      'complaint',
      'complain',
    ],
  },
  {
    tag: 'concept_package',
    terms: [
      'package',
      'packages',
      'pack',
      'pkg',
      'plan',
      'plans',
      'mbps',
      'speed',
      'price',
      'rate',
      'dam',
      'daam',
      'monthly',
      'offer',
      'প্যাকেজ',
      'স্পিড',
      'দাম',
      'রেট',
      'মাসিক',
      'অফার',
    ],
  },
  {
    tag: 'concept_new_conn',
    terms: [
      'new',
      'notun',
      'natun',
      'connection',
      'line',
      'nib',
      'nibo',
      'nebo',
      'setup',
      'install',
      'coverage',
      'area',
      'elaka',
      'zone',
      'নতুন',
      'সংযোগ',
      'লাইন',
      'কানেকশন',
      'এলাকা',
      'কভারেজ',
      'নিতে চাই',
      'নিবো',
      'নেবো',
      'লাগবে',
    ],
  },
  {
    tag: 'concept_human',
    terms: [
      'human',
      'agent',
      'manush',
      'manus',
      'manager',
      'support',
      'representative',
      'operator',
      'transfer',
      'মানুষ',
      'এজেন্ট',
      'ম্যানেজার',
      'অপারেটর',
      'প্রতিনিধি',
      'সরাসরি',
      'কথা বলতে চাই',
      'কথা বলবো',
    ],
  },
  {
    tag: 'concept_office',
    terms: [
      'office',
      'ofis',
      'address',
      'location',
      'thikana',
      'kothay',
      'open',
      'hours',
      'time',
      'khola',
      'অফিস',
      'ঠিকানা',
      'কোথায়',
      'খোলা',
      'সময়',
      'কয়টা',
    ],
  },
  {
    tag: 'concept_wifi',
    terms: [
      'password',
      'pass',
      'wifi',
      'ssid',
      'mac',
      'router change',
      'পাসওয়ার্ড',
      'রাউটার চেঞ্জ',
      'রাউটার পরিবর্তন',
      'ম্যাক',
      'ওয়াইফাই',
    ],
  },
  {
    tag: 'concept_line_check',
    terms: [
      'check',
      'chek',
      'status',
      'online',
      'active',
      'pppoe',
      'username',
      'user',
      'id',
      'mac',
      'চেক',
      'স্ট্যাটাস',
      'অবস্থা',
      'অনলাইন',
      'অ্যাক্টিভ',
      'ইউজারনেম',
      'আইডি',
    ],
  },
];

function normalizeForMatch(text: string): string {
  return convertBanglaDigitsToEnglish(normalizeBengaliUnicode(text))
    .toLowerCase()
    .replace(/[.,!?;:'"()[\]{}\\/|+_-]+/g, ' ')
    .replace(/(?:তেছি|তেছে|তাছি|তাছে)/g, 'ছি')
    .replace(/\s+/g, ' ')
    .trim();
}

function expandConceptTokens(text: string): Set<string> {
  const norm = normalizeForMatch(text);
  const tokens = new Set<string>(norm.split(' ').filter((w) => w.length >= 2));

  for (const group of CONCEPT_GROUPS) {
    for (const term of group.terms) {
      if (norm.includes(normalizeBengaliUnicode(term))) {
        tokens.add(group.tag);
        break;
      }
    }
  }
  return tokens;
}

function charBigrams(text: string): Set<string> {
  const clean = normalizeForMatch(text).replace(/\s+/g, '');
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function isPureEnglishUtterance(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (/[\u0980-\u09FF]/.test(clean)) return false;
  // Detect common Banglish words so Banglish callers always receive natural Bengali replies
  if (
    /\b(amar|amake|apnar|apni|tumi|vai|vaiya|bhai|apu|kemon|achen|koto|kobe|kivabe|kemne|keno|kothay|cholche|chole|nai|bondho|bati|lal|taka|bokeya|meyad|bikash|bikas|nogod|notun|nibo|nebo|dibo|pathaisi|manush|thik|ache|dhonnobad|khoda|allah|assalamu|salam|bolo|bangla|shunte|pacchi|lagbe|korbo|korsi)\b/i.test(
      clean
    )
  ) {
    return false;
  }
  return /\b(what|how|why|when|where|which|can|could|please|need|want|my|your|internet|speed|bill|payment|package|packages|price|connection|support|agent|hello|hi|thank|thanks)\b/i.test(
    clean
  );
}

export function cleanTrainedAnswerText(rawAnswer: string): string {
  let text = String(rawAnswer || '').trim();
  text = text
    .replace(
      /^(?:কাস্টমারকে\s*(?:বিনয়ের\s*সাথে\s*)?বলবে|বিনয়ের\s*সাথে\s*বলবে|বলবে|উত্তর(?:\s*দেবে)?|say(?:\s*to\s*(?:caller|customer))?|tell(?:\s*(?:caller|customer))?|reply)\s*[:：-]\s*/i,
      ''
    )
    .replace(
      /\b(?:report_customer_complaint|notify_team_telegram|transfer_to_human|check_isp_billing_customer|check_line_connection_status|mikrotik_line_action)\b/g,
      ''
    )
    .replace(
      /\s*(?:এরপর|তারপর)\s*(?:সাথে\s*সাথে)?\s*টুল\s*(?:দিয়ে|কল\s*করে)[^।.]*[।.]?/gi,
      ''
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
  return text || rawAnswer.trim();
}

export function extractTrxIdAndPaymentDetails(rawText: string): {
  trxId?: string;
  amount?: number;
  provider?: 'bkash' | 'nagad' | 'rocket';
} {
  const text = convertBanglaDigitsToEnglish(normalizeBengaliUnicode(rawText));
  const explicit = text.match(
    /(?:trx\s*id|trxid|txnid|transaction\s*id|ref)\s*[:=#-]?\s*([A-Z0-9]{7,16})/i
  );
  let trxId = explicit?.[1]?.toUpperCase();

  if (!trxId) {
    const tokens = text.match(/\b[A-Z0-9]{8,12}\b/gi) || [];
    for (const token of tokens) {
      if (/[A-Z]/i.test(token) && /\d/.test(token) && !/^01\d+$/.test(token)) {
        trxId = token.toUpperCase();
        break;
      }
    }
  }

  let provider: 'bkash' | 'nagad' | 'rocket' | undefined;
  if (/bkash|bikash|bikas|বিকাশ/i.test(text)) provider = 'bkash';
  else if (/nagad|nogod|নগদ/i.test(text)) provider = 'nagad';
  else if (/rocket|roket|রকেট/i.test(text)) provider = 'rocket';

  let amount: number | undefined;
  const amtMatch = text.match(
    /(?:tk|taka|bdt|৳|টাকা|amount)\s*[:=-]?\s*(\d{2,6})|(\d{2,6})\s*(?:tk|taka|bdt|৳|টাকা)/i
  );
  const rawNum = amtMatch?.[1] || amtMatch?.[2];
  if (rawNum && Number.isFinite(Number(rawNum)) && Number(rawNum) > 0) {
    amount = Math.round(Number(rawNum));
  }

  return { trxId, amount, provider };
}

function matchBestTrainingRule(
  queryText: string,
  trainingItems: AiTrainingItem[]
): { item: AiTrainingItem; score: number } | null {
  const active = (trainingItems || []).filter(
    (r) => r.enabled && r.question.trim() && r.answer.trim()
  );
  if (active.length === 0) return null;

  const normQuery = normalizeForMatch(queryText);
  if (!normQuery) return null;

  const queryTokens = expandConceptTokens(normQuery);
  const queryBigrams = charBigrams(normQuery);

  let best: { item: AiTrainingItem; score: number } | null = null;

  for (const item of active) {
    const variants = item.question
      .split(/[/|;\n]+/)
      .map((v) => v.trim())
      .filter(Boolean);

    let itemBestScore = 0;
    for (const variant of variants) {
      const normVar = normalizeForMatch(variant);
      if (!normVar) continue;

      if (normQuery === normVar) {
        itemBestScore = Math.max(itemBestScore, 1.0);
        continue;
      }

      let score = 0;
      if (normQuery.includes(normVar) || normVar.includes(normQuery)) {
        score += 0.58;
      }

      const varTokens = expandConceptTokens(normVar);
      const tokenOverlap = jaccardSimilarity(queryTokens, varTokens);
      const bigramSim = jaccardSimilarity(queryBigrams, charBigrams(normVar));

      score += tokenOverlap * 0.68 + bigramSim * 0.25;
      if (score > itemBestScore) {
        itemBestScore = score;
      }
    }

    if (!best || itemBestScore > best.score) {
      best = { item, score: itemBestScore };
    }
  }

  return best && best.score >= 0.26 ? best : null;
}

function localizeText(
  config: AgentConfig,
  bnText: string,
  enText: string,
  callerText = ''
): string {
  if (config.languageMode === 'en') return enText;
  if (config.languageMode === 'bilingual' && isPureEnglishUtterance(callerText)) {
    return enText;
  }
  return bnText;
}

function formatCustomerStatusReply(
  config: AgentConfig,
  customerContext: LocalCustomerContext,
  callerText: string
): string {
  const lineNoteBn =
    customerContext.onuStatus === 'los'
      ? 'আপনার ওএনইউ-তে লাল বাতি (LOS) দেখাচ্ছে — ফাইবার কেবল সমস্যা হতে পারে।'
      : customerContext.onuStatus === 'power_off'
        ? 'আপনার ওএনইউ পাওয়ার অফ দেখাচ্ছে — দয়া করে রাউটার ও অ্যাডাপ্টারের সংযোগ চেক করুন।'
        : `লাইন অবস্থা: ${customerContext.onlineStatus === 'online' ? 'অনলাইন' : customerContext.onlineStatus === 'offline' ? 'অফলাইন' : customerContext.onlineStatus || 'অজানা'}।`;
  const payNoteBn = config.messaging?.bkashMerchantNumber
    ? ` বিকাশ নম্বর: ${config.messaging.bkashMerchantNumber}।`
    : '';
  const pkgNoteBn = customerContext.packageName
    ? ` প্যাকেজ: ${customerContext.packageName},`
    : '';
  const brandNoteBn = customerContext.routerBrand
    ? ` ডিভাইস: ${customerContext.routerBrand}।`
    : '';

  return localizeText(
    config,
    `${customerContext.customerName || customerContext.username} (ইউজারনেম: ${customerContext.username}):${pkgNoteBn} বিল অবস্থা ${customerContext.billingStatus || 'সচল'}, বকেয়া ${customerContext.dueAmount || '০ টাকা'}, মেয়াদ ${customerContext.expiredDate || 'তথ্য নেই'}। ${lineNoteBn}${brandNoteBn}${payNoteBn}`,
    `Account ${customerContext.username}: Status ${customerContext.billingStatus || '-'}, Due ${customerContext.dueAmount || '0 BDT'}, Expiry ${customerContext.expiredDate || '-'}. Line is ${customerContext.onlineStatus || 'unknown'} (ONU: ${customerContext.onuStatus || 'unknown'}${customerContext.routerBrand ? `, Device: ${customerContext.routerBrand}` : ''}).`,
    callerText
  );
}

function detectLeftExitReviewOutcome(
  text: string,
  outboundContext: OutboundCallContext
): LocalBrainReplyPlan['outboundOutcome'] | undefined {
  const clean = normalizeBengaliUnicode(String(text || '').trim());
  const normDigits = convertBanglaDigitsToEnglish(clean);
  const norm = normalizeForMatch(clean);
  if (!norm && !normDigits) return undefined;

  if (
    /call korben na|don'?t call|stop calling|do not call|dnd|বিরক্ত করবেন না|আর কল দিবেন না|কল দেবেন না/i.test(
      norm
    )
  ) {
    return {
      outcome: 'dnd',
      note: `Left customer opted out of calls: "${clean.slice(0, 120)}"`,
      doNotCall: true,
      leftReason: 'Opted out (DND)',
      reconnectInterest: 'no',
    };
  }

  if (
    /pore call|call later|busy|ekhon na|এখন ব্যস্ত|পরে কল|পরে ফোন|1 ঘণ্টা|2 ঘণ্টা|hour/i.test(
      norm
    )
  ) {
    return {
      outcome: 'callback_requested',
      note: `Left customer asked for callback later: "${clean.slice(0, 120)}"`,
      callbackDelayMinutes: 60,
    };
  }

  const reasons: string[] = [];
  if (/slow|speed|buffering|ping|lag|স্পিড|ধীর|স্লো|চলে না|বাফার/i.test(norm)) {
    reasons.push('Slow speed / performance');
  }
  if (/disconnect|drop|red light|los|cut|off|বারবার|বন্ধ|লাল বাতি|কেটে|লাইন থাকে না/i.test(norm)) {
    reasons.push('Frequent disconnect / LOS');
  }
  if (/price|cost|bill|dam|beshi|টাকা|দাম|বিল বেশি|খরচ/i.test(norm)) {
    reasons.push('High bill / pricing');
  }
  if (/shift|move|basha|relocat|গ্রাম|বাসা পরিবর্তন|ছেড়ে|চলে গেছি|থাকি না/i.test(norm)) {
    reasons.push('Relocated / shifted house');
  }
  if (/support|service|phone dhore na|solve|সাপোর্ট|কথা শোনেনা|ঠিক করে না|রেসপন্স/i.test(norm)) {
    reasons.push('Support response delay');
  }
  if (/other isp|onno net|change|নতুন লাইন|অন্য কোম্পান|অন্য আইএসপি/i.test(norm)) {
    reasons.push('Switched to another ISP');
  }

  let reviewScore: number | undefined;
  const ratingMatch =
    normDigits.match(/\b([1-5])\s*(?:\/\s*5|out of 5|star|stars|স্টার|পয়েন্ট|নাম্বার)?\b/i) ||
    normDigits.match(/(?:rating|score|রেটিং|দিবো|দিলাম|দিচ্ছি)\s*[:=-]?\s*([1-5])/i);
  if (ratingMatch) {
    reviewScore = Number(ratingMatch[1]);
  } else if (/এক\b|ek\b/i.test(norm)) {
    reviewScore = 1;
  } else if (/দুই\b|dui\b/i.test(norm)) {
    reviewScore = 2;
  } else if (/তিন\b|tin\b/i.test(norm)) {
    reviewScore = 3;
  } else if (/চার\b|char\b/i.test(norm)) {
    reviewScore = 4;
  } else if (/পাঁচ\b|pach\b|ভালো|bhalo|good|excellent/i.test(norm)) {
    reviewScore = reasons.length > 0 ? 4 : 5;
  } else if (/খুব খারাপ|baje|worst|terrible/i.test(norm)) {
    reviewScore = 1;
  }

  let reconnectInterest: 'yes' | 'maybe' | 'no' | undefined;
  if (/\b(yes|ha|ji|হ্যাঁ|জি|নিব|নিবো|লাগবে|আসবো|reconnect|ফিরে)\b/i.test(norm) && !/না|no|lagbe na|nibo na/i.test(norm)) {
    reconnectInterest = 'yes';
  } else if (/maybe|dekhi|chinta|ভাববো|দেখি|হয়তো|কম হলে|ঠিক হলে/i.test(norm)) {
    reconnectInterest = 'maybe';
  } else if (/\b(no|na|lagbe na|nibo na|দরকার নাই|না|নিবো না)\b/i.test(norm)) {
    reconnectInterest = 'no';
  }

  const leftReason =
    reasons.length > 0
      ? reasons.join(', ')
      : clean.length >= 4
        ? clean.slice(0, 90)
        : `Left review response (${outboundContext.username})`;

  return {
    outcome: 'left_review',
    note: `Exit review from ${outboundContext.name}: ${leftReason}${reviewScore ? ` (${reviewScore}/5)` : ''}`,
    leftReason,
    reviewScore,
    reviewFeedback: clean.slice(0, 260),
    reconnectInterest,
  };
}

function detectOutboundOutcomeFromText(
  text: string,
  outboundContext: OutboundCallContext
): LocalBrainReplyPlan['outboundOutcome'] | undefined {
  if (outboundContext.campaignMode === 'left_exit_review') {
    return detectLeftExitReviewOutcome(text, outboundContext);
  }
  const norm = normalizeForMatch(text);
  if (!norm) return undefined;

  if (
    /call korben na|don'?t call|stop calling|do not call|dnd|বিরক্ত করবেন না|আর কল দিবেন না|কল দেবেন না/i.test(
      norm
    )
  ) {
    return {
      outcome: 'dnd',
      note: `Customer requested no more calls: "${text.slice(0, 100)}"`,
      doNotCall: true,
    };
  }

  if (
    /already paid|paid|diye disi|diye diyechi|diyechi|পেমেন্ট করে দিয়েছি|বিল দিয়েছি|দিয়ে দিয়েছি|দিয়েছি|পরিশোধ করেছি/i.test(
      norm
    )
  ) {
    return {
      outcome: 'already_paid',
      note: `Customer stated already paid: "${text.slice(0, 100)}"`,
    };
  }

  if (
    /pore call|call later|busy|ekhon na|এখন ব্যস্ত|পরে কল|পরে ফোন|1 ঘণ্টা|2 ঘণ্টা|hour/i.test(
      norm
    )
  ) {
    return {
      outcome: 'callback_requested',
      note: `Customer asked for callback later: "${text.slice(0, 100)}"`,
      callbackDelayMinutes: 60,
    };
  }

  if (
    /will pay|dibo|ajke|tonight|tomorrow|kal|আজকে|রাতে|কালকে|বিকাশ করবো|দিয়ে দিব|দিবো/i.test(
      norm
    )
  ) {
    const promiseMatch = text.match(/(আজকে|রাতে|কালকে|tonight|tomorrow|today)/i);
    return {
      outcome: 'will_pay',
      note: `Customer promised payment for ${outboundContext.username}: "${text.slice(0, 100)}"`,
      promiseDate: promiseMatch?.[1] || 'Soon',
    };
  }

  return undefined;
}

export function buildLocalGreetingText(
  config: AgentConfig,
  outboundContext?: OutboundCallContext,
  callerProfile?: InboundCallerProfile
): string {
  const biz = config.trainerProfile?.businessName?.trim() || 'আমাদের আইএসপি সাপোর্ট';
  const outageActive = Boolean(
    config.outageNotice?.enabled &&
      (config.outageNotice.area || config.outageNotice.message)
  );
  const outagePartBn = outageActive
    ? ` জরুরি বিজ্ঞপ্তি: ${config.outageNotice.area ? `${config.outageNotice.area} এলাকায় ` : ''}${config.outageNotice.message || 'মেইনটেন্যান্স কাজ চলছে'}${config.outageNotice.eta ? ` (সম্ভাব্য সমাধান: ${config.outageNotice.eta})` : ''}।`
    : '';
  const outagePartEn = outageActive
    ? ` Notice: ${config.outageNotice.area ? `In ${config.outageNotice.area}, ` : ''}${config.outageNotice.message || 'maintenance is currently ongoing'}${config.outageNotice.eta ? ` (ETA: ${config.outageNotice.eta})` : ''}.`
    : '';

  if (outboundContext?.manualTopic) {
    return localizeText(
      config,
      `আসসালামু আলাইকুম ${outboundContext.name}, ${biz} থেকে বলছি। ${outboundContext.manualTopic}। আপনার কোন সহায়তা প্রয়োজন হলে বলুন অথবা ০ চাপুন।`,
      `Hello ${outboundContext.name}, calling from ${biz}. ${outboundContext.manualTopic}. Please let me know how I can help or press 0 for an agent.`
    );
  }

  if (outboundContext?.isFollowUp) {
    return localizeText(
      config,
      `আসসালামু আলাইকুম ${outboundContext.name}, ${biz} থেকে কল করেছি। আপনার সাম্প্রতিক ইন্টারনেট সমস্যার পর এখন লাইন কি ঠিকমতো চলছে? ঠিক থাকলে ১ চাপুন, সমস্যা থাকলে ২ চাপুন, অথবা আমাদের প্রতিনিধির জন্য ০ চাপুন।`,
      `Hello ${outboundContext.name}, calling from ${biz} to follow up on your recent support issue. Is your internet working smoothly now? Press 1 if resolved, 2 for support, or 0 for an agent.`
    );
  }

  if (outboundContext?.campaignMode === 'left_exit_review') {
    return localizeText(
      config,
      `আসসালামু আলাইকুম ${outboundContext.name}, ${biz} থেকে বলছি। আমাদের ইন্টারনেট সেবা ব্যবহার করার জন্য ধন্যবাদ। দয়া করে বলবেন কি কারণে সংযোগটি বন্ধ করেছেন এবং আমাদের সার্ভিস ১ থেকে ৫ এর মধ্যে কত রেটিং দেবেন? কীপ্যাডে ১ থেকে ৫ চাপতে পারেন অথবা মুখে বলতে পারেন।`,
      `Hello ${outboundContext.name}, calling from ${biz}. Thank you for using our internet service previously. Could you kindly share why you discontinued the connection and rate our service from 1 to 5? You can speak or press 1 to 5.`
    );
  }

  if (outboundContext) {
    const dueStr = outboundContext.billAmount
      ? ` বকেয়া বিল ${outboundContext.billAmount}`
      : '';
    const expStr =
      outboundContext.expiredDate && outboundContext.expiredDate !== 'N/A'
        ? ` মেয়াদ ${outboundContext.expiredDate}`
        : '';
    const bkashNote = config.messaging?.bkashMerchantNumber
      ? ` বিকাশ নম্বর ${config.messaging.bkashMerchantNumber}।`
      : '';
    return localizeText(
      config,
      `আসসালামু আলাইকুম ${outboundContext.name}, ${biz} থেকে বিল রিমাইন্ডার কল। আপনার ইউজারনেম ${outboundContext.username},${dueStr}${expStr}।${bkashNote} আজ পেমেন্ট করলে ১ চাপুন, পেমেন্ট করে থাকলে ২ চাপুন, সমস্যার জন্য ৩ চাপুন, আর কল না চাইলে ৯ চাপুন।`,
      `Hello ${outboundContext.name}, this is a billing reminder from ${biz} for account ${outboundContext.username}. Expiry: ${outboundContext.expiredDate}${outboundContext.billAmount ? `, Amount: ${outboundContext.billAmount}` : ''}. Press 1 if you will pay today, 2 if already paid, 3 for support, or 9 to opt out.`
    );
  }

  const callerNameNoteBn = callerProfile?.name
    ? ` ${callerProfile.name}, স্বাগতম!`
    : '';
  const callerNameNoteEn = callerProfile?.name
    ? ` Welcome ${callerProfile.name}!`
    : '';

  const customIvrBn =
    config.ivrMenu?.enabled !== false && config.ivrMenu?.greetingBn?.trim()
      ? config.ivrMenu.greetingBn.trim()
      : 'বিল ও মেয়াদ জানতে ১, নেট সমস্যায় ২, নতুন প্যাকেজে ৩, বিকাশ বা নগদ নম্বরের জন্য ৪, অথবা সরাসরি এজেন্টের জন্য ০ চাপুন — বা বাংলায় আপনার প্রশ্ন বলুন।';

  const customIvrEn =
    config.ivrMenu?.enabled !== false && config.ivrMenu?.greetingEn?.trim()
      ? config.ivrMenu.greetingEn.trim()
      : 'Press 1 for billing status, 2 for internet support, 3 for packages and new connections, 4 for payment info, or 0 to speak with an agent.';

  return localizeText(
    config,
    `আসসালামু আলাইকুম,${callerNameNoteBn} ${biz}-এ স্বাগতম।${outagePartBn} ${customIvrBn}`,
    `Hello,${callerNameNoteEn} welcome to ${biz}.${outagePartEn} ${customIvrEn}`
  );
}

export function generateLocalBrainReply(params: {
  config: AgentConfig;
  userText: string;
  customerContext: LocalCustomerContext | null;
  outboundContext?: OutboundCallContext;
  callerLabel?: string;
}): LocalBrainReplyPlan {
  const { config, userText, customerContext, outboundContext, callerLabel } = params;
  const biz = config.trainerProfile?.businessName?.trim() || 'আমাদের আইএসপি সাপোর্ট';
  const cleanText = normalizeBengaliUnicode(String(userText || '').trim());
  const normalizedDigitsText = convertBanglaDigitsToEnglish(cleanText);
  const paymentInfo = extractTrxIdAndPaymentDetails(normalizedDigitsText);

  // 1. Outbound call outcome detection (when caller responds to billing reminder)
  if (outboundContext) {
    const detectedOutcome = detectOutboundOutcomeFromText(cleanText, outboundContext);
    if (detectedOutcome) {
      const replyText =
        detectedOutcome.outcome === 'dnd'
          ? localizeText(
              config,
              `জি বুঝতে পেরেছি, আপনার নম্বরটি রিমাইন্ডার তালিকা থেকে বাদ দেওয়া হয়েছে। ধন্যবাদ।`,
              `Understood, we have removed your number from reminder calls. Thank you.`,
              cleanText
            )
          : detectedOutcome.outcome === 'already_paid'
            ? localizeText(
                config,
                `ধন্যবাদ! পেমেন্ট করার জন্য কৃতজ্ঞতা। আপনার TrxID থাকলে হোয়াটসঅ্যাপে পাঠিয়ে দিতে পারেন। ভালো থাকবেন।`,
                `Thank you for your payment! If needed you can share the TrxID on WhatsApp. Have a great day.`,
                cleanText
              )
            : detectedOutcome.outcome === 'callback_requested'
              ? localizeText(
                  config,
                  `জি অবশ্যই, আমরা কিছুক্ষণ পর আবার কল করবো। ধন্যবাদ।`,
                  `Sure, we will call you back later. Thank you.`,
                  cleanText
                )
              : detectedOutcome.outcome === 'left_review'
                ? localizeText(
                    config,
                    `আপনার মূল্যবান মতামত ও রিভিউয়ের জন্য অসংখ্য ধন্যবাদ। আমরা আমাদের টিমকে জানিয়েছি এবং ভবিষ্যতে আরও ভালো সেবা দিতে চেষ্টা করবো। ভালো থাকবেন।`,
                    `Thank you very much for sharing your honest feedback and review! Our team has noted it so we can serve you better in the future. Have a wonderful day.`,
                    cleanText
                  )
                : localizeText(
                    config,
                    `ধন্যবাদ! অনুগ্রহ করে বিকাশ বা নগদে রেফারেন্সে আপনার ইউজারনেম ${outboundContext.username} দিয়ে পেমেন্ট করবেন। ভালো থাকবেন।`,
                    `Thank you! Please pay using your username ${outboundContext.username} as reference. Have a great day.`,
                    cleanText
                  );
      return {
        replyText,
        matchSource: 'outbound_outcome',
        createTicket: false,
        ticketCategory:
          detectedOutcome.outcome === 'left_review'
            ? 'left_exit_review'
            : 'billing_followup',
        ticketSeverity: 'low',
        ticketSummary: detectedOutcome.note,
        outboundOutcome: detectedOutcome,
      };
    }
  }

  // 2. Payment TrxID detected (always prioritize capturing payment verification!)
  if (paymentInfo.trxId) {
    return {
      replyText: localizeText(
        config,
        `ধন্যবাদ! আপনার পেমেন্ট TrxID (${paymentInfo.trxId}) পাওয়া গেছে। আমাদের বিলিং সিস্টেম এটি যাচাই করে দ্রুত আপনার লাইন আপডেট করবে।`,
        `Thank you! We received your payment TrxID (${paymentInfo.trxId}). Our billing system is verifying it now.`,
        cleanText
      ),
      matchSource: 'payment_trx',
      createTicket: true,
      ticketCategory: 'payment_verification',
      ticketSeverity: 'high',
      ticketSummary: `Payment TrxID submitted: ${paymentInfo.trxId}${paymentInfo.amount ? ` (${paymentInfo.amount} BDT)` : ''} — "${cleanText.slice(0, 180)}"`,
      trxIdSubmitted: paymentInfo.trxId,
      detectedAmount: paymentInfo.amount,
      detectedProvider: paymentInfo.provider,
    };
  }

  // 3. Explicit Human Agent / Transfer Request
  if (
    /\b(human|agent|representative|manager|supervisor|operator|transfer|manush|manus)\b|মানুষ|এজেন্ট|ম্যানেজার|অপারেটর|প্রতিনিধি|সরাসরি\s*কথা|কথা\s*বলবো/i.test(
      cleanText
    )
  ) {
    const dept: 'sales' | 'technical' | 'billing' | 'default' =
      /sales|new|package|নতুন|প্যাকেজ/i.test(cleanText)
        ? 'sales'
        : /tech|noc|slow|down|los|লাল|নেট/i.test(cleanText)
          ? 'technical'
          : /bill|due|payment|বিল|পেমেন্ট/i.test(cleanText)
            ? 'billing'
            : 'default';
    return {
      replyText: localizeText(
        config,
        `অবশ্যই, আমি এখনই আপনাকে আমাদের সাপোর্ট প্রতিনিধির সাথে কানেক্ট করে দিচ্ছি। দয়া করে একটু লাইনে থাকুন।`,
        `Certainly, I am transferring you to a human support specialist now. Please stay on the line.`,
        cleanText
      ),
      matchSource: 'human_transfer',
      createTicket: false,
      ticketCategory: 'callback_request',
      ticketSeverity: 'medium',
      ticketSummary: `Caller requested human transfer (${dept})`,
      transferRequested: true,
      transferDepartment: dept,
    };
  }

  // 3b. Direct customer identifier provided mid-call (phone number or short username) when profile matched
  const isIdentifierOnly =
    /^(?:(?:\+?88)?01[3-9]\d{8}|[a-zA-Z0-9._-]{3,24})$/.test(
      normalizedDigitsText.replace(/\s+/g, '')
    );
  if (isIdentifierOnly && customerContext?.found) {
    return {
      replyText: formatCustomerStatusReply(config, customerContext, cleanText),
      matchSource: 'live_status',
      createTicket: customerContext.onuStatus === 'los',
      ticketCategory:
        customerContext.onuStatus === 'los' ||
        customerContext.onlineStatus === 'offline'
          ? 'technical_support'
          : 'billing_followup',
      ticketSeverity: customerContext.onuStatus === 'los' ? 'high' : 'low',
      ticketSummary: `Account lookup (${customerContext.username}): ${cleanText}`,
    };
  }

  // 4. User-Trained Q&A Rules (AI Trainer!) — checked BEFORE generic built-in handlers
  const trainedMatch = matchBestTrainingRule(cleanText, config.trainingItems || []);
  if (trainedMatch) {
    const rawAns = trainedMatch.item.answer;
    let cleanedReply = cleanTrainedAnswerText(rawAns);

    // Enrich payment rule reply with real configured bKash / Nagad numbers if present
    const bk = config.messaging?.bkashMerchantNumber?.trim();
    const ng = config.messaging?.nagadNumber?.trim();
    if (
      trainedMatch.item.category === 'billing' &&
      /বিকাশ|নগদ|bkash|nagad/i.test(cleanedReply) &&
      (bk || ng) &&
      !/01[3-9]\d{8}/.test(cleanedReply)
    ) {
      const nums = [
        bk ? `বিকাশ: ${bk}` : '',
        ng ? `নগদ: ${ng}` : '',
      ]
        .filter(Boolean)
        .join(', ');
      cleanedReply = `${cleanedReply} (${nums})`;
    }

    const mentionsTransfer =
      /transfer_to_human|কানেক্ট\s*করে\s*দিচ্ছি|ট্রান্সফার/i.test(rawAns);
    const mentionsComplaint =
      /report_customer_complaint|কমপ্লেইন\s*লগ|টিকেট/i.test(rawAns) ||
      trainedMatch.item.category === 'support';
    const mentionsLead =
      /notify_team_telegram|সেলস\s*টিমকে\s*জানাবে/i.test(rawAns) ||
      (trainedMatch.item.category === 'sales' &&
        /নিতে চাই|নতুন|nibo|nebo|lagbe/i.test(cleanText));
    const allowMt = Boolean(
      config.mikrotik?.enabled &&
        config.mikrotik?.allowAiControl &&
        customerContext?.found &&
        customerContext.username
    );
    const isSlowOrMac = /slow|স্লো|stuck|রিস্টার্ট|mac|রাউটার\s*চেঞ্জ/i.test(
      cleanText
    );

    return {
      replyText: cleanedReply,
      matchedRuleId: trainedMatch.item.id,
      matchedRuleQuestion: trainedMatch.item.question,
      matchSource: 'trained_rule',
      createTicket: mentionsComplaint || mentionsLead,
      ticketCategory: mentionsLead
        ? 'sales_lead'
        : trainedMatch.item.category === 'billing'
          ? 'billing_followup'
          : 'technical_support',
      ticketSeverity: mentionsComplaint || mentionsLead ? 'high' : 'medium',
      ticketSummary: `Matched trained rule "${trainedMatch.item.question.slice(0, 80)}": "${cleanText.slice(0, 180)}"`,
      transferRequested: mentionsTransfer,
      transferDepartment: 'default',
      mikrotikAction:
        allowMt && isSlowOrMac
          ? /mac|রাউটার\s*চেঞ্জ/i.test(cleanText)
            ? 'clear_mac'
            : 'kick_session'
          : 'none',
    };
  }

  // 5. Active Outage Notice Check (when caller asks about no internet / outage)
  if (
    config.outageNotice?.enabled &&
    /নেট\s*নাই|নেট\s*চলছে\s*না|নেট\s*চলতেছে\s*না|down|outage|cut|বন্ধ|লাল\s*বাতি|los|internet|net nai|cholche na/i.test(
      cleanText
    )
  ) {
    const areaPart = config.outageNotice.area
      ? `${config.outageNotice.area} এলাকায় `
      : '';
    const etaPart = config.outageNotice.eta
      ? ` সম্ভাব্য সমাধান সময়: ${config.outageNotice.eta}।`
      : '';
    return {
      replyText: localizeText(
        config,
        `দুঃখিত, বর্তমানে ${areaPart}${config.outageNotice.message || 'ফাইবার লাইনের কাজ চলছে'}।${etaPart} কাজ শেষ হলেই লাইন অটো চালু হয়ে যাবে।`,
        `Sorry for the inconvenience. ${config.outageNotice.area ? `In ${config.outageNotice.area}, ` : ''}${config.outageNotice.message || 'maintenance is currently in progress'}.${config.outageNotice.eta ? ` Expected resolution: ${config.outageNotice.eta}.` : ''}`,
        cleanText
      ),
      matchSource: 'outage_notice',
      createTicket: true,
      ticketCategory: 'service_outage',
      ticketSeverity: 'high',
      ticketSummary: `Outage inquiry (${config.outageNotice.area || 'General'}): "${cleanText.slice(0, 180)}"`,
    };
  }

  // 6. Live Customer Billing / ONU / Line Check (from SmartISP / MikroTik)
  if (
    /বিল|bill|due|বকেয়া|বাকি|মেয়াদ|meyad|mehad|expire|status|চেক|check|line|লাইন|onu|online|net|কত\s*টাকা|koto\s*taka/i.test(
      cleanText
    ) &&
    !/প্যাকেজ|package|নতুন|notun|new\s*connection/i.test(cleanText)
  ) {
    if (customerContext?.found) {
      const isLineIssue =
        customerContext.onuStatus === 'los' ||
        customerContext.onlineStatus === 'offline';
      return {
        replyText: formatCustomerStatusReply(config, customerContext, cleanText),
        matchSource: 'live_status',
        createTicket: customerContext.onuStatus === 'los',
        ticketCategory: isLineIssue ? 'technical_support' : 'billing_followup',
        ticketSeverity: customerContext.onuStatus === 'los' ? 'high' : 'low',
        ticketSummary: `Customer status check (${customerContext.username}): ${cleanText.slice(0, 180)}`,
      };
    }
    if (!/বিকাশ|নগদ|bkash|nagad/i.test(cleanText)) {
      return {
        replyText: localizeText(
          config,
          `আপনার বিল, মেয়াদ এবং লাইনের অবস্থা চেক করতে অনুগ্রহ করে আপনার PPPoE ইউজারনেম অথবা নিবন্ধিত মোবাইল নম্বরটি বলুন।`,
          `To check your bill, expiry date, and line status, please share your PPPoE username or registered mobile number.`,
          cleanText
        ),
        matchSource: 'live_status',
        createTicket: false,
        ticketCategory: 'billing_followup',
        ticketSeverity: 'low',
        ticketSummary: `Requested customer identifier for account check: "${cleanText.slice(0, 180)}"`,
      };
    }
  }

  // 7. Packages, Pricing & Coverage Areas
  const activePkgs = (config.ispPackages || []).filter((p) => p.active);
  const areas = config.coverageAreas || [];
  if (
    /প্যাকেজ|package|price|plan|mbps|speed|রেট|দাম|dam|নতুন\s*লাইন|সংযোগ|নতুন\s*কানেকশন|new\s*connection|notun\s*line|coverage|এলাকা|কভারেজ/i.test(
      cleanText
    )
  ) {
    const matchedArea = areas.find((a) =>
      cleanText.toLowerCase().includes(a.toLowerCase())
    );
    const isLead = /নিতে চাই|নিবো|নেবো|নতুন\s*সংযোগ|new\s*connection|notun|install|লাগবে|nibo|nebo/i.test(
      cleanText
    );
    const pkgTextBn =
      activePkgs.length > 0
        ? activePkgs
            .slice(0, 6)
            .map(
              (p) =>
                `• ${p.name}: ${p.speedMbps} — ${p.monthlyPrice}/মাস${p.setupFee ? ` (সেটআপ: ${p.setupFee})` : ''}`
            )
            .join('\n')
        : 'আমাদের একাধিক সাশ্রয়ী ফাইবার ইন্টারনেট প্যাকেজ রয়েছে।';
    const pkgTextEn =
      activePkgs.length > 0
        ? activePkgs
            .slice(0, 6)
            .map(
              (p) =>
                `• ${p.name}: ${p.speedMbps} — ${p.monthlyPrice}/mo${p.setupFee ? ` (Setup: ${p.setupFee})` : ''}`
            )
            .join('\n')
        : 'We offer fast fiber internet packages.';
    const areaNoteBn = matchedArea
      ? ` হ্যাঁ, ${matchedArea} এলাকায় আমাদের কভারেজ চালু আছে!`
      : areas.length > 0
        ? ` কভারেজ এলাকা: ${areas.slice(0, 8).join(', ')}।`
        : '';

    return {
      replyText: localizeText(
        config,
        `${biz} ইন্টারনেট প্যাকেজসমূহ:\n${pkgTextBn}${areaNoteBn}\nনতুন সংযোগের জন্য আপনার নাম, মোবাইল নম্বর ও ঠিকানা বলুন, আমাদের টিম দ্রুত যোগাযোগ করবে।`,
        `${biz} Packages:\n${pkgTextEn}${matchedArea ? ` Coverage is available in ${matchedArea}!` : ''}`,
        cleanText
      ),
      matchSource: isLead ? 'sales_lead' : 'packages_coverage',
      createTicket: isLead,
      ticketCategory: 'sales_lead',
      ticketSeverity: isLead ? 'high' : 'low',
      ticketSummary: `Package/New connection inquiry${matchedArea ? ` (${matchedArea})` : ''}: "${cleanText.slice(0, 180)}"`,
      detectedAddress: matchedArea,
    };
  }

  // 8. Technical Support / Complaint (Slow speed, LOS, Red Light, No Net)
  if (
    /লাল\s*বাতি|লস|নেট\s*নাই|নেট\s*চলছে\s*না|নেট\s*চলতেছে\s*না|নেট\s*পাচ্ছি\s*না|slow|slo|los|complaint|problem|সমস্যা|কাজ\s*করছে\s*না|disconnect|রাউটার|router|বাফারিং|পিং|cholche na|chole na|net nai/i.test(
      cleanText
    )
  ) {
    const allowMt = Boolean(
      config.mikrotik?.enabled &&
        config.mikrotik?.allowAiControl &&
        customerContext?.found &&
        customerContext.username
    );
    const isMacIssue = /mac|রাউটার\s*চেঞ্জ|রাউটার\s*পরিবর্তন|new router/i.test(
      cleanText
    );
    const isSlowIssue = /slow|slo|স্লো|buffering|বাফারিং|ping|পিং|stuck/i.test(
      cleanText
    );
    const mtAction: 'none' | 'kick_session' | 'clear_mac' = allowMt
      ? isMacIssue
        ? 'clear_mac'
        : isSlowIssue
          ? 'kick_session'
          : 'none'
      : 'none';

    const mtMsgBn =
      mtAction !== 'none'
        ? ' আমি আপনার PPPoE লাইনটি রিসেট ও রিফ্রেশ করে দিয়েছি — ১ মিনিট পর আবার চেক করে দেখুন।'
        : '';

    return {
      replyText: localizeText(
        config,
        `দুঃখিত সমস্যার জন্য। আপনার বিষয়টি আমাদের টেকনিক্যাল সাপোর্ট টিমের কাছে টিকেট হিসেবে পাঠানো হয়েছে — শীঘ্রই টেকনিশিয়ান যোগাযোগ করবে।${mtMsgBn}`,
        `Sorry for the trouble. I have logged a technical support ticket for our team and a technician will follow up shortly.`,
        cleanText
      ),
      matchSource: 'complaint',
      createTicket: true,
      ticketCategory: 'technical_support',
      ticketSeverity: 'high',
      ticketSummary: `Support complaint (${callerLabel || customerContext?.username || 'Caller'}): "${cleanText.slice(0, 200)}"`,
      mikrotikAction: mtAction,
    };
  }

  // 9. Payment Numbers / Billing Inquiry without customer context
  if (/বিকাশ|নগদ|রকেট|bkash|bikash|nagad|nogod|বিল|bill|payment|পেমেন্ট/i.test(cleanText)) {
    const bk = config.messaging?.bkashMerchantNumber?.trim();
    const ng = config.messaging?.nagadNumber?.trim();
    if (bk || ng) {
      return {
        replyText: localizeText(
          config,
          `আমাদের পেমেন্ট নম্বর: ${bk ? `বিকাশ ${bk}` : ''}${bk && ng ? ', এবং ' : ''}${ng ? `নগদ ${ng}` : ''}। রেফারেন্সে আপনার PPPoE ইউজারনেম দিয়ে পেমেন্ট করে TrxID-টি এখানে বলুন বা হোয়াটসঅ্যাপে পাঠিয়ে দিন।`,
          `Our payment numbers -> ${bk ? `bKash: ${bk}` : ''}${bk && ng ? ', ' : ''}${ng ? `Nagad: ${ng}` : ''}. Please include your PPPoE username as reference and share the TrxID.`,
          cleanText
        ),
        matchSource: 'live_status',
        createTicket: false,
        ticketCategory: 'billing_followup',
        ticketSeverity: 'low',
        ticketSummary: `Payment number inquiry: "${cleanText.slice(0, 180)}"`,
      };
    }
    return {
      replyText: localizeText(
        config,
        `বিকাশ বা নগদে রেফারেন্সে আপনার PPPoE ইউজারনেম দিয়ে পেমেন্ট করতে পারবেন। পেমেন্ট করার পর TrxID বা আপনার ইউজারনেম বলুন, আমি যাচাই করে দিচ্ছি।`,
        `You can pay via bKash or Nagad using your PPPoE username as reference, then share your TrxID here for instant verification.`,
        cleanText
      ),
      matchSource: 'live_status',
      createTicket: false,
      ticketCategory: 'billing_followup',
      ticketSeverity: 'low',
      ticketSummary: `Payment inquiry: "${cleanText.slice(0, 180)}"`,
    };
  }

  // 10. Natural Bangladeshi Bengali Language Request & Conversational Greetings / Small Talk
  if (
    /বাংলা\s*(?:য়|তে|ই)?\s*(?:কথা\s*)?বল|bangla(?:y|te)?\s*bol|speak\s*bengali/i.test(
      cleanText
    )
  ) {
    return {
      replyText:
        `জি অবশ্যই, আমি সম্পূর্ণ বাংলাতেই কথা বলছি। ${biz}-এর পক্ষ থেকে কীভাবে আপনাকে সাহায্য করতে পারি বলুন?`,
      matchSource: 'fallback',
      createTicket: false,
      ticketCategory: 'technical_support',
      ticketSeverity: 'low',
      ticketSummary: `Caller asked to speak Bengali: "${cleanText.slice(0, 120)}"`,
    };
  }

  if (
    /আসসালামু|সালাম|হ্যালো|হাই|হেলো|কেমন\s*আছ|কি\s*অবস্থা|শুনতে\s*পাচ্ছ|তোমার\s*নাম|তুমি\s*কে|assalamu|salam|hello|hi+|hlw|kemon\s*ach|shunte\s*pach/i.test(
      cleanText
    )
  ) {
    return {
      replyText: localizeText(
        config,
        `ওয়ালাইকুম আসসালাম! ${biz} থেকে বলছি, আলহামদুলিল্লাহ ভালো আছি। আপনার ইন্টারনেট বিল, লাইন চেক, নতুন প্যাকেজ বা যেকোনো সমস্যায় কীভাবে সাহায্য করতে পারি বলুন?`,
        `Hello! Welcome to ${biz}. How can I assist you today with your billing, internet line, or packages?`,
        cleanText
      ),
      matchSource: 'fallback',
      createTicket: false,
      ticketCategory: 'technical_support',
      ticketSeverity: 'low',
      ticketSummary: `Greeting: "${cleanText.slice(0, 120)}"`,
    };
  }

  if (
    /ধন্যবাদ|অসংখ্য\s*ধন্যবাদ|আল্লাহ\s*হাফেজ|খোদা\s*হাফেজ|ভালো\s*থাকবেন|ঠিক\s*আছে|আচ্ছা|ওকে|বাই|dhonnobad|thanks|thank\s*you|allah\s*hafez|khoda\s*hafez|thik\s*ache|accha|bye/i.test(
      cleanText
    )
  ) {
    return {
      replyText: localizeText(
        config,
        `আপনাকেও ধন্যবাদ! আর কোনো সহায়তা লাগলে নির্দ্বিধায় বলুন অথবা কল করুন। ভালো থাকবেন, আল্লাহ হাফেজ।`,
        `You're welcome! Please let us know if you need anything else. Have a great day!`,
        cleanText
      ),
      matchSource: 'fallback',
      createTicket: false,
      ticketCategory: 'technical_support',
      ticketSeverity: 'low',
      ticketSummary: `Closing / acknowledgement: "${cleanText.slice(0, 120)}"`,
    };
  }

  // 11. Custom Trainer Fallback Instruction (ignoring untouched legacy English default when in Bengali/Bilingual mode)
  const rawCustomFallback = config.trainerProfile?.fallbackInstruction?.trim() || '';
  const useCustomFallback =
    Boolean(rawCustomFallback) &&
    (config.languageMode === 'en' ||
      rawCustomFallback !== LEGACY_ENGLISH_FALLBACK);

  const fallbackReply = useCustomFallback
    ? cleanTrainedAnswerText(rawCustomFallback)
    : localizeText(
        config,
        DEFAULT_BENGALI_FALLBACK,
        `Thank you for contacting ${biz}. Please share your PPPoE username or let me know if you need billing, line status, packages, or technical support.`,
        cleanText
      );

  return {
    replyText: fallbackReply,
    matchSource: 'fallback',
    createTicket: false,
    ticketCategory: 'technical_support',
    ticketSeverity: 'low',
    ticketSummary: `Direct server inquiry: "${cleanText.slice(0, 200)}"`,
  };
}
