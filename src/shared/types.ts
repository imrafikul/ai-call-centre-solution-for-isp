export type SipTransport = 'UDP' | 'TCP';
export type SipTransferMode = 'bridge' | 'refer';
export type LanguageMode = 'bilingual' | 'bn' | 'en';
export type AiEngineMode = 'auto' | 'direct_server' | 'gemini_live';
export type BargeInSensitivity = 'low' | 'medium' | 'high';
export type SipRegistrationState =
  | 'unconfigured'
  | 'registering'
  | 'registered'
  | 'failed'
  | 'stopped';

export type TrainerCategory =
  | 'general'
  | 'billing'
  | 'support'
  | 'sales'
  | 'policy';

export type TrainerSpeakingStyle =
  | 'polite_short'
  | 'warm_detailed'
  | 'direct_formal';

export interface AiTrainingItem {
  id: string;
  question: string;
  answer: string;
  category: TrainerCategory;
  enabled: boolean;
  updatedAt: string;
}

export interface AiTrainerProfile {
  businessName: string;
  agentPersona: string;
  speakingStyle: TrainerSpeakingStyle;
  fallbackInstruction: string;
  generalRules: string;
}

export interface OutageNoticeConfig {
  enabled: boolean;
  area: string;
  message: string;
  eta: string;
  updatedAt: string;
}

export interface DepartmentExtensionsConfig {
  sales: string;
  technical: string;
  billing: string;
}

export type IspSoftwareType =
  | 'smartisp'
  | 'radiusmanager'
  | 'isp_digital'
  | 'custom';

export type IspPanelAuthMode = 'web_login' | 'api_key';

export interface SmartIspConfig {
  enabled: boolean;
  softwareType: IspSoftwareType;
  authMode: IspPanelAuthMode;
  panelUrl: string;
  username: string;
  password: string;
  apiKeyHeader: string;
  loginPath: string;
  clientListPath: string;
  liveSearchPath: string;
  autoSyncIntervalHours: number;
  autoSyncIntervalMinutes?: number;
  liveLookupOnCall: boolean;
  autoRemindEnabled: boolean;
  autoRemindDaysBefore: number;
  autoRemindIncludeExpired: boolean;
  autoRemindAutoStart: boolean;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastCustomerCount: number;
  lastExpiredCount: number;
  lastSourcePath: string | null;
}

export type PublicSmartIspConfig = Omit<SmartIspConfig, 'password'> & {
  passwordSet: boolean;
};

export interface SmartIspCustomerRecord {
  id: string;
  name: string;
  username: string;
  phoneNumber: string;
  packageName?: string;
  billAmount?: string;
  dueAmount?: string;
  expiredDate: string;
  remainingDays?: number | null;
  status: 'active' | 'expired' | 'disabled' | 'unknown';
  onlineStatus?: 'online' | 'offline' | 'unknown';
  onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
  oltName?: string;
  onuMac?: string;
  ponPort?: string;
  onuDistance?: string;
  onuUpdatedAt?: string;
  uptime?: string;
  lastLogout?: string;
  ipAddress?: string;
  activeMac?: string;
  routerVendor?: string;
  nasServer?: string;
  dataUsed?: string;
  zone?: string;
  syncedAt: string;
}

export interface SmartIspSyncSummary {
  enabled: boolean;
  panelUrl: string;
  customerCount: number;
  expiredCount: number;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastSourcePath: string | null;
}

export interface MessagingConfig {
  whatsappAutoAfterCall: boolean;
  smsAutoAfterCall: boolean;
  whatsappAiBotEnabled: boolean;
  reminderFunnelEnabled: boolean;
  reminderWaDaysBefore: number;
  reminderSmsDaysBefore: number;
  whatsappWebhookUrl: string;
  whatsappWebhookSecret: string;
  smsGatewayUrl: string;
  smsGatewaySecret: string;
  smsGatewayMethod: 'POST' | 'GET';
  bkashMerchantNumber: string;
  nagadNumber: string;
  paymentMessageTemplate: string;
  ticketMessageTemplate: string;
  csatFollowUpEnabled?: boolean;
  csatDelayMinutes?: number;
  csatOnCallEndEnabled?: boolean;
  webchatEnabled?: boolean;
  webchatTitle?: string;
  webchatWelcomeMessage?: string;
  messengerEnabled?: boolean;
  messengerAiBotEnabled?: boolean;
  messengerPageId?: string;
  messengerPageName?: string;
  messengerVerifyToken?: string;
  messengerPageAccessToken?: string;
  messengerAppSecret?: string;
}

export type PublicMessagingConfig = Omit<
  MessagingConfig,
  | 'whatsappWebhookSecret'
  | 'smsGatewaySecret'
  | 'messengerPageAccessToken'
  | 'messengerAppSecret'
> & {
  whatsappWebhookSecretSet: boolean;
  smsGatewaySecretSet: boolean;
  messengerPageAccessTokenSet: boolean;
  messengerAppSecretSet: boolean;
};

