import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Loader2,
  MessageSquare,
  PlugZap,
  Plus,
  QrCode,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Trash2,
  Unplug,
} from 'lucide-react';
import type {
  AiEngineMode,
  BargeInSensitivity,
  IvrActionType,
  IvrMenuOption,
  LanguageMode,
  OltVendor,
  PublicAgentConfig,
  SipTransferMode,
  SipTransport,
  WhatsAppSessionSnapshot,
  ZoneRouteRule,
} from '../../shared/types.ts';
import {
  getDefaultPaymentTemplate,
  getDefaultTicketTemplate,
} from '../../shared/messagingLinks.ts';

export type ConfigSavePayload = Omit<
  Partial<PublicAgentConfig>,
  'messaging' | 'mikrotik' | 'olt'
> & {
  sipPassword?: string;
  telegramBotToken?: string;
  messaging?: Partial<PublicAgentConfig['messaging']> & {
    whatsappWebhookSecret?: string;
    smsGatewaySecret?: string;
    messengerPageAccessToken?: string;
    messengerAppSecret?: string;
  };
  mikrotik?: Partial<PublicAgentConfig['mikrotik']> & {
    password?: string;
  };
  olt?: Partial<NonNullable<PublicAgentConfig['olt']>> & {
    apiKey?: string;
  };
};

interface ConfigFormProps {
  uid?: string;
  config: PublicAgentConfig;
  availableVoices: Array<{ id: string; name: string; tone: string }>;
  authFetch?: (url: string, init?: RequestInit) => Promise<Response>;
  waSession?: WhatsAppSessionSnapshot;
  onWaSessionChange?: (next: WhatsAppSessionSnapshot) => void;
  onSave: (payload: ConfigSavePayload) => Promise<void>;
  onTestTelegram: (payload: {
    telegramBotToken?: string;
    telegramChatId: string;
  }) => Promise<void>;
}

const DEFAULT_PROMPT_TEMPLATE = `You are a polite, helpful customer support voice assistant answering live phone calls.
- Speak naturally in Bengali (বাংলা) or English, matching whichever language the caller uses (and handle Banglish smoothly).
- Keep your spoken responses concise, clear, and conversational (1 to 3 short sentences at a time), because this is a real-time phone call.
- Never read out markdown symbols, asterisks, bullet points, or URLs.
- If the caller asks to speak with a human agent, supervisor, or technical specialist, immediately call the transfer_to_human tool and tell the caller you are transferring them now.`;

