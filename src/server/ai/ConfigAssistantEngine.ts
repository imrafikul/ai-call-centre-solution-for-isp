import fs from 'fs';
import path from 'path';
import { ThinkingLevel, Type } from '@google/genai';
import type {
  AgentConfig,
  AiEngineMode,
  AssistantChatMessage,
  LanguageMode,
  SipTransferMode,
  SipTransport,
  TrainerCategory,
  TrainerSpeakingStyle,
} from '../../shared/types.ts';
import { getTenantDir } from '../config/store.ts';
import {
  getCachedStandardAiClient,
  orderCandidateKeys,
  reportKeyFailure,
  reportKeySuccess,
  type CandidateGeminiKey,
} from './GeminiKeyPool.ts';
import { convertBanglaDigitsToEnglish } from './LocalBrainEngine.ts';
import { BENGALI_ISP_TRAINING_PRESETS } from '../../shared/bengaliPresets.ts';

export type ConfigAssistantAction =
  | {
      type: 'update_trainer_profile';
      businessName?: string;
      agentPersona?: string;
      speakingStyle?: TrainerSpeakingStyle;
      generalRules?: string;
      fallbackInstruction?: string;
    }
  | {
      type: 'update_core_settings';
      languageMode?: LanguageMode;
      aiEngineMode?: AiEngineMode;
      voiceName?: string;
      receiveIncomingCalls?: boolean;
      autoRegister?: boolean;
      tokenSaverEnabled?: boolean;
      silenceHangupSec?: number;
      voicemailAutoCut?: boolean;
      systemPrompt?: string;
    }
  | {
      type: 'update_sip_settings';
      sipDomain?: string;
      sipPort?: number;
      sipUsername?: string;
      sipAuthUser?: string;
      sipPassword?: string;
      sipTransport?: SipTransport;
      transferExtension?: string;
      transferMode?: SipTransferMode;
      salesExtension?: string;
      technicalExtension?: string;
      billingExtension?: string;
    }
  | {
      type: 'update_messaging_payments';
      bkashMerchantNumber?: string;
      nagadNumber?: string;
      whatsappAutoReplyEnabled?: boolean;
      autoBillingFunnelEnabled?: boolean;
      autoSendPaymentSmsOnBillingCall?: boolean;
      autoSendTicketConfirmationSms?: boolean;
    }
  | {
      type: 'add_package';
      name: string;
      speedMbps: string;
      monthlyPrice: string;
      setupFee?: string;
      features?: string;
    }
  | {
      type: 'remove_package';
      query: string;
    }
  | {
      type: 'add_coverage_areas';
      areas: string[];
      replace?: boolean;
    }
  | {
      type: 'remove_coverage_areas';
      areas: string[];
    }
  | {
      type: 'add_training_rule';
      question: string;
      answer: string;
      category?: TrainerCategory;
    }
  | {
      type: 'remove_training_rule';
      query: string;
    }
  | {
      type: 'load_bengali_training_pack';
    }
  | {
      type: 'set_outage_notice';
      enabled: boolean;
      area?: string;
      message?: string;
      eta?: string;
    }
  | {
      type: 'update_telegram';
      enabled?: boolean;
      telegramBotToken?: string;
      telegramChatId?: string;
      dailySummaryTelegramEnabled?: boolean;
    }
  | {
      type: 'add_dnd_numbers';
      numbers: string[];
    }
  | {
      type: 'remove_dnd_numbers';
      numbers: string[];
    }
  | {
      type: 'upsert_zone_route';
      zone: string;
      technicianName?: string;
      phoneNumber?: string;
      transferExtension?: string;
      telegramChatId?: string;
    }
  | {
      type: 'update_smartisp';
      enabled?: boolean;
      panelUrl?: string;
      username?: string;
      password?: string;
      autoRemindEnabled?: boolean;
      autoRemindDaysBefore?: number;
      autoRemindAutoStart?: boolean;
    }
  | {
      type: 'update_mikrotik';
      enabled?: boolean;
      host?: string;
      username?: string;
      password?: string;
      allowAiControl?: boolean;
      autoReconnectOnPayment?: boolean;
    };

function getAssistantChatPath(uid: string): string {
  return path.join(getTenantDir(uid), 'assistant_chat.json');
}

export function loadAssistantChatHistory(uid: string): AssistantChatMessage[] {
  const filePath = getAssistantChatPath(uid);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AssistantChatMessage[]) : [];
  } catch {
    return [];
  }
}

export function saveAssistantChatHistory(
  uid: string,
  messages: AssistantChatMessage[]
): AssistantChatMessage[] {
  const filePath = getAssistantChatPath(uid);
  const trimmed = messages.slice(-100);
  fs.writeFileSync(filePath, JSON.stringify(trimmed, null, 2), {
    mode: 0o600,
  });
  return trimmed;
}

export function clearAssistantChatHistoryFile(uid: string): AssistantChatMessage[] {
  return saveAssistantChatHistory(uid, []);
}