export interface MikrotikConfig {
  enabled: boolean;
  host: string;
  username: string;
  password: string;
  verifyTls: boolean;
  allowAiControl?: boolean;
  autoReconnectOnPayment?: boolean;
  autoImportEnabled?: boolean;
  autoImportIntervalMinutes?: number;
  autoSyncEditsFromRouter?: boolean;
  importProfilesAsPackages?: boolean;
  lastAutoImportAt?: string | null;
  lastAutoImportSummary?: string | null;
}

export type PublicMikrotikConfig = Omit<MikrotikConfig, 'password'> & {
  passwordSet: boolean;
};

export type OltVendor =
  | 'huawei'
  | 'zte'
  | 'bdcom'
  | 'vsol'
  | 'cdata'
  | 'custom_api';

export interface OltConfig {
  enabled: boolean;
  vendor: OltVendor;
  apiUrl: string;
  apiKey: string;
  rxWarnDbm: number;
  rxCriticalDbm: number;
}

export type PublicOltConfig = Omit<OltConfig, 'apiKey'> & {
  apiKeySet: boolean;
};

export type FiberDiagnosisCode =
  | 'healthy_online'
  | 'fiber_cut_los'
  | 'onu_power_off'
  | 'weak_signal'
  | 'pppoe_or_router_issue'
  | 'billing_expired'
  | 'unknown';

export interface InventoryItem {
  id: string;
  name: string;
  unit: string;
  quantity: number;
  minAlert: number;
  updatedAt: string;
}

export interface TicketMaterialUsage {
  itemId: string;
  name: string;
  unit: string;
  quantity: number;
}

export interface OutageDetectorConfig {
  enabled: boolean;
  minOfflineCount: number;
  minOfflinePercent: number;
  autoEnableOutageNotice: boolean;
  autoBroadcastWhatsApp: boolean;
  cooldownMinutes: number;
  proactiveLowSignalEnabled?: boolean;
  lowSignalThresholdDbm?: number;
  autoMessageLowSignal?: boolean;
  lastScanAt?: string | null;
  lastDetectedZone?: string | null;
  lastDetectedAt?: string | null;
}

export type IvrActionType =
  | 'check_bill'
  | 'tech_support'
  | 'new_connection'
  | 'send_bkash_wa'
  | 'transfer_sales'
  | 'transfer_tech'
  | 'transfer_billing'
  | 'transfer_operator';

export interface IvrMenuOption {
  digit: string;
  label: string;
  action: IvrActionType;
}

export interface IvrMenuConfig {
  enabled: boolean;
  holdMusicEnabled: boolean;
  greetingBn: string;
  greetingEn: string;
  options: IvrMenuOption[];
}

export type PaymentProvider = 'bkash' | 'nagad' | 'rocket' | 'manual';
export type PaymentVerifyStatus =
  | 'pending'
  | 'verified'
  | 'reconnected'
  | 'rejected';

export type PaymentGatewayProvider =
  | 'none'
  | 'bkash_tokenized'
  | 'sslcommerz'
  | 'uddoktapay'
  | 'aamarpay'
  | 'custom_api';

export interface PaymentGatewayConfig {
  enabled: boolean;
  provider: PaymentGatewayProvider;
  sandbox: boolean;
  baseUrl?: string;
  storeId?: string;
  storePassword?: string;
  apiKey?: string;
  username?: string;
  password?: string;
  webhookSecret?: string;
  currency?: string;
  autoReconnectOnGatewayPay: boolean;
}

export type PublicPaymentGatewayConfig = Omit<
  PaymentGatewayConfig,
  'storePassword' | 'apiKey' | 'password' | 'webhookSecret'
> & {
  storePasswordSet: boolean;
  apiKeySet: boolean;
  passwordSet: boolean;
  webhookSecretSet: boolean;
};

export interface PaymentGatewayCheckoutSession {
  id: string;
  provider: PaymentGatewayProvider;
  subscriberId?: string;
  invoiceId?: string;
  invoiceNo?: string;
  username: string;
  customerName: string;
  customerPhone: string;
  amount: number;
  currency: string;
  status: 'created' | 'redirected' | 'paid' | 'failed' | 'cancelled';
  gatewayPaymentId?: string;
  trxId?: string;
  paymentRecordId?: string;
  checkoutUrl?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
  paidAt?: string;
}