export function ConfigForm({
  uid,
  config,
  availableVoices,
  authFetch,
  waSession,
  onWaSessionChange,
  onSave,
  onTestTelegram,
}: ConfigFormProps) {
  const [sipDomain, setSipDomain] = useState(config.sipDomain);
  const [sipPort, setSipPort] = useState(String(config.sipPort));
  const [sipUsername, setSipUsername] = useState(config.sipUsername);
  const [sipAuthUser, setSipAuthUser] = useState(config.sipAuthUser);
  const [sipPassword, setSipPassword] = useState('');
  const [sipTransport, setSipTransport] = useState<SipTransport>(
    config.sipTransport
  );
  const [publicIp, setPublicIp] = useState(config.publicIp);
  const [keepAliveIntervalSec, setKeepAliveIntervalSec] = useState(
    String(config.keepAliveIntervalSec)
  );
  const [registerExpiresSec, setRegisterExpiresSec] = useState(
    String(config.registerExpiresSec)
  );
  const [rtpPortRangeStart, setRtpPortRangeStart] = useState(
    String(config.rtpPortRangeStart)
  );
  const [rtpPortRangeEnd, setRtpPortRangeEnd] = useState(
    String(config.rtpPortRangeEnd)
  );

  const [voiceName, setVoiceName] = useState(config.voiceName);
  const [languageMode, setLanguageMode] = useState<LanguageMode>(
    config.languageMode
  );
  const [aiEngineMode, setAiEngineMode] = useState<AiEngineMode>(
    config.aiEngineMode || 'auto'
  );
  const [transferExtension, setTransferExtension] = useState(
    config.transferExtension
  );
  const [salesExtension, setSalesExtension] = useState(
    config.departmentExtensions?.sales || ''
  );
  const [technicalExtension, setTechnicalExtension] = useState(
    config.departmentExtensions?.technical || ''
  );
  const [billingExtension, setBillingExtension] = useState(
    config.departmentExtensions?.billing || ''
  );
  const [transferMode, setTransferMode] = useState<SipTransferMode>(
    config.transferMode || 'bridge'
  );
  const [bargeInSensitivity, setBargeInSensitivity] =
    useState<BargeInSensitivity>(config.bargeInSensitivity);
  const [tokenSaverEnabled, setTokenSaverEnabled] = useState(
    config.tokenSaverEnabled !== false
  );
  const [voicemailAutoCut, setVoicemailAutoCut] = useState(
    config.voicemailAutoCut !== false
  );
  const [silenceHangupSec, setSilenceHangupSec] = useState(
    String(config.silenceHangupSec ?? 30)
  );
  const [recordingRetentionDays, setRecordingRetentionDays] = useState(
    String(config.recordingRetentionDays ?? 30)
  );
  const [systemPrompt, setSystemPrompt] = useState(config.systemPrompt);
  const [autoRegister, setAutoRegister] = useState(config.autoRegister);
  const [autoCallbackEnabled, setAutoCallbackEnabled] = useState(
    config.autoCallbackEnabled !== false
  );
  const [telegramEnabled, setTelegramEnabled] = useState(config.telegramEnabled);
  const [dailySummaryTelegramEnabled, setDailySummaryTelegramEnabled] =
    useState(config.dailySummaryTelegramEnabled !== false);
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [telegramChatId, setTelegramChatId] = useState(config.telegramChatId);

  // Zero-API WhatsApp & SMS Messaging
  const [bkashMerchantNumber, setBkashMerchantNumber] = useState(
    config.messaging?.bkashMerchantNumber || ''
  );
  const [nagadNumber, setNagadNumber] = useState(
    config.messaging?.nagadNumber || ''
  );
  const [whatsappAutoAfterCall, setWhatsappAutoAfterCall] = useState(
    Boolean(config.messaging?.whatsappAutoAfterCall)
  );
  const [smsAutoAfterCall, setSmsAutoAfterCall] = useState(
    Boolean(config.messaging?.smsAutoAfterCall)
  );
  const [whatsappAiBotEnabled, setWhatsappAiBotEnabled] = useState(
    Boolean(config.messaging?.whatsappAiBotEnabled)
  );
  const [reminderFunnelEnabled, setReminderFunnelEnabled] = useState(
    Boolean(config.messaging?.reminderFunnelEnabled)
  );
  const [reminderWaDaysBefore, setReminderWaDaysBefore] = useState(
    String(config.messaging?.reminderWaDaysBefore ?? 3)
  );
  const [reminderSmsDaysBefore, setReminderSmsDaysBefore] = useState(
    String(config.messaging?.reminderSmsDaysBefore ?? 1)
  );
  const [csatFollowUpEnabled, setCsatFollowUpEnabled] = useState(
    config.messaging?.csatFollowUpEnabled !== false
  );
  const [csatOnCallEndEnabled, setCsatOnCallEndEnabled] = useState(
    config.messaging?.csatOnCallEndEnabled !== false
  );
  const [csatDelayMinutes, setCsatDelayMinutes] = useState(
    String(config.messaging?.csatDelayMinutes ?? 2)
  );
  const [whatsappWebhookUrl, setWhatsappWebhookUrl] = useState(
    config.messaging?.whatsappWebhookUrl || ''
  );
  const [whatsappWebhookSecret, setWhatsappWebhookSecret] = useState('');
  const [smsGatewayUrl, setSmsGatewayUrl] = useState(
    config.messaging?.smsGatewayUrl || ''
  );
  const [smsGatewayMethod, setSmsGatewayMethod] = useState<'POST' | 'GET'>(
    config.messaging?.smsGatewayMethod || 'POST'
  );
  const [smsGatewaySecret, setSmsGatewaySecret] = useState('');
  const [paymentMessageTemplate, setPaymentMessageTemplate] = useState(
    config.messaging?.paymentMessageTemplate || getDefaultPaymentTemplate()
  );
  const [ticketMessageTemplate, setTicketMessageTemplate] = useState(
    config.messaging?.ticketMessageTemplate || getDefaultTicketTemplate()
  );
  const [testMsgPhone, setTestMsgPhone] = useState('');
  const [testingMessaging, setTestingMessaging] = useState<
    'whatsapp' | 'sms' | null
  >(null);
  const [messagingNotice, setMessagingNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [runningFunnel, setRunningFunnel] = useState(false);
  const [funnelNotice, setFunnelNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [waBusy, setWaBusy] = useState(false);
  const [waLocalError, setWaLocalError] = useState<string | null>(null);

  // Website Live Chat Widget & Facebook Messenger Page
  const [webchatEnabled, setWebchatEnabled] = useState(
    config.messaging?.webchatEnabled !== false
  );
  const [webchatTitle, setWebchatTitle] = useState(
    config.messaging?.webchatTitle || 'Live ISP Support Chat'
  );
  const [webchatWelcomeMessage, setWebchatWelcomeMessage] = useState(
    config.messaging?.webchatWelcomeMessage || ''
  );
  const [messengerEnabled, setMessengerEnabled] = useState(
    Boolean(config.messaging?.messengerEnabled)
  );
  const [messengerAiBotEnabled, setMessengerAiBotEnabled] = useState(
    config.messaging?.messengerAiBotEnabled !== false
  );
  const [messengerPageId, setMessengerPageId] = useState(
    config.messaging?.messengerPageId || ''
  );
  const [messengerPageName, setMessengerPageName] = useState(
    config.messaging?.messengerPageName || ''
  );
  const [messengerVerifyToken, setMessengerVerifyToken] = useState(
    config.messaging?.messengerVerifyToken || ''
  );
  const [messengerPageAccessToken, setMessengerPageAccessToken] = useState('');
  const [messengerAppSecret, setMessengerAppSecret] = useState('');
  const [copiedWidgetKey, setCopiedWidgetKey] = useState<
    'chat_url' | 'embed_js' | 'fb_webhook' | 'fb_verify' | null
  >(null);

  // MikroTik RouterOS Live Check & Active Control
  const [mikrotikEnabled, setMikrotikEnabled] = useState(
    Boolean(config.mikrotik?.enabled)
  );
  const [mikrotikHost, setMikrotikHost] = useState(config.mikrotik?.host || '');
  const [mikrotikUsername, setMikrotikUsername] = useState(
    config.mikrotik?.username || ''
  );
  const [mikrotikPassword, setMikrotikPassword] = useState('');
  const [mikrotikVerifyTls, setMikrotikVerifyTls] = useState(
    Boolean(config.mikrotik?.verifyTls)
  );
  const [mikrotikAllowAiControl, setMikrotikAllowAiControl] = useState(
    Boolean(config.mikrotik?.allowAiControl)
  );
  const [mikrotikAutoReconnect, setMikrotikAutoReconnect] = useState(
    Boolean(config.mikrotik?.autoReconnectOnPayment)
  );
  const [mikrotikAutoImportEnabled, setMikrotikAutoImportEnabled] = useState(
    Boolean(config.mikrotik?.autoImportEnabled)
  );
  const [mikrotikAutoImportInterval, setMikrotikAutoImportInterval] = useState(
    String(config.mikrotik?.autoImportIntervalMinutes ?? 15)
  );
  const [mikrotikAutoSyncEdits, setMikrotikAutoSyncEdits] = useState(
    config.mikrotik?.autoSyncEditsFromRouter !== false
  );
  const [mikrotikImportProfilesAsPackages, setMikrotikImportProfilesAsPackages] =
    useState(config.mikrotik?.importProfilesAsPackages !== false);
  const [testingMikrotik, setTestingMikrotik] = useState(false);
  const [mikrotikNotice, setMikrotikNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  // OLT / ONU Optical Power Fiber Diagnostics (Rx/Tx/LOS/Dying Gasp)
  const [oltEnabled, setOltEnabled] = useState(Boolean(config.olt?.enabled));
  const [oltVendor, setOltVendor] = useState<OltVendor>(
    config.olt?.vendor || 'huawei'
  );
  const [oltApiUrl, setOltApiUrl] = useState(config.olt?.apiUrl || '');
  const [oltApiKey, setOltApiKey] = useState('');
  const [oltRxWarnDbm, setOltRxWarnDbm] = useState(
    String(config.olt?.rxWarnDbm ?? -27)
  );
  const [oltRxCriticalDbm, setOltRxCriticalDbm] = useState(
    String(config.olt?.rxCriticalDbm ?? -30)
  );
  const [testingOlt, setTestingOlt] = useState(false);
  const [oltNotice, setOltNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [techOtpRequired, setTechOtpRequired] = useState(
    Boolean(config.techOtpRequired)
  );

  // Auto POP / OLT Outage Detector & Proactive Low-Signal Care
  const [outageDetEnabled, setOutageDetEnabled] = useState(
    config.outageDetector?.enabled !== false
  );
  const [outageDetMinCount, setOutageDetMinCount] = useState(
    String(config.outageDetector?.minOfflineCount ?? 4)
  );
  const [outageDetMinPct, setOutageDetMinPct] = useState(
    String(config.outageDetector?.minOfflinePercent ?? 45)
  );
  const [outageDetCooldownMin, setOutageDetCooldownMin] = useState(
    String(config.outageDetector?.cooldownMinutes ?? 30)
  );
  const [outageDetAutoNotice, setOutageDetAutoNotice] = useState(
    Boolean(config.outageDetector?.autoEnableOutageNotice)
  );
  const [outageDetAutoWa, setOutageDetAutoWa] = useState(
    Boolean(config.outageDetector?.autoBroadcastWhatsApp)
  );
  const [proactiveLowSignalEnabled, setProactiveLowSignalEnabled] = useState(
    config.outageDetector?.proactiveLowSignalEnabled !== false
  );
  const [lowSignalThresholdDbm, setLowSignalThresholdDbm] = useState(
    String(config.outageDetector?.lowSignalThresholdDbm ?? -27)
  );
  const [autoMessageLowSignal, setAutoMessageLowSignal] = useState(
    Boolean(config.outageDetector?.autoMessageLowSignal)
  );

  // Configurable SIP DTMF IVR Menu & Hold Chime
  const DEFAULT_IVR_OPTIONS: IvrMenuOption[] = [
    { digit: '1', label: 'Bill Status & Expiry', action: 'check_bill' },
    { digit: '2', label: 'Technical Support & ONU Check', action: 'tech_support' },
    { digit: '3', label: 'New Connection & Packages', action: 'new_connection' },
    { digit: '4', label: 'bKash / Nagad SMS Info', action: 'send_bkash_wa' },
    { digit: '0', label: 'Talk to Human Agent', action: 'transfer_operator' },
  ];
  const [ivrEnabled, setIvrEnabled] = useState(config.ivrMenu?.enabled !== false);
  const [ivrHoldMusicEnabled, setIvrHoldMusicEnabled] = useState(
    config.ivrMenu?.holdMusicEnabled !== false
  );
  const [ivrGreetingBn, setIvrGreetingBn] = useState(
    config.ivrMenu?.greetingBn ||
      'আসসালামু আলাইকুম। বিলের জন্য ১, লাইনের সমস্যার জন্য ২, নতুন সংযোগ ও প্যাকেজের জন্য ৩, বিকাশ বা নগদ তথ্য পেতে ৪, এবং সরাসরি কথা বলতে ০ চাপুন।'
  );
  const [ivrGreetingEn, setIvrGreetingEn] = useState(
    config.ivrMenu?.greetingEn ||
      'Welcome. Press 1 for bill status, 2 for technical support, 3 for new packages, 4 for payment info, or 0 for an operator.'
  );
  const [ivrOptions, setIvrOptions] = useState<IvrMenuOption[]>(
    config.ivrMenu?.options && config.ivrMenu.options.length > 0
      ? config.ivrMenu.options
      : DEFAULT_IVR_OPTIONS
  );

  // Zone-Based Technician Routing + Signed Mobile Job Links
  const [zoneRoutes, setZoneRoutes] = useState<ZoneRouteRule[]>(
    config.zoneRoutes || []
  );
  const [techLinks, setTechLinks] = useState<
    Array<{
      ruleId: string;
      zone: string;
      technicianName: string;
      relativeUrl: string;
    }>
  >([]);
  const [copiedTechKey, setCopiedTechKey] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [telegramNotice, setTelegramNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  useEffect(() => {
    setSipDomain(config.sipDomain);
    setSipPort(String(config.sipPort));
    setSipUsername(config.sipUsername);
    setSipAuthUser(config.sipAuthUser);
    setSipTransport(config.sipTransport);
    setPublicIp(config.publicIp);
    setKeepAliveIntervalSec(String(config.keepAliveIntervalSec));
    setRegisterExpiresSec(String(config.registerExpiresSec));
    setRtpPortRangeStart(String(config.rtpPortRangeStart));
    setRtpPortRangeEnd(String(config.rtpPortRangeEnd));
    setVoiceName(config.voiceName);
    setLanguageMode(config.languageMode);
    setAiEngineMode(config.aiEngineMode || 'auto');
    setTransferExtension(config.transferExtension);
    setSalesExtension(config.departmentExtensions?.sales || '');
    setTechnicalExtension(config.departmentExtensions?.technical || '');
    setBillingExtension(config.departmentExtensions?.billing || '');
    setTransferMode(config.transferMode || 'bridge');
    setBargeInSensitivity(config.bargeInSensitivity);
    setTokenSaverEnabled(config.tokenSaverEnabled !== false);
    setVoicemailAutoCut(config.voicemailAutoCut !== false);
    setSilenceHangupSec(String(config.silenceHangupSec ?? 30));
    setRecordingRetentionDays(String(config.recordingRetentionDays ?? 30));
    setSystemPrompt(config.systemPrompt);
    setAutoRegister(config.autoRegister);
    setAutoCallbackEnabled(config.autoCallbackEnabled !== false);
    setTelegramEnabled(config.telegramEnabled);
    setDailySummaryTelegramEnabled(
      config.dailySummaryTelegramEnabled !== false
    );
    setTelegramChatId(config.telegramChatId);

    setBkashMerchantNumber(config.messaging?.bkashMerchantNumber || '');
    setNagadNumber(config.messaging?.nagadNumber || '');
    setWhatsappAutoAfterCall(Boolean(config.messaging?.whatsappAutoAfterCall));
    setSmsAutoAfterCall(Boolean(config.messaging?.smsAutoAfterCall));
    setWhatsappAiBotEnabled(Boolean(config.messaging?.whatsappAiBotEnabled));
    setReminderFunnelEnabled(Boolean(config.messaging?.reminderFunnelEnabled));
    setReminderWaDaysBefore(
      String(config.messaging?.reminderWaDaysBefore ?? 3)
    );
    setReminderSmsDaysBefore(
      String(config.messaging?.reminderSmsDaysBefore ?? 1)
    );
    setCsatFollowUpEnabled(config.messaging?.csatFollowUpEnabled !== false);
    setCsatOnCallEndEnabled(config.messaging?.csatOnCallEndEnabled !== false);
    setCsatDelayMinutes(String(config.messaging?.csatDelayMinutes ?? 2));
    setWhatsappWebhookUrl(config.messaging?.whatsappWebhookUrl || '');
    setSmsGatewayUrl(config.messaging?.smsGatewayUrl || '');
    setSmsGatewayMethod(config.messaging?.smsGatewayMethod || 'POST');
    setPaymentMessageTemplate(
      config.messaging?.paymentMessageTemplate || getDefaultPaymentTemplate()
    );
    setTicketMessageTemplate(
      config.messaging?.ticketMessageTemplate || getDefaultTicketTemplate()
    );
    setWebchatEnabled(config.messaging?.webchatEnabled !== false);
    setWebchatTitle(config.messaging?.webchatTitle || 'Live ISP Support Chat');
    setWebchatWelcomeMessage(config.messaging?.webchatWelcomeMessage || '');
    setMessengerEnabled(Boolean(config.messaging?.messengerEnabled));
    setMessengerAiBotEnabled(config.messaging?.messengerAiBotEnabled !== false);
    setMessengerPageId(config.messaging?.messengerPageId || '');
    setMessengerPageName(config.messaging?.messengerPageName || '');
    setMessengerVerifyToken(config.messaging?.messengerVerifyToken || '');

    setMikrotikEnabled(Boolean(config.mikrotik?.enabled));
    setMikrotikHost(config.mikrotik?.host || '');
    setMikrotikUsername(config.mikrotik?.username || '');
    setMikrotikVerifyTls(Boolean(config.mikrotik?.verifyTls));
    setMikrotikAllowAiControl(Boolean(config.mikrotik?.allowAiControl));
    setMikrotikAutoReconnect(Boolean(config.mikrotik?.autoReconnectOnPayment));
    setMikrotikAutoImportEnabled(Boolean(config.mikrotik?.autoImportEnabled));
    setMikrotikAutoImportInterval(
      String(config.mikrotik?.autoImportIntervalMinutes ?? 15)
    );
    setMikrotikAutoSyncEdits(
      config.mikrotik?.autoSyncEditsFromRouter !== false
    );
    setMikrotikImportProfilesAsPackages(
      config.mikrotik?.importProfilesAsPackages !== false
    );

    setOltEnabled(Boolean(config.olt?.enabled));
    setOltVendor(config.olt?.vendor || 'huawei');
    setOltApiUrl(config.olt?.apiUrl || '');
    setOltRxWarnDbm(String(config.olt?.rxWarnDbm ?? -27));
    setOltRxCriticalDbm(String(config.olt?.rxCriticalDbm ?? -30));
    setTechOtpRequired(Boolean(config.techOtpRequired));

    setOutageDetEnabled(config.outageDetector?.enabled !== false);
    setOutageDetMinCount(String(config.outageDetector?.minOfflineCount ?? 4));
    setOutageDetMinPct(String(config.outageDetector?.minOfflinePercent ?? 45));
    setOutageDetCooldownMin(
      String(config.outageDetector?.cooldownMinutes ?? 30)
    );
    setOutageDetAutoNotice(
      Boolean(config.outageDetector?.autoEnableOutageNotice)
    );
    setOutageDetAutoWa(Boolean(config.outageDetector?.autoBroadcastWhatsApp));
    setProactiveLowSignalEnabled(
      config.outageDetector?.proactiveLowSignalEnabled !== false
    );
    setLowSignalThresholdDbm(
      String(config.outageDetector?.lowSignalThresholdDbm ?? -27)
    );
    setAutoMessageLowSignal(
      Boolean(config.outageDetector?.autoMessageLowSignal)
    );

    setIvrEnabled(config.ivrMenu?.enabled !== false);
    setIvrHoldMusicEnabled(config.ivrMenu?.holdMusicEnabled !== false);
    if (config.ivrMenu?.greetingBn) setIvrGreetingBn(config.ivrMenu.greetingBn);
    if (config.ivrMenu?.greetingEn) setIvrGreetingEn(config.ivrMenu.greetingEn);
    if (config.ivrMenu?.options && config.ivrMenu.options.length > 0) {
      setIvrOptions(config.ivrMenu.options);
    }

    setZoneRoutes(config.zoneRoutes || []);
  }, [config]);

  useEffect(() => {
    if (!authFetch) return;
    let active = true;
    authFetch('/api/zone-routes/tech-links')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data && Array.isArray(data.links)) {
          setTechLinks(data.links);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [authFetch, config.zoneRoutes]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    setErrorMsg(null);

    try {
      await onSave({
        sipDomain: sipDomain.trim(),
        sipPort: Number(sipPort) || 5060,
        sipUsername: sipUsername.trim(),
        sipAuthUser: sipAuthUser.trim(),
        ...(sipPassword ? { sipPassword } : {}),
        sipTransport,
        publicIp: publicIp.trim(),
        keepAliveIntervalSec: Number(keepAliveIntervalSec) || 25,
        registerExpiresSec: Number(registerExpiresSec) || 120,
        rtpPortRangeStart: Number(rtpPortRangeStart) || 10000,
        rtpPortRangeEnd: Number(rtpPortRangeEnd) || 10100,
        voiceName,
        languageMode,
        aiEngineMode,
        transferExtension: transferExtension.trim() || '101',
        departmentExtensions: {
          sales: salesExtension.trim(),
          technical: technicalExtension.trim(),
          billing: billingExtension.trim(),
        },
        transferMode,
        bargeInSensitivity,
        tokenSaverEnabled,
        voicemailAutoCut,
        silenceHangupSec: Number(silenceHangupSec) || 0,
        recordingRetentionDays: Math.max(
          0,
          Math.min(365, Number(recordingRetentionDays) || 0)
        ),
        systemPrompt,
        autoRegister,
        autoCallbackEnabled,
        telegramEnabled,
        dailySummaryTelegramEnabled,
        telegramChatId: telegramChatId.trim(),
        ...(telegramBotToken.trim()
          ? { telegramBotToken: telegramBotToken.trim() }
          : {}),
        messaging: {
          whatsappAutoAfterCall,
          smsAutoAfterCall,
          whatsappAiBotEnabled,
          reminderFunnelEnabled,
          reminderWaDaysBefore: Math.max(
            1,
            Math.min(15, Number(reminderWaDaysBefore) || 3)
          ),
          reminderSmsDaysBefore: Math.max(
            0,
            Math.min(10, Number(reminderSmsDaysBefore) || 1)
          ),
          csatFollowUpEnabled,
          csatOnCallEndEnabled,
          csatDelayMinutes: Math.max(
            0,
            Math.min(1440, Number(csatDelayMinutes) || 0)
          ),
          whatsappWebhookUrl: whatsappWebhookUrl.trim(),
          ...(whatsappWebhookSecret.trim()
            ? { whatsappWebhookSecret: whatsappWebhookSecret.trim() }
            : {}),
          smsGatewayUrl: smsGatewayUrl.trim(),
          smsGatewayMethod,
          ...(smsGatewaySecret.trim()
            ? { smsGatewaySecret: smsGatewaySecret.trim() }
            : {}),
          bkashMerchantNumber: bkashMerchantNumber.trim(),
          nagadNumber: nagadNumber.trim(),
          paymentMessageTemplate:
            paymentMessageTemplate.trim() || getDefaultPaymentTemplate(),
          ticketMessageTemplate:
            ticketMessageTemplate.trim() || getDefaultTicketTemplate(),
          webchatEnabled,
          webchatTitle: webchatTitle.trim() || 'Live ISP Support Chat',
          webchatWelcomeMessage: webchatWelcomeMessage.trim(),
          messengerEnabled,
          messengerAiBotEnabled,
          messengerPageId: messengerPageId.trim(),
          messengerPageName: messengerPageName.trim(),
          messengerVerifyToken: messengerVerifyToken.trim(),
          ...(messengerPageAccessToken.trim()
            ? { messengerPageAccessToken: messengerPageAccessToken.trim() }
            : {}),
          ...(messengerAppSecret.trim()
            ? { messengerAppSecret: messengerAppSecret.trim() }
            : {}),
        },
        mikrotik: {
          enabled: mikrotikEnabled,
          host: mikrotikHost.trim(),
          username: mikrotikUsername.trim(),
          ...(mikrotikPassword ? { password: mikrotikPassword } : {}),
          verifyTls: mikrotikVerifyTls,
          allowAiControl: mikrotikAllowAiControl,
          autoReconnectOnPayment: mikrotikAutoReconnect,
          autoImportEnabled: mikrotikAutoImportEnabled,
          autoImportIntervalMinutes: Math.max(
            5,
            Math.min(1440, Number(mikrotikAutoImportInterval) || 15)
          ),
          autoSyncEditsFromRouter: mikrotikAutoSyncEdits,
          importProfilesAsPackages: mikrotikImportProfilesAsPackages,
        },
        olt: {
          enabled: oltEnabled,
          vendor: oltVendor,
          apiUrl: oltApiUrl.trim(),
          ...(oltApiKey.trim() ? { apiKey: oltApiKey.trim() } : {}),
          rxWarnDbm: Math.max(-40, Math.min(-15, Number(oltRxWarnDbm) || -27)),
          rxCriticalDbm: Math.max(-45, Math.min(-20, Number(oltRxCriticalDbm) || -30)),
        },
        techOtpRequired,
        outageDetector: {
          enabled: outageDetEnabled,
          minOfflineCount: Math.max(
            2,
            Math.min(100, Number(outageDetMinCount) || 4)
          ),
          minOfflinePercent: Math.max(
            10,
            Math.min(100, Number(outageDetMinPct) || 45)
          ),
          cooldownMinutes: Math.max(
            5,
            Math.min(1440, Number(outageDetCooldownMin) || 30)
          ),
          autoEnableOutageNotice: outageDetAutoNotice,
          autoBroadcastWhatsApp: outageDetAutoWa,
          proactiveLowSignalEnabled,
          lowSignalThresholdDbm: Math.max(
            -40,
            Math.min(-18, Number(lowSignalThresholdDbm) || -27)
          ),
          autoMessageLowSignal,
        },
        ivrMenu: {
          enabled: ivrEnabled,
          holdMusicEnabled: ivrHoldMusicEnabled,
          greetingBn: ivrGreetingBn.trim(),
          greetingEn: ivrGreetingEn.trim(),
          options: ivrOptions
            .filter((o) => /^[0-9*#]$/.test(o.digit.trim()))
            .map((o) => ({
              digit: o.digit.trim(),
              label: o.label.trim() || `Option ${o.digit.trim()}`,
              action: o.action,
            })),
        },
        zoneRoutes: zoneRoutes
          .filter((r) => r.zone.trim() || r.technicianName.trim())
          .map((r) => ({
            ...r,
            zone: r.zone.trim(),
            technicianName: r.technicianName.trim(),
            phoneNumber: r.phoneNumber.trim(),
            transferExtension: r.transferExtension.trim(),
            telegramChatId: r.telegramChatId.trim(),
          })),
      });
      setSipPassword('');
      setTelegramBotToken('');
      setWhatsappWebhookSecret('');
      setSmsGatewaySecret('');
      setMessengerPageAccessToken('');
      setMessengerAppSecret('');
      setMikrotikPassword('');
      setOltApiKey('');
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to save configuration'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTelegram(true);
    setTelegramNotice(null);
    try {
      await onTestTelegram({
        ...(telegramBotToken.trim()
          ? { telegramBotToken: telegramBotToken.trim() }
          : {}),
        telegramChatId: telegramChatId.trim(),
      });
      setTelegramNotice({
        ok: true,
        text: 'Test alert delivered to Telegram.',
      });
    } catch (err) {
      setTelegramNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'Failed sending Telegram test alert.',
      });
    } finally {
      setTestingTelegram(false);
    }
  };

  const handleTestMessaging = async (channel: 'whatsapp' | 'sms') => {
    if (!authFetch) return;
    if (!testMsgPhone.trim()) {
      setMessagingNotice({
        ok: false,
        text: 'Enter a test phone number first (e.g. 01711000000).',
      });
      return;
    }
    setTestingMessaging(channel);
    setMessagingNotice(null);
    try {
      const res = await authFetch('/api/messages/test', {
        method: 'POST',
        body: JSON.stringify({
          channel,
          phoneNumber: testMsgPhone.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Gateway test failed.');
      }
      if (data.status === 'failed') {
        setMessagingNotice({
          ok: false,
          text: `${channel.toUpperCase()} gateway error: ${data.error || 'Failed'}`,
        });
      } else if (data.status === 'queued') {
        setMessagingNotice({
          ok: true,
          text: `No webhook URL saved yet — logged with 1-click ${channel.toUpperCase()} link! Save settings first if you entered a new webhook URL.`,
        });
      } else {
        setMessagingNotice({
          ok: true,
          text: `Test ${channel.toUpperCase()} dispatched via ${data.gatewayUsed || 'gateway'}!`,
        });
      }
    } catch (err) {
      setMessagingNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Messaging test failed.',
      });
    } finally {
      setTestingMessaging(null);
    }
  };

  useEffect(() => {
    if (!authFetch) return;
    if (waSession?.state !== 'connecting' && waSession?.state !== 'qr') return;
    const timer = setInterval(() => {
      authFetch('/api/whatsapp/status')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && onWaSessionChange) {
            onWaSessionChange(data as WhatsAppSessionSnapshot);
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [authFetch, waSession?.state, onWaSessionChange]);

  const handleConnectWhatsAppQr = async (fresh = false) => {
    if (!authFetch) return;
    setWaBusy(true);
    setWaLocalError(null);
    try {
      const res = await authFetch('/api/whatsapp/connect', {
        method: 'POST',
        body: JSON.stringify({ fresh }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed starting WhatsApp QR session.');
      }
      if (onWaSessionChange) {
        onWaSessionChange(data as WhatsAppSessionSnapshot);
      }
    } catch (err) {
      setWaLocalError(
        err instanceof Error ? err.message : 'Failed starting WhatsApp QR session.'
      );
    } finally {
      setWaBusy(false);
    }
  };

  const handleDisconnectWhatsAppQr = async () => {
    if (!authFetch) return;
    setWaBusy(true);
    setWaLocalError(null);
    try {
      const res = await authFetch('/api/whatsapp/disconnect', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed disconnecting WhatsApp.');
      }
      if (onWaSessionChange) {
        onWaSessionChange(data as WhatsAppSessionSnapshot);
      }
    } catch (err) {
      setWaLocalError(
        err instanceof Error ? err.message : 'Failed disconnecting WhatsApp.'
      );
    } finally {
      setWaBusy(false);
    }
  };

  const handleRunFunnelNow = async () => {
    if (!authFetch) return;
    setRunningFunnel(true);
    setFunnelNotice(null);
    try {
      const res = await authFetch('/api/messaging/run-funnel', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed running smart reminder funnel.');
      }
      setFunnelNotice({
        ok: true,
        text: `Funnel completed: Scanned ${data.scanned ?? 0} · WA sent ${data.waSent ?? 0} · SMS sent ${data.smsSent ?? 0} · Voice-due ${data.voiceDueCount ?? 0}.`,
      });
    } catch (err) {
      setFunnelNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'Failed running smart reminder funnel.',
      });
    } finally {
      setRunningFunnel(false);
    }
  };

  const handleTestOlt = async () => {
    if (!authFetch) return;
    setTestingOlt(true);
    setOltNotice(null);
    try {
      const res = await authFetch('/api/olt/test', {
        method: 'POST',
        body: JSON.stringify({
          olt: {
            enabled: true,
            vendor: oltVendor,
            apiUrl: oltApiUrl.trim(),
            ...(oltApiKey.trim() ? { apiKey: oltApiKey.trim() } : {}),
            rxWarnDbm: Number(oltRxWarnDbm) || -27,
            rxCriticalDbm: Number(oltRxCriticalDbm) || -30,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(data.message || data.error || 'OLT probe failed.');
      }
      setOltNotice({
        ok: true,
        text: data.message || 'OLT Fiber Diagnostics API responded successfully!',
      });
    } catch (err) {
      setOltNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'Failed probing OLT diagnostic API.',
      });
    } finally {
      setTestingOlt(false);
    }
  };

  const handleTestMikrotik = async () => {
    if (!authFetch) return;
    setTestingMikrotik(true);
    setMikrotikNotice(null);
    try {
      const res = await authFetch('/api/mikrotik/test', {
        method: 'POST',
        body: JSON.stringify({
          enabled: true,
          host: mikrotikHost.trim(),
          username: mikrotikUsername.trim(),
          ...(mikrotikPassword ? { password: mikrotikPassword } : {}),
          verifyTls: mikrotikVerifyTls,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) {
        throw new Error(
          data.message || data.error || 'MikroTik connection failed.'
        );
      }
      if (typeof data.detectedHost === 'string' && data.detectedHost.trim()) {
        setMikrotikHost(data.detectedHost.trim());
      }
      setMikrotikNotice({
        ok: true,
        text: data.message || 'Connected to MikroTik RouterOS!',
      });
    } catch (err) {
      setMikrotikNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'Failed connecting to MikroTik RouterOS.',
      });
    } finally {
      setTestingMikrotik(false);
    }
  };

  const addZoneRoute = () => {
    setZoneRoutes((prev) => [
      ...prev,
      {
        id: `zone_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        zone: '',
        technicianName: '',
        phoneNumber: '',
        transferExtension: '',
        telegramChatId: '',
      },
    ]);
  };

  const updateZoneRoute = (
    id: string,
    field: keyof ZoneRouteRule,
    value: string
  ) => {
    setZoneRoutes((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row))
    );
  };

  const removeZoneRoute = (id: string) => {
    setZoneRoutes((prev) => prev.filter((row) => row.id !== id));
  };

  const addIvrOption = () => {
    const used = new Set(ivrOptions.map((o) => o.digit));
    const nextDigit =
      ['5', '6', '7', '8', '9', '*', '#'].find((d) => !used.has(d)) || '9';
    setIvrOptions((prev) => [
      ...prev,
      { digit: nextDigit, label: 'Custom Option', action: 'transfer_operator' },
    ]);
  };

  const updateIvrOption = (
    idx: number,
    patch: Partial<IvrMenuOption>
  ) => {
    setIvrOptions((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, ...patch } : row))
    );
  };

  const removeIvrOption = (idx: number) => {
    setIvrOptions((prev) => prev.filter((_, i) => i !== idx));
  };

  const copyTechLink = (relativeUrl: string, key: string) => {
    const full = `${window.location.origin}${relativeUrl}`;
    void navigator.clipboard.writeText(full);
    setCopiedTechKey(key);
    setTimeout(() => setCopiedTechKey(null), 2000);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            SIP Trunk &amp; Voice Agent Settings
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Persisted to <span className="font-mono text-xs text-slate-700">data/config.json</span> on the server for portable local and VPS deployments.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {savedNotice && (
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700">
              <Check className="h-4 w-4" />
              Settings saved
            </span>
          )}
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            Save &amp; Apply
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        {/* Section 1: SIP Registration & NAT Traversal */}
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="border-b border-slate-100 pb-4">
            <h3 className="text-base font-semibold text-slate-900">
              SIP Extension &amp; NAT Traversal
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Connects with RFC 3581 rport, Symmetric RTP, and periodic OPTIONS keep-alive.
            </p>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                SIP Server IP or Domain
              </label>
              <input
                type="text"
                value={sipDomain}
                onChange={(e) => setSipDomain(e.target.value)}
                placeholder="pbx.example.com or 192.168.1.50"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                SIP Port
              </label>
              <input
                type="number"
                value={sipPort}
                onChange={(e) => setSipPort(e.target.value)}
                min={1}
                max={65535}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Transport Protocol
              </label>
              <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                {(['UDP', 'TCP'] as const).map((proto) => (
                  <button
                    key={proto}
                    type="button"
                    onClick={() => setSipTransport(proto)}
                    className={`rounded-md py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      sipTransport === proto
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {proto}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Extension Username
              </label>
              <input
                type="text"
                value={sipUsername}
                onChange={(e) => setSipUsername(e.target.value)}
                placeholder="100"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Auth User (Optional)
              </label>
              <input
                type="text"
                value={sipAuthUser}
                onChange={(e) => setSipAuthUser(e.target.value)}
                placeholder="Defaults to username"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                SIP Password
              </label>
              <input
                type="password"
                value={sipPassword}
                onChange={(e) => setSipPassword(e.target.value)}
                placeholder={
                  config.sipPasswordSet
                    ? 'Stored securely on server (leave blank to keep existing)'
                    : 'Enter SIP extension secret'
                }
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Public IP Override (VPS)
              </label>
              <input
                type="text"
                value={publicIp}
                onChange={(e) => setPublicIp(e.target.value)}
                placeholder="Auto via STUN / rport"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Human Transfer Extension
              </label>
              <input
                type="text"
                value={transferExtension}
                onChange={(e) => setTransferExtension(e.target.value)}
                placeholder="101"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                NAT Keep-Alive (sec)
              </label>
              <input
                type="number"
                value={keepAliveIntervalSec}
                onChange={(e) => setKeepAliveIntervalSec(e.target.value)}
                min={10}
                max={120}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                REGISTER Expiry (sec)
              </label>
              <input
                type="number"
                value={registerExpiresSec}
                onChange={(e) => setRegisterExpiresSec(e.target.value)}
                min={30}
                max={3600}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                RTP Port Range Start
              </label>
              <input
                type="number"
                value={rtpPortRangeStart}
                onChange={(e) => setRtpPortRangeStart(e.target.value)}
                min={1024}
                max={65530}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                RTP Port Range End
              </label>
              <input
                type="number"
                value={rtpPortRangeEnd}
                onChange={(e) => setRtpPortRangeEnd(e.target.value)}
                min={1026}
                max={65535}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                Multi-Department Transfer Extensions (Optional)
              </label>
              <div className="mt-1.5 grid grid-cols-3 gap-3">
                <input
                  type="text"
                  value={salesExtension}
                  onChange={(e) => setSalesExtension(e.target.value)}
                  placeholder="Sales Ext (e.g. 102)"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
                <input
                  type="text"
                  value={technicalExtension}
                  onChange={(e) => setTechnicalExtension(e.target.value)}
                  placeholder="Tech / NOC (e.g. 103)"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
                <input
                  type="text"
                  value={billingExtension}
                  onChange={(e) => setBillingExtension(e.target.value)}
                  placeholder="Billing Ext (e.g. 104)"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                AI routes sales, technical support, or billing transfers directly to the matching extension.
              </p>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                Human Transfer Mode
              </label>
              <select
                value={transferMode}
                onChange={(e) =>
                  setTransferMode(e.target.value as SipTransferMode)
                }
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                <option value="bridge">
                  Smart Audio Bridge (Recommended — keeps customer call open, falls back to REFER)
                </option>
                <option value="refer">
                  SIP REFER (Blind PBX transfer with Digest Auth)
                </option>
              </select>
            </div>

            <div className="sm:col-span-2 pt-1 space-y-2">
              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoRegister}
                  onChange={(e) => setAutoRegister(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Always keep SIP extension online (auto-register on startup, renew before expiry &amp; auto-reconnect)
              </label>
              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoCallbackEnabled}
                  onChange={(e) => setAutoCallbackEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Auto-dial scheduled callbacks automatically when due time arrives
              </label>
            </div>
          </div>
        </section>

        {/* Section 2: Gemini Live Voice & Business Prompt */}
        <section className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col">
          <div className="border-b border-slate-100 pb-4">
            <h3 className="text-base font-semibold text-slate-900">
              Gemini Live Voice &amp; Knowledge
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Low-latency 16kHz/24kHz native audio conversation with automatic barge-in.
            </p>
          </div>

          <div className="mt-5 space-y-4 flex-1 flex flex-col">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Agent Voice
                </label>
                <select
                  value={voiceName}
                  onChange={(e) => setVoiceName(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                >
                  {availableVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} — {v.tone}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Barge-In Sensitivity
                </label>
                <select
                  value={bargeInSensitivity}
                  onChange={(e) =>
                    setBargeInSensitivity(e.target.value as BargeInSensitivity)
                  }
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                >
                  <option value="low">Low (Noise-resistant)</option>
                  <option value="medium">Medium (Balanced)</option>
                  <option value="high">High (Instant interruption)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Language Preference
              </label>
              <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                {[
                  { id: 'bilingual', label: 'Bengali & English' },
                  { id: 'bn', label: 'Bengali (বাংলা)' },
                  { id: 'en', label: 'English Only' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLanguageMode(opt.id as LanguageMode)}
                    className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap truncate ${
                      languageMode === opt.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Call &amp; Message Engine Mode
              </label>
              <select
                value={aiEngineMode}
                onChange={(e) =>
                  setAiEngineMode(e.target.value as AiEngineMode)
                }
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                <option value="auto">
                  Auto (Gemini Live + Direct Server Fallback)
                </option>
                <option value="direct_server">
                  Direct Server Only (Zero Gemini API — Trained Rules + DTMF + Local Voice)
                </option>
                <option value="gemini_live">
                  Gemini Live API Only
                </option>
              </select>
              <p className="mt-1 text-[11px] text-slate-500">
                {aiEngineMode === 'direct_server' ||
                (aiEngineMode === 'auto' && !config.geminiApiKeyConfigured)
                  ? 'Direct Server Mode active: server handles incoming/outbound calls & WhatsApp using your AI Trainer Q&A rules, SmartISP, and keypad without Gemini API.'
                  : 'Uses Gemini Live when API keys are available, and seamlessly switches to Direct Server Mode if keys are missing or exhausted.'}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
              <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={tokenSaverEnabled}
                  onChange={(e) => setTokenSaverEnabled(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>
                  <span className="font-medium text-slate-900">
                    Token Saver Mode (Recommended)
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-500">
                    Pauses idle silence audio streaming (VAD gating + echo suppression), trims outbound billing prompts, and load-balances calls evenly across all API keys.
                  </span>
                </span>
              </label>

              {tokenSaverEnabled && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/80 pt-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Dead-Line Silence Auto-Hangup (sec)
                    </label>
                    <p className="text-[11px] text-slate-500">
                      Auto-disconnects silent/voicemail SIP lines (0 = disabled).
                    </p>
                  </div>
                  <input
                    type="number"
                    value={silenceHangupSec}
                    onChange={(e) => setSilenceHangupSec(e.target.value)}
                    min={0}
                    max={120}
                    className="w-24 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              )}

              <div className="border-t border-slate-200/80 pt-3 space-y-3">
                <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={voicemailAutoCut}
                    onChange={(e) => setVoicemailAutoCut(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <span>
                    <span className="font-medium text-slate-900">
                      Operator / Voicemail Auto-Cut (AMD)
                    </span>
                    <span className="mt-0.5 block text-xs text-slate-500">
                      Detects switched-off, unreachable, or voicemail operator prompts in outbound calls and cuts immediately to save tokens.
                    </span>
                  </span>
                </label>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Auto-Delete Call Recordings After (days)
                    </label>
                    <p className="text-[11px] text-slate-500">
                      Keeps disk clean automatically (0 = keep forever).
                    </p>
                  </div>
                  <input
                    type="number"
                    value={recordingRetentionDays}
                    onChange={(e) => setRecordingRetentionDays(e.target.value)}
                    min={0}
                    max={365}
                    className="w-24 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex-1 flex flex-col">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-medium text-slate-700">
                  System Prompt &amp; Business Knowledge
                </label>
                <button
                  type="button"
                  onClick={() => setSystemPrompt(DEFAULT_PROMPT_TEMPLATE)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset default
                </button>
              </div>
              <textarea
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                rows={8}
                placeholder="Describe your company, hours, pricing, FAQs, and call handling rules..."
                className="mt-1.5 w-full flex-1 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>
        </section>
      </div>

      {/* Section 3: Telegram Complaint Alerts */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Telegram Team &amp; Complaint Alerts
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Automatically sends an instant Telegram alert for customer complaints, new connection sales leads, and team callback requests (with post-call safety net).
            </p>
          </div>

          <div className="flex items-center gap-3">
            <span
              className={`text-xs font-medium ${
                telegramEnabled &&
                (config.telegramBotTokenSet || telegramBotToken.trim()) &&
                telegramChatId.trim()
                  ? 'text-emerald-700'
                  : 'text-slate-500'
              }`}
            >
              {telegramEnabled &&
              (config.telegramBotTokenSet || telegramBotToken.trim()) &&
              telegramChatId.trim()
                ? 'Active on complaints'
                : 'Inactive'}
            </span>
            <button
              type="button"
              onClick={handleTestTelegram}
              disabled={testingTelegram}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              {testingTelegram ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Send Test Alert
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 space-y-2">
            <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={telegramEnabled}
                onChange={(e) => setTelegramEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Enable real-time Telegram notifications for customer complaints &amp; leads
            </label>
            <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={dailySummaryTelegramEnabled}
                onChange={(e) => setDailySummaryTelegramEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Auto-send Daily Campaign &amp; Call Summary to Telegram when schedule ends
            </label>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Telegram Bot Token
            </label>
            <input
              type="password"
              value={telegramBotToken}
              onChange={(e) => setTelegramBotToken(e.target.value)}
              placeholder={
                config.telegramBotTokenSet
                  ? 'Stored securely on server (leave blank to keep)'
                  : '123456789:ABCdef... from @BotFather'
              }
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Telegram Chat ID or Group ID
            </label>
            <input
              type="text"
              value={telegramChatId}
              onChange={(e) => setTelegramChatId(e.target.value)}
              placeholder="e.g. 123456789 or -1001234567890"
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        {telegramNotice && (
          <div
            className={`mt-4 rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
              telegramNotice.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {telegramNotice.text}
          </div>
        )}

        <p className="mt-3 text-xs text-slate-500">
          Create a bot via <span className="font-mono text-slate-700">@BotFather</span> on Telegram, send <span className="font-mono text-slate-700">/start</span> to your bot, and paste your Chat ID from <span className="font-mono text-slate-700">@userinfobot</span> (or group ID). Click Save &amp; Apply after updating.
        </p>
      </section>

      {/* Section 4: Zero-API WhatsApp QR & SMS Auto-Messaging */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-emerald-700" />
              <h3 className="text-base font-semibold text-slate-900">
                WhatsApp &amp; SMS Messaging (QR Login + Optional Gateway)
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Scan the WhatsApp QR code below to send real messages directly from your phone without any API, or use 1-click <span className="font-mono text-slate-700">wa.me</span> &amp; <span className="font-mono text-slate-700">sms:</span> links / Android SMS Gateway.
            </p>
          </div>
        </div>

        {/* Built-in WhatsApp Web QR Login */}
        {authFetch && (
          <div className="border-b border-slate-100 pb-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <QrCode className="h-4 w-4 text-slate-700" />
                  <h4 className="text-sm font-semibold text-slate-900">
                    WhatsApp Web QR Login
                  </h4>
                  <span
                    className={`text-xs font-medium ${
                      waSession?.state === 'connected'
                        ? 'text-emerald-700'
                        : waSession?.state === 'qr' ||
                            waSession?.state === 'connecting'
                          ? 'text-amber-700'
                          : waSession?.state === 'error'
                            ? 'text-red-700'
                            : 'text-slate-500'
                    }`}
                  >
                    ·{' '}
                    {waSession?.state === 'connected'
                      ? `Connected${waSession.phoneNumber ? ` (${waSession.phoneNumber})` : ''}${waSession.pushName ? ` · ${waSession.pushName}` : ''}`
                      : waSession?.state === 'qr'
                        ? 'Waiting for QR Scan'
                        : waSession?.state === 'connecting'
                          ? 'Connecting...'
                          : waSession?.state === 'error'
                            ? 'Connection Error'
                            : 'Not Linked'}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  Scan once from WhatsApp → Linked Devices on your phone to automate bill reminders and support confirmations directly.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {waSession?.state === 'connected' ? (
                  <button
                    type="button"
                    disabled={waBusy}
                    onClick={() => void handleDisconnectWhatsAppQr()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {waBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Unplug className="h-3.5 w-3.5" />
                    )}
                    Disconnect WhatsApp
                  </button>
                ) : (
                  <>
                    {(waSession?.state === 'qr' ||
                      waSession?.state === 'connecting') && (
                      <button
                        type="button"
                        disabled={waBusy}
                        onClick={() => void handleDisconnectWhatsAppQr()}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={waBusy}
                      onClick={() =>
                        void handleConnectWhatsAppQr(waSession?.state === 'qr')
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {waBusy || waSession?.state === 'connecting' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : waSession?.state === 'qr' ? (
                        <RefreshCw className="h-3.5 w-3.5" />
                      ) : (
                        <QrCode className="h-3.5 w-3.5" />
                      )}
                      {waSession?.state === 'qr'
                        ? 'Refresh QR Code'
                        : waSession?.state === 'connecting'
                          ? 'Generating QR...'
                          : 'Connect WhatsApp (Show QR)'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {waSession?.state === 'qr' && waSession.qrDataUrl && (
              <div className="flex flex-wrap items-center gap-6 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
                <img
                  src={waSession.qrDataUrl}
                  alt="Scan WhatsApp QR Code to Link Device"
                  className="h-44 w-44 rounded-lg border border-slate-200 bg-white p-2 shrink-0"
                />
                <div className="space-y-2 text-xs text-slate-700 max-w-md">
                  <div className="font-semibold text-slate-900">
                    Scan this QR code from your phone:
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-slate-600">
                    <li>Open WhatsApp on your ISP support phone.</li>
                    <li>
                      Tap <span className="font-medium text-slate-800">Settings / Menu → Linked Devices → Link a Device</span>.
                    </li>
                    <li>Point your camera at this QR code to link instantly.</li>
                  </ol>
                </div>
              </div>
            )}

            {(waLocalError || waSession?.lastError) && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
                {waLocalError || waSession?.lastError}
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700">
              bKash Payment Number (Shared via Template / AI)
            </label>
            <input
              type="text"
              value={bkashMerchantNumber}
              onChange={(e) => setBkashMerchantNumber(e.target.value)}
              placeholder="e.g. 017XXXXXXXX (Merchant / Personal)"
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Nagad Payment Number
            </label>
            <input
              type="text"
              value={nagadNumber}
              onChange={(e) => setNagadNumber(e.target.value)}
              placeholder="e.g. 018XXXXXXXX"
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2 flex flex-col gap-3 pt-1">
            <div className="flex flex-wrap gap-5">
              <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whatsappAutoAfterCall}
                  onChange={(e) => setWhatsappAutoAfterCall(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Auto-send WhatsApp payment info after outbound reminder calls
              </label>
              <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={smsAutoAfterCall}
                  onChange={(e) => setSmsAutoAfterCall(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Auto-send SMS via Android SIM Gateway after outbound calls
              </label>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whatsappAiBotEnabled}
                  onChange={(e) => setWhatsappAiBotEnabled(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>
                  <span className="font-medium">
                    Enable WhatsApp Inbound AI Auto-Reply Bot &amp; Customer Self-Service
                  </span>
                  <span className="block text-xs text-slate-500 mt-0.5">
                    Auto-replies to incoming customer WhatsApp messages in Bengali/Banglish with live ONU &amp; bill status, package info, TrxID capture, and instant Telegram ticketing (uses linked WhatsApp QR).
                  </span>
                </span>
              </label>

              <div className="border-t border-slate-200/80 pt-3 space-y-2.5">
                <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reminderFunnelEnabled}
                    onChange={(e) => setReminderFunnelEnabled(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <span>
                    <span className="font-medium">
                      Enable Smart Multi-Channel Reminder Funnel (WA → SMS → Voice)
                    </span>
                    <span className="block text-xs text-slate-500 mt-0.5">
                      Automatically reminds SmartISP customers before expiry via WhatsApp, then SMS before due date, while expired accounts queue for AI voice calls (1 alert/day deduplicated).
                    </span>
                  </span>
                </label>

                <div className="flex flex-wrap items-end gap-3 pl-6">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600">
                      WhatsApp days before expiry
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={15}
                      value={reminderWaDaysBefore}
                      onChange={(e) => setReminderWaDaysBefore(e.target.value)}
                      className="mt-1 w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600">
                      SMS days before expiry
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={reminderSmsDaysBefore}
                      onChange={(e) => setReminderSmsDaysBefore(e.target.value)}
                      className="mt-1 w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  {authFetch && (
                    <button
                      type="button"
                      disabled={runningFunnel}
                      onClick={() => void handleRunFunnelNow()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {runningFunnel ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5 text-slate-700" />
                      )}
                      Run Smart Funnel Now
                    </button>
                  )}
                </div>

                {funnelNotice && (
                  <p
                    className={`pl-6 text-xs font-medium ${
                      funnelNotice.ok ? 'text-emerald-700' : 'text-red-600'
                    }`}
                  >
                    {funnelNotice.text}
                  </p>
                )}
              </div>

              <div className="border-t border-slate-200/80 pt-3 space-y-2.5">
                <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={csatFollowUpEnabled}
                    onChange={(e) => setCsatFollowUpEnabled(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <span>
                    <span className="font-medium">
                      Post-Repair WhatsApp CSAT Feedback &amp; Auto Re-open
                    </span>
                    <span className="block text-xs text-slate-500 mt-0.5">
                      Automatically messages customers (1–5 rating) after a ticket is marked Resolved. Low ratings (1–2) or &ldquo;not fixed&rdquo; replies auto re-open the ticket and alert Telegram.
                    </span>
                  </span>
                </label>

                {csatFollowUpEnabled && (
                  <div className="flex items-center gap-3 pl-6">
                    <label className="text-[11px] font-medium text-slate-600">
                      Delay after Mark Resolved (minutes):
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={1440}
                      value={csatDelayMinutes}
                      onChange={(e) => setCsatDelayMinutes(e.target.value)}
                      className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                )}

                <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={csatOnCallEndEnabled}
                    onChange={(e) => setCsatOnCallEndEnabled(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <span>
                    <span className="font-medium">
                      Post-Call WhatsApp CSAT Survey (1–5 Rating)
                    </span>
                    <span className="block text-xs text-slate-500 mt-0.5">
                      Automatically sends a short WhatsApp satisfaction prompt ~30s after completed SIP calls end and saves the caller&apos;s rating &amp; sentiment to Call History.
                    </span>
                  </span>
                </label>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Payment / Reminder Message Template
            </label>
            <textarea
              rows={3}
              value={paymentMessageTemplate}
              onChange={(e) => setPaymentMessageTemplate(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs leading-relaxed text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Support Ticket Confirmation Template
            </label>
            <textarea
              rows={3}
              value={ticketMessageTemplate}
              onChange={(e) => setTicketMessageTemplate(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs leading-relaxed text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2 text-[11px] text-slate-500">
            Variables: <span className="font-mono text-slate-700">{'{name}'}</span>,{' '}
            <span className="font-mono text-slate-700">{'{username}'}</span>,{' '}
            <span className="font-mono text-slate-700">{'{due}'}</span>,{' '}
            <span className="font-mono text-slate-700">{'{expiredDate}'}</span>,{' '}
            <span className="font-mono text-slate-700">{'{bkash}'}</span>,{' '}
            <span className="font-mono text-slate-700">{'{nagad}'}</span>,{' '}
            <span className="font-mono text-slate-700">{'{ticketId}'}</span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Self-Hosted WhatsApp Webhook URL (WAHA / Evolution / Baileys — Optional)
            </label>
            <input
              type="url"
              value={whatsappWebhookUrl}
              onChange={(e) => setWhatsappWebhookUrl(e.target.value)}
              placeholder="http://your-vps:3001/api/sendText"
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              WhatsApp Webhook Secret / API Key (Optional)
            </label>
            <input
              type="password"
              value={whatsappWebhookSecret}
              onChange={(e) => setWhatsappWebhookSecret(e.target.value)}
              placeholder={
                config.messaging?.whatsappWebhookSecretSet
                  ? 'Stored securely (leave blank to keep)'
                  : 'Optional Bearer / X-Api-Key'
              }
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Android SIM SMS Gateway URL (Optional — e.g. Traccar / SMS Gateway Android)
            </label>
            <div className="mt-1.5 flex gap-2">
              <select
                value={smsGatewayMethod}
                onChange={(e) =>
                  setSmsGatewayMethod(e.target.value === 'GET' ? 'GET' : 'POST')
                }
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              >
                <option value="POST">POST</option>
                <option value="GET">GET</option>
              </select>
              <input
                type="url"
                value={smsGatewayUrl}
                onChange={(e) => setSmsGatewayUrl(e.target.value)}
                placeholder="http://phone-ip:8082/?to={phone}&message={message}"
                className="flex-1 rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              SMS Gateway Secret / Bearer Token (Optional)
            </label>
            <input
              type="password"
              value={smsGatewaySecret}
              onChange={(e) => setSmsGatewaySecret(e.target.value)}
              placeholder={
                config.messaging?.smsGatewaySecretSet
                  ? 'Stored securely (leave blank to keep)'
                  : 'Optional Bearer token'
              }
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        {authFetch && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
            <input
              type="text"
              value={testMsgPhone}
              onChange={(e) => setTestMsgPhone(e.target.value)}
              placeholder="Test phone (e.g. 01711000000)"
              className="w-56 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
            <button
              type="button"
              disabled={testingMessaging !== null}
              onClick={() => void handleTestMessaging('whatsapp')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              {testingMessaging === 'whatsapp' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5 text-emerald-700" />
              )}
              Test Saved WhatsApp
            </button>
            <button
              type="button"
              disabled={testingMessaging !== null}
              onClick={() => void handleTestMessaging('sms')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              {testingMessaging === 'sms' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5 text-slate-700" />
              )}
              Test Saved SMS
            </button>
            <span className="text-[11px] text-slate-500">
              Click Save &amp; Apply first after editing webhook URLs.
            </span>
          </div>
        )}

        {messagingNotice && (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
              messagingNotice.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {messagingNotice.text}
          </div>
        )}

        {/* Website Live Chat Widget + Facebook Messenger Page (Unified Inbox) */}
        <div className="grid grid-cols-1 gap-5 border-t border-slate-200 pt-5 lg:grid-cols-2">
          {/* Web Chat Widget (0% API) */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-slate-900">
                  Website Live Chat Widget (Zero API Required)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Embed on any ISP website or share directly. Uses your Trained AI &amp; Direct Server replies in the Unified Inbox.
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-800 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={webchatEnabled}
                  onChange={(e) => setWebchatEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Enabled
              </label>
            </div>

            <div className="grid grid-cols-1 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-700">
                  Chat Widget Header Title
                </label>
                <input
                  type="text"
                  value={webchatTitle}
                  onChange={(e) => setWebchatTitle(e.target.value)}
                  placeholder="Live ISP Support Chat"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-700">
                  Welcome Message (Bengali / English)
                </label>
                <textarea
                  rows={2}
                  value={webchatWelcomeMessage}
                  onChange={(e) => setWebchatWelcomeMessage(e.target.value)}
                  placeholder="আসসালামু আলাইকুম! আমি AI সাপোর্ট অ্যাসিস্ট্যান্ট..."
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {uid && (
                <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Direct Web Chat URL
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const url = `${window.location.origin}/chat/${uid}`;
                        void navigator.clipboard.writeText(url);
                        setCopiedWidgetKey('chat_url');
                        setTimeout(() => setCopiedWidgetKey(null), 2000);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      {copiedWidgetKey === 'chat_url' ? (
                        <Check className="h-3 w-3 text-emerald-700" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedWidgetKey === 'chat_url' ? 'Copied' : 'Copy Link'}
                    </button>
                  </div>
                  <div className="truncate rounded bg-slate-50 px-2 py-1 font-mono text-[10px] text-slate-600">
                    {`${window.location.origin}/chat/${uid}`}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-semibold text-slate-700">
                      Embed &lt;script&gt; for Your Website
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const snippet = `<script src="${window.location.origin}/api/public/webchat-widget.js?uid=${encodeURIComponent(uid)}" async></script>`;
                        void navigator.clipboard.writeText(snippet);
                        setCopiedWidgetKey('embed_js');
                        setTimeout(() => setCopiedWidgetKey(null), 2000);
                      }}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      {copiedWidgetKey === 'embed_js' ? (
                        <Check className="h-3 w-3 text-emerald-700" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedWidgetKey === 'embed_js' ? 'Copied' : 'Copy Script'}
                    </button>
                  </div>
                  <div className="break-all rounded bg-slate-50 px-2 py-1 font-mono text-[10px] text-slate-600">
                    {`<script src="${window.location.origin}/api/public/webchat-widget.js?uid=${encodeURIComponent(uid)}" async></script>`}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Facebook Messenger Page Integration */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold text-slate-900">
                  Facebook Messenger Page (Free Meta Graph Webhook)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Connect your ISP Facebook Page using a free Meta App Page Access Token to auto-reply and manage chats in the Unified Inbox.
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-800 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={messengerEnabled}
                  onChange={(e) => setMessengerEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Enabled
              </label>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={messengerAiBotEnabled}
                onChange={(e) => setMessengerAiBotEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Auto-reply incoming Facebook Page messages with Trained AI
            </label>

            {uid && (
              <div className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-700">
                    Meta Webhook Callback URL
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const url = `${window.location.origin}/api/webhooks/messenger/${uid}`;
                      void navigator.clipboard.writeText(url);
                      setCopiedWidgetKey('fb_webhook');
                      setTimeout(() => setCopiedWidgetKey(null), 2000);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedWidgetKey === 'fb_webhook' ? (
                      <Check className="h-3 w-3 text-emerald-700" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedWidgetKey === 'fb_webhook' ? 'Copied' : 'Copy URL'}
                  </button>
                </div>
                <div className="truncate rounded bg-slate-50 px-2 py-1 font-mono text-[10px] text-slate-600">
                  {`${window.location.origin}/api/webhooks/messenger/${uid}`}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-[11px] font-medium text-slate-700">
                    Meta Verify Token
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(messengerVerifyToken);
                      setCopiedWidgetKey('fb_verify');
                      setTimeout(() => setCopiedWidgetKey(null), 2000);
                    }}
                    className="text-[10px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    {copiedWidgetKey === 'fb_verify' ? 'Copied!' : 'Copy'}
                  </button>
                </div>
                <input
                  type="text"
                  value={messengerVerifyToken}
                  onChange={(e) => setMessengerVerifyToken(e.target.value)}
                  placeholder="isp_fb_..."
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-700">
                  Facebook Page Name (Optional)
                </label>
                <input
                  type="text"
                  value={messengerPageName}
                  onChange={(e) => setMessengerPageName(e.target.value)}
                  placeholder="e.g. SpeedNet ISP"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-700">
                  Page Access Token (from Meta Developer Console → Messenger)
                </label>
                <input
                  type="password"
                  value={messengerPageAccessToken}
                  onChange={(e) => setMessengerPageAccessToken(e.target.value)}
                  placeholder={
                    config.messaging?.messengerPageAccessTokenSet
                      ? 'Stored securely (leave blank to keep)'
                      : 'EAA...'
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-700">
                  Meta App Secret (Recommended for HMAC verify)
                </label>
                <input
                  type="password"
                  value={messengerAppSecret}
                  onChange={(e) => setMessengerAppSecret(e.target.value)}
                  placeholder={
                    config.messaging?.messengerAppSecretSet
                      ? 'Stored securely (leave blank to keep)'
                      : 'Optional App Secret'
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-700">
                  Facebook Page ID (Optional)
                </label>
                <input
                  type="text"
                  value={messengerPageId}
                  onChange={(e) => setMessengerPageId(e.target.value)}
                  placeholder="123456789012345"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 5: MikroTik RouterOS Live Check + Zone-Based Technician Routing */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <PlugZap className="h-4 w-4 text-slate-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  MikroTik RouterOS Live PPPoE (Optional)
                </h3>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Supports both RouterOS v6/v7 Native API (<span className="font-mono">api://ip:port</span>, <span className="font-mono">8728</span>, or bare <span className="font-mono">ip:port</span>) and RouterOS v7 REST API (<span className="font-mono">https://</span> or <span className="font-mono">http://</span>).
              </p>
            </div>
            {authFetch && (
              <button
                type="button"
                disabled={testingMikrotik || !mikrotikHost.trim()}
                onClick={() => void handleTestMikrotik()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {testingMikrotik ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5" />
                )}
                Test MikroTik
              </button>
            )}
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={mikrotikEnabled}
              onChange={(e) => setMikrotikEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Enable MikroTik RouterOS API integration
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                RouterOS Host / API URL (e.g. 103.x.x.x:7324, api://ip:8728, or https://ip)
              </label>
              <input
                type="text"
                value={mikrotikHost}
                onChange={(e) => setMikrotikHost(e.target.value)}
                placeholder="103.x.x.x:8728 or https://103.x.x.x"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                API Username (read+write for editing)
              </label>
              <input
                type="text"
                value={mikrotikUsername}
                onChange={(e) => setMikrotikUsername(e.target.value)}
                placeholder="ai_readonly"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                API Password
              </label>
              <input
                type="password"
                value={mikrotikPassword}
                onChange={(e) => setMikrotikPassword(e.target.value)}
                placeholder={
                  config.mikrotik?.passwordSet
                    ? 'Stored securely (leave blank to keep)'
                    : 'Enter RouterOS password'
                }
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 space-y-2 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mikrotikVerifyTls}
                  onChange={(e) => setMikrotikVerifyTls(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Verify SSL/TLS certificate (uncheck for self-signed RouterOS certs)
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mikrotikAllowAiControl}
                  onChange={(e) => setMikrotikAllowAiControl(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                Allow Voice &amp; WhatsApp AI to Kick PPPoE session / Clear MAC Lock
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-emerald-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mikrotikAutoReconnect}
                  onChange={(e) => setMikrotikAutoReconnect(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-700 focus:ring-emerald-700"
                />
                Auto-enable disabled PPPoE line when bKash/Nagad TrxID payment verifies
              </label>

              <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mikrotikAutoImportEnabled}
                      onChange={(e) => setMikrotikAutoImportEnabled(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                    />
                    Auto-Import PPPoE Secrets from MikroTik on Schedule
                  </label>
                  <select
                    value={mikrotikAutoImportInterval}
                    onChange={(e) => setMikrotikAutoImportInterval(e.target.value)}
                    disabled={!mikrotikAutoImportEnabled}
                    className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 disabled:opacity-50"
                  >
                    <option value="5">Every 5 min</option>
                    <option value="15">Every 15 min</option>
                    <option value="30">Every 30 min</option>
                    <option value="60">Every 1 hour</option>
                    <option value="360">Every 6 hours</option>
                  </select>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mikrotikAutoSyncEdits}
                    onChange={(e) => setMikrotikAutoSyncEdits(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  Sync edits made on RouterOS (profile, IP, MAC, disabled) to Billing Subscribers
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={mikrotikImportProfilesAsPackages}
                    onChange={(e) =>
                      setMikrotikImportProfilesAsPackages(e.target.checked)
                    }
                    className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  Auto-create ISP Billing Packages from new RouterOS PPP profiles
                </label>

                {config.mikrotik?.lastAutoImportSummary && (
                  <div className="text-[11px] text-slate-500 pt-0.5">
                    Last auto-import: {config.mikrotik.lastAutoImportSummary}
                  </div>
                )}
              </div>
            </div>
          </div>

          {mikrotikNotice && (
            <div
              className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                mikrotikNotice.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              {mikrotikNotice.text}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Zone-Based Technician Routing &amp; Field App Links
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Route area complaints to local technicians and copy passwordless mobile job-board links (save settings after adding a new zone).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {techLinks.find((l) => l.ruleId === '__ALL__') && (
                <button
                  type="button"
                  onClick={() =>
                    copyTechLink(
                      techLinks.find((l) => l.ruleId === '__ALL__')!.relativeUrl,
                      '__ALL__'
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  {copiedTechKey === '__ALL__' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Supervisor All-Zones Link
                </button>
              )}
              <button
                type="button"
                onClick={addZoneRoute}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Zone
              </button>
            </div>
          </div>

          <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={techOtpRequired}
              onChange={(e) => setTechOtpRequired(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            <span>
              <span className="font-semibold">
                Require Customer 4-Digit Completion OTP for Field Jobs
              </span>
              <span className="block text-[11px] text-slate-500 mt-0.5">
                Generates a 4-digit OTP shown on the Customer Portal &amp; Insights view; technicians must enter it before marking a ticket Resolved.
              </span>
            </span>
          </label>

          {zoneRoutes.length === 0 ? (
            <p className="text-xs text-slate-500">
              No zone rules configured yet. All tickets use your default Telegram Chat ID and Technical extension.
            </p>
          ) : (
            <div className="space-y-3">
              {zoneRoutes.map((rule) => {
                const techLink = techLinks.find((l) => l.ruleId === rule.id);
                return (
                  <div
                    key={rule.id}
                    className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-2"
                  >
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                      <input
                        type="text"
                        value={rule.zone}
                        onChange={(e) =>
                          updateZoneRoute(rule.id, 'zone', e.target.value)
                        }
                        placeholder="Zone / Area (e.g. Badda)"
                        className="sm:col-span-4 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={rule.technicianName}
                        onChange={(e) =>
                          updateZoneRoute(rule.id, 'technicianName', e.target.value)
                        }
                        placeholder="Technician Name"
                        className="sm:col-span-4 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={rule.phoneNumber}
                        onChange={(e) =>
                          updateZoneRoute(rule.id, 'phoneNumber', e.target.value)
                        }
                        placeholder="Phone (017...)"
                        className="sm:col-span-3 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => removeZoneRoute(rule.id)}
                          title="Remove zone rule"
                          className="rounded-md p-1.5 text-slate-400 hover:bg-white hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={rule.transferExtension}
                        onChange={(e) =>
                          updateZoneRoute(
                            rule.id,
                            'transferExtension',
                            e.target.value
                          )
                        }
                        placeholder="SIP Transfer Ext (optional, e.g. 105)"
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={rule.telegramChatId}
                        onChange={(e) =>
                          updateZoneRoute(
                            rule.id,
                            'telegramChatId',
                            e.target.value
                          )
                        }
                        placeholder="Zone Telegram Chat ID (optional)"
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    {techLink && (
                      <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
                        <span className="font-mono text-slate-500 truncate">
                          Tech App: {techLink.relativeUrl}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyTechLink(techLink.relativeUrl, rule.id)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
                        >
                          {copiedTechKey === rule.id ? (
                            <Check className="h-3 w-3 text-emerald-600" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Copy Tech App Link
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Section 5A: OLT / ONU Live Fiber Diagnostics */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <Radar className="h-4 w-4 text-emerald-700" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                OLT / ONU Live Fiber Diagnostics (Rx/Tx Power &amp; Red LOS)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Let the AI inspect optical Rx/Tx dBm &amp; Red LOS / Dying Gasp live during calls to distinguish a fiber cut from router/ONU power-off.
              </p>
            </div>
          </div>
          {authFetch && (
            <button
              type="button"
              disabled={testingOlt}
              onClick={() => void handleTestOlt()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {testingOlt ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Radar className="h-3.5 w-3.5 text-emerald-700" />
              )}
              Test OLT Probe
            </button>
          )}
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={oltEnabled}
            onChange={(e) => setOltEnabled(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
          />
          Enable Live OLT / ONU Optical Diagnostics (uses OLT API below or falls back to SmartISP ONU telemetry)
        </label>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-xs font-medium text-slate-700">
              OLT Vendor / Bridge
            </label>
            <select
              value={oltVendor}
              onChange={(e) => setOltVendor(e.target.value as OltVendor)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="huawei">Huawei MA5600/MA5800</option>
              <option value="zte">ZTE C300/C320</option>
              <option value="bdcom">BDCOM GPON/EPON</option>
              <option value="vsol">VSOL OLT</option>
              <option value="cdata">C-Data OLT</option>
              <option value="custom_api">Custom JSON Webhook</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-slate-700">
              OLT NMS / Webhook Endpoint URL (Optional)
            </label>
            <input
              type="url"
              value={oltApiUrl}
              onChange={(e) => setOltApiUrl(e.target.value)}
              placeholder="http://olt-bridge.local:8080/onu/status?query={username}"
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              OLT API Key / Token
            </label>
            <input
              type="password"
              value={oltApiKey}
              onChange={(e) => setOltApiKey(e.target.value)}
              placeholder={
                config.olt?.apiKeySet ? 'Stored securely (leave blank)' : 'Optional Bearer token'
              }
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] font-medium text-slate-700">
                Warn dBm
              </label>
              <input
                type="number"
                step="0.5"
                value={oltRxWarnDbm}
                onChange={(e) => setOltRxWarnDbm(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700">
                Crit dBm
              </label>
              <input
                type="number"
                step="0.5"
                value={oltRxCriticalDbm}
                onChange={(e) => setOltRxCriticalDbm(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {oltNotice && (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
              oltNotice.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {oltNotice.text}
          </div>
        )}
      </section>

      {/* Section 5B: Configurable SIP DTMF IVR Menu & Hold Chime */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Configurable SIP DTMF IVR Menu &amp; Hold Chime
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Customize incoming keypad prompts (1, 2, 3, 4, 0) for both Gemini Live and Direct Server voice modes, plus hold chimes while bridging to human agents.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={ivrHoldMusicEnabled}
                onChange={(e) => setIvrHoldMusicEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Play Hold Chime While Transferring
            </label>
            <label className="flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={ivrEnabled}
                onChange={(e) => setIvrEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Enable Keypad IVR
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Bengali Welcome IVR Greeting
            </label>
            <textarea
              rows={2}
              value={ivrGreetingBn}
              onChange={(e) => setIvrGreetingBn(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              English Welcome IVR Greeting
            </label>
            <textarea
              rows={2}
              value={ivrGreetingEn}
              onChange={(e) => setIvrGreetingEn(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">
              Keypad Digit Mapping
            </span>
            <button
              type="button"
              onClick={addIvrOption}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Digit
            </button>
          </div>

          <div className="space-y-2">
            {ivrOptions.map((opt, idx) => (
              <div
                key={`${opt.digit}_${idx}`}
                className="grid grid-cols-12 gap-2 items-center rounded-lg border border-slate-200 bg-slate-50/70 p-2.5"
              >
                <input
                  type="text"
                  maxLength={1}
                  value={opt.digit}
                  onChange={(e) =>
                    updateIvrOption(idx, { digit: e.target.value.slice(0, 1) })
                  }
                  className="col-span-2 sm:col-span-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-center font-mono text-xs font-bold text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <input
                  type="text"
                  value={opt.label}
                  onChange={(e) => updateIvrOption(idx, { label: e.target.value })}
                  placeholder="Option label"
                  className="col-span-10 sm:col-span-5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <select
                  value={opt.action}
                  onChange={(e) =>
                    updateIvrOption(idx, {
                      action: e.target.value as IvrActionType,
                    })
                  }
                  className="col-span-10 sm:col-span-5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                >
                  <option value="check_bill">Check Customer Bill &amp; Expiry</option>
                  <option value="tech_support">Technical Support / ONU Diagnostic</option>
                  <option value="new_connection">New Connection &amp; Fiber Packages</option>
                  <option value="send_bkash_wa">Speak &amp; Send bKash/Nagad WhatsApp Info</option>
                  <option value="transfer_operator">Transfer to Default Agent Ext</option>
                  <option value="transfer_sales">Transfer to Sales Ext</option>
                  <option value="transfer_tech">Transfer to Tech / NOC Ext</option>
                  <option value="transfer_billing">Transfer to Billing Ext</option>
                </select>
                <div className="col-span-2 sm:col-span-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => removeIvrOption(idx)}
                    className="rounded p-1.5 text-slate-400 hover:bg-white hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 6: Auto POP / OLT Outage Detector & Proactive Low-Signal Care */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <Radar className="h-4 w-4 text-amber-600" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Auto POP / OLT Outage Detector &amp; Proactive Low-Signal Care
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Detects zone-wide fiber cuts AND individually monitors weak ONU optical power / single-customer LOS after SmartISP syncs.
              </p>
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={outageDetEnabled}
              onChange={(e) => setOutageDetEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Enable Auto Detection
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Minimum Offline Users in Zone
            </label>
            <input
              type="number"
              min={2}
              max={100}
              value={outageDetMinCount}
              onChange={(e) => setOutageDetMinCount(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Minimum Offline Percentage (%)
            </label>
            <input
              type="number"
              min={10}
              max={100}
              value={outageDetMinPct}
              onChange={(e) => setOutageDetMinPct(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Alert Cooldown per Zone (minutes)
            </label>
            <input
              type="number"
              min={5}
              max={1440}
              value={outageDetCooldownMin}
              onChange={(e) => setOutageDetCooldownMin(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap gap-6 pt-1">
          <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={outageDetAutoNotice}
              onChange={(e) => setOutageDetAutoNotice(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Auto-enable Outage Notice for that zone when fiber cut is detected
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={outageDetAutoWa}
              onChange={(e) => setOutageDetAutoWa(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Auto-broadcast WhatsApp Outage Alert to affected zone customers
          </label>
        </div>

        <div className="border-t border-slate-200 pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={proactiveLowSignalEnabled}
                onChange={(e) => setProactiveLowSignalEnabled(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Enable Proactive Low-Signal &amp; Individual LOS Care (24h deduped)
            </label>
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-slate-600">
                Weak RX Threshold (dBm):
              </label>
              <input
                type="number"
                min={-40}
                max={-18}
                step={0.5}
                value={lowSignalThresholdDbm}
                onChange={(e) => setLowSignalThresholdDbm(e.target.value)}
                className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer pl-6">
            <input
              type="checkbox"
              checked={autoMessageLowSignal}
              onChange={(e) => setAutoMessageLowSignal(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Automatically notify customer via WhatsApp when weak optical signal / LOS is spotted (before customer calls)
          </label>
        </div>
      </section>
    </form>
  );
}
