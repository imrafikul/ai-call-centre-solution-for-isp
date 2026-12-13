import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { WebSocket } from 'ws';
import type {
  ActiveCallState,
  AgentConfig,
  AgentStatusSnapshot,
  CallHistoryRecord,
  CallOutcomeTag,
  CampaignContact,
  CampaignMode,
  CampaignSchedule,
  CampaignState,
  ComplaintRecord,
  CustomerMessageChannel,
  CustomerMessageLog,
  LogEntry,
  MikrotikConfig,
  OutageNoticeConfig,
  OutboundCallContext,
  PaymentProvider,
  PaymentSmsInboxRecord,
  PaymentTransactionRecord,
  PublicAgentConfig,
  PublicBookingPageData,
  RecordingStorageStats,
  ServerWsEvent,
  SipRegistrationState,
  SmartIspConfig,
  SmartIspCustomerRecord,
  SmartIspSyncSummary,
  TicketStatus,
  TranscriptEntry,
  WhatsAppChatThread,
  WhatsAppInboxMessage,
  WhatsAppSessionSnapshot,
  ZoneRouteRule,
} from '../shared/types.ts';
import {
  AVAILABLE_VOICES,
  appendCallHistory,
  clearCallHistoryFile,
  getTenantDir,
  loadCallHistory,
  loadConfig,
  loadSmartIspCustomers,
  loadTickets,
  sanitizeDndNumbers,
  sanitizeOutageNotice,
  sanitizeSmartIspConfig,
  saveConfig,
  saveSmartIspCustomers,
  saveTickets,
  toPublicConfig,
  updateTicketInList,
} from './config/store.ts';
import {
  clearSmartIspSession,
  liveVerifySmartIspCustomer,
  searchSmartIspCustomers,
  syncSmartIspCustomers,
  testSmartIspConnection,
} from './isp/smartIspClient.ts';
import {
  changeMikrotikPppoeProfile,
  checkMikrotikPppoeStatus,
  clearMikrotikMacLock,
  kickMikrotikPppoeSession,
  listMikrotikProfiles,
  sanitizeMikrotikConfig,
  setMikrotikSecretDisabled,
  testMikrotikConnection,
} from './isp/mikrotikClient.ts';
import {
  appendMessageToWhatsAppInbox,
  loadPaymentSmsInbox,
  loadPayments,
  loadWhatsAppInbox,
  normalizeTrxId,
  parseMobileBankingSms,
  savePaymentSmsInbox,
  savePayments,
  saveWhatsAppInbox,
} from './isp/paymentStore.ts';
import {
  clearCustomerMessagesFile,
  dispatchCustomerMessage,
  loadCustomerMessages,
  saveCustomerMessages,
} from './messaging/customerMessenger.ts';
import {
  getTenantWhatsAppSession,
  type IncomingWhatsAppMessage,
  type TenantWhatsAppSession,
} from './messaging/whatsappSession.ts';
import {
  extractQueryHintsFromText,
  generateWhatsAppAiReply,
} from './ai/WhatsAppAiResponder.ts';
import {
  base64ToPcm16,
  computeRmsEnergy,
  pcm16ToBase64,
} from './audio/codec.ts';
import { SipClient, type IncomingInviteContext } from './sip/SipClient.ts';
import { RtpSession } from './sip/RtpSession.ts';
import {
  GeminiLiveBridge,
  type BillingOutcomeDetails,
} from './ai/GeminiLiveBridge.ts';
import {
  resolveServerEnvGeminiKeys,
  type CandidateGeminiKey,
} from './ai/GeminiKeyPool.ts';
import { getDecryptedTenantKeyPool } from './config/tenantSecrets.ts';
import type { ServerUserAccountState } from './auth/authStore.ts';
import {
  sendTelegramComplaintAlert,
  sendTelegramDailySummary,
  sendTelegramPaymentAlert,
  sendTelegramPopOutageAlert,
  sendTelegramTestAlert,
  sendTelegramTicketReopenedAlert,
} from './notifications/telegram.ts';
import { syncTelegramTicketPoller } from './notifications/telegramPoller.ts';
import { detectMissedTelegramAlert } from './notifications/missedAlertDetector.ts';
import {
  CallAudioRecorder,
  buildTenantRecordingsZip,
  clearTenantRecordings,
  getRecordingStorageStats,
  pruneRecordingsOlderThanDays,
} from './audio/callRecorder.ts';
import {
  CAMPAIGN_MODE_TEMPLATES,
  loadCampaign,
  sanitizeCampaignMode,
  saveCampaign,
} from './campaign/campaignStore.ts';
import {
  buildHoldReasonMessage,
  getZonedClockParts,
  isWithinCallingWindow,
  sanitizeCampaignSchedule,
} from './campaign/scheduleHelper.ts';
import {
  normalizePhoneNumber,
  parseCampaignSpreadsheet,
} from './campaign/spreadsheet.ts';
import {
  buildDailySummaryMetrics,
  detectCallSentiment,
  exportCampaignContactsToCsv,
  fetchGoogleSheetCsvBuffer,
  isOperatorOrVoicemailSpeech,
  isPhoneInDndList,
  lookupCustomerByPhone,
  normalizeOutcomeTag,
  normalizePhoneKey,
} from './campaign/campaignTools.ts';
import {
  BST_TIMEZONE,
  formatBstTime,
  getBstDateKey,
} from '../shared/dateTime.ts';

export class VoiceAgentManager {
  private readonly tenantUid: string;
  private config: AgentConfig;
  private sipClient: SipClient;
  private activeCall: ActiveCallState | null = null;
  private rtpSession: RtpSession | null = null;
  private geminiBridge: GeminiLiveBridge | null = null;
  private browserTestClient: WebSocket | null = null;
  private activeTenant: ServerUserAccountState | null = null;

  private transcript: TranscriptEntry[] = [];
  private activeCallComplaints: ComplaintRecord[] = [];
  private tickets: ComplaintRecord[] = [];
  private recentLogs: LogEntry[] = [];
  private callHistory: CallHistoryRecord[] = [];
  private campaign: CampaignState;
  private dashboardClients = new Set<WebSocket>();

  private campaignLoopRunning = false;
  private campaignDelayTimer: NodeJS.Timeout | null = null;
  private campaignDelayResolve: (() => void) | null = null;
  private campaignScheduleTimer: NodeJS.Timeout | null = null;
  private lastDailySummaryDateISO: string | null = null;
  private lastRetentionCleanupMs = 0;
  private lastSmartIspAutoSyncAttemptMs = 0;
  private activeCallWaiters: Array<
    (result: {
      durationSec: number;
      recordingId?: string;
      hasRecording: boolean;
    }) => void
  > = [];
  private callRecorder: CallAudioRecorder | null = null;
  private activeOutboundCallId: string | null = null;
  private activeOutboundContactId: string | null = null;
  private activeOutboundOutcome: string | null = null;
  private activeOutboundOutcomeTag: CallOutcomeTag | null = null;
  private activeOutboundPromiseDate: string | null = null;
  private activeOutboundCallbackDelayMin: number | null = null;
  private activeOutboundDndRequested = false;
  private activeOutboundVoicemailCut = false;
  private activeCallDirection: 'inbound' | 'outbound' = 'inbound';
  private outboundWrapUpTimer: NodeJS.Timeout | null = null;
  private outboundMaxDurationTimer: NodeJS.Timeout | null = null;
  private outboundCloseDrainTimer: NodeJS.Timeout | null = null;

  private vadConsecutiveFrames = 0;
  private inboundAudioBatch: Int16Array[] = [];
  private inboundAudioSamples = 0;
  private audioStreamOpen = false;
  private lastSpeechFrameAt = 0;
  private noiseFloorRms = 180;
  private preRollFrames: Int16Array[] = [];
  private browserPreRollBase64: string | null = null;
  private totalInboundFrames = 0;
  private gatedSilenceFrames = 0;
  private lastCallerActivityAt = 0;
  private lastAiActivityAt = 0;
  private silenceWatchdogTimer: NodeJS.Timeout | null = null;
  private callerSpeechTimer: NodeJS.Timeout | null = null;
  private aiSpeechTimer: NodeJS.Timeout | null = null;

  private bridgeDialing = false;
  private pendingBridgeDialCallId: string | null = null;
  private pendingBridgeRtp: RtpSession | null = null;
  private bridgeLeg: {
    callId: string;
    targetExtension: string;
    rtpSession: RtpSession;
  } | null = null;

  private smartIspCustomers: SmartIspCustomerRecord[] = [];
  private smartIspSyncInFlight = false;
  private messages: CustomerMessageLog[] = [];
  private payments: PaymentTransactionRecord[] = [];
  private paymentSmsInbox: PaymentSmsInboxRecord[] = [];
  private whatsappInbox: WhatsAppChatThread[] = [];
  private lastPopAlertByZone = new Map<string, number>();
  private csatTimers = new Map<string, NodeJS.Timeout>();
  private whatsappSession: TenantWhatsAppSession;
  private autoCallbackInFlight = false;
  private processedWaMessageIds = new Set<string>();
  private lastReminderFunnelAttemptMs = 0;

  constructor(tenantUid: string) {
    this.tenantUid = tenantUid;
    this.config = loadConfig(this.tenantUid);
    this.callHistory = loadCallHistory(this.tenantUid);
    this.campaign = loadCampaign(this.tenantUid);
    this.tickets = loadTickets(this.tenantUid);
    this.smartIspCustomers = loadSmartIspCustomers(this.tenantUid);
    this.messages = loadCustomerMessages(this.tenantUid);
    this.payments = loadPayments(this.tenantUid);
    this.paymentSmsInbox = loadPaymentSmsInbox(this.tenantUid);
    this.whatsappInbox = loadWhatsAppInbox(this.tenantUid);
    this.whatsappSession = getTenantWhatsAppSession(this.tenantUid);
    this.whatsappSession.subscribe((snap) => {
      this.broadcast({ type: 'whatsapp:update', payload: snap });
    });
    this.whatsappSession.onIncomingMessage((msg) => {
      void this.handleIncomingWhatsAppMessage(msg);
    });

    this.sipClient = new SipClient(this.config, {
      onStatusChange: (sipState, sipStatusMessage, meta) => {
        this.broadcast({
          type: 'sip:status',
          payload: {
            sipState,
            sipStatusMessage,
            ...meta,
          },
        });
        if (sipState === 'registered') {
          if (this.campaign.status === 'scheduled_hold') {
            this.checkScheduledCampaignTick();
          } else if (
            this.campaign.status === 'idle' &&
            this.config.smartIsp?.enabled &&
            this.config.smartIsp.autoRemindEnabled &&
            this.config.smartIsp.autoRemindAutoStart &&
            this.countPendingOrRetryContacts() > 0 &&
            (!this.activeTenant || this.activeTenant.plan !== 'expired')
          ) {
            try {
              this.startCampaign();
            } catch {
              // ignore if blocked by schedule or transient state
            }
          }
        }
      },
      onIncomingCall: (invite) => this.handleIncomingSipInvite(invite),
      onCallAck: (callId, ackSdp) => {
        if (this.activeCall?.callId === callId) {
          this.log('SIP', 'info', `Received ACK for call ${callId}`);
          if (ackSdp && ackSdp.remotePort > 0 && this.rtpSession) {
            this.rtpSession.setRemoteEndpoint({
              remoteIp: ackSdp.remoteIp,
              remotePort: ackSdp.remotePort,
              codec: ackSdp.codec,
              payloadType: ackSdp.payloadType,
              telephoneEventPt: ackSdp.telephoneEventPt,
            });
            this.activeCall.remoteRtpEndpoint = `${ackSdp.remoteIp}:${ackSdp.remotePort}`;
            this.broadcastCallUpdate();
          }
        }
      },
      onCallEnded: (callId, reason) => {
        if (this.activeCall?.callId === callId) {
          const finalStatus = this.bridgeLeg ? 'transferred' : 'completed';
          this.endCurrentCall(finalStatus, reason);
        } else if (this.bridgeLeg?.callId === callId) {
          const targetExt = this.bridgeLeg.targetExtension;
          const customerCallId = this.activeCall?.callId;
          this.cleanupBridgeResources();
          if (customerCallId) {
            this.sipClient.hangupCall(customerCallId);
            this.endCurrentCall(
              'transferred',
              `Human agent (Ext ${targetExt}) ended bridged call (${reason})`
            );
          }
        }
      },
      onTransferResult: (callId, success, detail) => {
        this.log('SIP', success ? 'info' : 'warn', detail);
        if (this.activeCall?.callId === callId) {
          this.appendTranscript('system', detail);
          if (success) {
            this.endCurrentCall('transferred', detail);
          } else {
            this.activeCall.status = 'active';
            this.activeCall.transferredTo = undefined;
            this.broadcastCallUpdate();
            this.geminiBridge?.notifyTransferUnavailable(
              this.config.transferExtension || '101',
              detail
            );
          }
        }
      },
      onLog: (source, level, message) => {
        this.log(source, level, message);
      },
    });
  }

  async init(): Promise<void> {
    this.log('SYSTEM', 'info', 'AI SIP Voice Agent engine initialized');

    // Recover any campaign contact left mid-dial if server restarted during a call
    let recoveredInterrupted = false;
    const cleanedContacts = this.campaign.contacts.map((c) => {
      if (c.status === 'dialing' || c.status === 'ringing' || c.status === 'answered') {
        recoveredInterrupted = true;
        return {
          ...c,
          status: 'pending' as const,
          nextRetryAt: null,
          lastResult: c.lastResult || 'Recovered after server restart',
        };
      }
      return c;
    });
    if (recoveredInterrupted || this.campaign.status === 'running' || this.campaign.currentContactId) {
      this.campaign = saveCampaign(this.tenantUid, {
        ...this.campaign,
        status: this.campaign.status === 'running' ? 'idle' : this.campaign.status,
        currentContactId: null,
        contacts: cleanedContacts,
      });
    }

    this.startCampaignScheduler();
    this.syncTelegramPoller();
    if (this.config.autoRegister && this.config.sipDomain && this.config.sipUsername) {
      await this.sipClient.start(this.config);
    }
    if (this.whatsappSession.hasSavedCredentials()) {
      void this.whatsappSession.connect(false);
    }
    this.checkScheduledCampaignTick();
  }

  getPublicConfig(): PublicAgentConfig {
    return toPublicConfig(this.config);
  }

  getTrainerData() {
    return {
      trainerProfile: this.config.trainerProfile,
      trainingItems: this.config.trainingItems,
      ispPackages: this.config.ispPackages,
      coverageAreas: this.config.coverageAreas,
    };
  }

  updateTrainer(incoming: {
    trainerProfile?: Partial<AgentConfig['trainerProfile']>;
    trainingItems?: AgentConfig['trainingItems'];
    ispPackages?: AgentConfig['ispPackages'];
    coverageAreas?: AgentConfig['coverageAreas'];
  }) {
    this.config = saveConfig(
      this.tenantUid,
      {
        ...(incoming.trainerProfile
          ? {
              trainerProfile: {
                ...this.config.trainerProfile,
                ...incoming.trainerProfile,
              },
            }
          : {}),
        ...(Array.isArray(incoming.trainingItems)
          ? { trainingItems: incoming.trainingItems }
          : {}),
        ...(Array.isArray(incoming.ispPackages)
          ? { ispPackages: incoming.ispPackages }
          : {}),
        ...(Array.isArray(incoming.coverageAreas)
          ? { coverageAreas: incoming.coverageAreas }
          : {}),
      },
      this.config
    );
    const activeCount = this.config.trainingItems.filter((i) => i.enabled).length;
    this.log(
      'SYSTEM',
      'info',
      `AI Trainer updated (${activeCount}/${this.config.trainingItems.length} active Q&A rules, ${this.config.ispPackages.length} packages, ${this.config.coverageAreas.length} coverage areas)`
    );
    return {
      trainerProfile: this.config.trainerProfile,
      trainingItems: this.config.trainingItems,
      ispPackages: this.config.ispPackages,
      coverageAreas: this.config.coverageAreas,
    };
  }

  setActiveTenant(tenant: ServerUserAccountState): void {
    if (tenant.uid !== this.tenantUid) {
      return;
    }
    this.activeTenant = tenant;
  }

  private resolveTenantCredentials(): {
    keyPool: CandidateGeminiKey[];
    webhookUrl: string;
  } {
    const merged: CandidateGeminiKey[] = [];
    const seen = new Set<string>();
    const pushKeys = (items: CandidateGeminiKey[]) => {
      for (const item of items) {
        if (!seen.has(item.keyHash)) {
          seen.add(item.keyHash);
          merged.push(item);
        }
      }
    };

    let webhookUrl = '';

    if (
      this.activeTenant &&
      this.activeTenant.uid === this.tenantUid &&
      this.activeTenant.allowPersonalApi &&
      this.activeTenant.personalApiEnabled
    ) {
      const personalPool = getDecryptedTenantKeyPool(this.tenantUid, 'personal');
      if (personalPool.usePersonalApi) {
        pushKeys(personalPool.keys);
        webhookUrl = personalPool.webhookUrl || '';
      }
    }

    // Merge server env keys + platform shared pool keys for seamless unlimited failover
    const platformPool = getDecryptedTenantKeyPool('__platform__', 'platform');
    if (platformPool.usePersonalApi) {
      pushKeys(platformPool.keys);
    }
    pushKeys(resolveServerEnvGeminiKeys());

    if (!webhookUrl) {
      webhookUrl = platformPool.webhookUrl || '';
    }

    return {
      keyPool: merged,
      webhookUrl,
    };
  }

  async updateConfig(incoming: Partial<AgentConfig>): Promise<PublicAgentConfig> {
    const prevSipKey = `${this.config.sipDomain}:${this.config.sipPort}:${this.config.sipUsername}:${this.config.sipAuthUser}:${this.config.sipPassword}:${this.config.sipTransport}:${this.config.publicIp}:${this.config.keepAliveIntervalSec}:${this.config.registerExpiresSec}`;

    this.config = saveConfig(this.tenantUid, incoming, this.config);
    this.log('SYSTEM', 'info', 'Configuration saved for account');

    const nextSipKey = `${this.config.sipDomain}:${this.config.sipPort}:${this.config.sipUsername}:${this.config.sipAuthUser}:${this.config.sipPassword}:${this.config.sipTransport}:${this.config.publicIp}:${this.config.keepAliveIntervalSec}:${this.config.registerExpiresSec}`;

    this.sipClient.updateConfig(this.config);
    this.syncTelegramPoller();
    const currentSipState = this.sipClient.getStatusSnapshot().sipState;
    if (
      this.config.autoRegister &&
      this.config.sipDomain &&
      this.config.sipUsername &&
      (prevSipKey !== nextSipKey ||
        (currentSipState !== 'registered' && currentSipState !== 'registering'))
    ) {
      await this.sipClient.start(this.config);
    }

    return this.getPublicConfig();
  }

  async registerSip(): Promise<void> {
    this.log('SIP', 'info', 'Manual SIP registration triggered');
    await this.sipClient.start(this.config);
  }

  async stopSip(): Promise<void> {
    await this.sipClient.stop(true);
  }

  async testTelegramNotification(
    botTokenOverride?: string,
    chatIdOverride?: string
  ): Promise<void> {
    const token =
      botTokenOverride && botTokenOverride.trim().length > 0
        ? botTokenOverride.trim()
        : this.config.telegramBotToken;
    const chatId =
      chatIdOverride && chatIdOverride.trim().length > 0
        ? chatIdOverride.trim()
        : this.config.telegramChatId;

    await sendTelegramTestAlert(token, chatId);
    this.log('SYSTEM', 'info', `Telegram test alert sent to chat ${chatId}`);
  }

  getSmartIspSummary(): SmartIspSyncSummary {
    const s = this.config.smartIsp;
    return {
      enabled: Boolean(s?.enabled),
      panelUrl: s?.panelUrl || '',
      customerCount: this.smartIspCustomers.length || s?.lastCustomerCount || 0,
      expiredCount:
        this.smartIspCustomers.length > 0
          ? this.smartIspCustomers.filter(
              (c) =>
                c.status === 'expired' ||
                (typeof c.remainingDays === 'number' && c.remainingDays <= 0)
            ).length
          : s?.lastExpiredCount || 0,
      lastSyncAt: s?.lastSyncAt || null,
      lastSyncError: s?.lastSyncError || null,
      lastSourcePath: s?.lastSourcePath || null,
    };
  }

  updateSmartIspConfig(patch: Partial<SmartIspConfig>): PublicAgentConfig {
    const prev = this.config.smartIsp;
    const nextSmartIsp = sanitizeSmartIspConfig(patch, prev);
    if (
      prev.panelUrl !== nextSmartIsp.panelUrl ||
      prev.username !== nextSmartIsp.username ||
      prev.password !== nextSmartIsp.password ||
      prev.authMode !== nextSmartIsp.authMode
    ) {
      clearSmartIspSession(this.tenantUid);
    }
    this.config = saveConfig(
      this.tenantUid,
      { smartIsp: nextSmartIsp },
      this.config
    );
    this.lastSmartIspAutoSyncAttemptMs = 0;
    this.broadcast({
      type: 'smartisp:update',
      payload: this.getSmartIspSummary(),
    });
    this.log(
      'SYSTEM',
      'info',
      `ISP Billing Panel settings saved (${nextSmartIsp.softwareType} · ${nextSmartIsp.panelUrl || 'no URL'})`
    );
    return this.getPublicConfig();
  }

  async testSmartIspPanel(
    overridePatch?: Partial<SmartIspConfig>
  ): Promise<{
    ok: boolean;
    message: string;
    landingUrl: string;
    panelClientStats?: { total: number; active: number; expired: number } | null;
  }> {
    const effective = overridePatch
      ? sanitizeSmartIspConfig(overridePatch, this.config.smartIsp)
      : this.config.smartIsp;
    const result = await testSmartIspConnection(this.tenantUid, effective);
    this.log('SYSTEM', 'info', result.message);
    return result;
  }