function buildSafeConfigSummary(config: AgentConfig): string {
  const activePkgs = (config.ispPackages || []).filter((p) => p.active);
  const activeRules = (config.trainingItems || []).filter((r) => r.enabled);
  return JSON.stringify(
    {
      businessName: config.trainerProfile?.businessName || '(not set)',
      agentPersona: config.trainerProfile?.agentPersona || '',
      speakingStyle: config.trainerProfile?.speakingStyle || 'polite_short',
      generalRules: config.trainerProfile?.generalRules || '',
      fallbackInstruction: config.trainerProfile?.fallbackInstruction || '',
      languageMode: config.languageMode,
      aiEngineMode: config.aiEngineMode || 'auto',
      voiceName: config.voiceName,
      receiveIncomingCalls: config.receiveIncomingCalls,
      tokenSaverEnabled: config.tokenSaverEnabled,
      transferExtension: config.transferExtension,
      transferMode: config.transferMode,
      departmentExtensions: config.departmentExtensions,
      sipDomain: config.sipDomain || '(not set)',
      sipPort: config.sipPort,
      sipUsername: config.sipUsername || '(not set)',
      sipTransport: config.sipTransport,
      sipPasswordConfigured: Boolean(config.sipPassword),
      bkashMerchantNumber: config.messaging?.bkashMerchantNumber || '(not set)',
      nagadNumber: config.messaging?.nagadNumber || '(not set)',
      whatsappAutoReplyEnabled: config.messaging?.whatsappAiBotEnabled,
      autoBillingFunnelEnabled: config.messaging?.reminderFunnelEnabled,
      outageNotice: config.outageNotice,
      telegramEnabled: config.telegramEnabled,
      telegramChatId: config.telegramChatId || '(not set)',
      telegramBotTokenConfigured: Boolean(config.telegramBotToken),
      dndCount: (config.dndNumbers || []).length,
      zoneRoutesCount: (config.zoneRoutes || []).length,
      ispPackages: activePkgs.map((p) => ({
        name: p.name,
        speedMbps: p.speedMbps,
        monthlyPrice: p.monthlyPrice,
        setupFee: p.setupFee || '',
      })),
      coverageAreas: config.coverageAreas || [],
      activeTrainingRulesCount: activeRules.length,
      recentTrainingRules: activeRules.slice(0, 15).map((r) => ({
        category: r.category,
        question: r.question,
      })),
      smartIsp: {
        enabled: config.smartIsp?.enabled,
        panelUrl: config.smartIsp?.panelUrl || '(not set)',
        autoRemindEnabled: config.smartIsp?.autoRemindEnabled,
        autoRemindDaysBefore: config.smartIsp?.autoRemindDaysBefore,
      },
      mikrotik: {
        enabled: config.mikrotik?.enabled,
        host: config.mikrotik?.host || '(not set)',
        allowAiControl: config.mikrotik?.allowAiControl,
        autoReconnectOnPayment: config.mikrotik?.autoReconnectOnPayment,
      },
    },
    null,
    2
  );
}

function buildHumanReadableConfigSummaryBn(config: AgentConfig): string {
  const biz = config.trainerProfile?.businessName?.trim() || 'সেট করা নেই';
  const bkash = config.messaging?.bkashMerchantNumber?.trim() || 'সেট করা নেই';
  const nagad = config.messaging?.nagadNumber?.trim() || 'সেট করা নেই';
  const activePkgs = (config.ispPackages || []).filter((p) => p.active);
  const pkgStr =
    activePkgs.length > 0
      ? activePkgs
          .slice(0, 6)
          .map((p) => `${p.name} (${p.speedMbps} - ${p.monthlyPrice})`)
          .join(', ')
      : 'কোনো প্যাকেজ যোগ করা নেই';
  const areas =
    (config.coverageAreas || []).length > 0
      ? config.coverageAreas.slice(0, 8).join(', ')
      : 'সেট করা নেই';
  const outageStr = config.outageNotice?.enabled
    ? `চালু (${config.outageNotice.area || 'সকল এলাকা'}: ${config.outageNotice.message || 'মেইনটেন্যান্স'})`
    : 'বন্ধ';

  return [
    `আপনার বর্তমান অ্যাকাউন্ট কনফিগারেশন:`,
    `• কোম্পানির নাম: ${biz}`,
    `• ভাষা ও ইঞ্জিন: ${config.languageMode} | ${config.aiEngineMode || 'auto'}`,
    `• বিকাশ: ${bkash} | নগদ: ${nagad}`,
    `• প্যাকেজ (${activePkgs.length}টি): ${pkgStr}`,
    `• কভারেজ এলাকা: ${areas}`,
    `• ট্রেনিং নিয়ম: ${(config.trainingItems || []).filter((r) => r.enabled).length}টি সক্রিয়`,
    `• ট্রান্সফার এক্সটেনশন: ${config.transferExtension || '101'} | ইনকামিং কল: ${config.receiveIncomingCalls ? 'চালু' : 'বন্ধ'}`,
    `• আউটেজ নোটিশ: ${outageStr}`,
    `• SIP: ${config.sipDomain ? `${config.sipUsername}@${config.sipDomain}` : 'সেট করা নেই'} | Telegram: ${config.telegramEnabled ? 'চালু' : 'বন্ধ'}`,
  ].join('\n');
}

