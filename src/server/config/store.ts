import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolveServerEnvGeminiKeys } from '../ai/GeminiKeyPool.ts';
import {
  getDecryptedTenantKeyPool,
  hasAnyUsablePoolKey,
} from './tenantSecrets.ts';
import type {
  AgentConfig,
  AiEngineMode,
  AiTrainerProfile,
  AiTrainingItem,
  CallHistoryRecord,
  ComplaintRecord,
  DepartmentExtensionsConfig,
  IspPackageItem,
  IvrActionType,
  IvrMenuConfig,
  OutageDetectorConfig,
  OutageNoticeConfig,
  PublicAgentConfig,
  SmartIspConfig,
  SmartIspCustomerRecord,
  TicketStatus,
  TrainerCategory,
  TrainerSpeakingStyle,
  ZoneRouteRule,
} from '../../shared/types.ts';
import {
  DEFAULT_BENGALI_FALLBACK,
  buildDefaultBengaliTrainingItems,
} from '../../shared/bengaliPresets.ts';
import { normalizeTelegramChatId } from '../notifications/telegram.ts';
import {
  getDefaultMessagingConfig,
  sanitizeMessagingConfig,
} from '../messaging/customerMessenger.ts';
import {
  getDefaultMikrotikConfig,
  sanitizeMikrotikConfig,
  sanitizeMikrotikRouters,
  toPublicMikrotikRouters,
} from '../isp/mikrotikClient.ts';
import {
  getDefaultOltConfig,
  sanitizeOltConfig,
  toPublicOltConfig,
} from '../isp/oltClient.ts';
import {
  getDefaultPaymentGatewayConfig,
  sanitizePaymentGatewayConfig,
  toPublicPaymentGatewayConfig,
} from '../isp/paymentGateway.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TENANTS_DIR = path.join(DATA_DIR, 'tenants');

export const AVAILABLE_VOICES = [
  { id: 'Kore', name: 'Kore', tone: 'Warm, clear female voice' },
  { id: 'Puck', name: 'Puck', tone: 'Upbeat, conversational male voice' },
  { id: 'Aoede', name: 'Aoede', tone: 'Natural, expressive female voice' },
  { id: 'Charon', name: 'Charon', tone: 'Calm, authoritative male voice' },
  { id: 'Zephyr', name: 'Zephyr', tone: 'Bright, attentive neutral voice' },
  { id: 'Fenrir', name: 'Fenrir', tone: 'Deep, steady male voice' },
];

export const DEFAULT_SYSTEM_PROMPT = `You are a polite, helpful Bangladeshi ISP customer support voice assistant answering live phone calls.
- Speak naturally in warm, everyday Bangladeshi Bengali (বাংলাদেশি স্বতঃস্ফূর্ত ও ভদ্র কথ্য বাংলা — যেমন: "আসসালামু আলাইকুম", "জি", "ভাইয়া/স্যার", "বিকাশ", "নগদ", "রাউটার", "লাল বাতি/লস", "ইউজারনেম") whenever the caller speaks Bengali or Banglish. Switch to English only if the caller speaks full English.
- Avoid stiff, overly formal, or bookish translation Bengali; keep spoken responses crisp and natural (1 to 3 short sentences at a time).
- Never read out markdown symbols, asterisks, bullet points, or URLs.
- If the caller asks to speak with a human agent, supervisor, or technical specialist, immediately call the transfer_to_human tool and tell the caller in Bengali that you are transferring them now.`;

export function assertValidTenantUid(uid: string): string {
  const clean = String(uid || '').trim();
  if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(clean)) {
    throw new Error('Invalid tenant account identifier.');
  }
  return clean;
}

export function getTenantDir(uid: string): string {
  const clean = assertValidTenantUid(uid);
  if (!fs.existsSync(TENANTS_DIR)) {
    fs.mkdirSync(TENANTS_DIR, { recursive: true });
  }
  const resolved = path.resolve(TENANTS_DIR, clean);
  if (!resolved.startsWith(TENANTS_DIR + path.sep)) {
    throw new Error('Resolved tenant path escapes tenants root directory.');
  }
  if (!fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }
  return resolved;
}

export function listExistingTenantUids(): string[] {
  if (!fs.existsSync(TENANTS_DIR)) return [];
  try {
    return fs
      .readdirSync(TENANTS_DIR, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && /^[a-zA-Z0-9_\-]{1,128}$/.test(ent.name))
      .map((ent) => ent.name);
  } catch {
    return [];
  }
}

export function claimLegacyRootDataForTenant(uid: string): boolean {
  const tenantDir = getTenantDir(uid);
  const legacyFiles = ['config.json', 'call_history.json', 'campaign.json'];
  let movedAny = false;

  for (const fileName of legacyFiles) {
    const legacyPath = path.join(DATA_DIR, fileName);
    const tenantPath = path.join(tenantDir, fileName);
    if (fs.existsSync(legacyPath) && !fs.existsSync(tenantPath)) {
      try {
        fs.renameSync(legacyPath, tenantPath);
        movedAny = true;
      } catch {
        try {
          fs.copyFileSync(legacyPath, tenantPath);
          fs.unlinkSync(legacyPath);
          movedAny = true;
        } catch {
          // ignore if locked/unreadable
        }
      }
    }
  }
  return movedAny;
}

function getConfigPath(uid: string): string {
  return path.join(getTenantDir(uid), 'config.json');
}

function getHistoryPath(uid: string): string {
  return path.join(getTenantDir(uid), 'call_history.json');
}

function getTicketsPath(uid: string): string {
  return path.join(getTenantDir(uid), 'tickets.json');
}

function getSmartIspCustomersPath(uid: string): string {
  return path.join(getTenantDir(uid), 'smartisp_customers.json');
}

export function getDefaultSmartIspConfig(): SmartIspConfig {
  return {
    enabled: false,
    softwareType: 'smartisp',
    authMode: 'web_login',
    panelUrl: '',
    username: '',
    password: '',
    apiKeyHeader: 'X-Authorization',
    loginPath: '/login',
    clientListPath: '',
    liveSearchPath: '',
    autoSyncIntervalHours: 3,
    autoSyncIntervalMinutes: 180,
    liveLookupOnCall: true,
    autoRemindEnabled: true,
    autoRemindDaysBefore: 3,
    autoRemindIncludeExpired: true,
    autoRemindAutoStart: true,
    lastSyncAt: null,
    lastSyncError: null,
    lastCustomerCount: 0,
    lastExpiredCount: 0,
    lastSourcePath: null,
  };
}