  getSmartIspCustomersPreview(
    query = '',
    limit = 50
  ): {
    total: number;
    expiredCount: number;
    customers: SmartIspCustomerRecord[];
    lastSyncAt: string | null;
    lastSourcePath: string | null;
  } {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 50), 200);
    const cleanQ = String(query || '').trim();
    const list = cleanQ
      ? searchSmartIspCustomers(cleanQ, this.smartIspCustomers)
      : this.smartIspCustomers;
    const expiredCount = this.smartIspCustomers.filter(
      (c) =>
        c.status === 'expired' ||
        (typeof c.remainingDays === 'number' && c.remainingDays <= 0)
    ).length;

    return {
      total: this.smartIspCustomers.length,
      expiredCount,
      customers: list.slice(0, safeLimit),
      lastSyncAt: this.config.smartIsp?.lastSyncAt || null,
      lastSourcePath: this.config.smartIsp?.lastSourcePath || null,
    };
  }

  async syncSmartIspPanel(opts?: {
    overridePatch?: Partial<SmartIspConfig>;
    loadIntoCampaign?: boolean;
    maxRemainingDays?: number | null;
    replaceExisting?: boolean;
  }): Promise<{
    summary: SmartIspSyncSummary;
    importedToCampaign: number;
    updatedContacts: number;
    markedAlreadyPaid: number;
    requeuedContacts: number;
    warning?: string;
    campaign?: CampaignState;
  }> {
    if (this.smartIspSyncInFlight) {
      throw new Error('ISP billing sync is already in progress.');
    }
    this.smartIspSyncInFlight = true;
    try {
      let effective = this.config.smartIsp;
      if (opts?.overridePatch) {
        const prev = this.config.smartIsp;
        effective = sanitizeSmartIspConfig(opts.overridePatch, prev);
        if (
          prev.panelUrl !== effective.panelUrl ||
          prev.username !== effective.username ||
          prev.password !== effective.password ||
          prev.authMode !== effective.authMode
        ) {
          clearSmartIspSession(this.tenantUid);
        }
        this.config = saveConfig(
          this.tenantUid,
          { smartIsp: effective },
          this.config
        );
      }

      const { customers, sourcePath, expiredCount, warning } =
        await syncSmartIspCustomers(this.tenantUid, effective);

      this.smartIspCustomers = saveSmartIspCustomers(this.tenantUid, customers);
      const nowIso = new Date().toISOString();

      this.config = saveConfig(
        this.tenantUid,
        {
          smartIsp: {
            ...this.config.smartIsp,
            lastSyncAt: nowIso,
            lastSyncError: warning || null,
            lastCustomerCount: customers.length,
            lastExpiredCount: expiredCount,
            lastSourcePath: sourcePath,
          },
        },
        this.config
      );

      let markedAlreadyPaid = 0;
      let updatedContacts = 0;
      let requeuedContacts = 0;
      let importedToCampaign = 0;

      const explicitManualReplace = Boolean(
        opts?.loadIntoCampaign && opts?.replaceExisting
      );
      if (explicitManualReplace && this.campaign.status === 'running') {
        throw new Error(
          'Pause or stop the active calling campaign before replacing the queue.'
        );
      }

      // Paid threshold ensures customers 1-3 days BEFORE expiry are NEVER falsely marked already_paid
      const manualMaxDays =
        opts?.loadIntoCampaign &&
        opts.maxRemainingDays !== undefined &&
        opts.maxRemainingDays !== null &&
        Number.isFinite(Number(opts.maxRemainingDays))
          ? Number(opts.maxRemainingDays)
          : null;
      const remindCutoffDays = Math.max(
        effective.autoRemindEnabled ? effective.autoRemindDaysBefore : 0,
        manualMaxDays !== null ? Math.max(0, manualMaxDays) : 0
      );

      const isCustomerEligibleForReminder = (
        c: SmartIspCustomerRecord,
        effectiveDays: number | null,
        isManualLoad: boolean
      ): boolean => {
        if (!c.phoneNumber) return false;
        if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) {
          return false;
        }
        if (c.status === 'disabled') return false;

        if (isManualLoad) {
          if (manualMaxDays !== null) {
            if (effectiveDays !== null) return effectiveDays <= manualMaxDays;
            return c.status === 'expired';
          }
          return true;
        }

        const autoMaxDays = effective.autoRemindDaysBefore;
        if (effectiveDays !== null) {
          if (effectiveDays > autoMaxDays) return false;
          if (effectiveDays <= 0 || c.status === 'expired') {
            return (
              effective.autoRemindIncludeExpired !== false || autoMaxDays === 0
            );
          }
          return true; // 1..autoMaxDays days before expiry
        }
        return (
          c.status === 'expired' && effective.autoRemindIncludeExpired !== false
        );
      };

      if (explicitManualReplace) {
        const filtered = customers.filter((c) =>
          isCustomerEligibleForReminder(
            c,
            resolveEffectiveRemainingDays(c.remainingDays, c.expiredDate),
            true
          )
        );
        const newContacts: CampaignContact[] = filtered.map((c, idx) => ({
          id: `sisp_c_${idx + 1}_${Date.now().toString(36)}`,
          name: c.name,
          username: c.username,
          phoneNumber: c.phoneNumber,
          expiredDate: c.expiredDate,
          remainingDays: resolveEffectiveRemainingDays(
            c.remainingDays,
            c.expiredDate
          ),
          source: 'smartisp',
          billAmount: c.dueAmount || c.billAmount,
          status: 'pending',
          attempts: 0,
        }));

        this.campaign = saveCampaign(this.tenantUid, {
          ...this.campaign,
          contacts: newContacts,
          uploadedSheetName: `Live ISP Panel (${this.config.smartIsp.softwareType})`,
          uploadedAt: nowIso,
          status:
            this.campaign.status === 'completed'
              ? 'idle'
              : this.campaign.status,
        });
        importedToCampaign = newContacts.length;
        this.broadcastCampaignUpdate();
      } else {
        // Smart Merge + Auto-Update + Pre-Expiry Auto-Enqueue
        const customerByPhone = new Map<string, SmartIspCustomerRecord>();
        const customerByUser = new Map<string, SmartIspCustomerRecord>();
        for (const c of customers) {
          const pk = normalizePhoneKey(c.phoneNumber);
          if (pk.length >= 8 && !customerByPhone.has(pk)) {
            customerByPhone.set(pk, c);
          }
          const uk = c.username.trim().toLowerCase();
          if (uk && uk !== '-' && !customerByUser.has(uk)) {
            customerByUser.set(uk, c);
          }
        }

        const shouldAutoEnqueue = Boolean(
          opts?.loadIntoCampaign ||
            (effective.enabled && effective.autoRemindEnabled)
        );

        const existingPhones = new Set<string>();
        const existingUsers = new Set<string>();

        const nextContacts = this.campaign.contacts.map((contact) => {
          const pk = normalizePhoneKey(contact.phoneNumber);
          const uk = contact.username.trim().toLowerCase();
          if (pk.length >= 8) existingPhones.add(pk);
          if (uk && uk !== '-') existingUsers.add(uk);

          const matched =
            (pk.length >= 8 ? customerByPhone.get(pk) : undefined) ||
            (uk && uk !== '-' ? customerByUser.get(uk) : undefined);
          if (!matched) return contact;

          const matchedPk = normalizePhoneKey(matched.phoneNumber);
          const matchedUk = matched.username.trim().toLowerCase();
          if (matchedPk.length >= 8) existingPhones.add(matchedPk);
          if (matchedUk && matchedUk !== '-') existingUsers.add(matchedUk);

          const effectiveDays = resolveEffectiveRemainingDays(
            matched.remainingDays,
            matched.expiredDate
          );
          const isPaidOutsideWindow =
            matched.status === 'active' &&
            (effectiveDays === null || effectiveDays > remindCutoffDays);

          const nextName = matched.name || contact.name;
          const nextUsername = matched.username || contact.username;
          const nextPhone = matched.phoneNumber || contact.phoneNumber;
          const nextExp = matched.expiredDate || contact.expiredDate;
          const nextBill =
            matched.dueAmount || matched.billAmount || contact.billAmount;
          const nextDays =
            effectiveDays !== null
              ? effectiveDays
              : contact.remainingDays ?? null;

          const infoChanged =
            nextName !== contact.name ||
            nextUsername !== contact.username ||
            nextPhone !== contact.phoneNumber ||
            nextExp !== contact.expiredDate ||
            nextBill !== contact.billAmount ||
            nextDays !== (contact.remainingDays ?? null);

          if (infoChanged) {
            updatedContacts++;
          }

          // Stop pending/retry calls if customer renewed well beyond pre-expiry window
          if (
            isPaidOutsideWindow &&
            contact.status !== 'completed' &&
            contact.status !== 'skipped' &&
            contact.status !== 'dialing' &&
            contact.status !== 'ringing' &&
            contact.status !== 'answered'
          ) {
            markedAlreadyPaid++;
            return {
              ...contact,
              name: nextName,
              username: nextUsername,
              phoneNumber: nextPhone,
              expiredDate: nextExp,
              remainingDays: nextDays,
              billAmount: nextBill,
              status: 'completed' as const,
              outcomeTag: 'already_paid' as const,
              nextRetryAt: null,
              lastResult: 'Auto-marked paid via live ISP billing panel sync',
            };
          }

          // If previously completed for an OLD billing cycle and now enters a NEW cycle inside reminder window, re-queue cleanly
          const cycleChanged = Boolean(
            nextExp &&
              nextExp !== 'N/A' &&
              normalizeCycleDateKey(contact.expiredDate) !==
                normalizeCycleDateKey(nextExp)
          );
          if (
            !isPaidOutsideWindow &&
            cycleChanged &&
            shouldAutoEnqueue &&
            contact.status === 'completed' &&
            contact.outcomeTag !== 'dnd' &&
            !isPhoneInDndList(nextPhone, this.config.dndNumbers) &&
            isCustomerEligibleForReminder(
              matched,
              effectiveDays,
              Boolean(opts?.loadIntoCampaign)
            )
          ) {
            requeuedContacts++;
            return {
              ...contact,
              name: nextName,
              username: nextUsername,
              phoneNumber: nextPhone,
              expiredDate: nextExp,
              remainingDays: nextDays,
              billAmount: nextBill,
              source: 'smartisp' as const,
              status: 'pending' as const,
              attempts: 0,
              outcomeTag: undefined,
              promiseDate: undefined,
              nextRetryAt: null,
              lastResult: 'Auto-queued & updated for new billing cycle',
            };
          }

          if (!infoChanged) return contact;
          return {
            ...contact,
            name: nextName,
            username: nextUsername,
            phoneNumber: nextPhone,
            expiredDate: nextExp,
            remainingDays: nextDays,
            billAmount: nextBill,
          };
        });

        if (shouldAutoEnqueue) {
          for (let i = 0; i < customers.length; i++) {
            const c = customers[i];
            const effectiveDays = resolveEffectiveRemainingDays(
              c.remainingDays,
              c.expiredDate
            );
            if (
              !isCustomerEligibleForReminder(
                c,
                effectiveDays,
                Boolean(opts?.loadIntoCampaign)
              )
            ) {
              continue;
            }
            const pk = normalizePhoneKey(c.phoneNumber);
            const uk = c.username.trim().toLowerCase();
            if (
              (pk.length >= 8 && existingPhones.has(pk)) ||
              (uk && uk !== '-' && existingUsers.has(uk))
            ) {
              continue;
            }
            if (pk.length >= 8) existingPhones.add(pk);
            if (uk && uk !== '-') existingUsers.add(uk);

            nextContacts.push({
              id: `sisp_c_${i + 1}_${Date.now().toString(36)}`,
              name: c.name,
              username: c.username,
              phoneNumber: c.phoneNumber,
              expiredDate: c.expiredDate,
              remainingDays: effectiveDays,
              source: 'smartisp',
              billAmount: c.dueAmount || c.billAmount,
              status: 'pending',
              attempts: 0,
            });
            importedToCampaign++;
          }
        }

        const campaignTouched =
          updatedContacts > 0 ||
          markedAlreadyPaid > 0 ||
          requeuedContacts > 0 ||
          importedToCampaign > 0 ||
          Boolean(opts?.loadIntoCampaign);

        if (campaignTouched) {
          const hasNewWork = importedToCampaign > 0 || requeuedContacts > 0;
          this.campaign = saveCampaign(this.tenantUid, {
            ...this.campaign,
            contacts: nextContacts.slice(0, 5000),
            ...(opts?.loadIntoCampaign || importedToCampaign > 0
              ? {
                  uploadedSheetName: `Live ISP Panel (${this.config.smartIsp.softwareType})`,
                  uploadedAt: nowIso,
                }
              : {}),
            status:
              hasNewWork && this.campaign.status === 'completed'
                ? 'idle'
                : this.campaign.status,
          });
          this.broadcastCampaignUpdate();
        }
      }

      if (
        (importedToCampaign > 0 || requeuedContacts > 0) &&
        effective.enabled &&
        effective.autoRemindEnabled &&
        effective.autoRemindAutoStart &&
        this.campaign.status === 'idle' &&
        this.countPendingOrRetryContacts() > 0 &&
        (!this.activeTenant || this.activeTenant.plan !== 'expired')
      ) {
        try {
          this.startCampaign();
        } catch (startErr) {
          this.log(
            'SYSTEM',
            'info',
            `Auto-reminder queued ${importedToCampaign + requeuedContacts} customer(s): ${startErr instanceof Error ? startErr.message : String(startErr)}`
          );
        }
      }

      const summary = this.getSmartIspSummary();
      this.broadcast({ type: 'smartisp:update', payload: summary });
      const detailParts: string[] = [
        `ISP Billing Panel synced ${customers.length} customers (${expiredCount} expired) from ${sourcePath}`,
      ];
      if (updatedContacts > 0) detailParts.push(`${updatedContacts} updated`);
      if (importedToCampaign > 0) detailParts.push(`${importedToCampaign} queued`);
      if (requeuedContacts > 0) detailParts.push(`${requeuedContacts} re-queued`);
      if (markedAlreadyPaid > 0) detailParts.push(`${markedAlreadyPaid} auto-marked paid`);
      this.log('SYSTEM', 'info', detailParts.join(' · '));

      void this.runPopOutageDetector(true).catch(() => {});

      return {
        summary,
        importedToCampaign,
        updatedContacts,
        markedAlreadyPaid,
        requeuedContacts,
        ...(warning ? { warning } : {}),
        ...(opts?.loadIntoCampaign || importedToCampaign > 0 || updatedContacts > 0 || markedAlreadyPaid > 0 || requeuedContacts > 0
          ? { campaign: this.campaign }
          : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.config = saveConfig(
        this.tenantUid,
        {
          smartIsp: {
            ...this.config.smartIsp,
            lastSyncError: msg,
          },
        },
        this.config
      );
      this.broadcast({
        type: 'smartisp:update',
        payload: this.getSmartIspSummary(),
      });
      throw err;
    } finally {
      this.smartIspSyncInFlight = false;
    }
  }

  async lookupSmartIspCustomer(
    query: string,
    allowLiveRefresh = false
  ): Promise<{
    found: boolean;
    source: string;
    matches: Array<{
      name: string;
      username: string;
      phoneNumber: string;
      packageName?: string;
      billAmount?: string;
      dueAmount?: string;
      expiredDate: string;
      remainingDays?: number | null;
      status: string;
      onlineStatus?: 'online' | 'offline' | 'unknown';
      onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
      onuPower?: string;
      uptime?: string;
      lastLogout?: string;
      ipAddress?: string;
      zone?: string;
    }>;
    lastSyncAt: string | null;
  }> {
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) {
      return {
        found: false,
        source: 'none',
        matches: [],
        lastSyncAt: this.config.smartIsp.lastSyncAt,
      };
    }

    // Live real-time verification directly against the billing website (no API needed!)
    if (
      allowLiveRefresh &&
      this.config.smartIsp.liveLookupOnCall !== false &&
      this.config.smartIsp.panelUrl &&
      ((this.config.smartIsp.authMode === 'web_login' &&
        this.config.smartIsp.username &&
        this.config.smartIsp.password) ||
        (this.config.smartIsp.authMode === 'api_key' &&
          this.config.smartIsp.password))
    ) {
      try {
        const liveRes = await liveVerifySmartIspCustomer(
          this.tenantUid,
          this.config.smartIsp,
          cleanQuery
        );
        if (liveRes && liveRes.matches.length > 0) {
          // Upsert freshly verified records into local directory cache
          const updatedDir = [...this.smartIspCustomers];
          for (const rec of liveRes.matches) {
            const pk = normalizePhoneKey(rec.phoneNumber);
            const uk = rec.username.toLowerCase();
            const existingIdx = updatedDir.findIndex(
              (c) =>
                (pk.length >= 8 && normalizePhoneKey(c.phoneNumber) === pk) ||
                (uk && c.username.toLowerCase() === uk)
            );
            if (existingIdx >= 0) {
              updatedDir[existingIdx] = rec;
            } else {
              updatedDir.unshift(rec);
            }
          }
          this.smartIspCustomers = saveSmartIspCustomers(
            this.tenantUid,
            updatedDir
          );
          this.log(
            'SYSTEM',
            'info',
            `Live-verified customer "${cleanQuery}" directly from billing website (${liveRes.verifiedPath})`
          );
          return {
            found: true,
            source: 'live_website_verified',
            matches: liveRes.matches.map((c) => ({
              name: c.name,
              username: c.username,
              phoneNumber: c.phoneNumber,
              packageName: c.packageName,
              billAmount: c.billAmount,
              dueAmount: c.dueAmount,
              expiredDate: c.expiredDate,
              remainingDays: c.remainingDays,
              status: c.status,
              onlineStatus: c.onlineStatus,
              onuStatus: c.onuStatus,
              onuPower: c.onuPower,
              uptime: c.uptime,
              lastLogout: c.lastLogout,
              ipAddress: c.ipAddress,
              zone: c.zone,
            })),
            lastSyncAt: new Date().toISOString(),
          };
        }
      } catch (err) {
        this.log(
          'SYSTEM',
          'warn',
          `Live website verify fallback to cache: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // Refresh directory automatically if cache is empty and panel is enabled
    const lastMs = this.config.smartIsp.lastSyncAt
      ? Date.parse(this.config.smartIsp.lastSyncAt)
      : 0;
    const isStale = !lastMs || Date.now() - lastMs > 60 * 60 * 1000;
    if (
      allowLiveRefresh &&
      this.config.smartIsp.enabled &&
      this.config.smartIsp.panelUrl &&
      this.smartIspCustomers.length === 0 &&
      isStale &&
      !this.smartIspSyncInFlight
    ) {
      try {
        await this.syncSmartIspPanel();
      } catch {
        // fall through to campaign lookup
      }
    }

    const panelHits = searchSmartIspCustomers(
      cleanQuery,
      this.smartIspCustomers
    );
    if (panelHits.length > 0) {
      return {
        found: true,
        source: 'isp_billing_panel',
        matches: panelHits.map((c) => ({
          name: c.name,
          username: c.username,
          phoneNumber: c.phoneNumber,
          packageName: c.packageName,
          billAmount: c.billAmount,
          dueAmount: c.dueAmount,
          expiredDate: c.expiredDate,
          remainingDays: c.remainingDays,
          status: c.status,
          onlineStatus: c.onlineStatus,
          onuStatus: c.onuStatus,
          onuPower: c.onuPower,
          uptime: c.uptime,
          lastLogout: c.lastLogout,
          ipAddress: c.ipAddress,
          zone: c.zone,
        })),
        lastSyncAt: this.config.smartIsp.lastSyncAt,
      };
    }

    // Fallback to uploaded campaign sheet so lookup always helps even without panel sync
    const qLower = cleanQuery.toLowerCase();
    const qPhone = normalizePhoneKey(cleanQuery);
    const sheetHits = this.campaign.contacts
      .filter(
        (c) =>
          (qPhone.length >= 7 &&
            normalizePhoneKey(c.phoneNumber) === qPhone) ||
          c.username.toLowerCase() === qLower ||
          c.username.toLowerCase().includes(qLower) ||
          c.name.toLowerCase().includes(qLower)
      )
      .slice(0, 5);

    return {
      found: sheetHits.length > 0,
      source: sheetHits.length > 0 ? 'campaign_sheet' : 'not_found',
      matches: sheetHits.map((c) => ({
        name: c.name,
        username: c.username,
        phoneNumber: c.phoneNumber,
        billAmount: c.billAmount,
        expiredDate: c.expiredDate,
        remainingDays: null,
        status: c.outcomeTag === 'already_paid' ? 'active' : c.status,
      })),
      lastSyncAt: this.config.smartIsp.lastSyncAt,
    };
  }

  getSnapshot(): AgentStatusSnapshot {
    const sipStatus = this.sipClient.getStatusSnapshot();
    return {
      ...sipStatus,
      activeCall: this.activeCall,
      transcript: this.transcript,
      recentLogs: this.recentLogs,
      callHistory: this.callHistory,
      campaign: this.campaign,
      tickets: this.tickets,
      outageNotice: this.config.outageNotice,
      dndNumbers: this.config.dndNumbers,
      receiveIncomingCalls: this.config.receiveIncomingCalls !== false,
      smartIspSync: this.getSmartIspSummary(),
      messages: this.messages,
      whatsappSession: this.whatsappSession.getSnapshot(),
      whatsappInbox: this.whatsappInbox,
      payments: this.payments,
      paymentSmsInbox: this.paymentSmsInbox,
      availableVoices: AVAILABLE_VOICES,
    };
  }

  getWhatsAppStatus(): WhatsAppSessionSnapshot {
    return this.whatsappSession.getSnapshot();
  }

  async connectWhatsAppQr(fresh = false): Promise<WhatsAppSessionSnapshot> {
    this.log(
      'SYSTEM',
      'info',
      fresh
        ? 'Generating fresh WhatsApp Web QR code...'
        : 'Connecting built-in WhatsApp Web QR session...'
    );
    return this.whatsappSession.connect(fresh);
  }

  async disconnectWhatsAppQr(): Promise<WhatsAppSessionSnapshot> {
    this.log('SYSTEM', 'info', 'WhatsApp Web session disconnected');
    return this.whatsappSession.disconnect(true);
  }

  getMessages(): CustomerMessageLog[] {
    return this.messages;
  }

  clearMessages(): CustomerMessageLog[] {
    this.messages = clearCustomerMessagesFile(this.tenantUid);
    this.broadcast({ type: 'messages:update', payload: this.messages });
    this.log('SYSTEM', 'info', 'Customer message log cleared');
    return this.messages;
  }

  async sendCustomerMessage(params: {
    channel: CustomerMessageChannel;
    phoneNumber: string;
    customerName?: string;
    username?: string;
    text?: string;
    templateKind?: 'payment' | 'ticket';
    templateCtx?: {
      packageName?: string;
      bill?: string;
      due?: string;
      expiredDate?: string;
      ticketId?: string;
    };
    callId?: string;
  }): Promise<CustomerMessageLog> {
    const cleanPhone =
      normalizePhoneNumber(params.phoneNumber || '') ||
      String(params.phoneNumber || '').trim();
    if (!cleanPhone) {
      throw new Error('Customer phone number is required to send message.');
    }

    const panelMatch =
      searchSmartIspCustomers(cleanPhone, this.smartIspCustomers)[0] ||
      (params.username
        ? searchSmartIspCustomers(params.username, this.smartIspCustomers)[0]
        : undefined);
    const campMatch = this.campaign.contacts.find(
      (c) => normalizePhoneKey(c.phoneNumber) === normalizePhoneKey(cleanPhone)
    );

    const logEntry = await dispatchCustomerMessage({
      messaging: this.config.messaging,
      channel: params.channel,
      phoneNumber: cleanPhone,
      customerName:
        params.customerName || panelMatch?.name || campMatch?.name || cleanPhone,
      username:
        params.username || panelMatch?.username || campMatch?.username || '',
      text: params.text,
      templateKind: params.templateKind || 'payment',
      templateCtx: {
        packageName: panelMatch?.packageName,
        bill: panelMatch?.billAmount || campMatch?.billAmount,
        due: panelMatch?.dueAmount || panelMatch?.billAmount || campMatch?.billAmount,
        expiredDate: panelMatch?.expiredDate || campMatch?.expiredDate,
        ...params.templateCtx,
      },
      callId: params.callId,
      whatsappQrSender: this.whatsappSession.isConnected()
        ? (phone, text) => this.whatsappSession.sendText(phone, text)
        : undefined,
    });

    this.messages = saveCustomerMessages(this.tenantUid, [
      logEntry,
      ...this.messages,
    ]);
    this.broadcast({ type: 'messages:update', payload: this.messages });
    this.log(
      'SYSTEM',
      logEntry.status === 'failed' ? 'warn' : 'info',
      `[${logEntry.channel.toUpperCase()}] ${logEntry.status.toUpperCase()} -> ${logEntry.customerName} (${logEntry.phoneNumber})${logEntry.error ? `: ${logEntry.error}` : ''}`
    );
    return logEntry;
  }

  async testMessagingGateway(
    channel: CustomerMessageChannel,
    phoneNumber: string,
    overrideConfig?: Partial<AgentConfig['messaging']>
  ): Promise<CustomerMessageLog> {
    if (overrideConfig) {
      this.config = saveConfig(
        this.tenantUid,
        { messaging: overrideConfig as AgentConfig['messaging'] },
        this.config
      );
    }
    return this.sendCustomerMessage({
      channel,
      phoneNumber,
      customerName: 'Gateway Test',
      text: `Test ${channel.toUpperCase()} message from ${this.config.trainerProfile.businessName || 'ISP Voice Agent'}. Setup verified!`,
    });
  }

  async testMikrotikRouter(
    override?: Partial<MikrotikConfig>
  ): Promise<{
    ok: boolean;
    identity?: string;
    version?: string;
    boardName?: string;
    activePppCount?: number;
    message: string;
  }> {
    const cfg = override
      ? sanitizeMikrotikConfig(override, this.config.mikrotik)
      : this.config.mikrotik;
    const res = await testMikrotikConnection(cfg);
    this.log('SYSTEM', 'info', res.message);
    return res;
  }

  async getMikrotikProfiles(): Promise<string[]> {
    return listMikrotikProfiles(this.config.mikrotik);
  }

  async executeMikrotikControl(params: {
    action: 'kick' | 'clear_mac' | 'enable' | 'disable' | 'change_profile';
    username: string;
    profile?: string;
  }): Promise<{
    ok: boolean;
    action: string;
    username: string;
    message: string;
    profile?: string;
  }> {
    const cleanUser = String(params.username || '').trim();
    if (!cleanUser) {
      throw new Error('Customer PPPoE username is required.');
    }
    let result;
    if (params.action === 'kick') {
      result = await kickMikrotikPppoeSession(this.config.mikrotik, cleanUser);
    } else if (params.action === 'clear_mac') {
      result = await clearMikrotikMacLock(this.config.mikrotik, cleanUser);
    } else if (params.action === 'enable') {
      result = await setMikrotikSecretDisabled(this.config.mikrotik, cleanUser, false);
    } else if (params.action === 'disable') {
      result = await setMikrotikSecretDisabled(this.config.mikrotik, cleanUser, true);
    } else if (params.action === 'change_profile') {
      result = await changeMikrotikPppoeProfile(
        this.config.mikrotik,
        cleanUser,
        String(params.profile || '').trim()
      );
    } else {
      throw new Error('Unsupported MikroTik control action.');
    }
    this.log('SYSTEM', 'info', `[MikroTik Control] ${result.message}`);
    return result;
  }

  async checkCustomerLineStatus(queryRaw: string): Promise<{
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
    mikrotikChecked?: boolean;
    mikrotikError?: string;
  }> {
    const query =
      String(queryRaw || '').trim() ||
      this.activeCall?.matchedCustomerUsername ||
      this.activeCall?.callerNumber ||
      '';
    if (!query) {
      return {
        found: false,
        source: 'none',
        username: '',
        onlineStatus: 'unknown',
        onuStatus: 'unknown',
      };
    }

    const ispLookup = await this.lookupSmartIspCustomer(query, true);
    const ispMatch = ispLookup.matches[0];
    const resolvedUsername =
      (ispMatch?.username && ispMatch.username !== '-' ? ispMatch.username : '') ||
      (!/^01\d{9}$/.test(query.replace(/\D/g, '')) ? query : '');

    let mkStatus: Awaited<ReturnType<typeof checkMikrotikPppoeStatus>> | null = null;
    if (this.config.mikrotik?.enabled && resolvedUsername) {
      mkStatus = await checkMikrotikPppoeStatus(
        this.config.mikrotik,
        resolvedUsername
      );
    }

    const onlineStatus: 'online' | 'offline' | 'unknown' = mkStatus?.checked
      ? mkStatus.online
        ? 'online'
        : 'offline'
      : ispMatch?.onlineStatus || 'unknown';
    const onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown' =
      ispMatch?.onuStatus || 'unknown';
    const onuPower = ispMatch?.onuPower;
    const uptime = mkStatus?.uptime || ispMatch?.uptime;
    const lastLogout = mkStatus?.lastLoggedOut || ispMatch?.lastLogout;
    const ipAddress = mkStatus?.ipAddress || ispMatch?.ipAddress;

    if (this.activeCall) {
      if (ispMatch?.name && !this.activeCall.matchedCustomerName) {
        this.activeCall.matchedCustomerName = ispMatch.name;
      }
      if (resolvedUsername && !this.activeCall.matchedCustomerUsername) {
        this.activeCall.matchedCustomerUsername = resolvedUsername;
      }
      this.activeCall.matchedCustomerOnlineStatus = onlineStatus;
      this.activeCall.matchedCustomerOnuStatus = onuStatus;
      if (onuPower) {
        this.activeCall.matchedCustomerOnuPower = onuPower;
      }
      this.broadcastCallUpdate();
    }

    const sourceParts: string[] = [];
    if (ispMatch) sourceParts.push(ispLookup.source);
    if (mkStatus?.checked) sourceParts.push('mikrotik_rest');

    return {
      found: Boolean(ispMatch || mkStatus?.checked),
      source: sourceParts.join(' + ') || 'none',
      username: resolvedUsername || query,
      ...(ispMatch?.name ? { customerName: ispMatch.name } : {}),
      ...(ispMatch?.phoneNumber ? { phoneNumber: ispMatch.phoneNumber } : {}),
      ...(ispMatch?.status ? { billingStatus: ispMatch.status } : {}),
      onlineStatus,
      onuStatus,
      ...(onuPower ? { onuPower } : {}),
      ...(uptime ? { uptime } : {}),
      ...(lastLogout ? { lastLogout } : {}),
      ...(ipAddress ? { ipAddress } : {}),
      ...(ispMatch?.dueAmount || ispMatch?.billAmount
        ? { dueAmount: ispMatch.dueAmount || ispMatch.billAmount }
        : {}),
      ...(ispMatch?.expiredDate ? { expiredDate: ispMatch.expiredDate } : {}),
      ...(ispMatch?.packageName ? { packageName: ispMatch.packageName } : {}),
      ...(ispMatch?.zone ? { zone: ispMatch.zone } : {}),
      ...(mkStatus ? { mikrotikChecked: mkStatus.checked } : {}),
      ...(mkStatus?.error ? { mikrotikError: mkStatus.error } : {}),
    };
  }

  sendLiveWhisper(instruction: string): boolean {
    const clean = String(instruction || '').trim();
    if (!clean) {
      throw new Error('Enter a whisper instruction for the AI.');
    }
    if (!this.activeCall || !this.geminiBridge) {
      throw new Error('No active AI call to send whisper to.');
    }
    const ok = this.geminiBridge.sendOperatorWhisper(clean);
    if (!ok) {
      throw new Error('Live AI session is reconnecting — try again in a second.');
    }
    this.appendTranscript('system', `[Operator whisper]: ${clean}`);
    this.log('GEMINI', 'info', `Operator whispered mid-call: "${clean.slice(0, 80)}"`);
    return true;
  }

  private resolveZoneRoute(
    areaHint?: string,
    customerZone?: string
  ): ZoneRouteRule | null {
    const routes = this.config.zoneRoutes || [];
    if (routes.length === 0) return null;
    const combined = `${areaHint || ''} ${customerZone || ''}`
      .toLowerCase()
      .trim();
    if (!combined) return null;

    for (const rule of routes) {
      const zoneLower = rule.zone.toLowerCase().trim();
      if (!zoneLower) continue;
      if (combined.includes(zoneLower)) {
        return rule;
      }
      const tokens = zoneLower.split(/[\s,/|-]+/).filter((t) => t.length >= 3);
      if (tokens.some((t) => combined.includes(t))) {
        return rule;
      }
    }
    return null;
  }

  setReceiveIncomingCalls(enabled: boolean): PublicAgentConfig {
    const nextEnabled = Boolean(enabled);
    this.config = saveConfig(
      this.tenantUid,
      { receiveIncomingCalls: nextEnabled },
      this.config
    );
    this.sipClient.updateConfig(this.config);
    this.broadcast({
      type: 'incomingCalls:update',
      payload: nextEnabled,
    });
    this.log(
      'SIP',
      'info',
      nextEnabled
        ? 'Incoming call receiving turned ON — ready to answer calls'
        : 'Incoming call receiving turned OFF — new inbound calls will be rejected'
    );
    return this.getPublicConfig();
  }

  updateOutageNotice(patch: Partial<OutageNoticeConfig>): OutageNoticeConfig {
    const nextOutage = sanitizeOutageNotice(patch, this.config.outageNotice);
    this.config = saveConfig(
      this.tenantUid,
      { outageNotice: nextOutage },
      this.config
    );
    this.broadcast({ type: 'outage:update', payload: this.config.outageNotice });
    this.log(
      'SYSTEM',
      'info',
      this.config.outageNotice.enabled
        ? `Area outage broadcast enabled (${this.config.outageNotice.area || 'All areas'})`
        : 'Area outage broadcast turned off'
    );
    return this.config.outageNotice;
  }

  addDndNumber(phoneRaw: string): string[] {
    const clean = normalizePhoneNumber(phoneRaw || '');
    if (!clean) {
      throw new Error('Enter a valid phone number to add to DND.');
    }
    const nextDnd = sanitizeDndNumbers([...this.config.dndNumbers, clean]);
    this.config = saveConfig(
      this.tenantUid,
      { dndNumbers: nextDnd },
      this.config
    );
    // Mark matching pending/retryable contacts as skipped (DND) in active campaign
    const key = normalizePhoneKey(clean);
    let touched = false;
    const updatedContacts = this.campaign.contacts.map((c) => {
      if (
        normalizePhoneKey(c.phoneNumber) === key &&
        c.status !== 'completed' &&
        c.status !== 'skipped'
      ) {
        touched = true;
        return {
          ...c,
          status: 'skipped' as const,
          outcomeTag: 'dnd' as const,
          nextRetryAt: null,
          lastResult: 'DND / Do Not Call',
        };
      }
      return c;
    });
    if (touched) {
      this.campaign = saveCampaign(this.tenantUid, {
        ...this.campaign,
        contacts: updatedContacts,
      });
      this.broadcastCampaignUpdate();
    }
    this.broadcast({ type: 'dnd:update', payload: this.config.dndNumbers });
    this.log('SYSTEM', 'info', `Added ${clean} to DND / Blacklist`);
    return this.config.dndNumbers;
  }

  removeDndNumber(phoneRaw: string): string[] {
    const targetKey = normalizePhoneKey(phoneRaw || '');
    const nextDnd = this.config.dndNumbers.filter(
      (n) => normalizePhoneKey(n) !== targetKey
    );
    this.config = saveConfig(
      this.tenantUid,
      { dndNumbers: nextDnd },
      this.config
    );
    this.broadcast({ type: 'dnd:update', payload: this.config.dndNumbers });
    this.log('SYSTEM', 'info', `Removed ${phoneRaw} from DND / Blacklist`);
    return this.config.dndNumbers;
  }

  getTickets(): ComplaintRecord[] {
    return this.tickets;
  }

  updateTicketStatus(ticketId: string, status: TicketStatus): ComplaintRecord[] {
    if (status !== 'open' && status !== 'in_progress' && status !== 'resolved') {
      throw new Error('Invalid ticket status.');
    }
    const prev = this.tickets.find((t) => t.id === ticketId);
    this.tickets = updateTicketInList(this.tenantUid, this.tickets, ticketId, {
      status,
    });
    this.broadcast({ type: 'tickets:update', payload: this.tickets });
    this.log('SYSTEM', 'info', `Ticket ${ticketId} marked as ${status}`);
    if (status === 'resolved' && prev?.status !== 'resolved') {
      this.scheduleTicketCsatPrompt(ticketId);
    }
    return this.tickets;
  }

  private scheduleTicketCsatPrompt(ticketId: string): void {
    const existingTimer = this.csatTimers.get(ticketId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.csatTimers.delete(ticketId);
    }
    if (this.config.messaging?.csatFollowUpEnabled === false) return;
    const delayMin = Math.max(
      0,
      Math.min(1440, this.config.messaging?.csatDelayMinutes ?? 2)
    );
    const delayMs = delayMin === 0 ? 3000 : delayMin * 60_000;
    const timer = setTimeout(() => {
      this.csatTimers.delete(ticketId);
      void this.sendTicketCsatNow(ticketId).catch(() => {});
    }, delayMs);
    timer.unref?.();
    this.csatTimers.set(ticketId, timer);
  }

  async sendTicketCsatNow(ticketId: string): Promise<{
    sent: boolean;
    message: string;
    tickets: ComplaintRecord[];
  }> {
    const ticket = this.tickets.find((t) => t.id === ticketId);
    if (!ticket) {
      throw new Error('Ticket not found.');
    }
    const targetPhone = normalizePhoneNumber(
      ticket.phoneNumber || ticket.callerNumber || ''
    );
    if (!targetPhone) {
      throw new Error('No customer phone number on this ticket.');
    }
    const canSendWa =
      this.whatsappSession.isConnected() ||
      Boolean(this.config.messaging?.whatsappWebhookUrl?.trim());
    if (!canSendWa) {
      return {
        sent: false,
        message: 'WhatsApp is not connected for CSAT follow-up.',
        tickets: this.tickets,
      };
    }

    const biz = this.config.trainerProfile.businessName?.trim() || 'ISP Support';
    const shortId = ticket.id.slice(-6).toUpperCase();
    const csatMsg = `আসসালামু আলাইকুম${ticket.customerName ? ` ${ticket.customerName}` : ''}, আপনার ইন্টারনেট সাপোর্ট টিকেট (#${shortId}) সমাধান করা হয়েছে।\nসমস্যাটি কি পুরোপুরি সমাধান হয়েছে? অনুগ্রহ করে ১ থেকে ৫ রেটিং দিয়ে উত্তর দিন (১ = একদমই হয়নি / সমস্যা আছে, ৫ = চমৎকার সমাধান)।\nযদি এখনো সমস্যা থাকে তবে "ঠিক হয়নি" লিখে পাঠান — টিকেট সাথে সাথে Re-open হয়ে যাবে। — ${biz}`;

    const sentLog = await this.sendCustomerMessage({
      channel: 'whatsapp',
      phoneNumber: targetPhone,
      customerName: ticket.customerName,
      text: csatMsg,
      templateKind: 'ticket',
      callId: ticket.callId,
    });

    if (sentLog.status === 'sent') {
      const nowIso = new Date().toISOString();
      this.tickets = saveTickets(
        this.tenantUid,
        this.tickets.map((t) =>
          t.id === ticketId ? { ...t, csatPromptSentAt: nowIso } : t
        )
      );
      this.broadcast({ type: 'tickets:update', payload: this.tickets });
    }
    return {
      sent: sentLog.status === 'sent',
      message:
        sentLog.status === 'sent'
          ? `CSAT feedback request sent to ${targetPhone}`
          : sentLog.error || 'Failed sending CSAT WhatsApp message.',
      tickets: this.tickets,
    };
  }

  private async processPotentialCsatReply(
    msg: IncomingWhatsAppMessage,
    senderPhone: string,
    matchedCust?: SmartIspCustomerRecord
  ): Promise<boolean> {
    const cleanPhoneKey = normalizePhoneKey(senderPhone || '');
    if (cleanPhoneKey.length < 8) return false;
    const nowMs = Date.now();
    const ticket = this.tickets.find((t) => {
      if (t.status !== 'resolved' || !t.csatPromptSentAt || t.csatRespondedAt) {
        return false;
      }
      const sentMs = Date.parse(t.csatPromptSentAt);
      if (!Number.isFinite(sentMs) || nowMs - sentMs > 48 * 3600_000) {
        return false;
      }
      const tPhone = normalizePhoneKey(t.phoneNumber || t.callerNumber || '');
      return tPhone.length >= 8 && tPhone === cleanPhoneKey;
    });
    if (!ticket) return false;

    const bnMap: Record<string, number> = {
      '১': 1,
      '২': 2,
      '৩': 3,
      '৪': 4,
      '৫': 5,
    };
    const trimmed = msg.text.trim();
    let score: number | undefined;
    const digitMatch = trimmed.match(/^([1-5১-৫])(?:\s|$|\/|\.)/);
    if (digitMatch?.[1]) {
      score = bnMap[digitMatch[1]] ?? Number(digitMatch[1]);
    } else if (/star|রেটিং|rating/i.test(trimmed)) {
      const m = trimmed.match(/([1-5১-৫])/);
      if (m?.[1]) score = bnMap[m[1]] ?? Number(m[1]);
    }

    const negativeRegex =
      /(ঠিক\s*হয়\s*নি|হয়\s*নি|সমাধান\s*হয়\s*নি|এখনো\s*সমস্যা|এখনো\s*নেট\s*নাই|নেট\s*নাই|লাল\s*বাতি|not\s*fixed|still\s*(down|slow|issue|problem)|no\s*internet|reopen)/i;
    const isNegative =
      (score !== undefined && score <= 2) || negativeRegex.test(trimmed);

    if (score === undefined && !isNegative) {
      return false;
    }

    const nowIso = new Date().toISOString();
    const shortId = ticket.id.slice(-6).toUpperCase();
    const biz = this.config.trainerProfile.businessName?.trim() || 'ISP Support';
    let replyText = '';

    if (isNegative) {
      const reopenCount = (ticket.reopenedCount || 0) + 1;
      const reopened: ComplaintRecord = {
        ...ticket,
        status: 'open',
        resolvedAt: undefined,
        csatScore: score,
        csatComment: trimmed.slice(0, 300),
        csatRespondedAt: nowIso,
        reopenedAt: nowIso,
        reopenedCount: reopenCount,
        summary: `${ticket.summary} [CSAT Re-opened: "${trimmed.slice(0, 120)}"]`,
      };
      this.tickets = saveTickets(
        this.tenantUid,
        this.tickets.map((t) => (t.id === ticket.id ? reopened : t))
      );
      this.broadcast({ type: 'tickets:update', payload: this.tickets });
      this.log(
        'SYSTEM',
        'warn',
        `Ticket #${shortId} auto re-opened by customer CSAT feedback (${score !== undefined ? `${score}/5` : 'negative reply'})`
      );

      const zoneRule = this.resolveZoneRoute(
        ticket.address || '',
        matchedCust?.zone
      );
      const targetChatId =
        zoneRule?.telegramChatId?.trim() || this.config.telegramChatId;
      if (
        this.config.telegramEnabled &&
        this.config.telegramBotToken &&
        targetChatId
      ) {
        void sendTelegramTicketReopenedAlert({
          botToken: this.config.telegramBotToken,
          chatId: targetChatId,
          complaint: reopened,
          csatScore: score,
          customerMessage: trimmed,
        }).catch(() => {});
      }

      replyText = `দুঃখিত আপনার সমস্যাটি পুরোপুরি ঠিক না হওয়ায়। আপনার টিকেট (#${shortId}) সাথে সাথেই Re-open করা হয়েছে এবং টেকনিশিয়ানকে জরুরি নোটিশ পাঠানো হয়েছে। — ${biz}`;
    } else {
      const updatedTicket: ComplaintRecord = {
        ...ticket,
        csatScore: score,
        csatComment: trimmed.slice(0, 300),
        csatRespondedAt: nowIso,
      };
      this.tickets = saveTickets(
        this.tenantUid,
        this.tickets.map((t) => (t.id === ticket.id ? updatedTicket : t))
      );
      this.broadcast({ type: 'tickets:update', payload: this.tickets });
      this.log(
        'SYSTEM',
        'info',
        `CSAT rating ${score}/5 recorded for ticket #${shortId}`
      );
      replyText = `আপনার ${score}/5 রেটিং এবং মূল্যবান মতামতের জন্য আন্তরিক ধন্যবাদ! যেকোনো প্রয়োজনে আমাদের সাথে থাকুন। — ${biz}`;
    }

    try {
      await this.whatsappSession.sendText(msg.replyJid, replyText);
      this.recordWhatsAppInboxMessage({
        threadId: msg.replyJid,
        customerName: ticket.customerName || msg.pushName || senderPhone,
        phoneNumber: senderPhone,
        username: matchedCust?.username,
        sender: 'ai',
        text: replyText,
      });
    } catch {
      // ignore WA reply failure
    }
    return true;
  }

  private syncTelegramPoller(): void {
    const enabled = Boolean(
      this.config.telegramEnabled && this.config.telegramBotToken?.trim()
    );
    syncTelegramTicketPoller(
      this.tenantUid,
      enabled ? this.config.telegramBotToken.trim() : null,
      enabled
        ? async (action, ticketId, actorName) => {
            const ticket = this.tickets.find((t) => t.id === ticketId);
            if (!ticket) return false;
            this.updateTicketStatus(ticketId, action);
            this.log(
              'SYSTEM',
              'info',
              `Telegram inline button: ${actorName} marked ticket #${ticketId.slice(-6).toUpperCase()} as ${action}`
            );
            return true;
          }
        : null
    );
  }

  private recordWhatsAppInboxMessage(params: {
    threadId: string;
    customerName: string;
    phoneNumber: string;
    username?: string;
    sender: 'customer' | 'ai' | 'staff';
    text: string;
    mediaDataUrl?: string;
    mediaType?: 'image' | 'document';
    incrementUnread?: boolean;
    clearUnread?: boolean;
  }): WhatsAppChatThread {
    const entry: WhatsAppInboxMessage = {
      id: `wim_${crypto.randomBytes(5).toString('hex')}`,
      direction: params.sender === 'customer' ? 'in' : 'out',
      sender: params.sender,
      text: params.text,
      timestamp: new Date().toISOString(),
      ...(params.mediaDataUrl ? { mediaDataUrl: params.mediaDataUrl } : {}),
      ...(params.mediaType ? { mediaType: params.mediaType } : {}),
    };
    this.whatsappInbox = saveWhatsAppInbox(
      this.tenantUid,
      appendMessageToWhatsAppInbox(this.whatsappInbox, {
        threadId: params.threadId,
        customerName: params.customerName,
        phoneNumber: params.phoneNumber,
        username: params.username,
        message: entry,
        incrementUnread: params.incrementUnread,
        clearUnread: params.clearUnread,
      })
    );
    this.broadcast({
      type: 'whatsapp_inbox:update',
      payload: this.whatsappInbox,
    });
    return (
      this.whatsappInbox.find((t) => t.threadId === params.threadId) ||
      this.whatsappInbox[0]
    );
  }

  getWhatsAppInbox(): WhatsAppChatThread[] {
    return this.whatsappInbox;
  }

  markWhatsAppThreadRead(threadId: string): WhatsAppChatThread[] {
    this.whatsappInbox = saveWhatsAppInbox(
      this.tenantUid,
      this.whatsappInbox.map((t) =>
        t.threadId === threadId ? { ...t, unreadCount: 0 } : t
      )
    );
    this.broadcast({
      type: 'whatsapp_inbox:update',
      payload: this.whatsappInbox,
    });
    return this.whatsappInbox;
  }

  setWhatsAppThreadAiPaused(
    threadId: string,
    paused: boolean
  ): WhatsAppChatThread[] {
    const found = this.whatsappInbox.some((t) => t.threadId === threadId);
    if (!found) {
      throw new Error('WhatsApp conversation thread not found.');
    }
    this.whatsappInbox = saveWhatsAppInbox(
      this.tenantUid,
      this.whatsappInbox.map((t) =>
        t.threadId === threadId ? { ...t, aiPaused: Boolean(paused) } : t
      )
    );
    this.broadcast({
      type: 'whatsapp_inbox:update',
      payload: this.whatsappInbox,
    });
    this.log(
      'SYSTEM',
      'info',
      `WhatsApp AI ${paused ? 'PAUSED (Human Takeover)' : 'RESUMED'} for ${threadId}`
    );
    return this.whatsappInbox;
  }

  async replyToWhatsAppInbox(
    threadId: string,
    text: string
  ): Promise<{ threads: WhatsAppChatThread[]; log: CustomerMessageLog }> {
    const cleanText = String(text || '').trim();
    if (!cleanText) {
      throw new Error('Message text is required.');
    }
    const thread = this.whatsappInbox.find((t) => t.threadId === threadId);
    if (!thread) {
      throw new Error('Conversation thread not found.');
    }

    if (this.whatsappSession.isConnected()) {
      await this.whatsappSession.sendText(thread.threadId, cleanText);
    } else if (thread.phoneNumber && this.config.messaging?.whatsappWebhookUrl?.trim()) {
      await this.sendCustomerMessage({
        channel: 'whatsapp',
        phoneNumber: thread.phoneNumber,
        customerName: thread.customerName,
        username: thread.username,
        text: cleanText,
      });
    } else {
      throw new Error(
        'Connect WhatsApp QR in Configuration (or set WhatsApp Webhook) to send replies.'
      );
    }

    const logEntry: CustomerMessageLog = {
      id: `wa_staff_${crypto.randomBytes(5).toString('hex')}`,
      channel: 'whatsapp',
      customerName: thread.customerName,
      phoneNumber: thread.phoneNumber || thread.threadId.split('@')[0] || '',
      ...(thread.username ? { username: thread.username } : {}),
      text: `[Staff Reply] ${cleanText}`,
      status: 'sent',
      gatewayUsed: this.whatsappSession.isConnected() ? 'whatsapp_qr' : 'webhook',
      waUrl: '',
      smsUrl: '',
      createdAt: new Date().toISOString(),
      sentAt: new Date().toISOString(),
    };
    this.messages = saveCustomerMessages(this.tenantUid, [
      logEntry,
      ...this.messages,
    ]);
    this.broadcast({ type: 'messages:update', payload: this.messages });

    this.recordWhatsAppInboxMessage({
      threadId: thread.threadId,
      customerName: thread.customerName,
      phoneNumber: thread.phoneNumber,
      username: thread.username,
      sender: 'staff',
      text: cleanText,
      clearUnread: true,
    });
    return { threads: this.whatsappInbox, log: logEntry };
  }

  private async handleIncomingWhatsAppMessage(
    msg: IncomingWhatsAppMessage
  ): Promise<void> {
    if ((!msg.text.trim() && !msg.mediaDataUrl) || !msg.replyJid) return;
    if (this.processedWaMessageIds.has(msg.id)) return;
    this.processedWaMessageIds.add(msg.id);
    if (this.processedWaMessageIds.size > 800) {
      const oldest = this.processedWaMessageIds.values().next().value;
      if (oldest) this.processedWaMessageIds.delete(oldest);
    }

    const senderPhone = normalizePhoneNumber(msg.senderPhone || '') || msg.senderPhone;
    const hints = extractQueryHintsFromText(msg.text || '');
    const lookupQuery = hints[0] || senderPhone || '';
    const customerContext = lookupQuery
      ? await this.checkCustomerLineStatus(lookupQuery).catch(() => null)
      : null;

    const displayPhone =
      senderPhone ||
      customerContext?.phoneNumber ||
      msg.replyJid.split('@')[0] ||
      'WhatsApp';
    const displayName =
      customerContext?.customerName || msg.pushName || displayPhone;

    const thread = this.recordWhatsAppInboxMessage({
      threadId: msg.replyJid,
      customerName: displayName,
      phoneNumber: displayPhone,
      username:
        customerContext?.username && customerContext.username !== '-'
          ? customerContext.username
          : undefined,
      sender: 'customer',
      text: msg.text,
      mediaDataUrl: msg.mediaDataUrl,
      mediaType: msg.mediaType,
      incrementUnread: true,
    });

    if (senderPhone && isPhoneInDndList(senderPhone, this.config.dndNumbers)) {
      return;
    }

    const matchedSmartIsp =
      customerContext?.username && customerContext.username !== '-'
        ? this.smartIspCustomers.find(
            (c) =>
              c.username.toLowerCase() ===
              customerContext.username.toLowerCase()
          )
        : undefined;

    if (await this.processPotentialCsatReply(msg, displayPhone, matchedSmartIsp)) {
      return;
    }

    if (thread.aiPaused || !this.config.messaging?.whatsappAiBotEnabled) {
      return;
    }

    try {
      const plan = await generateWhatsAppAiReply({
        tenantUid: this.tenantUid,
        config: this.config,
        keyPool: this.resolveTenantCredentials().keyPool,
        senderKey: msg.replyJid,
        senderPhone: senderPhone || msg.replyJid,
        pushName: msg.pushName || customerContext?.customerName || '',
        messageText: msg.text,
        mediaDataUrl: msg.mediaDataUrl,
        customerContext,
      });

      const sendRes = await this.whatsappSession.sendText(
        msg.replyJid,
        plan.replyText
      );

      const resolvedName =
        plan.detectedCustomerName ||
        customerContext?.customerName ||
        msg.pushName ||
        displayPhone;

      const logEntry: CustomerMessageLog = {
        id: `wa_bot_${crypto.randomBytes(5).toString('hex')}`,
        channel: 'whatsapp',
        customerName: resolvedName,
        phoneNumber: displayPhone,
        ...(customerContext?.username && customerContext.username !== '-'
          ? { username: customerContext.username }
          : {}),
        text: `[AI Bot Reply] ${plan.replyText} (Re: "${msg.text.slice(0, 80)}")`,
        status: 'sent',
        gatewayUsed: 'whatsapp_qr',
        waUrl: '',
        smsUrl: '',
        createdAt: new Date().toISOString(),
        sentAt: new Date().toISOString(),
      };
      this.messages = saveCustomerMessages(this.tenantUid, [
        logEntry,
        ...this.messages,
      ]);
      this.broadcast({ type: 'messages:update', payload: this.messages });
      this.recordWhatsAppInboxMessage({
        threadId: msg.replyJid,
        customerName: resolvedName,
        phoneNumber: displayPhone,
        username:
          customerContext?.username && customerContext.username !== '-'
            ? customerContext.username
            : undefined,
        sender: 'ai',
        text: plan.replyText,
      });
      this.log(
        'SYSTEM',
        'info',
        `WhatsApp AI Bot replied to ${resolvedName} (${sendRes.jid})`
      );

      if (
        plan.mikrotikAction &&
        plan.mikrotikAction !== 'none' &&
        this.config.mikrotik?.enabled &&
        this.config.mikrotik?.allowAiControl &&
        customerContext?.username &&
        customerContext.username !== '-'
      ) {
        const ctrlAction =
          plan.mikrotikAction === 'clear_mac' ? 'clear_mac' : 'kick';
        void this.executeMikrotikControl({
          action: ctrlAction,
          username: customerContext.username,
        }).catch(() => {});
      }

      if (plan.trxIdSubmitted) {
        await this.submitCustomerPayment({
          trxId: plan.trxIdSubmitted,
          provider: plan.detectedProvider,
          amount: plan.detectedAmount,
          customerName: resolvedName,
          username:
            customerContext?.username && customerContext.username !== '-'
              ? customerContext.username
              : undefined,
          customerPhone: displayPhone,
          source: 'whatsapp',
          rawText: msg.text,
        }).catch(() => {});
      }

      if (plan.createTicket || plan.trxIdSubmitted) {
        const zoneRule = this.resolveZoneRoute(
          `${plan.detectedAddress || ''} ${plan.ticketSummary}`,
          customerContext?.zone
        );
        const complaint: ComplaintRecord = {
          id: crypto.randomBytes(5).toString('hex'),
          callId: 'whatsapp-bot',
          callerNumber: displayPhone,
          customerName: resolvedName,
          phoneNumber: displayPhone,
          address: plan.detectedAddress || customerContext?.zone,
          category: plan.ticketCategory || 'technical_support',
          severity: plan.ticketSeverity || 'medium',
          summary: plan.ticketSummary,
          status: 'open',
          ...(zoneRule?.technicianName
            ? { assignedTechnician: zoneRule.technicianName }
            : {}),
          ...(zoneRule?.phoneNumber
            ? { assignedTechnicianPhone: zoneRule.phoneNumber }
            : {}),
          telegramSent: false,
          createdAt: new Date().toISOString(),
        };
        this.tickets = saveTickets(this.tenantUid, [complaint, ...this.tickets]);
        this.broadcast({ type: 'tickets:update', payload: this.tickets });
        this.broadcast({ type: 'complaint:logged', payload: complaint });

        const targetChatId =
          zoneRule?.telegramChatId?.trim() || this.config.telegramChatId;
        if (
          this.config.telegramEnabled &&
          this.config.telegramBotToken &&
          targetChatId
        ) {
          void sendTelegramComplaintAlert({
            botToken: this.config.telegramBotToken,
            chatId: targetChatId,
            complaint,
            channelMode: 'whatsapp-bot',
          })
            .then(() => {
              complaint.telegramSent = true;
              this.tickets = saveTickets(this.tenantUid, this.tickets);
              this.broadcast({ type: 'tickets:update', payload: this.tickets });
            })
            .catch(() => {});
        }
      }
    } catch (err) {
      this.log(
        'SYSTEM',
        'warn',
        `WhatsApp AI Bot reply failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  getPaymentsState(): {
    payments: PaymentTransactionRecord[];
    smsInbox: PaymentSmsInboxRecord[];
  } {
    return {
      payments: this.payments,
      smsInbox: this.paymentSmsInbox,
    };
  }

  private broadcastPaymentsUpdate(): void {
    this.broadcast({
      type: 'payments:update',
      payload: this.payments,
    });
    this.broadcast({
      type: 'payment_sms:update',
      payload: this.paymentSmsInbox,
    });
  }

  async ingestPaymentSms(params: {
    rawText: string;
    senderHeader?: string;
  }): Promise<{
    parsed: boolean;
    smsRecord?: PaymentSmsInboxRecord;
    matchedPayment?: PaymentTransactionRecord;
    message: string;
  }> {
    const rawText = String(params.rawText || '').trim();
    if (!rawText) {
      throw new Error('SMS text is required.');
    }
    const parsed = parseMobileBankingSms(rawText, params.senderHeader);
    if (!parsed) {
      return {
        parsed: false,
        message: 'Could not extract a valid bKash/Nagad/Rocket TrxID from this SMS.',
      };
    }

    const existingSms = this.paymentSmsInbox.find(
      (s) => normalizeTrxId(s.trxId) === parsed.trxId
    );
    const nowIso = new Date().toISOString();
    let smsRecord: PaymentSmsInboxRecord;
    if (existingSms) {
      smsRecord = existingSms;
    } else {
      smsRecord = {
        id: `sms_${crypto.randomBytes(5).toString('hex')}`,
        provider: parsed.provider,
        trxId: parsed.trxId,
        amount: parsed.amount,
        senderPhone: parsed.senderPhone,
        rawText: rawText.slice(0, 500),
        receivedAt: nowIso,
      };
      this.paymentSmsInbox = savePaymentSmsInbox(this.tenantUid, [
        smsRecord,
        ...this.paymentSmsInbox,
      ]);
    }

    const pendingMatch = this.payments.find(
      (p) =>
        normalizeTrxId(p.trxId) === parsed.trxId && p.status === 'pending'
    );

    let matchedPayment: PaymentTransactionRecord | undefined;
    if (pendingMatch) {
      const updated = this.payments.map((p) =>
        p.id === pendingMatch.id
          ? {
              ...p,
              provider: parsed.provider,
              amount: (p.amount ?? 0) > 0 ? p.amount : parsed.amount,
              matchedSmsId: smsRecord.id,
              verifiedAt: nowIso,
              updatedAt: nowIso,
              status: 'verified' as const,
            }
          : p
      );
      this.payments = savePayments(this.tenantUid, updated);
      this.paymentSmsInbox = savePaymentSmsInbox(
        this.tenantUid,
        this.paymentSmsInbox.map((s) =>
          s.id === smsRecord.id ? { ...s, matchedPaymentId: pendingMatch.id } : s
        )
      );
      matchedPayment = await this.finalizeVerifiedPayment(pendingMatch.id);
    } else {
      this.broadcastPaymentsUpdate();
    }

    this.log(
      'SYSTEM',
      'info',
      `Payment SMS ingested (${parsed.provider.toUpperCase()} TrxID ${parsed.trxId}, ৳${parsed.amount || '?'})${matchedPayment ? ` -> matched ${matchedPayment.username || matchedPayment.customerName || matchedPayment.id}` : ''}`
    );

    return {
      parsed: true,
      smsRecord,
      ...(matchedPayment ? { matchedPayment } : {}),
      message: matchedPayment
        ? `SMS matched pending payment ${parsed.trxId} (${matchedPayment.status}).`
        : `Saved ${parsed.provider.toUpperCase()} SMS TrxID ${parsed.trxId} (৳${parsed.amount || 0}) to verification pool.`,
    };
  }

  async submitCustomerPayment(params: {
    trxId: string;
    provider?: PaymentProvider | string;
    amount?: number;
    customerName?: string;
    username?: string;
    customerPhone?: string;
    source: 'whatsapp' | 'voice' | 'manual';
    rawText?: string;
  }): Promise<{
    payment: PaymentTransactionRecord;
    autoVerified: boolean;
    reconnected: boolean;
    message: string;
  }> {
    const trxId = normalizeTrxId(params.trxId);
    if (!trxId || trxId.length < 6) {
      throw new Error('A valid TrxID (at least 6 characters) is required.');
    }

    const rawProv = String(params.provider || '').toLowerCase().trim();
    const provider: PaymentProvider =
      rawProv === 'nagad' || rawProv === 'rocket' ? rawProv : 'bkash';

    // Lookup SmartISP customer by username or phone if any details are missing
    const lookupHint = params.username || params.customerPhone || '';
    const matchedCust = lookupHint
      ? searchSmartIspCustomers(lookupHint, this.smartIspCustomers)[0]
      : undefined;

    const existing = this.payments.find(
      (p) => normalizeTrxId(p.trxId) === trxId
    );
    const nowIso = new Date().toISOString();

    let payment: PaymentTransactionRecord;
    if (existing) {
      payment = {
        ...existing,
        username: params.username || existing.username || matchedCust?.username,
        customerName:
          params.customerName || existing.customerName || matchedCust?.name,
        customerPhone:
          params.customerPhone ||
          existing.customerPhone ||
          matchedCust?.phoneNumber,
        amount:
          params.amount && params.amount > 0 ? params.amount : existing.amount,
      };
      this.payments = savePayments(
        this.tenantUid,
        this.payments.map((p) => (p.id === existing.id ? payment : p))
      );
    } else {
      payment = {
        id: `pay_${crypto.randomBytes(5).toString('hex')}`,
        provider,
        trxId,
        amount:
          params.amount && Number.isFinite(params.amount) && params.amount > 0
            ? Math.round(params.amount)
            : 0,
        ...(params.customerName || matchedCust?.name
          ? { customerName: params.customerName || matchedCust?.name }
          : {}),
        ...(params.username || matchedCust?.username
          ? { username: params.username || matchedCust?.username }
          : {}),
        ...(params.customerPhone || matchedCust?.phoneNumber
          ? { customerPhone: params.customerPhone || matchedCust?.phoneNumber }
          : {}),
        source: params.source,
        status: 'pending',
        ...(params.rawText ? { rawText: params.rawText.slice(0, 300) } : {}),
        createdAt: nowIso,
      };
      this.payments = savePayments(this.tenantUid, [payment, ...this.payments]);
    }

    // Check SMS inbox for matching TrxID
    const matchedSms = this.paymentSmsInbox.find(
      (s) => normalizeTrxId(s.trxId) === trxId
    );

    if (matchedSms && payment.status === 'pending') {
      this.payments = savePayments(
        this.tenantUid,
        this.payments.map((p) =>
          p.id === payment.id
            ? {
                ...p,
                provider: matchedSms.provider,
                amount: (p.amount ?? 0) > 0 ? p.amount : matchedSms.amount,
                matchedSmsId: matchedSms.id,
                verifiedAt: nowIso,
                updatedAt: nowIso,
                status: 'verified',
              }
            : p
        )
      );
      this.paymentSmsInbox = savePaymentSmsInbox(
        this.tenantUid,
        this.paymentSmsInbox.map((s) =>
          s.id === matchedSms.id ? { ...s, matchedPaymentId: payment.id } : s
        )
      );
      payment = await this.finalizeVerifiedPayment(
        payment.id,
        undefined,
        !this.config.mikrotik?.autoReconnectOnPayment
      );
      return {
        payment,
        autoVerified: true,
        reconnected: payment.status === 'reconnected',
        message:
          payment.status === 'reconnected'
            ? `Payment ${trxId} auto-verified against SMS and PPPoE ${payment.username} reconnected!`
            : `Payment ${trxId} auto-verified against SMS (${payment.amount || 0} BDT).`,
      };
    }

    this.broadcastPaymentsUpdate();
    this.log(
      'SYSTEM',
      'info',
      `Logged ${provider.toUpperCase()} payment ${trxId} (${payment.status}) from ${params.source}`
    );
    return {
      payment,
      autoVerified: payment.status === 'verified' || payment.status === 'reconnected',
      reconnected: payment.status === 'reconnected',
      message:
        payment.status === 'pending'
          ? `Payment TrxID ${trxId} queued for verification.`
          : `Payment TrxID ${trxId} already ${payment.status}.`,
    };
  }

  private async finalizeVerifiedPayment(
    paymentId: string,
    overrideUsername?: string,
    skipMikrotikReconnect = false
  ): Promise<PaymentTransactionRecord> {
    const payment = this.payments.find((p) => p.id === paymentId);
    if (!payment) {
      throw new Error('Payment record not found.');
    }

    let resolvedUsername =
      overrideUsername?.trim() || payment.username?.trim() || '';
    if (!resolvedUsername && payment.customerPhone) {
      const hit = searchSmartIspCustomers(
        payment.customerPhone,
        this.smartIspCustomers
      )[0];
      if (hit?.username && hit.username !== '-') {
        resolvedUsername = hit.username;
      }
    }

    let finalStatus: PaymentTransactionRecord['status'] = 'verified';
    let mikrotikMessage: string | undefined;

    if (
      !skipMikrotikReconnect &&
      this.config.mikrotik?.enabled &&
      resolvedUsername
    ) {
      try {
        const res = await setMikrotikSecretDisabled(
          this.config.mikrotik,
          resolvedUsername,
          false
        );
        finalStatus = 'reconnected';
        mikrotikMessage = res.message;
      } catch (err) {
        mikrotikMessage = `MikroTik reconnect failed: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const nowIso = new Date().toISOString();
    const updatedPayment: PaymentTransactionRecord = {
      ...payment,
      ...(resolvedUsername ? { username: resolvedUsername } : {}),
      status: finalStatus,
      verifiedAt: payment.verifiedAt || nowIso,
      ...(finalStatus === 'reconnected' ? { reconnectedAt: nowIso } : {}),
      ...(mikrotikMessage ? { mikrotikMessage } : {}),
    };

    this.payments = savePayments(
      this.tenantUid,
      this.payments.map((p) => (p.id === paymentId ? updatedPayment : p))
    );

    // Mark matching campaign contacts as already_paid so reminders stop automatically
    const targetPhoneKey = normalizePhoneKey(payment.customerPhone || '');
    const targetUserLower = resolvedUsername.toLowerCase();
    let campaignChanged = false;
    const nextContacts = this.campaign.contacts.map((c) => {
      const phoneMatch =
        targetPhoneKey.length >= 8 &&
        normalizePhoneKey(c.phoneNumber) === targetPhoneKey;
      const userMatch =
        targetUserLower && c.username.trim().toLowerCase() === targetUserLower;
      if (
        (phoneMatch || userMatch) &&
        c.status !== 'completed' &&
        c.status !== 'skipped'
      ) {
        campaignChanged = true;
        return {
          ...c,
          status: 'completed' as const,
          outcomeTag: 'already_paid' as const,
          nextRetryAt: null,
          lastResult: `Verified ${payment.provider.toUpperCase()} TrxID ${payment.trxId}`,
        };
      }
      return c;
    });
    if (campaignChanged) {
      this.campaign = saveCampaign(this.tenantUid, {
        ...this.campaign,
        contacts: nextContacts,
      });
      this.broadcastCampaignUpdate();
    }

    this.broadcastPaymentsUpdate();

    if (
      this.config.telegramEnabled &&
      this.config.telegramBotToken &&
      this.config.telegramChatId
    ) {
      void sendTelegramPaymentAlert({
        botToken: this.config.telegramBotToken,
        chatId: this.config.telegramChatId,
        provider: updatedPayment.provider,
        trxId: updatedPayment.trxId,
        amount: updatedPayment.amount ?? 0,
        username: updatedPayment.username,
        customerName: updatedPayment.customerName,
        phoneNumber: updatedPayment.customerPhone,
        status: updatedPayment.status,
        mikrotikResult: mikrotikMessage,
      }).catch(() => {});
    }

    if (
      updatedPayment.customerPhone &&
      (this.whatsappSession.isConnected() ||
        Boolean(this.config.messaging?.whatsappWebhookUrl?.trim()))
    ) {
      const biz = this.config.trainerProfile.businessName?.trim() || 'ISP Support';
      const waText =
        updatedPayment.status === 'reconnected'
          ? `ধন্যবাদ${updatedPayment.customerName ? ` ${updatedPayment.customerName}` : ''}! আপনার ${updatedPayment.provider.toUpperCase()} পেমেন্ট (TrxID: ${updatedPayment.trxId}${updatedPayment.amount ? `, ৳${updatedPayment.amount}` : ''}) ভেরিফাই হয়েছে এবং আপনার সংযোগ (${updatedPayment.username}) চালু করা হয়েছে। — ${biz}`
          : `ধন্যবাদ${updatedPayment.customerName ? ` ${updatedPayment.customerName}` : ''}! আপনার ${updatedPayment.provider.toUpperCase()} পেমেন্ট (TrxID: ${updatedPayment.trxId}${updatedPayment.amount ? `, ৳${updatedPayment.amount}` : ''}) সফলভাবে ভেরিফাই হয়েছে। — ${biz}`;
      void this.sendCustomerMessage({
        channel: 'whatsapp',
        phoneNumber: updatedPayment.customerPhone,
        customerName: updatedPayment.customerName,
        username: updatedPayment.username,
        text: waText,
      }).catch(() => {});
    }

    return updatedPayment;
  }

  async verifyAndReconnectPayment(
    paymentId: string,
    overrideUsername?: string
  ): Promise<{
    payment: PaymentTransactionRecord;
    payments: PaymentTransactionRecord[];
    smsInbox: PaymentSmsInboxRecord[];
  }> {
    const payment = await this.finalizeVerifiedPayment(
      paymentId,
      overrideUsername,
      false
    );
    return {
      payment,
      payments: this.payments,
      smsInbox: this.paymentSmsInbox,
    };
  }

  rejectPayment(paymentId: string): {
    payments: PaymentTransactionRecord[];
    smsInbox: PaymentSmsInboxRecord[];
  } {
    const exists = this.payments.some((p) => p.id === paymentId);
    if (!exists) {
      throw new Error('Payment record not found.');
    }
    this.payments = savePayments(
      this.tenantUid,
      this.payments.map((p) =>
        p.id === paymentId ? { ...p, status: 'rejected' } : p
      )
    );
    this.broadcastPaymentsUpdate();
    return this.getPaymentsState();
  }

  async runPopOutageDetector(triggeredBySync = false): Promise<{
    scannedZones: number;
    alertsTriggered: number;
    alerts: Array<{
      zone: string;
      offlineCount: number;
      totalCount: number;
      offlinePercent: number;
      losCount: number;
    }>;
  }> {
    const cfg = this.config.outageDetector;
    if (triggeredBySync && cfg?.enabled === false) {
      return { scannedZones: 0, alertsTriggered: 0, alerts: [] };
    }
    const minCount = cfg?.minOfflineCount ?? 4;
    const minPct = cfg?.minOfflinePercent ?? 45;
    const cooldownMs = (cfg?.cooldownMinutes ?? 30) * 60_000;

    const byZone = new Map<
      string,
      { total: number; offline: number; los: number; sampleUsers: string[] }
    >();
    for (const c of this.smartIspCustomers) {
      if (c.status === 'disabled' || c.status === 'expired') continue;
      const zone = (c.zone || 'General').trim() || 'General';
      let bucket = byZone.get(zone);
      if (!bucket) {
        bucket = { total: 0, offline: 0, los: 0, sampleUsers: [] };
        byZone.set(zone, bucket);
      }
      bucket.total += 1;
      const isOff =
        c.onlineStatus === 'offline' ||
        c.onuStatus === 'los' ||
        c.onuStatus === 'offline';
      if (isOff) {
        bucket.offline += 1;
        if (c.onuStatus === 'los') bucket.los += 1;
        if (bucket.sampleUsers.length < 8 && c.username) {
          bucket.sampleUsers.push(c.username);
        }
      }
    }

    const alerts: Array<{
      zone: string;
      offlineCount: number;
      totalCount: number;
      offlinePercent: number;
      losCount: number;
    }> = [];
    const nowMs = Date.now();

    for (const [zone, stats] of byZone.entries()) {
      if (stats.total === 0) continue;
      const pct = Math.round((stats.offline / stats.total) * 100);
      if (stats.offline < minCount || pct < minPct) continue;

      const zoneKey = zone.toLowerCase();
      const lastSent = this.lastPopAlertByZone.get(zoneKey) || 0;
      if (triggeredBySync && nowMs - lastSent < cooldownMs) {
        continue;
      }
      this.lastPopAlertByZone.set(zoneKey, nowMs);

      alerts.push({
        zone,
        offlineCount: stats.offline,
        totalCount: stats.total,
        offlinePercent: pct,
        losCount: stats.los,
      });

      this.log(
        'SYSTEM',
        'warn',
        `POP/OLT Outage Detected in ${zone}: ${stats.offline}/${stats.total} offline (${pct}%)`
      );

      if (cfg?.autoEnableOutageNotice) {
        this.updateOutageNotice({
          enabled: true,
          area: zone,
          message: `${zone} এলাকায় মেইন ফাইবার লাইন বা POP-এ সাময়িক সমস্যা দেখা দিয়েছে। আমাদের টেকনিক্যাল টিম দ্রুত সমাধানের কাজ করছে।`,
          eta: this.config.outageNotice?.eta || '১–২ ঘণ্টার মধ্যে সমাধান হতে পারে',
        });
        if (cfg.autoBroadcastWhatsApp) {
          void this.broadcastOutageWhatsApp().catch(() => {});
        }
      }

      if (
        this.config.telegramEnabled &&
        this.config.telegramBotToken &&
        this.config.telegramChatId
      ) {
        void sendTelegramPopOutageAlert({
          botToken: this.config.telegramBotToken,
          chatId: this.config.telegramChatId,
          zone,
          offlineCount: stats.offline,
          totalCount: stats.total,
          offlinePercent: pct,
          losCount: stats.los,
          autoOutageEnabled: Boolean(cfg?.autoEnableOutageNotice),
          sampleUsernames: stats.sampleUsers,
        }).catch(() => {});
      }
    }

    return {
      scannedZones: byZone.size,
      alertsTriggered: alerts.length,
      alerts,
    };
  }

  getPublicBookingData(): PublicBookingPageData {
    return {
      uid: this.tenantUid,
      businessName:
        this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP',
      coverageAreas: this.config.coverageAreas || [],
      ispPackages: (this.config.ispPackages || []).filter((p) => p.active),
      ...(this.config.messaging?.bkashMerchantNumber
        ? { bkashMerchantNumber: this.config.messaging.bkashMerchantNumber }
        : {}),
      ...(this.config.messaging?.nagadNumber
        ? { nagadNumber: this.config.messaging.nagadNumber }
        : {}),
    };
  }

  async createPublicBookingLead(payload: {
    name: string;
    phoneNumber: string;
    area: string;
    address: string;
    packageName?: string;
    notes?: string;
  }): Promise<{ ticketId: string; coveredArea: boolean; assignedTechnician?: string }> {
    const cleanName = String(payload.name || '').trim().slice(0, 80);
    const cleanPhone = normalizePhoneNumber(String(payload.phoneNumber || '').trim());
    const cleanArea = String(payload.area || '').trim().slice(0, 80);
    const cleanAddress = String(payload.address || '').trim().slice(0, 200);
    const cleanPackage = String(payload.packageName || '').trim().slice(0, 80);
    const cleanNotes = String(payload.notes || '').trim().slice(0, 250);

    if (!cleanName || cleanName.length < 2) {
      throw new Error('Customer name is required.');
    }
    if (!cleanPhone || cleanPhone.replace(/\D/g, '').length < 8) {
      throw new Error('Valid mobile phone number is required.');
    }
    if (!cleanArea && !cleanAddress) {
      throw new Error('Area / location is required.');
    }

    const coveredArea = (this.config.coverageAreas || []).some((a) => {
      const al = a.toLowerCase();
      const target = `${cleanArea} ${cleanAddress}`.toLowerCase();
      return target.includes(al) || al.includes(cleanArea.toLowerCase());
    });

    const zoneRule = this.resolveZoneRoute(`${cleanArea} ${cleanAddress}`);
    const summaryParts = [
      `Public Booking Lead${cleanPackage ? ` — Pkg: ${cleanPackage}` : ''}`,
      `Area: ${cleanArea || cleanAddress}`,
      ...(cleanNotes ? [`Note: ${cleanNotes}`] : []),
    ];

    const complaint: ComplaintRecord = {
      id: crypto.randomBytes(5).toString('hex'),
      callId: 'public-booking',
      callerNumber: cleanPhone,
      customerName: cleanName,
      phoneNumber: cleanPhone,
      address: cleanAddress || cleanArea,
      category: 'sales_lead',
      severity: 'high',
      summary: summaryParts.join(' | '),
      status: 'open',
      ...(zoneRule?.technicianName
        ? { assignedTechnician: zoneRule.technicianName }
        : {}),
      ...(zoneRule?.phoneNumber
        ? { assignedTechnicianPhone: zoneRule.phoneNumber }
        : {}),
      telegramSent: false,
      createdAt: new Date().toISOString(),
    };

    this.tickets = saveTickets(this.tenantUid, [complaint, ...this.tickets]);
    this.broadcast({ type: 'tickets:update', payload: this.tickets });
    this.broadcast({ type: 'complaint:logged', payload: complaint });
    this.log(
      'SYSTEM',
      'info',
      `New Public Booking Lead #${complaint.id.slice(-6).toUpperCase()}: ${cleanName} (${cleanPhone}, ${cleanArea})`
    );

    const targetChatId =
      zoneRule?.telegramChatId?.trim() || this.config.telegramChatId;
    if (
      this.config.telegramEnabled &&
      this.config.telegramBotToken &&
      targetChatId
    ) {
      void sendTelegramComplaintAlert({
        botToken: this.config.telegramBotToken,
        chatId: targetChatId,
        complaint,
        channelMode: 'whatsapp-bot',
      })
        .then(() => {
          complaint.telegramSent = true;
          this.tickets = saveTickets(this.tenantUid, this.tickets);
          this.broadcast({ type: 'tickets:update', payload: this.tickets });
        })
        .catch(() => {});
    }

    if (
      this.whatsappSession.isConnected() ||
      Boolean(this.config.messaging?.whatsappWebhookUrl?.trim())
    ) {
      const biz = this.config.trainerProfile.businessName?.trim() || 'ISP Support';
      const shortId = complaint.id.slice(-6).toUpperCase();
      const waMsg = `আসসালামু আলাইকুম ${cleanName}, ${biz}-এ নতুন ইন্টারনেট সংযোগের আবেদন (#${shortId}${cleanPackage ? `, ${cleanPackage}` : ''}) গ্রহণ করা হয়েছে। আমাদের ফিল্ড টিম শীঘ্রই আপনার সাথে যোগাযোগ করবে।`;
      void this.sendCustomerMessage({
        channel: 'whatsapp',
        phoneNumber: cleanPhone,
        customerName: cleanName,
        text: waMsg,
      }).catch(() => {});
    }

    return {
      ticketId: complaint.id,
      coveredArea,
      ...(zoneRule?.technicianName
        ? { assignedTechnician: zoneRule.technicianName }
        : {}),
    };
  }

  async broadcastOutageWhatsApp(): Promise<{
    matchedCount: number;
    started: boolean;
    message: string;
  }> {
    if (!this.config.outageNotice?.enabled) {
      throw new Error('Enable Area Outage Broadcast first before sending WhatsApp notices.');
    }
    const canSendWa =
      this.whatsappSession.isConnected() ||
      Boolean(this.config.messaging?.whatsappWebhookUrl?.trim());
    if (!canSendWa) {
      throw new Error(
        'Connect WhatsApp QR in Configuration (or configure a WhatsApp Webhook) before bulk broadcasting.'
      );
    }

    const areaRaw = (this.config.outageNotice.area || '').trim();
    const areaLower = areaRaw.toLowerCase();
    const areaTokens = areaLower
      .split(/[\s,/|-]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);

    const targets: Array<{
      name: string;
      username: string;
      phoneNumber: string;
      zone?: string;
    }> = [];
    const seenPhones = new Set<string>();

    const matchesArea = (zoneOrNote?: string): boolean => {
      if (!areaLower) return true;
      const hay = (zoneOrNote || '').toLowerCase();
      if (!hay) return false;
      if (hay.includes(areaLower)) return true;
      return areaTokens.some((tok) => hay.includes(tok));
    };

    for (const c of this.smartIspCustomers) {
      if (!c.phoneNumber || c.status === 'disabled') continue;
      if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) continue;
      const pk = normalizePhoneKey(c.phoneNumber);
      if (pk.length < 8 || seenPhones.has(pk)) continue;
      if (!matchesArea(c.zone)) continue;
      seenPhones.add(pk);
      targets.push({
        name: c.name,
        username: c.username,
        phoneNumber: c.phoneNumber,
        zone: c.zone,
      });
    }

    for (const c of this.campaign.contacts) {
      if (!c.phoneNumber) continue;
      if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) continue;
      const pk = normalizePhoneKey(c.phoneNumber);
      if (pk.length < 8 || seenPhones.has(pk)) continue;
      if (!matchesArea(c.notes || c.name)) continue;
      seenPhones.add(pk);
      targets.push({
        name: c.name,
        username: c.username,
        phoneNumber: c.phoneNumber,
      });
    }

    if (targets.length === 0) {
      throw new Error(
        areaRaw
          ? `No synced customers found matching zone "${areaRaw}". Sync customers with zones or leave Area blank to target all active customers.`
          : 'No active customers with valid phone numbers found.'
      );
    }

    const batch = targets.slice(0, 200);
    const biz = this.config.trainerProfile.businessName?.trim() || 'ISP Support';
    const areaLabel = areaRaw ? ` (${areaRaw})` : '';
    const etaPart = this.config.outageNotice.eta
      ? `\nসম্ভাব্য সমাধান (ETA): ${this.config.outageNotice.eta}`
      : '';

    void (async () => {
      let sentCount = 0;
      for (const target of batch) {
        if (
          !this.whatsappSession.isConnected() &&
          !this.config.messaging?.whatsappWebhookUrl?.trim()
        ) {
          break;
        }
        const text = `প্রিয় ${target.name}${areaLabel},\n${this.config.outageNotice.message}${etaPart}\nসাময়িক অসুবিধার জন্য আন্তরিকভাবে দুঃখিত। — ${biz}`;
        try {
          const res = await this.sendCustomerMessage({
            channel: 'whatsapp',
            phoneNumber: target.phoneNumber,
            customerName: target.name,
            username: target.username,
            text,
          });
          if (res.status === 'sent') sentCount++;
        } catch {
          // continue batch
        }
        await new Promise((r) => setTimeout(r, 1200));
      }
      this.log(
        'SYSTEM',
        'info',
        `Outage WhatsApp broadcast finished: ${sentCount}/${batch.length} delivered${areaLabel}`
      );
    })();

    const noticeMsg = `Started WhatsApp outage broadcast to ${batch.length} customer(s)${areaLabel} (throttled ~1.2s/msg).`;
    this.log('SYSTEM', 'info', noticeMsg);
    return {
      matchedCount: batch.length,
      started: true,
      message: noticeMsg,
    };
  }

  private getFunnelSentPath(): string {
    return path.join(getTenantDir(this.tenantUid), 'funnel-sent.json');
  }

  private loadFunnelSentMap(): Record<string, string> {
    const filePath = this.getFunnelSentPath();
    if (!fs.existsSync(filePath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      return parsed && typeof parsed === 'object'
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  }

  private saveFunnelSentMap(map: Record<string, string>): void {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const pruned: Record<string, string> = {};
    for (const [k, iso] of Object.entries(map)) {
      const ts = Date.parse(iso);
      if (Number.isFinite(ts) && ts >= cutoff) {
        pruned[k] = iso;
      }
    }
    fs.writeFileSync(this.getFunnelSentPath(), JSON.stringify(pruned, null, 2), {
      mode: 0o600,
    });
  }

  async runSmartReminderFunnel(manualTrigger = false): Promise<{
    scanned: number;
    waSent: number;
    smsSent: number;
    voiceDueCount: number;
  }> {
    const msgCfg = this.config.messaging;
    if (!manualTrigger && !msgCfg?.reminderFunnelEnabled) {
      return { scanned: 0, waSent: 0, smsSent: 0, voiceDueCount: 0 };
    }

    const waReady =
      this.whatsappSession.isConnected() ||
      Boolean(msgCfg?.whatsappWebhookUrl?.trim());
    const smsReady = Boolean(msgCfg?.smsGatewayUrl?.trim());
    const waDays = msgCfg?.reminderWaDaysBefore ?? 3;
    const smsDays = msgCfg?.reminderSmsDaysBefore ?? 1;
    const todayKey = getBstDateKey(new Date()) || new Date().toISOString().slice(0, 10);
    const sentMap = this.loadFunnelSentMap();

    const pool: Array<{
      name: string;
      username: string;
      phoneNumber: string;
      expiredDate: string;
      remainingDays: number | null;
      status: string;
      billAmount?: string;
      packageName?: string;
    }> = [];
    const seen = new Set<string>();

    for (const c of this.smartIspCustomers) {
      if (!c.phoneNumber || c.status === 'disabled') continue;
      if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) continue;
      const pk = normalizePhoneKey(c.phoneNumber);
      if (pk.length < 8 || seen.has(pk)) continue;
      seen.add(pk);
      pool.push({
        name: c.name,
        username: c.username,
        phoneNumber: c.phoneNumber,
        expiredDate: c.expiredDate,
        remainingDays: resolveEffectiveRemainingDays(c.remainingDays, c.expiredDate),
        status: c.status,
        billAmount: c.dueAmount || c.billAmount,
        packageName: c.packageName,
      });
    }

    for (const c of this.campaign.contacts) {
      if (!c.phoneNumber || c.outcomeTag === 'already_paid' || c.outcomeTag === 'dnd') {
        continue;
      }
      if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) continue;
      const pk = normalizePhoneKey(c.phoneNumber);
      if (pk.length < 8 || seen.has(pk)) continue;
      seen.add(pk);
      pool.push({
        name: c.name,
        username: c.username,
        phoneNumber: c.phoneNumber,
        expiredDate: c.expiredDate,
        remainingDays: resolveEffectiveRemainingDays(c.remainingDays, c.expiredDate),
        status: c.status === 'completed' ? 'active' : 'expired',
        billAmount: c.billAmount,
      });
    }

    let waSent = 0;
    let smsSent = 0;
    let voiceDueCount = 0;
    const maxSendsPerRun = manualTrigger ? 35 : 15;

    for (const item of pool) {
      const rem = item.remainingDays;
      const isExpired =
        item.status === 'expired' || (rem !== null && rem <= 0);
      if (isExpired) {
        voiceDueCount++;
      }
      const pk = normalizePhoneKey(item.phoneNumber);

      if (
        waReady &&
        waSent < maxSendsPerRun &&
        rem !== null &&
        rem > 0 &&
        rem <= waDays
      ) {
        const dedupKey = `${todayKey}:wa:${pk}`;
        if (!sentMap[dedupKey]) {
          try {
            const log = await this.sendCustomerMessage({
              channel: 'whatsapp',
              phoneNumber: item.phoneNumber,
              customerName: item.name,
              username: item.username,
              templateKind: 'payment',
              templateCtx: {
                packageName: item.packageName,
                bill: item.billAmount,
                due: item.billAmount,
                expiredDate: item.expiredDate,
              },
            });
            if (log.status === 'sent') {
              sentMap[dedupKey] = new Date().toISOString();
              waSent++;
              await new Promise((r) => setTimeout(r, 600));
            }
          } catch {
            // continue to next customer
          }
        }
      }

      if (
        smsReady &&
        smsSent < maxSendsPerRun &&
        rem !== null &&
        rem >= 0 &&
        rem <= smsDays
      ) {
        const dedupKey = `${todayKey}:sms:${pk}`;
        if (!sentMap[dedupKey]) {
          try {
            const log = await this.sendCustomerMessage({
              channel: 'sms',
              phoneNumber: item.phoneNumber,
              customerName: item.name,
              username: item.username,
              templateKind: 'payment',
              templateCtx: {
                packageName: item.packageName,
                bill: item.billAmount,
                due: item.billAmount,
                expiredDate: item.expiredDate,
              },
            });
            if (log.status === 'sent') {
              sentMap[dedupKey] = new Date().toISOString();
              smsSent++;
              await new Promise((r) => setTimeout(r, 300));
            }
          } catch {
            // continue to next customer
          }
        }
      }
    }

    this.saveFunnelSentMap(sentMap);
    if (manualTrigger || waSent > 0 || smsSent > 0) {
      this.log(
        'SYSTEM',
        'info',
        `Smart Funnel (${manualTrigger ? 'manual' : 'auto'}): scanned ${pool.length}, WA sent=${waSent}, SMS sent=${smsSent}, Voice-due=${voiceDueCount}`
      );
    }

    return {
      scanned: pool.length,
      waSent,
      smsSent,
      voiceDueCount,
    };
  }

  async dialTicketFollowUp(ticketId: string): Promise<{ ok: boolean; message: string }> {
    const ticket = this.tickets.find((t) => t.id === ticketId);
    if (!ticket) {
      throw new Error('Ticket not found.');
    }
    const targetPhone = normalizePhoneNumber(
      ticket.phoneNumber || ticket.callerNumber
    );
    if (!targetPhone) {
      throw new Error('No valid customer phone number on this ticket.');
    }
    if (isPhoneInDndList(targetPhone, this.config.dndNumbers)) {
      throw new Error('This phone number is on your DND / Blacklist.');
    }
    if (this.activeCall) {
      throw new Error('Another call is already active. Wait until it finishes.');
    }
    const sipSnap = this.sipClient.getStatusSnapshot();
    if (sipSnap.sipState !== 'registered') {
      throw new Error('SIP trunk is not registered yet.');
    }

    this.tickets = updateTicketInList(this.tenantUid, this.tickets, ticketId, {
      followUpCalledAt: new Date().toISOString(),
    });
    this.broadcast({ type: 'tickets:update', payload: this.tickets });

    const syntheticContact: CampaignContact = {
      id: `fu_${ticket.id}`,
      name: ticket.customerName || targetPhone,
      username: ticket.category,
      phoneNumber: targetPhone,
      expiredDate: 'Support Follow-Up',
      status: 'pending',
      attempts: 0,
    };

    void this.dialSingleCampaignContact(syntheticContact, {
      isFollowUp: true,
      followUpContext: ticket.summary,
      skipCampaignPersistence: true,
    });

    return {
      ok: true,
      message: `Dialing ${syntheticContact.name} (${targetPhone}) for resolution follow-up.`,
    };
  }

  async dialContactNow(contactId: string): Promise<{ ok: boolean; message: string }> {
    const contact = this.campaign.contacts.find((c) => c.id === contactId);
    if (!contact) {
      throw new Error('Contact not found.');
    }
    if (isPhoneInDndList(contact.phoneNumber, this.config.dndNumbers)) {
      throw new Error('This phone number is on your DND / Blacklist.');
    }
    if (this.activeCall) {
      throw new Error('Another call is already active. Wait until it finishes.');
    }
    const sipSnap = this.sipClient.getStatusSnapshot();
    if (sipSnap.sipState !== 'registered') {
      throw new Error('SIP extension is not registered yet.');
    }
    if (this.activeTenant && this.activeTenant.plan === 'expired') {
      throw new Error('Trial or license expired.');
    }

    void this.dialSingleCampaignContact(contact);
    return {
      ok: true,
      message: `Dialing ${contact.name} (${contact.phoneNumber}) now.`,
    };
  }

  async dialManualNumber(params: {
    phoneNumber: string;
    customerName?: string;
    topic?: string;
    bypassDnd?: boolean;
  }): Promise<{ ok: boolean; message: string; matchedCustomer?: string }> {
    const cleanPhone = normalizePhoneNumber(params.phoneNumber || '');
    if (!cleanPhone) {
      throw new Error('Enter a valid phone number or extension to dial.');
    }
    if (!params.bypassDnd && isPhoneInDndList(cleanPhone, this.config.dndNumbers)) {
      throw new Error(
        'This number is in your DND / Blacklist. Remove it from DND or enable DND override to call.'
      );
    }
    if (this.activeCall) {
      throw new Error('Another call is already active. Wait until it finishes.');
    }
    const sipSnap = this.sipClient.getStatusSnapshot();
    if (sipSnap.sipState !== 'registered') {
      throw new Error('SIP trunk is not registered yet.');
    }
    if (this.activeTenant && this.activeTenant.plan === 'expired') {
      throw new Error('Trial or license expired.');
    }

    const panelMatch = searchSmartIspCustomers(
      cleanPhone,
      this.smartIspCustomers
    )[0];
    const campaignMatch = lookupCustomerByPhone(cleanPhone, this.campaign.contacts);
    const matchedName =
      params.customerName?.trim() ||
      panelMatch?.name ||
      campaignMatch?.name ||
      cleanPhone;
    const matchedUsername =
      panelMatch?.username || campaignMatch?.username || '-';
    const matchedBill =
      panelMatch?.dueAmount ||
      panelMatch?.billAmount ||
      campaignMatch?.billAmount ||
      undefined;
    const matchedExpiredDate =
      panelMatch?.expiredDate || campaignMatch?.expiredDate || 'Active';
    const manualTopic =
      params.topic?.trim() ||
      'Speak politely with the customer, assist with their internet service or billing question, and help them clearly.';

    const syntheticContact: CampaignContact = {
      id: `manual_${crypto.randomBytes(4).toString('hex')}`,
      name: matchedName,
      username: matchedUsername,
      phoneNumber: cleanPhone,
      expiredDate: matchedExpiredDate,
      billAmount: matchedBill,
      remainingDays: panelMatch?.remainingDays ?? campaignMatch?.remainingDays ?? null,
      status: 'pending',
      attempts: 0,
    };

    void this.dialSingleCampaignContact(syntheticContact, {
      manualTopic,
      skipCampaignPersistence: true,
    });

    return {
      ok: true,
      message: `Dialing ${matchedName} (${cleanPhone}) via SIP trunk...`,
      matchedCustomer:
        panelMatch?.name || campaignMatch?.name || undefined,
    };
  }

  scheduleManualCallback(params: {
    contactId?: string;
    phoneNumber?: string;
    name?: string;
    delayMinutes: number;
    note?: string;
  }): CampaignState {
    const mins = Math.max(1, Math.min(24 * 60, Math.round(Number(params.delayMinutes) || 15)));
    const cbAt = new Date(Date.now() + mins * 60_000).toISOString();
    const noteText =
      params.note?.trim() || `Manual callback scheduled (${formatBstTime(cbAt)} BST)`;

    if (params.contactId) {
      const target = this.campaign.contacts.find((c) => c.id === params.contactId);
      if (!target) throw new Error('Contact not found.');
      this.updateContactRecord(target.id, {
        status: 'pending',
        outcomeTag: 'callback_requested',
        nextRetryAt: cbAt,
        lastResult: noteText,
      });
      this.log('SYSTEM', 'info', `Scheduled callback for ${target.name} in ${mins}m`);
      return this.campaign;
    }

    const phone = normalizePhoneNumber(params.phoneNumber || '');
    if (!phone) throw new Error('Enter a valid phone number.');

    const existing = this.campaign.contacts.find(
      (c) => normalizePhoneKey(c.phoneNumber) === normalizePhoneKey(phone)
    );
    if (existing) {
      this.updateContactRecord(existing.id, {
        status: 'pending',
        outcomeTag: 'callback_requested',
        nextRetryAt: cbAt,
        lastResult: noteText,
      });
      return this.campaign;
    }

    const contact: CampaignContact = {
      id: crypto.randomBytes(5).toString('hex'),
      name: params.name?.trim() || phone,
      username: '-',
      phoneNumber: phone,
      expiredDate: 'Callback',
      status: 'pending',
      outcomeTag: 'callback_requested',
      nextRetryAt: cbAt,
      attempts: 0,
      lastResult: noteText,
    };
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      contacts: [contact, ...this.campaign.contacts].slice(0, 5000),
    });
    this.broadcastCampaignUpdate();
    this.log('SYSTEM', 'info', `Added scheduled callback for ${contact.name} in ${mins}m`);
    return this.campaign;
  }

  async sendDailyTelegramSummaryNow(): Promise<{ ok: boolean }> {
    if (!this.config.telegramBotToken || !this.config.telegramChatId) {
      throw new Error(
        'Configure Telegram Bot Token and Chat ID in Configuration first.'
      );
    }
    const metrics = buildDailySummaryMetrics({
      history: this.callHistory,
      contacts: this.campaign.contacts,
      tickets: this.tickets,
      timezone: this.campaign.schedule.timezone || 'Asia/Dhaka',
    });
    await sendTelegramDailySummary({
      botToken: this.config.telegramBotToken,
      chatId: this.config.telegramChatId,
      businessName: this.config.trainerProfile.businessName,
      ...metrics,
    });
    this.lastDailySummaryDateISO = metrics.dateLabel;
    this.log(
      'SYSTEM',
      'info',
      `Daily Telegram summary sent (${metrics.totalCallsToday} calls today)`
    );
    return { ok: true };
  }

  getRecordingStorageInfo(): RecordingStorageStats {
    return getRecordingStorageStats(
      this.tenantUid,
      this.config.recordingRetentionDays || 30
    );
  }

  cleanupOldRecordingsNow(daysOverride?: number): {
    deletedCount: number;
    freedBytes: number;
    stats: RecordingStorageStats;
  } {
    const days = daysOverride ?? this.config.recordingRetentionDays ?? 30;
    const res = pruneRecordingsOlderThanDays(this.tenantUid, days);
    this.log(
      'SYSTEM',
      'info',
      `Recording cleanup (> ${days}d): deleted ${res.deletedCount} files (${(res.freedBytes / (1024 * 1024)).toFixed(2)} MB freed)`
    );
    return {
      ...res,
      stats: this.getRecordingStorageInfo(),
    };
  }

  exportRecordingsZip(): Buffer {
    return buildTenantRecordingsZip(this.tenantUid);
  }

  rotateBillingWebhookSecret(): string {
    const fresh = crypto.randomBytes(20).toString('hex');
    this.config = saveConfig(
      this.tenantUid,
      { billingWebhookSecret: fresh },
      this.config
    );
    this.log('SYSTEM', 'info', 'Rotated ISP billing webhook sync token');
    return this.config.billingWebhookSecret;
  }

  verifyBillingWebhookToken(provided: string): boolean {
    const expected = this.config.billingWebhookSecret || '';
    if (!expected || !provided) return false;
    const a = Buffer.from(provided, 'utf-8');
    const b = Buffer.from(expected, 'utf-8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  applyBillingWebhookSync(payload: {
    action?: string;
    phoneNumber?: string;
    username?: string;
    contacts?: Array<{
      name?: string;
      username?: string;
      phoneNumber?: string;
      expiredDate?: string;
      billAmount?: string;
    }>;
  }): { ok: boolean; updatedCount: number; addedCount: number } {
    const action = String(payload.action || 'mark_paid').toLowerCase().trim();
    let updatedCount = 0;
    let addedCount = 0;

    if (action === 'mark_paid') {
      const targetPhoneKey = payload.phoneNumber
        ? normalizePhoneKey(payload.phoneNumber)
        : '';
      const targetUser = (payload.username || '').trim().toLowerCase();
      if (!targetPhoneKey && !targetUser) {
        throw new Error('Provide phoneNumber or username to mark as paid.');
      }

      const nextContacts = this.campaign.contacts.map((c) => {
        const phoneMatch =
          targetPhoneKey && normalizePhoneKey(c.phoneNumber) === targetPhoneKey;
        const userMatch =
          targetUser && c.username.trim().toLowerCase() === targetUser;
        if (phoneMatch || userMatch) {
          updatedCount++;
          return {
            ...c,
            status: 'completed' as const,
            outcomeTag: 'already_paid' as const,
            nextRetryAt: null,
            lastResult: 'Paid (Auto-synced from ISP Billing)',
          };
        }
        return c;
      });

      if (updatedCount > 0) {
        this.campaign = saveCampaign(this.tenantUid, {
          ...this.campaign,
          contacts: nextContacts,
        });
        this.broadcastCampaignUpdate();
        this.log(
          'SYSTEM',
          'info',
          `Billing webhook marked ${updatedCount} contact(s) as Paid & removed from pending queue`
        );
      }
      return { ok: true, updatedCount, addedCount: 0 };
    }

    if (action === 'upsert_due' && Array.isArray(payload.contacts)) {
      const existingByPhone = new Map(
        this.campaign.contacts.map((c) => [normalizePhoneKey(c.phoneNumber), c])
      );
      const nextList = [...this.campaign.contacts];

      for (const item of payload.contacts.slice(0, 500)) {
        const phone = normalizePhoneNumber(item.phoneNumber || '');
        if (!phone) continue;
        const key = normalizePhoneKey(phone);
        if (isPhoneInDndList(phone, this.config.dndNumbers)) continue;

        const existing = existingByPhone.get(key);
        if (existing) {
          existing.name = (item.name || existing.name).trim().slice(0, 120);
          existing.username = (item.username || existing.username).trim().slice(0, 80);
          existing.expiredDate =
            (item.expiredDate || existing.expiredDate).trim().slice(0, 60);
          if (item.billAmount) {
            existing.billAmount = item.billAmount.trim().slice(0, 40);
          }
          if (existing.status === 'completed') {
            existing.status = 'pending';
            existing.nextRetryAt = null;
          }
          updatedCount++;
        } else {
          const freshContact: CampaignContact = {
            id: crypto.randomBytes(5).toString('hex'),
            name: (item.name || '').trim().slice(0, 120) || phone,
            username: (item.username || '').trim().slice(0, 80) || '-',
            phoneNumber: phone,
            expiredDate: (item.expiredDate || '').trim().slice(0, 60) || 'Due',
            ...(item.billAmount?.trim()
              ? { billAmount: item.billAmount.trim().slice(0, 40) }
              : {}),
            status: 'pending',
            attempts: 0,
          };
          nextList.push(freshContact);
          existingByPhone.set(key, freshContact);
          addedCount++;
        }
      }

      this.campaign = saveCampaign(this.tenantUid, {
        ...this.campaign,
        contacts: nextList.slice(0, 5000),
      });
      this.broadcastCampaignUpdate();
      this.log(
        'SYSTEM',
        'info',
        `Billing webhook synced contacts (${addedCount} added, ${updatedCount} updated)`
      );
      return { ok: true, updatedCount, addedCount };
    }

    throw new Error('Unsupported webhook action. Use "mark_paid" or "upsert_due".');
  }

  getActivitySummary(): {
    hasActiveCall: boolean;
    hasActiveSipCall: boolean;
    sipRegistered: boolean;
    campaignRunning: boolean;
  } {
    const sipState = this.sipClient.getStatusSnapshot().sipState;
    return {
      hasActiveCall: Boolean(this.activeCall),
      hasActiveSipCall: this.activeCall?.mode === 'sip',
      sipRegistered: sipState === 'registered' || sipState === 'registering',
      campaignRunning:
        this.campaign.status === 'running' ||
        this.campaign.status === 'scheduled_hold',
    };
  }

  getCampaign(): CampaignState {
    return this.campaign;
  }

  async importCampaignFromFile(params: {
    fileName: string;
    buffer: Buffer;
    replaceExisting: boolean;
    maxRemainingDays?: number | null;
  }): Promise<{
    campaign: CampaignState;
    importedCount: number;
    skippedRows: number;
    filteredOutRows: number;
    detectedColumns: string[];
  }> {
    if (this.campaign.status === 'running') {
      throw new Error(
        'Pause or stop the active calling campaign before importing a new sheet.'
      );
    }
    const { keyPool } = this.resolveTenantCredentials();
    const parsed = await parseCampaignSpreadsheet({
      fileName: params.fileName,
      buffer: params.buffer,
      maxRemainingDays: params.maxRemainingDays,
      keyPool,
    });

    // Apply DND filter automatically on imported rows
    let dndSkipped = 0;
    const processedContacts = parsed.contacts.map((c) => {
      if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) {
        dndSkipped++;
        return {
          ...c,
          status: 'skipped' as const,
          outcomeTag: 'dnd' as const,
          lastResult: 'Auto-skipped (DND Blacklist)',
        };
      }
      return c;
    });

    const contacts = params.replaceExisting
      ? processedContacts
      : [...this.campaign.contacts, ...processedContacts].slice(0, 5000);

    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'idle',
      holdReason: null,
      uploadedSheetName: params.fileName.trim().slice(0, 160),
      uploadedAt: new Date().toISOString(),
      currentContactId: null,
      contacts,
    });
    this.broadcastCampaignUpdate();
    this.log(
      'SYSTEM',
      'info',
      `Imported ${parsed.contacts.length} billing contacts from ${params.fileName} (${parsed.skippedRows} skipped, ${parsed.filteredOutRows} filtered by R.Days${dndSkipped > 0 ? `, ${dndSkipped} auto-skipped via DND` : ''})`
    );

    // If user enabled daily schedule + auto-start on upload, arm or start immediately
    if (
      this.campaign.schedule.enabled &&
      this.campaign.schedule.autoStartOnUpload &&
      contacts.some((c) => c.status === 'pending') &&
      (!this.activeTenant || this.activeTenant.plan !== 'expired')
    ) {
      try {
        this.startCampaign();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log('SYSTEM', 'warn', `Auto-start schedule deferred: ${msg}`);
      }
    }

    return {
      campaign: this.campaign,
      importedCount: parsed.contacts.length,
      skippedRows: parsed.skippedRows,
      filteredOutRows: parsed.filteredOutRows,
      detectedColumns: parsed.detectedColumns,
    };
  }

  async importCampaignFromGoogleSheet(params: {
    sheetUrl: string;
    replaceExisting: boolean;
    maxRemainingDays?: number | null;
  }): Promise<{
    campaign: CampaignState;
    importedCount: number;
    skippedRows: number;
    filteredOutRows: number;
    detectedColumns: string[];
  }> {
    if (this.campaign.status === 'running') {
      throw new Error(
        'Pause or stop the active calling campaign before syncing Google Sheet.'
      );
    }
    const { canonicalUrl, buffer } = await fetchGoogleSheetCsvBuffer(
      params.sheetUrl
    );
    const res = await this.importCampaignFromFile({
      fileName: 'Google Sheet (Live Sync).csv',
      buffer,
      replaceExisting: params.replaceExisting,
      maxRemainingDays: params.maxRemainingDays,
    });
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      googleSheetUrl: canonicalUrl,
      lastSheetSyncAt: new Date().toISOString(),
    });
    this.broadcastCampaignUpdate();
    return {
      ...res,
      campaign: this.campaign,
    };
  }

  exportCampaignCsv(): string {
    return exportCampaignContactsToCsv(this.campaign.contacts);
  }

  addManualCampaignContact(input: {
    name: string;
    username: string;
    phoneNumber: string;
    expiredDate: string;
    billAmount?: string;
  }): CampaignState {
    const phone = normalizePhoneNumber(input.phoneNumber || '');
    if (!phone) {
      throw new Error('Enter a valid phone number.');
    }
    const contact: CampaignContact = {
      id: crypto.randomBytes(5).toString('hex'),
      name: (input.name || '').trim().slice(0, 120) || phone,
      username: (input.username || '').trim().slice(0, 80) || '-',
      phoneNumber: phone,
      expiredDate: (input.expiredDate || '').trim().slice(0, 60) || 'Expired',
      ...(input.billAmount?.trim()
        ? { billAmount: input.billAmount.trim().slice(0, 40) }
        : {}),
      status: 'pending',
      attempts: 0,
    };
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: this.campaign.status === 'completed' ? 'idle' : this.campaign.status,
      contacts: [...this.campaign.contacts, contact].slice(0, 5000),
    });
    this.broadcastCampaignUpdate();
    return this.campaign;
  }

  deleteCampaignContact(contactId: string): CampaignState {
    if (
      this.campaign.status === 'running' &&
      this.campaign.currentContactId === contactId
    ) {
      throw new Error('Cannot remove a contact while dialing them.');
    }
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      contacts: this.campaign.contacts.filter((c) => c.id !== contactId),
    });
    this.broadcastCampaignUpdate();
    return this.campaign;
  }

  clearCampaignContacts(): CampaignState {
    if (
      this.campaign.status === 'running' ||
      this.campaign.status === 'scheduled_hold'
    ) {
      this.stopCampaign();
    }
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'idle',
      holdReason: null,
      uploadedSheetName: null,
      uploadedAt: null,
      currentContactId: null,
      contacts: [],
    });
    this.broadcastCampaignUpdate();
    this.log('SYSTEM', 'info', 'Uploaded billing sheet removed and contact queue cleared');
    return this.campaign;
  }

  resetPendingCampaignContacts(): CampaignState {
    if (this.campaign.status === 'running') {
      throw new Error('Pause or stop the campaign before resetting statuses.');
    }
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'idle',
      holdReason: null,
      currentContactId: null,
      contacts: this.campaign.contacts.map((c) => {
        // Never re-dial completed, already_paid, or DND contacts
        if (
          c.status === 'completed' ||
          c.outcomeTag === 'already_paid' ||
          c.outcomeTag === 'dnd' ||
          isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)
        ) {
          return c;
        }
        return {
          ...c,
          status: 'pending' as const,
          nextRetryAt: null,
          lastResult: undefined,
        };
      }),
    });
    this.broadcastCampaignUpdate();
    return this.campaign;
  }

  updateCampaignSettings(updates: {
    name?: string;
    campaignMode?: CampaignMode;
    delayBetweenCallsSec?: number;
    ringTimeoutSec?: number;
    maxRetries?: number;
    retryDelayMin?: number;
    reminderTemplate?: string;
    googleSheetUrl?: string | null;
    schedule?: Partial<CampaignSchedule>;
  }): CampaignState {
    const nextSchedule = updates.schedule
      ? sanitizeCampaignSchedule(updates.schedule, this.campaign.schedule)
      : this.campaign.schedule;
    const nextMode = updates.campaignMode
      ? sanitizeCampaignMode(updates.campaignMode, this.campaign.campaignMode)
      : this.campaign.campaignMode;
    const modeChanged = nextMode !== this.campaign.campaignMode;
    const nextTemplate =
      typeof updates.reminderTemplate === 'string' &&
      updates.reminderTemplate.trim()
        ? updates.reminderTemplate.trim().slice(0, 2000)
        : modeChanged
          ? CAMPAIGN_MODE_TEMPLATES[nextMode]
          : this.campaign.reminderTemplate;

    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      name:
        typeof updates.name === 'string' && updates.name.trim()
          ? updates.name.trim().slice(0, 120)
          : this.campaign.name,
      campaignMode: nextMode,
      delayBetweenCallsSec:
        updates.delayBetweenCallsSec !== undefined
          ? Math.max(2, Math.min(120, Math.round(Number(updates.delayBetweenCallsSec))))
          : this.campaign.delayBetweenCallsSec,
      ringTimeoutSec:
        updates.ringTimeoutSec !== undefined
          ? Math.max(10, Math.min(60, Math.round(Number(updates.ringTimeoutSec))))
          : this.campaign.ringTimeoutSec,
      maxRetries:
        updates.maxRetries !== undefined
          ? Math.max(0, Math.min(5, Math.round(Number(updates.maxRetries))))
          : this.campaign.maxRetries,
      retryDelayMin:
        updates.retryDelayMin !== undefined
          ? Math.max(5, Math.min(240, Math.round(Number(updates.retryDelayMin))))
          : this.campaign.retryDelayMin,
      reminderTemplate: nextTemplate,
      googleSheetUrl:
        updates.googleSheetUrl !== undefined
          ? updates.googleSheetUrl
            ? String(updates.googleSheetUrl).trim().slice(0, 500)
            : null
          : this.campaign.googleSheetUrl,
      schedule: nextSchedule,
      holdReason:
        this.campaign.status === 'scheduled_hold' && nextSchedule.enabled
          ? buildHoldReasonMessage(
              nextSchedule,
              this.countPendingOrRetryContacts()
            )
          : this.campaign.holdReason,
    });
    this.broadcastCampaignUpdate();

    if (this.campaign.status === 'scheduled_hold') {
      this.checkScheduledCampaignTick();
    }
    return this.campaign;
  }

  private getReadyContactsToDial(nowMs = Date.now()): CampaignContact[] {
    return this.campaign.contacts.filter((c) => {
      if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) return false;
      if (c.outcomeTag === 'already_paid' || c.outcomeTag === 'dnd') return false;
      if (c.status === 'pending') {
        return !c.nextRetryAt || Date.parse(c.nextRetryAt) <= nowMs;
      }
      if (
        (c.status === 'no_answer' || c.status === 'busy') &&
        c.nextRetryAt &&
        Date.parse(c.nextRetryAt) <= nowMs
      ) {
        return true;
      }
      return false;
    });
  }

  private countPendingOrRetryContacts(): number {
    return this.campaign.contacts.filter((c) => {
      if (isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)) return false;
      if (c.outcomeTag === 'already_paid' || c.outcomeTag === 'dnd') return false;
      if (c.status === 'pending') return true;
      if ((c.status === 'no_answer' || c.status === 'busy') && Boolean(c.nextRetryAt)) {
        return true;
      }
      return false;
    }).length;
  }

  private getEarliestPendingRetryIso(): string | null {
    let earliest: number | null = null;
    for (const c of this.campaign.contacts) {
      if (
        (c.status === 'pending' || c.status === 'no_answer' || c.status === 'busy') &&
        c.nextRetryAt
      ) {
        const ts = Date.parse(c.nextRetryAt);
        if (Number.isFinite(ts) && (earliest === null || ts < earliest)) {
          earliest = ts;
        }
      }
    }
    return earliest ? new Date(earliest).toISOString() : null;
  }

  startCampaign(): CampaignState {
    if (this.activeTenant && this.activeTenant.plan === 'expired') {
      throw new Error(
        'Your trial or license has expired. Activate a license key to run outbound calls.'
      );
    }
    const queueCount = this.countPendingOrRetryContacts();
    if (queueCount === 0) {
      throw new Error(
        'No pending contacts left to dial. Import a sheet or click Retry Unanswered.'
      );
    }

    // If Daily Schedule or Holiday holds right now, arm into scheduled_hold
    if (!isWithinCallingWindow(this.campaign.schedule)) {
      const holdReason = buildHoldReasonMessage(
        this.campaign.schedule,
        queueCount
      );
      this.campaign = saveCampaign(this.tenantUid, {
        ...this.campaign,
        status: 'scheduled_hold',
        holdReason,
        currentContactId: null,
      });
      this.broadcastCampaignUpdate();
      this.log('SYSTEM', 'info', `Campaign scheduled & on hold: ${holdReason}`);
      return this.campaign;
    }

    const sipSnap = this.sipClient.getStatusSnapshot();
    if (sipSnap.sipState !== 'registered') {
      throw new Error(
        'SIP extension is not registered yet. Configure and register your SIP trunk first (or use Preview on any row to test via browser mic).'
      );
    }

    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'running',
      holdReason: null,
    });
    this.broadcastCampaignUpdate();
    this.log(
      'SYSTEM',
      'info',
      `Outbound campaign started (${queueCount} queued)`
    );
    void this.runCampaignLoop();
    return this.campaign;
  }

  pauseCampaign(): CampaignState {
    if (
      this.campaign.status !== 'running' &&
      this.campaign.status !== 'scheduled_hold'
    ) {
      return this.campaign;
    }
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'paused',
      holdReason: null,
    });
    if (this.campaignDelayTimer) {
      clearTimeout(this.campaignDelayTimer);
      this.campaignDelayTimer = null;
      this.campaignDelayResolve?.();
      this.campaignDelayResolve = null;
    }
    if (this.activeOutboundCallId) {
      this.sipClient.cancelOutboundCall(this.activeOutboundCallId);
    }
    this.broadcastCampaignUpdate();
    this.log('SYSTEM', 'info', 'Outbound billing campaign paused');
    return this.campaign;
  }

  stopCampaign(): CampaignState {
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'idle',
      holdReason: null,
      currentContactId: null,
    });
    if (this.campaignDelayTimer) {
      clearTimeout(this.campaignDelayTimer);
      this.campaignDelayTimer = null;
      this.campaignDelayResolve?.();
      this.campaignDelayResolve = null;
    }
    if (this.activeOutboundCallId) {
      this.sipClient.cancelOutboundCall(this.activeOutboundCallId);
    }
    if (this.activeCall?.mode === 'sip' && this.activeOutboundContactId) {
      this.hangupActiveCall();
    }
    this.broadcastCampaignUpdate();
    this.log('SYSTEM', 'info', 'Outbound billing campaign stopped');
    return this.campaign;
  }

  clearHistory(): void {
    this.callHistory = [];
    clearCallHistoryFile(this.tenantUid);
    clearTenantRecordings(this.tenantUid);
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
  }

  attachDashboardClient(ws: WebSocket): void {
    this.dashboardClients.add(ws);
    this.sendToClient(ws, { type: 'snapshot', payload: this.getSnapshot() });

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          audio?: string;
          targetExtension?: string;
          contactId?: string;
        };
        if (msg.type === 'ping') {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          }
          return;
        }
        if (msg.type === 'test:start') {
          await this.startBrowserTestCall(ws, msg.contactId);
        } else if (msg.type === 'test:audio' && msg.audio) {
          this.handleBrowserTestAudio(ws, msg.audio);
        } else if (msg.type === 'test:stop') {
          if (this.activeCall?.mode === 'browser-test') {
            this.endCurrentCall('completed', 'Browser test session ended by user');
          }
        } else if (msg.type === 'test:transfer') {
          this.transferActiveCall(
            msg.targetExtension || this.config.transferExtension || '101'
          );
        }
      } catch (err) {
        this.log(
          'SYSTEM',
          'warn',
          `Invalid WebSocket message: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });

    ws.on('close', () => {
      this.dashboardClients.delete(ws);
      if (
        this.browserTestClient === ws &&
        this.activeCall?.mode === 'browser-test'
      ) {
        this.endCurrentCall('completed', 'Browser test client disconnected');
      }
    });
  }

  hangupActiveCall(): void {
    if (!this.activeCall) return;
    if (this.activeCall.mode === 'sip') {
      this.sipClient.hangupCall(this.activeCall.callId);
    }
    this.endCurrentCall('completed', 'Call ended from control panel');
  }

  transferActiveCall(targetExtension?: string): boolean {
    if (!this.activeCall) return false;
    if (
      this.activeCall.status === 'transferring' ||
      this.activeCall.status === 'bridged' ||
      this.bridgeDialing
    ) {
      return false;
    }

    const ext = (targetExtension || this.config.transferExtension || '101').trim();
    if (!ext) return false;

    if (this.activeCall.mode === 'browser-test') {
      this.appendTranscript(
        'system',
        `Transfer to Extension ${ext} requested (Browser Test keeps the call open — live SIP calls bridge directly to Ext ${ext})`
      );
      this.log(
        'SIP',
        'info',
        `Browser Test transfer requested -> Ext ${ext} (kept call open)`
      );
      this.activeCall.status = 'active';
      this.activeCall.transferredTo = undefined;
      this.broadcastCallUpdate();
      this.geminiBridge?.notifyBrowserTransferSimulated(ext);
      return true;
    }

    if (this.config.transferMode === 'refer') {
      this.clearOutboundBillingTimers();
      this.clearSilenceWatchdog();
      this.activeCall.status = 'transferring';
      this.activeCall.transferredTo = ext;
      this.broadcastCallUpdate();

      const ok = this.sipClient.transferCall(this.activeCall.callId, ext);
      if (!ok) {
        this.activeCall.status = 'active';
        this.activeCall.transferredTo = undefined;
        this.broadcastCallUpdate();
        this.geminiBridge?.notifyTransferUnavailable(
          ext,
          'Could not initiate SIP REFER'
        );
      } else {
        this.appendTranscript(
          'system',
          `SIP REFER sent -> transferring caller to extension ${ext}`
        );
      }
      return ok;
    }

    this.clearOutboundBillingTimers();
    this.clearSilenceWatchdog();
    void this.startBridgeTransfer(this.activeCall.callId, ext);
    return true;
  }

  private async startBridgeTransfer(
    customerCallId: string,
    ext: string
  ): Promise<void> {
    if (!this.activeCall || this.activeCall.callId !== customerCallId) return;

    this.bridgeDialing = true;
    this.activeCall.status = 'transferring';
    this.activeCall.transferredTo = ext;
    this.broadcastCallUpdate();
    this.appendTranscript(
      'system',
      `Connecting caller to human extension ${ext} (keeping customer line open)...`
    );

    const humanCallId = `xfer-${crypto.randomBytes(6).toString('hex')}`;
    const advertisedIp = this.sipClient.getSdpAdvertisedIp();
    const dialStartedAt = Date.now();

    const humanRtp = new RtpSession({
      localBindIp: '0.0.0.0',
      portRangeStart: this.config.rtpPortRangeStart,
      portRangeEnd: this.config.rtpPortRangeEnd,
      remoteIp: '',
      remotePort: 0,
      codec: 'PCMU',
      payloadType: 0,
      telephoneEventPt: 101,
      onAudio16k: () => {
        // Human leg audio is bridged via onAudio8k directly
      },
      onLog: (level, message) => this.log('RTP', level, `[Ext ${ext}] ${message}`),
    });

    try {
      const humanRtpPort = await humanRtp.start();
      if (!this.activeCall || this.activeCall.callId !== customerCallId) {
        humanRtp.stop();
        return;
      }

      this.pendingBridgeDialCallId = humanCallId;
      this.pendingBridgeRtp = humanRtp;

      const inviteRes = await this.sipClient.makeOutboundCall({
        callId: humanCallId,
        targetNumber: ext,
        rtpPort: humanRtpPort,
        advertisedIp,
        ringTimeoutSec: 30,
        onRinging: () => {
          if (this.activeCall?.callId === customerCallId) {
            this.appendTranscript('system', `Extension ${ext} is ringing...`);
          }
        },
      });

      this.pendingBridgeDialCallId = null;
      this.pendingBridgeRtp = null;
      this.bridgeDialing = false;

      if (!this.activeCall || this.activeCall.callId !== customerCallId) {
        if (inviteRes.ok) {
          this.sipClient.hangupCall(humanCallId);
        }
        humanRtp.stop();
        return;
      }

      if (!inviteRes.ok) {
        humanRtp.stop();
        const elapsedMs = Date.now() - dialStartedAt;
        const pbxRefusedConcurrent =
          elapsedMs < 2500 &&
          inviteRes.status !== 'cancelled' &&
          /486|488|403|404|503|480/i.test(inviteRes.reason);

        if (pbxRefusedConcurrent) {
          this.log(
            'SIP',
            'warn',
            `Bridge INVITE rejected immediately (${inviteRes.reason}) — trying SIP REFER fallback -> Ext ${ext}`
          );
          const referOk = this.sipClient.transferCall(customerCallId, ext);
          if (referOk) {
            this.appendTranscript(
              'system',
              `Trying SIP REFER handoff to extension ${ext}...`
            );
            return;
          }
        }

        this.activeCall.status = 'active';
        this.activeCall.transferredTo = undefined;
        this.broadcastCallUpdate();
        this.appendTranscript(
          'system',
          `Human extension ${ext} unavailable (${inviteRes.reason}) — AI staying on call with customer`
        );
        this.geminiBridge?.notifyTransferUnavailable(ext, inviteRes.reason);
        return;
      }

      humanRtp.setRemoteEndpoint({
        remoteIp: inviteRes.sdp.remoteIp,
        remotePort: inviteRes.sdp.remotePort,
        codec: inviteRes.sdp.codec,
        payloadType: inviteRes.sdp.payloadType,
        telephoneEventPt: inviteRes.sdp.telephoneEventPt,
      });

      if (this.geminiBridge) {
        this.geminiBridge.close();
        this.geminiBridge = null;
      }

      this.bridgeLeg = {
        callId: humanCallId,
        targetExtension: ext,
        rtpSession: humanRtp,
      };

      // Cross-wire 8kHz G.711 PCM streams bidirectionally between customer & human (and keep recording both sides)
      this.rtpSession?.flushOutboundQueue();
      this.rtpSession?.setOnAudio8k((pcm8k) => {
        this.callRecorder?.appendCallerPcm8k(pcm8k);
        humanRtp.enqueuePcm8k(pcm8k);
      });
      humanRtp.setOnAudio8k((pcm8k) => {
        this.callRecorder?.appendAiPcm8k(pcm8k);
        this.rtpSession?.enqueuePcm8k(pcm8k);
      });

      this.activeCall.status = 'bridged';
      this.activeCall.aiSpeaking = false;
      this.activeCall.callerSpeaking = false;
      this.activeCall.transferredTo = ext;
      this.activeCall.remoteRtpEndpoint = `${this.rtpSession?.getRemoteEndpoint() || 'customer'} <-> Ext ${ext}`;
      this.broadcastCallUpdate();

      this.appendTranscript(
        'system',
        `Bridged live! Caller is now speaking directly with human extension ${ext}.`
      );
      this.log(
        'SIP',
        'info',
        `Call ${customerCallId} bridged live with human extension ${ext} (leg ${humanCallId})`
      );
    } catch (err) {
      this.pendingBridgeDialCallId = null;
      this.pendingBridgeRtp = null;
      this.bridgeDialing = false;
      humanRtp.stop();
      const msg = err instanceof Error ? err.message : String(err);
      this.log('SIP', 'error', `Bridge transfer error: ${msg}`);
      if (this.activeCall?.callId === customerCallId) {
        this.activeCall.status = 'active';
        this.activeCall.transferredTo = undefined;
        this.broadcastCallUpdate();
        this.appendTranscript(
          'system',
          `Transfer to extension ${ext} failed (${msg}) — keeping customer call active`
        );
        this.geminiBridge?.notifyTransferUnavailable(ext, msg);
      }
    }
  }

  private cleanupBridgeResources(): void {
    this.bridgeDialing = false;
    if (this.pendingBridgeDialCallId) {
      this.sipClient.cancelOutboundCall(this.pendingBridgeDialCallId);
      this.pendingBridgeDialCallId = null;
    }
    if (this.pendingBridgeRtp) {
      this.pendingBridgeRtp.stop();
      this.pendingBridgeRtp = null;
    }
    if (this.bridgeLeg) {
      this.sipClient.hangupCall(this.bridgeLeg.callId);
      this.bridgeLeg.rtpSession.stop();
      this.bridgeLeg = null;
    }
    this.rtpSession?.setOnAudio8k(undefined);
  }

  private async handleIncomingSipInvite(
    invite: IncomingInviteContext
  ): Promise<
    | { rtpPort: number; advertisedIp: string }
    | { rejectCode: number; rejectReason: string }
    | null
  > {
    if (this.config.receiveIncomingCalls === false) {
      this.log(
        'SIP',
        'warn',
        `Rejected incoming call from ${invite.callerNumber}: incoming call receiving is turned OFF`
      );
      return { rejectCode: 480, rejectReason: 'Temporarily Unavailable' };
    }

    if (this.activeTenant && this.activeTenant.plan === 'expired') {
      this.log(
        'SIP',
        'warn',
        `Rejected incoming call from ${invite.callerNumber}: account license expired`
      );
      return { rejectCode: 480, rejectReason: 'Temporarily Unavailable' };
    }

    if (this.activeCall?.mode === 'browser-test') {
      this.endCurrentCall('completed', 'Preempted by incoming SIP call');
    } else if (this.activeCall) {
      const staleAgeMs = Date.now() - Date.parse(this.activeCall.startedAt);
      if (
        this.activeCall.mode === 'sip' &&
        !this.sipClient.hasDialog(this.activeCall.callId) &&
        Number.isFinite(staleAgeMs) &&
        staleAgeMs > 5000
      ) {
        this.log(
          'SIP',
          'warn',
          `Cleared stale SIP session ${this.activeCall.callId} before answering incoming call from ${invite.callerNumber}`
        );
        this.endCurrentCall('failed', 'Cleared stale SIP session');
      } else {
        this.log(
          'SIP',
          'warn',
          `Rejected incoming call from ${invite.callerNumber}: busy with active call (${this.activeCall.callerNumber})`
        );
        return { rejectCode: 486, rejectReason: 'Busy Here' };
      }
    }

    const { keyPool } = this.resolveTenantCredentials();
    if (keyPool.length === 0) {
      this.log(
        'GEMINI',
        'error',
        `Rejected incoming call from ${invite.callerNumber}: no Gemini API keys configured`
      );
      return { rejectCode: 480, rejectReason: 'Temporarily Unavailable' };
    }

    const advertisedIp = this.sipClient.getSdpAdvertisedIp();
    const callId = invite.callId;

    this.transcript = [];
    this.activeCallComplaints = [];
    this.resetCallAudioGatingState();
    this.callRecorder = new CallAudioRecorder(
      this.tenantUid,
      `rec_${crypto.randomBytes(6).toString('hex')}`
    );

    const rtp = new RtpSession({
      localBindIp: '0.0.0.0',
      portRangeStart: this.config.rtpPortRangeStart,
      portRangeEnd: this.config.rtpPortRangeEnd,
      remoteIp: invite.sdp.remotePort > 0 ? invite.sdp.remoteIp : '',
      remotePort: invite.sdp.remotePort,
      codec: invite.sdp.codec,
      payloadType: invite.sdp.payloadType,
      telephoneEventPt: invite.sdp.telephoneEventPt,
      onAudio16k: (pcm16k, rmsEnergy) => {
        this.handleIncomingSipAudio(pcm16k, rmsEnergy);
      },
      onSymmetricNatLatched: (newEndpoint) => {
        if (this.activeCall?.callId === callId) {
          this.activeCall.remoteRtpEndpoint = newEndpoint;
          this.broadcastCallUpdate();
        }
      },
      onLog: (level, message) => this.log('RTP', level, message),
    });

    try {
      const rtpPort = await rtp.start();
      this.rtpSession = rtp;
      this.activeCallDirection = 'inbound';
      this.activeOutboundOutcomeTag = null;
      this.activeOutboundVoicemailCut = false;

      // Caller ID Auto-Recognition: check synced ISP billing panel first, then campaign sheet
      const panelMatch = searchSmartIspCustomers(
        invite.callerNumber,
        this.smartIspCustomers
      )[0];
      const callerProfile = panelMatch
        ? {
            name: panelMatch.name,
            username: panelMatch.username,
            phoneNumber: panelMatch.phoneNumber,
            expiredDate: panelMatch.expiredDate,
            billAmount: panelMatch.billAmount,
            dueAmount: panelMatch.dueAmount,
            packageName: panelMatch.packageName,
            remainingDays: panelMatch.remainingDays,
            status: panelMatch.status,
            onlineStatus: panelMatch.onlineStatus,
            onuStatus: panelMatch.onuStatus,
            onuPower: panelMatch.onuPower,
            uptime: panelMatch.uptime,
            lastLogout: panelMatch.lastLogout,
            ipAddress: panelMatch.ipAddress,
            zone: panelMatch.zone,
            source: 'smartisp' as const,
          }
        : lookupCustomerByPhone(invite.callerNumber, this.campaign.contacts);

      this.activeCall = {
        callId,
        mode: 'sip',
        callerUri: invite.callerUri,
        callerNumber: invite.callerNumber,
        ...(callerProfile
          ? {
              matchedCustomerName: callerProfile.name,
              matchedCustomerUsername: callerProfile.username,
              matchedCustomerDue:
                callerProfile.dueAmount ||
                callerProfile.billAmount ||
                callerProfile.expiredDate,
              matchedCustomerOnlineStatus: callerProfile.onlineStatus,
              matchedCustomerOnuStatus: callerProfile.onuStatus,
              matchedCustomerOnuPower: callerProfile.onuPower,
            }
          : {}),
        codec: invite.sdp.codec,
        startedAt: new Date().toISOString(),
        status: 'active',
        remoteRtpEndpoint: rtp.getRemoteEndpoint(),
        natMappedAddress: `${advertisedIp}:${rtpPort}`,
        bargeInCount: 0,
        aiSpeaking: false,
        callerSpeaking: false,
      };
      this.broadcastCallUpdate();
      this.appendTranscript(
        'system',
        callerProfile
          ? `Incoming SIP call answered from ${invite.callerNumber} — Recognized customer: ${callerProfile.name} (${callerProfile.username}${callerProfile.billAmount ? `, ${callerProfile.billAmount}` : ''})`
          : `Incoming SIP call answered from ${invite.callerNumber} (${invite.sdp.codec})`
      );

      const bridge = this.createGeminiBridge(callId, 'sip');
      this.geminiBridge = bridge;
      this.startSilenceWatchdog(callId, 'sip', false);

      // Connect Gemini Live concurrently so 200 OK goes out immediately without INVITE retransmit/timeout races
      void bridge
        .connect(
          callerProfile
            ? `${callerProfile.name} (${invite.callerNumber})`
            : invite.callerNumber,
          () => this.resolveTenantCredentials().keyPool,
          undefined,
          callerProfile || undefined
        )
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.log('GEMINI', 'error', `Failed starting call AI session: ${msg}`);
          if (this.activeCall?.callId === callId) {
            this.sipClient.hangupCall(callId);
            this.endCurrentCall('failed', `AI session failed to start: ${msg}`);
          } else {
            bridge.close();
          }
        });

      return { rtpPort, advertisedIp };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log('GEMINI', 'error', `Failed starting call media/AI: ${msg}`);
      rtp.stop();
      this.rtpSession = null;
      this.geminiBridge?.close();
      this.geminiBridge = null;
      this.activeCall = null;
      this.broadcastCallUpdate();
      return null;
    }
  }

  private async startBrowserTestCall(
    ws: WebSocket,
    contactId?: string
  ): Promise<void> {
    if (this.activeCall) {
      if (this.activeCall.mode === 'browser-test') {
        this.endCurrentCall('completed', 'Restarted browser test call');
      } else {
        this.sendToClient(ws, {
          type: 'test:error',
          payload: { message: 'A live SIP call is currently active.' },
        });
        return;
      }
    }

    if (this.activeTenant && this.activeTenant.plan === 'expired') {
      this.sendToClient(ws, {
        type: 'test:error',
        payload: {
          message:
            'Your trial or license has expired. Activate a license key in Account & Licenses to continue.',
        },
      });
      return;
    }

    const contact = contactId
      ? this.campaign.contacts.find((c) => c.id === contactId)
      : undefined;

    const outboundContext: OutboundCallContext | undefined = contact
      ? {
          campaignId: this.campaign.id,
          contactId: contact.id,
          name: contact.name,
          username: contact.username,
          phoneNumber: contact.phoneNumber,
          expiredDate: contact.expiredDate,
          remainingDays: contact.remainingDays ?? null,
          billAmount: contact.billAmount,
          reminderTemplate: this.campaign.reminderTemplate,
        }
      : undefined;

    const callId = `test-${crypto.randomBytes(6).toString('hex')}`;
    this.browserTestClient = ws;
    this.transcript = [];
    this.activeCallComplaints = [];
    this.activeOutboundContactId = contact ? contact.id : null;
    this.activeOutboundOutcome = null;
    this.resetCallAudioGatingState();
    this.callRecorder = new CallAudioRecorder(
      this.tenantUid,
      `rec_${crypto.randomBytes(6).toString('hex')}`
    );

    this.activeCall = {
      callId,
      mode: 'browser-test',
      callerUri: contact
        ? `sip:${contact.phoneNumber}@preview`
        : 'sip:browser-test@localhost',
      callerNumber: contact
        ? `${contact.name} (${contact.phoneNumber})`
        : 'Browser Mic Test',
      codec: 'PCM16',
      startedAt: new Date().toISOString(),
      status: 'active',
      remoteRtpEndpoint: 'WebSocket 16kHz/24kHz PCM',
      natMappedAddress: 'Local Browser',
      bargeInCount: 0,
      aiSpeaking: false,
      callerSpeaking: false,
    };
    this.broadcastCallUpdate();
    this.appendTranscript(
      'system',
      contact
        ? `Browser billing preview started for ${contact.name} (${contact.username}, expired ${contact.expiredDate})`
        : 'Browser microphone test call started via Gemini Live API'
    );

    try {
      this.geminiBridge = this.createGeminiBridge(callId, 'browser-test');
      await this.geminiBridge.connect(
        contact ? `${contact.name} (${contact.phoneNumber})` : 'Browser Test Caller',
        () => this.resolveTenantCredentials().keyPool,
        outboundContext
      );
      if (outboundContext) {
        this.startOutboundBillingDurationGuard(callId, 'browser-test');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log('GEMINI', 'error', msg);
      this.sendToClient(ws, { type: 'test:error', payload: { message: msg } });
      this.endCurrentCall('failed', msg);
    }
  }

  private handleBrowserTestAudio(ws: WebSocket, base64Pcm16k: string): void {
    if (
      !this.activeCall ||
      this.activeCall.mode !== 'browser-test' ||
      this.browserTestClient !== ws ||
      !this.geminiBridge
    ) {
      return;
    }

    const pcm = base64ToPcm16(base64Pcm16k);
    this.callRecorder?.appendCallerPcm16k(pcm);

    if (this.config.tokenSaverEnabled === false) {
      this.geminiBridge.sendAudio16kBase64(base64Pcm16k);
      return;
    }

    const now = Date.now();
    this.totalInboundFrames++;
    const rms = computeRmsEnergy(pcm);
    const gateThreshold = this.activeCall.aiSpeaking ? 850 : 210;

    if (rms >= gateThreshold) {
      this.lastSpeechFrameAt = now;
      this.lastCallerActivityAt = now;
      if (!this.audioStreamOpen && this.browserPreRollBase64) {
        this.geminiBridge.sendAudio16kBase64(this.browserPreRollBase64);
        this.browserPreRollBase64 = null;
      }
      this.audioStreamOpen = true;
      this.geminiBridge.sendAudio16kBase64(base64Pcm16k);
      return;
    }

    // Hangover window keeps natural end-of-word silence intact for clean Gemini VAD turn detection
    if (this.audioStreamOpen && now - this.lastSpeechFrameAt <= 1100) {
      this.geminiBridge.sendAudio16kBase64(base64Pcm16k);
      return;
    }

    if (this.audioStreamOpen) {
      this.audioStreamOpen = false;
      this.geminiBridge.sendAudioStreamEnd();
    }
    this.browserPreRollBase64 = base64Pcm16k;
    this.gatedSilenceFrames++;
  }

  private flushInboundSipAudioBatch(force = false): void {
    if (!this.geminiBridge || this.inboundAudioSamples === 0) return;
    if (!force && this.inboundAudioSamples < 640) return;

    const merged = new Int16Array(this.inboundAudioSamples);
    let offset = 0;
    for (const chunk of this.inboundAudioBatch) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    this.inboundAudioBatch = [];
    this.inboundAudioSamples = 0;
    this.geminiBridge.sendAudio16kBase64(pcm16ToBase64(merged));
  }

  private handleIncomingSipAudio(pcm16k: Int16Array, rmsEnergy: number): void {
    if (!this.activeCall) return;
    if (this.bridgeDialing || this.bridgeLeg) return;
    if (!this.geminiBridge) return;

    this.callRecorder?.appendCallerPcm16k(pcm16k);

    const now = Date.now();
    const bargeInThreshold =
      this.config.bargeInSensitivity === 'high'
        ? 650
        : this.config.bargeInSensitivity === 'low'
          ? 1800
          : 1100;

    if (rmsEnergy > bargeInThreshold) {
      this.markCallerSpeaking();
      this.lastCallerActivityAt = now;
      this.vadConsecutiveFrames++;
      // Instant local barge-in if caller speaks continuously for 60ms while AI audio is queued
      if (
        this.vadConsecutiveFrames === 3 &&
        this.rtpSession &&
        this.rtpSession.getQueuedDurationMs() > 80
      ) {
        this.rtpSession.flushOutboundQueue();
        this.callRecorder?.handleAiInterrupted();
        this.activeCall.bargeInCount++;
        this.activeCall.aiSpeaking = false;
        this.broadcastCallUpdate();
        this.log(
          'RTP',
          'info',
          `Local VAD barge-in flushed outbound RTP queue (energy=${Math.round(rmsEnergy)})`
        );
      }
    } else {
      this.vadConsecutiveFrames = 0;
    }

    if (this.config.tokenSaverEnabled === false) {
      this.inboundAudioBatch.push(pcm16k);
      this.inboundAudioSamples += pcm16k.length;
      this.flushInboundSipAudioBatch(false);
      return;
    }

    // Token Saver VAD Silence Gating: skip idle background noise & echo while preserving 100ms pre-roll + 1.1s hangover
    this.totalInboundFrames++;
    const aiActivelyTalking = Boolean(
      this.activeCall.aiSpeaking ||
        (this.rtpSession && this.rtpSession.getQueuedDurationMs() > 80)
    );

    if (!aiActivelyTalking && rmsEnergy < 500) {
      this.noiseFloorRms = Math.max(
        80,
        Math.min(380, this.noiseFloorRms * 0.96 + rmsEnergy * 0.04)
      );
    }

    const gateThreshold = aiActivelyTalking
      ? bargeInThreshold
      : Math.max(240, Math.min(620, Math.round(this.noiseFloorRms * 2.0)));

    if (rmsEnergy >= gateThreshold) {
      this.lastSpeechFrameAt = now;
      this.lastCallerActivityAt = now;
      if (!this.audioStreamOpen && this.preRollFrames.length > 0) {
        for (const preFrame of this.preRollFrames) {
          this.inboundAudioBatch.push(preFrame);
          this.inboundAudioSamples += preFrame.length;
        }
        this.preRollFrames = [];
      }
      this.audioStreamOpen = true;
      this.inboundAudioBatch.push(pcm16k);
      this.inboundAudioSamples += pcm16k.length;
      this.flushInboundSipAudioBatch(false);
      return;
    }

    if (this.audioStreamOpen && now - this.lastSpeechFrameAt <= 1100) {
      this.inboundAudioBatch.push(pcm16k);
      this.inboundAudioSamples += pcm16k.length;
      this.flushInboundSipAudioBatch(false);
      return;
    }

    if (this.audioStreamOpen) {
      this.flushInboundSipAudioBatch(true);
      this.audioStreamOpen = false;
      this.geminiBridge.sendAudioStreamEnd();
    }

    this.preRollFrames.push(pcm16k);
    if (this.preRollFrames.length > 5) {
      this.preRollFrames.shift();
    }
    this.gatedSilenceFrames++;
  }

  private createGeminiBridge(
    callId: string,
    mode: 'sip' | 'browser-test'
  ): GeminiLiveBridge {
    return new GeminiLiveBridge(this.config, {
      onAudioOutput24kBase64: (base64Pcm24k) => {
        if (!this.activeCall || this.activeCall.callId !== callId) return;
        this.markAiSpeaking();

        const pcm24k = base64ToPcm16(base64Pcm24k);
        this.callRecorder?.appendAiPcm24k(pcm24k);

        if (mode === 'sip' && this.rtpSession) {
          this.rtpSession.enqueueGeminiAudio24k(pcm24k);
        } else if (mode === 'browser-test' && this.browserTestClient) {
          this.sendToClient(this.browserTestClient, {
            type: 'test:audio',
            payload: { audio: base64Pcm24k },
          });
        }
      },
      onInterrupted: () => {
        if (!this.activeCall || this.activeCall.callId !== callId) return;
        this.callRecorder?.handleAiInterrupted();
        this.activeCall.bargeInCount++;
        this.activeCall.aiSpeaking = false;
        this.broadcastCallUpdate();

        if (mode === 'sip' && this.rtpSession) {
          this.rtpSession.flushOutboundQueue();
        } else if (mode === 'browser-test' && this.browserTestClient) {
          this.sendToClient(this.browserTestClient, { type: 'test:interrupted' });
        }
        this.log('GEMINI', 'info', 'Gemini Live signaled caller barge-in interruption');
      },
      onTurnComplete: () => {
        if (this.activeCall?.callId === callId) {
          this.lastAiActivityAt = Date.now();
          this.activeCall.aiSpeaking = false;
          this.broadcastCallUpdate();
        }
      },
      onInputTranscript: (text) => {
        if (this.activeCall?.callId === callId) {
          this.lastCallerActivityAt = Date.now();
          this.appendTranscript('caller', text);

          // Operator Voice / Voicemail Auto-Cut (AMD) on outbound SIP calls within first 16s
          if (
            mode === 'sip' &&
            this.activeOutboundContactId &&
            this.config.voicemailAutoCut !== false &&
            !this.activeOutboundVoicemailCut
          ) {
            const elapsedSec =
              (Date.now() - Date.parse(this.activeCall.startedAt)) / 1000;
            if (elapsedSec <= 16 && isOperatorOrVoicemailSpeech(text)) {
              this.activeOutboundVoicemailCut = true;
              this.activeOutboundOutcomeTag = 'voicemail_cut';
              this.activeOutboundOutcome = `Auto-cut operator/voicemail: "${text.slice(0, 80)}"`;
              this.log(
                'SYSTEM',
                'info',
                `Operator/Voicemail Auto-Cut triggered (${Math.round(elapsedSec)}s) — hanging up to save tokens & SIP balance`
              );
              this.sipClient.hangupCall(callId);
              this.endCurrentCall(
                'completed',
                'Operator/voicemail message detected — auto-disconnected to save tokens'
              );
            }
          }
        }
      },
      onOutputTranscript: (text) => {
        if (this.activeCall?.callId === callId) {
          this.lastAiActivityAt = Date.now();
          this.appendTranscript('agent', text);
        }
      },
      onTransferRequested: (targetExt, reason) => {
        if (this.activeCall?.callId === callId) {
          let effectiveExt = targetExt;
          if (effectiveExt === (this.config.transferExtension || '101')) {
            const matchedCust =
              searchSmartIspCustomers(
                this.activeCall.matchedCustomerUsername ||
                  this.activeCall.callerNumber,
                this.smartIspCustomers
              )[0];
            const zoneRule = this.resolveZoneRoute(reason, matchedCust?.zone);
            if (zoneRule?.transferExtension?.trim()) {
              effectiveExt = zoneRule.transferExtension.trim();
            }
          }
          this.appendTranscript(
            'system',
            `AI triggered call transfer to extension ${effectiveExt} (${reason})`
          );
          this.transferActiveCall(effectiveExt);
        }
      },
      onComplaintReported: (reported) => {
        if (!this.activeCall || this.activeCall.callId !== callId) return;
        const callerNumber = this.activeCall.callerNumber;
        const matchedCust = searchSmartIspCustomers(
          reported.phoneNumber ||
            this.activeCall.matchedCustomerUsername ||
            callerNumber,
          this.smartIspCustomers
        )[0];
        const zoneRule = this.resolveZoneRoute(
          `${reported.address || ''} ${reported.summary || ''}`,
          matchedCust?.zone
        );

        const complaint: ComplaintRecord = {
          id: crypto.randomBytes(5).toString('hex'),
          callId,
          callerNumber,
          customerName: reported.customerName || matchedCust?.name,
          phoneNumber: reported.phoneNumber || matchedCust?.phoneNumber,
          address: reported.address || matchedCust?.zone,
          category: reported.category,
          severity: reported.severity,
          summary: reported.summary,
          status: 'open',
          ...(zoneRule?.technicianName
            ? { assignedTechnician: zoneRule.technicianName }
            : {}),
          ...(zoneRule?.phoneNumber
            ? { assignedTechnicianPhone: zoneRule.phoneNumber }
            : {}),
          telegramSent: false,
          createdAt: new Date().toISOString(),
        };
        this.activeCallComplaints.push(complaint);
        this.tickets = saveTickets(this.tenantUid, [complaint, ...this.tickets]);
        this.broadcast({ type: 'tickets:update', payload: this.tickets });
        this.appendTranscript(
          'system',
          `Team alert logged [${complaint.severity.toUpperCase()} · ${complaint.category}]${complaint.assignedTechnician ? ` · Tech: ${complaint.assignedTechnician}` : ''}: ${complaint.summary}`
        );
        this.broadcast({ type: 'complaint:logged', payload: complaint });

        const targetChatId =
          zoneRule?.telegramChatId?.trim() || this.config.telegramChatId;
        if (
          this.config.telegramEnabled &&
          this.config.telegramBotToken &&
          targetChatId
        ) {
          void sendTelegramComplaintAlert({
            botToken: this.config.telegramBotToken,
            chatId: targetChatId,
            complaint,
            channelMode: mode,
            sipExtension: this.config.sipUsername,
          })
            .then(() => {
              complaint.telegramSent = true;
              this.tickets = saveTickets(this.tenantUid, this.tickets);
              this.broadcast({ type: 'tickets:update', payload: this.tickets });
              this.log(
                'SYSTEM',
                'info',
                `Telegram alert delivered [${complaint.category}] (chat=${targetChatId})`
              );
              if (this.activeCall?.callId === callId) {
                this.appendTranscript(
                  'system',
                  `Telegram notification sent to ${targetChatId}`
                );
              }
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              complaint.telegramError = msg;
              this.tickets = saveTickets(this.tenantUid, this.tickets);
              this.log('SYSTEM', 'error', `Telegram alert failed: ${msg}`);
              if (this.activeCall?.callId === callId) {
                this.appendTranscript(
                  'system',
                  `Telegram notification failed: ${msg}`
                );
              }
            });
        } else {
          this.log(
            'SYSTEM',
            'warn',
            'Team alert logged, but Telegram alerts are disabled or missing Bot Token / Chat ID.'
          );
        }
      },
      onBillingOutcomeRecorded: (details: BillingOutcomeDetails) => {
        if (!this.activeCall || this.activeCall.callId !== callId) return;
        const tag = normalizeOutcomeTag(details.doNotCall ? 'dnd' : details.outcome);
        const formatted = `${tag}: ${details.note}${details.promiseDate ? ` (Promise: ${details.promiseDate})` : ''}`;
        this.activeOutboundOutcome = formatted;
        this.activeOutboundOutcomeTag = tag;
        this.activeOutboundPromiseDate = details.promiseDate || null;
        this.activeOutboundCallbackDelayMin = details.callbackDelayMinutes || null;
        this.activeOutboundDndRequested = Boolean(details.doNotCall || tag === 'dnd');

        this.appendTranscript('system', `Outbound outcome [${tag}]: ${details.note}`);
        if (this.activeOutboundContactId) {
          const contact = this.campaign.contacts.find(
            (c) => c.id === this.activeOutboundContactId
          );
          if (this.activeOutboundDndRequested && contact) {
            try {
              this.addDndNumber(contact.phoneNumber);
            } catch {
              // ignore invalid number
            }
          }
          if (contact) {
            this.updateContactRecord(contact.id, {
              outcomeTag: tag,
              ...(details.promiseDate ? { promiseDate: details.promiseDate } : {}),
              lastResult: formatted,
            });
          }
        }
      },
      onLookupIspCustomer: async (query) => {
        const result = await this.lookupSmartIspCustomer(query, true);
        if (this.activeCall?.callId === callId) {
          if (result.found && result.matches[0]) {
            const m = result.matches[0];
            this.activeCall.matchedCustomerName = m.name;
            this.activeCall.matchedCustomerUsername = m.username;
            this.activeCall.matchedCustomerDue =
              m.dueAmount || m.billAmount || m.expiredDate;
            if (m.onlineStatus) {
              this.activeCall.matchedCustomerOnlineStatus = m.onlineStatus;
            }
            if (m.onuStatus) {
              this.activeCall.matchedCustomerOnuStatus = m.onuStatus;
            }
            if (m.onuPower) {
              this.activeCall.matchedCustomerOnuPower = m.onuPower;
            }
            this.broadcastCallUpdate();
          }
          this.appendTranscript(
            'system',
            result.found
              ? `Live billing lookup "${query}": ${result.matches[0].name} (${result.matches[0].username}, status: ${result.matches[0].status}${result.matches[0].onlineStatus ? `, user: ${result.matches[0].onlineStatus}` : ''}${result.matches[0].onuStatus ? `, ONU: ${result.matches[0].onuStatus}` : ''}, due/bill: ${result.matches[0].dueAmount || result.matches[0].billAmount || '-'}, exp: ${result.matches[0].expiredDate})`
              : `Live billing lookup "${query}": no matching customer found`
          );
        }
        return result;
      },
      onCheckLineStatus: async (query) => {
        const res = await this.checkCustomerLineStatus(query);
        if (this.activeCall?.callId === callId) {
          this.appendTranscript(
            'system',
            `Live ONU/Line check (${res.username || query}): User=${res.onlineStatus.toUpperCase()}, ONU=${res.onuStatus.toUpperCase()}${res.onuPower ? ` (${res.onuPower})` : ''}${res.uptime ? `, Uptime=${res.uptime}` : ''}`
          );
        }
        return res as unknown as Record<string, unknown>;
      },
      onSendCustomerMessage: async (payload) => {
        const fallbackPhone =
          payload.phoneNumber ||
          this.activeCall?.callerNumber ||
          '';
        const log = await this.sendCustomerMessage({
          channel: payload.channel,
          phoneNumber: fallbackPhone,
          customerName:
            payload.customerName || this.activeCall?.matchedCustomerName,
          username: this.activeCall?.matchedCustomerUsername,
          text: payload.message,
          templateKind: payload.templateKind || 'payment',
          callId,
        });
        if (this.activeCall?.callId === callId) {
          this.appendTranscript(
            'system',
            `${log.channel.toUpperCase()} message ${log.status} for ${log.phoneNumber}`
          );
        }
        return {
          ok: log.status !== 'failed',
          status: log.status,
          channel: log.channel,
          phoneNumber: log.phoneNumber,
        };
      },
      onMikrotikLineAction: async (payload) => {
        const targetUser =
          payload.username || this.activeCall?.matchedCustomerUsername || '';
        const res = await this.executeMikrotikControl({
          action: payload.action,
          username: targetUser,
          profile: payload.profile,
        });
        if (this.activeCall?.callId === callId) {
          this.appendTranscript('system', `AI MikroTik action: ${res.message}`);
        }
        return res;
      },
      onSubmitPaymentTrx: async (payload) => {
        const res = await this.submitCustomerPayment({
          trxId: payload.trxId,
          provider: payload.provider,
          amount: payload.amount,
          username:
            payload.username || this.activeCall?.matchedCustomerUsername,
          customerName: this.activeCall?.matchedCustomerName,
          customerPhone: this.activeCall?.callerNumber,
          source: 'voice',
        });
        if (this.activeCall?.callId === callId) {
          this.appendTranscript('system', `Voice payment TrxID: ${res.message}`);
        }
        return {
          ok: true,
          autoVerified: res.autoVerified,
          reconnected: res.reconnected,
          status: res.payment.status,
          message: res.message,
        };
      },
      onOutboundHangupRequested: (reason) => {
        this.scheduleOutboundCallClose(callId, mode, reason);
      },
      onError: (message) => {
        if (mode === 'browser-test' && this.browserTestClient) {
          this.sendToClient(this.browserTestClient, {
            type: 'test:error',
            payload: { message },
          });
        }
      },
      onLog: (level, message) => this.log('GEMINI', level, message),
    });
  }

  private startCampaignScheduler(): void {
    if (this.campaignScheduleTimer) return;
    this.campaignScheduleTimer = setInterval(() => {
      this.checkScheduledCampaignTick();
    }, 10_000);
  }

  private maybeSendAutoDailyTelegramSummary(): void {
    if (
      !this.config.telegramEnabled ||
      !this.config.dailySummaryTelegramEnabled ||
      !this.config.telegramBotToken ||
      !this.config.telegramChatId
    ) {
      return;
    }
    const tz = this.campaign.schedule.timezone || 'Asia/Dhaka';
    const { dateISO } = getZonedClockParts(tz);
    if (this.lastDailySummaryDateISO === dateISO) return;
    this.lastDailySummaryDateISO = dateISO;
    void this.sendDailyTelegramSummaryNow().catch((err) => {
      this.log(
        'SYSTEM',
        'warn',
        `Auto daily Telegram summary failed: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  }

  private checkScheduledCampaignTick(): void {
    // Daily background recording retention cleanup (once every 12h)
    if (Date.now() - this.lastRetentionCleanupMs > 12 * 60 * 60 * 1000) {
      this.lastRetentionCleanupMs = Date.now();
      if (this.config.recordingRetentionDays > 0) {
        pruneRecordingsOlderThanDays(
          this.tenantUid,
          this.config.recordingRetentionDays
        );
      }
    }

    // Background periodic ISP billing panel auto-sync (minute-level precision, min 1 min)
    const syncMinutes =
      typeof this.config.smartIsp?.autoSyncIntervalMinutes === 'number' &&
      Number.isFinite(this.config.smartIsp.autoSyncIntervalMinutes)
        ? this.config.smartIsp.autoSyncIntervalMinutes
        : Math.round((this.config.smartIsp?.autoSyncIntervalHours || 0) * 60);

    if (
      this.config.smartIsp?.enabled &&
      this.config.smartIsp.panelUrl &&
      syncMinutes > 0 &&
      !this.smartIspSyncInFlight
    ) {
      const intervalMs = syncMinutes * 60 * 1000;
      const lastSyncMs = this.config.smartIsp.lastSyncAt
        ? Date.parse(this.config.smartIsp.lastSyncAt)
        : 0;
      const lastRefMs = Math.max(
        Number.isFinite(lastSyncMs) ? lastSyncMs : 0,
        this.lastSmartIspAutoSyncAttemptMs
      );
      if (!lastRefMs || Date.now() - lastRefMs >= intervalMs) {
        this.lastSmartIspAutoSyncAttemptMs = Date.now();
        void this.syncSmartIspPanel().catch((err) => {
          this.log(
            'SYSTEM',
            'warn',
            `Background ISP panel auto-sync failed: ${err instanceof Error ? err.message : String(err)}`
          );
        });
      }
    }

    // Automatic Smart Reminder Funnel (WA -> SMS -> Voice) every 30 minutes
    if (
      this.config.messaging?.reminderFunnelEnabled &&
      Date.now() - this.lastReminderFunnelAttemptMs > 30 * 60_000
    ) {
      this.lastReminderFunnelAttemptMs = Date.now();
      void this.runSmartReminderFunnel(false).catch(() => {});
    }

    // Automatic scheduled callback execution (even when campaign itself is idle/completed)
    if (
      this.config.autoCallbackEnabled !== false &&
      !this.autoCallbackInFlight &&
      !this.campaignLoopRunning &&
      !this.activeCall &&
      !this.activeOutboundCallId &&
      (this.campaign.status === 'idle' || this.campaign.status === 'completed') &&
      (!this.activeTenant || this.activeTenant.plan !== 'expired') &&
      this.sipClient.getStatusSnapshot().sipState === 'registered' &&
      isWithinCallingWindow(this.campaign.schedule)
    ) {
      const nowMs = Date.now();
      const dueCallback = this.campaign.contacts.find(
        (c) =>
          c.status === 'pending' &&
          c.outcomeTag === 'callback_requested' &&
          Boolean(c.nextRetryAt) &&
          Date.parse(String(c.nextRetryAt)) <= nowMs &&
          !isPhoneInDndList(c.phoneNumber, this.config.dndNumbers)
      );
      if (dueCallback) {
        this.autoCallbackInFlight = true;
        this.log(
          'SYSTEM',
          'info',
          `Auto-callback due -> dialing ${dueCallback.name} (${dueCallback.phoneNumber})`
        );
        void this.dialSingleCampaignContact(dueCallback).finally(() => {
          this.autoCallbackInFlight = false;
        });
        return;
      }
    }

    if (this.campaign.status !== 'scheduled_hold') return;

    const totalQueued = this.countPendingOrRetryContacts();
    if (totalQueued === 0) {
      this.campaign = saveCampaign(this.tenantUid, {
        ...this.campaign,
        status: 'completed',
        holdReason: null,
        currentContactId: null,
      });
      this.broadcastCampaignUpdate();
      this.maybeSendAutoDailyTelegramSummary();
      return;
    }

    if (this.activeTenant && this.activeTenant.plan === 'expired') {
      return;
    }

    const withinWindow = isWithinCallingWindow(this.campaign.schedule);

    if (!withinWindow) {
      const refreshedReason = buildHoldReasonMessage(
        this.campaign.schedule,
        totalQueued
      );
      if (this.campaign.holdReason !== refreshedReason) {
        this.campaign = saveCampaign(this.tenantUid, {
          ...this.campaign,
          holdReason: refreshedReason,
        });
        this.broadcastCampaignUpdate();
      }
      return;
    }

    // Check if any contact is ready right now (vs waiting for a future auto-retry or callback timer)
    const readyNow = this.getReadyContactsToDial();
    if (readyNow.length === 0) {
      const earliestRetry = this.getEarliestPendingRetryIso();
      if (earliestRetry) {
        const waitRetryMsg = `Waiting for scheduled retry / customer callback at ${formatBstTime(earliestRetry)} BST (${totalQueued} queued).`;
        if (this.campaign.holdReason !== waitRetryMsg) {
          this.campaign = saveCampaign(this.tenantUid, {
            ...this.campaign,
            holdReason: waitRetryMsg,
          });
          this.broadcastCampaignUpdate();
        }
      }
      return;
    }

    const sipSnap = this.sipClient.getStatusSnapshot();
    if (sipSnap.sipState !== 'registered') {
      const waitSipReason =
        'Calling window is open — waiting for SIP trunk registration to resume automatically.';
      if (this.campaign.holdReason !== waitSipReason) {
        this.campaign = saveCampaign(this.tenantUid, {
          ...this.campaign,
          holdReason: waitSipReason,
        });
        this.broadcastCampaignUpdate();
      }
      return;
    }

    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'running',
      holdReason: null,
    });
    this.broadcastCampaignUpdate();
    this.log(
      'SYSTEM',
      'info',
      `Calling window / retry timer ready — automatically resuming campaign (${readyNow.length} ready, ${totalQueued} queued)`
    );
    void this.runCampaignLoop();
  }

  private async runCampaignLoop(): Promise<void> {
    if (this.campaignLoopRunning) return;
    this.campaignLoopRunning = true;

    try {
      while (this.campaign.status === 'running') {
        if (this.activeCall) {
          await this.sleepCampaignDelay(2);
          continue;
        }

        const totalQueued = this.countPendingOrRetryContacts();
        if (totalQueued === 0) {
          this.campaign = saveCampaign(this.tenantUid, {
            ...this.campaign,
            status: 'completed',
            holdReason: null,
            currentContactId: null,
          });
          this.broadcastCampaignUpdate();
          this.log('SYSTEM', 'info', 'Outbound campaign completed');
          this.maybeSendAutoDailyTelegramSummary();
          break;
        }

        // Enforce daily calling schedule & holidays: hold until next valid window
        if (!isWithinCallingWindow(this.campaign.schedule)) {
          const holdReason = buildHoldReasonMessage(
            this.campaign.schedule,
            totalQueued
          );
          this.campaign = saveCampaign(this.tenantUid, {
            ...this.campaign,
            status: 'scheduled_hold',
            holdReason,
            currentContactId: null,
          });
          this.broadcastCampaignUpdate();
          this.log('SYSTEM', 'info', holdReason);
          this.maybeSendAutoDailyTelegramSummary();
          break;
        }

        const readyContacts = this.getReadyContactsToDial();
        if (readyContacts.length === 0) {
          // Only future auto-retry / callback contacts remain -> hold cleanly so 15s scheduler resumes at exact retry time
          const earliestRetry = this.getEarliestPendingRetryIso();
          const waitMsg = earliestRetry
            ? `Waiting for auto-retry / callback at ${formatBstTime(earliestRetry)} BST (${totalQueued} queued).`
            : `Holding ${totalQueued} retry contact(s) until next retry slot.`;
          this.campaign = saveCampaign(this.tenantUid, {
            ...this.campaign,
            status: 'scheduled_hold',
            holdReason: waitMsg,
            currentContactId: null,
          });
          this.broadcastCampaignUpdate();
          this.log('SYSTEM', 'info', waitMsg);
          break;
        }

        const sipSnap = this.sipClient.getStatusSnapshot();
        if (sipSnap.sipState !== 'registered') {
          const nextStatus = this.campaign.schedule.enabled
            ? ('scheduled_hold' as const)
            : ('paused' as const);
          this.log(
            'SIP',
            'warn',
            `Campaign ${nextStatus === 'scheduled_hold' ? 'held' : 'paused'} automatically because SIP trunk is no longer registered.`
          );
          this.campaign = saveCampaign(this.tenantUid, {
            ...this.campaign,
            status: nextStatus,
            holdReason:
              nextStatus === 'scheduled_hold'
                ? 'SIP trunk disconnected — holding schedule until SIP re-registers.'
                : null,
            currentContactId: null,
          });
          this.broadcastCampaignUpdate();
          break;
        }

        const nextContact = readyContacts[0];
        await this.dialSingleCampaignContact(nextContact);

        if (
          this.campaign.status === 'running' &&
          this.getReadyContactsToDial().length > 0
        ) {
          await this.sleepCampaignDelay(this.campaign.delayBetweenCallsSec);
        }
      }
    } finally {
      this.campaignLoopRunning = false;
      if (this.campaign.status !== 'running' && this.campaign.currentContactId) {
        this.campaign = saveCampaign(this.tenantUid, {
          ...this.campaign,
          currentContactId: null,
        });
        this.broadcastCampaignUpdate();
      }
    }
  }

  private async dialSingleCampaignContact(
    contact: CampaignContact,
    opts?: {
      isFollowUp?: boolean;
      followUpContext?: string;
      manualTopic?: string;
      skipCampaignPersistence?: boolean;
    }
  ): Promise<void> {
    const callId = `ob-${crypto.randomBytes(6).toString('hex')}`;
    const advertisedIp = this.sipClient.getSdpAdvertisedIp();
    const persistToCampaign = !opts?.skipCampaignPersistence;

    this.activeOutboundCallId = callId;
    this.activeOutboundContactId = persistToCampaign ? contact.id : null;
    this.activeOutboundOutcome = null;
    this.activeOutboundOutcomeTag = null;
    this.activeOutboundPromiseDate = null;
    this.activeOutboundCallbackDelayMin = null;
    this.activeOutboundDndRequested = false;
    this.activeOutboundVoicemailCut = false;
    this.activeCallDirection = 'outbound';

    const nextAttemptNumber = contact.attempts + 1;

    if (persistToCampaign) {
      this.campaign = saveCampaign(this.tenantUid, {
        ...this.campaign,
        currentContactId: contact.id,
        contacts: this.campaign.contacts.map((c) =>
          c.id === contact.id
            ? {
                ...c,
                status: 'dialing',
                attempts: nextAttemptNumber,
                nextRetryAt: null,
                lastCalledAt: new Date().toISOString(),
              }
            : c
        ),
      });
      this.broadcastCampaignUpdate();
    }

    const rtp = new RtpSession({
      localBindIp: '0.0.0.0',
      portRangeStart: this.config.rtpPortRangeStart,
      portRangeEnd: this.config.rtpPortRangeEnd,
      remoteIp: '',
      remotePort: 0,
      codec: 'PCMU',
      payloadType: 0,
      telephoneEventPt: 101,
      onAudio16k: (pcm16k, rmsEnergy) => {
        this.handleIncomingSipAudio(pcm16k, rmsEnergy);
      },
      onSymmetricNatLatched: (newEndpoint) => {
        if (this.activeCall?.callId === callId) {
          this.activeCall.remoteRtpEndpoint = newEndpoint;
          this.broadcastCallUpdate();
        }
      },
      onLog: (level, message) => this.log('RTP', level, message),
    });

    try {
      const rtpPort = await rtp.start();
      const inviteRes = await this.sipClient.makeOutboundCall({
        callId,
        targetNumber: contact.phoneNumber,
        rtpPort,
        advertisedIp,
        ringTimeoutSec: this.campaign.ringTimeoutSec,
        onRinging: () => {
          if (persistToCampaign) {
            this.updateContactRecord(contact.id, { status: 'ringing' });
          }
        },
      });

      this.activeOutboundCallId = null;

      if (!inviteRes.ok) {
        rtp.stop();
        if (persistToCampaign) {
          const isRetryableStatus =
            inviteRes.status === 'no_answer' || inviteRes.status === 'busy';
          const canRetry =
            isRetryableStatus && nextAttemptNumber <= this.campaign.maxRetries;
          const nextRetryAt = canRetry
            ? new Date(
                Date.now() + this.campaign.retryDelayMin * 60_000
              ).toISOString()
            : null;
          const nextStatus =
            inviteRes.status === 'cancelled'
              ? ('pending' as const)
              : inviteRes.status;
          this.updateContactRecord(contact.id, {
            status: nextStatus,
            nextRetryAt,
            lastResult: canRetry
              ? `${inviteRes.reason} (Auto-retry #${nextAttemptNumber}/${this.campaign.maxRetries} in ${this.campaign.retryDelayMin}m)`
              : inviteRes.reason,
          });
        }
        this.activeOutboundContactId = null;
        return;
      }

      rtp.setRemoteEndpoint({
        remoteIp: inviteRes.sdp.remoteIp,
        remotePort: inviteRes.sdp.remotePort,
        codec: inviteRes.sdp.codec,
        payloadType: inviteRes.sdp.payloadType,
        telephoneEventPt: inviteRes.sdp.telephoneEventPt,
      });

      this.rtpSession = rtp;
      this.transcript = [];
      this.activeCallComplaints = [];
      this.resetCallAudioGatingState();
      this.callRecorder = new CallAudioRecorder(
        this.tenantUid,
        `rec_${crypto.randomBytes(6).toString('hex')}`
      );

      this.activeCall = {
        callId,
        mode: 'sip',
        callerUri: `sip:${contact.phoneNumber}@${this.config.sipDomain}`,
        callerNumber: `${contact.name} (${contact.phoneNumber})`,
        matchedCustomerName: contact.name,
        matchedCustomerUsername: contact.username,
        matchedCustomerDue: contact.billAmount || contact.expiredDate,
        codec: inviteRes.sdp.codec,
        startedAt: new Date().toISOString(),
        status: 'active',
        remoteRtpEndpoint: rtp.getRemoteEndpoint(),
        natMappedAddress: `${advertisedIp}:${rtpPort}`,
        bargeInCount: 0,
        aiSpeaking: false,
        callerSpeaking: false,
      };
      if (persistToCampaign) {
        this.updateContactRecord(contact.id, { status: 'answered' });
      }
      this.broadcastCallUpdate();
      this.appendTranscript(
        'system',
        opts?.isFollowUp
          ? `Support follow-up call answered by ${contact.name} (${contact.phoneNumber})`
          : `Outbound campaign call answered by ${contact.name} (${contact.phoneNumber})`
      );

      const outboundContext: OutboundCallContext = {
        campaignId: this.campaign.id,
        contactId: contact.id,
        campaignMode: this.campaign.campaignMode,
        isFollowUp: opts?.isFollowUp,
        followUpContext: opts?.followUpContext,
        manualTopic: opts?.manualTopic,
        name: contact.name,
        username: contact.username,
        phoneNumber: contact.phoneNumber,
        expiredDate: contact.expiredDate,
        remainingDays: contact.remainingDays ?? null,
        billAmount: contact.billAmount,
        reminderTemplate: opts?.manualTopic
          ? opts.manualTopic
          : opts?.isFollowUp
            ? 'Warmly follow up on the customer’s recent support issue, ask if their internet is running smoothly now, record outcome (resolved or complaint), and say a polite brief goodbye.'
            : this.campaign.reminderTemplate,
      };

      this.geminiBridge = this.createGeminiBridge(callId, 'sip');
      await this.geminiBridge.connect(
        `${contact.name} (${contact.phoneNumber})`,
        () => this.resolveTenantCredentials().keyPool,
        outboundContext
      );
      this.startOutboundBillingDurationGuard(callId, 'sip');
      this.startSilenceWatchdog(callId, 'sip', true);

      const callResult = await this.waitForActiveCallEnd();

      if (persistToCampaign) {
        if (this.activeOutboundDndRequested) {
          this.updateContactRecord(contact.id, {
            status: 'skipped',
            outcomeTag: 'dnd',
            nextRetryAt: null,
            durationSec: callResult.durationSec,
            lastResult: this.activeOutboundOutcome || 'DND requested — opted out',
            ...(callResult.hasRecording && callResult.recordingId
              ? { lastCallId: callResult.recordingId, hasRecording: true }
              : {}),
          });
        } else if (
          this.activeOutboundOutcomeTag === 'callback_requested' &&
          this.activeOutboundCallbackDelayMin
        ) {
          const cbAt = new Date(
            Date.now() + this.activeOutboundCallbackDelayMin * 60_000
          ).toISOString();
          this.updateContactRecord(contact.id, {
            status: 'pending',
            outcomeTag: 'callback_requested',
            nextRetryAt: cbAt,
            durationSec: callResult.durationSec,
            lastResult: `${this.activeOutboundOutcome || 'Callback requested'} (Scheduled ${formatBstTime(cbAt)} BST)`,
            ...(callResult.hasRecording && callResult.recordingId
              ? { lastCallId: callResult.recordingId, hasRecording: true }
              : {}),
          });
        } else if (this.activeOutboundVoicemailCut) {
          const canRetry = nextAttemptNumber <= this.campaign.maxRetries;
          const nextRetryAt = canRetry
            ? new Date(
                Date.now() + this.campaign.retryDelayMin * 60_000
              ).toISOString()
            : null;
          this.updateContactRecord(contact.id, {
            status: 'no_answer',
            outcomeTag: 'voicemail_cut',
            nextRetryAt,
            durationSec: callResult.durationSec,
            lastResult: canRetry
              ? `Operator/Voicemail cut (Auto-retry in ${this.campaign.retryDelayMin}m)`
              : 'Operator/Voicemail cut (Max retries reached)',
            ...(callResult.hasRecording && callResult.recordingId
              ? { lastCallId: callResult.recordingId, hasRecording: true }
              : {}),
          });
        } else {
          this.updateContactRecord(contact.id, {
            status: 'completed',
            outcomeTag: this.activeOutboundOutcomeTag || 'other',
            ...(this.activeOutboundPromiseDate
              ? { promiseDate: this.activeOutboundPromiseDate }
              : {}),
            nextRetryAt: null,
            durationSec: callResult.durationSec,
            lastResult: this.activeOutboundOutcome || 'Call completed',
            ...(callResult.hasRecording && callResult.recordingId
              ? { lastCallId: callResult.recordingId, hasRecording: true }
              : {}),
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log('GEMINI', 'error', `Outbound call error (${contact.phoneNumber}): ${msg}`);
      rtp.stop();
      if (this.activeCall?.callId === callId) {
        this.endCurrentCall('failed', msg);
      }
      if (persistToCampaign) {
        this.updateContactRecord(contact.id, {
          status: 'failed',
          lastResult: msg,
        });
      }
    } finally {
      this.activeOutboundCallId = null;
      this.activeOutboundContactId = null;
      this.activeOutboundOutcome = null;
      this.activeOutboundOutcomeTag = null;
      this.activeOutboundPromiseDate = null;
      this.activeOutboundCallbackDelayMin = null;
      this.activeOutboundDndRequested = false;
      this.activeOutboundVoicemailCut = false;
    }
  }

  private waitForActiveCallEnd(): Promise<{
    durationSec: number;
    recordingId?: string;
    hasRecording: boolean;
  }> {
    return new Promise((resolve) => {
      this.activeCallWaiters.push(resolve);
    });
  }

  private sleepCampaignDelay(sec: number): Promise<void> {
    return new Promise((resolve) => {
      this.campaignDelayResolve = resolve;
      this.campaignDelayTimer = setTimeout(() => {
        this.campaignDelayTimer = null;
        this.campaignDelayResolve = null;
        resolve();
      }, sec * 1000);
    });
  }

  private updateContactRecord(
    contactId: string,
    patch: Partial<CampaignContact>
  ): void {
    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      contacts: this.campaign.contacts.map((c) =>
        c.id === contactId ? { ...c, ...patch } : c
      ),
    });
    this.broadcastCampaignUpdate();
  }

  private broadcastCampaignUpdate(): void {
    this.broadcast({ type: 'campaign:update', payload: this.campaign });
  }

  private endCurrentCall(
    finalStatus: 'completed' | 'transferred' | 'failed',
    reason: string
  ): void {
    if (!this.activeCall) return;

    const finished = this.activeCall;
    this.activeCall = null;

    this.clearOutboundBillingTimers();
    this.clearSilenceWatchdog();

    const silenceSavedPct =
      this.config.tokenSaverEnabled !== false &&
      this.totalInboundFrames >= 10 &&
      this.gatedSilenceFrames > 0
        ? Math.round((this.gatedSilenceFrames / this.totalInboundFrames) * 100)
        : undefined;

    if (silenceSavedPct !== undefined) {
      this.log(
        'GEMINI',
        'info',
        `Token Saver skipped ${silenceSavedPct}% idle silence audio (${this.gatedSilenceFrames}/${this.totalInboundFrames} frames gated)`
      );
    }

    if (this.callerSpeechTimer) {
      clearTimeout(this.callerSpeechTimer);
      this.callerSpeechTimer = null;
    }
    if (this.aiSpeechTimer) {
      clearTimeout(this.aiSpeechTimer);
      this.aiSpeechTimer = null;
    }

    this.cleanupBridgeResources();
    this.resetCallAudioGatingState();

    if (this.rtpSession) {
      this.rtpSession.stop();
      this.rtpSession = null;
    }

    if (this.geminiBridge) {
      this.geminiBridge.close();
      this.geminiBridge = null;
    }

    this.browserTestClient = null;
    this.appendTranscript('system', reason);
    this.broadcastCallUpdate();

    const endedAt = new Date().toISOString();
    const durationSec = Math.max(
      1,
      Math.round(
        (new Date(endedAt).getTime() - new Date(finished.startedAt).getTime()) /
          1000
      )
    );

    const finalizedRecording = this.callRecorder
      ? this.callRecorder.finalize()
      : null;
    this.callRecorder = null;

    const complaintsSnapshot = [...this.activeCallComplaints];
    const inferredOutcomeTag: CallOutcomeTag | undefined =
      this.activeOutboundOutcomeTag ||
      (complaintsSnapshot.length > 0
        ? normalizeOutcomeTag(complaintsSnapshot[0].category)
        : undefined);
    const sentiment = detectCallSentiment(this.transcript, complaintsSnapshot);

    const historyRecord: CallHistoryRecord = {
      id: crypto.randomBytes(6).toString('hex'),
      callId: finished.callId,
      mode: finished.mode,
      direction: this.activeCallDirection,
      callerNumber: finished.callerNumber,
      startedAt: finished.startedAt,
      endedAt,
      durationSec,
      codec: finished.codec,
      status: finalStatus,
      transferredTo: finished.transferredTo,
      bargeInCount: finished.bargeInCount,
      ...(inferredOutcomeTag ? { outcomeTag: inferredOutcomeTag } : {}),
      sentiment,
      ...(silenceSavedPct !== undefined ? { silenceSavedPct } : {}),
      ...(finalizedRecording?.saved
        ? {
            hasRecording: true,
            recordingId: finalizedRecording.recordingId,
          }
        : {}),
      ...(complaintsSnapshot.length > 0
        ? { complaints: complaintsSnapshot }
        : {}),
      transcript: [...this.transcript],
    };
    this.activeCallComplaints = [];
    this.activeCallDirection = 'inbound';

    this.callHistory = appendCallHistory(
      this.tenantUid,
      historyRecord,
      this.callHistory
    );
    this.broadcast({ type: 'history:append', payload: historyRecord });
    this.log(
      'SYSTEM',
      'info',
      `Call ${finished.callerNumber} ended (${finalStatus}, ${durationSec}s${inferredOutcomeTag ? `, tag=${inferredOutcomeTag}` : ''}${finalizedRecording?.saved ? ', WAV saved' : ''})`
    );

    if (this.activeCallWaiters.length > 0) {
      const waiters = [...this.activeCallWaiters];
      this.activeCallWaiters = [];
      for (const resolve of waiters) {
        resolve({
          durationSec,
          recordingId: finalizedRecording?.saved
            ? finalizedRecording.recordingId
            : undefined,
          hasRecording: Boolean(finalizedRecording?.saved),
        });
      }
    }

    if (
      finalStatus !== 'transferred' &&
      (!historyRecord.complaints || historyRecord.complaints.length === 0) &&
      this.config.telegramEnabled &&
      this.config.telegramBotToken &&
      this.config.telegramChatId
    ) {
      void this.runMissedTelegramSafetyNet(historyRecord);
    }

    // Auto-dispatch WhatsApp/SMS via linked QR session or configured gateway/webhook after eligible calls
    const autoWa = Boolean(
      this.config.messaging?.whatsappAutoAfterCall &&
        (this.whatsappSession.isConnected() ||
          this.config.messaging?.whatsappWebhookUrl?.trim())
    );
    const autoSms = Boolean(
      this.config.messaging?.smsAutoAfterCall &&
        this.config.messaging?.smsGatewayUrl?.trim()
    );
    const rawTargetPhone = normalizePhoneNumber(finished.callerNumber || '');
    const skipAutoMsg =
      !rawTargetPhone ||
      durationSec < 5 ||
      inferredOutcomeTag === 'already_paid' ||
      inferredOutcomeTag === 'dnd' ||
      inferredOutcomeTag === 'voicemail_cut' ||
      inferredOutcomeTag === 'wrong_number';
    if ((autoWa || autoSms) && !skipAutoMsg) {
      const templateKind: 'payment' | 'ticket' =
        complaintsSnapshot.length > 0 ||
        inferredOutcomeTag === 'complaint'
          ? 'ticket'
          : 'payment';
      const ticketId = complaintsSnapshot[0]?.id;
      if (autoWa) {
        void this.sendCustomerMessage({
          channel: 'whatsapp',
          phoneNumber: rawTargetPhone,
          customerName: finished.matchedCustomerName,
          username: finished.matchedCustomerUsername,
          templateKind,
          templateCtx: { ticketId },
          callId: finished.callId,
        }).catch(() => {});
      }
      if (autoSms) {
        void this.sendCustomerMessage({
          channel: 'sms',
          phoneNumber: rawTargetPhone,
          customerName: finished.matchedCustomerName,
          username: finished.matchedCustomerUsername,
          templateKind,
          templateCtx: { ticketId },
          callId: finished.callId,
        }).catch(() => {});
      }
    }

    const { webhookUrl } = this.resolveTenantCredentials();
    if (webhookUrl) {
      fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'call.ended', record: historyRecord }),
      }).catch((err) => {
        this.log(
          'SYSTEM',
          'warn',
          `Personal webhook delivery failed: ${err instanceof Error ? err.message : String(err)}`
        );
      });
    }
  }

  private async runMissedTelegramSafetyNet(
    record: CallHistoryRecord
  ): Promise<void> {
    try {
      const detected = await detectMissedTelegramAlert({
        callerNumber: record.callerNumber,
        transcript: record.transcript,
        keyPool: this.resolveTenantCredentials().keyPool,
      });
      if (!detected) return;

      const matchedCust = searchSmartIspCustomers(
        detected.phoneNumber || record.callerNumber,
        this.smartIspCustomers
      )[0];
      const zoneRule = this.resolveZoneRoute(
        `${detected.address || ''} ${detected.summary || ''}`,
        matchedCust?.zone
      );

      const complaint: ComplaintRecord = {
        id: crypto.randomBytes(5).toString('hex'),
        callId: record.callId,
        callerNumber: record.callerNumber,
        customerName: detected.customerName || matchedCust?.name,
        phoneNumber: detected.phoneNumber || matchedCust?.phoneNumber,
        address: detected.address || matchedCust?.zone,
        category: detected.category,
        severity: detected.severity,
        summary: detected.summary,
        status: 'open',
        ...(zoneRule?.technicianName
          ? { assignedTechnician: zoneRule.technicianName }
          : {}),
        ...(zoneRule?.phoneNumber
          ? { assignedTechnicianPhone: zoneRule.phoneNumber }
          : {}),
        telegramSent: false,
        createdAt: new Date().toISOString(),
      };

      this.tickets = saveTickets(this.tenantUid, [complaint, ...this.tickets]);
      this.broadcast({ type: 'tickets:update', payload: this.tickets });

      const targetChatId =
        zoneRule?.telegramChatId?.trim() || this.config.telegramChatId;
      await sendTelegramComplaintAlert({
        botToken: this.config.telegramBotToken,
        chatId: targetChatId,
        complaint,
        channelMode: record.mode,
        sipExtension: this.config.sipUsername,
      });

      complaint.telegramSent = true;
      this.tickets = saveTickets(this.tenantUid, this.tickets);
      this.broadcast({ type: 'tickets:update', payload: this.tickets });
      this.broadcast({ type: 'complaint:logged', payload: complaint });
      this.log(
        'SYSTEM',
        'info',
        `Post-call Telegram safety net delivered [${complaint.category}] for ${record.callerNumber} (chat=${targetChatId})`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(
        'SYSTEM',
        'warn',
        `Post-call Telegram safety net failed: ${msg}`
      );
    }
  }

  private resetCallAudioGatingState(): void {
    const now = Date.now();
    this.vadConsecutiveFrames = 0;
    this.inboundAudioBatch = [];
    this.inboundAudioSamples = 0;
    this.audioStreamOpen = false;
    this.lastSpeechFrameAt = 0;
    this.noiseFloorRms = 180;
    this.preRollFrames = [];
    this.browserPreRollBase64 = null;
    this.totalInboundFrames = 0;
    this.gatedSilenceFrames = 0;
    this.lastCallerActivityAt = now;
    this.lastAiActivityAt = now;
  }

  private clearSilenceWatchdog(): void {
    if (this.silenceWatchdogTimer) {
      clearInterval(this.silenceWatchdogTimer);
      this.silenceWatchdogTimer = null;
    }
  }

  private startSilenceWatchdog(
    callId: string,
    mode: 'sip' | 'browser-test',
    isOutbound: boolean
  ): void {
    this.clearSilenceWatchdog();
    if (
      mode !== 'sip' ||
      this.config.tokenSaverEnabled === false ||
      !this.config.silenceHangupSec ||
      this.config.silenceHangupSec <= 0
    ) {
      return;
    }

    const baseSec = this.config.silenceHangupSec;
    const limitSec = isOutbound
      ? Math.min(baseSec, 25)
      : Math.max(baseSec, 45);
    const limitMs = limitSec * 1000;

    this.silenceWatchdogTimer = setInterval(() => {
      if (
        !this.activeCall ||
        this.activeCall.callId !== callId ||
        this.activeCall.status === 'transferring' ||
        this.activeCall.status === 'bridged'
      ) {
        this.clearSilenceWatchdog();
        return;
      }

      if (
        this.activeCall.aiSpeaking ||
        (this.rtpSession && this.rtpSession.getQueuedDurationMs() > 0)
      ) {
        this.lastAiActivityAt = Date.now();
        return;
      }

      const lastActivityAt = Math.max(
        this.lastCallerActivityAt,
        this.lastAiActivityAt
      );
      if (Date.now() - lastActivityAt >= limitMs) {
        this.clearSilenceWatchdog();
        this.log(
          'SYSTEM',
          'info',
          `Dead-line silence guard: no caller speech for ${limitSec}s — disconnecting to save tokens`
        );
        this.sipClient.hangupCall(callId);
        this.endCurrentCall(
          'completed',
          `Auto-ended after ${limitSec}s of dead-line silence (Token Saver)`
        );
      }
    }, 2000);
  }

  private clearOutboundBillingTimers(): void {
    if (this.outboundWrapUpTimer) {
      clearTimeout(this.outboundWrapUpTimer);
      this.outboundWrapUpTimer = null;
    }
    if (this.outboundMaxDurationTimer) {
      clearTimeout(this.outboundMaxDurationTimer);
      this.outboundMaxDurationTimer = null;
    }
    if (this.outboundCloseDrainTimer) {
      clearTimeout(this.outboundCloseDrainTimer);
      this.outboundCloseDrainTimer = null;
    }
  }

  private startOutboundBillingDurationGuard(
    callId: string,
    mode: 'sip' | 'browser-test'
  ): void {
    this.clearOutboundBillingTimers();

    // At 45s, nudge AI to say one quick goodbye so the call closes naturally before 60s
    this.outboundWrapUpTimer = setTimeout(() => {
      this.outboundWrapUpTimer = null;
      if (
        !this.activeCall ||
        this.activeCall.callId !== callId ||
        this.activeCall.status === 'transferring' ||
        this.activeCall.status === 'bridged'
      ) {
        return;
      }
      this.log(
        'SYSTEM',
        'info',
        'Billing reminder reached 45s — prompting AI to wrap up within 1 minute'
      );
      this.geminiBridge?.notifyOutboundWrapUp();
    }, 45_000);

    // Hard 60-second ceiling for every billing reminder call
    this.outboundMaxDurationTimer = setTimeout(() => {
      this.outboundMaxDurationTimer = null;
      if (
        !this.activeCall ||
        this.activeCall.callId !== callId ||
        this.activeCall.status === 'transferring' ||
        this.activeCall.status === 'bridged'
      ) {
        return;
      }
      this.log(
        'SYSTEM',
        'info',
        'Billing reminder reached 60s max duration — disconnecting call automatically'
      );
      if (mode === 'sip') {
        this.sipClient.hangupCall(callId);
      }
      this.endCurrentCall(
        'completed',
        'Billing reminder auto-ended at 60s limit'
      );
    }, 60_000);
  }

  private scheduleOutboundCallClose(
    callId: string,
    mode: 'sip' | 'browser-test',
    reason: string
  ): void {
    if (
      !this.activeCall ||
      this.activeCall.callId !== callId ||
      this.activeCall.status === 'transferring' ||
      this.activeCall.status === 'bridged'
    ) {
      return;
    }
    if (this.outboundCloseDrainTimer) return;

    // Wait just long enough for the goodbye sentence audio to finish playing before hanging up
    const queuedMs =
      mode === 'sip' && this.rtpSession
        ? this.rtpSession.getQueuedDurationMs()
        : 0;
    const drainDelayMs =
      mode === 'sip'
        ? Math.min(4500, Math.max(600, Math.ceil(queuedMs) + 450))
        : 1200;

    this.log(
      'SYSTEM',
      'info',
      `Scheduling billing reminder auto-hangup in ${drainDelayMs}ms (${reason})`
    );

    this.outboundCloseDrainTimer = setTimeout(() => {
      this.outboundCloseDrainTimer = null;
      if (
        !this.activeCall ||
        this.activeCall.callId !== callId ||
        this.activeCall.status === 'transferring' ||
        this.activeCall.status === 'bridged'
      ) {
        return;
      }
      if (mode === 'sip') {
        this.sipClient.hangupCall(callId);
      }
      this.endCurrentCall('completed', reason);
    }, drainDelayMs);
  }

  private markCallerSpeaking(): void {
    if (!this.activeCall) return;
    if (!this.activeCall.callerSpeaking) {
      this.activeCall.callerSpeaking = true;
      this.broadcastCallUpdate();
    }
    if (this.callerSpeechTimer) clearTimeout(this.callerSpeechTimer);
    this.callerSpeechTimer = setTimeout(() => {
      if (this.activeCall) {
        this.activeCall.callerSpeaking = false;
        this.broadcastCallUpdate();
      }
    }, 350);
  }

  private markAiSpeaking(): void {
    if (!this.activeCall) return;
    this.lastAiActivityAt = Date.now();
    if (!this.activeCall.aiSpeaking) {
      this.activeCall.aiSpeaking = true;
      this.broadcastCallUpdate();
    }
    if (this.aiSpeechTimer) clearTimeout(this.aiSpeechTimer);
    this.aiSpeechTimer = setTimeout(() => {
      if (this.activeCall) {
        this.lastAiActivityAt = Date.now();
        this.activeCall.aiSpeaking = false;
        this.broadcastCallUpdate();
      }
    }, 450);
  }

  private appendTranscript(
    speaker: 'caller' | 'agent' | 'system',
    text: string
  ): void {
    const entry: TranscriptEntry = {
      id: crypto.randomBytes(5).toString('hex'),
      callId: this.activeCall?.callId || 'none',
      speaker,
      text,
      timestamp: new Date().toISOString(),
    };
    this.transcript.push(entry);
    if (this.transcript.length > 250) {
      this.transcript.shift();
    }
    this.broadcast({ type: 'transcript:append', payload: entry });
  }

  private log(
    source: LogEntry['source'],
    level: LogEntry['level'],
    message: string
  ): void {
    const entry: LogEntry = {
      id: crypto.randomBytes(5).toString('hex'),
      timestamp: new Date().toISOString(),
      level,
      source,
      message,
    };
    this.recentLogs = [entry, ...this.recentLogs].slice(0, 120);
    this.broadcast({ type: 'log:append', payload: entry });
    if (
      source === 'SIP' ||
      source === 'NAT' ||
      level === 'warn' ||
      level === 'error'
    ) {
      console.log(`[${this.tenantUid.slice(0, 6)}][${source}:${level}] ${message}`);
    }
  }

  private broadcastCallUpdate(): void {
    this.broadcast({ type: 'call:update', payload: this.activeCall });
  }

  private broadcast(event: ServerWsEvent): void {
    const payload = JSON.stringify(event);
    for (const ws of this.dashboardClients) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  }

  private sendToClient(ws: WebSocket, event: ServerWsEvent): void {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(event));
    }
  }
}

function normalizeCycleDateKey(val?: string | null): string {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function resolveEffectiveRemainingDays(
  remainingDays: number | null | undefined,
  expiredDate?: string
): number | null {
  if (typeof remainingDays === 'number' && Number.isFinite(remainingDays)) {
    return Math.round(remainingDays);
  }
  const raw = String(expiredDate || '').trim();
  if (!raw || raw === 'N/A') return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const parsed = Date.parse(`${raw.slice(0, 10)}T00:00:00Z`);
    const todayBstKey = getBstDateKey(new Date());
    const todayBstUtc = todayBstKey ? Date.parse(`${todayBstKey}T00:00:00Z`) : NaN;
    if (Number.isFinite(parsed) && Number.isFinite(todayBstUtc)) {
      return Math.round((parsed - todayBstUtc) / 86_400_000);
    }
  }
  return null;
}

void BST_TIMEZONE;
