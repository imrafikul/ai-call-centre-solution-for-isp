import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import type { WebSocket } from 'ws';
import type {
  ActiveCallState,
  AgentConfig,
  AgentStatusSnapshot,
  AssistantChatMessage,
  BroadcastAudience,
  BroadcastChannel,
  BroadcastState,
  CallHistoryRecord,
  CallOutcomeTag,
  CampaignContact,
  CampaignMode,
  CampaignSchedule,
  CampaignState,
  ChurnRiskSubscriberItem,
  CollectorPortalData,
  CollectorPortalLinkItem,
  ComplaintRecord,
  CustomerMessageChannel,
  CustomerMessageLog,
  CustomerPortalSelfDiagnosticResult,
  ExitReviewAnalyticsPayload,
  ExitReviewReasonBucket,
  InboundCallerProfile,
  InboxChannel,
  InventoryItem,
  LogEntry,
  MikrotikConfig,
  MikrotikLogEntry,
  MikrotikPppProfileSummary,
  MikrotikPppSecretSummary,
  MikrotikRouterHealth,
  MikrotikRouterProfile,
  MikrotikSimpleQueueSummary,
  MikrotikTrafficSample,
  NetWatchTargetStatus,
  OltConfig,
  OutageNoticeConfig,
  OutboundCallContext,
  PaymentGatewayCheckoutSession,
  PaymentGatewayConfig,
  PaymentProvider,
  PaymentSmsInboxRecord,
  PaymentTransactionRecord,
  PublicAgentConfig,
  PublicBookingPageData,
  PublicMikrotikRouterProfile,
  PublicPaymentGatewayConfig,
  PublicPortalDashboardData,
  PublicWebChatInfo,
  RecordingStorageStats,
  ServerWsEvent,
  SipRegistrationState,
  SmartIspConfig,
  SmartIspCustomerRecord,
  SmartIspSyncSummary,
  SubscriberFiberDiagnosticResult,
  TechPortalJobData,
  TicketStatus,
  TrainerCategory,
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
  saveCallHistoryList,
  saveConfig,
  saveSmartIspCustomers,
  saveTickets,
  toPublicConfig,
  updateTicketInList,
} from './config/store.ts';
import {
  diagnoseFiberConnection,
  probeOltOnuStatus,
  sanitizeOltConfig,
} from './isp/oltClient.ts';
import {
  adjustInventoryStock,
  deductMaterialsFromInventory,
  deleteInventoryItem,
  loadInventory,
  upsertInventoryItem,
} from './isp/inventoryStore.ts';
import {
  clearSmartIspSession,
  liveVerifySmartIspCustomer,
  parseOnuDbmValue,
  parseOnuDistanceMeters,
  searchSmartIspCustomers,
  syncSmartIspCustomers,
  testSmartIspConnection,
} from './isp/smartIspClient.ts';
import {
  changeMikrotikPppoeProfile,
  checkMikrotikPppoeStatus,
  clearMikrotikMacLock,
  deleteMikrotikProfile,
  deleteMikrotikSecret,
  deleteMikrotikSimpleQueue,
  fetchMikrotikLogs,
  fetchMikrotikProfileDetails,
  fetchMikrotikRouterHealth,
  fetchMikrotikSecretsWithStatus,
  fetchMikrotikSimpleQueues,
  kickMikrotikPppoeSession,
  listMikrotikProfiles,
  monitorMikrotikPppoeTraffic,
  resolveEffectiveMikrotikConfig,
  sanitizeMikrotikConfig,
  sanitizeMikrotikRouters,
  setMikrotikSecretDisabled,
  testMikrotikConnection,
  toPublicMikrotikRouters,
  upsertMikrotikProfile,
  upsertMikrotikSecret,
  upsertMikrotikSimpleQueue,
} from './isp/mikrotikClient.ts';
import {
  getPaymentGatewayLabel,
  initiateGatewayCheckout,
  loadGatewaySessions,
  mapGatewayToPaymentProvider,
  sanitizePaymentGatewayConfig,
  saveGatewaySessions,
  testPaymentGatewayConnection,
  toPublicPaymentGatewayConfig,
  verifyGatewayTransactionWithProvider,
  verifyWebhookSecretHeader,
} from './isp/paymentGateway.ts';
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
  generateBillingInvoicePdf,
  generatePaymentReceiptPdf,
} from './isp/pdfReceipt.ts';
import { IspBillingEngine } from './isp/billingEngine.ts';
import {
  computeDaysUntilExpiry,
  getBstDateIso,
  mergeSubscribersWithSmartIsp,
} from './isp/billingStore.ts';
import { lookupMacVendor } from './isp/macVendor.ts';
import { generateHoldChimePcm8k } from './audio/localTts.ts';
import {
  clearCustomerMessagesFile,
  dispatchCustomerMessage,
  loadCustomerMessages,
  saveCustomerMessages,
} from './messaging/customerMessenger.ts';
import {
  fetchMessengerSenderProfile,
  sendMessengerTextMessage,
} from './messaging/messengerClient.ts';
import {
  getTenantWhatsAppSession,
  type IncomingWhatsAppMessage,
  type TenantWhatsAppSession,
} from './messaging/whatsappSession.ts';
import {
  extractQueryHintsFromText,
  generateWhatsAppAiReply,
  type WhatsAppAiReplyPlan,
  type WhatsAppCustomerContext,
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
  type GeminiLiveBridgeCallbacks,
} from './ai/GeminiLiveBridge.ts';
import { LocalVoiceBridge } from './ai/LocalVoiceBridge.ts';
import {
  generateLocalBrainReply,
  type LocalBrainReplyPlan,
  type LocalCustomerContext,
} from './ai/LocalBrainEngine.ts';
import {
  clearAssistantChatHistoryFile,
  loadAssistantChatHistory,
  planAssistantConfigReply,
  saveAssistantChatHistory,
  type ConfigAssistantAction,
} from './ai/ConfigAssistantEngine.ts';
import { BENGALI_ISP_TRAINING_PRESETS } from '../shared/bengaliPresets.ts';
import {
  resolveServerEnvGeminiKeys,
  type CandidateGeminiKey,
} from './ai/GeminiKeyPool.ts';
import {
  getDecryptedTenantKeyPool,
  getSharedValidKeyPool,
} from './config/tenantSecrets.ts';
import type { ServerUserAccountState } from './auth/authStore.ts';
import {
  sendTelegramComplaintAlert,
  sendTelegramDailySummary,
  sendTelegramLeftCustomerReview,
  sendTelegramNetwatchAlert,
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
  private geminiBridge: GeminiLiveBridge | LocalVoiceBridge | null = null;
  private browserTestClient: WebSocket | null = null;
  private activeTenant: ServerUserAccountState | null = null;

  private transcript: TranscriptEntry[] = [];
  private activeCallComplaints: ComplaintRecord[] = [];
  private tickets: ComplaintRecord[] = [];
  private inventory: InventoryItem[] = [];
  private recentLogs: LogEntry[] = [];
  private callHistory: CallHistoryRecord[] = [];
  private campaign: CampaignState;
  private dashboardClients = new Set<WebSocket>();
  private liveMonitors = new Set<WebSocket>();
  private humanTakeoverClient: WebSocket | null = null;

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
  private activeOutboundLeftReason: string | null = null;
  private activeOutboundReviewScore: number | null = null;
  private activeOutboundReviewFeedback: string | null = null;
  private activeOutboundReconnectInterest: 'yes' | 'maybe' | 'no' | null = null;
  private activeOutboundReviewTelegramSent = false;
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
  private lastProactiveCareAtByKey = new Map<string, number>();
  private holdMusicTimer: NodeJS.Timeout | null = null;
  private csatTimers = new Map<string, NodeJS.Timeout>();
  private whatsappSession: TenantWhatsAppSession;
  private assistantChat: AssistantChatMessage[] = [];
  private autoCallbackInFlight = false;
  private processedWaMessageIds = new Set<string>();
  private processedMessengerMessageIds = new Set<string>();
  private broadcastStopRequested = false;
  private broadcastState: BroadcastState = {
    status: 'idle',
    channel: 'whatsapp',
    audience: 'expiring_soon',
    zone: '',
    template: '',
    delaySec: 6,
    total: 0,
    sent: 0,
    failed: 0,
    lastError: null,
    startedAt: null,
    finishedAt: null,
  };
  private lastReminderFunnelAttemptMs = 0;
  private lastMikrotikAutoImportMs = 0;
  private mikrotikAutoImportInFlight = false;
  private netwatchStatuses = new Map<string, NetWatchTargetStatus>();
  private lastNetwatchCheckMs = 0;
  private netwatchCheckInFlight = false;
  private gatewaySessions: PaymentGatewayCheckoutSession[] = [];
  private billingEngine: IspBillingEngine;

  constructor(tenantUid: string) {
    this.tenantUid = tenantUid;
    this.config = loadConfig(this.tenantUid);
    this.callHistory = loadCallHistory(this.tenantUid);
    this.campaign = loadCampaign(this.tenantUid);
    this.tickets = loadTickets(this.tenantUid);
    this.inventory = loadInventory(this.tenantUid);
    this.smartIspCustomers = loadSmartIspCustomers(this.tenantUid);
    this.messages = loadCustomerMessages(this.tenantUid);
    this.payments = loadPayments(this.tenantUid);
    this.paymentSmsInbox = loadPaymentSmsInbox(this.tenantUid);
    this.whatsappInbox = loadWhatsAppInbox(this.tenantUid);
    this.assistantChat = loadAssistantChatHistory(this.tenantUid);
    this.gatewaySessions = loadGatewaySessions(this.tenantUid);
    this.billingEngine = new IspBillingEngine(this.tenantUid, {
      getBusinessName: () =>
        this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP',
      getMikrotikConfig: (routerId?: string, zone?: string) =>
        this.resolveMikrotikConfigFor(routerId, zone).config,
      getIspPackages: () => this.config.ispPackages || [],
      getSmartIspCustomers: () => this.smartIspCustomers,
      syncSmartIspRecords: (merged) => {
        this.smartIspCustomers = saveSmartIspCustomers(this.tenantUid, merged);
        this.broadcast({
          type: 'smartisp:update',
          payload: this.getSmartIspSummary(),
        });
      },
      sendNotification: async (msgParams) => {
        await this.sendCustomerMessage({
          channel: msgParams.channel,
          phoneNumber: msgParams.phoneNumber,
          customerName: msgParams.customerName,
          username: msgParams.username,
          text: msgParams.text,
        });
      },
      log: (level, message) => this.log('SYSTEM', level, message),
      onChanged: () => {
        this.broadcast({
          type: 'billing:update',
          payload: { updatedAt: new Date().toISOString() },
        });
      },
    });
    const nativeSubs = this.billingEngine.listSubscribers();
    if (nativeSubs.length > 0) {
      this.smartIspCustomers = saveSmartIspCustomers(
        this.tenantUid,
        mergeSubscribersWithSmartIsp(nativeSubs, this.smartIspCustomers)
      );
    }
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
          if (ackSdp && ackSdp.remotePort > 0 && ackSdp.remoteIp !== '0.0.0.0' && this.rtpSession) {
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
      onCallReInvite: (callId, reInviteSdp) => {
        if (
          this.activeCall?.callId === callId &&
          reInviteSdp.remotePort > 0 &&
          reInviteSdp.remoteIp !== '0.0.0.0' &&
          this.rtpSession
        ) {
          this.rtpSession.setRemoteEndpoint({
            remoteIp: reInviteSdp.remoteIp,
            remotePort: reInviteSdp.remotePort,
            codec: reInviteSdp.codec,
            payloadType: reInviteSdp.payloadType,
            telephoneEventPt: reInviteSdp.telephoneEventPt,
          });
          this.activeCall.remoteRtpEndpoint = `${reInviteSdp.remoteIp}:${reInviteSdp.remotePort}`;
          this.broadcastCallUpdate();
          this.log(
            'SIP',
            'info',
            `Session refresh (re-INVITE/UPDATE) updated RTP endpoint -> ${this.activeCall.remoteRtpEndpoint}`
          );
        }
      },
      onCallHoldChange: (callId, onHold) => {
        if (this.activeCall?.callId === callId && this.rtpSession) {
          this.rtpSession.setRemoteOnHold(onHold);
          this.log(
            'SIP',
            'info',
            `Call ${callId} ${onHold ? 'placed on SIP Hold' : 'resumed from SIP Hold'}`
          );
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

  async testTrainedReply(
    queryText: string,
    customerHint?: string
  ): Promise<
    LocalBrainReplyPlan & {
      customerContext: LocalCustomerContext | null;
    }
  > {
    const cleanQuery = String(queryText || '').trim();
    let customerContext: LocalCustomerContext | null = null;
    const hintOrQueryMatch =
      customerHint?.trim() ||
      cleanQuery.match(/(?:\+?88)?01[3-9]\d{8}/)?.[0] ||
      cleanQuery.match(
        /(?:user(?:name)?|id|pppoe)\s*[:=#-]?\s*([a-zA-Z0-9._-]{3,32})/i
      )?.[1];

    if (hintOrQueryMatch) {
      const checked = await this.checkCustomerLineStatus(
        hintOrQueryMatch
      ).catch(() => null);
      if (checked && checked.found) {
        customerContext = checked as unknown as LocalCustomerContext;
      }
    }

    const plan = generateLocalBrainReply({
      config: this.config,
      userText: cleanQuery,
      customerContext,
      callerLabel: customerHint || 'Trainer Simulator',
    });

    return {
      ...plan,
      customerContext,
    };
  }

  getAssistantChatHistory(): AssistantChatMessage[] {
    return this.assistantChat;
  }

  clearAssistantChatHistory(): AssistantChatMessage[] {
    this.assistantChat = clearAssistantChatHistoryFile(this.tenantUid);
    this.log('SYSTEM', 'info', 'AI Configuration Assistant chat history cleared');
    return this.assistantChat;
  }

  private async executeAssistantActions(
    actions: ConfigAssistantAction[]
  ): Promise<string[]> {
    const applied: string[] = [];

    for (const action of actions) {
      try {
        switch (action.type) {
          case 'update_trainer_profile': {
            const patch: Partial<AgentConfig['trainerProfile']> = {};
            if (typeof action.businessName === 'string' && action.businessName.trim()) {
              patch.businessName = action.businessName.trim();
            }
            if (typeof action.agentPersona === 'string' && action.agentPersona.trim()) {
              patch.agentPersona = action.agentPersona.trim();
            }
            if (
              action.speakingStyle === 'polite_short' ||
              action.speakingStyle === 'warm_detailed' ||
              action.speakingStyle === 'direct_formal'
            ) {
              patch.speakingStyle = action.speakingStyle;
            }
            if (typeof action.generalRules === 'string') {
              patch.generalRules = action.generalRules;
            }
            if (typeof action.fallbackInstruction === 'string') {
              patch.fallbackInstruction = action.fallbackInstruction;
            }
            if (Object.keys(patch).length > 0) {
              this.updateTrainer({ trainerProfile: patch });
              applied.push(
                patch.businessName
                  ? `Business Name: ${patch.businessName}`
                  : 'Business Profile updated'
              );
            }
            break;
          }

          case 'update_core_settings': {
            const patch: Partial<AgentConfig> = {};
            if (
              action.languageMode === 'bn' ||
              action.languageMode === 'en' ||
              action.languageMode === 'bilingual'
            ) {
              patch.languageMode = action.languageMode;
              applied.push(`Language: ${action.languageMode}`);
            }
            if (
              action.aiEngineMode === 'auto' ||
              action.aiEngineMode === 'direct_server' ||
              action.aiEngineMode === 'gemini_live'
            ) {
              patch.aiEngineMode = action.aiEngineMode;
              applied.push(`Engine: ${action.aiEngineMode}`);
            }
            if (typeof action.voiceName === 'string' && action.voiceName.trim()) {
              const matchedVoice = AVAILABLE_VOICES.find(
                (v) => v.id.toLowerCase() === action.voiceName!.trim().toLowerCase()
              );
              if (matchedVoice) {
                patch.voiceName = matchedVoice.id;
                applied.push(`Voice: ${matchedVoice.id}`);
              }
            }
            if (typeof action.autoRegister === 'boolean') {
              patch.autoRegister = action.autoRegister;
            }
            if (typeof action.tokenSaverEnabled === 'boolean') {
              patch.tokenSaverEnabled = action.tokenSaverEnabled;
              applied.push(
                `Token Saver: ${action.tokenSaverEnabled ? 'ON' : 'OFF'}`
              );
            }
            if (
              typeof action.silenceHangupSec === 'number' &&
              Number.isFinite(action.silenceHangupSec)
            ) {
              patch.silenceHangupSec = action.silenceHangupSec;
            }
            if (typeof action.voicemailAutoCut === 'boolean') {
              patch.voicemailAutoCut = action.voicemailAutoCut;
            }
            if (typeof action.systemPrompt === 'string' && action.systemPrompt.trim()) {
              patch.systemPrompt = action.systemPrompt.trim();
              applied.push('System Prompt updated');
            }
            if (Object.keys(patch).length > 0) {
              await this.updateConfig(patch);
            }
            if (typeof action.receiveIncomingCalls === 'boolean') {
              this.setReceiveIncomingCalls(action.receiveIncomingCalls);
              applied.push(
                `Incoming Calls: ${action.receiveIncomingCalls ? 'ON' : 'OFF'}`
              );
            }
            break;
          }

          case 'update_sip_settings': {
            const patch: Partial<AgentConfig> = {};
            if (typeof action.sipDomain === 'string' && action.sipDomain.trim()) {
              const cand = action.sipDomain.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
              const looksLikeHost =
                /^localhost$/i.test(cand) ||
                /^(?:\d{1,3}\.){3}\d{1,3}$/.test(cand) ||
                /^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,24}$/.test(cand);
              if (looksLikeHost) {
                patch.sipDomain = cand;
                applied.push(`SIP Domain: ${patch.sipDomain}`);
              }
            }
            if (
              typeof action.sipPort === 'number' &&
              Number.isFinite(action.sipPort) &&
              action.sipPort >= 1 &&
              action.sipPort <= 65535
            ) {
              patch.sipPort = Math.round(action.sipPort);
              applied.push(`SIP Port: ${patch.sipPort}`);
            }
            if (typeof action.sipUsername === 'string' && action.sipUsername.trim()) {
              patch.sipUsername = action.sipUsername.trim();
              applied.push(`SIP User: ${patch.sipUsername}`);
            }
            if (typeof action.sipAuthUser === 'string' && action.sipAuthUser.trim()) {
              patch.sipAuthUser = action.sipAuthUser.trim();
            }
            if (typeof action.sipPassword === 'string' && action.sipPassword.length > 0) {
              patch.sipPassword = action.sipPassword;
              applied.push('SIP Password updated');
            }
            if (action.sipTransport === 'TCP' || action.sipTransport === 'UDP') {
              patch.sipTransport = action.sipTransport;
            }
            if (
              typeof action.transferExtension === 'string' &&
              action.transferExtension.trim()
            ) {
              patch.transferExtension = action.transferExtension.trim();
              applied.push(`Transfer Ext: ${patch.transferExtension}`);
            }
            if (action.transferMode === 'bridge' || action.transferMode === 'refer') {
              patch.transferMode = action.transferMode;
            }
            if (
              action.salesExtension ||
              action.technicalExtension ||
              action.billingExtension
            ) {
              patch.departmentExtensions = {
                ...this.config.departmentExtensions,
                ...(action.salesExtension
                  ? { sales: action.salesExtension.trim() }
                  : {}),
                ...(action.technicalExtension
                  ? { technical: action.technicalExtension.trim() }
                  : {}),
                ...(action.billingExtension
                  ? { billing: action.billingExtension.trim() }
                  : {}),
              };
              applied.push('Department Extensions updated');
            }
            if (Object.keys(patch).length > 0) {
              await this.updateConfig(patch);
            }
            break;
          }

          case 'update_messaging_payments': {
            const nextMessaging = { ...this.config.messaging };
            if (typeof action.bkashMerchantNumber === 'string' && action.bkashMerchantNumber.trim()) {
              nextMessaging.bkashMerchantNumber = action.bkashMerchantNumber.trim();
              applied.push(`bKash: ${nextMessaging.bkashMerchantNumber}`);
            }
            if (typeof action.nagadNumber === 'string' && action.nagadNumber.trim()) {
              nextMessaging.nagadNumber = action.nagadNumber.trim();
              applied.push(`Nagad: ${nextMessaging.nagadNumber}`);
            }
            if (typeof action.whatsappAutoReplyEnabled === 'boolean') {
              nextMessaging.whatsappAiBotEnabled = action.whatsappAutoReplyEnabled;
              applied.push(
                `WhatsApp AI Auto-Reply: ${action.whatsappAutoReplyEnabled ? 'ON' : 'OFF'}`
              );
            }
            if (typeof action.autoBillingFunnelEnabled === 'boolean') {
              nextMessaging.reminderFunnelEnabled = action.autoBillingFunnelEnabled;
              applied.push(
                `Billing Funnel: ${action.autoBillingFunnelEnabled ? 'ON' : 'OFF'}`
              );
            }
            if (typeof action.autoSendPaymentSmsOnBillingCall === 'boolean') {
              nextMessaging.smsAutoAfterCall =
                action.autoSendPaymentSmsOnBillingCall;
            }
            if (typeof action.autoSendTicketConfirmationSms === 'boolean') {
              nextMessaging.whatsappAutoAfterCall =
                action.autoSendTicketConfirmationSms;
            }
            await this.updateConfig({ messaging: nextMessaging });
            break;
          }

          case 'add_package': {
            const name = String(action.name || '').trim();
            const speedMbps = String(action.speedMbps || '').trim();
            const monthlyPrice = String(action.monthlyPrice || '').trim();
            if (name && (speedMbps || monthlyPrice)) {
              const existing = [...(this.config.ispPackages || [])];
              const idx = existing.findIndex(
                (p) => p.name.toLowerCase() === name.toLowerCase()
              );
              const pkgItem = {
                id:
                  idx >= 0
                    ? existing[idx].id
                    : `pkg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                name,
                speedMbps: speedMbps || '10 Mbps',
                monthlyPrice: monthlyPrice || '500 BDT',
                setupFee: action.setupFee?.trim() || undefined,
                features: action.features?.trim() || undefined,
                active: true,
              };
              if (idx >= 0) {
                existing[idx] = pkgItem;
              } else {
                existing.unshift(pkgItem);
              }
              this.updateTrainer({ ispPackages: existing.slice(0, 40) });
              applied.push(`Package: ${pkgItem.name} (${pkgItem.speedMbps})`);
            }
            break;
          }

          case 'remove_package': {
            const q = String(action.query || '').trim().toLowerCase();
            if (q) {
              const prevLen = (this.config.ispPackages || []).length;
              const next = (this.config.ispPackages || []).filter(
                (p) =>
                  !p.name.toLowerCase().includes(q) &&
                  !p.speedMbps.toLowerCase().includes(q)
              );
              if (next.length !== prevLen) {
                this.updateTrainer({ ispPackages: next });
                applied.push(`Removed package matching "${action.query}"`);
              }
            }
            break;
          }

          case 'add_coverage_areas': {
            const incoming = (action.areas || [])
              .map((a) => String(a || '').trim())
              .filter(Boolean);
            if (incoming.length > 0) {
              const base = action.replace ? [] : [...(this.config.coverageAreas || [])];
              const seen = new Set(base.map((a) => a.toLowerCase()));
              for (const area of incoming) {
                if (!seen.has(area.toLowerCase())) {
                  seen.add(area.toLowerCase());
                  base.push(area);
                }
              }
              this.updateTrainer({ coverageAreas: base });
              applied.push(`Coverage Areas (${incoming.length} added)`);
            }
            break;
          }

          case 'remove_coverage_areas': {
            const targets = new Set(
              (action.areas || []).map((a) => String(a || '').trim().toLowerCase())
            );
            if (targets.size > 0) {
              const next = (this.config.coverageAreas || []).filter(
                (a) => !targets.has(a.toLowerCase())
              );
              this.updateTrainer({ coverageAreas: next });
              applied.push('Coverage Areas updated');
            }
            break;
          }

          case 'add_training_rule': {
            const q = String(action.question || '').trim();
            const a = String(action.answer || '').trim();
            if (q && a) {
              const cat: TrainerCategory =
                action.category === 'billing' ||
                action.category === 'support' ||
                action.category === 'sales' ||
                action.category === 'policy'
                  ? action.category
                  : 'general';
              const newItem = {
                id: `qa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                question: q.slice(0, 300),
                answer: a.slice(0, 1000),
                category: cat,
                enabled: true,
                updatedAt: new Date().toISOString(),
              };
              const next = [newItem, ...(this.config.trainingItems || [])].slice(
                0,
                100
              );
              this.updateTrainer({ trainingItems: next });
              applied.push(`Added Q&A: "${q.slice(0, 40)}"`);
            }
            break;
          }

          case 'remove_training_rule': {
            const q = String(action.query || '').trim().toLowerCase();
            if (q) {
              const prevLen = (this.config.trainingItems || []).length;
              const next = (this.config.trainingItems || []).filter(
                (r) =>
                  !r.question.toLowerCase().includes(q) &&
                  !r.answer.toLowerCase().includes(q)
              );
              if (next.length !== prevLen) {
                this.updateTrainer({ trainingItems: next });
                applied.push(`Removed Q&A matching "${action.query}"`);
              }
            }
            break;
          }

          case 'load_bengali_training_pack': {
            const existing = [...(this.config.trainingItems || [])];
            const existingIds = new Set(existing.map((i) => i.id));
            const nowIso = new Date().toISOString();
            let addedCount = 0;
            for (const preset of BENGALI_ISP_TRAINING_PRESETS) {
              const id = `qa_${preset.idSuffix}`;
              if (!existingIds.has(id)) {
                existingIds.add(id);
                existing.push({
                  id,
                  question: preset.question,
                  answer: preset.answer,
                  category: preset.category,
                  enabled: true,
                  updatedAt: nowIso,
                });
                addedCount++;
              }
            }
            if (addedCount > 0) {
              this.updateTrainer({ trainingItems: existing.slice(0, 100) });
            }
            applied.push(
              addedCount > 0
                ? `Loaded ${addedCount} Bangla ISP rules`
                : 'All Bangla ISP rules already active'
            );
            break;
          }

          case 'set_outage_notice': {
            this.updateOutageNotice({
              enabled: action.enabled,
              ...(typeof action.area === 'string' ? { area: action.area } : {}),
              ...(typeof action.message === 'string'
                ? { message: action.message }
                : {}),
              ...(typeof action.eta === 'string' ? { eta: action.eta } : {}),
            });
            applied.push(`Outage Notice: ${action.enabled ? 'ON' : 'OFF'}`);
            break;
          }

          case 'update_telegram': {
            const patch: Partial<AgentConfig> = {};
            if (typeof action.enabled === 'boolean') {
              patch.telegramEnabled = action.enabled;
              applied.push(`Telegram: ${action.enabled ? 'ON' : 'OFF'}`);
            }
            if (typeof action.telegramBotToken === 'string' && action.telegramBotToken.trim()) {
              patch.telegramBotToken = action.telegramBotToken.trim();
              applied.push('Telegram Bot Token updated');
            }
            if (typeof action.telegramChatId === 'string' && action.telegramChatId.trim()) {
              patch.telegramChatId = action.telegramChatId.trim();
              applied.push(`Telegram Chat ID: ${patch.telegramChatId}`);
            }
            if (typeof action.dailySummaryTelegramEnabled === 'boolean') {
              patch.dailySummaryTelegramEnabled = action.dailySummaryTelegramEnabled;
            }
            if (Object.keys(patch).length > 0) {
              await this.updateConfig(patch);
            }
            break;
          }

          case 'add_dnd_numbers': {
            let added = 0;
            for (const num of action.numbers || []) {
              try {
                this.addDndNumber(num);
                added++;
              } catch {
                // skip invalid phone
              }
            }
            if (added > 0) applied.push(`Added ${added} DND number(s)`);
            break;
          }

          case 'remove_dnd_numbers': {
            for (const num of action.numbers || []) {
              this.removeDndNumber(num);
            }
            if ((action.numbers || []).length > 0) {
              applied.push('Removed DND number(s)');
            }
            break;
          }

          case 'upsert_zone_route': {
            const zone = String(action.zone || '').trim();
            if (zone) {
              const existing = [...(this.config.zoneRoutes || [])];
              const idx = existing.findIndex(
                (z) => z.zone.toLowerCase() === zone.toLowerCase()
              );
              const rule: ZoneRouteRule = {
                id: idx >= 0 ? existing[idx].id : `zone_${Date.now().toString(36)}`,
                zone,
                technicianName:
                  action.technicianName?.trim() ||
                  (idx >= 0 ? existing[idx].technicianName : ''),
                phoneNumber:
                  action.phoneNumber?.trim() ||
                  (idx >= 0 ? existing[idx].phoneNumber : ''),
                transferExtension:
                  action.transferExtension?.trim() ||
                  (idx >= 0 ? existing[idx].transferExtension : ''),
                telegramChatId:
                  action.telegramChatId?.trim() ||
                  (idx >= 0 ? existing[idx].telegramChatId : ''),
              };
              if (idx >= 0) existing[idx] = rule;
              else existing.push(rule);
              await this.updateConfig({ zoneRoutes: existing });
              applied.push(`Zone Route: ${zone}`);
            }
            break;
          }

          case 'update_smartisp': {
            const patch: Partial<SmartIspConfig> = {};
            if (typeof action.enabled === 'boolean') patch.enabled = action.enabled;
            if (typeof action.panelUrl === 'string' && action.panelUrl.trim()) {
              patch.panelUrl = action.panelUrl.trim();
            }
            if (typeof action.username === 'string' && action.username.trim()) {
              patch.username = action.username.trim();
            }
            if (typeof action.password === 'string' && action.password.length > 0) {
              patch.password = action.password;
            }
            if (typeof action.autoRemindEnabled === 'boolean') {
              patch.autoRemindEnabled = action.autoRemindEnabled;
            }
            if (
              typeof action.autoRemindDaysBefore === 'number' &&
              Number.isFinite(action.autoRemindDaysBefore)
            ) {
              patch.autoRemindDaysBefore = action.autoRemindDaysBefore;
            }
            if (typeof action.autoRemindAutoStart === 'boolean') {
              patch.autoRemindAutoStart = action.autoRemindAutoStart;
            }
            if (Object.keys(patch).length > 0) {
              this.updateSmartIspConfig(patch);
              applied.push('SmartISP Settings updated');
            }
            break;
          }

          case 'update_mikrotik': {
            const nextMt = { ...this.config.mikrotik };
            if (typeof action.enabled === 'boolean') nextMt.enabled = action.enabled;
            if (typeof action.host === 'string' && action.host.trim()) {
              nextMt.host = action.host.trim();
            }
            if (typeof action.username === 'string' && action.username.trim()) {
              nextMt.username = action.username.trim();
            }
            if (typeof action.password === 'string' && action.password.length > 0) {
              nextMt.password = action.password;
            }
            if (typeof action.allowAiControl === 'boolean') {
              nextMt.allowAiControl = action.allowAiControl;
            }
            if (typeof action.autoReconnectOnPayment === 'boolean') {
              nextMt.autoReconnectOnPayment = action.autoReconnectOnPayment;
            }
            await this.updateConfig({ mikrotik: nextMt });
            applied.push('MikroTik Settings updated');
            break;
          }
        }
      } catch (err) {
        this.log(
          'SYSTEM',
          'warn',
          `AI Config Assistant action "${action.type}" failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return applied;
  }

  async runAssistantInstruction(messageText: string): Promise<{
    userMessage: AssistantChatMessage;
    assistantMessage: AssistantChatMessage;
    messages: AssistantChatMessage[];
    config: PublicAgentConfig;
    trainer: ReturnType<VoiceAgentManager['getTrainerData']>;
  }> {
    const cleanInput = String(messageText || '').trim().slice(0, 2000);
    if (!cleanInput) {
      throw new Error('Please enter an instruction or question.');
    }

    const userMsg: AssistantChatMessage = {
      id: `ach_u_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      role: 'user',
      text: cleanInput,
      timestamp: new Date().toISOString(),
    };

    const { keyPool } = this.resolveTenantCredentials();
    const plan = await planAssistantConfigReply({
      tenantUid: this.tenantUid,
      config: this.config,
      keyPool,
      userMessage: cleanInput,
      history: this.assistantChat,
    });

    const appliedActions = await this.executeAssistantActions(plan.actions);

    const assistantMsg: AssistantChatMessage = {
      id: `ach_a_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      role: 'assistant',
      text: plan.replyText,
      appliedActions: appliedActions.length > 0 ? appliedActions : undefined,
      engineUsed: plan.engineUsed,
      timestamp: new Date().toISOString(),
    };

    this.assistantChat = saveAssistantChatHistory(this.tenantUid, [
      ...this.assistantChat,
      userMsg,
      assistantMsg,
    ]);

    if (appliedActions.length > 0) {
      this.log(
        'SYSTEM',
        'info',
        `AI Config Assistant applied for account ${this.tenantUid}: ${appliedActions.join(', ')}`
      );
    }

    return {
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      messages: this.assistantChat,
      config: this.getPublicConfig(),
      trainer: this.getTrainerData(),
    };
  }

  private shouldUseDirectServerBridge(keyPool: CandidateGeminiKey[]): boolean {
    const mode = this.config.aiEngineMode || 'auto';
    if (mode === 'direct_server') return true;
    return keyPool.length === 0;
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

    const personalPool = getDecryptedTenantKeyPool(this.tenantUid, 'personal');
    const allowPersonalTier = this.activeTenant
      ? this.activeTenant.personalApiEnabled
      : personalPool.usePersonalApi;

    if (allowPersonalTier && personalPool.keys.length > 0) {
      pushKeys(personalPool.keys);
    }

    // Merge all valid keys shared across Platform + other accounts + server env keys
    pushKeys(getSharedValidKeyPool(this.tenantUid));
    pushKeys(resolveServerEnvGeminiKeys());

    const platformPool = getDecryptedTenantKeyPool('__platform__', 'platform');
    const webhookUrl = personalPool.webhookUrl || platformPool.webhookUrl || '';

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
      if (this.sipClient.hasActiveCalls() || this.activeCall?.mode === 'sip') {
        this.sipClient.requestGracefulRestart();
      } else {
        await this.sipClient.start(this.config);
      }
    }

    return this.getPublicConfig();
  }

  async registerSip(): Promise<void> {
    this.log('SIP', 'info', 'Manual SIP registration triggered');
    if (this.sipClient.hasActiveCalls() || this.activeCall?.mode === 'sip') {
      this.sipClient.requestGracefulRestart();
      return;
    }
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

      const nativeSubs = this.billingEngine?.listSubscribers() || [];
      const mergedCustomers =
        nativeSubs.length > 0
          ? mergeSubscribersWithSmartIsp(nativeSubs, customers)
          : customers;
      this.smartIspCustomers = saveSmartIspCustomers(this.tenantUid, mergedCustomers);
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
    allowLiveRefresh = false,
    forceLive = false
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
      (allowLiveRefresh || forceLive) &&
      (forceLive || this.config.smartIsp.liveLookupOnCall !== false) &&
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
              oltName: c.oltName,
              onuMac: c.onuMac,
              ponPort: c.ponPort,
              onuDistance: c.onuDistance,
              onuUpdatedAt: c.onuUpdatedAt,
              uptime: c.uptime,
              lastLogout: c.lastLogout,
              ipAddress: c.ipAddress,
              activeMac: c.activeMac,
              routerVendor:
                c.routerVendor ||
                lookupMacVendor(c.activeMac || c.onuMac) ||
                undefined,
              nasServer: c.nasServer,
              dataUsed: c.dataUsed,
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
          oltName: c.oltName,
          onuMac: c.onuMac,
          ponPort: c.ponPort,
          onuDistance: c.onuDistance,
          onuUpdatedAt: c.onuUpdatedAt,
          uptime: c.uptime,
          lastLogout: c.lastLogout,
          ipAddress: c.ipAddress,
          activeMac: c.activeMac,
          routerVendor:
            c.routerVendor ||
            lookupMacVendor(c.activeMac || c.onuMac) ||
            undefined,
          nasServer: c.nasServer,
          dataUsed: c.dataUsed,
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
      broadcast: this.broadcastState,
      inventory: this.inventory,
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

  resolveMikrotikConfigFor(
    routerId?: string,
    zone?: string
  ): { config: MikrotikConfig; routerName: string; routerId?: string } {
    return resolveEffectiveMikrotikConfig(
      this.config.mikrotik,
      this.config.mikrotikRouters,
      { routerId, zone }
    );
  }

  listMikrotikRouters(): PublicMikrotikRouterProfile[] {
    return toPublicMikrotikRouters(this.config.mikrotikRouters);
  }

  upsertMikrotikRouter(
    input: Partial<MikrotikRouterProfile> & {
      name: string;
      host: string;
      username: string;
      password?: string;
    }
  ): PublicMikrotikRouterProfile[] {
    const existing = this.config.mikrotikRouters || [];
    const incomingId =
      typeof input.id === 'string' && input.id.trim()
        ? input.id.trim()
        : `mk_${crypto.randomBytes(4).toString('hex')}`;
    const prev = existing.find((r) => r.id === incomingId);
    const mergedRaw = prev
      ? existing.map((r) =>
          r.id === incomingId ? { ...r, ...input, id: incomingId } : r
        )
      : [...existing, { ...input, id: incomingId }];
    const sanitized = sanitizeMikrotikRouters(mergedRaw, existing);
    this.config = saveConfig(
      this.tenantUid,
      { mikrotikRouters: sanitized },
      this.config
    );
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
    this.log(
      'SYSTEM',
      'info',
      `[MikroTik Multi-Router] Saved POP router "${input.name}" (${input.zone || 'General'})`
    );
    return toPublicMikrotikRouters(this.config.mikrotikRouters);
  }

  deleteMikrotikRouter(routerId: string): PublicMikrotikRouterProfile[] {
    const existing = this.config.mikrotikRouters || [];
    const next = existing.filter((r) => r.id !== routerId);
    this.config = saveConfig(
      this.tenantUid,
      { mikrotikRouters: next },
      this.config
    );
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
    this.log('SYSTEM', 'info', `[MikroTik Multi-Router] Removed router ${routerId}`);
    return toPublicMikrotikRouters(this.config.mikrotikRouters);
  }

  async testMikrotikRouter(
    override?: Partial<MikrotikConfig> & { routerId?: string }
  ): Promise<{
    ok: boolean;
    identity?: string;
    version?: string;
    boardName?: string;
    activePppCount?: number;
    protocol?: string;
    detectedHost?: string;
    message: string;
  }> {
    let baseCfg = this.config.mikrotik;
    if (override?.routerId && override.routerId !== 'primary') {
      baseCfg = this.resolveMikrotikConfigFor(override.routerId).config;
    }
    const cfg =
      override && (override.host || override.username || override.password)
        ? sanitizeMikrotikConfig(override, baseCfg)
        : baseCfg;
    const res = await testMikrotikConnection(cfg);
    this.log('SYSTEM', 'info', res.message);
    return res;
  }

  async testOltConfig(
    override?: Partial<OltConfig>,
    sampleQuery?: string
  ): Promise<{
    ok: boolean;
    source: string;
    onuStatus?: string;
    rxPowerDbm?: number;
    message: string;
  }> {
    const cfg = override
      ? sanitizeOltConfig({ ...override, enabled: true }, this.config.olt)
      : sanitizeOltConfig({ ...this.config.olt, enabled: true }, this.config.olt);
    if (!cfg.apiUrl) {
      return {
        ok: false,
        source: `olt_${cfg.vendor}`,
        message: 'Enter an OLT SNMP/HTTP bridge API URL first.',
      };
    }
    const probe = await probeOltOnuStatus(cfg, {
      username: sampleQuery?.trim() || 'test_onu',
    });
    if (!probe.checked) {
      return {
        ok: false,
        source: probe.source,
        message: probe.error || 'Failed contacting OLT API endpoint.',
      };
    }
    return {
      ok: true,
      source: probe.source,
      onuStatus: probe.onuStatus,
      rxPowerDbm: probe.rxPowerDbm,
      message: `OLT API reachable (${probe.source}) — status: ${probe.onuStatus.toUpperCase()}${probe.rxPowerDbm !== undefined ? `, RX ${probe.rxPowerDbm} dBm` : ''}`,
    };
  }

  async getMikrotikProfiles(routerId?: string): Promise<string[]> {
    return listMikrotikProfiles(this.resolveMikrotikConfigFor(routerId).config);
  }

  async getMikrotikProfileDetails(
    routerId?: string
  ): Promise<MikrotikPppProfileSummary[]> {
    return fetchMikrotikProfileDetails(
      this.resolveMikrotikConfigFor(routerId).config
    );
  }

  async listMikrotikPppoeSecrets(routerId?: string): Promise<{
    secrets: MikrotikPppSecretSummary[];
    profiles: MikrotikPppProfileSummary[];
    activeCount: number;
  }> {
    return fetchMikrotikSecretsWithStatus(
      this.resolveMikrotikConfigFor(routerId).config
    );
  }

  async saveMikrotikPppoeSecretDirect(params: {
    routerId?: string;
    username: string;
    previousUsername?: string;
    password?: string;
    profile?: string;
    service?: string;
    disabled?: boolean;
    comment?: string;
    callerId?: string;
    remoteAddress?: string;
    syncToBilling?: boolean;
  }): Promise<{
    created: boolean;
    updated: boolean;
    message: string;
    syncedBilling: boolean;
  }> {
    const mk = this.resolveMikrotikConfigFor(params.routerId).config;
    const res = await upsertMikrotikSecret(mk, params);
    let syncedBilling = false;
    if (params.syncToBilling !== false) {
      const updatedSub = this.billingEngine.syncDirectMikrotikSecretEdit({
        previousUsername: params.previousUsername,
        username: params.username,
        password: params.password,
        profile: params.profile,
        disabled: params.disabled,
        callerId: params.callerId,
        remoteAddress: params.remoteAddress,
      });
      if (updatedSub) {
        syncedBilling = true;
      } else {
        const importRes = await this.billingEngine
          .importFromMikrotik({
            routerId: params.routerId,
            updateExisting: false,
            importProfilesAsPackages:
              this.config.mikrotik?.importProfilesAsPackages !== false,
          })
          .catch(() => null);
        syncedBilling = Boolean(importRes && importRes.imported > 0);
      }
    }
    this.log('SYSTEM', 'info', `[MikroTik Secret] ${res.message}`);
    return { ...res, syncedBilling };
  }

  async deleteMikrotikPppoeSecretDirect(
    username: string,
    routerId?: string
  ): Promise<{ ok: boolean; message: string }> {
    const res = await deleteMikrotikSecret(
      this.resolveMikrotikConfigFor(routerId).config,
      username
    );
    this.log('SYSTEM', 'info', `[MikroTik Secret] ${res.message}`);
    return res;
  }

  async getMikrotikRouterHealth(
    routerId?: string
  ): Promise<MikrotikRouterHealth> {
    return fetchMikrotikRouterHealth(
      this.resolveMikrotikConfigFor(routerId).config
    );
  }

  async saveMikrotikProfileDirect(params: {
    routerId?: string;
    name: string;
    previousName?: string;
    rateLimit?: string;
    localAddress?: string;
    remoteAddress?: string;
    onlyOne?: 'yes' | 'no' | 'default';
    comment?: string;
  }): Promise<{ created: boolean; updated: boolean; message: string }> {
    const res = await upsertMikrotikProfile(
      this.resolveMikrotikConfigFor(params.routerId).config,
      params
    );
    this.log('SYSTEM', 'info', `[MikroTik Profile] ${res.message}`);
    return res;
  }

  async deleteMikrotikProfileDirect(
    name: string,
    routerId?: string
  ): Promise<{ ok: boolean; message: string }> {
    const res = await deleteMikrotikProfile(
      this.resolveMikrotikConfigFor(routerId).config,
      name
    );
    this.log('SYSTEM', 'info', `[MikroTik Profile] ${res.message}`);
    return res;
  }

  async monitorMikrotikPppoeTrafficLive(
    username: string,
    routerId?: string
  ): Promise<MikrotikTrafficSample> {
    return monitorMikrotikPppoeTraffic(
      this.resolveMikrotikConfigFor(routerId).config,
      username
    );
  }

  async getMikrotikLogs(
    limit = 60,
    routerId?: string
  ): Promise<MikrotikLogEntry[]> {
    return fetchMikrotikLogs(
      this.resolveMikrotikConfigFor(routerId).config,
      limit
    );
  }

  async listMikrotikSimpleQueues(
    routerId?: string
  ): Promise<MikrotikSimpleQueueSummary[]> {
    return fetchMikrotikSimpleQueues(
      this.resolveMikrotikConfigFor(routerId).config
    );
  }

  async saveMikrotikSimpleQueueDirect(params: {
    routerId?: string;
    id?: string;
    name: string;
    previousName?: string;
    target: string;
    maxLimit: string;
    burstLimit?: string;
    disabled?: boolean;
    comment?: string;
  }): Promise<{ created: boolean; updated: boolean; message: string }> {
    const res = await upsertMikrotikSimpleQueue(
      this.resolveMikrotikConfigFor(params.routerId).config,
      params
    );
    this.log('SYSTEM', 'info', `[MikroTik Queue] ${res.message}`);
    return res;
  }

  async deleteMikrotikSimpleQueueDirect(
    idOrName: string,
    routerId?: string
  ): Promise<{ ok: boolean; message: string }> {
    const res = await deleteMikrotikSimpleQueue(
      this.resolveMikrotikConfigFor(routerId).config,
      idOrName
    );
    this.log('SYSTEM', 'info', `[MikroTik Queue] ${res.message}`);
    return res;
  }

  async diagnoseSubscriberFiber(
    subscriberId: string,
    resellerZone?: string
  ): Promise<SubscriberFiberDiagnosticResult> {
    const sub = this.billingEngine.getSubscriberById(subscriberId);
    if (!sub) {
      throw new Error('Subscriber not found.');
    }
    if (
      resellerZone &&
      (sub.zone || '').toLowerCase() !== resellerZone.trim().toLowerCase()
    ) {
      throw new Error('Forbidden: subscriber is outside your reseller zone.');
    }

    const resolvedMk = this.resolveMikrotikConfigFor(sub.routerId, sub.zone);
    const [mkRes, oltRes] = await Promise.all([
      checkMikrotikPppoeStatus(resolvedMk.config, sub.username),
      probeOltOnuStatus(this.config.olt, {
        username: sub.username,
        phoneNumber: sub.phoneNumber,
        ipAddress: sub.ipAddress,
      }),
    ]);

    const diag = diagnoseFiberConnection({
      billingStatus: sub.status === 'suspended' ? 'disabled' : sub.status,
      onlineStatus: mkRes.checked
        ? mkRes.online
          ? 'online'
          : 'offline'
        : sub.onlineStatus || 'unknown',
      onuStatus: oltRes.onuStatus,
      rxPowerDbm: oltRes.rxPowerDbm,
      onuPower: oltRes.onuPower,
      rxWarnDbm: this.config.olt?.rxWarnDbm,
      rxCriticalDbm: this.config.olt?.rxCriticalDbm,
    });

    return {
      subscriberId: sub.id,
      username: sub.username,
      customerName: sub.name,
      routerName: resolvedMk.routerName,
      mikrotikChecked: mkRes.checked,
      pppoeOnline: mkRes.online,
      ...(mkRes.uptime ? { pppoeUptime: mkRes.uptime } : {}),
      ...(mkRes.ipAddress ? { pppoeIp: mkRes.ipAddress } : {}),
      ...(mkRes.callerId ? { pppoeCallerId: mkRes.callerId } : {}),
      ...(lookupMacVendor(mkRes.callerId || sub.macAddress) || sub.routerBrand
        ? {
            routerBrand:
              lookupMacVendor(mkRes.callerId || sub.macAddress) || sub.routerBrand,
          }
        : {}),
      ...(mkRes.profile ? { pppoeProfile: mkRes.profile } : {}),
      ...(mkRes.secretDisabled !== undefined
        ? { pppoeDisabled: mkRes.secretDisabled }
        : {}),
      ...(mkRes.error ? { mikrotikError: mkRes.error } : {}),
      oltChecked: oltRes.checked,
      onuStatus: oltRes.onuStatus,
      ...(oltRes.rxPowerDbm !== undefined ? { rxPowerDbm: oltRes.rxPowerDbm } : {}),
      ...(oltRes.txPowerDbm !== undefined ? { txPowerDbm: oltRes.txPowerDbm } : {}),
      ...(oltRes.ponPort ? { ponPort: oltRes.ponPort } : {}),
      ...(oltRes.onuId ? { onuId: oltRes.onuId } : {}),
      ...(oltRes.distanceMeters !== undefined
        ? { distanceMeters: oltRes.distanceMeters }
        : {}),
      ...(oltRes.lastDownCause ? { lastDownCause: oltRes.lastDownCause } : {}),
      ...(oltRes.error ? { oltError: oltRes.error } : {}),
      diagnosisCode: diag.diagnosisCode,
      diagnosisBn: diag.diagnosisBn,
      diagnosisEn: diag.diagnosisEn,
      checkedAt: new Date().toISOString(),
    };
  }

  async runBillingCycleNow(): Promise<{
    suspendedCount: number;
    expiredMarkedCount: number;
    invoicesGenerated: number;
  }> {
    const res = await this.billingEngine.runCycleSchedulerTick(true);
    this.broadcast({ type: 'billing:update', payload: { updatedAt: new Date().toISOString() } });
    this.log(
      'SYSTEM',
      'info',
      `[Billing Cycle] Suspended: ${res.suspendedCount}, Expired: ${res.expiredMarkedCount}, Invoices Generated: ${res.invoicesGenerated}`
    );
    return res;
  }

  async convertConnectionLeadToSubscriber(
    ticketId: string,
    overrides?: {
      username?: string;
      pppoePassword?: string;
      packageId?: string;
      zone?: string;
      routerId?: string;
      ipAddress?: string;
      macAddress?: string;
      onuSerial?: string;
      oltPort?: string;
      setupFee?: number;
      actorName?: string;
      sendWelcome?: boolean;
      origin?: string;
    }
  ): Promise<{
    subscriber: import('../shared/types.ts').BillingSubscriber;
    ticket: ComplaintRecord;
    mikrotikMessage?: string;
  }> {
    const targetTicket = this.tickets.find((t) => t.id === ticketId);
    if (!targetTicket) {
      throw new Error('Ticket / lead not found.');
    }

    const packages = this.billingEngine.listPackages();
    const pkgMatch =
      (overrides?.packageId
        ? packages.find((p) => p.id === overrides.packageId)
        : undefined) ||
      packages.find((p) =>
        targetTicket.summary.toLowerCase().includes(p.name.toLowerCase())
      ) ||
      packages[0];

    const phone =
      normalizePhoneNumber(
        targetTicket.phoneNumber || targetTicket.callerNumber || ''
      ) || '01700000000';
    const baseName = (targetTicket.customerName || 'Subscriber').trim();
    const zoneMatch = targetTicket.summary.match(/Area:\s*([^|]+)/i);
    const derivedZone =
      overrides?.zone?.trim() ||
      zoneMatch?.[1]?.trim() ||
      targetTicket.address?.split(',')[0]?.trim() ||
      'General';

    let candidateUser = String(overrides?.username || '').trim().replace(/\s+/g, '_');
    if (!candidateUser) {
      const slug = baseName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 14);
      const phoneTail = phone.replace(/\D/g, '').slice(-4) || crypto.randomBytes(2).toString('hex');
      candidateUser = `${slug || 'sub'}_${phoneTail}`;
      let suffix = 1;
      const existingUsers = new Set(
        this.billingEngine
          .listSubscribers()
          .map((s) => s.username.trim().toLowerCase())
      );
      while (existingUsers.has(candidateUser.toLowerCase())) {
        candidateUser = `${slug || 'sub'}_${phoneTail}_${suffix++}`;
      }
    }

    const setupFee =
      overrides?.setupFee !== undefined && Number.isFinite(Number(overrides.setupFee))
        ? Math.max(0, Math.round(Number(overrides.setupFee)))
        : pkgMatch?.setupFee || 0;

    const upserted = await this.billingEngine.upsertSubscriber(
      {
        name: baseName,
        username: candidateUser,
        pppoePassword: overrides?.pppoePassword?.trim() || candidateUser,
        phoneNumber: phone,
        address: targetTicket.address || derivedZone,
        zone: derivedZone,
        routerId:
          overrides?.routerId && overrides.routerId !== 'primary'
            ? overrides.routerId
            : undefined,
        packageId: pkgMatch?.id,
        packageName: pkgMatch?.name || 'Standard',
        monthlyFee: pkgMatch?.monthlyPrice || 500,
        setupFee,
        mikrotikProfile: pkgMatch?.mikrotikProfile || pkgMatch?.name || 'default',
        ipAddress: overrides?.ipAddress?.trim() || '',
        macAddress: overrides?.macAddress?.trim() || '',
        onuSerial: overrides?.onuSerial?.trim() || '',
        oltPort: overrides?.oltPort?.trim() || '',
        status: 'active',
        notes: `Provisioned from Lead #${targetTicket.id.slice(-6).toUpperCase()}: ${targetTicket.summary}`,
        syncMikrotik: true,
        recordSetupIncome: setupFee > 0,
      },
      overrides?.actorName || 'Lead Provisioning'
    );

    const resolvedNote = `Provisioned as PPPoE subscriber "${upserted.subscriber.username}" (${upserted.subscriber.packageName}, Expiry: ${upserted.subscriber.expiryDate})${
      upserted.mikrotikMessage ? ` · MikroTik: ${upserted.mikrotikMessage}` : ''
    }`;
    const updatedTickets = this.updateTicketStatus(targetTicket.id, 'resolved', {
      resolutionNote: resolvedNote,
      resolvedBy: overrides?.actorName || 'Provisioning Desk',
    });
    const updatedTicket =
      updatedTickets.find((t) => t.id === targetTicket.id) || targetTicket;

    if (
      overrides?.sendWelcome !== false &&
      phone &&
      phone !== '01700000000' &&
      (this.whatsappSession.isConnected() ||
        Boolean(this.config.messaging?.whatsappWebhookUrl?.trim()) ||
        Boolean(this.config.messaging?.smsGatewayUrl?.trim()))
    ) {
      const biz = this.config.trainerProfile?.businessName?.trim() || 'ISP Support';
      const baseUrl = (overrides?.origin || process.env.APP_URL || '')
        .trim()
        .replace(/\/+$/, '');
      const portalHint = baseUrl
        ? `\nপোর্টাল: ${baseUrl}/?portal=${encodeURIComponent(this.tenantUid)}`
        : '';
      const welcomeText = `স্বাগতম ${upserted.subscriber.name}! ${biz}-এ আপনার নতুন ফাইবার সংযোগ চালু হয়েছে।\nPPPoE ID: ${upserted.subscriber.username}\nপ্যাকেজ: ${upserted.subscriber.packageName} (৳${upserted.subscriber.monthlyFee}/মাস)\nমেয়াদ: ${upserted.subscriber.expiryDate}${portalHint}`;
      const ch: 'whatsapp' | 'sms' =
        this.whatsappSession.isConnected() ||
        Boolean(this.config.messaging?.whatsappWebhookUrl?.trim())
          ? 'whatsapp'
          : 'sms';
      void this.sendCustomerMessage({
        channel: ch,
        phoneNumber: phone,
        customerName: upserted.subscriber.name,
        username: upserted.subscriber.username,
        text: welcomeText,
      }).catch(() => {});
    }

    this.broadcast({ type: 'billing:update', payload: { updatedAt: new Date().toISOString() } });
    return {
      subscriber: upserted.subscriber,
      ticket: updatedTicket,
      ...(upserted.mikrotikMessage ? { mikrotikMessage: upserted.mikrotikMessage } : {}),
    };
  }

  async runMikrotikAutoImport(options?: {
    routerId?: string;
    defaultPackageId?: string;
    updateExisting?: boolean;
    importProfilesAsPackages?: boolean;
  }): Promise<{
    imported: number;
    updated: number;
    skipped: number;
    packagesCreated: number;
    totalMikrotikSecrets: number;
    summaryText: string;
  }> {
    const result = await this.billingEngine.importFromMikrotik({
      routerId: options?.routerId,
      defaultPackageId: options?.defaultPackageId,
      updateExisting:
        options?.updateExisting ??
        Boolean(this.config.mikrotik?.autoSyncEditsFromRouter),
      importProfilesAsPackages:
        options?.importProfilesAsPackages ??
        this.config.mikrotik?.importProfilesAsPackages !== false,
    });
    const summaryText = `Total ${result.totalMikrotikSecrets} secrets · ${result.imported} imported · ${result.updated} updated · ${result.packagesCreated} profile package(s) created`;
    this.config = saveConfig(
      this.tenantUid,
      {
        mikrotik: {
          ...this.config.mikrotik,
          lastAutoImportAt: new Date().toISOString(),
          lastAutoImportSummary: summaryText,
        },
      },
      this.config
    );
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
    this.broadcast({ type: 'billing:update', payload: { updatedAt: new Date().toISOString() } });
    this.log('SYSTEM', 'info', `[MikroTik Auto-Import] ${summaryText}`);
    return { ...result, summaryText };
  }

  async executeMikrotikControl(params: {
    routerId?: string;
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
    const subHint = this.billingEngine.findSubscriberByHint(cleanUser);
    const mk = this.resolveMikrotikConfigFor(
      params.routerId || subHint?.routerId,
      subHint?.zone
    ).config;
    let result;
    if (params.action === 'kick') {
      result = await kickMikrotikPppoeSession(mk, cleanUser);
    } else if (params.action === 'clear_mac') {
      result = await clearMikrotikMacLock(mk, cleanUser);
    } else if (params.action === 'enable') {
      result = await setMikrotikSecretDisabled(mk, cleanUser, false);
    } else if (params.action === 'disable') {
      result = await setMikrotikSecretDisabled(mk, cleanUser, true);
    } else if (params.action === 'change_profile') {
      result = await changeMikrotikPppoeProfile(
        mk,
        cleanUser,
        String(params.profile || '').trim()
      );
    } else {
      throw new Error('Unsupported MikroTik control action.');
    }
    this.log('SYSTEM', 'info', `[MikroTik Control] ${result.message}`);
    return result;
  }

  async checkCustomerLineStatus(
    queryRaw: string,
    forceLive = false
  ): Promise<{
    found: boolean;
    source: string;
    username: string;
    customerName?: string;
    phoneNumber?: string;
    billingStatus?: string;
    onlineStatus: 'online' | 'offline' | 'unknown';
    onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
    onuPower?: string;
    rxPowerDbm?: number;
    txPowerDbm?: number;
    ponPort?: string;
    onuId?: string;
    oltName?: string;
    onuMac?: string;
    onuDistance?: string;
    onuUpdatedAt?: string;
    distanceMeters?: number;
    lastDownCause?: string;
    diagnosisCode?: string;
    diagnosisBn?: string;
    diagnosisEn?: string;
    uptime?: string;
    lastLogout?: string;
    ipAddress?: string;
    activeMac?: string;
    routerVendor?: string;
    nasServer?: string;
    dataUsed?: string;
    dueAmount?: string;
    expiredDate?: string;
    packageName?: string;
    zone?: string;
    mikrotikChecked?: boolean;
    mikrotikError?: string;
    oltChecked?: boolean;
    oltError?: string;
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

    const ispLookup = await this.lookupSmartIspCustomer(query, true, forceLive);
    const ispMatch = ispLookup.matches[0];
    const resolvedUsername =
      (ispMatch?.username && ispMatch.username !== '-' ? ispMatch.username : '') ||
      (!/^01\d{9}$/.test(query.replace(/\D/g, '')) ? query : '');

    const [mkStatus, oltStatus] = await Promise.all([
      this.config.mikrotik?.enabled && resolvedUsername
        ? checkMikrotikPppoeStatus(this.config.mikrotik, resolvedUsername)
        : Promise.resolve(null),
      this.config.olt?.enabled
        ? probeOltOnuStatus(this.config.olt, {
            username: resolvedUsername || query,
            phoneNumber: ispMatch?.phoneNumber || query,
            ipAddress: ispMatch?.ipAddress,
          })
        : Promise.resolve(null),
    ]);

    const onlineStatus: 'online' | 'offline' | 'unknown' = mkStatus?.checked
      ? mkStatus.online
        ? 'online'
        : 'offline'
      : ispMatch?.onlineStatus || 'unknown';
    const onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown' =
      oltStatus?.checked && oltStatus.onuStatus !== 'unknown'
        ? oltStatus.onuStatus
        : ispMatch?.onuStatus || 'unknown';
    const onuPower = oltStatus?.onuPower || ispMatch?.onuPower;
    const rxPowerDbm =
      oltStatus?.rxPowerDbm ?? parseOnuDbmValue(onuPower);
    const ponPort = oltStatus?.ponPort || ispMatch?.ponPort;
    const onuId = oltStatus?.onuId || ispMatch?.onuMac;
    const distanceMeters =
      oltStatus?.distanceMeters ?? parseOnuDistanceMeters(ispMatch?.onuDistance);
    const uptime = mkStatus?.uptime || ispMatch?.uptime;
    const lastLogout = mkStatus?.lastLoggedOut || ispMatch?.lastLogout;
    const ipAddress = mkStatus?.ipAddress || ispMatch?.ipAddress;

    const diagnosis = diagnoseFiberConnection({
      billingStatus: ispMatch?.status,
      onlineStatus,
      onuStatus,
      rxPowerDbm,
      onuPower,
      rxWarnDbm: this.config.olt?.rxWarnDbm,
      rxCriticalDbm: this.config.olt?.rxCriticalDbm,
    });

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
      if (ponPort) {
        this.activeCall.matchedCustomerPonPort = ponPort;
      }
      if (ispMatch?.onuDistance) {
        this.activeCall.matchedCustomerOnuDistance = ispMatch.onuDistance;
      }
      if (ispMatch?.oltName) {
        this.activeCall.matchedCustomerOltName = ispMatch.oltName;
      }
      if (ispMatch?.onuMac) {
        this.activeCall.matchedCustomerOnuMac = ispMatch.onuMac;
      }
      this.broadcastCallUpdate();
    }

    const sourceParts: string[] = [];
    if (ispMatch) sourceParts.push(ispLookup.source);
    if (mkStatus?.checked) sourceParts.push('mikrotik_rest');
    if (oltStatus?.checked) sourceParts.push(oltStatus.source);

    return {
      found: Boolean(ispMatch || mkStatus?.checked || oltStatus?.checked),
      source: sourceParts.join(' + ') || 'none',
      username: resolvedUsername || query,
      ...(ispMatch?.name ? { customerName: ispMatch.name } : {}),
      ...(ispMatch?.phoneNumber ? { phoneNumber: ispMatch.phoneNumber } : {}),
      ...(ispMatch?.status ? { billingStatus: ispMatch.status } : {}),
      onlineStatus,
      onuStatus,
      ...(onuPower ? { onuPower } : {}),
      ...(rxPowerDbm !== undefined ? { rxPowerDbm } : {}),
      ...(oltStatus?.txPowerDbm !== undefined
        ? { txPowerDbm: oltStatus.txPowerDbm }
        : {}),
      ...(ponPort ? { ponPort } : {}),
      ...(onuId ? { onuId } : {}),
      ...(ispMatch?.oltName ? { oltName: ispMatch.oltName } : {}),
      ...(ispMatch?.onuMac ? { onuMac: ispMatch.onuMac } : {}),
      ...(ispMatch?.onuDistance ? { onuDistance: ispMatch.onuDistance } : {}),
      ...(ispMatch?.onuUpdatedAt ? { onuUpdatedAt: ispMatch.onuUpdatedAt } : {}),
      ...(distanceMeters !== undefined ? { distanceMeters } : {}),
      ...(oltStatus?.lastDownCause
        ? { lastDownCause: oltStatus.lastDownCause }
        : {}),
      diagnosisCode: diagnosis.diagnosisCode,
      diagnosisBn: diagnosis.diagnosisBn,
      diagnosisEn: diagnosis.diagnosisEn,
      ...(uptime ? { uptime } : {}),
      ...(lastLogout ? { lastLogout } : {}),
      ...(ipAddress ? { ipAddress } : {}),
      ...(ispMatch?.activeMac ? { activeMac: ispMatch.activeMac } : {}),
      ...(ispMatch?.routerVendor ||
      lookupMacVendor(
        mkStatus?.callerId || ispMatch?.activeMac || ispMatch?.onuMac
      )
        ? {
            routerVendor:
              ispMatch?.routerVendor ||
              lookupMacVendor(
                mkStatus?.callerId || ispMatch?.activeMac || ispMatch?.onuMac
              ) ||
              undefined,
            routerBrand:
              ispMatch?.routerVendor ||
              lookupMacVendor(
                mkStatus?.callerId || ispMatch?.activeMac || ispMatch?.onuMac
              ) ||
              undefined,
          }
        : {}),
      ...(ispMatch?.nasServer ? { nasServer: ispMatch.nasServer } : {}),
      ...(ispMatch?.dataUsed ? { dataUsed: ispMatch.dataUsed } : {}),
      ...(ispMatch?.dueAmount || ispMatch?.billAmount
        ? { dueAmount: ispMatch.dueAmount || ispMatch.billAmount }
        : {}),
      ...(ispMatch?.expiredDate ? { expiredDate: ispMatch.expiredDate } : {}),
      ...(ispMatch?.packageName ? { packageName: ispMatch.packageName } : {}),
      ...(ispMatch?.zone ? { zone: ispMatch.zone } : {}),
      ...(mkStatus ? { mikrotikChecked: mkStatus.checked } : {}),
      ...(mkStatus?.error ? { mikrotikError: mkStatus.error } : {}),
      ...(oltStatus ? { oltChecked: oltStatus.checked } : {}),
      ...(oltStatus?.error ? { oltError: oltStatus.error } : {}),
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

  updateTicketStatus(
    ticketId: string,
    status: TicketStatus,
    extra?: {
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
    if (status !== 'open' && status !== 'in_progress' && status !== 'resolved') {
      throw new Error('Invalid ticket status.');
    }
    const prev = this.tickets.find((t) => t.id === ticketId);
    this.tickets = updateTicketInList(this.tenantUid, this.tickets, ticketId, {
      status,
      ...(extra?.resolutionNote !== undefined
        ? { resolutionNote: extra.resolutionNote }
        : {}),
      ...(extra?.resolutionPhotoDataUrl !== undefined
        ? { resolutionPhotoDataUrl: extra.resolutionPhotoDataUrl }
        : {}),
      ...(extra?.resolvedBy !== undefined ? { resolvedBy: extra.resolvedBy } : {}),
      ...(typeof extra?.otpVerified === 'boolean'
        ? { otpVerified: extra.otpVerified }
        : {}),
      ...(Array.isArray(extra?.materialsUsed) && extra.materialsUsed.length > 0
        ? { materialsUsed: extra.materialsUsed }
        : {}),
    });
    this.broadcast({ type: 'tickets:update', payload: this.tickets });
    this.log('SYSTEM', 'info', `Ticket ${ticketId} marked as ${status}`);
    if (status === 'resolved' && prev?.status !== 'resolved') {
      this.scheduleTicketCsatPrompt(ticketId);
    }
    return this.tickets;
  }

  getInventory(): InventoryItem[] {
    return this.inventory;
  }

  upsertInventoryItem(input: {
    id?: string;
    name: string;
    unit: string;
    quantity: number;
    minAlert?: number;
  }): InventoryItem[] {
    this.inventory = upsertInventoryItem(this.tenantUid, input);
    this.broadcast({ type: 'inventory:update', payload: this.inventory });
    return this.inventory;
  }

  adjustInventoryItem(itemId: string, delta: number): InventoryItem[] {
    this.inventory = adjustInventoryStock(this.tenantUid, itemId, delta);
    this.broadcast({ type: 'inventory:update', payload: this.inventory });
    return this.inventory;
  }

  deleteInventoryItem(itemId: string): InventoryItem[] {
    this.inventory = deleteInventoryItem(this.tenantUid, itemId);
    this.broadcast({ type: 'inventory:update', payload: this.inventory });
    return this.inventory;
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

    const callRecord = !ticket
      ? this.callHistory.find((c) => {
          if (!c.csatPromptSentAt || c.csatRespondedAt) return false;
          const sentMs = Date.parse(c.csatPromptSentAt);
          if (!Number.isFinite(sentMs) || nowMs - sentMs > 24 * 3600_000) {
            return false;
          }
          const cPhone = normalizePhoneKey(c.callerNumber || '');
          return cPhone.length >= 8 && cPhone === cleanPhoneKey;
        })
      : undefined;

    if (!ticket && !callRecord) return false;

    if (!ticket && callRecord) {
      const bnMap: Record<string, number> = {
        '১': 1,
        '২': 2,
        '৩': 3,
        '৪': 4,
        '৫': 5,
      };
      const trimmed = msg.text.trim();
      const digitMatch = trimmed.match(/^([1-5১-৫])(?:\s|$|\/|\.)/);
      let score: number | undefined = digitMatch?.[1]
        ? bnMap[digitMatch[1]] ?? Number(digitMatch[1])
        : undefined;
      if (score === undefined && /star|রেটিং|rating/i.test(trimmed)) {
        const m = trimmed.match(/([1-5১-৫])/);
        if (m?.[1]) score = bnMap[m[1]] ?? Number(m[1]);
      }
      if (score === undefined) return false;

      const nowIso = new Date().toISOString();
      this.callHistory = saveCallHistoryList(
        this.tenantUid,
        this.callHistory.map((c) =>
          c.id === callRecord.id
            ? {
                ...c,
                csatScore: score,
                csatComment: trimmed.slice(0, 300),
                csatRespondedAt: nowIso,
              }
            : c
        )
      );
      this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
      this.log(
        'SYSTEM',
        'info',
        `Post-call CSAT rating ${score}/5 recorded for caller ${callRecord.callerNumber}`
      );
      const biz = this.config.trainerProfile.businessName?.trim() || 'ISP Support';
      const replyText = `আপনার ${score}/5 কল রেটিং ও মতামতের জন্য আন্তরিক ধন্যবাদ! — ${biz}`;
      try {
        await this.whatsappSession.sendText(msg.replyJid, replyText);
        this.recordWhatsAppInboxMessage({
          threadId: msg.replyJid,
          customerName: matchedCust?.name || msg.pushName || senderPhone,
          phoneNumber: senderPhone,
          username: matchedCust?.username,
          sender: 'ai',
          text: replyText,
        });
      } catch {
        // ignore WA send error
      }
      return true;
    }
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
    channel?: InboxChannel;
    externalId?: string;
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
    const resolvedChannel: InboxChannel =
      params.channel ||
      (params.threadId.startsWith('web_')
        ? 'webchat'
        : params.threadId.startsWith('fb_')
          ? 'messenger'
          : 'whatsapp');

    const entry: WhatsAppInboxMessage = {
      id: `wim_${crypto.randomBytes(5).toString('hex')}`,
      channel: resolvedChannel,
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
        channel: resolvedChannel,
        externalId: params.externalId,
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
      throw new Error('Conversation thread not found.');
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
      `Inbox AI ${paused ? 'PAUSED (Human Takeover)' : 'RESUMED'} for ${threadId}`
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

    const channel: InboxChannel =
      thread.channel ||
      (thread.threadId.startsWith('web_')
        ? 'webchat'
        : thread.threadId.startsWith('fb_')
          ? 'messenger'
          : 'whatsapp');

    let gatewayUsed: CustomerMessageLog['gatewayUsed'] = 'whatsapp_qr';

    if (channel === 'webchat') {
      gatewayUsed = 'webchat';
    } else if (channel === 'messenger') {
      const psid =
        thread.externalId || thread.threadId.replace(/^fb_/, '').trim();
      const pageToken =
        this.config.messaging?.messengerPageAccessToken?.trim() || '';
      if (!pageToken) {
        throw new Error(
          'Facebook Messenger Page Access Token is not configured in Settings.'
        );
      }
      await sendMessengerTextMessage(pageToken, psid, cleanText);
      gatewayUsed = 'messenger_graph';
    } else if (this.whatsappSession.isConnected()) {
      await this.whatsappSession.sendText(thread.threadId, cleanText);
      gatewayUsed = 'whatsapp_qr';
    } else if (
      thread.phoneNumber &&
      this.config.messaging?.whatsappWebhookUrl?.trim()
    ) {
      await this.sendCustomerMessage({
        channel: 'whatsapp',
        phoneNumber: thread.phoneNumber,
        customerName: thread.customerName,
        username: thread.username,
        text: cleanText,
      });
      gatewayUsed = 'webhook';
    } else {
      throw new Error(
        'Connect WhatsApp QR in Configuration (or set WhatsApp Webhook) to send replies.'
      );
    }

    const logEntry: CustomerMessageLog = {
      id: `${channel}_staff_${crypto.randomBytes(5).toString('hex')}`,
      channel,
      customerName: thread.customerName,
      phoneNumber: thread.phoneNumber || thread.threadId.split('@')[0] || '',
      ...(thread.username ? { username: thread.username } : {}),
      text: `[Staff Reply] ${cleanText}`,
      status: 'sent',
      gatewayUsed,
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
      channel,
      externalId: thread.externalId,
      customerName: thread.customerName,
      phoneNumber: thread.phoneNumber,
      username: thread.username,
      sender: 'staff',
      text: cleanText,
      clearUnread: true,
    });
    return { threads: this.whatsappInbox, log: logEntry };
  }

  private async runChannelAiPostReplyActions(params: {
    channel: InboxChannel;
    plan: WhatsAppAiReplyPlan;
    customerContext: WhatsAppCustomerContext | null;
    resolvedName: string;
    displayPhone: string;
    rawMessageText: string;
  }): Promise<void> {
    const {
      channel,
      plan,
      customerContext,
      resolvedName,
      displayPhone,
      rawMessageText,
    } = params;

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
        source: channel === 'whatsapp' ? 'whatsapp' : 'manual',
        rawText: rawMessageText,
      }).catch(() => {});
    }

    if (plan.createTicket || plan.trxIdSubmitted) {
      const zoneRule = this.resolveZoneRoute(
        `${plan.detectedAddress || ''} ${plan.ticketSummary}`,
        customerContext?.zone
      );
      const complaint: ComplaintRecord = {
        id: crypto.randomBytes(5).toString('hex'),
        callId: `${channel}-bot`,
        callerNumber: displayPhone || channel,
        customerName: resolvedName,
        phoneNumber: displayPhone || undefined,
        address: plan.detectedAddress || customerContext?.zone,
        category: plan.ticketCategory || 'technical_support',
        severity: plan.ticketSeverity || 'medium',
        summary: plan.ticketSummary,
        status: 'open',
        completionOtp: String(crypto.randomInt(1000, 9999)),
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
          channelMode: `${channel}-bot`,
        })
          .then(() => {
            complaint.telegramSent = true;
            this.tickets = saveTickets(this.tenantUid, this.tickets);
            this.broadcast({ type: 'tickets:update', payload: this.tickets });
          })
          .catch(() => {});
      }
    }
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
          completionOtp: String(crypto.randomInt(1000, 9999)),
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
    skipMikrotikReconnect = false,
    preferredInvoiceId?: string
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

    void this.billingEngine
      .reconcileVerifiedMobilePayment({
        username: resolvedUsername || undefined,
        phoneNumber: updatedPayment.customerPhone,
        amount: updatedPayment.amount,
        provider: updatedPayment.provider,
        trxId: updatedPayment.trxId,
        ...(preferredInvoiceId ? { invoiceId: preferredInvoiceId } : {}),
      })
      .catch(() => {});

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
      const receiptCode = `RCP-${updatedPayment.id.toUpperCase().slice(0, 10)}`;
      const waText =
        updatedPayment.status === 'reconnected'
          ? `ধন্যবাদ${updatedPayment.customerName ? ` ${updatedPayment.customerName}` : ''}! আপনার ${updatedPayment.provider.toUpperCase()} পেমেন্ট (TrxID: ${updatedPayment.trxId}${updatedPayment.amount ? `, ৳${updatedPayment.amount}` : ''}) ভেরিফাই হয়েছে এবং আপনার সংযোগ (${updatedPayment.username}) চালু করা হয়েছে। রিসিট নং: ${receiptCode} — ${biz}`
          : `ধন্যবাদ${updatedPayment.customerName ? ` ${updatedPayment.customerName}` : ''}! আপনার ${updatedPayment.provider.toUpperCase()} পেমেন্ট (TrxID: ${updatedPayment.trxId}${updatedPayment.amount ? `, ৳${updatedPayment.amount}` : ''}) সফলভাবে ভেরিফাই হয়েছে। রিসিট নং: ${receiptCode} — ${biz}`;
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

  // ==========================================
  // Payment Gateway API Integration
  // ==========================================
  getPublicPaymentGatewayConfig(): PublicPaymentGatewayConfig {
    return toPublicPaymentGatewayConfig(this.config.paymentGateway);
  }

  updatePaymentGatewayConfig(
    incoming: Partial<PaymentGatewayConfig>
  ): PublicPaymentGatewayConfig {
    const nextGw = sanitizePaymentGatewayConfig(
      incoming,
      this.config.paymentGateway
    );
    this.config = saveConfig(
      this.tenantUid,
      { paymentGateway: nextGw },
      this.config
    );
    this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
    this.log(
      'SYSTEM',
      'info',
      `Updated Payment Gateway API config (${nextGw.enabled ? nextGw.provider : 'disabled'})`
    );
    return toPublicPaymentGatewayConfig(this.config.paymentGateway);
  }

  async testPaymentGateway(
    override?: Partial<PaymentGatewayConfig>
  ): Promise<{ ok: boolean; provider: string; message: string }> {
    const cfg = override
      ? sanitizePaymentGatewayConfig(override, this.config.paymentGateway)
      : this.config.paymentGateway;
    if (!cfg) {
      throw new Error('Payment gateway config is not initialized.');
    }
    const res = await testPaymentGatewayConnection(cfg);
    this.log('SYSTEM', 'info', `[Payment Gateway Test] ${res.message}`);
    return res;
  }

  listGatewaySessions(): PaymentGatewayCheckoutSession[] {
    return this.gatewaySessions.slice(0, 100);
  }

  async createPaymentGatewayCheckout(params: {
    origin: string;
    invoiceId?: string;
    subscriberId?: string;
    username?: string;
    customerName?: string;
    customerPhone?: string;
    amount?: number;
  }): Promise<{
    session: PaymentGatewayCheckoutSession;
    checkoutUrl: string;
  }> {
    const gw = this.config.paymentGateway;
    if (!gw || !gw.enabled || gw.provider === 'none') {
      throw new Error(
        'Payment Gateway API is not enabled. Configure a gateway provider in ISP Billing -> Payment Gateway first.'
      );
    }

    const inv = params.invoiceId
      ? this.billingEngine.getInvoiceById(params.invoiceId)
      : undefined;
    if (params.invoiceId && !inv) {
      throw new Error('Invoice not found.');
    }
    if (inv && inv.status === 'void') {
      throw new Error('Cannot pay a void invoice.');
    }

    const sub =
      (inv?.subscriberId
        ? this.billingEngine.getSubscriberById(inv.subscriberId)
        : undefined) ||
      (params.subscriberId
        ? this.billingEngine.getSubscriberById(params.subscriberId)
        : undefined) ||
      (params.username
        ? this.billingEngine.findSubscriberByHint(params.username)
        : undefined) ||
      (params.customerPhone
        ? this.billingEngine.findSubscriberByHint(params.customerPhone)
        : undefined);

    const smartHit =
      !sub && (params.username || params.customerPhone)
        ? searchSmartIspCustomers(
            params.username || params.customerPhone || '',
            this.smartIspCustomers
          )[0]
        : undefined;

    const resolvedUsername =
      inv?.username || sub?.username || smartHit?.username || params.username?.trim() || 'subscriber';
    const resolvedName =
      inv?.customerName || sub?.name || smartHit?.name || params.customerName?.trim() || resolvedUsername;
    const resolvedPhone =
      inv?.phoneNumber || sub?.phoneNumber || smartHit?.phoneNumber || params.customerPhone?.trim() || '';

    const rawAmount =
      params.amount !== undefined && Number.isFinite(Number(params.amount)) && Number(params.amount) > 0
        ? Math.round(Number(params.amount))
        : inv && inv.balanceDue > 0
          ? Math.round(inv.balanceDue)
          : sub && sub.dueAmount > 0
            ? Math.round(sub.dueAmount)
            : sub
              ? Math.max(0, Math.round(sub.monthlyFee - sub.discount))
              : 0;

    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      throw new Error('Valid positive payment amount (BDT) is required.');
    }

    const sessionId = `pgw_${crypto.randomBytes(8).toString('hex')}`;
    const initiated = await initiateGatewayCheckout({
      cfg: gw,
      tenantUid: this.tenantUid,
      origin: params.origin,
      sessionId,
      amount: rawAmount,
      customerName: resolvedName,
      customerPhone: resolvedPhone,
      username: resolvedUsername,
      invoiceNo: inv?.invoiceNo,
    });

    const nowSessionIso = new Date().toISOString();
    const session: PaymentGatewayCheckoutSession = {
      id: sessionId,
      provider: gw.provider,
      amount: rawAmount,
      currency: gw.currency || 'BDT',
      status: 'created',
      ...(inv?.id ? { invoiceId: inv.id, invoiceNo: inv.invoiceNo } : {}),
      ...(sub?.id ? { subscriberId: sub.id } : {}),
      username: resolvedUsername,
      customerName: resolvedName,
      customerPhone: resolvedPhone,
      checkoutUrl: initiated.checkoutUrl,
      ...(initiated.gatewayPaymentId
        ? { gatewayPaymentId: initiated.gatewayPaymentId }
        : {}),
      createdAt: nowSessionIso,
      updatedAt: nowSessionIso,
    };

    this.gatewaySessions = saveGatewaySessions(this.tenantUid, [
      session,
      ...this.gatewaySessions,
    ]);
    this.broadcast({ type: 'billing:update', payload: { updatedAt: new Date().toISOString() } });
    this.log(
      'SYSTEM',
      'info',
      `[Payment Gateway] Initiated ${gw.provider} session ${session.id} for ${resolvedUsername} (৳${rawAmount})`
    );
    return { session, checkoutUrl: initiated.checkoutUrl };
  }

  async sendInvoicePaymentReminder(params: {
    invoiceId: string;
    channel?: CustomerMessageChannel;
    origin: string;
    resellerZone?: string;
  }): Promise<{
    ok: boolean;
    invoiceNo: string;
    payUrl: string;
    channel: CustomerMessageChannel;
    delivered: boolean;
    message: string;
  }> {
    const inv = this.billingEngine.getInvoiceById(params.invoiceId);
    if (!inv) {
      throw new Error('Invoice not found.');
    }
    if (
      params.resellerZone &&
      (inv.zone || '').toLowerCase() !== params.resellerZone.trim().toLowerCase()
    ) {
      throw new Error('Forbidden: invoice outside reseller zone.');
    }
    if (inv.status === 'paid' || inv.status === 'void' || inv.balanceDue <= 0) {
      throw new Error('Only unpaid or partial invoices can be reminded.');
    }
    const phone = String(inv.phoneNumber || '').trim();
    if (!phone) {
      throw new Error(`Subscriber ${inv.username} has no phone number.`);
    }

    const portalBase = params.origin.replace(/\/+$/, '');
    const portalUrl = `${portalBase}/?portal=${encodeURIComponent(this.tenantUid)}&user=${encodeURIComponent(inv.username)}`;
    let payUrl = portalUrl;

    const gw = this.config.paymentGateway;
    if (gw?.enabled && gw.provider !== 'none') {
      try {
        const checkout = await this.createPaymentGatewayCheckout({
          origin: params.origin,
          invoiceId: inv.id,
          amount: inv.balanceDue,
        });
        if (checkout.checkoutUrl) {
          payUrl = checkout.checkoutUrl;
        }
      } catch {
        // fallback cleanly to customer portal URL
      }
    }

    const targetChannel: CustomerMessageChannel =
      params.channel === 'sms' ? 'sms' : 'whatsapp';
    const business = this.config.trainerProfile.businessName || 'ISP Billing';
    const text = `প্রিয় ${inv.customerName} (${inv.username}), আপনার ${inv.billingMonth} মাসের ইন্টারনেট বিল ${inv.invoiceNo} বকেয়া রয়েছে ৳${inv.balanceDue} (শেষ তারিখ: ${inv.dueDate})। অনলাইনে দ্রুত বিল পরিশোধ করতে নিচের লিংকে ক্লিক করুন:\n${payUrl}\n— ${business}`;

    const logEntry = await this.sendCustomerMessage({
      channel: targetChannel,
      phoneNumber: phone,
      customerName: inv.customerName,
      username: inv.username,
      text,
    });

    return {
      ok: true,
      invoiceNo: inv.invoiceNo,
      payUrl,
      channel: targetChannel,
      delivered: logEntry.status === 'sent',
      message:
        logEntry.status === 'sent'
          ? `Sent ${targetChannel.toUpperCase()} payment reminder to ${inv.username} (${phone}).`
          : `Logged ${targetChannel.toUpperCase()} reminder for ${inv.username} (${logEntry.error || 'gateway pending'}).`,
    };
  }

  async sendBulkDueReminders(params: {
    month?: string;
    status?: 'unpaid' | 'partial' | 'all_due';
    zone?: string;
    channel?: CustomerMessageChannel;
    origin: string;
    limit?: number;
  }): Promise<{
    totalMatched: number;
    sent: number;
    failed: number;
    skippedNoPhone: number;
  }> {
    const allInvs = this.billingEngine.listInvoices({
      month: params.month || 'all',
      zone: params.zone || 'all',
    });
    const dueInvs = allInvs.filter((inv) => {
      if (inv.balanceDue <= 0 || inv.status === 'paid' || inv.status === 'void') {
        return false;
      }
      if (params.status === 'unpaid') return inv.status === 'unpaid';
      if (params.status === 'partial') return inv.status === 'partial';
      return inv.status === 'unpaid' || inv.status === 'partial';
    });

    const maxBatch = Math.max(1, Math.min(80, Math.round(params.limit ?? 50)));
    const targetList = dueInvs.slice(0, maxBatch);
    let sent = 0;
    let failed = 0;
    let skippedNoPhone = 0;

    for (const inv of targetList) {
      if (!inv.phoneNumber || !inv.phoneNumber.trim()) {
        skippedNoPhone += 1;
        continue;
      }
      try {
        const res = await this.sendInvoicePaymentReminder({
          invoiceId: inv.id,
          channel: params.channel,
          origin: params.origin,
        });
        if (res.delivered) {
          sent += 1;
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }

    this.log(
      'SYSTEM',
      'info',
      `[Bulk Due Reminder] Matched ${dueInvs.length}, Sent ${sent}, Failed ${failed}, No-Phone ${skippedNoPhone}`
    );

    return {
      totalMatched: dueInvs.length,
      sent,
      failed,
      skippedNoPhone,
    };
  }

  async createPortalGatewayCheckout(params: {
    token: string;
    origin: string;
    invoiceId?: string;
    amount?: number;
  }): Promise<{
    session: PaymentGatewayCheckoutSession;
    checkoutUrl: string;
  }> {
    const key = this.verifyPortalToken(params.token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) throw new Error('Subscriber account not found.');

    if (params.invoiceId) {
      const inv = this.billingEngine.getInvoiceById(params.invoiceId);
      const custUser = (customer.username || '').trim().toLowerCase();
      const invUser = (inv?.username || '').trim().toLowerCase();
      const p1 = normalizePhoneKey(customer.phoneNumber || '');
      const p2 = normalizePhoneKey(inv?.phoneNumber || '');
      const ownsInvoice =
        Boolean(inv) &&
        ((custUser && custUser !== '-' && invUser === custUser) ||
          (p1.length >= 8 && p1 === p2));
      if (!ownsInvoice) {
        throw new Error('Invoice does not belong to your subscriber account.');
      }
    }

    return this.createPaymentGatewayCheckout({
      origin: params.origin,
      invoiceId: params.invoiceId,
      username: customer.username !== '-' ? customer.username : undefined,
      customerName: customer.name,
      customerPhone: customer.phoneNumber,
      amount: params.amount,
    });
  }

  async completeGatewayCallback(params: {
    sessionId: string;
    outcome?: string;
    callbackPayload: Record<string, string>;
    viaIpn?: boolean;
    providedSecret?: string;
  }): Promise<{
    ok: boolean;
    status: PaymentGatewayCheckoutSession['status'];
    session: PaymentGatewayCheckoutSession;
    trxId?: string;
    message: string;
  }> {
    const gw = this.config.paymentGateway;
    if (!gw || !gw.enabled || gw.provider === 'none') {
      throw new Error('Payment Gateway API is not configured.');
    }

    if (
      params.viaIpn &&
      !verifyWebhookSecretHeader(gw.webhookSecret, params.providedSecret)
    ) {
      throw new Error('Invalid payment gateway webhook secret.');
    }

    const session = this.gatewaySessions.find((s) => s.id === params.sessionId);
    if (!session) {
      throw new Error('Payment checkout session not found.');
    }

    if (session.status === 'paid') {
      return {
        ok: true,
        status: 'paid',
        session,
        trxId: session.trxId,
        message: `Payment already verified (TrxID: ${session.trxId || session.id}).`,
      };
    }

    const cleanOutcome = String(params.outcome || '').toLowerCase().trim();
    if (cleanOutcome === 'cancelled' || cleanOutcome === 'cancel') {
      const updated: PaymentGatewayCheckoutSession = {
        ...session,
        status: 'cancelled',
        errorMessage: 'Payment cancelled by customer.',
        updatedAt: new Date().toISOString(),
      };
      this.gatewaySessions = saveGatewaySessions(
        this.tenantUid,
        this.gatewaySessions.map((s) => (s.id === session.id ? updated : s))
      );
      return {
        ok: false,
        status: 'cancelled',
        session: updated,
        message: 'Payment was cancelled.',
      };
    }

    const verified = await verifyGatewayTransactionWithProvider({
      cfg: gw,
      session,
      callbackPayload: params.callbackPayload,
    });

    if (!verified.paid) {
      const nextStatus: PaymentGatewayCheckoutSession['status'] =
        cleanOutcome === 'failed' || cleanOutcome === 'failure'
          ? 'failed'
          : session.status;
      const updated: PaymentGatewayCheckoutSession = {
        ...session,
        status: nextStatus,
        ...(verified.gatewayPaymentId
          ? { gatewayPaymentId: verified.gatewayPaymentId }
          : {}),
        ...(verified.reason ? { errorMessage: verified.reason } : {}),
        updatedAt: new Date().toISOString(),
      };
      this.gatewaySessions = saveGatewaySessions(
        this.tenantUid,
        this.gatewaySessions.map((s) => (s.id === session.id ? updated : s))
      );
      return {
        ok: false,
        status: nextStatus,
        session: updated,
        message: verified.reason || 'Payment could not be verified with gateway.',
      };
    }

    const nowIso = new Date().toISOString();
    const resolvedTrxId =
      normalizeTrxId(verified.trxId || session.id) || session.id.toUpperCase();
    const paidAmount = Math.round(verified.amount || session.amount);

    let paymentRecord = this.payments.find(
      (p) =>
        (session.paymentRecordId && p.id === session.paymentRecordId) ||
        normalizeTrxId(p.trxId) === resolvedTrxId
    );

    if (!paymentRecord) {
      paymentRecord = {
        id: `pay_${crypto.randomBytes(5).toString('hex')}`,
        provider: mapGatewayToPaymentProvider(gw.provider),
        trxId: resolvedTrxId,
        amount: paidAmount,
        ...(session.customerName ? { customerName: session.customerName } : {}),
        ...(session.username ? { username: session.username } : {}),
        ...(session.customerPhone ? { customerPhone: session.customerPhone } : {}),
        source: 'gateway_api',
        status: 'verified',
        rawText: `${getPaymentGatewayLabel(gw.provider)} Session ${session.id}`,
        verifiedAt: nowIso,
        createdAt: nowIso,
      };
      this.payments = savePayments(this.tenantUid, [
        paymentRecord,
        ...this.payments,
      ]);
    }

    const finalized = await this.finalizeVerifiedPayment(
      paymentRecord.id,
      session.username,
      !gw.autoReconnectOnGatewayPay,
      session.invoiceId
    );

    const updatedSession: PaymentGatewayCheckoutSession = {
      ...session,
      status: 'paid',
      trxId: resolvedTrxId,
      amount: paidAmount,
      ...(verified.gatewayPaymentId
        ? { gatewayPaymentId: verified.gatewayPaymentId }
        : {}),
      paymentRecordId: finalized.id,
      paidAt: nowIso,
      updatedAt: nowIso,
      errorMessage: undefined,
    };

    this.gatewaySessions = saveGatewaySessions(
      this.tenantUid,
      this.gatewaySessions.map((s) => (s.id === session.id ? updatedSession : s))
    );
    this.broadcast({
      type: 'billing:update',
      payload: { updatedAt: new Date().toISOString() },
    });

    this.log(
      'SYSTEM',
      'info',
      `[Payment Gateway] Verified ${resolvedTrxId} (৳${paidAmount}) for ${session.username || 'subscriber'} -> ${finalized.status}`
    );

    return {
      ok: true,
      status: 'paid',
      session: updatedSession,
      trxId: resolvedTrxId,
      message:
        finalized.status === 'reconnected'
          ? `Payment verified (${resolvedTrxId}) & PPPoE line reconnected!`
          : `Payment verified (${resolvedTrxId}) successfully.`,
    };
  }

  async verifyGatewaySessionManually(sessionId: string) {
    return this.completeGatewayCallback({
      sessionId,
      callbackPayload: {},
      viaIpn: false,
    });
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
    proactiveCareCount: number;
    alerts: Array<{
      zone: string;
      offlineCount: number;
      totalCount: number;
      offlinePercent: number;
      losCount: number;
    }>;
  }> {
    const cfg = this.config.outageDetector;
    if (triggeredBySync) {
      return { scannedZones: 0, alertsTriggered: 0, proactiveCareCount: 0, alerts: [] };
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
    const alertedZones = new Set<string>();

    if (cfg?.enabled !== false) {
      for (const [zone, stats] of byZone.entries()) {
        if (stats.total === 0) continue;
        const pct = Math.round((stats.offline / stats.total) * 100);
        if (stats.offline < minCount || pct < minPct) continue;
        alertedZones.add(zone.toLowerCase());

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
    }

    // Proactive Low-Signal & Individual Red-Light (LOS) Care
    let proactiveCareCount = 0;
    if (cfg?.proactiveLowSignalEnabled !== false) {
      const dbmThresh =
        typeof cfg?.lowSignalThresholdDbm === 'number'
          ? cfg.lowSignalThresholdDbm
          : -27;
      const dedupeWindowMs = 24 * 60 * 60_000;
      const newTickets: ComplaintRecord[] = [];
      const biz =
        this.config.trainerProfile?.businessName?.trim() || 'ISP Support';

      for (const c of this.smartIspCustomers) {
        if (c.status === 'disabled' || c.status === 'expired') continue;
        const zoneLower = (c.zone || 'General').trim().toLowerCase();
        if (alertedZones.has(zoneLower)) continue; // Avoid flooding tickets during mass POP cut

        const powerMatch = String(c.onuPower || '').match(/-?\d+(?:\.\d+)?/);
        const parsedDbm = powerMatch ? Number(powerMatch[0]) : null;
        const isWeakSignal =
          parsedDbm !== null &&
          Number.isFinite(parsedDbm) &&
          parsedDbm < -5 &&
          parsedDbm <= dbmThresh;
        const isSingleLos = c.onuStatus === 'los';

        if (!isWeakSignal && !isSingleLos) continue;

        const custKey = (
          c.username ||
          normalizePhoneKey(c.phoneNumber) ||
          c.id
        )
          .toLowerCase()
          .trim();
        if (!custKey) continue;

        const lastCare = this.lastProactiveCareAtByKey.get(custKey) || 0;
        if (nowMs - lastCare < dedupeWindowMs) continue;

        // Also check recent open/proactive ticket within 24h
        const hasRecentOpen = this.tickets.some(
          (t) =>
            t.category === 'proactive_care' &&
            t.status !== 'resolved' &&
            (Date.now() - Date.parse(t.createdAt) < dedupeWindowMs) &&
            ((c.username && t.summary.includes(c.username)) ||
              (c.phoneNumber &&
                normalizePhoneKey(t.phoneNumber || '') ===
                  normalizePhoneKey(c.phoneNumber)))
        );
        if (hasRecentOpen) continue;

        this.lastProactiveCareAtByKey.set(custKey, nowMs);
        proactiveCareCount++;

        const zoneRule = this.resolveZoneRoute(c.zone || '', c.zone);
        const signalDetail = isSingleLos
          ? `ONU Red Light (LOS)${parsedDbm !== null ? ` · RX: ${parsedDbm} dBm` : ''}`
          : `Weak Optical Signal (${parsedDbm} dBm <= ${dbmThresh} dBm)`;

        const ticket: ComplaintRecord = {
          id: crypto.randomBytes(5).toString('hex'),
          callId: 'proactive_care',
          callerNumber: c.phoneNumber || c.username || 'Auto-Care',
          customerName: c.name || c.username,
          phoneNumber: c.phoneNumber || undefined,
          address: c.zone || undefined,
          category: 'proactive_care',
          severity: isSingleLos ? 'high' : 'medium',
          summary: `[Proactive Care] ${c.name || ''} (${c.username || '-'}): ${signalDetail}`,
          status: 'open',
          completionOtp: String(crypto.randomInt(1000, 9999)),
          ...(zoneRule?.technicianName
            ? { assignedTechnician: zoneRule.technicianName }
            : {}),
          ...(zoneRule?.phoneNumber
            ? { assignedTechnicianPhone: zoneRule.phoneNumber }
            : {}),
          telegramSent: false,
          createdAt: new Date().toISOString(),
        };
        newTickets.push(ticket);

        const targetChatId =
          zoneRule?.telegramChatId?.trim() || this.config.telegramChatId;
        if (
          this.config.telegramEnabled &&
          this.config.telegramBotToken &&
          targetChatId &&
          newTickets.length <= 5
        ) {
          void sendTelegramComplaintAlert({
            botToken: this.config.telegramBotToken,
            chatId: targetChatId,
            complaint: ticket,
            channelMode: 'proactive_care',
            sipExtension: this.config.sipUsername,
          })
            .then(() => {
              ticket.telegramSent = true;
            })
            .catch(() => {});
        }

        if (
          cfg?.autoMessageLowSignal &&
          c.phoneNumber &&
          (this.whatsappSession.isConnected() ||
            Boolean(this.config.messaging?.whatsappWebhookUrl?.trim())) &&
          newTickets.length <= 8
        ) {
          const waNotice = isSingleLos
            ? `প্রিয় ${c.name || c.username}, আমাদের অটো-মনিটরে আপনার রাউটার/ওএনইউ সংযোগে রেড-লাইট (LOS) সমস্যা দেখা যাচ্ছে। আমাদের টেকনিশিয়ান বিষয়টি দেখছেন। প্রয়োজনে কল করুন। — ${biz}`
            : `প্রিয় ${c.name || c.username}, আমাদের অটো-মনিটরে আপনার ফাইবার লাইনের সিগন্যাল একটু দুর্বল (${parsedDbm} dBm) দেখাচ্ছে। লাইন স্লো বা ডিসকানেক্ট হলে রিপ্লাই দিন, আমাদের টিম চেক করে দিবে। — ${biz}`;
          void this.sendCustomerMessage({
            channel: 'whatsapp',
            phoneNumber: c.phoneNumber,
            customerName: c.name,
            username: c.username,
            text: waNotice,
          }).catch(() => {});
        }

        if (newTickets.length >= 15) break; // Safety cap per scan cycle
      }

      if (newTickets.length > 0) {
        this.tickets = saveTickets(this.tenantUid, [
          ...newTickets,
          ...this.tickets,
        ]);
        this.broadcast({ type: 'tickets:update', payload: this.tickets });
        this.log(
          'SYSTEM',
          'info',
          `Proactive Optical Care flagged ${newTickets.length} customer(s) with weak signal/LOS.`
        );
      }
    }

    return {
      scannedZones: byZone.size,
      alertsTriggered: alerts.length,
      proactiveCareCount,
      alerts,
    };
  }

  getPaymentReceiptPdf(paymentId: string): { filename: string; buffer: Buffer } {
    const payment = this.payments.find((p) => p.id === paymentId);
    if (!payment) {
      throw new Error('Payment record not found.');
    }
    const matchedCustomer =
      searchSmartIspCustomers(
        payment.username || payment.customerPhone || '',
        this.smartIspCustomers
      )[0] || null;
    const buffer = generatePaymentReceiptPdf({
      businessName:
        this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP',
      payment,
      customer: matchedCustomer,
      bkashNumber: this.config.messaging?.bkashMerchantNumber,
      nagadNumber: this.config.messaging?.nagadNumber,
    });
    return {
      filename: `receipt-${payment.trxId || payment.id}.pdf`.replace(
        /[^a-zA-Z0-9._\-]/g,
        '_'
      ),
      buffer,
    };
  }

  getBillingEngine(): IspBillingEngine {
    return this.billingEngine;
  }

  getBillingInvoicePdf(invoiceId: string): { filename: string; buffer: Buffer } {
    const invoice = this.billingEngine.getInvoiceById(invoiceId);
    if (!invoice) {
      throw new Error('Billing invoice not found.');
    }
    const buffer = generateBillingInvoicePdf({
      businessName:
        this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP',
      invoice,
      settings: this.billingEngine.getSettings(),
      bkashNumber: this.config.messaging?.bkashMerchantNumber,
      nagadNumber: this.config.messaging?.nagadNumber,
    });
    return {
      filename: `invoice-${invoice.invoiceNo}.pdf`.replace(/[^a-zA-Z0-9._\-]/g, '_'),
      buffer,
    };
  }

  // Targeted Broadcast Campaign (WhatsApp / Messenger / SMS with Anti-Ban Delay)
  getBroadcastState(): BroadcastState {
    return this.broadcastState;
  }

  stopBroadcastCampaign(): BroadcastState {
    if (this.broadcastState.status === 'running') {
      this.broadcastStopRequested = true;
      this.broadcastState = {
        ...this.broadcastState,
        status: 'stopped',
        finishedAt: new Date().toISOString(),
      };
      this.broadcast({ type: 'broadcast:update', payload: this.broadcastState });
      this.log('SYSTEM', 'warn', 'Targeted broadcast stopped by operator.');
    }
    return this.broadcastState;
  }

  async startBroadcastCampaign(params: {
    channel: BroadcastChannel;
    audience: BroadcastAudience;
    zone?: string;
    template: string;
    delaySec?: number;
  }): Promise<BroadcastState> {
    if (this.broadcastState.status === 'running') {
      throw new Error('A broadcast campaign is already running.');
    }
    const cleanTemplate = String(params.template || '').trim();
    if (!cleanTemplate) {
      throw new Error('Broadcast message template cannot be empty.');
    }
    const channel: BroadcastChannel =
      params.channel === 'messenger' || params.channel === 'sms'
        ? params.channel
        : 'whatsapp';
    const audience: BroadcastAudience =
      params.audience === 'all' ||
      params.audience === 'active' ||
      params.audience === 'expired' ||
      params.audience === 'expiring_soon' ||
      params.audience === 'zone'
        ? params.audience
        : 'expiring_soon';
    const zoneFilter = String(params.zone || '').trim();
    const delaySec = Math.max(
      3,
      Math.min(30, Math.round(Number(params.delaySec) || 6))
    );

    if (
      channel === 'whatsapp' &&
      !this.whatsappSession.isConnected() &&
      !this.config.messaging?.whatsappWebhookUrl?.trim()
    ) {
      throw new Error(
        'Connect WhatsApp QR or configure a WhatsApp Webhook first.'
      );
    }
    if (
      channel === 'messenger' &&
      !this.config.messaging?.messengerPageAccessToken?.trim()
    ) {
      throw new Error(
        'Configure Facebook Messenger Page Access Token in Configuration first.'
      );
    }
    if (channel === 'sms' && !this.config.messaging?.smsGatewayUrl?.trim()) {
      throw new Error('Configure SMS Gateway URL in Configuration first.');
    }

    const biz =
      this.config.trainerProfile?.businessName?.trim() || 'ISP Support';
    const bkash = this.config.messaging?.bkashMerchantNumber?.trim() || '-';
    const nagad = this.config.messaging?.nagadNumber?.trim() || '-';

    const renderMsg = (vars: {
      name: string;
      username: string;
      due: string;
      expiredDate: string;
      zone: string;
    }) =>
      cleanTemplate
        .replace(/\{name\}/gi, vars.name || 'Customer')
        .replace(/\{username\}/gi, vars.username || '-')
        .replace(/\{due\}/gi, vars.due || '0 BDT')
        .replace(/\{expiredDate\}/gi, vars.expiredDate || '-')
        .replace(/\{zone\}/gi, vars.zone || '-')
        .replace(/\{bkash\}/gi, bkash)
        .replace(/\{nagad\}/gi, nagad)
        .replace(/\{business\}/gi, biz);

    type TargetItem = {
      key: string;
      psid?: string;
      phoneNumber?: string;
      name: string;
      username?: string;
      text: string;
    };
    const targets: TargetItem[] = [];
    const seenKeys = new Set<string>();

    if (channel === 'messenger') {
      const fbThreads = this.whatsappInbox.filter(
        (t) => t.channel === 'messenger' && (t.externalId || t.threadId.startsWith('fb_'))
      );
      for (const th of fbThreads) {
        const psid = th.externalId || th.threadId.replace(/^fb_/, '').trim();
        if (!psid || seenKeys.has(psid)) continue;
        const cust = searchSmartIspCustomers(
          th.username || th.phoneNumber || th.customerName,
          this.smartIspCustomers
        )[0];
        if (audience === 'zone' && zoneFilter) {
          if (
            !cust?.zone ||
            !cust.zone.toLowerCase().includes(zoneFilter.toLowerCase())
          ) {
            continue;
          }
        } else if (audience === 'active' && cust && cust.status !== 'active') {
          continue;
        } else if (audience === 'expired' && (!cust || cust.status !== 'expired')) {
          continue;
        } else if (audience === 'expiring_soon') {
          if (
            !cust ||
            typeof cust.remainingDays !== 'number' ||
            cust.remainingDays > 5
          ) {
            continue;
          }
        }
        seenKeys.add(psid);
        targets.push({
          key: psid,
          psid,
          name: th.customerName || cust?.name || 'Subscriber',
          username: th.username || cust?.username,
          text: renderMsg({
            name: th.customerName || cust?.name || 'Subscriber',
            username: th.username || cust?.username || '-',
            due: cust?.dueAmount || cust?.billAmount || '0 BDT',
            expiredDate: cust?.expiredDate || '-',
            zone: cust?.zone || '-',
          }),
        });
      }
    } else {
      const sourceList: Array<{
        name: string;
        username: string;
        phoneNumber: string;
        status: string;
        remainingDays?: number | null;
        due: string;
        expiredDate: string;
        zone: string;
      }> =
        this.smartIspCustomers.length > 0
          ? this.smartIspCustomers.map((c) => ({
              name: c.name,
              username: c.username,
              phoneNumber: c.phoneNumber,
              status: c.status,
              remainingDays: c.remainingDays,
              due: c.dueAmount || c.billAmount || '0 BDT',
              expiredDate: c.expiredDate,
              zone: c.zone || '',
            }))
          : this.campaign.contacts.map((c) => ({
              name: c.name,
              username: c.username,
              phoneNumber: c.phoneNumber,
              status: c.outcomeTag === 'already_paid' ? 'active' : 'expired',
              remainingDays: c.remainingDays ?? null,
              due: c.billAmount || '0 BDT',
              expiredDate: c.expiredDate,
              zone: '',
            }));

      for (const item of sourceList) {
        if (!item.phoneNumber) continue;
        if (isPhoneInDndList(item.phoneNumber, this.config.dndNumbers)) continue;
        const phoneKey = normalizePhoneKey(item.phoneNumber);
        if (phoneKey.length < 8 || seenKeys.has(phoneKey)) continue;

        if (audience === 'active' && item.status !== 'active') continue;
        if (audience === 'expired' && item.status !== 'expired') continue;
        if (audience === 'expiring_soon') {
          const days = resolveEffectiveRemainingDays(
            item.remainingDays,
            item.expiredDate
          );
          if (days === null || days > 5 || days < -3) continue;
        }
        if (audience === 'zone' && zoneFilter) {
          if (!item.zone.toLowerCase().includes(zoneFilter.toLowerCase())) {
            continue;
          }
        }

        seenKeys.add(phoneKey);
        targets.push({
          key: phoneKey,
          phoneNumber: item.phoneNumber,
          name: item.name,
          username: item.username,
          text: renderMsg({
            name: item.name,
            username: item.username,
            due: item.due,
            expiredDate: item.expiredDate,
            zone: item.zone,
          }),
        });
      }
    }

    if (targets.length === 0) {
      throw new Error(
        'No matching customers/threads found for the selected audience & channel.'
      );
    }

    this.broadcastStopRequested = false;
    this.broadcastState = {
      status: 'running',
      channel,
      audience,
      zone: zoneFilter,
      template: cleanTemplate,
      delaySec,
      total: targets.length,
      sent: 0,
      failed: 0,
      lastError: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.broadcast({ type: 'broadcast:update', payload: this.broadcastState });
    this.log(
      'SYSTEM',
      'info',
      `Started ${channel.toUpperCase()} broadcast to ${targets.length} recipient(s) (${delaySec}s delay)`
    );

    void (async () => {
      for (let i = 0; i < targets.length; i++) {
        if (this.broadcastStopRequested) break;
        const target = targets[i];
        try {
          if (channel === 'messenger' && target.psid) {
            const pageToken =
              this.config.messaging?.messengerPageAccessToken?.trim() || '';
            await sendMessengerTextMessage(pageToken, target.psid, target.text);
          } else if (target.phoneNumber) {
            await this.sendCustomerMessage({
              channel: channel === 'sms' ? 'sms' : 'whatsapp',
              phoneNumber: target.phoneNumber,
              customerName: target.name,
              username: target.username,
              text: target.text,
            });
          }
          this.broadcastState = {
            ...this.broadcastState,
            sent: this.broadcastState.sent + 1,
            lastTarget: target.name || target.phoneNumber || target.psid,
          };
        } catch (err) {
          this.broadcastState = {
            ...this.broadcastState,
            failed: this.broadcastState.failed + 1,
            lastTarget: target.name || target.phoneNumber || target.psid,
            lastError: err instanceof Error ? err.message : String(err),
          };
        }
        this.broadcast({
          type: 'broadcast:update',
          payload: this.broadcastState,
        });

        if (i < targets.length - 1 && !this.broadcastStopRequested) {
          // Anti-ban random jitter (+/- 25% around configured delaySec)
          const jitterFactor = 0.75 + Math.random() * 0.5;
          const waitMs = Math.max(3000, Math.round(delaySec * 1000 * jitterFactor));
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }

      if (this.broadcastState.status === 'running') {
        this.broadcastState = {
          ...this.broadcastState,
          status: this.broadcastStopRequested ? 'stopped' : 'completed',
          finishedAt: new Date().toISOString(),
        };
        this.broadcast({
          type: 'broadcast:update',
          payload: this.broadcastState,
        });
        this.log(
          'SYSTEM',
          'info',
          `Broadcast finished: ${this.broadcastState.sent} sent, ${this.broadcastState.failed} failed.`
        );
      }
    })();

    return this.broadcastState;
  }

  // Customer Self-Service Portal (/portal/:uid)
  private signPortalToken(customerKey: string): string {
    const exp = Date.now() + 2 * 60 * 60_000;
    const payloadB64 = Buffer.from(
      JSON.stringify({ uid: this.tenantUid, key: customerKey, exp }),
      'utf8'
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`portal:${payloadB64}`)
      .digest('base64url');
    return `${payloadB64}.${sig}`;
  }

  verifyPortalToken(token: string): string {
    const clean = String(token || '').trim();
    const parts = clean.split('.');
    if (parts.length !== 2) {
      throw new Error('Invalid customer portal session token.');
    }
    const [payloadB64, providedSig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`portal:${payloadB64}`)
      .digest('base64url');
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('Invalid or tampered customer portal session.');
    }
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as { uid?: string; key?: string; exp?: number };
    if (
      parsed.uid !== this.tenantUid ||
      !parsed.key ||
      !parsed.exp ||
      parsed.exp < Date.now()
    ) {
      throw new Error('Portal session expired. Please verify your phone or username again.');
    }
    return parsed.key;
  }

  private findExactPortalCustomer(
    query: string
  ): { customerKey: string; summary: PublicPortalDashboardData['customer'] } | null {
    const raw = String(query || '').trim();
    if (!raw || raw.length < 3) return null;
    const qLower = raw.toLowerCase();
    const qPhoneKey = normalizePhoneKey(raw);

    const billingSub = this.billingEngine.findSubscriberByHint(raw);
    if (billingSub) {
      const remDays =
        billingSub.expiryDate && /^\d{4}-\d{2}-\d{2}/.test(billingSub.expiryDate)
          ? Math.ceil(
              (Date.parse(`${billingSub.expiryDate}T23:59:59Z`) - Date.now()) /
                86_400_000
            )
          : undefined;
      const key =
        billingSub.username && billingSub.username !== '-'
          ? `u:${billingSub.username.trim().toLowerCase()}`
          : `p:${normalizePhoneKey(billingSub.phoneNumber)}`;
      return {
        customerKey: key,
        summary: {
          name: billingSub.name,
          username: billingSub.username,
          phoneNumber: billingSub.phoneNumber,
          packageName: billingSub.packageName,
          billAmount: String(Math.max(0, billingSub.monthlyFee - billingSub.discount)),
          dueAmount: String(billingSub.dueAmount || 0),
          expiredDate: billingSub.expiryDate,
          remainingDays: remDays,
          status:
            billingSub.status === 'suspended' || billingSub.status === 'left'
              ? 'disabled'
              : billingSub.status,
          onlineStatus: billingSub.onlineStatus || 'unknown',
          onuStatus: 'unknown',
          uptime: billingSub.uptime,
          zone: billingSub.zone,
        },
      };
    }

    const exactSmart = this.smartIspCustomers.find((c) => {
      const userMatch =
        c.username &&
        c.username !== '-' &&
        c.username.trim().toLowerCase() === qLower;
      const phoneMatch =
        qPhoneKey.length >= 10 &&
        normalizePhoneKey(c.phoneNumber) === qPhoneKey;
      return Boolean(userMatch || phoneMatch);
    });

    if (exactSmart) {
      const key =
        exactSmart.username && exactSmart.username !== '-'
          ? `u:${exactSmart.username.trim().toLowerCase()}`
          : `p:${normalizePhoneKey(exactSmart.phoneNumber)}`;
      return {
        customerKey: key,
        summary: {
          name: exactSmart.name,
          username: exactSmart.username,
          phoneNumber: exactSmart.phoneNumber,
          packageName: exactSmart.packageName,
          billAmount: exactSmart.billAmount,
          dueAmount: exactSmart.dueAmount,
          expiredDate: exactSmart.expiredDate,
          remainingDays: exactSmart.remainingDays,
          status: exactSmart.status,
          onlineStatus: exactSmart.onlineStatus,
          onuStatus: exactSmart.onuStatus,
          onuPower: exactSmart.onuPower,
          uptime: exactSmart.uptime,
          zone: exactSmart.zone,
        },
      };
    }

    const exactCamp = this.campaign.contacts.find((c) => {
      const userMatch =
        c.username &&
        c.username !== '-' &&
        c.username.trim().toLowerCase() === qLower;
      const phoneMatch =
        qPhoneKey.length >= 10 &&
        normalizePhoneKey(c.phoneNumber) === qPhoneKey;
      return Boolean(userMatch || phoneMatch);
    });

    if (exactCamp) {
      const key =
        exactCamp.username && exactCamp.username !== '-'
          ? `u:${exactCamp.username.trim().toLowerCase()}`
          : `p:${normalizePhoneKey(exactCamp.phoneNumber)}`;
      return {
        customerKey: key,
        summary: {
          name: exactCamp.name,
          username: exactCamp.username,
          phoneNumber: exactCamp.phoneNumber,
          billAmount: exactCamp.billAmount,
          expiredDate: exactCamp.expiredDate,
          remainingDays: exactCamp.remainingDays,
          status: exactCamp.outcomeTag === 'already_paid' ? 'active' : 'expired',
        },
      };
    }

    return null;
  }

  private resolvePortalCustomerByKey(
    customerKey: string
  ): PublicPortalDashboardData['customer'] | null {
    if (customerKey.startsWith('u:')) {
      const u = customerKey.slice(2);
      return this.findExactPortalCustomer(u)?.summary || null;
    }
    if (customerKey.startsWith('p:')) {
      const p = customerKey.slice(2);
      return this.findExactPortalCustomer(p)?.summary || null;
    }
    return null;
  }

  private isPaymentForPortalCustomer(
    p: PaymentTransactionRecord,
    cust: PublicPortalDashboardData['customer']
  ): boolean {
    const custUser = (cust.username || '').trim().toLowerCase();
    const custPhoneKey = normalizePhoneKey(cust.phoneNumber || '');
    if (
      custUser &&
      custUser !== '-' &&
      p.username?.trim().toLowerCase() === custUser
    ) {
      return true;
    }
    if (
      custPhoneKey.length >= 8 &&
      normalizePhoneKey(p.customerPhone || '') === custPhoneKey
    ) {
      return true;
    }
    return false;
  }

  private isTicketForPortalCustomer(
    t: ComplaintRecord,
    cust: PublicPortalDashboardData['customer']
  ): boolean {
    const custUser = (cust.username || '').trim().toLowerCase();
    const custPhoneKey = normalizePhoneKey(cust.phoneNumber || '');
    if (
      custPhoneKey.length >= 8 &&
      (normalizePhoneKey(t.phoneNumber || '') === custPhoneKey ||
        normalizePhoneKey(t.callerNumber || '') === custPhoneKey)
    ) {
      return true;
    }
    if (
      custUser &&
      custUser !== '-' &&
      t.summary.toLowerCase().includes(custUser)
    ) {
      return true;
    }
    return false;
  }

  lookupCustomerPortal(query: string): PublicPortalDashboardData {
    const found = this.findExactPortalCustomer(query);
    if (!found) {
      throw new Error(
        'No subscriber found with that exact PPPoE username or 11-digit mobile number.'
      );
    }
    const token = this.signPortalToken(found.customerKey);
    return this.buildPortalDashboard(found.summary, token);
  }

  getPortalDashboardData(token: string): PublicPortalDashboardData {
    const key = this.verifyPortalToken(token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) {
      throw new Error('Subscriber account could not be found.');
    }
    return this.buildPortalDashboard(customer, token);
  }

  private buildPortalDashboard(
    customer: PublicPortalDashboardData['customer'],
    portalToken: string
  ): PublicPortalDashboardData {
    return {
      uid: this.tenantUid,
      businessName:
        this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP',
      portalToken,
      ...(this.config.messaging?.bkashMerchantNumber
        ? { bkashMerchantNumber: this.config.messaging.bkashMerchantNumber }
        : {}),
      ...(this.config.messaging?.nagadNumber
        ? { nagadNumber: this.config.messaging.nagadNumber }
        : {}),
      ...(this.config.outageNotice?.enabled
        ? { outageNotice: this.config.outageNotice }
        : {}),
      ...(this.config.paymentGateway?.enabled &&
      this.config.paymentGateway.provider !== 'none'
        ? {
            paymentGateway: {
              enabled: true,
              provider: this.config.paymentGateway.provider,
              label: getPaymentGatewayLabel(this.config.paymentGateway.provider),
            },
          }
        : {}),
      ispPackages: (this.config.ispPackages || []).filter((p) => p.active),
      coverageAreas: this.config.coverageAreas || [],
      customer,
      payments: this.payments
        .filter((p) => this.isPaymentForPortalCustomer(p, customer))
        .slice(0, 25),
      invoices: this.billingEngine
        .listInvoices({})
        .filter((inv) => {
          const custUser = (customer.username || '').trim().toLowerCase();
          const invUser = (inv.username || '').trim().toLowerCase();
          if (custUser && custUser !== '-' && invUser === custUser) return true;
          const p1 = normalizePhoneKey(customer.phoneNumber || '');
          const p2 = normalizePhoneKey(inv.phoneNumber || '');
          return p1.length >= 8 && p1 === p2;
        })
        .slice(0, 12),
      tickets: this.tickets
        .filter((t) => this.isTicketForPortalCustomer(t, customer))
        .slice(0, 20),
    };
  }

  async submitPortalPayment(
    token: string,
    params: { trxId: string; provider?: string; amount?: number }
  ) {
    const key = this.verifyPortalToken(token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) throw new Error('Subscriber account not found.');
    const result = await this.submitCustomerPayment({
      trxId: params.trxId,
      provider: params.provider,
      amount: params.amount,
      customerName: customer.name,
      username: customer.username !== '-' ? customer.username : undefined,
      customerPhone: customer.phoneNumber,
      source: 'manual',
    });
    return {
      ...result,
      portal: this.buildPortalDashboard(customer, token),
    };
  }

  async createPortalTicket(
    token: string,
    params: { category: string; summary: string }
  ): Promise<{ ticket: ComplaintRecord; portal: PublicPortalDashboardData }> {
    const key = this.verifyPortalToken(token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) throw new Error('Subscriber account not found.');

    const cleanSummary = String(params.summary || '').trim().slice(0, 500);
    if (!cleanSummary) {
      throw new Error('Please describe your request or issue.');
    }
    const cleanCategory = String(params.category || 'support').trim().slice(0, 40);
    const zoneRule = this.resolveZoneRoute(customer.zone || '', customer.zone);

    const ticket: ComplaintRecord = {
      id: crypto.randomBytes(5).toString('hex'),
      callId: 'customer_portal',
      callerNumber: customer.phoneNumber || customer.username || 'Portal',
      customerName: customer.name,
      phoneNumber: customer.phoneNumber,
      address: customer.zone || '',
      category: cleanCategory,
      severity: cleanCategory === 'package_change' ? 'low' : 'medium',
      summary: `[Portal · ${customer.username || '-'}] ${cleanSummary}`,
      status: 'open',
      completionOtp: String(crypto.randomInt(1000, 9999)),
      ...(zoneRule?.technicianName
        ? { assignedTechnician: zoneRule.technicianName }
        : {}),
      ...(zoneRule?.phoneNumber
        ? { assignedTechnicianPhone: zoneRule.phoneNumber }
        : {}),
      telegramSent: false,
      createdAt: new Date().toISOString(),
    };

    this.tickets = saveTickets(this.tenantUid, [ticket, ...this.tickets]);
    this.broadcast({ type: 'tickets:update', payload: this.tickets });
    this.broadcast({ type: 'complaint:logged', payload: ticket });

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
        complaint: ticket,
        channelMode: 'customer_portal',
        sipExtension: this.config.sipUsername,
      })
        .then(() => {
          ticket.telegramSent = true;
          this.tickets = saveTickets(this.tenantUid, this.tickets);
          this.broadcast({ type: 'tickets:update', payload: this.tickets });
        })
        .catch(() => {});
    }

    return {
      ticket,
      portal: this.buildPortalDashboard(customer, token),
    };
  }

  getPortalPaymentReceiptPdf(
    token: string,
    paymentId: string
  ): { filename: string; buffer: Buffer } {
    const key = this.verifyPortalToken(token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) throw new Error('Subscriber account not found.');
    const payment = this.payments.find(
      (p) => p.id === paymentId && this.isPaymentForPortalCustomer(p, customer)
    );
    if (!payment) {
      throw new Error('Payment receipt not found for this account.');
    }
    return this.getPaymentReceiptPdf(payment.id);
  }

  getPortalInvoicePdf(
    token: string,
    invoiceId: string
  ): { filename: string; buffer: Buffer } {
    const key = this.verifyPortalToken(token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) throw new Error('Subscriber account not found.');
    const inv = this.billingEngine.getInvoiceById(invoiceId);
    if (!inv) throw new Error('Invoice not found.');
    const custUser = (customer.username || '').trim().toLowerCase();
    const invUser = (inv.username || '').trim().toLowerCase();
    const phoneMatch =
      normalizePhoneKey(customer.phoneNumber || '').length >= 8 &&
      normalizePhoneKey(customer.phoneNumber || '') ===
        normalizePhoneKey(inv.phoneNumber || '');
    if (!(custUser && custUser !== '-' && invUser === custUser) && !phoneMatch) {
      throw new Error('Invoice does not belong to this subscriber.');
    }
    return this.getBillingInvoicePdf(inv.id);
  }

  async runCustomerPortalSelfDiagnostic(
    token: string
  ): Promise<CustomerPortalSelfDiagnosticResult> {
    const key = this.verifyPortalToken(token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) {
      throw new Error('Subscriber account not found.');
    }

    const hint =
      customer.username && customer.username !== '-'
        ? customer.username
        : customer.phoneNumber;
    const sub = this.billingEngine.findSubscriberByHint(hint);

    if (sub) {
      const fullDiag = await this.diagnoseSubscriberFiber(sub.id);
      const dueAmt = Math.max(0, Number(sub.dueAmount || 0));
      const canSelfReconnect =
        sub.status === 'active' && dueAmt <= 0 && !fullDiag.pppoeDisabled;
      return {
        pppoeOnline: fullDiag.pppoeOnline,
        ...(fullDiag.pppoeUptime ? { pppoeUptime: fullDiag.pppoeUptime } : {}),
        ...(fullDiag.pppoeDisabled !== undefined
          ? { pppoeDisabled: fullDiag.pppoeDisabled }
          : {}),
        onuStatus: fullDiag.onuStatus,
        ...(fullDiag.rxPowerDbm !== undefined ? { rxPowerDbm: fullDiag.rxPowerDbm } : {}),
        ...(fullDiag.txPowerDbm !== undefined ? { txPowerDbm: fullDiag.txPowerDbm } : {}),
        diagnosisCode: fullDiag.diagnosisCode,
        diagnosisBn: fullDiag.diagnosisBn,
        diagnosisEn: fullDiag.diagnosisEn,
        canSelfReconnect,
        checkedAt: fullDiag.checkedAt,
      };
    }

    const line = await this.checkCustomerLineStatus(hint).catch(() => null);
    const billingStatus = (customer.status || '').toLowerCase();
    const dueNum = Number(customer.dueAmount || 0);
    const onlineStatus = line?.onlineStatus || customer.onlineStatus || 'unknown';
    const onuStatus = line?.onuStatus || customer.onuStatus || 'unknown';
    const rxParsed =
      line?.onuPower || customer.onuPower
        ? Number.parseFloat(String(line?.onuPower || customer.onuPower))
        : Number.NaN;
    const diag = diagnoseFiberConnection({
      billingStatus: billingStatus === 'suspended' ? 'disabled' : billingStatus,
      onlineStatus: onlineStatus as 'online' | 'offline' | 'unknown',
      onuStatus: onuStatus as 'online' | 'offline' | 'los' | 'power_off' | 'unknown',
      rxPowerDbm: Number.isFinite(rxParsed) ? rxParsed : undefined,
      onuPower: line?.onuPower || customer.onuPower,
      rxWarnDbm: this.config.olt?.rxWarnDbm,
      rxCriticalDbm: this.config.olt?.rxCriticalDbm,
    });
    const hasPppoeUser = Boolean(customer.username && customer.username !== '-');
    return {
      pppoeOnline: onlineStatus === 'online',
      ...(line?.uptime || customer.uptime
        ? { pppoeUptime: line?.uptime || customer.uptime }
        : {}),
      pppoeDisabled: billingStatus === 'disabled' || billingStatus === 'suspended',
      onuStatus: onuStatus as CustomerPortalSelfDiagnosticResult['onuStatus'],
      ...(Number.isFinite(rxParsed) ? { rxPowerDbm: rxParsed } : {}),
      diagnosisCode: diag.diagnosisCode,
      diagnosisBn: diag.diagnosisBn,
      diagnosisEn: diag.diagnosisEn,
      canSelfReconnect:
        hasPppoeUser &&
        billingStatus === 'active' &&
        (!Number.isFinite(dueNum) || dueNum <= 0),
      checkedAt: new Date().toISOString(),
    };
  }

  async selfHealPortalSession(token: string): Promise<{
    ok: boolean;
    message: string;
    portal: PublicPortalDashboardData;
  }> {
    const key = this.verifyPortalToken(token);
    const customer = this.resolvePortalCustomerByKey(key);
    if (!customer) {
      throw new Error('Subscriber account not found.');
    }

    const hint =
      customer.username && customer.username !== '-'
        ? customer.username
        : customer.phoneNumber;
    const sub = this.billingEngine.findSubscriberByHint(hint);

    const status = (sub?.status || customer.status || '').toLowerCase();
    const dueNum = sub ? Math.max(0, sub.dueAmount || 0) : Number(customer.dueAmount || 0);
    if (status !== 'active' || (Number.isFinite(dueNum) && dueNum > 0)) {
      throw new Error(
        'Self-reconnect is only available for active accounts with no unpaid due. Please clear any pending bill first.'
      );
    }

    const pppoeUser = (sub?.username || customer.username || '').trim();
    if (!pppoeUser || pppoeUser === '-') {
      throw new Error('No PPPoE username linked to this subscriber account.');
    }

    const routerId = sub?.routerId;
    const mk = this.resolveMikrotikConfigFor(routerId, sub?.zone || customer.zone).config;
    if (!mk.enabled) {
      throw new Error('Router self-heal is not configured by your ISP yet. Please submit a support ticket.');
    }

    let macMsg = '';
    try {
      const macRes = await this.executeMikrotikControl({
        routerId,
        action: 'clear_mac',
        username: pppoeUser,
      });
      macMsg = macRes.message || '';
    } catch {
      // continue to session kick
    }

    try {
      await this.executeMikrotikControl({
        routerId,
        action: 'kick',
        username: pppoeUser,
      });
    } catch {
      // ok if not currently active
    }

    this.log(
      'SYSTEM',
      'info',
      `[Portal Self-Heal] Customer "${pppoeUser}" cleared MAC lock & kicked stuck PPPoE session.${macMsg ? ` (${macMsg})` : ''}`
    );

    const refreshed = this.resolvePortalCustomerByKey(key) || customer;
    return {
      ok: true,
      message:
        'MAC lock cleared & stuck session reset on the router. Please wait 15–30 seconds for your Wi-Fi router to reconnect.',
      portal: this.buildPortalDashboard(refreshed, token),
    };
  }

  // Field Technician Mobile Job View (/tech/:uid?token=...)
  private signTechZoneToken(ruleId: string): string {
    const sig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`tech-zone-v1:${this.tenantUid}:${ruleId}`)
      .digest('base64url');
    return `${ruleId}.${sig}`;
  }

  getZoneTechLinks(): Array<{
    ruleId: string;
    zone: string;
    technicianName: string;
    token: string;
    relativeUrl: string;
  }> {
    const rules = this.config.zoneRoutes || [];
    const items = rules.map((r) => {
      const token = this.signTechZoneToken(r.id);
      return {
        ruleId: r.id,
        zone: r.zone || 'General',
        technicianName: r.technicianName || 'Field Technician',
        token,
        relativeUrl: `/tech/${encodeURIComponent(this.tenantUid)}?token=${encodeURIComponent(token)}`,
      };
    });
    const allToken = this.signTechZoneToken('__ALL__');
    items.unshift({
      ruleId: '__ALL__',
      zone: 'All Zones (Supervisor)',
      technicianName: 'All Field Technicians',
      token: allToken,
      relativeUrl: `/tech/${encodeURIComponent(this.tenantUid)}?token=${encodeURIComponent(allToken)}`,
    });
    return items;
  }

  verifyTechToken(token: string): {
    ruleId: string;
    zone: string;
    technicianName: string;
    isAllZones: boolean;
  } {
    const clean = String(token || '').trim();
    const dotIdx = clean.indexOf('.');
    if (dotIdx <= 0) {
      throw new Error('Invalid technician access link.');
    }
    const ruleId = clean.slice(0, dotIdx);
    const providedSig = clean.slice(dotIdx + 1);
    const expectedSig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`tech-zone-v1:${this.tenantUid}:${ruleId}`)
      .digest('base64url');

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('Unauthorized or expired technician link.');
    }

    if (ruleId === '__ALL__') {
      return {
        ruleId,
        zone: 'All Zones',
        technicianName: 'Lead Technician',
        isAllZones: true,
      };
    }

    const rule = (this.config.zoneRoutes || []).find((r) => r.id === ruleId);
    if (!rule) {
      throw new Error('Zone rule no longer exists.');
    }
    return {
      ruleId: rule.id,
      zone: rule.zone || 'Assigned Zone',
      technicianName: rule.technicianName || 'Technician',
      isAllZones: false,
    };
  }

  private filterTicketsForTech(
    scope: ReturnType<VoiceAgentManager['verifyTechToken']>
  ): ComplaintRecord[] {
    if (scope.isAllZones) return this.tickets;
    const zLower = scope.zone.trim().toLowerCase();
    const tLower = scope.technicianName.trim().toLowerCase();
    return this.tickets.filter((t) => {
      const addrLower = (t.address || '').toLowerCase();
      const techLower = (t.assignedTechnician || '').toLowerCase();
      if (tLower && techLower === tLower) return true;
      if (zLower && (addrLower.includes(zLower) || t.summary.toLowerCase().includes(zLower))) {
        return true;
      }
      return false;
    });
  }

  getTechPortalJobs(token: string): TechPortalJobData {
    const scope = this.verifyTechToken(token);
    return {
      uid: this.tenantUid,
      businessName:
        this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP',
      zone: scope.zone,
      technicianName: scope.technicianName,
      otpRequired: Boolean(this.config.techOtpRequired),
      inventory: this.inventory,
      tickets: this.filterTicketsForTech(scope).map((t) => {
        const { completionOtp: _hiddenOtp, ...safeTicket } = t;
        return safeTicket;
      }),
    };
  }

  updateTechPortalTicket(
    token: string,
    ticketId: string,
    params: {
      status: TicketStatus;
      resolutionNote?: string;
      resolutionPhotoDataUrl?: string;
      otpCode?: string;
      materialsUsed?: Array<{ itemId: string; quantity: number }>;
    }
  ): TechPortalJobData {
    const scope = this.verifyTechToken(token);
    const allowedTickets = this.filterTicketsForTech(scope);
    const target = allowedTickets.find((t) => t.id === ticketId);
    if (!target) {
      throw new Error('Ticket not found in your assigned zone.');
    }

    let otpVerified: boolean | undefined;
    if (params.status === 'resolved') {
      if (this.config.techOtpRequired && target.completionOtp) {
        const entered = String(params.otpCode || '').trim();
        if (!entered) {
          throw new Error(
            'Customer 4-digit OTP is required before closing this job. Ask the subscriber for the OTP in their Customer Portal.'
          );
        }
        if (entered !== target.completionOtp) {
          throw new Error(
            'Incorrect Customer OTP. Please double-check the 4-digit code with the subscriber.'
          );
        }
        otpVerified = true;
      } else if (
        params.otpCode &&
        target.completionOtp &&
        params.otpCode.trim() === target.completionOtp
      ) {
        otpVerified = true;
      }
    }

    let recordedMaterials:
      | Array<{ itemId: string; name: string; unit: string; quantity: number }>
      | undefined;
    if (
      params.status === 'resolved' &&
      Array.isArray(params.materialsUsed) &&
      params.materialsUsed.length > 0
    ) {
      const deducted = deductMaterialsFromInventory(
        this.tenantUid,
        params.materialsUsed
      );
      this.inventory = deducted.inventory;
      recordedMaterials = deducted.recorded;
      this.broadcast({ type: 'inventory:update', payload: this.inventory });
    }

    this.updateTicketStatus(ticketId, params.status, {
      resolutionNote: params.resolutionNote,
      resolutionPhotoDataUrl: params.resolutionPhotoDataUrl,
      resolvedBy: scope.technicianName,
      otpVerified,
      materialsUsed: recordedMaterials,
    });

    if (
      params.status === 'resolved' &&
      this.config.telegramEnabled &&
      this.config.telegramBotToken &&
      this.config.telegramChatId
    ) {
      const updated = this.tickets.find((t) => t.id === ticketId);
      const noteText = updated?.resolutionNote
        ? `\n📝 Note: ${updated.resolutionNote}`
        : '';
      const matText =
        recordedMaterials && recordedMaterials.length > 0
          ? `\n🧰 Materials: ${recordedMaterials.map((m) => `${m.name} (${m.quantity} ${m.unit})`).join(', ')}`
          : '';
      const otpText = otpVerified ? '\n🔐 Customer OTP verified' : '';
      const photoText = updated?.resolutionPhotoDataUrl
        ? '\n📸 Proof photo attached'
        : '';
      void sendTelegramComplaintAlert({
        botToken: this.config.telegramBotToken,
        chatId: this.config.telegramChatId,
        complaint: {
          ...(updated || target),
          summary: `[RESOLVED by ${scope.technicianName}] ${(updated || target).summary}${noteText}${matText}${otpText}${photoText}`,
        },
        channelMode: 'tech_mobile_portal',
        sipExtension: this.config.sipUsername,
      }).catch(() => {});
    }

    return this.getTechPortalJobs(token);
  }

  // Field Bill Collector Mobile Portal (/?collect=<uid>&token=...)
  private signCollectorToken(ruleId: string): string {
    const sig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`collect-zone-v1:${this.tenantUid}:${ruleId}`)
      .digest('base64url');
    return `${ruleId}.${sig}`;
  }

  getCollectorPortalLinks(): CollectorPortalLinkItem[] {
    const rules = this.config.zoneRoutes || [];
    const items: CollectorPortalLinkItem[] = rules.map((r) => {
      const token = this.signCollectorToken(r.id);
      return {
        ruleId: r.id,
        zone: r.zone || 'General',
        collectorName: r.technicianName || 'Zone Collector',
        token,
        relativeUrl: `/?collect=${encodeURIComponent(this.tenantUid)}&token=${encodeURIComponent(token)}`,
      };
    });
    const allToken = this.signCollectorToken('__ALL__');
    items.unshift({
      ruleId: '__ALL__',
      zone: 'All Zones (Master Collector)',
      collectorName: 'Supervisor Collector',
      token: allToken,
      relativeUrl: `/?collect=${encodeURIComponent(this.tenantUid)}&token=${encodeURIComponent(allToken)}`,
    });
    return items;
  }

  verifyCollectorToken(token: string): {
    ruleId: string;
    zone: string;
    collectorName: string;
    isAllZones: boolean;
  } {
    const clean = String(token || '').trim();
    const dotIdx = clean.indexOf('.');
    if (dotIdx <= 0) {
      throw new Error('Invalid collector portal link.');
    }
    const ruleId = clean.slice(0, dotIdx);
    const providedSig = clean.slice(dotIdx + 1);
    const expectedSig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`collect-zone-v1:${this.tenantUid}:${ruleId}`)
      .digest('base64url');

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('Unauthorized or expired collector portal link.');
    }

    if (ruleId === '__ALL__') {
      return {
        ruleId,
        zone: 'All Zones',
        collectorName: 'Master Collector',
        isAllZones: true,
      };
    }

    const rule = (this.config.zoneRoutes || []).find((r) => r.id === ruleId);
    if (!rule) {
      throw new Error('Collector zone rule no longer exists.');
    }
    return {
      ruleId: rule.id,
      zone: rule.zone || 'General',
      collectorName: rule.technicianName || 'Zone Collector',
      isAllZones: false,
    };
  }

  private isZoneScopedMatch(zone: string | undefined, targetZone: string): boolean {
    const zLower = (zone || '').trim().toLowerCase();
    const tLower = targetZone.trim().toLowerCase();
    if (!tLower) return true;
    return zLower === tLower || zLower.includes(tLower);
  }

  getCollectorPortalData(token: string): CollectorPortalData {
    const scope = this.verifyCollectorToken(token);
    const allInvoices = this.billingEngine.listInvoices();
    const scopedInvoices = scope.isAllZones
      ? allInvoices
      : allInvoices.filter((inv) => this.isZoneScopedMatch(inv.zone, scope.zone));

    const pendingInvoices = scopedInvoices.filter(
      (i) => (i.status === 'unpaid' || i.status === 'partial') && i.balanceDue > 0
    );
    const paidInvoices = scopedInvoices.filter((i) => i.status === 'paid' || i.status === 'partial');
    const todayIso = getBstDateIso();
    const todayPrefix = todayIso;
    const todayCollectedInvoices = paidInvoices.filter((i) => {
      if (!i.paidAt) return false;
      const bstDate = getBstDateKey(new Date(i.paidAt)) || i.paidAt.slice(0, 10);
      return bstDate === todayPrefix;
    });

    const todayCollectedAmount = todayCollectedInvoices.reduce(
      (sum, inv) => sum + (inv.paidAmount || 0),
      0
    );
    const totalDueAmount = pendingInvoices.reduce(
      (sum, inv) => sum + (inv.balanceDue || 0),
      0
    );

    const allSubs = this.billingEngine.listSubscribers();
    const scopedSubs = scope.isAllZones
      ? allSubs
      : allSubs.filter((s) => this.isZoneScopedMatch(s.zone, scope.zone));
    const expiringSubscribers = scopedSubs.filter((s) => {
      if (s.status === 'left') return false;
      const rem = computeDaysUntilExpiry(s.expiryDate);
      return rem !== null && rem <= 5;
    });

    return {
      businessName:
        this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP',
      zone: scope.zone,
      collectorName: scope.collectorName,
      isAllZones: scope.isAllZones,
      todayCollectedAmount,
      todayCollectedCount: todayCollectedInvoices.length,
      pendingInvoiceCount: pendingInvoices.length,
      totalDueAmount,
      invoices: pendingInvoices.slice(0, 200),
      recentCollections: todayCollectedInvoices.slice(0, 25),
      expiringSubscribers: expiringSubscribers.slice(0, 50),
    };
  }

  async collectInvoiceViaCollectorPortal(
    token: string,
    params: {
      invoiceId: string;
      amount?: number;
      method?: 'cash' | 'bkash' | 'nagad';
      trxId?: string;
      notes?: string;
    }
  ): Promise<{ portal: CollectorPortalData; collectedInvoiceNo: string; mikrotikMessage?: string }> {
    const scope = this.verifyCollectorToken(token);
    const inv = this.billingEngine.getInvoiceById(params.invoiceId);
    if (!inv) {
      throw new Error('Invoice not found.');
    }
    if (!scope.isAllZones && !this.isZoneScopedMatch(inv.zone, scope.zone)) {
      throw new Error('Forbidden: this invoice belongs to another zone.');
    }
    const cleanMethod =
      params.method === 'bkash' || params.method === 'nagad' ? params.method : 'cash';
    const collectAmount =
      params.amount && Number.isFinite(Number(params.amount)) && Number(params.amount) > 0
        ? Math.round(Number(params.amount))
        : inv.balanceDue;

    const result = await this.billingEngine.collectInvoicePayment(inv.id, {
      amount: collectAmount,
      method: cleanMethod,
      collectorName: `${scope.collectorName} (Field)`,
      trxId: params.trxId,
      notes: params.notes,
    });
    this.log(
      'SYSTEM',
      'info',
      `[Field Collector] ${scope.collectorName} collected ৳${collectAmount} (${cleanMethod}) for ${inv.invoiceNo} (${inv.username})`
    );
    return {
      portal: this.getCollectorPortalData(token),
      collectedInvoiceNo: result.invoice.invoiceNo,
      ...(result.mikrotikMessage ? { mikrotikMessage: result.mikrotikMessage } : {}),
    };
  }

  getCollectorInvoicePdf(
    token: string,
    invoiceId: string
  ): { filename: string; buffer: Buffer } {
    const scope = this.verifyCollectorToken(token);
    const inv = this.billingEngine.getInvoiceById(invoiceId);
    if (!inv) {
      throw new Error('Invoice not found.');
    }
    if (!scope.isAllZones && !this.isZoneScopedMatch(inv.zone, scope.zone)) {
      throw new Error('Forbidden: invoice is outside your assigned collector zone.');
    }
    return this.getBillingInvoicePdf(inv.id);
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

  getPublicWebChatInfo(): PublicWebChatInfo {
    const businessName =
      this.config.trainerProfile?.businessName?.trim() || 'Fiber Internet ISP';
    return {
      uid: this.tenantUid,
      enabled: this.config.messaging?.webchatEnabled !== false,
      businessName,
      title:
        this.config.messaging?.webchatTitle?.trim() ||
        `${businessName} Support`,
      welcomeMessage:
        this.config.messaging?.webchatWelcomeMessage?.trim() ||
        'আসসালামু আলাইকুম! আমি AI সাপোর্ট অ্যাসিস্ট্যান্ট। ইন্টারনেট লাইন, প্যাকেজ, বিল বা যেকোনো সমস্যায় আমাকে মেসেজ করুন।',
      coverageAreas: this.config.coverageAreas || [],
      ispPackages: (this.config.ispPackages || []).filter((p) => p.active),
    };
  }

  private getWebChatSigningKey(): Buffer {
    const secret =
      this.config.billingWebhookSecret?.trim() || `wc_fallback_${this.tenantUid}`;
    return crypto
      .createHmac('sha256', secret)
      .update(`webchat-session-v1:${this.tenantUid}`)
      .digest();
  }

  private signWebChatVisitorId(visitorId: string): string {
    const sig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`${this.tenantUid}:${visitorId}`)
      .digest('hex');
    return `${visitorId}.${sig}`;
  }

  verifyWebChatSessionToken(token: string): string | null {
    const clean = String(token || '').trim();
    const parts = clean.split('.');
    if (parts.length !== 2) return null;
    const [visitorId, providedSig] = parts;
    if (!/^v_[a-f0-9]{20}$/.test(visitorId) || !/^[a-f0-9]{64}$/.test(providedSig)) {
      return null;
    }
    const expectedSig = crypto
      .createHmac('sha256', this.getWebChatSigningKey())
      .update(`${this.tenantUid}:${visitorId}`)
      .digest('hex');
    const providedBuf = Buffer.from(providedSig, 'hex');
    const expectedBuf = Buffer.from(expectedSig, 'hex');
    if (providedBuf.length !== expectedBuf.length) return null;
    return crypto.timingSafeEqual(providedBuf, expectedBuf) ? visitorId : null;
  }

  createWebChatSession(): {
    sessionToken: string;
    threadId: string;
    info: PublicWebChatInfo;
    messages: WhatsAppInboxMessage[];
  } {
    const info = this.getPublicWebChatInfo();
    if (!info.enabled) {
      throw new Error('Live Web Chat is currently disabled by this ISP.');
    }
    const visitorId = `v_${crypto.randomBytes(10).toString('hex')}`;
    return {
      sessionToken: this.signWebChatVisitorId(visitorId),
      threadId: `web_${visitorId}`,
      info,
      messages: [],
    };
  }

  getWebChatMessagesForToken(token: string): {
    threadId: string;
    aiPaused: boolean;
    messages: WhatsAppInboxMessage[];
  } | null {
    const visitorId = this.verifyWebChatSessionToken(token);
    if (!visitorId) return null;
    const threadId = `web_${visitorId}`;
    const thread = this.whatsappInbox.find((t) => t.threadId === threadId);
    return {
      threadId,
      aiPaused: Boolean(thread?.aiPaused),
      messages: thread?.messages || [],
    };
  }

  async handleIncomingWebChatMessage(params: {
    sessionToken: string;
    text: string;
    customerName?: string;
    phoneNumber?: string;
  }): Promise<{
    threadId: string;
    aiPaused: boolean;
    aiReply: string | null;
    messages: WhatsAppInboxMessage[];
  }> {
    if (this.config.messaging?.webchatEnabled === false) {
      throw new Error('Live Web Chat is disabled for this account.');
    }
    const visitorId = this.verifyWebChatSessionToken(params.sessionToken);
    if (!visitorId) {
      throw new Error('Invalid or expired chat session. Please refresh chat.');
    }
    const cleanText = String(params.text || '').trim().slice(0, 2000);
    if (!cleanText) {
      throw new Error('Message text is required.');
    }

    const threadId = `web_${visitorId}`;
    const existingThread = this.whatsappInbox.find((t) => t.threadId === threadId);
    const cleanPhone =
      normalizePhoneNumber(String(params.phoneNumber || '').trim()) ||
      existingThread?.phoneNumber ||
      '';
    const rawName = String(params.customerName || '').trim().slice(0, 60);

    const hints = extractQueryHintsFromText(cleanText);
    const lookupQuery = hints[0] || (cleanPhone.replace(/\D/g, '').length >= 8 ? cleanPhone : '');
    const customerContext = lookupQuery
      ? await this.checkCustomerLineStatus(lookupQuery).catch(() => null)
      : null;

    const displayPhone =
      cleanPhone ||
      customerContext?.phoneNumber ||
      existingThread?.phoneNumber ||
      'Web Visitor';
    const displayName =
      customerContext?.customerName ||
      (rawName || undefined) ||
      (existingThread?.customerName && !existingThread.customerName.startsWith('Web Visitor')
        ? existingThread.customerName
        : `Web Visitor ${visitorId.slice(2, 6).toUpperCase()}`);

    const thread = this.recordWhatsAppInboxMessage({
      threadId,
      channel: 'webchat',
      externalId: visitorId,
      customerName: displayName,
      phoneNumber: displayPhone,
      username:
        customerContext?.username && customerContext.username !== '-'
          ? customerContext.username
          : existingThread?.username,
      sender: 'customer',
      text: cleanText,
      incrementUnread: true,
    });

    if (thread.aiPaused) {
      return {
        threadId,
        aiPaused: true,
        aiReply: null,
        messages: thread.messages,
      };
    }

    let aiReply: string | null = null;
    try {
      const plan = await generateWhatsAppAiReply({
        tenantUid: this.tenantUid,
        config: this.config,
        keyPool: this.resolveTenantCredentials().keyPool,
        senderKey: threadId,
        senderPhone: displayPhone,
        pushName: displayName,
        messageText: cleanText,
        customerContext,
      });

      aiReply = plan.replyText;
      const resolvedName =
        plan.detectedCustomerName ||
        customerContext?.customerName ||
        displayName;

      const logEntry: CustomerMessageLog = {
        id: `web_bot_${crypto.randomBytes(5).toString('hex')}`,
        channel: 'webchat',
        customerName: resolvedName,
        phoneNumber: displayPhone,
        ...(customerContext?.username && customerContext.username !== '-'
          ? { username: customerContext.username }
          : {}),
        text: `[Web Chat AI] ${plan.replyText} (Re: "${cleanText.slice(0, 80)}")`,
        status: 'sent',
        gatewayUsed: 'webchat',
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

      const updatedThread = this.recordWhatsAppInboxMessage({
        threadId,
        channel: 'webchat',
        externalId: visitorId,
        customerName: resolvedName,
        phoneNumber: displayPhone,
        username:
          customerContext?.username && customerContext.username !== '-'
            ? customerContext.username
            : undefined,
        sender: 'ai',
        text: plan.replyText,
      });

      await this.runChannelAiPostReplyActions({
        channel: 'webchat',
        plan,
        customerContext,
        resolvedName,
        displayPhone,
        rawMessageText: cleanText,
      });

      return {
        threadId,
        aiPaused: false,
        aiReply,
        messages: updatedThread.messages,
      };
    } catch (err) {
      this.log(
        'SYSTEM',
        'warn',
        `Web Chat AI reply failed: ${err instanceof Error ? err.message : String(err)}`
      );
      return {
        threadId,
        aiPaused: false,
        aiReply: null,
        messages: this.whatsappInbox.find((t) => t.threadId === threadId)?.messages || thread.messages,
      };
    }
  }

  getMessengerWebhookCredentials(): {
    enabled: boolean;
    verifyToken: string;
    appSecret: string;
    pageAccessToken: string;
  } {
    return {
      enabled: Boolean(this.config.messaging?.messengerEnabled),
      verifyToken: this.config.messaging?.messengerVerifyToken?.trim() || '',
      appSecret: this.config.messaging?.messengerAppSecret?.trim() || '',
      pageAccessToken:
        this.config.messaging?.messengerPageAccessToken?.trim() || '',
    };
  }

  async handleIncomingMessengerWebhook(payload: unknown): Promise<{
    processed: number;
  }> {
    if (!this.config.messaging?.messengerEnabled) {
      return { processed: 0 };
    }
    if (!payload || typeof payload !== 'object') {
      return { processed: 0 };
    }
    const body = payload as {
      object?: string;
      entry?: Array<{
        id?: string;
        messaging?: Array<{
          sender?: { id?: string };
          recipient?: { id?: string };
          message?: {
            mid?: string;
            is_echo?: boolean;
            text?: string;
            attachments?: Array<{ type?: string }>;
          };
        }>;
      }>;
    };
    if (body.object && body.object !== 'page') {
      return { processed: 0 };
    }

    const pageAccessToken =
      this.config.messaging?.messengerPageAccessToken?.trim() || '';
    let processed = 0;

    for (const entry of body.entry || []) {
      for (const evt of entry.messaging || []) {
        if (evt.message?.is_echo) continue;
        const senderId = String(evt.sender?.id || '').trim();
        if (!/^[0-9]{4,40}$/.test(senderId)) continue;

        const mid = String(evt.message?.mid || '').trim();
        if (mid) {
          if (this.processedMessengerMessageIds.has(mid)) continue;
          this.processedMessengerMessageIds.add(mid);
          if (this.processedMessengerMessageIds.size > 800) {
            const oldest = this.processedMessengerMessageIds.values().next().value;
            if (oldest) this.processedMessengerMessageIds.delete(oldest);
          }
        }

        const rawText = String(evt.message?.text || '').trim();
        const hasAttachment = Boolean(evt.message?.attachments?.length);
        const text = rawText || (hasAttachment ? '[Attachment received on Messenger]' : '');
        if (!text) continue;

        const threadId = `fb_${senderId}`;
        const existingThread = this.whatsappInbox.find(
          (t) => t.threadId === threadId
        );

        let profileName: string | null = null;
        if (
          pageAccessToken &&
          (!existingThread || existingThread.customerName.startsWith('Messenger User'))
        ) {
          profileName = await fetchMessengerSenderProfile(
            pageAccessToken,
            senderId
          );
        }

        const hints = extractQueryHintsFromText(text);
        const lookupQuery = hints[0] || existingThread?.phoneNumber || '';
        const customerContext = lookupQuery
          ? await this.checkCustomerLineStatus(lookupQuery).catch(() => null)
          : null;

        const displayPhone =
          customerContext?.phoneNumber ||
          existingThread?.phoneNumber ||
          `FB:${senderId.slice(-6)}`;
        const displayName =
          customerContext?.customerName ||
          profileName ||
          existingThread?.customerName ||
          `Messenger User ${senderId.slice(-4)}`;

        const thread = this.recordWhatsAppInboxMessage({
          threadId,
          channel: 'messenger',
          externalId: senderId,
          customerName: displayName,
          phoneNumber: displayPhone,
          username:
            customerContext?.username && customerContext.username !== '-'
              ? customerContext.username
              : existingThread?.username,
          sender: 'customer',
          text,
          incrementUnread: true,
        });
        processed += 1;

        if (
          thread.aiPaused ||
          this.config.messaging?.messengerAiBotEnabled === false ||
          !pageAccessToken
        ) {
          continue;
        }

        try {
          const plan = await generateWhatsAppAiReply({
            tenantUid: this.tenantUid,
            config: this.config,
            keyPool: this.resolveTenantCredentials().keyPool,
            senderKey: threadId,
            senderPhone: displayPhone,
            pushName: displayName,
            messageText: text,
            customerContext,
          });

          await sendMessengerTextMessage(pageAccessToken, senderId, plan.replyText);

          const resolvedName =
            plan.detectedCustomerName ||
            customerContext?.customerName ||
            displayName;

          const logEntry: CustomerMessageLog = {
            id: `fb_bot_${crypto.randomBytes(5).toString('hex')}`,
            channel: 'messenger',
            customerName: resolvedName,
            phoneNumber: displayPhone,
            ...(customerContext?.username && customerContext.username !== '-'
              ? { username: customerContext.username }
              : {}),
            text: `[Messenger AI] ${plan.replyText} (Re: "${text.slice(0, 80)}")`,
            status: 'sent',
            gatewayUsed: 'messenger_graph',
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
            threadId,
            channel: 'messenger',
            externalId: senderId,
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
            `Messenger AI Bot replied to ${resolvedName} (PSID ${senderId})`
          );

          await this.runChannelAiPostReplyActions({
            channel: 'messenger',
            plan,
            customerContext,
            resolvedName,
            displayPhone,
            rawMessageText: text,
          });
        } catch (err) {
          this.log(
            'SYSTEM',
            'warn',
            `Messenger AI Bot reply failed: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }

    return { processed };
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
      completionOtp: String(crypto.randomInt(1000, 9999)),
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

  async runSmartReminderFunnel(
    manualTrigger = false,
    origin?: string
  ): Promise<{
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
    const baseUrl = (origin || process.env.APP_URL || '').trim().replace(/\/+$/, '');
    const business = this.config.trainerProfile?.businessName?.trim() || 'ISP Billing';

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

    for (const sub of this.billingEngine.listSubscribers()) {
      if (!sub.phoneNumber || sub.status === 'suspended' || sub.status === 'left') continue;
      if (isPhoneInDndList(sub.phoneNumber, this.config.dndNumbers)) continue;
      const pk = normalizePhoneKey(sub.phoneNumber);
      if (pk.length < 8 || seen.has(pk)) continue;
      seen.add(pk);
      const netMonthly = Math.max(0, (sub.monthlyFee || 0) - (sub.discount || 0));
      const payable = Math.max(sub.dueAmount || 0, netMonthly);
      pool.push({
        name: sub.name,
        username: sub.username,
        phoneNumber: sub.phoneNumber,
        expiredDate: sub.expiryDate,
        remainingDays: computeDaysUntilExpiry(sub.expiryDate),
        status: sub.status,
        billAmount: payable > 0 ? String(payable) : undefined,
        packageName: sub.packageName,
      });
    }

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
      const portalPayUrl =
        baseUrl && item.username
          ? `${baseUrl}/?portal=${encodeURIComponent(this.tenantUid)}&user=${encodeURIComponent(item.username)}`
          : '';
      const portalLine = portalPayUrl ? `\nঅনলাইন পেমেন্ট: ${portalPayUrl}` : '';
      const preExpiryText =
        portalPayUrl
          ? `প্রিয় ${item.name} (${item.username}), আপনার ইন্টারনেট সংযোগের মেয়াদ ${item.expiredDate} তারিখে শেষ হবে${rem !== null && rem >= 0 ? ` (${rem} দিন বাকি)` : ''}। বিল ৳${item.billAmount || 'নির্ধারিত'} পরিশোধ করে সংযোগ সচল রাখুন।${portalLine}\n— ${business}`
          : undefined;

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
              ...(preExpiryText
                ? { text: preExpiryText }
                : {
                    templateKind: 'payment',
                    templateCtx: {
                      packageName: item.packageName,
                      bill: item.billAmount,
                      due: item.billAmount,
                      expiredDate: item.expiredDate,
                    },
                  }),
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
              ...(preExpiryText
                ? { text: preExpiryText }
                : {
                    templateKind: 'payment',
                    templateCtx: {
                      packageName: item.packageName,
                      bill: item.billAmount,
                      due: item.billAmount,
                      expiredDate: item.expiredDate,
                    },
                  }),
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
      contacts.some((c) => c.status === 'pending')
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

  async importLeftCustomersToCampaign(params: {
    source: 'billing' | 'paste';
    rawList?: string;
    replaceExisting?: boolean;
    switchToReviewMode?: boolean;
    autoStart?: boolean;
  }): Promise<{
    campaign: CampaignState;
    importedCount: number;
    skippedRows: number;
    dndSkipped: number;
  }> {
    if (this.campaign.status === 'running') {
      throw new Error(
        'Pause or stop the active calling campaign before loading left customers.'
      );
    }

    const candidates: Array<{
      name: string;
      username: string;
      phoneNumber: string;
      expiredDate: string;
      billAmount?: string;
      zone?: string;
      leftReason?: string;
      source: 'billing_left' | 'paste';
    }> = [];
    let skippedRows = 0;

    if (params.source === 'billing') {
      const subscribers = this.billingEngine.listSubscribers();
      const leftSubscribers = subscribers.filter((s) => s.status === 'left');
      const smartLeftFallback =
        leftSubscribers.length === 0
          ? this.smartIspCustomers.filter((c) => c.status === 'disabled')
          : [];

      for (const sub of leftSubscribers) {
        const phone = normalizePhoneNumber(sub.phoneNumber || '');
        if (!phone) {
          skippedRows++;
          continue;
        }
        candidates.push({
          name: (sub.name || sub.username || phone).trim().slice(0, 120),
          username: (sub.username || '-').trim().slice(0, 80),
          phoneNumber: phone,
          expiredDate: (sub.expiryDate || 'Left').trim().slice(0, 60),
          billAmount: sub.monthlyFee ? `${sub.monthlyFee} BDT` : undefined,
          zone: sub.zone?.trim() || undefined,
          leftReason: sub.notes?.trim() || undefined,
          source: 'billing_left',
        });
      }

      for (const cust of smartLeftFallback) {
        const phone = normalizePhoneNumber(cust.phoneNumber || '');
        if (!phone) {
          skippedRows++;
          continue;
        }
        candidates.push({
          name: (cust.name || cust.username || phone).trim().slice(0, 120),
          username: (cust.username || '-').trim().slice(0, 80),
          phoneNumber: phone,
          expiredDate: (cust.expiredDate || 'Left').trim().slice(0, 60),
          billAmount: cust.dueAmount || cust.billAmount || cust.packageName,
          zone: cust.zone?.trim() || undefined,
          source: 'billing_left',
        });
      }

      if (candidates.length === 0 && skippedRows === 0) {
        throw new Error(
          'No customers with status "Left" found in ISP Billing subscribers yet.'
        );
      }
    } else {
      const lines = String(params.rawList || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) {
        throw new Error('Paste at least one left customer line (name, phone, or username).');
      }

      const seenPhones = new Set<string>();
      for (const rawLine of lines.slice(0, 5000)) {
        // Skip obvious header row
        if (
          candidates.length === 0 &&
          /^(?:name|customer)\s*[,|\t;]/i.test(rawLine) &&
          /phone|mobile/i.test(rawLine)
        ) {
          continue;
        }
        const parts = rawLine.includes('\t')
          ? rawLine.split('\t').map((p) => p.trim())
          : rawLine.includes('|')
            ? rawLine.split('|').map((p) => p.trim())
            : rawLine.includes(';')
              ? rawLine.split(';').map((p) => p.trim())
              : rawLine.split(',').map((p) => p.trim());

        let foundPhone = '';
        let phonePartIdx = -1;
        for (let i = 0; i < parts.length; i++) {
          const parsed = normalizePhoneNumber(parts[i] || '');
          if (parsed) {
            foundPhone = parsed;
            phonePartIdx = i;
            break;
          }
        }

        if (!foundPhone) {
          // Try extracting mobile number anywhere in free-form line
          const inlineMatch = rawLine.match(/(?:\+?88)?0?1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}/);
          if (inlineMatch) {
            foundPhone = normalizePhoneNumber(inlineMatch[0]) || '';
          }
        }

        if (!foundPhone) {
          skippedRows++;
          continue;
        }
        const phoneKey = normalizePhoneKey(foundPhone);
        if (seenPhones.has(phoneKey)) continue;
        seenPhones.add(phoneKey);

        const nonPhoneParts = parts.filter((_, idx) => idx !== phonePartIdx && _.length > 0);
        const name = nonPhoneParts[0]?.slice(0, 120) || foundPhone;
        const username = nonPhoneParts[1]?.slice(0, 80) || '-';
        const zoneOrNote = nonPhoneParts[2]?.slice(0, 120);

        candidates.push({
          name,
          username,
          phoneNumber: foundPhone,
          expiredDate: 'Left Customer',
          zone: zoneOrNote,
          source: 'paste',
        });
      }

      if (candidates.length === 0) {
        throw new Error(
          'Could not find any valid Bangladeshi mobile numbers (01XXXXXXXXX) in the pasted list.'
        );
      }
    }

    let dndSkipped = 0;
    const builtContacts: CampaignContact[] = candidates.map((c) => {
      const inDnd = isPhoneInDndList(c.phoneNumber, this.config.dndNumbers);
      if (inDnd) dndSkipped++;
      return {
        id: crypto.randomBytes(5).toString('hex'),
        name: c.name,
        username: c.username,
        phoneNumber: c.phoneNumber,
        expiredDate: c.expiredDate,
        ...(c.billAmount ? { billAmount: c.billAmount } : {}),
        ...(c.zone ? { zone: c.zone } : {}),
        ...(c.leftReason ? { leftReason: c.leftReason } : {}),
        source: c.source,
        status: inDnd ? ('skipped' as const) : ('pending' as const),
        ...(inDnd ? { outcomeTag: 'dnd' as const, lastResult: 'Auto-skipped (DND Blacklist)' } : {}),
        attempts: 0,
      };
    });

    const replaceExisting = params.replaceExisting !== false;
    const existingKeys = new Set(
      (replaceExisting ? [] : this.campaign.contacts).map((c) =>
        normalizePhoneKey(c.phoneNumber)
      )
    );
    const dedupedNew = builtContacts.filter(
      (c) => !existingKeys.has(normalizePhoneKey(c.phoneNumber))
    );
    const nextContacts = replaceExisting
      ? builtContacts
      : [...this.campaign.contacts, ...dedupedNew].slice(0, 5000);

    const switchToReview = params.switchToReviewMode !== false;
    const nextMode: CampaignMode = switchToReview
      ? 'left_exit_review'
      : this.campaign.campaignMode;
    const nextTemplate =
      switchToReview && this.campaign.campaignMode !== 'left_exit_review'
        ? CAMPAIGN_MODE_TEMPLATES.left_exit_review
        : this.campaign.reminderTemplate;

    this.campaign = saveCampaign(this.tenantUid, {
      ...this.campaign,
      status: 'idle',
      holdReason: null,
      campaignMode: nextMode,
      reminderTemplate: nextTemplate,
      uploadedSheetName:
        params.source === 'billing'
          ? 'ISP Billing — Left Customers'
          : 'Pasted Left Customer List',
      uploadedAt: new Date().toISOString(),
      currentContactId: null,
      contacts: nextContacts,
    });
    this.broadcastCampaignUpdate();
    this.log(
      'SYSTEM',
      'info',
      `Loaded ${dedupedNew.length} left customer(s) (${params.source}) for Exit Review & Telegram reporting${dndSkipped > 0 ? ` (${dndSkipped} DND skipped)` : ''}`
    );

    if (params.autoStart && nextContacts.some((c) => c.status === 'pending')) {
      this.startCampaign();
    }

    return {
      campaign: this.campaign,
      importedCount: dedupedNew.length,
      skippedRows,
      dndSkipped,
    };
  }

  async sendContactReviewToTelegram(
    contactId: string,
    durationSecOverride?: number
  ): Promise<{ sent: boolean; error?: string; contact: CampaignContact }> {
    const contact = this.campaign.contacts.find((c) => c.id === contactId);
    if (!contact) {
      throw new Error('Campaign contact not found.');
    }

    const zoneRule = contact.zone
      ? this.resolveZoneRoute(contact.zone, contact.zone)
      : undefined;
    const targetChatId =
      zoneRule?.telegramChatId?.trim() || this.config.telegramChatId?.trim() || '';

    if (
      !this.config.telegramEnabled ||
      !this.config.telegramBotToken?.trim() ||
      !targetChatId
    ) {
      const msg =
        'Telegram Bot Token / Chat ID not configured or Telegram alerts disabled.';
      this.updateContactRecord(contact.id, {
        telegramReviewSent: false,
        telegramReviewError: msg,
      });
      return {
        sent: false,
        error: msg,
        contact:
          this.campaign.contacts.find((c) => c.id === contact.id) || contact,
      };
    }

    const feedbackSummary =
      contact.reviewFeedback ||
      contact.lastResult ||
      (contact.leftReason
        ? `Customer left reason: ${contact.leftReason}`
        : 'Left customer completed exit review call.');

    try {
      await sendTelegramLeftCustomerReview({
        botToken: this.config.telegramBotToken.trim(),
        chatId: targetChatId,
        businessName: this.config.trainerProfile?.businessName,
        customerName: contact.name,
        username: contact.username,
        phoneNumber: contact.phoneNumber,
        zone: contact.zone,
        expiredDate: contact.expiredDate,
        leftReason: contact.leftReason,
        reviewScore: contact.reviewScore,
        reconnectInterest: contact.reconnectInterest,
        feedbackSummary,
        outcomeTag: contact.outcomeTag,
        durationSec: durationSecOverride ?? contact.durationSec,
      });
      this.updateContactRecord(contact.id, {
        telegramReviewSent: true,
        telegramReviewError: undefined,
      });
      this.log(
        'SYSTEM',
        'info',
        `Sent Left Customer Exit Review to Telegram for ${contact.name} (${contact.phoneNumber})`
      );
      return {
        sent: true,
        contact:
          this.campaign.contacts.find((c) => c.id === contact.id) || contact,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.updateContactRecord(contact.id, {
        telegramReviewSent: false,
        telegramReviewError: msg,
      });
      this.log(
        'SYSTEM',
        'error',
        `Failed sending Left Customer review to Telegram for ${contact.phoneNumber}: ${msg}`
      );
      return {
        sent: false,
        error: msg,
        contact:
          this.campaign.contacts.find((c) => c.id === contact.id) || contact,
      };
    }
  }

  async sendAllCompletedReviewsToTelegram(): Promise<{
    sentCount: number;
    failedCount: number;
    totalEligible: number;
  }> {
    const eligible = this.campaign.contacts.filter(
      (c) =>
        !c.telegramReviewSent &&
        (c.outcomeTag === 'left_review' ||
          Boolean(c.reviewFeedback) ||
          Boolean(c.leftReason) ||
          (c.status === 'completed' && this.campaign.campaignMode === 'left_exit_review'))
    );
    let sentCount = 0;
    let failedCount = 0;
    for (const contact of eligible) {
      const res = await this.sendContactReviewToTelegram(contact.id);
      if (res.sent) sentCount++;
      else failedCount++;
    }
    return {
      sentCount,
      failedCount,
      totalEligible: eligible.length,
    };
  }

  private maybeSendFallbackLeftReviewTelegram(
    contactId: string,
    durationSec: number
  ): void {
    if (
      this.campaign.campaignMode !== 'left_exit_review' ||
      this.activeOutboundReviewTelegramSent ||
      this.activeOutboundVoicemailCut ||
      this.activeOutboundDndRequested
    ) {
      return;
    }

    const callerLines = this.transcript
      .filter((t) => t.speaker === 'caller' && t.text.trim())
      .map((t) => t.text.trim());
    if (callerLines.length === 0) return;

    const contact = this.campaign.contacts.find((c) => c.id === contactId);
    if (!contact || contact.telegramReviewSent) return;

    const transcriptSummary = callerLines.join(' | ').slice(0, 320);
    const hasCustomOutcome =
      contact.outcomeTag &&
      contact.outcomeTag !== 'other' &&
      contact.outcomeTag !== 'voicemail_cut';

    this.updateContactRecord(contact.id, {
      ...(hasCustomOutcome ? {} : { outcomeTag: 'left_review' as const }),
      ...(contact.reviewFeedback ? {} : { reviewFeedback: transcriptSummary }),
      ...(contact.leftReason ? {} : { leftReason: transcriptSummary.slice(0, 120) }),
    });
    this.activeOutboundReviewTelegramSent = true;
    void this.sendContactReviewToTelegram(contact.id, durationSec).catch(() => {});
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
          text?: string;
          digit?: string;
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
        } else if (msg.type === 'test:text' && typeof msg.text === 'string') {
          if (
            this.activeCall &&
            this.geminiBridge instanceof LocalVoiceBridge &&
            (this.activeCall.mode !== 'browser-test' ||
              this.browserTestClient === ws)
          ) {
            await this.geminiBridge.handleUserText(msg.text);
          }
        } else if (msg.type === 'test:dtmf' && typeof msg.digit === 'string') {
          if (
            this.activeCall &&
            (this.activeCall.mode !== 'browser-test' ||
              this.browserTestClient === ws)
          ) {
            await this.handleActiveCallDtmf(msg.digit);
          }
        } else if (msg.type === 'test:stop') {
          if (this.activeCall?.mode === 'browser-test') {
            this.endCurrentCall('completed', 'Browser test session ended by user');
          }
        } else if (msg.type === 'test:transfer') {
          this.transferActiveCall(
            msg.targetExtension || this.config.transferExtension || '101'
          );
        } else if (msg.type === 'monitor:listen_start') {
          this.liveMonitors.add(ws);
          if (this.activeCall) {
            this.activeCall.humanMonitorCount = this.liveMonitors.size;
            this.broadcastCallUpdate();
          }
        } else if (msg.type === 'monitor:listen_stop') {
          this.liveMonitors.delete(ws);
          if (this.humanTakeoverClient === ws) {
            this.releaseBrowserHumanTakeover();
          } else if (this.activeCall) {
            this.activeCall.humanMonitorCount = this.liveMonitors.size;
            this.broadcastCallUpdate();
          }
        } else if (msg.type === 'monitor:takeover_start') {
          if (!this.activeCall) return;
          this.liveMonitors.add(ws);
          this.humanTakeoverClient = ws;
          this.activeCall.humanTakeover = true;
          this.activeCall.humanMonitorCount = this.liveMonitors.size;
          this.activeCall.aiSpeaking = false;
          this.rtpSession?.flushOutboundQueue();
          if (this.geminiBridge instanceof LocalVoiceBridge) {
            this.geminiBridge.interruptSpeaking();
          }
          this.appendTranscript(
            'system',
            'Human operator took over the live call from browser (AI muted).'
          );
          this.broadcastCallUpdate();
          this.log('SYSTEM', 'info', 'Browser human takeover active — AI muted.');
        } else if (msg.type === 'monitor:takeover_stop') {
          if (this.humanTakeoverClient === ws) {
            this.releaseBrowserHumanTakeover();
          }
        } else if (msg.type === 'monitor:audio' && msg.audio) {
          this.handleHumanTakeoverAudio(ws, msg.audio);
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
      const wasMonitor = this.liveMonitors.delete(ws);
      if (this.humanTakeoverClient === ws) {
        this.releaseBrowserHumanTakeover();
      } else if (wasMonitor && this.activeCall) {
        this.activeCall.humanMonitorCount = this.liveMonitors.size;
        this.broadcastCallUpdate();
      }
      if (
        this.browserTestClient === ws &&
        this.activeCall?.mode === 'browser-test'
      ) {
        this.endCurrentCall('completed', 'Browser test client disconnected');
      }
    });
  }

  private releaseBrowserHumanTakeover(): void {
    this.humanTakeoverClient = null;
    if (this.activeCall) {
      this.activeCall.humanTakeover = false;
      this.activeCall.humanMonitorCount = this.liveMonitors.size;
      this.appendTranscript(
        'system',
        'Human operator handed the live call back to AI.'
      );
      this.broadcastCallUpdate();
      this.log('SYSTEM', 'info', 'Human takeover released — AI resumed.');
    }
  }

  private handleHumanTakeoverAudio(ws: WebSocket, base64Pcm16k: string): void {
    if (
      !this.activeCall ||
      !this.activeCall.humanTakeover ||
      this.humanTakeoverClient !== ws
    ) {
      return;
    }
    const pcm16k = base64ToPcm16(base64Pcm16k);
    if (pcm16k.length === 0) return;

    this.lastCallerActivityAt = Date.now();
    this.callRecorder?.appendAiPcm24k(this.upsample16kTo24k(pcm16k));

    if (this.activeCall.mode === 'sip' && this.rtpSession) {
      this.rtpSession.enqueuePcm8k(this.downsample16kTo8k(pcm16k), 320);
    }
  }

  private broadcastMonitorAudio16k(
    pcm16k: Int16Array,
    source: 'caller' | 'agent'
  ): void {
    if (this.liveMonitors.size === 0 || pcm16k.length === 0) return;
    const payload = JSON.stringify({
      type: 'call:audio',
      payload: {
        audio16k: pcm16ToBase64(pcm16k),
        source,
      },
    });
    for (const client of this.liveMonitors) {
      if (client.readyState === 1) {
        client.send(payload);
      } else {
        this.liveMonitors.delete(client);
      }
    }
  }

  private downsample24kTo16k(pcm24k: Int16Array): Int16Array {
    const outLen = Math.floor((pcm24k.length * 2) / 3);
    if (outLen <= 0) return new Int16Array(0);
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcIdx = Math.min(pcm24k.length - 1, Math.floor((i * 3) / 2));
      out[i] = pcm24k[srcIdx];
    }
    return out;
  }

  private downsample16kTo8k(pcm16k: Int16Array): Int16Array {
    const outLen = Math.floor(pcm16k.length / 2);
    if (outLen <= 0) return new Int16Array(0);
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      out[i] = Math.round((pcm16k[i * 2] + pcm16k[i * 2 + 1]) / 2);
    }
    return out;
  }

  private upsample16kTo24k(pcm16k: Int16Array): Int16Array {
    const outLen = Math.floor((pcm16k.length * 3) / 2);
    if (outLen <= 0) return new Int16Array(0);
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = (i * 2) / 3;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = pcm16k[Math.min(pcm16k.length - 1, idx)];
      const s1 = pcm16k[Math.min(pcm16k.length - 1, idx + 1)];
      out[i] = Math.round(s0 + (s1 - s0) * frac);
    }
    return out;
  }

  private async handleActiveCallDtmf(digit: string): Promise<void> {
    if (!this.activeCall) return;
    const cleanDigit = String(digit || '').trim().slice(0, 1);
    if (!cleanDigit) return;

    this.activeCall.lastDtmfDigit = cleanDigit;
    this.broadcastCallUpdate();

    if (this.geminiBridge instanceof LocalVoiceBridge) {
      await this.geminiBridge.handleDtmfDigit(cleanDigit);
      return;
    }

    const ivr = this.config.ivrMenu;
    if (ivr?.enabled === false) return;
    const matchedOpt = (ivr?.options || []).find((o) => o.digit === cleanDigit);
    const optLabel = matchedOpt?.label || `Option ${cleanDigit}`;
    this.appendTranscript(
      'system',
      `[IVR DTMF] Caller pressed "${cleanDigit}" (${optLabel})`
    );
    this.log('SIP', 'info', `IVR DTMF pressed: ${cleanDigit} (${optLabel})`);

    if (matchedOpt) {
      const extMap: Record<string, string | undefined> = {
        transfer_sales: this.config.departmentExtensions?.sales,
        transfer_tech: this.config.departmentExtensions?.technical,
        transfer_billing: this.config.departmentExtensions?.billing,
        transfer_operator: this.config.transferExtension,
      };
      const transferTarget = extMap[matchedOpt.action];
      if (transferTarget !== undefined) {
        this.transferActiveCall(
          transferTarget || this.config.transferExtension || '101'
        );
        return;
      }

      if (this.geminiBridge instanceof GeminiLiveBridge) {
        this.geminiBridge.sendOperatorWhisper(
          `Caller pressed telephone IVR keypad button "${cleanDigit}" (${matchedOpt.label}, action=${matchedOpt.action}). Immediately handle this request now in warm Bengali (e.g., check bill/line status, troubleshoot internet, list packages, or send bKash info).`
        );
      }
    } else if (cleanDigit === '0') {
      this.transferActiveCall(this.config.transferExtension || '101');
    } else if (this.geminiBridge instanceof GeminiLiveBridge) {
      this.geminiBridge.sendOperatorWhisper(
        `Caller pressed keypad button "${cleanDigit}". Acknowledge politely in Bengali and ask how you can help.`
      );
    }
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
      this.startHoldAudioLoop();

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

      this.stopHoldAudioLoop();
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
      this.stopHoldAudioLoop();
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

  private startHoldAudioLoop(): void {
    this.stopHoldAudioLoop();
    if (this.config.ivrMenu?.holdMusicEnabled === false) return;
    if (!this.rtpSession) return;
    const playChime = () => {
      if (!this.bridgeDialing || !this.rtpSession) {
        this.stopHoldAudioLoop();
        return;
      }
      const chime = generateHoldChimePcm8k();
      this.rtpSession.enqueuePcm8k(chime);
    };
    playChime();
    this.holdMusicTimer = setInterval(playChime, 2600);
    this.holdMusicTimer.unref?.();
  }

  private stopHoldAudioLoop(): void {
    if (this.holdMusicTimer) {
      clearInterval(this.holdMusicTimer);
      this.holdMusicTimer = null;
    }
  }

  private cleanupBridgeResources(): void {
    this.bridgeDialing = false;
    this.stopHoldAudioLoop();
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
    const useDirectServer = this.shouldUseDirectServerBridge(keyPool);
    if (this.config.aiEngineMode === 'gemini_live' && keyPool.length === 0) {
      this.log(
        'SYSTEM',
        'warn',
        `No Gemini API keys available for incoming call from ${invite.callerNumber} — answering seamlessly via Direct Server Mode instead of rejecting.`
      );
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
      onDtmfDigit: (digit) => {
        if (this.activeCall?.callId === callId) {
          void this.handleActiveCallDtmf(digit);
        }
      },
      onSymmetricNatLatched: (newEndpoint) => {
        if (this.activeCall?.callId === callId) {
          this.activeCall.remoteRtpEndpoint = newEndpoint;
          this.broadcastCallUpdate();
        }
      },
      onDisconnectToneDetected: (reason) => {
        if (
          this.activeCall?.callId === callId &&
          this.activeCall.status !== 'transferring' &&
          this.activeCall.status !== 'bridged'
        ) {
          this.log('RTP', 'info', `${reason} — hanging up immediately`);
          this.sipClient.hangupCall(callId);
          this.endCurrentCall('completed', reason);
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
            oltName: panelMatch.oltName,
            onuMac: panelMatch.onuMac,
            ponPort: panelMatch.ponPort,
            onuDistance: panelMatch.onuDistance,
            onuUpdatedAt: panelMatch.onuUpdatedAt,
            uptime: panelMatch.uptime,
            lastLogout: panelMatch.lastLogout,
            ipAddress: panelMatch.ipAddress,
            zone: panelMatch.zone,
            routerBrand:
              panelMatch.routerVendor ||
              lookupMacVendor(panelMatch.activeMac || panelMatch.onuMac) ||
              undefined,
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
              matchedCustomerPonPort: callerProfile.ponPort,
              matchedCustomerOnuDistance: callerProfile.onuDistance,
              matchedCustomerOltName: callerProfile.oltName,
              matchedCustomerOnuMac: callerProfile.onuMac,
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
        activeEngine: useDirectServer ? 'direct_server' : 'gemini_live',
      };
      this.broadcastCallUpdate();
      this.appendTranscript(
        'system',
        callerProfile
          ? `Incoming SIP call answered (${useDirectServer ? 'Direct Server Mode' : 'Gemini Live'}) from ${invite.callerNumber} — Recognized customer: ${callerProfile.name} (${callerProfile.username}${callerProfile.billAmount ? `, ${callerProfile.billAmount}` : ''})`
          : `Incoming SIP call answered (${useDirectServer ? 'Direct Server Mode' : 'Gemini Live'}) from ${invite.callerNumber} (${invite.sdp.codec})`
      );

      const callerLabel = callerProfile
        ? `${callerProfile.name} (${invite.callerNumber})`
        : invite.callerNumber;

      const bridge = useDirectServer
        ? this.createLocalBridge(callId, 'sip')
        : this.createGeminiBridge(callId, 'sip', {
            callerLabel,
            callerProfile: callerProfile || undefined,
          });
      this.geminiBridge = bridge;
      this.startSilenceWatchdog(callId, 'sip', false);

      // Connect voice engine concurrently so 200 OK goes out immediately without INVITE retransmit/timeout races
      void bridge
        .connect(
          callerLabel,
          () => this.resolveTenantCredentials().keyPool,
          undefined,
          callerProfile || undefined
        )
        .catch(async (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          if (!useDirectServer && this.activeCall?.callId === callId) {
            const switched = await this.fallbackToDirectServer(callId, 'sip', msg, {
              callerLabel,
              callerProfile: callerProfile || undefined,
            });
            if (switched) return;
          } else {
            this.log('GEMINI', 'error', `Failed starting call AI session: ${msg}`);
          }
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

    const contact = contactId
      ? this.campaign.contacts.find((c) => c.id === contactId)
      : undefined;

    const outboundContext: OutboundCallContext | undefined = contact
      ? {
          campaignId: this.campaign.id,
          contactId: contact.id,
          campaignMode: this.campaign.campaignMode,
          name: contact.name,
          username: contact.username,
          phoneNumber: contact.phoneNumber,
          expiredDate: contact.expiredDate,
          remainingDays: contact.remainingDays ?? null,
          billAmount: contact.billAmount,
          zone: contact.zone,
          reminderTemplate: this.campaign.reminderTemplate,
        }
      : undefined;

    const { keyPool } = this.resolveTenantCredentials();
    const useDirectServer = this.shouldUseDirectServerBridge(keyPool);

    const callId = `test-${crypto.randomBytes(6).toString('hex')}`;
    this.browserTestClient = ws;
    this.transcript = [];
    this.activeCallComplaints = [];
    this.activeOutboundContactId = contact ? contact.id : null;
    this.activeOutboundOutcome = null;
    this.activeOutboundOutcomeTag = null;
    this.activeOutboundPromiseDate = null;
    this.activeOutboundCallbackDelayMin = null;
    this.activeOutboundDndRequested = false;
    this.activeOutboundVoicemailCut = false;
    this.activeOutboundLeftReason = null;
    this.activeOutboundReviewScore = null;
    this.activeOutboundReviewFeedback = null;
    this.activeOutboundReconnectInterest = null;
    this.activeOutboundReviewTelegramSent = false;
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
      activeEngine: useDirectServer ? 'direct_server' : 'gemini_live',
    };
    this.broadcastCallUpdate();
    this.appendTranscript(
      'system',
      contact
        ? `Browser billing preview (${useDirectServer ? 'Direct Server Mode' : 'Gemini Live'}) started for ${contact.name} (${contact.username}, expired ${contact.expiredDate})`
        : useDirectServer
          ? 'Browser test call started via Direct Server Engine (Zero Gemini API — trained rules, browser speech & keypad)'
          : 'Browser microphone test call started via Gemini Live API'
    );

    const callerLabel = contact
      ? `${contact.name} (${contact.phoneNumber})`
      : 'Browser Test Caller';

    try {
      const bridge = useDirectServer
        ? this.createLocalBridge(callId, 'browser-test')
        : this.createGeminiBridge(callId, 'browser-test', {
            callerLabel,
            outboundContext,
          });
      this.geminiBridge = bridge;
      await bridge.connect(
        callerLabel,
        () => this.resolveTenantCredentials().keyPool,
        outboundContext
      );
      if (outboundContext) {
        this.startOutboundBillingDurationGuard(callId, 'browser-test');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!useDirectServer && this.activeCall?.callId === callId) {
        const switched = await this.fallbackToDirectServer(
          callId,
          'browser-test',
          msg,
          { callerLabel, outboundContext }
        );
        if (switched) {
          if (outboundContext) {
            this.startOutboundBillingDurationGuard(callId, 'browser-test');
          }
          return;
        }
      }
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
      if (
        this.activeCall.aiSpeaking &&
        this.geminiBridge instanceof LocalVoiceBridge
      ) {
        this.geminiBridge.interruptSpeaking();
        this.activeCall.aiSpeaking = false;
        this.broadcastCallUpdate();
        this.sendToClient(ws, { type: 'test:interrupted' });
      }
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
    this.broadcastMonitorAudio16k(pcm16k, 'caller');
    if (this.activeCall.humanTakeover) {
      if (rmsEnergy > 450) {
        this.markCallerSpeaking();
        this.lastCallerActivityAt = Date.now();
      }
      return;
    }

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
        if (this.geminiBridge instanceof LocalVoiceBridge) {
          this.geminiBridge.interruptSpeaking();
        }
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
    mode: 'sip' | 'browser-test',
    failoverContext?: {
      callerLabel: string;
      outboundContext?: OutboundCallContext;
      callerProfile?: InboundCallerProfile;
    }
  ): GeminiLiveBridge {
    return new GeminiLiveBridge(
      this.config,
      this.createBridgeCallbacks(callId, mode, failoverContext)
    );
  }

  private createLocalBridge(
    callId: string,
    mode: 'sip' | 'browser-test'
  ): LocalVoiceBridge {
    return new LocalVoiceBridge(
      this.config,
      this.createBridgeCallbacks(callId, mode)
    );
  }

  private async fallbackToDirectServer(
    callId: string,
    mode: 'sip' | 'browser-test',
    reason: string,
    ctx: {
      callerLabel: string;
      outboundContext?: OutboundCallContext;
      callerProfile?: InboundCallerProfile;
    }
  ): Promise<boolean> {
    if (!this.activeCall || this.activeCall.callId !== callId) {
      return false;
    }
    this.log(
      'SYSTEM',
      'warn',
      `Gemini Live unavailable (${reason}) — auto-switching call to Direct Server Mode (Zero Gemini API)`
    );
    try {
      this.geminiBridge?.close();
    } catch {
      // ignore close errors during failover
    }
    const fallbackBridge = this.createLocalBridge(callId, mode);
    this.geminiBridge = fallbackBridge;
    this.activeCall.activeEngine = 'direct_server';
    this.broadcastCallUpdate();
    this.appendTranscript(
      'system',
      'Gemini Live unavailable — switched live call to Direct Server Engine (Trained Rules + DTMF).'
    );
    try {
      await fallbackBridge.connect(
        ctx.callerLabel,
        undefined,
        ctx.outboundContext,
        ctx.callerProfile
      );
      return true;
    } catch (fbErr) {
      const fbMsg = fbErr instanceof Error ? fbErr.message : String(fbErr);
      this.log('SYSTEM', 'error', `Direct Server fallback failed: ${fbMsg}`);
      return false;
    }
  }

  private createBridgeCallbacks(
    callId: string,
    mode: 'sip' | 'browser-test',
    failoverContext?: {
      callerLabel: string;
      outboundContext?: OutboundCallContext;
      callerProfile?: InboundCallerProfile;
    }
  ): GeminiLiveBridgeCallbacks {
    return {
      onAudioOutput24kBase64: (base64Pcm24k) => {
        if (!this.activeCall || this.activeCall.callId !== callId) return;
        if (this.activeCall.humanTakeover) return;
        this.markAiSpeaking();

        const pcm24k = base64ToPcm16(base64Pcm24k);
        this.callRecorder?.appendAiPcm24k(pcm24k);
        if (this.liveMonitors.size > 0) {
          this.broadcastMonitorAudio16k(this.downsample24kTo16k(pcm24k), 'agent');
        }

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
          completionOtp: String(crypto.randomInt(1000, 9999)),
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
        const formatted = `${tag}: ${details.note}${details.promiseDate ? ` (Promise: ${details.promiseDate})` : ''}${details.leftReason ? ` (Reason: ${details.leftReason})` : ''}${details.reviewScore ? ` (${details.reviewScore}/5)` : ''}`;
        this.activeOutboundOutcome = formatted;
        this.activeOutboundOutcomeTag = tag;
        this.activeOutboundPromiseDate = details.promiseDate || null;
        this.activeOutboundCallbackDelayMin = details.callbackDelayMinutes || null;
        this.activeOutboundDndRequested = Boolean(details.doNotCall || tag === 'dnd');
        if (details.leftReason) this.activeOutboundLeftReason = details.leftReason;
        if (typeof details.reviewScore === 'number') {
          this.activeOutboundReviewScore = details.reviewScore;
        }
        if (details.reviewFeedback) {
          this.activeOutboundReviewFeedback = details.reviewFeedback;
        }
        if (details.reconnectInterest) {
          this.activeOutboundReconnectInterest = details.reconnectInterest;
        }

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
              ...(details.leftReason ? { leftReason: details.leftReason } : {}),
              ...(typeof details.reviewScore === 'number'
                ? { reviewScore: details.reviewScore }
                : {}),
              ...(details.reviewFeedback || details.note
                ? { reviewFeedback: details.reviewFeedback || details.note }
                : {}),
              ...(details.reconnectInterest
                ? { reconnectInterest: details.reconnectInterest }
                : {}),
              lastResult: formatted,
            });

            const shouldSendReviewTelegram =
              !this.activeOutboundDndRequested &&
              (this.campaign.campaignMode === 'left_exit_review' ||
                tag === 'left_review' ||
                Boolean(details.leftReason) ||
                typeof details.reviewScore === 'number' ||
                Boolean(details.reviewFeedback));
            if (shouldSendReviewTelegram) {
              this.activeOutboundReviewTelegramSent = true;
              const liveDurationSec = Math.max(
                1,
                Math.round(
                  (Date.now() - new Date(this.activeCall.startedAt).getTime()) /
                    1000
                )
              );
              void this.sendContactReviewToTelegram(contact.id, liveDurationSec)
                .then((res) => {
                  if (this.activeCall?.callId === callId) {
                    this.appendTranscript(
                      'system',
                      res.sent
                        ? `Left Customer exit review sent to Telegram (${contact.name})`
                        : `Left Customer Telegram review not sent: ${res.error || 'disabled'}`
                    );
                  }
                })
                .catch(() => {});
            }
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
            if (m.ponPort) {
              this.activeCall.matchedCustomerPonPort = m.ponPort;
            }
            if (m.onuDistance) {
              this.activeCall.matchedCustomerOnuDistance = m.onuDistance;
            }
            if (m.oltName) {
              this.activeCall.matchedCustomerOltName = m.oltName;
            }
            if (m.onuMac) {
              this.activeCall.matchedCustomerOnuMac = m.onuMac;
            }
            this.broadcastCallUpdate();
          }
          this.appendTranscript(
            'system',
            result.found
              ? `Live billing lookup "${query}": ${result.matches[0].name} (${result.matches[0].username}, status: ${result.matches[0].status}${result.matches[0].onlineStatus ? `, user: ${result.matches[0].onlineStatus}` : ''}${result.matches[0].onuStatus ? `, ONU: ${result.matches[0].onuStatus}` : ''}${result.matches[0].onuPower ? ` ${result.matches[0].onuPower}` : ''}${result.matches[0].ponPort ? `, PON: ${result.matches[0].ponPort}` : ''}, due/bill: ${result.matches[0].dueAmount || result.matches[0].billAmount || '-'}, exp: ${result.matches[0].expiredDate})`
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
            `Live ONU/Line check (${res.username || query}): User=${res.onlineStatus.toUpperCase()}, ONU=${res.onuStatus.toUpperCase()}${res.onuPower ? ` (${res.onuPower})` : ''}${res.ponPort ? `, PON=${res.ponPort}` : ''}${res.onuDistance ? `, Dist=${res.onuDistance}` : ''}${res.uptime ? `, Uptime=${res.uptime}` : ''}`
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
        if (
          failoverContext &&
          this.activeCall?.callId === callId &&
          this.geminiBridge instanceof GeminiLiveBridge
        ) {
          void this.fallbackToDirectServer(
            callId,
            mode,
            message,
            failoverContext
          ).then((switched) => {
            if (!switched && mode === 'browser-test' && this.browserTestClient) {
              this.sendToClient(this.browserTestClient, {
                type: 'test:error',
                payload: { message },
              });
            }
          });
          return;
        }
        if (mode === 'browser-test' && this.browserTestClient) {
          this.sendToClient(this.browserTestClient, {
            type: 'test:error',
            payload: { message },
          });
        }
      },
      onLog: (level, message) => this.log('GEMINI', level, message),
    };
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

    // Standalone ISP Billing Cycle Scheduler (expiry check + auto invoice generation + grace suspension)
    void this.billingEngine.runCycleSchedulerTick().catch(() => {});

    // Periodic POP Router & OLT Live NetWatch Monitor (every 2 minutes, Telegram alerts only, never outage notice)
    if (
      !this.netwatchCheckInFlight &&
      Date.now() - this.lastNetwatchCheckMs >= 120_000
    ) {
      this.lastNetwatchCheckMs = Date.now();
      void this.runNetwatchCheck(false).catch(() => {});
    }

    // Scheduled MikroTik PPPoE Auto-Import & Router Edit Sync
    const mkCfg = this.config.mikrotik;
    if (
      mkCfg?.enabled &&
      mkCfg?.autoImportEnabled &&
      mkCfg.host &&
      mkCfg.username &&
      mkCfg.password &&
      !this.mikrotikAutoImportInFlight
    ) {
      const intervalMin = Math.max(
        5,
        Math.min(1440, Number(mkCfg.autoImportIntervalMinutes) || 15)
      );
      const lastMkMs = mkCfg.lastAutoImportAt
        ? Date.parse(mkCfg.lastAutoImportAt)
        : 0;
      const refMkMs = Math.max(
        Number.isFinite(lastMkMs) ? lastMkMs : 0,
        this.lastMikrotikAutoImportMs
      );
      if (!refMkMs || Date.now() - refMkMs >= intervalMin * 60_000) {
        this.lastMikrotikAutoImportMs = Date.now();
        this.mikrotikAutoImportInFlight = true;
        void this.runMikrotikAutoImport()
          .catch((err) => {
            this.log(
              'SYSTEM',
              'warn',
              `Scheduled MikroTik PPPoE auto-import failed: ${err instanceof Error ? err.message : String(err)}`
            );
          })
          .finally(() => {
            this.mikrotikAutoImportInFlight = false;
          });
      }
    }

    // Automatic scheduled callback execution (even when campaign itself is idle/completed)
    if (
      this.config.autoCallbackEnabled !== false &&
      !this.autoCallbackInFlight &&
      !this.campaignLoopRunning &&
      !this.activeCall &&
      !this.activeOutboundCallId &&
      (this.campaign.status === 'idle' || this.campaign.status === 'completed') &&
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

        let sipSnap = this.sipClient.getStatusSnapshot();
        if (sipSnap.sipState === 'registering') {
          for (let waitIdx = 0; waitIdx < 6 && this.campaign.status === 'running'; waitIdx++) {
            await this.sleepCampaignDelay(2);
            sipSnap = this.sipClient.getStatusSnapshot();
            if (sipSnap.sipState === 'registered' || sipSnap.sipState !== 'registering') {
              break;
            }
          }
        }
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
      onDtmfDigit: (digit) => {
        if (this.activeCall?.callId === callId) {
          void this.handleActiveCallDtmf(digit);
        }
      },
      onSymmetricNatLatched: (newEndpoint) => {
        if (this.activeCall?.callId === callId) {
          this.activeCall.remoteRtpEndpoint = newEndpoint;
          this.broadcastCallUpdate();
        }
      },
      onDisconnectToneDetected: (reason) => {
        if (
          this.activeCall?.callId === callId &&
          this.activeCall.status !== 'transferring' &&
          this.activeCall.status !== 'bridged'
        ) {
          this.log('RTP', 'info', `${reason} — hanging up immediately`);
          this.sipClient.hangupCall(callId);
          this.endCurrentCall('completed', reason);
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

      const { keyPool } = this.resolveTenantCredentials();
      const useDirectServer = this.shouldUseDirectServerBridge(keyPool);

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
        activeEngine: useDirectServer ? 'direct_server' : 'gemini_live',
      };
      if (persistToCampaign) {
        this.updateContactRecord(contact.id, { status: 'answered' });
      }
      this.broadcastCallUpdate();
      this.appendTranscript(
        'system',
        opts?.isFollowUp
          ? `Support follow-up call answered (${useDirectServer ? 'Direct Server Mode' : 'Gemini Live'}) by ${contact.name} (${contact.phoneNumber})`
          : `Outbound campaign call answered (${useDirectServer ? 'Direct Server Mode' : 'Gemini Live'}) by ${contact.name} (${contact.phoneNumber})`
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
        zone: contact.zone,
        reminderTemplate: opts?.manualTopic
          ? opts.manualTopic
          : opts?.isFollowUp
            ? 'Warmly follow up on the customer’s recent support issue, ask if their internet is running smoothly now, record outcome (resolved or complaint), and say a polite brief goodbye.'
            : this.campaign.reminderTemplate,
      };

      const outboundCallerLabel = `${contact.name} (${contact.phoneNumber})`;
      const bridge = useDirectServer
        ? this.createLocalBridge(callId, 'sip')
        : this.createGeminiBridge(callId, 'sip', {
            callerLabel: outboundCallerLabel,
            outboundContext,
          });
      this.geminiBridge = bridge;
      try {
        await bridge.connect(
          outboundCallerLabel,
          () => this.resolveTenantCredentials().keyPool,
          outboundContext
        );
      } catch (err) {
        if (!useDirectServer && this.activeCall?.callId === callId) {
          const msg = err instanceof Error ? err.message : String(err);
          const switched = await this.fallbackToDirectServer(callId, 'sip', msg, {
            callerLabel: outboundCallerLabel,
            outboundContext,
          });
          if (!switched) {
            throw err;
          }
        } else {
          throw err;
        }
      }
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
            outcomeTag:
              this.activeOutboundOutcomeTag ||
              (this.campaign.campaignMode === 'left_exit_review' &&
              this.transcript.some((t) => t.speaker === 'caller')
                ? 'left_review'
                : 'other'),
            ...(this.activeOutboundPromiseDate
              ? { promiseDate: this.activeOutboundPromiseDate }
              : {}),
            ...(this.activeOutboundLeftReason
              ? { leftReason: this.activeOutboundLeftReason }
              : {}),
            ...(this.activeOutboundReviewScore !== null
              ? { reviewScore: this.activeOutboundReviewScore }
              : {}),
            ...(this.activeOutboundReviewFeedback
              ? { reviewFeedback: this.activeOutboundReviewFeedback }
              : {}),
            ...(this.activeOutboundReconnectInterest
              ? { reconnectInterest: this.activeOutboundReconnectInterest }
              : {}),
            nextRetryAt: null,
            durationSec: callResult.durationSec,
            lastResult: this.activeOutboundOutcome || 'Call completed',
            ...(callResult.hasRecording && callResult.recordingId
              ? { lastCallId: callResult.recordingId, hasRecording: true }
              : {}),
          });
          this.maybeSendFallbackLeftReviewTelegram(
            contact.id,
            callResult.durationSec
          );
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
      this.activeOutboundLeftReason = null;
      this.activeOutboundReviewScore = null;
      this.activeOutboundReviewFeedback = null;
      this.activeOutboundReconnectInterest = null;
      this.activeOutboundReviewTelegramSent = false;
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
    this.humanTakeoverClient = null;
    this.liveMonitors.clear();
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
      finished.mode === 'browser-test' &&
      this.activeOutboundContactId &&
      this.campaign.campaignMode === 'left_exit_review'
    ) {
      const previewContactId = this.activeOutboundContactId;
      this.maybeSendFallbackLeftReviewTelegram(previewContactId, durationSec);
      this.activeOutboundContactId = null;
      this.activeOutboundOutcome = null;
      this.activeOutboundOutcomeTag = null;
      this.activeOutboundLeftReason = null;
      this.activeOutboundReviewScore = null;
      this.activeOutboundReviewFeedback = null;
      this.activeOutboundReconnectInterest = null;
      this.activeOutboundReviewTelegramSent = false;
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

    // Post-Call CSAT Rating Prompt (if enabled and no ticket CSAT will be sent for this call)
    const canPostCallCsat =
      this.config.messaging?.csatOnCallEndEnabled !== false &&
      finished.mode === 'sip' &&
      !skipAutoMsg &&
      durationSec >= 12 &&
      complaintsSnapshot.length === 0 &&
      (this.whatsappSession.isConnected() ||
        Boolean(this.config.messaging?.whatsappWebhookUrl?.trim()));
    if (canPostCallCsat && rawTargetPhone) {
      const callRecordId = historyRecord.id;
      const custName = finished.matchedCustomerName;
      const custUsername = finished.matchedCustomerUsername;
      const csatTimer = setTimeout(() => {
        const biz = this.config.trainerProfile.businessName?.trim() || 'ISP Support';
        const promptText = `আসসালামু আলাইকুম${custName ? ` ${custName}` : ''}, আমাদের কাস্টমার কেয়ার কলে কথা বলার জন্য ধন্যবাদ!\nআজকের কল সার্ভিস কেমন ছিল? ১ থেকে ৫ লিখে রেটিং দিন (৫ = চমৎকার, ১ = অসন্তুষ্ট)। — ${biz}`;
        void this.sendCustomerMessage({
          channel: 'whatsapp',
          phoneNumber: rawTargetPhone,
          customerName: custName,
          username: custUsername,
          text: promptText,
          callId: finished.callId,
        })
          .then((sentLog) => {
            if (sentLog.status === 'sent') {
              const nowIso = new Date().toISOString();
              this.callHistory = saveCallHistoryList(
                this.tenantUid,
                this.callHistory.map((c) =>
                  c.id === callRecordId ? { ...c, csatPromptSentAt: nowIso } : c
                )
              );
              this.broadcast({ type: 'snapshot', payload: this.getSnapshot() });
            }
          })
          .catch(() => {});
      }, 30_000);
      csatTimer.unref?.();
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
        completionOtp: String(crypto.randomInt(1000, 9999)),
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
    if (mode !== 'sip') {
      return;
    }

    const silenceCheckEnabled =
      this.config.tokenSaverEnabled !== false &&
      Boolean(this.config.silenceHangupSec && this.config.silenceHangupSec > 0);
    const baseSec = Math.max(8, Number(this.config.silenceHangupSec || 25));
    const limitSec = isOutbound ? Math.min(baseSec, 22) : baseSec;
    const limitMs = limitSec * 1000;
    const rtpLossHangupMs = 3500; // 3.5s of zero inbound RTP packets after media started -> remote hung up

    this.silenceWatchdogTimer = setInterval(() => {
      if (
        !this.activeCall ||
        this.activeCall.callId !== callId ||
        this.activeCall.status === 'transferring' ||
        this.activeCall.status === 'bridged' ||
        this.activeCall.humanTakeover
      ) {
        this.clearSilenceWatchdog();
        return;
      }

      // 1. Instant Remote RTP Media-Loss Disconnect (catches NAT-dropped/delayed SIP BYE immediately)
      if (this.rtpSession) {
        const stats = this.rtpSession.getRtpMediaStats();
        if (
          !stats.remoteOnHold &&
          stats.rxPackets >= 15 &&
          stats.msSinceLastRx !== null &&
          stats.msSinceLastRx >= rtpLossHangupMs
        ) {
          this.clearSilenceWatchdog();
          this.log(
            'RTP',
            'info',
            `Inbound RTP stream stopped for ${(stats.msSinceLastRx / 1000).toFixed(1)}s (rx=${stats.rxPackets}) — caller hung up, disconnecting immediately`
          );
          this.sipClient.hangupCall(callId);
          this.endCurrentCall(
            'completed',
            'Caller hung up (inbound RTP media stream stopped)'
          );
          return;
        }
      }

      if (!silenceCheckEnabled) return;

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
    }, 500);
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

  // ==========================================
  // POP Router / OLT Live NetWatch Monitor
  // ==========================================
  private collectNetwatchTargets(): Array<{
    id: string;
    name: string;
    zone: string;
    host: string;
    port: number;
    kind: 'mikrotik' | 'olt';
  }> {
    const targets: Array<{
      id: string;
      name: string;
      zone: string;
      host: string;
      port: number;
      kind: 'mikrotik' | 'olt';
    }> = [];

    const parseHostPort = (rawUrlOrHost: string, defaultPort: number) => {
      const clean = String(rawUrlOrHost || '').trim();
      if (!clean) return null;
      try {
        const withProto = /^https?:\/\//i.test(clean) ? clean : `http://${clean}`;
        const u = new URL(withProto);
        if (!u.hostname) return null;
        const port = u.port
          ? Number(u.port)
          : withProto.startsWith('https://')
            ? 443
            : defaultPort;
        return { host: u.hostname, port: Number.isFinite(port) && port > 0 ? port : defaultPort };
      } catch {
        return null;
      }
    };

    if (this.config.mikrotik?.enabled && this.config.mikrotik.host) {
      const parsed = parseHostPort(this.config.mikrotik.host, 8728);
      if (parsed) {
        targets.push({
          id: 'primary-mikrotik',
          name: 'Primary MikroTik',
          zone: 'Primary POP',
          host: parsed.host,
          port: parsed.port,
          kind: 'mikrotik',
        });
      }
    }

    for (const r of this.config.mikrotikRouters || []) {
      if (!r.enabled || !r.host) continue;
      const parsed = parseHostPort(r.host, 8728);
      if (!parsed) continue;
      targets.push({
        id: `mk-${r.id}`,
        name: r.name || 'POP Router',
        zone: r.zone || 'General',
        host: parsed.host,
        port: parsed.port,
        kind: 'mikrotik',
      });
    }

    if (this.config.olt?.enabled && this.config.olt.apiUrl) {
      const parsed = parseHostPort(this.config.olt.apiUrl, 80);
      if (parsed) {
        targets.push({
          id: 'primary-olt',
          name: `OLT (${(this.config.olt.vendor || 'OLT').toUpperCase()})`,
          zone: 'OLT Core',
          host: parsed.host,
          port: parsed.port,
          kind: 'olt',
        });
      }
    }

    return targets;
  }

  private probeTcpEndpoint(
    host: string,
    port: number,
    timeoutMs = 3500
  ): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
    return new Promise((resolve) => {
      const started = Date.now();
      let settled = false;
      const finish = (res: { ok: boolean; latencyMs?: number; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      const socket = net.createConnection({ host, port });
      socket.setTimeout(timeoutMs);

      socket.once('connect', () => {
        const latencyMs = Math.max(1, Date.now() - started);
        socket.destroy();
        finish({ ok: true, latencyMs });
      });
      socket.once('timeout', () => {
        socket.destroy();
        finish({ ok: false, error: `TCP timeout after ${timeoutMs}ms` });
      });
      socket.once('error', (err) => {
        socket.destroy();
        finish({ ok: false, error: err?.message || 'TCP connection error' });
      });
    });
  }

  getNetwatchStatuses(): NetWatchTargetStatus[] {
    const targets = this.collectNetwatchTargets();
    const activeIds = new Set(targets.map((t) => t.id));
    for (const key of Array.from(this.netwatchStatuses.keys())) {
      if (!activeIds.has(key)) this.netwatchStatuses.delete(key);
    }
    return targets.map((t) => {
      const existing = this.netwatchStatuses.get(t.id);
      if (existing) {
        return { ...existing, name: t.name, zone: t.zone, host: t.host, port: t.port };
      }
      return {
        id: t.id,
        name: t.name,
        zone: t.zone,
        host: t.host,
        port: t.port,
        kind: t.kind,
        status: 'unknown',
        lastCheckedAt: '',
      };
    });
  }

  async runNetwatchCheck(force = false): Promise<NetWatchTargetStatus[]> {
    const targets = this.collectNetwatchTargets();
    if (targets.length === 0) return [];
    if (this.netwatchCheckInFlight && !force) {
      return this.getNetwatchStatuses();
    }
    this.netwatchCheckInFlight = true;
    try {
      const nowIso = new Date().toISOString();
      const results = await Promise.all(
        targets.map(async (t) => {
          const prev = this.netwatchStatuses.get(t.id);
          const probe = await this.probeTcpEndpoint(t.host, t.port, 3500);
          const nextStatus: 'online' | 'offline' = probe.ok ? 'online' : 'offline';
          const transitioned =
            prev &&
            prev.status !== 'unknown' &&
            prev.status !== nextStatus;
          const record: NetWatchTargetStatus = {
            id: t.id,
            name: t.name,
            zone: t.zone,
            host: t.host,
            port: t.port,
            kind: t.kind,
            status: nextStatus,
            ...(probe.latencyMs !== undefined ? { latencyMs: probe.latencyMs } : {}),
            lastCheckedAt: nowIso,
            lastTransitionAt: transitioned ? nowIso : prev?.lastTransitionAt,
            ...(probe.error ? { lastError: probe.error } : {}),
          };
          this.netwatchStatuses.set(t.id, record);

          if (transitioned) {
            this.log(
              'SYSTEM',
              nextStatus === 'offline' ? 'warn' : 'info',
              `[NetWatch] ${t.name} (${t.host}:${t.port}) transitioned ${prev.status} -> ${nextStatus}`
            );
            if (
              this.config.telegramEnabled &&
              this.config.telegramBotToken &&
              this.config.telegramChatId
            ) {
              void sendTelegramNetwatchAlert({
                botToken: this.config.telegramBotToken,
                chatId: this.config.telegramChatId,
                businessName: this.config.trainerProfile?.businessName,
                targetName: t.name,
                zone: t.zone,
                kind: t.kind,
                host: t.host,
                port: t.port,
                status: nextStatus,
                latencyMs: probe.latencyMs,
                error: probe.error,
              }).catch(() => {});
            }
          }
          return record;
        })
      );
      return results;
    } finally {
      this.netwatchCheckInFlight = false;
    }
  }

  // ==========================================
  // AI Churn Risk & Exit Review Win-Back Analytics
  // ==========================================
  getRetentionAndExitAnalytics(zoneFilter?: string): ExitReviewAnalyticsPayload {
    const subs = this.billingEngine
      .listSubscribers({ resellerZone: zoneFilter })
      .filter((s) => s.status !== 'left');

    const panelByUser = new Map<string, SmartIspCustomerRecord>();
    for (const c of this.smartIspCustomers) {
      if (c.username) panelByUser.set(c.username.trim().toLowerCase(), c);
    }

    const thirtyDaysAgoMs = Date.now() - 30 * 24 * 3600 * 1000;
    const recentTickets = this.tickets.filter(
      (t) => Date.parse(t.createdAt) >= thirtyDaysAgoMs
    );

    const churnRisks: ChurnRiskSubscriberItem[] = [];
    for (const sub of subs) {
      let score = 0;
      const reasons: string[] = [];
      const userLower = sub.username.trim().toLowerCase();
      const phoneKey = normalizePhoneKey(sub.phoneNumber);
      const panel = panelByUser.get(userLower);

      const ticketCount = recentTickets.filter((t) => {
        const tPhone = normalizePhoneKey(t.phoneNumber || t.callerNumber);
        const nameLower = (t.customerName || '').toLowerCase();
        return (
          (phoneKey.length >= 8 && tPhone === phoneKey) ||
          (nameLower && nameLower.includes(sub.name.toLowerCase())) ||
          t.summary.toLowerCase().includes(userLower)
        );
      }).length;

      if (ticketCount >= 2) {
        score += Math.min(50, ticketCount * 20);
        reasons.push(`${ticketCount} support tickets in 30d`);
      } else if (ticketCount === 1) {
        score += 18;
        reasons.push('1 recent complaint');
      }

      const rxDbm = parseOnuDbmValue(panel?.onuPower);
      if (typeof rxDbm === 'number' && rxDbm <= -25) {
        score += 30;
        reasons.push(`Weak optical signal (${panel?.onuPower || rxDbm + ' dBm'})`);
      } else if (panel?.onuStatus === 'los' || panel?.onuStatus === 'offline') {
        score += 22;
        reasons.push(`ONU ${panel.onuStatus.toUpperCase()}`);
      }

      if (sub.status === 'expired') {
        score += 28;
        reasons.push('Subscription expired');
      } else if (sub.status === 'suspended') {
        score += 25;
        reasons.push('Suspended / Past due');
      }
      if ((sub.dueAmount || 0) > Math.max(0, sub.monthlyFee || 0)) {
        score += 20;
        reasons.push(`High due balance (৳${sub.dueAmount})`);
      }

      if (sub.onlineStatus === 'offline' || panel?.onlineStatus === 'offline') {
        score += 15;
        reasons.push('PPPoE currently offline');
      }

      if (score >= 25) {
        churnRisks.push({
          subscriberId: sub.id,
          name: sub.name,
          username: sub.username,
          phoneNumber: sub.phoneNumber,
          zone: sub.zone || 'General',
          packageName: sub.packageName,
          monthlyFee: sub.monthlyFee,
          dueAmount: sub.dueAmount || 0,
          riskScore: Math.min(100, score),
          riskLevel: score >= 50 ? 'high' : 'medium',
          reasons,
          ticketCount,
          ...(panel?.onuPower ? { onuPower: panel.onuPower } : {}),
          onlineStatus: sub.onlineStatus || panel?.onlineStatus,
        });
      }
    }

    churnRisks.sort((a, b) => b.riskScore - a.riskScore);

    const reviewedContacts = this.campaign.contacts.filter((c) => {
      if (
        zoneFilter &&
        !(c.zone || '').toLowerCase().includes(zoneFilter.trim().toLowerCase())
      ) {
        return false;
      }
      return Boolean(
        c.leftReason ||
          c.reviewScore !== undefined ||
          c.reconnectInterest ||
          c.outcomeTag === 'left_review'
      );
    });

    const reasonCounts = new Map<string, number>();
    let scoreSum = 0;
    let scoreCount = 0;
    let reconnectInterestedCount = 0;

    for (const c of reviewedContacts) {
      const r = String(c.leftReason || 'Other / Feedback').trim() || 'Other / Feedback';
      reasonCounts.set(r, (reasonCounts.get(r) || 0) + 1);
      if (typeof c.reviewScore === 'number' && c.reviewScore >= 1 && c.reviewScore <= 5) {
        scoreSum += c.reviewScore;
        scoreCount++;
      }
      if (c.reconnectInterest === 'yes' || c.reconnectInterest === 'maybe') {
        reconnectInterestedCount++;
      }
    }

    const totalLeftReviewed = reviewedContacts.length;
    const reasonBreakdown: ExitReviewReasonBucket[] = Array.from(reasonCounts.entries())
      .map(([reason, count]) => ({
        reason,
        count,
        percent: totalLeftReviewed > 0 ? Math.round((count / totalLeftReviewed) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    const winbackCandidates = reviewedContacts
      .filter((c) => c.reconnectInterest === 'yes' || c.reconnectInterest === 'maybe')
      .slice(0, 30)
      .map((c) => ({
        id: c.id,
        name: c.name,
        username: c.username,
        phoneNumber: c.phoneNumber,
        zone: c.zone,
        leftReason: c.leftReason,
        reviewScore: c.reviewScore,
        reconnectInterest: c.reconnectInterest,
        reviewFeedback: c.reviewFeedback,
        lastCalledAt: c.lastCalledAt,
      }));

    return {
      churnRisks: churnRisks.slice(0, 40),
      totalLeftReviewed,
      avgReviewScore:
        scoreCount > 0 ? Math.round((scoreSum / scoreCount) * 10) / 10 : null,
      reconnectInterestedCount,
      reasonBreakdown,
      winbackCandidates,
      generatedAt: new Date().toISOString(),
    };
  }

  // ==========================================
  // Unified 3-Step Quick Setup (SIP + Billing Portal + Telegram)
  // ==========================================
  async applyQuickSetup(input: {
    sip?: {
      sipDomain?: string;
      sipPort?: number;
      sipUsername?: string;
      sipAuthUser?: string;
      sipPassword?: string;
      sipTransport?: 'UDP' | 'TCP';
      publicIp?: string;
      transferExtension?: string;
    };
    smartIsp?: Partial<SmartIspConfig>;
    telegram?: {
      telegramEnabled?: boolean;
      telegramBotToken?: string;
      telegramChatId?: string;
      dailySummaryTelegramEnabled?: boolean;
    };
  }): Promise<{
    config: PublicAgentConfig;
    smartIspSummary: SmartIspSyncSummary;
  }> {
    const sipIn = input.sip || {};
    const tgIn = input.telegram || {};
    const hasSipCreds = Boolean(
      (sipIn.sipDomain ?? this.config.sipDomain)?.trim() &&
        (sipIn.sipUsername ?? this.config.sipUsername)?.trim()
    );
    const hasPanelUrl = Boolean(
      (input.smartIsp?.panelUrl ?? this.config.smartIsp.panelUrl)?.trim()
    );

    const nextSmartIsp = sanitizeSmartIspConfig(
      {
        ...(input.smartIsp || {}),
        ...(hasPanelUrl ? { enabled: input.smartIsp?.enabled ?? true } : {}),
        liveLookupOnCall: true,
        autoRemindEnabled: true,
        autoRemindAutoStart: true,
      },
      this.config.smartIsp
    );

    if (
      this.config.smartIsp.panelUrl !== nextSmartIsp.panelUrl ||
      this.config.smartIsp.username !== nextSmartIsp.username ||
      this.config.smartIsp.password !== nextSmartIsp.password
    ) {
      clearSmartIspSession(this.tenantUid);
    }

    const updatedConfig = await this.updateConfig({
      ...(sipIn.sipDomain !== undefined ? { sipDomain: sipIn.sipDomain } : {}),
      ...(sipIn.sipPort !== undefined ? { sipPort: Number(sipIn.sipPort) || 5060 } : {}),
      ...(sipIn.sipUsername !== undefined ? { sipUsername: sipIn.sipUsername } : {}),
      ...(sipIn.sipAuthUser !== undefined ? { sipAuthUser: sipIn.sipAuthUser } : {}),
      ...(sipIn.sipPassword && sipIn.sipPassword.trim()
        ? { sipPassword: sipIn.sipPassword.trim() }
        : {}),
      ...(sipIn.sipTransport === 'UDP' || sipIn.sipTransport === 'TCP'
        ? { sipTransport: sipIn.sipTransport }
        : {}),
      ...(sipIn.publicIp !== undefined ? { publicIp: sipIn.publicIp } : {}),
      ...(sipIn.transferExtension !== undefined
        ? { transferExtension: sipIn.transferExtension }
        : {}),
      autoRegister: hasSipCreds ? true : this.config.autoRegister,
      receiveIncomingCalls: true,
      autoCallbackEnabled: true,
      tokenSaverEnabled: true,
      voicemailAutoCut: true,
      smartIsp: nextSmartIsp,
      messaging: {
        ...this.config.messaging,
        whatsappAutoAfterCall: true,
        whatsappAiBotEnabled: true,
        reminderFunnelEnabled: true,
      },
      outageDetector: {
        ...this.config.outageDetector,
        enabled: false,
        autoEnableOutageNotice: false,
        autoBroadcastWhatsApp: false,
      },
      ...(tgIn.telegramEnabled !== undefined
        ? { telegramEnabled: tgIn.telegramEnabled }
        : tgIn.telegramBotToken?.trim() || tgIn.telegramChatId?.trim()
          ? { telegramEnabled: true }
          : {}),
      ...(tgIn.telegramBotToken && tgIn.telegramBotToken.trim()
        ? { telegramBotToken: tgIn.telegramBotToken.trim() }
        : {}),
      ...(tgIn.telegramChatId !== undefined
        ? { telegramChatId: tgIn.telegramChatId.trim() }
        : {}),
      ...(tgIn.dailySummaryTelegramEnabled !== undefined
        ? { dailySummaryTelegramEnabled: tgIn.dailySummaryTelegramEnabled }
        : { dailySummaryTelegramEnabled: true }),
    });

    this.billingEngine.updateSettings({
      autoGenerateMonthlyBills: true,
      autoApplyAdvanceBalance: true,
      autoSendInvoiceWhatsApp: true,
      autoReconnectOnInvoicePay: true,
    });

    this.broadcast({
      type: 'smartisp:update',
      payload: this.getSmartIspSummary(),
    });

    return {
      config: updatedConfig,
      smartIspSummary: this.getSmartIspSummary(),
    };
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