export interface PaymentTransactionRecord {
  id: string;
  provider: PaymentProvider;
  trxId: string;
  amount: number | null;
  senderPhone?: string;
  rawSms?: string;
  rawText?: string;
  source: 'sms_webhook' | 'whatsapp' | 'voice' | 'manual' | 'gateway_api';
  customerName?: string;
  username?: string;
  customerPhone?: string;
  status: PaymentVerifyStatus;
  matchedSmsId?: string;
  matchedSmsAt?: string;
  matchedCustomerAt?: string;
  verifiedAt?: string;
  reconnectedAt?: string;
  reconnectMethod?: 'mikrotik' | 'smartisp' | 'manual';
  mikrotikMessage?: string;
  note?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface PaymentSmsInboxRecord {
  id: string;
  provider: PaymentProvider;
  trxId: string;
  amount: number;
  senderPhone?: string;
  rawText: string;
  receivedAt: string;
  matchedPaymentId?: string;
}

export type InboxChannel = 'whatsapp' | 'webchat' | 'messenger';

export interface WhatsAppInboxMessage {
  id: string;
  channel?: InboxChannel;
  direction: 'in' | 'out';
  sender: 'customer' | 'ai' | 'staff';
  text: string;
  mediaDataUrl?: string;
  mediaType?: 'image' | 'document';
  trxIdDetected?: string;
  timestamp: string;
}

export interface WhatsAppChatThread {
  threadId: string;
  channel?: InboxChannel;
  externalId?: string;
  customerName: string;
  phoneNumber: string;
  username?: string;
  aiPaused: boolean;
  aiPausedAt?: string;
  unreadCount: number;
  lastMessageAt: string;
  lastMessagePreview: string;
  messages: WhatsAppInboxMessage[];
}

export interface PublicWebChatInfo {
  uid: string;
  enabled: boolean;
  businessName: string;
  title: string;
  welcomeMessage: string;
  coverageAreas: string[];
  ispPackages: IspPackageItem[];
}

export interface PublicBookingPageData {
  uid: string;
  businessName: string;
  coverageAreas: string[];
  ispPackages: IspPackageItem[];
  bkashMerchantNumber?: string;
  nagadNumber?: string;
}

export interface PublicPortalCustomerSummary {
  name: string;
  username: string;
  phoneNumber: string;
  packageName?: string;
  billAmount?: string;
  dueAmount?: string;
  expiredDate: string;
  remainingDays?: number | null;
  status: 'active' | 'expired' | 'disabled' | 'unknown';
  onlineStatus?: 'online' | 'offline' | 'unknown';
  onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
  uptime?: string;
  zone?: string;
}

export interface PublicPortalDashboardData {
  uid: string;
  businessName: string;
  portalToken: string;
  bkashMerchantNumber?: string;
  nagadNumber?: string;
  paymentGateway?: {
    enabled: boolean;
    provider: PaymentGatewayProvider;
    label: string;
  };
  outageNotice?: OutageNoticeConfig;
  ispPackages: IspPackageItem[];
  coverageAreas: string[];
  customer: PublicPortalCustomerSummary;
  payments: PaymentTransactionRecord[];
  invoices?: BillingInvoice[];
  tickets: ComplaintRecord[];
}

export interface TechPortalJobData {
  uid: string;
  businessName: string;
  zone: string;
  technicianName: string;
  otpRequired?: boolean;
  inventory?: InventoryItem[];
  tickets: ComplaintRecord[];
}

export interface ZoneRouteRule {
  id: string;
  zone: string;
  technicianName: string;
  phoneNumber: string;
  transferExtension: string;
  telegramChatId: string;
}

export interface IspPackageItem {
  id: string;
  name: string;
  speedMbps: string;
  monthlyPrice: string;
  setupFee?: string;
  features?: string;
  active: boolean;
}

export type CustomerMessageChannel = 'whatsapp' | 'sms';

export type WhatsAppConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'qr'
  | 'connected'
  | 'error';

export interface WhatsAppSessionSnapshot {
  state: WhatsAppConnectionState;
  qrDataUrl: string | null;
  phoneNumber: string | null;
  pushName: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface CustomerMessageLog {
  id: string;
  callId?: string;
  channel: CustomerMessageChannel | InboxChannel;
  customerName: string;
  phoneNumber: string;
  username?: string;
  text: string;
  status: 'sent' | 'queued' | 'failed';
  gatewayUsed?:
    | 'whatsapp_qr'
    | 'webhook'
    | 'sms_gateway'
    | 'manual_link'
    | 'webchat'
    | 'messenger_graph';
  error?: string;
  waUrl: string;
  smsUrl: string;
  createdAt: string;
  sentAt?: string;
}

export interface AgentConfig {
  sipDomain: string;
  sipPort: number;
  sipUsername: string;
  sipAuthUser: string;
  sipPassword: string;
  sipTransport: SipTransport;
  publicIp: string;
  rtpPortRangeStart: number;
  rtpPortRangeEnd: number;
  keepAliveIntervalSec: number;
  registerExpiresSec: number;
  voiceName: string;
  languageMode: LanguageMode;
  aiEngineMode?: AiEngineMode;
  transferExtension: string;
  transferMode: SipTransferMode;
  departmentExtensions: DepartmentExtensionsConfig;
  systemPrompt: string;
  trainerProfile: AiTrainerProfile;
  trainingItems: AiTrainingItem[];
  bargeInSensitivity: BargeInSensitivity;
  tokenSaverEnabled: boolean;
  silenceHangupSec: number;
  voicemailAutoCut: boolean;
  recordingRetentionDays: number;
  autoRegister: boolean;
  receiveIncomingCalls: boolean;
  autoCallbackEnabled: boolean;
  telegramEnabled: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  dailySummaryTelegramEnabled: boolean;
  outageNotice: OutageNoticeConfig;
  outageDetector: OutageDetectorConfig;
  dndNumbers: string[];
  billingWebhookSecret: string;
  smartIsp: SmartIspConfig;
  messaging: MessagingConfig;
  mikrotik: MikrotikConfig;
  mikrotikRouters?: MikrotikRouterProfile[];
  olt?: OltConfig;
  paymentGateway?: PaymentGatewayConfig;
  techOtpRequired?: boolean;
  zoneRoutes: ZoneRouteRule[];
  ispPackages: IspPackageItem[];
  coverageAreas: string[];
  ivrMenu?: IvrMenuConfig;
}

export type PublicAgentConfig = Omit<
  AgentConfig,
  | 'sipPassword'
  | 'telegramBotToken'
  | 'smartIsp'
  | 'messaging'
  | 'mikrotik'
  | 'mikrotikRouters'
  | 'olt'
  | 'paymentGateway'
> & {
  sipPasswordSet: boolean;
  telegramBotTokenSet: boolean;
  geminiApiKeyConfigured: boolean;
  smartIsp: PublicSmartIspConfig;
  messaging: PublicMessagingConfig;
  mikrotik: PublicMikrotikConfig;
  mikrotikRouters?: PublicMikrotikRouterProfile[];
  olt?: PublicOltConfig;
  paymentGateway?: PublicPaymentGatewayConfig;
};

export type TicketStatus = 'open' | 'in_progress' | 'resolved';

export interface ComplaintRecord {
  id: string;
  callId: string;
  callerNumber: string;
  customerName?: string;
  phoneNumber?: string;
  address?: string;
  category: string;
  severity: 'low' | 'medium' | 'high' | 'urgent';
  summary: string;
  status?: TicketStatus;
  resolvedAt?: string;
  followUpCalledAt?: string;
  assignedTechnician?: string;
  assignedTechnicianPhone?: string;
  csatPromptSentAt?: string;
  csatScore?: number;
  csatComment?: string;
  csatRespondedAt?: string;
  reopenedAt?: string;
  reopenedCount?: number;
  resolutionNote?: string;
  resolutionPhotoDataUrl?: string;
  resolvedBy?: string;
  completionOtp?: string;
  otpVerified?: boolean;
  materialsUsed?: TicketMaterialUsage[];
  telegramSent: boolean;
  telegramError?: string;
  createdAt: string;
}

export type CallOutcomeTag =
  | 'will_pay'
  | 'already_paid'
  | 'dnd'
  | 'callback_requested'
  | 'billing_dispute'
  | 'wrong_number'
  | 'voicemail_cut'
  | 'new_lead'
  | 'complaint'
  | 'resolved'
  | 'left_review'
  | 'other';

export type CallSentiment = 'positive' | 'neutral' | 'angry';

export interface ActiveCallState {
  callId: string;
  mode: 'sip' | 'browser-test';
  callerUri: string;
  callerNumber: string;
  matchedCustomerName?: string;
  matchedCustomerUsername?: string;
  matchedCustomerDue?: string;
  matchedCustomerOnlineStatus?: 'online' | 'offline' | 'unknown';
  matchedCustomerOnuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  matchedCustomerOnuPower?: string;
  matchedCustomerPonPort?: string;
  matchedCustomerOnuDistance?: string;
  matchedCustomerOltName?: string;
  matchedCustomerOnuMac?: string;
  codec: 'PCMU' | 'PCMA' | 'PCM16';
  startedAt: string;
  status: 'ringing' | 'active' | 'transferring' | 'bridged' | 'ended';
  remoteRtpEndpoint: string;
  natMappedAddress: string;
  bargeInCount: number;
  aiSpeaking: boolean;
  callerSpeaking: boolean;
  transferredTo?: string;
  activeEngine?: 'gemini_live' | 'direct_server';
  humanTakeover?: boolean;
  humanMonitorCount?: number;
  lastDtmfDigit?: string;
}

export interface TranscriptEntry {
  id: string;
  callId: string;
  speaker: 'caller' | 'agent' | 'system';
  text: string;
  timestamp: string;
}

export interface CallHistoryRecord {
  id: string;
  callId: string;
  mode: 'sip' | 'browser-test';
  direction?: 'inbound' | 'outbound';
  callerNumber: string;
  startedAt: string;
  endedAt: string;
  durationSec: number;
  codec: string;
  status: 'completed' | 'transferred' | 'failed' | 'missed';
  transferredTo?: string;
  bargeInCount: number;
  outcomeTag?: CallOutcomeTag;
  sentiment?: CallSentiment;
  silenceSavedPct?: number;
  hasRecording?: boolean;
  recordingId?: string;
  csatPromptSentAt?: string;
  csatScore?: number;
  csatComment?: string;
  csatRespondedAt?: string;
  complaints?: ComplaintRecord[];
  transcript: TranscriptEntry[];
}

export interface LogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: 'SIP' | 'RTP' | 'NAT' | 'GEMINI' | 'SYSTEM';
  message: string;
}

export interface AgentStatusSnapshot {
  sipState: SipRegistrationState;
  sipStatusMessage: string;
  natExternalAddress: string | null;
  localBindAddress: string | null;
  lastRegisterAt: string | null;
  lastKeepAliveAt: string | null;
  activeCall: ActiveCallState | null;
  transcript: TranscriptEntry[];
  recentLogs: LogEntry[];
  callHistory: CallHistoryRecord[];
  campaign: CampaignState;
  tickets: ComplaintRecord[];
  outageNotice: OutageNoticeConfig;
  dndNumbers: string[];
  receiveIncomingCalls: boolean;
  smartIspSync?: SmartIspSyncSummary;
  messages?: CustomerMessageLog[];
  whatsappSession?: WhatsAppSessionSnapshot;
  whatsappInbox?: WhatsAppChatThread[];
  payments?: PaymentTransactionRecord[];
  paymentSmsInbox?: PaymentSmsInboxRecord[];
  broadcast?: BroadcastState;
  inventory?: InventoryItem[];
  availableVoices: Array<{
    id: string;
    name: string;
    tone: string;
  }>;
}

export type BroadcastChannel = 'whatsapp' | 'messenger' | 'sms';
export type BroadcastAudience =
  | 'all'
  | 'active'
  | 'expired'
  | 'expiring_soon'
  | 'zone';

export interface BroadcastState {
  status: 'idle' | 'running' | 'completed' | 'stopped';
  channel: BroadcastChannel;
  audience: BroadcastAudience;
  zone: string;
  template: string;
  delaySec: number;
  total: number;
  sent: number;
  failed: number;
  lastTarget?: string;
  lastError?: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export type CampaignContactStatus =
  | 'pending'
  | 'dialing'
  | 'ringing'
  | 'answered'
  | 'completed'
  | 'no_answer'
  | 'busy'
  | 'failed'
  | 'skipped';

export type CampaignMode =
  | 'billing_reminder'
  | 'package_upgrade'
  | 'winback'
  | 'feedback_survey'
  | 'left_exit_review';

export interface CampaignContact {
  id: string;
  name: string;
  username: string;
  phoneNumber: string;
  expiredDate: string;
  remainingDays?: number | null;
  source?: 'smartisp' | 'manual' | 'sheet' | 'billing_left' | 'paste';
  billAmount?: string;
  zone?: string;
  notes?: string;
  status: CampaignContactStatus;
  attempts: number;
  lastResult?: string;
  outcomeTag?: CallOutcomeTag;
  promiseDate?: string;
  leftReason?: string;
  reviewScore?: number;
  reviewFeedback?: string;
  reconnectInterest?: 'yes' | 'maybe' | 'no';
  telegramReviewSent?: boolean;
  telegramReviewError?: string;
  nextRetryAt?: string | null;
  lastCalledAt?: string;
  durationSec?: number;
  lastCallId?: string;
  hasRecording?: boolean;
}

export interface CampaignSchedule {
  enabled: boolean;
  startTime: string;
  endTime: string;
  timezone: string;
  daysOfWeek: number[];
  holidays: string[];
  autoStartOnUpload: boolean;
}

export interface CampaignState {
  id: string;
  name: string;
  campaignMode: CampaignMode;
  status: 'idle' | 'running' | 'scheduled_hold' | 'paused' | 'completed';
  delayBetweenCallsSec: number;
  ringTimeoutSec: number;
  maxRetries: number;
  retryDelayMin: number;
  reminderTemplate: string;
  schedule: CampaignSchedule;
  googleSheetUrl?: string | null;
  lastSheetSyncAt?: string | null;
  uploadedSheetName?: string | null;
  uploadedAt?: string | null;
  holdReason?: string | null;
  currentContactId: string | null;
  contacts: CampaignContact[];
  updatedAt: string;
}

export interface OutboundCallContext {
  campaignId: string;
  contactId: string;
  campaignMode?: CampaignMode;
  isFollowUp?: boolean;
  followUpContext?: string;
  manualTopic?: string;
  name: string;
  username: string;
  phoneNumber: string;
  expiredDate: string;
  remainingDays?: number | null;
  billAmount?: string;
  zone?: string;
  reminderTemplate: string;
}

export interface InboundCallerProfile {
  name: string;
  username: string;
  phoneNumber: string;
  expiredDate: string;
  billAmount?: string;
  dueAmount?: string;
  packageName?: string;
  remainingDays?: number | null;
  status: string;
  onlineStatus?: 'online' | 'offline' | 'unknown';
  onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
  oltName?: string;
  onuMac?: string;
  ponPort?: string;
  onuDistance?: string;
  onuUpdatedAt?: string;
  uptime?: string;
  lastLogout?: string;
  ipAddress?: string;
  zone?: string;
  routerBrand?: string;
  lastResult?: string;
  source?: 'campaign' | 'smartisp';
}

export interface RecordingStorageStats {
  count: number;
  totalBytes: number;
  retentionDays: number;
  oldestAt: string | null;
  newestAt: string | null;
}

export type ServerWsEvent =
  | { type: 'snapshot'; payload: AgentStatusSnapshot }
  | {
      type: 'sip:status';
      payload: {
        sipState: SipRegistrationState;
        sipStatusMessage: string;
        natExternalAddress: string | null;
        localBindAddress: string | null;
        lastRegisterAt: string | null;
        lastKeepAliveAt: string | null;
      };
    }
  | { type: 'call:update'; payload: ActiveCallState | null }
  | { type: 'transcript:append'; payload: TranscriptEntry }
  | { type: 'log:append'; payload: LogEntry }
  | { type: 'history:append'; payload: CallHistoryRecord }
  | { type: 'complaint:logged'; payload: ComplaintRecord }
  | { type: 'tickets:update'; payload: ComplaintRecord[] }
  | { type: 'outage:update'; payload: OutageNoticeConfig }
  | { type: 'dnd:update'; payload: string[] }
  | { type: 'smartisp:update'; payload: SmartIspSyncSummary }
  | { type: 'messages:update'; payload: CustomerMessageLog[] }
  | { type: 'whatsapp:update'; payload: WhatsAppSessionSnapshot }
  | { type: 'whatsapp_inbox:update'; payload: WhatsAppChatThread[] }
  | { type: 'payments:update'; payload: PaymentTransactionRecord[] }
  | { type: 'payment_sms:update'; payload: PaymentSmsInboxRecord[] }
  | { type: 'incomingCalls:update'; payload: boolean }
  | { type: 'campaign:update'; payload: CampaignState }
  | { type: 'broadcast:update'; payload: BroadcastState }
  | { type: 'inventory:update'; payload: InventoryItem[] }
  | { type: 'billing:update'; payload: { updatedAt: string } }
  | { type: 'call:audio'; payload: { audio16k: string; source: 'caller' | 'agent' } }
  | { type: 'test:audio'; payload: { audio: string } }
  | { type: 'test:interrupted' }
  | { type: 'test:error'; payload: { message: string } };

export interface DataVaultStatus {
  dataDir: string;
  backupDir: string;
  userCount: number;
  tenantCount: number;
  snapshotCount: number;
  latestBackupAt: string | null;
  latestBackupName: string | null;
  cloudSyncConfigured: boolean;
  lastCloudSyncAt: string | null;
  lastCloudSyncError: string | null;
  backups: Array<{
    name: string;
    createdAt: string;
    sizeBytes: number;
    userCount: number;
  }>;
}

export type AccountPlan = 'trial' | 'licensed' | 'expired';
export type AccountRole = 'user' | 'admin' | 'reseller';

export interface UserAccount {
  uid: string;
  username: string;
  email: string;
  displayName: string;
  phoneNumber: string;
  photoURL: string;
  role: AccountRole;
  managedByUid?: string;
  assignedZone?: string;
  plan: AccountPlan;
  trialStartedAt: string;
  trialEndsAt: string;
  licenseExpiresAt: string;
  activeLicenseKey: string;
  allowPersonalApi: boolean;
  personalApiEnabled: boolean;
  personalApiLabel: string;
  createdAt: string;
  updatedAt: string;
}

export interface LicenseKeyRecord {
  code: string;
  planName: string;
  durationDays: number;
  grantsPersonalApi: boolean;
  status: 'active' | 'redeemed' | 'revoked';
  createdBy: string;
  redeemedByUid: string;
  redeemedByEmail: string;
  redeemedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeyPoolItemStatus {
  id: string;
  label: string;
  maskedPreview: string;
  enabled: boolean;
  status: 'healthy' | 'cooldown' | 'disabled';
  cooldownUntil: string | null;
  lastError: string | null;
  lastFailureCategory?: 'quota' | 'auth' | 'transient' | null;
  failingSince?: string | null;
  autoRemoveAt?: string | null;
  successCount: number;
  failureCount: number;
  lastUsedAt: string | null;
  addedAt: string;
}

export interface PersonalApiServerStatus {
  hasPersonalSecret: boolean;
  webhookUrl: string;
  usePersonalApi: boolean;
  keys?: ApiKeyPoolItemStatus[];
  activeKeyCount?: number;
  healthyKeyCount?: number;
  envKeyCount?: number;
  sharedActiveKeyCount?: number;
  sharedHealthyKeyCount?: number;
}

export interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  appliedActions?: string[];
  engineUsed?: 'gemini' | 'direct_server';
  timestamp: string;
}

// ==========================================
// Complete Standalone ISP Billing Software
// ==========================================

export type BillingSubscriberStatus = 'active' | 'expired' | 'suspended' | 'left';
export type BillingConnectionType = 'pppoe' | 'static' | 'hotspot';
export type BillingCycleMode = 'monthly_fixed' | 'rolling_30d';
export type BillingInvoiceStatus = 'unpaid' | 'partial' | 'paid' | 'void';
export type BillingPaymentMethod =
  | 'cash'
  | 'bkash'
  | 'nagad'
  | 'rocket'
  | 'bank'
  | 'reseller_wallet'
  | 'advance';
export type BillingExpenseCategory =
  | 'bandwidth'
  | 'salary'
  | 'pop_rent'
  | 'electricity'
  | 'fiber_hardware'
  | 'marketing'
  | 'maintenance'
  | 'other';

export interface BillingPackage {
  id: string;
  name: string;
  speedMbps: string;
  monthlyPrice: number;
  resellerPrice: number;
  setupFee: number;
  mikrotikProfile: string;
  graceDays: number;
  vatPercent: number;
  features?: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BillingSubscriber {
  id: string;
  customerCode: string;
  name: string;
  username: string;
  pppoePassword?: string;
  connectionType: BillingConnectionType;
  packageId?: string;
  packageName: string;
  monthlyFee: number;
  discount: number;
  setupFee: number;
  phoneNumber: string;
  altPhone?: string;
  nid?: string;
  address?: string;
  zone: string;
  popName?: string;
  ipAddress?: string;
  macAddress?: string;
  routerBrand?: string;
  onuSerial?: string;
  oltPort?: string;
  billingCycle: BillingCycleMode;
  billingDay: number;
  expiryDate: string;
  status: BillingSubscriberStatus;
  dueAmount: number;
  advanceBalance: number;
  referredBySubscriberId?: string;
  referredByUsername?: string;
  referralBonusAwarded?: boolean;
  referralBonusAmount?: number;
  assignedResellerUid?: string;
  assignedResellerName?: string;
  routerId?: string;
  mikrotikProfile?: string;
  onlineStatus?: 'online' | 'offline' | 'unknown';
  uptime?: string;
  lastPaidAt?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BillingInvoice {
  id: string;
  invoiceNo: string;
  subscriberId: string;
  customerCode: string;
  customerName: string;
  username: string;
  phoneNumber: string;
  zone: string;
  packageName: string;
  billingMonth: string;
  packageFee: number;
  previousDue: number;
  discount: number;
  vatAmount: number;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  status: BillingInvoiceStatus;
  dueDate: string;
  paidAt?: string;
  paymentMethod?: BillingPaymentMethod;
  collectorName?: string;
  trxId?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BillingLedgerEntry {
  id: string;
  kind: 'income' | 'expense';
  category: string;
  title: string;
  amount: number;
  method: 'cash' | 'bkash' | 'nagad' | 'rocket' | 'bank';
  date: string;
  referenceNo?: string;
  subscriberId?: string;
  invoiceId?: string;
  recordedBy: string;
  notes?: string;
  createdAt: string;
}

export interface ResellerWalletConfig {
  resellerUid: string;
  resellerName: string;
  resellerUsername: string;
  assignedZone: string;
  balance: number;
  creditLimit: number;
  commissionPercent: number;
  wholesaleMode: 'percent' | 'package_price';
  totalRecharged: number;
  totalSpent: number;
  updatedAt: string;
}

export interface ResellerWalletTransaction {
  id: string;
  resellerUid: string;
  resellerName: string;
  type: 'topup' | 'deduct' | 'renew_charge' | 'refund';
  amount: number;
  balanceAfter: number;
  description: string;
  subscriberUsername?: string;
  invoiceNo?: string;
  performedBy: string;
  createdAt: string;
}

export interface BillingSettings {
  companyName: string;
  companyAddress: string;
  companyPhone: string;
  invoicePrefix: string;
  defaultBillingCycle: BillingCycleMode;
  defaultBillingDay: number;
  defaultGraceDays: number;
  autoGenerateMonthlyBills: boolean;
  autoApplyAdvanceBalance: boolean;
  autoSendInvoiceWhatsApp: boolean;
  autoSendInvoiceSms: boolean;
  autoSuspendExpired: boolean;
  expiredMikrotikProfile: string;
  autoReconnectOnInvoicePay: boolean;
  referralBonusAmount?: number;
  updatedAt: string;
}

export interface BillingOverviewStats {
  totalSubscribers: number;
  activeSubscribers: number;
  expiredSubscribers: number;
  suspendedSubscribers: number;
  leftSubscribers: number;
  onlinePppoeCount: number;
  monthlyRecurringRevenue: number;
  totalReceivableDue: number;
  totalAdvanceCredit: number;
  collectedToday: number;
  collectedThisMonth: number;
  expensesThisMonth: number;
  otherIncomeThisMonth: number;
  netProfitThisMonth: number;
  unpaidInvoicesCount: number;
  cashbookByMethod: {
    cash: number;
    bkash: number;
    nagad: number;
    rocket: number;
    bank: number;
  };
}

export interface MikrotikPppSecretSummary {
  id: string;
  name: string;
  password?: string;
  service: string;
  profile: string;
  callerId?: string;
  remoteAddress?: string;
  disabled: boolean;
  comment?: string;
  lastLoggedOut?: string;
  online?: boolean;
  activeIp?: string;
  activeUptime?: string;
  activeCallerId?: string;
}

export interface MikrotikPppProfileSummary {
  id: string;
  name: string;
  rateLimit?: string;
  localAddress?: string;
  remoteAddress?: string;
  onlyOne?: string;
  comment?: string;
}

export interface MikrotikActiveSessionSummary {
  id: string;
  name: string;
  service: string;
  callerId?: string;
  address?: string;
  uptime?: string;
}

export interface MikrotikIpPoolSummary {
  id: string;
  name: string;
  ranges: string;
}

export interface MikrotikRouterHealth {
  identity: string;
  version: string;
  boardName: string;
  architecture?: string;
  uptime?: string;
  cpuLoad: number;
  cpuCount: number;
  freeMemoryMb: number;
  totalMemoryMb: number;
  activePppCount: number;
  totalSecretsCount: number;
  profileCount: number;
  ipPools: MikrotikIpPoolSummary[];
}

export interface MikrotikTrafficSample {
  username: string;
  interfaceName: string;
  rxBitsPerSecond: number;
  txBitsPerSecond: number;
  rxPacketsPerSecond: number;
  txPacketsPerSecond: number;
  sampledAt: string;
}

export interface MikrotikLogEntry {
  id: string;
  time: string;
  topics: string;
  message: string;
}

export interface MikrotikRouterProfile {
  id: string;
  name: string;
  zone: string;
  enabled: boolean;
  host: string;
  username: string;
  password: string;
  verifyTls: boolean;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type PublicMikrotikRouterProfile = Omit<MikrotikRouterProfile, 'password'> & {
  passwordSet: boolean;
};

export interface MikrotikSimpleQueueSummary {
  id: string;
  name: string;
  target: string;
  maxLimit: string;
  burstLimit?: string;
  priority?: string;
  bytes?: string;
  disabled: boolean;
  comment?: string;
}

export interface SubscriberFiberDiagnosticResult {
  subscriberId: string;
  username: string;
  customerName: string;
  routerName?: string;
  mikrotikChecked: boolean;
  pppoeOnline: boolean;
  pppoeUptime?: string;
  pppoeIp?: string;
  pppoeCallerId?: string;
  routerBrand?: string;
  pppoeProfile?: string;
  pppoeDisabled?: boolean;
  mikrotikError?: string;
  oltChecked: boolean;
  onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  rxPowerDbm?: number;
  txPowerDbm?: number;
  ponPort?: string;
  onuId?: string;
  distanceMeters?: number;
  lastDownCause?: string;
  oltError?: string;
  diagnosisCode: FiberDiagnosisCode;
  diagnosisBn: string;
  diagnosisEn: string;
  checkedAt: string;
}

export interface CustomerPortalSelfDiagnosticResult {
  pppoeOnline: boolean;
  pppoeUptime?: string;
  pppoeDisabled?: boolean;
  onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  rxPowerDbm?: number;
  txPowerDbm?: number;
  diagnosisCode: FiberDiagnosisCode;
  diagnosisBn: string;
  diagnosisEn: string;
  canSelfReconnect: boolean;
  checkedAt: string;
}

export interface CollectorPortalLinkItem {
  ruleId: string;
  zone: string;
  collectorName: string;
  token: string;
  relativeUrl: string;
}

export interface CollectorPortalData {
  businessName: string;
  zone: string;
  collectorName: string;
  isAllZones: boolean;
  todayCollectedAmount: number;
  todayCollectedCount: number;
  pendingInvoiceCount: number;
  totalDueAmount: number;
  invoices: BillingInvoice[];
  recentCollections: BillingInvoice[];
  expiringSubscribers: BillingSubscriber[];
}

export interface BillingHandoverRecord {
  id: string;
  collectorName: string;
  zone: string;
  collectedAmount: number;
  commissionPercent: number;
  commissionAmount: number;
  netHandoverAmount: number;
  collectedDate: string;
  status: 'pending' | 'verified';
  notes?: string;
  submittedBy: string;
  verifiedBy?: string;
  verifiedAt?: string;
  createdAt: string;
}

export interface NetWatchTargetStatus {
  id: string;
  name: string;
  zone: string;
  host: string;
  port: number;
  kind: 'mikrotik' | 'olt';
  status: 'online' | 'offline' | 'unknown';
  latencyMs?: number;
  lastCheckedAt: string;
  lastTransitionAt?: string;
  lastError?: string;
}

export interface ChurnRiskSubscriberItem {
  subscriberId: string;
  name: string;
  username: string;
  phoneNumber: string;
  zone: string;
  packageName: string;
  monthlyFee: number;
  dueAmount: number;
  riskScore: number;
  riskLevel: 'high' | 'medium';
  reasons: string[];
  ticketCount: number;
  onuPower?: string;
  onlineStatus?: 'online' | 'offline' | 'unknown';
}

export interface ExitReviewReasonBucket {
  reason: string;
  count: number;
  percent: number;
}

export interface ExitReviewAnalyticsPayload {
  churnRisks: ChurnRiskSubscriberItem[];
  totalLeftReviewed: number;
  avgReviewScore: number | null;
  reconnectInterestedCount: number;
  reasonBreakdown: ExitReviewReasonBucket[];
  winbackCandidates: Array<{
    id: string;
    name: string;
    username: string;
    phoneNumber: string;
    zone?: string;
    leftReason?: string;
    reviewScore?: number;
    reconnectInterest?: 'yes' | 'maybe' | 'no';
    reviewFeedback?: string;
    lastCalledAt?: string;
  }>;
  generatedAt: string;
}