function extractValidHostOrIp(
  text: string
): { host: string; port?: number } | null {
  const candidates = [
    ...text.matchAll(
      /(^|[\s:="'“(])((?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,24}|(?:\d{1,3}\.){3}\d{1,3}|localhost)(?::(\d{2,5}))?(?=$|[\s,;।)"'”/])/g
    ),
  ];
  for (const m of candidates) {
    const prefix = m[1] || '';
    const host = (m[2] || '').trim();
    const portStr = m[3];
    if (!host) continue;
    // Skip email addresses (something@domain)
    const idx = m.index ?? 0;
    const beforeChar = idx > 0 ? text[idx - 1] : '';
    if (prefix === '@' || beforeChar === '@') continue;
    // Skip numbers with decimals like 10.5 unless valid IPv4
    if (/^\d+(?:\.\d+)+$/.test(host)) {
      const octets = host.split('.').map(Number);
      if (
        octets.length !== 4 ||
        octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)
      ) {
        continue;
      }
    }
    const portNum = portStr ? Number(portStr) : undefined;
    return {
      host,
      ...(portNum && portNum >= 1 && portNum <= 65535 ? { port: portNum } : {}),
    };
  }
  return null;
}

const SIP_FILLER_WORDS = new Set([
  'address',
  'domain',
  'server',
  'host',
  'url',
  'ip',
  'name',
  'ta',
  'set',
  'kore',
  'koro',
  'daw',
  'dao',
  'is',
  'to',
  'as',
  'or',
  'and',
  'the',
  'port',
  'user',
  'username',
  'pass',
  'password',
  'ext',
  'extension',
  'number',
  'no',
  'holo',
  'hobe',
]);

function parseZeroApiInstructions(
  userText: string,
  config: AgentConfig,
  history: AssistantChatMessage[] = []
): { replyText: string; actions: ConfigAssistantAction[] } {
  const raw = String(userText || '')
    .normalize('NFC')
    .replace(/\u09AF\u09BC/g, '\u09DF')
    .replace(/\u09A1\u09BC/g, '\u09DC')
    .replace(/\u09A2\u09BC/g, '\u09DD')
    .trim();
  const normalizedDigits = convertBanglaDigitsToEnglish(raw);
  const actions: ConfigAssistantAction[] = [];
  const notes: string[] = [];

  // 0. Show current config / status inquiry
  if (
    /^(?:আমার\s*)?(?:বর্তমান\s*)?(?:সেটিংস|কনফিগারেশন|স্ট্যাটাস|status|settings|config|ki ki set)(?:\s*দেখাও|\s*বলো|\s*show)?[?।!]*$/i.test(
      raw
    ) ||
    /কি\s*কি\s*(?:সেট|কনফিগার)\s*(?:করা|আছে)|show\s*(?:my\s*)?(?:config|settings)/i.test(
      raw
    )
  ) {
    return {
      replyText: buildHumanReadableConfigSummaryBn(config),
      actions: [],
    };
  }

  // 1. Business / Company Name
  const bizMatch = raw.match(
    /(?:কোম্পানির?\s*নাম|বিজনেস\s*নাম|প্রতিষ্ঠানের?\s*নাম|isp\s*name|business\s*name|company\s*name)\s*(?:দাও|করো|রাখো|হবে|set|to|is|=|:|-)?\s*["'“]?([^\n,;।"]{2,80})["'”]?/i
  );
  if (bizMatch?.[1]) {
    const cleanBiz = bizMatch[1]
      .replace(/\s*(?:দাও|করো|রাখো|হবে|সেট\s*করো)\s*$/i, '')
      .trim();
    if (cleanBiz.length >= 2) {
      actions.push({ type: 'update_trainer_profile', businessName: cleanBiz });
      notes.push(`কোম্পানির নাম "${cleanBiz}" সেট করা হয়েছে`);
    }
  }

  // 2. bKash & Nagad Numbers
  const bkashMatch = normalizedDigits.match(
    /(?:বিকাশ|bkash|bikash)\s*(?:মার্চেন্ট\s*)?(?:নাম্বার|নম্বর|number|no)?\s*(?:দাও|করো|হবে|set|is|to|=|:|-)?\s*((?:\+?88)?01[3-9]\d{8})/i
  );
  const nagadMatch = normalizedDigits.match(
    /(?:নগদ|nagad|nogod)\s*(?:নাম্বার|নম্বর|number|no)?\s*(?:দাও|করো|হবে|set|is|to|=|:|-)?\s*((?:\+?88)?01[3-9]\d{8})/i
  );
  const msgPatch: Extract<
    ConfigAssistantAction,
    { type: 'update_messaging_payments' }
  > = { type: 'update_messaging_payments' };
  let hasMsgPatch = false;
  if (bkashMatch?.[1]) {
    msgPatch.bkashMerchantNumber = bkashMatch[1];
    hasMsgPatch = true;
    notes.push(`বিকাশ নম্বর ${bkashMatch[1]} সেট করা হয়েছে`);
  }
  if (nagadMatch?.[1]) {
    msgPatch.nagadNumber = nagadMatch[1];
    hasMsgPatch = true;
    notes.push(`নগদ নম্বর ${nagadMatch[1]} সেট করা হয়েছে`);
  }
  if (/whatsapp\s*(?:auto\s*)?reply\s*(?:on|enable|চালু)|হো\u09DFাটসঅ্যাপ\s*(?:অটো\s*)?রিপ্লাই\s*চালু/i.test(raw)) {
    msgPatch.whatsappAutoReplyEnabled = true;
    hasMsgPatch = true;
    notes.push('WhatsApp AI অটো-রিপ্লাই চালু করা হয়েছে');
  } else if (/whatsapp\s*(?:auto\s*)?reply\s*(?:off|disable|বন্ধ)|হো\u09DFাটসঅ্যাপ\s*(?:অটো\s*)?রিপ্লাই\s*বন্ধ/i.test(raw)) {
    msgPatch.whatsappAutoReplyEnabled = false;
    hasMsgPatch = true;
    notes.push('WhatsApp AI অটো-রিপ্লাই বন্ধ করা হয়েছে');
  }
  if (hasMsgPatch) actions.push(msgPatch);

  // 3. Language & Engine Mode & Incoming Calls
  const corePatch: Extract<ConfigAssistantAction, { type: 'update_core_settings' }> = {
    type: 'update_core_settings',
  };
  let hasCorePatch = false;
  if (/only\s*bangla|bangla\s*mode|শুধু\s*বাংলা|বাংলা\s*মোড/i.test(raw)) {
    corePatch.languageMode = 'bn';
    hasCorePatch = true;
    notes.push('ভাষা মোড: শুধু বাংলা (bn)');
  } else if (/only\s*english|english\s*mode|শুধু\s*ইংরেজি/i.test(raw)) {
    corePatch.languageMode = 'en';
    hasCorePatch = true;
    notes.push('ভাষা মোড: শুধু ইংরেজি (en)');
  } else if (/bilingual|বাংলা\s*(?:ও|এবং)\s*ইংরেজি/i.test(raw)) {
    corePatch.languageMode = 'bilingual';
    hasCorePatch = true;
    notes.push('ভাষা মোড: বাংলা ও ইংরেজি (bilingual)');
  }

  if (/direct\s*server|gemini\s*(?:ছাড়া|chara|বাদ)|zero\s*api/i.test(raw)) {
    corePatch.aiEngineMode = 'direct_server';
    hasCorePatch = true;
    notes.push('AI ইঞ্জিন: Direct Server Mode (Zero API)');
  } else if (/gemini\s*live\s*only|only\s*gemini/i.test(raw)) {
    corePatch.aiEngineMode = 'gemini_live';
    hasCorePatch = true;
    notes.push('AI ইঞ্জিন: Gemini Live Only');
  } else if (/engine\s*auto|auto\s*mode/i.test(raw)) {
    corePatch.aiEngineMode = 'auto';
    hasCorePatch = true;
    notes.push('AI ইঞ্জিন: Auto');
  }

  if (/ইনকামিং\s*কল\s*(?:বন্ধ|অফ)|incoming\s*calls?\s*(?:off|disable)/i.test(raw)) {
    corePatch.receiveIncomingCalls = false;
    hasCorePatch = true;
    notes.push('ইনকামিং কল রিসিভ বন্ধ করা হয়েছে');
  } else if (/ইনকামিং\s*কল\s*(?:চালু|অন)|incoming\s*calls?\s*(?:on|enable)/i.test(raw)) {
    corePatch.receiveIncomingCalls = true;
    hasCorePatch = true;
    notes.push('ইনকামিং কল রিসিভ চালু করা হয়েছে');
  }
  if (hasCorePatch) actions.push(corePatch);

  // 4. Add ISP Package(s) — e.g. "10 Mbps 500 টাকা", "package Smart 20 Mbps 800 BDT"
  const pkgMatches = [
    ...normalizedDigits.matchAll(
      /(?:প্যাকেজ\s*(?:যোগ\s*করো|add)?\s*[:=-]?\s*)?([a-zA-Z\u0980-\u09FF0-9 .-]{0,28}?)\s*(\d{1,4}\s*mbps)\s*(?:[-:=,]|\s+এ|\s+এর|\s+দাম|\s+for|\s+at)?\s*(\d{2,6})\s*(?:টাকা|taka|tk|bdt)/gi
    ),
  ];
  for (const m of pkgMatches) {
    const rawName = (m[1] || '')
      .replace(
        /^(?:(?:এবং|আর|ও|and|add|create|new|নতুন|একটা|একটি|প্যাকেজ|package|যোগ\s*করো|অ্যাড\s*করো|দাও|করো|সেট\s*করো|হবে)\s*[:=-]?\s*)+/i,
        ''
      )
      .trim();
    const speedClean = m[2].replace(/\s+/g, ' ').toUpperCase().replace('MBPS', 'Mbps');
    const priceNum = m[3];
    const pkgName = rawName && rawName.length >= 2 ? rawName : `${speedClean} Plan`;
    actions.push({
      type: 'add_package',
      name: pkgName,
      speedMbps: speedClean,
      monthlyPrice: `${priceNum} BDT`,
    });
    notes.push(`প্যাকেজ যোগ: ${pkgName} (${speedClean} — ${priceNum} BDT)`);
  }

  // Remove package
  const rmPkgMatch = normalizedDigits.match(
    /(?:প্যাকেজ\s*(?:মুছো|ডিলিট|বাদ\s*দাও)|remove\s*package|delete\s*package)\s*[:=-]?\s*([^\n,;।]{2,60})/i
  );
  if (rmPkgMatch?.[1]) {
    const q = rmPkgMatch[1].trim();
    actions.push({ type: 'remove_package', query: q });
    notes.push(`প্যাকেজ বাদ দেওয়ার চেষ্টা: "${q}"`);
  }

  // 5. Coverage Areas
  const covMatch = raw.match(
    /(?:কভারেজ\s*(?:এলাকা|এরি\u09DFা)?|coverage\s*areas?|(?:এলাকা|এরি\u09DFা)\s*(?:যোগ\s*করো|অ্যাড\s*করো|add))\s*(?:হলো|দাও|করো|add|set|is|=|:|-)?\s*([^\n।]+)/i
  );
  if (covMatch?.[1]) {
    const parsedAreas = covMatch[1]
      .split(/[,;]+|\s+এবং\s+|\s+আর\s+|\s+and\s+/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 60);
    if (parsedAreas.length > 0) {
      actions.push({ type: 'add_coverage_areas', areas: parsedAreas });
      notes.push(`কভারেজ এলাকা যোগ: ${parsedAreas.join(', ')}`);
    }
  }

  // 6. Outage Notice
  if (/আউটেজ\s*(?:বন্ধ|অফ)|outage\s*(?:off|disable|clear|stop)/i.test(raw)) {
    actions.push({ type: 'set_outage_notice', enabled: false });
    notes.push('এরিয়া আউটেজ নোটিশ বন্ধ করা হয়েছে');
  } else if (/আউটেজ\s*(?:চালু|অন|দাও)|outage\s*(?:on|enable|start)/i.test(raw)) {
    const areaM = raw.match(/(?:এলাকা|area)\s*[:=-]?\s*([^\n,;।]{2,60})/i);
    const etaM = raw.match(/(?:eta|সময়|সম্ভাব্য)\s*[:=-]?\s*([^\n,;।]{2,40})/i);
    const msgM = raw.match(/(?:কারণ|মেসেজ|message|reason)\s*[:=-]?\s*([^\n।]{3,160})/i);
    actions.push({
      type: 'set_outage_notice',
      enabled: true,
      area: areaM?.[1]?.trim() || config.outageNotice?.area || 'সার্ভিস এরিয়া',
      message:
        msgM?.[1]?.trim() ||
        config.outageNotice?.message ||
        'ফাইবার লাইনের জরুরি মেরামত কাজ চলছে।',
      eta: etaM?.[1]?.trim() || config.outageNotice?.eta || '',
    });
    notes.push('এরিয়া আউটেজ নোটিশ চালু করা হয়েছে');
  }

  // 7. Transfer & Department Extensions & SIP Trunk Settings
  const sipPatch: Extract<ConfigAssistantAction, { type: 'update_sip_settings' }> = {
    type: 'update_sip_settings',
  };
  let hasSipPatch = false;
  const xferM = normalizedDigits.match(
    /(?:ট্রান্সফার\s*এক্সটেনশন|transfer\s*extension|default\s*extension)\s*(?:হলো|দাও|করো|number|no|is|to|set|kore|daw|=|:|-|\s)*\s*([0-9+*#a-zA-Z_-]{2,20})/i
  );
  if (xferM?.[1] && !SIP_FILLER_WORDS.has(xferM[1].toLowerCase())) {
    sipPatch.transferExtension = xferM[1];
    hasSipPatch = true;
    notes.push(`ডিফল্ট ট্রান্সফার এক্সটেনশন: ${xferM[1]}`);
  }
  const salesExtM = normalizedDigits.match(
    /sales\s*(?:ext|extension)?\s*(?:হলো|দাও|করো|number|no|is|to|set|=|:|-|\s)*\s*([0-9+*#a-zA-Z_-]{2,20})/i
  );
  if (salesExtM?.[1] && !SIP_FILLER_WORDS.has(salesExtM[1].toLowerCase())) {
    sipPatch.salesExtension = salesExtM[1];
    hasSipPatch = true;
    notes.push(`Sales এক্সটেনশন: ${salesExtM[1]}`);
  }
  const techExtM = normalizedDigits.match(
    /(?:technical|tech|noc)\s*(?:ext|extension)?\s*(?:হলো|দাও|করো|number|no|is|to|set|=|:|-|\s)*\s*([0-9+*#a-zA-Z_-]{2,20})/i
  );
  if (techExtM?.[1] && !SIP_FILLER_WORDS.has(techExtM[1].toLowerCase())) {
    sipPatch.technicalExtension = techExtM[1];
    hasSipPatch = true;
    notes.push(`Technical এক্সটেনশন: ${techExtM[1]}`);
  }
  const billExtM = normalizedDigits.match(
    /(?:billing|accounts)\s*(?:ext|extension)?\s*(?:হলো|দাও|করো|number|no|is|to|set|=|:|-|\s)*\s*([0-9+*#a-zA-Z_-]{2,20})/i
  );
  if (billExtM?.[1] && !SIP_FILLER_WORDS.has(billExtM[1].toLowerCase())) {
    sipPatch.billingExtension = billExtM[1];
    hasSipPatch = true;
    notes.push(`Billing এক্সটেনশন: ${billExtM[1]}`);
  }

  const recentSipContext = history
    .slice(-4)
    .some((m) => /sip|pbx|domain|server\s*address|ডোমেইন|সার্ভার/i.test(m.text));
  const explicitSipKeyword =
    /(?:\bsip\b|সিপ|\bpbx\b|domain\s*(?:name|address|url)?|server\s*(?:address|ip|domain|host)|ডোমেইন|সার্ভার\s*অ্যাড্রেস)/i.test(
      normalizedDigits
    );
  const bareHostOnly = extractValidHostOrIp(normalizedDigits.trim());
  const isBareSipReply =
    Boolean(bareHostOnly) &&
    normalizedDigits.trim().split(/\s+/).length <= 2 &&
    (recentSipContext || /^(?:sip|pbx|voip)\./i.test(bareHostOnly?.host || ''));

  if (explicitSipKeyword || isBareSipReply) {
    // Prefer host appearing after SIP keywords if present, else search full message
    const sipSliceMatch = normalizedDigits.match(/(?:\bsip\b|সিপ|\bpbx\b)[\s\S]*/i);
    const extractedHost =
      (sipSliceMatch ? extractValidHostOrIp(sipSliceMatch[0]) : null) ||
      extractValidHostOrIp(normalizedDigits);
    if (extractedHost && !SIP_FILLER_WORDS.has(extractedHost.host.toLowerCase())) {
      sipPatch.sipDomain = extractedHost.host;
      hasSipPatch = true;
      notes.push(`SIP Domain: ${extractedHost.host}`);
      if (extractedHost.port) {
        sipPatch.sipPort = extractedHost.port;
        notes.push(`SIP Port: ${extractedHost.port}`);
      }
    }
  }

  const sipPortM = normalizedDigits.match(
    /(?:sip\s*)?port\s*(?:number|is|to|set|হলো|দাও|করো|=|:|-|\s)*\s*(\d{2,5})\b/i
  );
  if (sipPortM?.[1]) {
    const p = Number(sipPortM[1]);
    if (p >= 1 && p <= 65535) {
      sipPatch.sipPort = p;
      hasSipPatch = true;
      notes.push(`SIP Port: ${p}`);
    }
  }

  const sipTransM = normalizedDigits.match(
    /(?:sip\s*transport|transport)\s*(?:is|to|set|হলো|দাও|করো|=|:|-|\s)*\s*(udp|tcp)\b/i
  );
  if (sipTransM?.[1]) {
    sipPatch.sipTransport = sipTransM[1].toUpperCase() as SipTransport;
    hasSipPatch = true;
    notes.push(`SIP Transport: ${sipPatch.sipTransport}`);
  }

  const sipUserM = normalizedDigits.match(
    /sip\s*(?:auth\s*)?(?:user(?:name)?|ext(?:ension)?|id)\s*(?:name|address|ta|হলো|দাও|করো|is|to|set|kore|daw|=|:|-|\s)*\s*([a-zA-Z0-9.+_-]{2,64})/i
  );
  if (sipUserM?.[1] && !SIP_FILLER_WORDS.has(sipUserM[1].toLowerCase())) {
    sipPatch.sipUsername = sipUserM[1];
    hasSipPatch = true;
    notes.push(`SIP Username: ${sipUserM[1]}`);
  }
  const sipPassM = raw.match(
    /sip\s*(?:pass(?:word)?|secret)\s*(?:is|to|set|হলো|দাও|করো|=|:|-|\s)*\s*(\S{2,64})/i
  );
  if (sipPassM?.[1] && !SIP_FILLER_WORDS.has(sipPassM[1].toLowerCase())) {
    sipPatch.sipPassword = sipPassM[1];
    hasSipPatch = true;
    notes.push('SIP Password আপডেট করা হয়েছে');
  }
  if (hasSipPatch) actions.push(sipPatch);

  // 8. Load Full Bengali Training Pack
  if (/বাংলা\s*ট্রেনিং\s*(?:প্যাক|pack|নিয়ম|রুলস)?\s*(?:লোড|যোগ|দাও)|load\s*bangla\s*(?:training\s*)?pack/i.test(raw)) {
    actions.push({ type: 'load_bengali_training_pack' });
    notes.push(`বাংলা ISP ট্রেনিং প্যাক (${BENGALI_ISP_TRAINING_PRESETS.length}টি নিয়ম) লোড করা হয়েছে`);
  }

  // 9. Add custom Training Q&A Rule: e.g. "প্রশ্ন: ... উত্তর: ..."
  const qaMatch = raw.match(
    /(?:প্রশ্ন|question|q)\s*[:=-]\s*(.+?)\s+(?:উত্তর|answer|a)\s*[:=-]\s*(.+)$/is
  );
  if (qaMatch?.[1] && qaMatch?.[2]) {
    actions.push({
      type: 'add_training_rule',
      question: qaMatch[1].trim().slice(0, 300),
      answer: qaMatch[2].trim().slice(0, 1000),
      category: 'general',
    });
    notes.push(`নতুন Q&A ট্রেনিং নিয়ম যোগ করা হয়েছে: "${qaMatch[1].trim().slice(0, 50)}"`);
  }

  // 10. General Rules / Fallback
  const genRuleM = raw.match(/(?:সাধারণ\s*নিয়ম|general\s*rules?)\s*[:=-]\s*(.+)$/is);
  if (genRuleM?.[1]) {
    actions.push({
      type: 'update_trainer_profile',
      generalRules: genRuleM[1].trim().slice(0, 2000),
    });
    notes.push('AI-এর সাধারণ নির্দেশনা (General Rules) আপডেট করা হয়েছে');
  }

  // 11. DND Numbers
  if (/dnd/i.test(normalizedDigits)) {
    const phones = normalizedDigits.match(/(?:\+?88)?01[3-9]\d{8}/g) || [];
    if (phones.length > 0) {
      if (/remove|delete|বাদ|মুছো/i.test(raw)) {
        actions.push({ type: 'remove_dnd_numbers', numbers: phones });
        notes.push(`DND থেকে বাদ: ${phones.join(', ')}`);
      } else {
        actions.push({ type: 'add_dnd_numbers', numbers: phones });
        notes.push(`DND-তে যোগ: ${phones.join(', ')}`);
      }
    }
  }

  // 12. Telegram Bot / Chat ID
  const tgPatch: Extract<ConfigAssistantAction, { type: 'update_telegram' }> = {
    type: 'update_telegram',
  };
  let hasTgPatch = false;
  const tgChatM = normalizedDigits.match(/chat\s*id\s*[:=-]?\s*(-?\d{5,20})/i);
  if (tgChatM?.[1]) {
    tgPatch.telegramChatId = tgChatM[1];
    tgPatch.enabled = true;
    hasTgPatch = true;
    notes.push(`Telegram Chat ID: ${tgChatM[1]}`);
  }
  const tgTokenM = raw.match(/(?:bot\s*token|telegram\s*token)\s*[:=-]?\s*(\d{6,15}:[a-zA-Z0-9_-]{20,})/i);
  if (tgTokenM?.[1]) {
    tgPatch.telegramBotToken = tgTokenM[1];
    tgPatch.enabled = true;
    hasTgPatch = true;
    notes.push('Telegram Bot Token সেট করা হয়েছে');
  }
  if (/telegram\s*(?:on|enable|চালু)|টেলিগ্রাম\s*চালু/i.test(raw)) {
    tgPatch.enabled = true;
    hasTgPatch = true;
    notes.push('Telegram অ্যালার্ট চালু করা হয়েছে');
  } else if (/telegram\s*(?:off|disable|বন্ধ)|টেলিগ্রাম\s*বন্ধ/i.test(raw)) {
    tgPatch.enabled = false;
    hasTgPatch = true;
    notes.push('Telegram অ্যালার্ট বন্ধ করা হয়েছে');
  }
  if (hasTgPatch) actions.push(tgPatch);

  // 13. MikroTik quick flags
  if (/mikrotik|মাইক্রোটিক/i.test(raw)) {
    const mtPatch: Extract<ConfigAssistantAction, { type: 'update_mikrotik' }> = {
      type: 'update_mikrotik',
    };
    let hasMt = false;
    if (/ai\s*control\s*(?:on|চালু)|সেলফ\s*হিলিং\s*চালু/i.test(raw)) {
      mtPatch.allowAiControl = true;
      mtPatch.enabled = true;
      hasMt = true;
      notes.push('MikroTik AI Control চালু করা হয়েছে');
    } else if (/ai\s*control\s*(?:off|বন্ধ)/i.test(raw)) {
      mtPatch.allowAiControl = false;
      hasMt = true;
      notes.push('MikroTik AI Control বন্ধ করা হয়েছে');
    }
    if (/auto\s*reconnect\s*(?:on|চালু)/i.test(raw)) {
      mtPatch.autoReconnectOnPayment = true;
      mtPatch.enabled = true;
      hasMt = true;
      notes.push('পেমেন্টে MikroTik Auto-Reconnect চালু করা হয়েছে');
    }
    if (hasMt) actions.push(mtPatch);
  }

  if (actions.length > 0) {
    return {
      replyText: `জি, আপনার অ্যাকাউন্টের জন্য নিচের সেটিংসগুলো সেভ করা হয়েছে:\n${notes.map((n) => `• ${n}`).join('\n')}`,
      actions,
    };
  }

  if (explicitSipKeyword && !hasSipPatch) {
    return {
      replyText: `SIP Server Domain সেট করতে আসল ডোমেইন বা IP-সহ লিখুন (যেমন: "SIP server address sip.rafusoft.com")। আপনার বর্তমান SIP Domain: ${config.sipDomain || 'সেট করা নেই'}`,
      actions: [],
    };
  }

  return {
    replyText:
      'আমি শুধু আপনার এই অ্যাকাউন্টের সেটিংস সেট করতে পারি। উদাহরণস্বরূপ লিখুন:\n• "কোম্পানির নাম দাও Star Net, বিকাশ নাম্বার 01711223344"\n• "SIP server sip.rafusoft.com, SIP user 101"\n• "প্যাকেজ যোগ করো Home 15 Mbps 700 টাকা"\n• "কভারেজ এলাকা মিরপুর ১০, উত্তরা"\n• "প্রশ্ন: অফিস কখন খোলা? উত্তর: সকাল ৯টা থেকে রাত ১০টা।"\n• "আমার বর্তমান সেটিংস দেখাও"',
    actions: [],
  };
}

export async function planAssistantConfigReply(params: {
  tenantUid: string;
  config: AgentConfig;
  keyPool: CandidateGeminiKey[];
  userMessage: string;
  history: AssistantChatMessage[];
}): Promise<{
  replyText: string;
  actions: ConfigAssistantAction[];
  engineUsed: 'gemini' | 'direct_server';
}> {
  const { config, keyPool, userMessage, history } = params;

  const useDirectOnly = config.aiEngineMode === 'direct_server';
  const candidates = useDirectOnly
    ? []
    : orderCandidateKeys(keyPool, undefined, { rotateHealthy: true }).slice(0, 3);

  const safeConfigJson = buildSafeConfigSummary(config);
  const recentHistory = history
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'Owner' : 'Assistant'}: ${m.text}`)
    .join('\n');

  for (const candidate of candidates) {
    try {
      const ai = getCachedStandardAiClient(candidate.apiKey);
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          'Recent Conversation:',
          recentHistory || '(New chat session)',
          '',
          'Current Account Configuration (ONLY for this logged-in user):',
          safeConfigJson,
          '',
          `Owner Instruction: "${userMessage}"`,
        ].join('\n'),
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction: [
            'You are the built-in Configuration & Setup AI Assistant inside an ISP Call Centre SaaS.',
            'Every change you output applies STRICTLY to the currently logged-in user account only.',
            'Understand natural Bengali (বাংলা), Banglish, and English instructions.',
            'Reply concisely in natural Bangladeshi Bengali (or English if the owner wrote in full English) summarizing exact actions applied or answering their question about their settings.',
            'If the owner instructs you to configure anything (company name, persona, speaking style, general rules, fallback instruction, languageMode, aiEngineMode, voiceName, bKash/Nagad numbers, WhatsApp auto-reply, packages, coverage areas, Q&A training rules, loading the Bengali training pack, outage notice, SIP domain/port/user/password, transfer/department extensions, Telegram bot/chat ID, DND numbers, zone technician routes, SmartISP, or MikroTik settings), emit the corresponding structured actions array.',
            'Never invent values the owner did not specify. For remove_package / remove_training_rule, put a short matching query.',
          ].join('\n'),
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              replyText: { type: Type.STRING },
              actions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    type: {
                      type: Type.STRING,
                      description:
                        'One of: update_trainer_profile, update_core_settings, update_sip_settings, update_messaging_payments, add_package, remove_package, add_coverage_areas, remove_coverage_areas, add_training_rule, remove_training_rule, load_bengali_training_pack, set_outage_notice, update_telegram, add_dnd_numbers, remove_dnd_numbers, upsert_zone_route, update_smartisp, update_mikrotik',
                    },
                    businessName: { type: Type.STRING },
                    agentPersona: { type: Type.STRING },
                    speakingStyle: { type: Type.STRING },
                    generalRules: { type: Type.STRING },
                    fallbackInstruction: { type: Type.STRING },
                    languageMode: { type: Type.STRING },
                    aiEngineMode: { type: Type.STRING },
                    voiceName: { type: Type.STRING },
                    receiveIncomingCalls: { type: Type.BOOLEAN },
                    autoRegister: { type: Type.BOOLEAN },
                    tokenSaverEnabled: { type: Type.BOOLEAN },
                    silenceHangupSec: { type: Type.NUMBER },
                    voicemailAutoCut: { type: Type.BOOLEAN },
                    systemPrompt: { type: Type.STRING },
                    sipDomain: { type: Type.STRING },
                    sipPort: { type: Type.NUMBER },
                    sipUsername: { type: Type.STRING },
                    sipAuthUser: { type: Type.STRING },
                    sipPassword: { type: Type.STRING },
                    sipTransport: { type: Type.STRING },
                    transferExtension: { type: Type.STRING },
                    transferMode: { type: Type.STRING },
                    salesExtension: { type: Type.STRING },
                    technicalExtension: { type: Type.STRING },
                    billingExtension: { type: Type.STRING },
                    bkashMerchantNumber: { type: Type.STRING },
                    nagadNumber: { type: Type.STRING },
                    whatsappAutoReplyEnabled: { type: Type.BOOLEAN },
                    autoBillingFunnelEnabled: { type: Type.BOOLEAN },
                    autoSendPaymentSmsOnBillingCall: { type: Type.BOOLEAN },
                    autoSendTicketConfirmationSms: { type: Type.BOOLEAN },
                    name: { type: Type.STRING },
                    speedMbps: { type: Type.STRING },
                    monthlyPrice: { type: Type.STRING },
                    setupFee: { type: Type.STRING },
                    features: { type: Type.STRING },
                    query: { type: Type.STRING },
                    areas: { type: Type.ARRAY, items: { type: Type.STRING } },
                    replace: { type: Type.BOOLEAN },
                    question: { type: Type.STRING },
                    answer: { type: Type.STRING },
                    category: { type: Type.STRING },
                    enabled: { type: Type.BOOLEAN },
                    area: { type: Type.STRING },
                    message: { type: Type.STRING },
                    eta: { type: Type.STRING },
                    telegramBotToken: { type: Type.STRING },
                    telegramChatId: { type: Type.STRING },
                    dailySummaryTelegramEnabled: { type: Type.BOOLEAN },
                    numbers: { type: Type.ARRAY, items: { type: Type.STRING } },
                    zone: { type: Type.STRING },
                    technicianName: { type: Type.STRING },
                    phoneNumber: { type: Type.STRING },
                    panelUrl: { type: Type.STRING },
                    username: { type: Type.STRING },
                    password: { type: Type.STRING },
                    autoRemindEnabled: { type: Type.BOOLEAN },
                    autoRemindDaysBefore: { type: Type.NUMBER },
                    autoRemindAutoStart: { type: Type.BOOLEAN },
                    host: { type: Type.STRING },
                    allowAiControl: { type: Type.BOOLEAN },
                    autoReconnectOnPayment: { type: Type.BOOLEAN },
                  },
                  required: ['type'],
                },
              },
            },
            required: ['replyText', 'actions'],
          },
        },
      });

      reportKeySuccess(candidate.keyHash);
      const rawJson = (response.text || '').trim();
      if (!rawJson) continue;
      const parsed = JSON.parse(rawJson) as {
        replyText?: string;
        actions?: ConfigAssistantAction[];
      };
      const replyText = String(parsed.replyText || '').trim();
      if (!replyText) continue;

      return {
        replyText,
        actions: Array.isArray(parsed.actions) ? parsed.actions : [],
        engineUsed: 'gemini',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reportKeyFailure(candidate.keyHash, msg);
    }
  }

  const localResult = parseZeroApiInstructions(userMessage, config, history);
  return {
    replyText: localResult.replyText,
    actions: localResult.actions,
    engineUsed: 'direct_server',
  };
}