export function sanitizeSmartIspConfig(
  input: Partial<SmartIspConfig> | undefined,
  fallback: SmartIspConfig = getDefaultSmartIspConfig()
): SmartIspConfig {
  if (!input || typeof input !== 'object') return fallback;
  const cleanPath = (v: unknown, fb: string, allowEmpty = false): string => {
    if (typeof v !== 'string') return fb;
    const trimmed = v.trim().slice(0, 200);
    if (!trimmed) return allowEmpty ? '' : fb;
    return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  };
  const fallbackMinutes =
    typeof fallback.autoSyncIntervalMinutes === 'number' &&
    Number.isFinite(fallback.autoSyncIntervalMinutes)
      ? Math.max(0, Math.min(1440, Math.round(fallback.autoSyncIntervalMinutes)))
      : Math.max(
          0,
          Math.min(1440, Math.round((fallback.autoSyncIntervalHours ?? 3) * 60))
        );

  let syncMinutes = fallbackMinutes;
  if (
    input.autoSyncIntervalMinutes !== undefined &&
    Number.isFinite(Number(input.autoSyncIntervalMinutes))
  ) {
    syncMinutes = Math.max(
      0,
      Math.min(1440, Math.round(Number(input.autoSyncIntervalMinutes)))
    );
  } else if (
    input.autoSyncIntervalHours !== undefined &&
    Number.isFinite(Number(input.autoSyncIntervalHours))
  ) {
    syncMinutes = Math.max(
      0,
      Math.min(1440, Math.round(Number(input.autoSyncIntervalHours) * 60))
    );
  }
  const interval = syncMinutes > 0 ? Number((syncMinutes / 60).toFixed(4)) : 0;

  const validSoftware = new Set([
    'smartisp',
    'radiusmanager',
    'isp_digital',
    'custom',
  ]);
  const softwareType =
    typeof input.softwareType === 'string' &&
    validSoftware.has(input.softwareType)
      ? (input.softwareType as SmartIspConfig['softwareType'])
      : fallback.softwareType || 'smartisp';

  const authMode =
    input.authMode === 'api_key' || input.authMode === 'web_login'
      ? input.authMode
      : fallback.authMode || 'web_login';

  const apiKeyHeader =
    typeof input.apiKeyHeader === 'string' &&
    /^[a-zA-Z0-9\-]{2,48}$/.test(input.apiKeyHeader.trim())
      ? input.apiKeyHeader.trim()
      : fallback.apiKeyHeader || 'X-Authorization';

  return {
    enabled:
      typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    softwareType,
    authMode,
    panelUrl:
      typeof input.panelUrl === 'string'
        ? input.panelUrl.trim().replace(/\/+$/, '').slice(0, 260)
        : fallback.panelUrl,
    username:
      typeof input.username === 'string'
        ? input.username.trim().slice(0, 120)
        : fallback.username,
    password:
      typeof input.password === 'string' && input.password.length > 0
        ? input.password.slice(0, 200)
        : fallback.password,
    apiKeyHeader,
    loginPath: cleanPath(input.loginPath, fallback.loginPath || '/login', false),
    clientListPath: cleanPath(
      input.clientListPath,
      fallback.clientListPath || '',
      true
    ),
    liveSearchPath: cleanPath(
      input.liveSearchPath,
      fallback.liveSearchPath || '',
      true
    ),
    autoSyncIntervalHours: interval,
    autoSyncIntervalMinutes: syncMinutes,
    liveLookupOnCall:
      typeof input.liveLookupOnCall === 'boolean'
        ? input.liveLookupOnCall
        : fallback.liveLookupOnCall,
    autoRemindEnabled:
      typeof input.autoRemindEnabled === 'boolean'
        ? input.autoRemindEnabled
        : fallback.autoRemindEnabled ?? true,
    autoRemindDaysBefore: (() => {
      const rawDays =
        input.autoRemindDaysBefore !== undefined
          ? Number(input.autoRemindDaysBefore)
          : fallback.autoRemindDaysBefore ?? 3;
      return Number.isFinite(rawDays)
        ? Math.max(0, Math.min(15, Math.round(rawDays)))
        : 3;
    })(),
    autoRemindIncludeExpired:
      typeof input.autoRemindIncludeExpired === 'boolean'
        ? input.autoRemindIncludeExpired
        : fallback.autoRemindIncludeExpired ?? true,
    autoRemindAutoStart:
      typeof input.autoRemindAutoStart === 'boolean'
        ? input.autoRemindAutoStart
        : fallback.autoRemindAutoStart ?? true,
    lastSyncAt:
      input.lastSyncAt === null || typeof input.lastSyncAt === 'string'
        ? input.lastSyncAt
        : fallback.lastSyncAt,
    lastSyncError:
      input.lastSyncError === null || typeof input.lastSyncError === 'string'
        ? input.lastSyncError
        : fallback.lastSyncError,
    lastCustomerCount:
      typeof input.lastCustomerCount === 'number' &&
      Number.isFinite(input.lastCustomerCount)
        ? Math.max(0, Math.round(input.lastCustomerCount))
        : fallback.lastCustomerCount,
    lastExpiredCount:
      typeof input.lastExpiredCount === 'number' &&
      Number.isFinite(input.lastExpiredCount)
        ? Math.max(0, Math.round(input.lastExpiredCount))
        : fallback.lastExpiredCount,
    lastSourcePath:
      input.lastSourcePath === null || typeof input.lastSourcePath === 'string'
        ? input.lastSourcePath
        : fallback.lastSourcePath,
  };
}

export function getDefaultTrainerProfile(): AiTrainerProfile {
  return {
    businessName: '',
    agentPersona: 'ভদ্র ও সহায়ক বাংলাদেশি আইএসপি কাস্টমার সাপোর্ট অ্যাসিস্ট্যান্ট',
    speakingStyle: 'polite_short',
    fallbackInstruction: DEFAULT_BENGALI_FALLBACK,
    generalRules:
      'সবসময় আসসালামু আলাইকুম দিয়ে ভদ্র ও সহজ বাংলাদেশি বাংলায় কথা বলবে। বাংলা বা বাংলিশে প্রশ্ন করলে সবসময় স্বাভাবিক বাংলাতেই উত্তর দেবে।',
  };
}

export function getDefaultOutageNotice(): OutageNoticeConfig {
  return {
    enabled: false,
    area: '',
    message: '',
    eta: '',
    updatedAt: new Date().toISOString(),
  };
}

export function getDefaultDepartmentExtensions(): DepartmentExtensionsConfig {
  return {
    sales: '',
    technical: '',
    billing: '',
  };
}

export function sanitizeOutageNotice(
  input: Partial<OutageNoticeConfig> | undefined,
  fallback: OutageNoticeConfig = getDefaultOutageNotice()
): OutageNoticeConfig {
  if (!input || typeof input !== 'object') return fallback;
  return {
    enabled:
      typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    area:
      typeof input.area === 'string'
        ? input.area.trim().slice(0, 120)
        : fallback.area,
    message:
      typeof input.message === 'string'
        ? input.message.trim().slice(0, 400)
        : fallback.message,
    eta:
      typeof input.eta === 'string'
        ? input.eta.trim().slice(0, 80)
        : fallback.eta,
    updatedAt: new Date().toISOString(),
  };
}

export function sanitizeDepartmentExtensions(
  input: Partial<DepartmentExtensionsConfig> | undefined,
  fallback: DepartmentExtensionsConfig = getDefaultDepartmentExtensions()
): DepartmentExtensionsConfig {
  if (!input || typeof input !== 'object') return fallback;
  const cleanExt = (v: unknown, fb: string) =>
    typeof v === 'string' ? v.trim().replace(/[^a-zA-Z0-9+*#_\-]/g, '').slice(0, 32) : fb;
  return {
    sales: cleanExt(input.sales, fallback.sales),
    technical: cleanExt(input.technical, fallback.technical),
    billing: cleanExt(input.billing, fallback.billing),
  };
}

export function sanitizeDndNumbers(
  input: unknown,
  fallback: string[] = []
): string[] {
  if (!Array.isArray(input)) return fallback;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (out.length >= 2000) break;
    const digits = String(item || '').replace(/[^\d+]/g, '').trim();
    if (digits.length < 6 || digits.length > 20) continue;
    const key = digits.replace(/\D/g, '').slice(-10);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(digits);
  }
  return out;
}

export function sanitizeZoneRoutes(
  input: unknown,
  fallback: ZoneRouteRule[] = []
): ZoneRouteRule[] {
  if (!Array.isArray(input)) return fallback;
  const out: ZoneRouteRule[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (out.length >= 100) break;
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Partial<ZoneRouteRule>;
    const zone = typeof rec.zone === 'string' ? rec.zone.trim().slice(0, 120) : '';
    if (!zone) continue;
    const rawId =
      typeof rec.id === 'string' && /^[a-zA-Z0-9_\-]{1,64}$/.test(rec.id.trim())
        ? rec.id.trim()
        : `zone_${out.length + 1}_${Date.now().toString(36)}`;
    if (seen.has(rawId)) continue;
    seen.add(rawId);

    out.push({
      id: rawId,
      zone,
      technicianName:
        typeof rec.technicianName === 'string'
          ? rec.technicianName.trim().slice(0, 80)
          : '',
      phoneNumber:
        typeof rec.phoneNumber === 'string'
          ? rec.phoneNumber.trim().replace(/[^\d+\-\s]/g, '').slice(0, 32)
          : '',
      transferExtension:
        typeof rec.transferExtension === 'string'
          ? rec.transferExtension.trim().replace(/[^a-zA-Z0-9+*#_\-]/g, '').slice(0, 32)
          : '',
      telegramChatId:
        typeof rec.telegramChatId === 'string'
          ? normalizeTelegramChatId(rec.telegramChatId)
          : '',
    });
  }
  return out;
}

const VALID_TRAINER_CATEGORIES = new Set<TrainerCategory>([
  'general',
  'billing',
  'support',
  'sales',
  'policy',
]);

const VALID_SPEAKING_STYLES = new Set<TrainerSpeakingStyle>([
  'polite_short',
  'warm_detailed',
  'direct_formal',
]);

export function sanitizeTrainerProfile(
  input: Partial<AiTrainerProfile> | undefined,
  fallback: AiTrainerProfile = getDefaultTrainerProfile()
): AiTrainerProfile {
  if (!input || typeof input !== 'object') return fallback;
  const rawStyle = input.speakingStyle;
  return {
    businessName:
      typeof input.businessName === 'string'
        ? input.businessName.trim().slice(0, 120)
        : fallback.businessName,
    agentPersona:
      typeof input.agentPersona === 'string'
        ? input.agentPersona.trim().slice(0, 200)
        : fallback.agentPersona,
    speakingStyle:
      typeof rawStyle === 'string' &&
      VALID_SPEAKING_STYLES.has(rawStyle as TrainerSpeakingStyle)
        ? (rawStyle as TrainerSpeakingStyle)
        : fallback.speakingStyle,
    fallbackInstruction:
      typeof input.fallbackInstruction === 'string'
        ? input.fallbackInstruction.trim().slice(0, 500)
        : fallback.fallbackInstruction,
    generalRules:
      typeof input.generalRules === 'string'
        ? input.generalRules.trim().slice(0, 2000)
        : fallback.generalRules,
  };
}

export function sanitizeTrainingItems(
  input: unknown,
  fallback: AiTrainingItem[] = []
): AiTrainingItem[] {
  if (!Array.isArray(input)) return fallback;
  const out: AiTrainingItem[] = [];
  const seenIds = new Set<string>();
  const nowIso = new Date().toISOString();

  for (const raw of input) {
    if (out.length >= 100) break;
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Partial<AiTrainingItem>;
    const question =
      typeof rec.question === 'string' ? rec.question.trim().slice(0, 300) : '';
    const answer =
      typeof rec.answer === 'string' ? rec.answer.trim().slice(0, 1000) : '';
    if (!question || !answer) continue;

    const rawId =
      typeof rec.id === 'string' && /^[a-zA-Z0-9_\-]{1,64}$/.test(rec.id.trim())
        ? rec.id.trim()
        : `qa_${out.length + 1}_${Date.now().toString(36)}`;
    if (seenIds.has(rawId)) continue;
    seenIds.add(rawId);

    const cat =
      typeof rec.category === 'string' &&
      VALID_TRAINER_CATEGORIES.has(rec.category as TrainerCategory)
        ? (rec.category as TrainerCategory)
        : 'general';

    out.push({
      id: rawId,
      question,
      answer,
      category: cat,
      enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
      updatedAt:
        typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
          ? rec.updatedAt.trim().slice(0, 64)
          : nowIso,
    });
  }

  return out;
}

export function sanitizeIspPackages(
  input: unknown,
  fallback: IspPackageItem[] = []
): IspPackageItem[] {
  if (!Array.isArray(input)) return fallback;
  const out: IspPackageItem[] = [];
  const seenIds = new Set<string>();

  for (const raw of input) {
    if (out.length >= 40) break;
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Partial<IspPackageItem>;
    const name =
      typeof rec.name === 'string' ? rec.name.trim().slice(0, 80) : '';
    const speedMbps =
      typeof rec.speedMbps === 'string'
        ? rec.speedMbps.trim().slice(0, 40)
        : '';
    const monthlyPrice =
      typeof rec.monthlyPrice === 'string'
        ? rec.monthlyPrice.trim().slice(0, 40)
        : '';
    if (!name || (!speedMbps && !monthlyPrice)) continue;

    const rawId =
      typeof rec.id === 'string' && /^[a-zA-Z0-9_\-]{1,64}$/.test(rec.id.trim())
        ? rec.id.trim()
        : `pkg_${out.length + 1}_${Date.now().toString(36)}`;
    if (seenIds.has(rawId)) continue;
    seenIds.add(rawId);

    out.push({
      id: rawId,
      name,
      speedMbps,
      monthlyPrice,
      setupFee:
        typeof rec.setupFee === 'string'
          ? rec.setupFee.trim().slice(0, 40)
          : '',
      features:
        typeof rec.features === 'string'
          ? rec.features.trim().slice(0, 160)
          : '',
      active: typeof rec.active === 'boolean' ? rec.active : true,
    });
  }

  return out;
}

export function sanitizeCoverageAreas(
  input: unknown,
  fallback: string[] = []
): string[] {
  let rawList: unknown[] = [];
  if (Array.isArray(input)) {
    rawList = input;
  } else if (typeof input === 'string') {
    rawList = input.split(/[\r\n,;]+/);
  } else {
    return fallback;
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    if (out.length >= 120) break;
    if (typeof entry !== 'string') continue;
    const clean = entry.trim().slice(0, 80);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function getDefaultOutageDetectorConfig(): OutageDetectorConfig {
  return {
    enabled: false,
    minOfflineCount: 4,
    minOfflinePercent: 45,
    cooldownMinutes: 30,
    autoEnableOutageNotice: false,
    autoBroadcastWhatsApp: false,
    proactiveLowSignalEnabled: false,
    lowSignalThresholdDbm: -27,
    autoMessageLowSignal: false,
  };
}

export function sanitizeOutageDetectorConfig(
  input: Partial<OutageDetectorConfig> | undefined,
  fallback: OutageDetectorConfig = getDefaultOutageDetectorConfig()
): OutageDetectorConfig {
  if (!input || typeof input !== 'object') return fallback;
  const rawThresh = Number(
    input.lowSignalThresholdDbm ?? fallback.lowSignalThresholdDbm ?? -27
  );
  const lowSignalThresholdDbm = Number.isFinite(rawThresh)
    ? Math.max(-38, Math.min(-15, Math.round(rawThresh * 10) / 10))
    : -27;
  return {
    enabled:
      typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    minOfflineCount: clampRange(
      input.minOfflineCount ?? fallback.minOfflineCount,
      2,
      200
    ),
    minOfflinePercent: clampRange(
      input.minOfflinePercent ?? fallback.minOfflinePercent,
      10,
      100
    ),
    cooldownMinutes: clampRange(
      input.cooldownMinutes ?? fallback.cooldownMinutes,
      5,
      720
    ),
    autoEnableOutageNotice:
      typeof input.autoEnableOutageNotice === 'boolean'
        ? input.autoEnableOutageNotice
        : fallback.autoEnableOutageNotice,
    autoBroadcastWhatsApp:
      typeof input.autoBroadcastWhatsApp === 'boolean'
        ? input.autoBroadcastWhatsApp
        : fallback.autoBroadcastWhatsApp,
    proactiveLowSignalEnabled:
      typeof input.proactiveLowSignalEnabled === 'boolean'
        ? input.proactiveLowSignalEnabled
        : fallback.proactiveLowSignalEnabled ?? false,
    lowSignalThresholdDbm,
    autoMessageLowSignal:
      typeof input.autoMessageLowSignal === 'boolean'
        ? input.autoMessageLowSignal
        : fallback.autoMessageLowSignal ?? false,
  };
}

const VALID_IVR_ACTIONS: Set<IvrActionType> = new Set([
  'check_bill',
  'tech_support',
  'new_connection',
  'send_bkash_wa',
  'transfer_sales',
  'transfer_tech',
  'transfer_billing',
  'transfer_operator',
]);

export function getDefaultIvrMenuConfig(): IvrMenuConfig {
  return {
    enabled: true,
    holdMusicEnabled: true,
    greetingBn:
      'অটোমেটেড মেনু: বিল ও সংযোগের তথ্যের জন্য ১, ইন্টারনেট সমস্যার জন্য ২, নতুন সংযোগের জন্য ৩, হোয়াটসঅ্যাপে বিকাশ পেমেন্ট লিংক পেতে ৪, অথবা সরাসরি অপারেটরের জন্য ০ চাপুন।',
    greetingEn:
      'Automated menu: Press 1 for bill status, 2 for technical support, 3 for new connection, 4 for bKash link on WhatsApp, or 0 for operator.',
    options: [
      { digit: '1', label: 'বিল ও মেয়াদ / Bill & Expiry', action: 'check_bill' },
      { digit: '2', label: 'টেকনিক্যাল সাপোর্ট / Line Support', action: 'tech_support' },
      { digit: '3', label: 'নতুন সংযোগ / New Connection', action: 'new_connection' },
      { digit: '4', label: 'বিকাশ লিংক (WhatsApp) / bKash Info', action: 'send_bkash_wa' },
      { digit: '0', label: 'সরাসরি অপারেটর / Human Operator', action: 'transfer_operator' },
    ],
  };
}

export function sanitizeIvrMenuConfig(
  input: Partial<IvrMenuConfig> | undefined,
  fallback: IvrMenuConfig = getDefaultIvrMenuConfig()
): IvrMenuConfig {
  if (!input || typeof input !== 'object') return fallback;
  const rawOptions = Array.isArray(input.options)
    ? input.options
    : fallback.options;
  const seenDigits = new Set<string>();
  const sanitizedOptions: IvrMenuConfig['options'] = [];
  for (const item of rawOptions) {
    if (!item || typeof item !== 'object') continue;
    const digit = String(item.digit || '').trim().slice(0, 1);
    if (!/^[0-9*#]$/.test(digit) || seenDigits.has(digit)) continue;
    seenDigits.add(digit);
    const action: IvrActionType = VALID_IVR_ACTIONS.has(item.action as IvrActionType)
      ? (item.action as IvrActionType)
      : 'transfer_operator';
    sanitizedOptions.push({
      digit,
      label: String(item.label || `Option ${digit}`).trim().slice(0, 80) || `Option ${digit}`,
      action,
    });
  }
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    holdMusicEnabled:
      typeof input.holdMusicEnabled === 'boolean'
        ? input.holdMusicEnabled
        : fallback.holdMusicEnabled,
    greetingBn:
      typeof input.greetingBn === 'string' && input.greetingBn.trim()
        ? input.greetingBn.trim().slice(0, 600)
        : fallback.greetingBn,
    greetingEn:
      typeof input.greetingEn === 'string' && input.greetingEn.trim()
        ? input.greetingEn.trim().slice(0, 600)
        : fallback.greetingEn,
    options: sanitizedOptions.length > 0 ? sanitizedOptions : fallback.options,
  };
}

function getDefaultConfig(): AgentConfig {
  return {
    sipDomain: '',
    sipPort: 5060,
    sipUsername: '',
    sipAuthUser: '',
    sipPassword: '',
    sipTransport: 'UDP',
    publicIp: process.env.PUBLIC_IP?.trim() || '',
    rtpPortRangeStart: 10000,
    rtpPortRangeEnd: 10100,
    keepAliveIntervalSec: 25,
    registerExpiresSec: 120,
    voiceName: 'Kore',
    languageMode: 'bilingual',
    aiEngineMode: 'auto',
    transferExtension: '101',
    transferMode: 'bridge',
    departmentExtensions: getDefaultDepartmentExtensions(),
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    trainerProfile: getDefaultTrainerProfile(),
    trainingItems: buildDefaultBengaliTrainingItems(),
    bargeInSensitivity: 'medium',
    tokenSaverEnabled: true,
    silenceHangupSec: 30,
    voicemailAutoCut: true,
    recordingRetentionDays: 30,
    autoRegister: true,
    receiveIncomingCalls: true,
    autoCallbackEnabled: true,
    telegramEnabled: false,
    telegramBotToken: '',
    telegramChatId: '',
    dailySummaryTelegramEnabled: true,
    outageNotice: getDefaultOutageNotice(),
    dndNumbers: [],
    billingWebhookSecret: crypto.randomBytes(20).toString('hex'),
    smartIsp: getDefaultSmartIspConfig(),
    messaging: getDefaultMessagingConfig(),
    mikrotik: getDefaultMikrotikConfig(),
    mikrotikRouters: [],
    olt: getDefaultOltConfig(),
    paymentGateway: getDefaultPaymentGatewayConfig(),
    techOtpRequired: false,
    outageDetector: getDefaultOutageDetectorConfig(),
    zoneRoutes: [],
    ispPackages: [],
    coverageAreas: [],
    ivrMenu: getDefaultIvrMenuConfig(),
  };
}

export function loadConfig(uid: string): AgentConfig {
  const defaults = getDefaultConfig();
  const configPath = getConfigPath(uid);

  if (!fs.existsSync(configPath)) {
    return defaults;
  }

  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<AgentConfig>;
    const needsSecretPersist =
      !parsed.billingWebhookSecret ||
      typeof parsed.billingWebhookSecret !== 'string' ||
      parsed.billingWebhookSecret.trim().length < 16;

    const loaded: AgentConfig = {
      ...defaults,
      ...parsed,
      rtpPortRangeStart: clampPort(
        parsed.rtpPortRangeStart ?? defaults.rtpPortRangeStart,
        10000
      ),
      rtpPortRangeEnd: clampPort(
        parsed.rtpPortRangeEnd ?? defaults.rtpPortRangeEnd,
        10100
      ),
      keepAliveIntervalSec: clampRange(
        parsed.keepAliveIntervalSec ?? defaults.keepAliveIntervalSec,
        10,
        120
      ),
      registerExpiresSec: clampRange(
        parsed.registerExpiresSec ?? defaults.registerExpiresSec,
        30,
        3600
      ),
      sipTransport: parsed.sipTransport === 'TCP' ? 'TCP' : 'UDP',
      languageMode:
        parsed.languageMode === 'bn' || parsed.languageMode === 'en'
          ? parsed.languageMode
          : 'bilingual',
      aiEngineMode:
        parsed.aiEngineMode === 'direct_server' ||
        parsed.aiEngineMode === 'gemini_live'
          ? (parsed.aiEngineMode as AiEngineMode)
          : 'auto',
      bargeInSensitivity:
        parsed.bargeInSensitivity === 'low' ||
        parsed.bargeInSensitivity === 'high'
          ? parsed.bargeInSensitivity
          : 'medium',
      tokenSaverEnabled:
        typeof parsed.tokenSaverEnabled === 'boolean'
          ? parsed.tokenSaverEnabled
          : defaults.tokenSaverEnabled,
      silenceHangupSec: clampSilenceHangup(
        parsed.silenceHangupSec ?? defaults.silenceHangupSec
      ),
      voicemailAutoCut:
        typeof parsed.voicemailAutoCut === 'boolean'
          ? parsed.voicemailAutoCut
          : defaults.voicemailAutoCut,
      recordingRetentionDays: clampRange(
        parsed.recordingRetentionDays ?? defaults.recordingRetentionDays,
        1,
        365
      ),
      transferMode: parsed.transferMode === 'refer' ? 'refer' : 'bridge',
      departmentExtensions: sanitizeDepartmentExtensions(
        parsed.departmentExtensions,
        defaults.departmentExtensions
      ),
      ...normalizeSipEndpoint(
        parsed.sipDomain ?? defaults.sipDomain,
        clampPort(parsed.sipPort ?? defaults.sipPort, 5060)
      ),
      receiveIncomingCalls:
        typeof parsed.receiveIncomingCalls === 'boolean'
          ? parsed.receiveIncomingCalls
          : defaults.receiveIncomingCalls,
      autoCallbackEnabled:
        typeof parsed.autoCallbackEnabled === 'boolean'
          ? parsed.autoCallbackEnabled
          : defaults.autoCallbackEnabled,
      telegramEnabled:
        typeof parsed.telegramEnabled === 'boolean'
          ? parsed.telegramEnabled
          : defaults.telegramEnabled,
      telegramBotToken:
        typeof parsed.telegramBotToken === 'string'
          ? parsed.telegramBotToken.trim()
          : defaults.telegramBotToken,
      telegramChatId:
        typeof parsed.telegramChatId === 'string'
          ? normalizeTelegramChatId(parsed.telegramChatId)
          : defaults.telegramChatId,
      dailySummaryTelegramEnabled:
        typeof parsed.dailySummaryTelegramEnabled === 'boolean'
          ? parsed.dailySummaryTelegramEnabled
          : defaults.dailySummaryTelegramEnabled,
      outageNotice: sanitizeOutageNotice(
        parsed.outageNotice,
        defaults.outageNotice
      ),
      dndNumbers: sanitizeDndNumbers(parsed.dndNumbers, defaults.dndNumbers),
      billingWebhookSecret: needsSecretPersist
        ? defaults.billingWebhookSecret
        : parsed.billingWebhookSecret!.trim(),
      trainerProfile: sanitizeTrainerProfile(
        parsed.trainerProfile,
        defaults.trainerProfile
      ),
      trainingItems: sanitizeTrainingItems(
        parsed.trainingItems,
        defaults.trainingItems
      ),
      smartIsp: sanitizeSmartIspConfig(parsed.smartIsp, defaults.smartIsp),
      messaging: sanitizeMessagingConfig(parsed.messaging, defaults.messaging),
      mikrotik: sanitizeMikrotikConfig(parsed.mikrotik, defaults.mikrotik),
      mikrotikRouters: sanitizeMikrotikRouters(
        parsed.mikrotikRouters,
        defaults.mikrotikRouters || []
      ),
      olt: sanitizeOltConfig(parsed.olt, defaults.olt),
      techOtpRequired:
        typeof parsed.techOtpRequired === 'boolean'
          ? parsed.techOtpRequired
          : Boolean(defaults.techOtpRequired),
      outageDetector: sanitizeOutageDetectorConfig(
        parsed.outageDetector,
        defaults.outageDetector
      ),
      zoneRoutes: sanitizeZoneRoutes(parsed.zoneRoutes, defaults.zoneRoutes),
      ispPackages: sanitizeIspPackages(parsed.ispPackages, defaults.ispPackages),
      coverageAreas: sanitizeCoverageAreas(
        parsed.coverageAreas,
        defaults.coverageAreas
      ),
      ivrMenu: sanitizeIvrMenuConfig(parsed.ivrMenu, defaults.ivrMenu),
    };

    // Disable legacy auto-outage notices and clear auto-generated POP outage banner
    let autoOutageCleared = false;
    if (
      loaded.outageNotice?.enabled &&
      /মেইন ফাইবার লাইন বা POP-এ সাময়িক সমস্যা/i.test(
        loaded.outageNotice.message || ''
      )
    ) {
      loaded.outageNotice = getDefaultOutageNotice();
      autoOutageCleared = true;
    }
    if (
      loaded.outageDetector.enabled ||
      loaded.outageDetector.autoEnableOutageNotice ||
      loaded.outageDetector.autoBroadcastWhatsApp
    ) {
      loaded.outageDetector = {
        ...loaded.outageDetector,
        enabled: false,
        autoEnableOutageNotice: false,
        autoBroadcastWhatsApp: false,
        proactiveLowSignalEnabled: false,
        autoMessageLowSignal: false,
      };
      autoOutageCleared = true;
    }

    if (needsSecretPersist || autoOutageCleared) {
      try {
        fs.writeFileSync(configPath, JSON.stringify(loaded, null, 2), {
          mode: 0o600,
        });
      } catch {
        // ignore write failure on read
      }
    }
    return loaded;
  } catch {
    return defaults;
  }
}

export function saveConfig(
  uid: string,
  incoming: Partial<AgentConfig>,
  current: AgentConfig
): AgentConfig {
  const configPath = getConfigPath(uid);

  const endpoint = normalizeSipEndpoint(
    String(incoming.sipDomain ?? current.sipDomain),
    clampPort(incoming.sipPort ?? current.sipPort, 5060)
  );

  const next: AgentConfig = {
    sipDomain: endpoint.sipDomain,
    sipPort: endpoint.sipPort,
    sipUsername: String(incoming.sipUsername ?? current.sipUsername).trim(),
    sipAuthUser: String(incoming.sipAuthUser ?? current.sipAuthUser).trim(),
    sipPassword:
      typeof incoming.sipPassword === 'string' && incoming.sipPassword.length > 0
        ? incoming.sipPassword
        : current.sipPassword,
    sipTransport: incoming.sipTransport === 'TCP' ? 'TCP' : 'UDP',
    publicIp: String(incoming.publicIp ?? current.publicIp).trim(),
    rtpPortRangeStart: clampPort(
      incoming.rtpPortRangeStart ?? current.rtpPortRangeStart,
      10000
    ),
    rtpPortRangeEnd: clampPort(
      incoming.rtpPortRangeEnd ?? current.rtpPortRangeEnd,
      10100
    ),
    keepAliveIntervalSec: clampRange(
      incoming.keepAliveIntervalSec ?? current.keepAliveIntervalSec,
      10,
      120
    ),
    registerExpiresSec: clampRange(
      incoming.registerExpiresSec ?? current.registerExpiresSec,
      30,
      3600
    ),
    voiceName: String(incoming.voiceName ?? current.voiceName).trim() || 'Kore',
    languageMode:
      incoming.languageMode === 'bn' || incoming.languageMode === 'en'
        ? incoming.languageMode
        : 'bilingual',
    aiEngineMode:
      incoming.aiEngineMode === 'direct_server' ||
      incoming.aiEngineMode === 'gemini_live' ||
      incoming.aiEngineMode === 'auto'
        ? incoming.aiEngineMode
        : current.aiEngineMode || 'auto',
    transferExtension: String(
      incoming.transferExtension ?? current.transferExtension
    ).trim(),
    transferMode:
      incoming.transferMode === 'refer'
        ? 'refer'
        : incoming.transferMode === 'bridge'
          ? 'bridge'
          : current.transferMode,
    departmentExtensions: sanitizeDepartmentExtensions(
      incoming.departmentExtensions,
      current.departmentExtensions
    ),
    systemPrompt: String(incoming.systemPrompt ?? current.systemPrompt),
    trainerProfile: sanitizeTrainerProfile(
      incoming.trainerProfile,
      current.trainerProfile
    ),
    trainingItems: sanitizeTrainingItems(
      incoming.trainingItems,
      current.trainingItems
    ),
    bargeInSensitivity:
      incoming.bargeInSensitivity === 'low' ||
      incoming.bargeInSensitivity === 'high'
        ? incoming.bargeInSensitivity
        : 'medium',
    tokenSaverEnabled:
      typeof incoming.tokenSaverEnabled === 'boolean'
        ? incoming.tokenSaverEnabled
        : current.tokenSaverEnabled,
    silenceHangupSec:
      incoming.silenceHangupSec !== undefined
        ? clampSilenceHangup(incoming.silenceHangupSec)
        : current.silenceHangupSec,
    voicemailAutoCut:
      typeof incoming.voicemailAutoCut === 'boolean'
        ? incoming.voicemailAutoCut
        : current.voicemailAutoCut,
    recordingRetentionDays:
      incoming.recordingRetentionDays !== undefined
        ? clampRange(incoming.recordingRetentionDays, 1, 365)
        : current.recordingRetentionDays,
    autoRegister:
      typeof incoming.autoRegister === 'boolean'
        ? incoming.autoRegister
        : current.autoRegister,
    receiveIncomingCalls:
      typeof incoming.receiveIncomingCalls === 'boolean'
        ? incoming.receiveIncomingCalls
        : current.receiveIncomingCalls,
    autoCallbackEnabled:
      typeof incoming.autoCallbackEnabled === 'boolean'
        ? incoming.autoCallbackEnabled
        : current.autoCallbackEnabled,
    telegramEnabled:
      typeof incoming.telegramEnabled === 'boolean'
        ? incoming.telegramEnabled
        : current.telegramEnabled,
    telegramBotToken:
      typeof incoming.telegramBotToken === 'string' &&
      incoming.telegramBotToken.trim().length > 0
        ? incoming.telegramBotToken.trim()
        : current.telegramBotToken,
    telegramChatId: normalizeTelegramChatId(
      String(incoming.telegramChatId ?? current.telegramChatId)
    ),
    dailySummaryTelegramEnabled:
      typeof incoming.dailySummaryTelegramEnabled === 'boolean'
        ? incoming.dailySummaryTelegramEnabled
        : current.dailySummaryTelegramEnabled,
    outageNotice: sanitizeOutageNotice(
      incoming.outageNotice,
      current.outageNotice
    ),
    dndNumbers:
      incoming.dndNumbers !== undefined
        ? sanitizeDndNumbers(incoming.dndNumbers, current.dndNumbers)
        : current.dndNumbers,
    billingWebhookSecret:
      typeof incoming.billingWebhookSecret === 'string' &&
      incoming.billingWebhookSecret.trim().length >= 16
        ? incoming.billingWebhookSecret.trim().slice(0, 96)
        : current.billingWebhookSecret || crypto.randomBytes(20).toString('hex'),
    smartIsp: sanitizeSmartIspConfig(incoming.smartIsp, current.smartIsp),
    messaging: sanitizeMessagingConfig(incoming.messaging, current.messaging),
    mikrotik: sanitizeMikrotikConfig(incoming.mikrotik, current.mikrotik),
    mikrotikRouters:
      incoming.mikrotikRouters !== undefined
        ? sanitizeMikrotikRouters(
            incoming.mikrotikRouters,
            current.mikrotikRouters || []
          )
        : current.mikrotikRouters || [],
    olt: sanitizeOltConfig(incoming.olt, current.olt || getDefaultOltConfig()),
    paymentGateway: sanitizePaymentGatewayConfig(
      incoming.paymentGateway,
      current.paymentGateway || getDefaultPaymentGatewayConfig()
    ),
    techOtpRequired:
      typeof incoming.techOtpRequired === 'boolean'
        ? incoming.techOtpRequired
        : Boolean(current.techOtpRequired),
    outageDetector: sanitizeOutageDetectorConfig(
      incoming.outageDetector,
      current.outageDetector
    ),
    zoneRoutes:
      incoming.zoneRoutes !== undefined
        ? sanitizeZoneRoutes(incoming.zoneRoutes, current.zoneRoutes)
        : current.zoneRoutes,
    ispPackages:
      incoming.ispPackages !== undefined
        ? sanitizeIspPackages(incoming.ispPackages, current.ispPackages)
        : current.ispPackages,
    coverageAreas:
      incoming.coverageAreas !== undefined
        ? sanitizeCoverageAreas(incoming.coverageAreas, current.coverageAreas)
        : current.coverageAreas,
    ivrMenu:
      incoming.ivrMenu !== undefined
        ? sanitizeIvrMenuConfig(
            incoming.ivrMenu,
            current.ivrMenu || getDefaultIvrMenuConfig()
          )
        : current.ivrMenu || getDefaultIvrMenuConfig(),
  };

  if (next.rtpPortRangeEnd <= next.rtpPortRangeStart) {
    next.rtpPortRangeEnd = Math.min(65535, next.rtpPortRangeStart + 100);
  }

  fs.writeFileSync(configPath, JSON.stringify(next, null, 2), {
    mode: 0o600,
  });

  return next;
}

function normalizeSipEndpoint(
  rawDomain: string,
  rawPort: number
): { sipDomain: string; sipPort: number } {
  let host = rawDomain.trim().replace(/^sips?:/i, '');
  let port = rawPort;
  const colonIdx = host.lastIndexOf(':');
  if (colonIdx > 0 && !host.includes(']')) {
    const maybePort = Number(host.slice(colonIdx + 1));
    if (Number.isInteger(maybePort) && maybePort >= 1 && maybePort <= 65535) {
      host = host.slice(0, colonIdx).trim();
      port = maybePort;
    }
  }
  return { sipDomain: host, sipPort: port };
}

export function toPublicConfig(config: AgentConfig): PublicAgentConfig {
  const {
    sipPassword,
    telegramBotToken,
    smartIsp,
    messaging,
    mikrotik,
    mikrotikRouters,
    olt,
    paymentGateway,
    ...rest
  } = config;
  const { password: smartIspPassword, ...publicSmartIsp } =
    smartIsp || getDefaultSmartIspConfig();
  const {
    whatsappWebhookSecret,
    smsGatewaySecret,
    messengerPageAccessToken,
    messengerAppSecret,
    ...publicMessaging
  } = messaging || getDefaultMessagingConfig();
  const { password: mikrotikPassword, ...publicMikrotik } =
    mikrotik || getDefaultMikrotikConfig();
  return {
    ...rest,
    sipPasswordSet: Boolean(sipPassword && sipPassword.length > 0),
    telegramBotTokenSet: Boolean(
      telegramBotToken && telegramBotToken.trim().length > 0
    ),
    geminiApiKeyConfigured: Boolean(
      resolveServerEnvGeminiKeys().length > 0 ||
        hasAnyUsablePoolKey() ||
        (() => {
          const platformPool = getDecryptedTenantKeyPool('__platform__', 'platform');
          return platformPool.keys.length > 0;
        })()
    ),
    smartIsp: {
      ...publicSmartIsp,
      passwordSet: Boolean(smartIspPassword && smartIspPassword.length > 0),
    },
    messaging: {
      ...publicMessaging,
      whatsappWebhookSecretSet: Boolean(
        whatsappWebhookSecret && whatsappWebhookSecret.length > 0
      ),
      smsGatewaySecretSet: Boolean(
        smsGatewaySecret && smsGatewaySecret.length > 0
      ),
      messengerPageAccessTokenSet: Boolean(
        messengerPageAccessToken && messengerPageAccessToken.trim().length > 0
      ),
      messengerAppSecretSet: Boolean(
        messengerAppSecret && messengerAppSecret.trim().length > 0
      ),
    },
    mikrotik: {
      ...publicMikrotik,
      passwordSet: Boolean(mikrotikPassword && mikrotikPassword.length > 0),
    },
    mikrotikRouters: toPublicMikrotikRouters(mikrotikRouters),
    olt: toPublicOltConfig(olt),
    paymentGateway: toPublicPaymentGatewayConfig(paymentGateway),
  };
}

export function loadSmartIspCustomers(uid: string): SmartIspCustomerRecord[] {
  const filePath = getSmartIspCustomersPath(uid);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SmartIspCustomerRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveSmartIspCustomers(
  uid: string,
  customers: SmartIspCustomerRecord[]
): SmartIspCustomerRecord[] {
  const filePath = getSmartIspCustomersPath(uid);
  const trimmed = customers.slice(0, 10000);
  fs.writeFileSync(filePath, JSON.stringify(trimmed, null, 2), {
    mode: 0o600,
  });
  return trimmed;
}

export function loadCallHistory(uid: string): CallHistoryRecord[] {
  const historyPath = getHistoryPath(uid);
  if (!fs.existsSync(historyPath)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(historyPath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CallHistoryRecord[]) : [];
  } catch {
    return [];
  }
}

export function appendCallHistory(
  uid: string,
  record: CallHistoryRecord,
  existing: CallHistoryRecord[]
): CallHistoryRecord[] {
  const historyPath = getHistoryPath(uid);
  const updated = [record, ...existing].slice(0, 300);
  fs.writeFileSync(historyPath, JSON.stringify(updated, null, 2), {
    mode: 0o600,
  });
  return updated;
}

export function saveCallHistoryList(
  uid: string,
  history: CallHistoryRecord[]
): CallHistoryRecord[] {
  const historyPath = getHistoryPath(uid);
  const trimmed = history.slice(0, 300);
  fs.writeFileSync(historyPath, JSON.stringify(trimmed, null, 2), {
    mode: 0o600,
  });
  return trimmed;
}

export function clearCallHistoryFile(uid: string): void {
  const historyPath = getHistoryPath(uid);
  fs.writeFileSync(historyPath, JSON.stringify([], null, 2), {
    mode: 0o600,
  });
}

export function loadTickets(uid: string): ComplaintRecord[] {
  const ticketsPath = getTicketsPath(uid);
  if (!fs.existsSync(ticketsPath)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(ticketsPath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as ComplaintRecord[]).map((t) => ({
          ...t,
          status:
            t.status === 'in_progress' || t.status === 'resolved'
              ? t.status
              : 'open',
        }))
      : [];
  } catch {
    return [];
  }
}

export function saveTickets(
  uid: string,
  tickets: ComplaintRecord[]
): ComplaintRecord[] {
  const ticketsPath = getTicketsPath(uid);
  const trimmed = tickets.slice(0, 300);
  fs.writeFileSync(ticketsPath, JSON.stringify(trimmed, null, 2), {
    mode: 0o600,
  });
  return trimmed;
}

export function updateTicketInList(
  uid: string,
  tickets: ComplaintRecord[],
  ticketId: string,
  patch: {
    status?: TicketStatus;
    followUpCalledAt?: string;
    resolutionNote?: string;
    resolutionPhotoDataUrl?: string;
    resolvedBy?: string;
    otpVerified?: boolean;
    materialsUsed?: Array<{
      itemId: string;
      name: string;
      unit: string;
      quantity: number;
    }>;
  }
): ComplaintRecord[] {
  const safePhoto =
    typeof patch.resolutionPhotoDataUrl === 'string' &&
    /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/i.test(
      patch.resolutionPhotoDataUrl.trim()
    ) &&
    patch.resolutionPhotoDataUrl.trim().length <= 1_800_000
      ? patch.resolutionPhotoDataUrl.trim()
      : undefined;
  const safeNote =
    typeof patch.resolutionNote === 'string'
      ? patch.resolutionNote.trim().slice(0, 600)
      : undefined;
  const safeResolvedBy =
    typeof patch.resolvedBy === 'string'
      ? patch.resolvedBy.trim().slice(0, 120)
      : undefined;

  const next = tickets.map((t) => {
    if (t.id !== ticketId) return t;
    const nextStatus = patch.status ?? t.status ?? 'open';
    return {
      ...t,
      status: nextStatus,
      resolvedAt:
        nextStatus === 'resolved'
          ? t.resolvedAt || new Date().toISOString()
          : undefined,
      ...(patch.followUpCalledAt
        ? { followUpCalledAt: patch.followUpCalledAt }
        : {}),
      ...(safeNote !== undefined ? { resolutionNote: safeNote } : {}),
      ...(safePhoto !== undefined ? { resolutionPhotoDataUrl: safePhoto } : {}),
      ...(safeResolvedBy !== undefined ? { resolvedBy: safeResolvedBy } : {}),
      ...(typeof patch.otpVerified === 'boolean'
        ? { otpVerified: patch.otpVerified }
        : {}),
      ...(Array.isArray(patch.materialsUsed) && patch.materialsUsed.length > 0
        ? { materialsUsed: patch.materialsUsed }
        : {}),
    };
  });
  return saveTickets(uid, next);
}

function clampPort(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 65535) return fallback;
  return Math.round(n);
}

function clampRange(value: unknown, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function clampSilenceHangup(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 30;
  const rounded = Math.round(n);
  if (rounded <= 0) return 0;
  return Math.max(15, Math.min(120, rounded));
}
