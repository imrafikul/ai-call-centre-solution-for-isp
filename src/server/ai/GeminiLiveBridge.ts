import {
  Modality,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import type {
  AgentConfig,
  InboundCallerProfile,
  OutboundCallContext,
} from '../../shared/types.ts';
import {
  getCachedLiveAiClient,
  hashApiKey,
  maskApiKey,
  orderCandidateKeys,
  reportKeyFailure,
  reportKeySuccess,
  resolveServerEnvGeminiKeys,
  type CandidateGeminiKey,
} from './GeminiKeyPool.ts';
import { getBstAiClockContext } from '../../shared/dateTime.ts';

export function resolveServerGeminiApiKey(): string | null {
  const envKeys = resolveServerEnvGeminiKeys();
  return envKeys[0]?.apiKey ?? null;
}

export type GeminiKeySourceInput =
  | string
  | null
  | undefined
  | CandidateGeminiKey[]
  | (() => CandidateGeminiKey[]);

const transferToHumanDeclaration: FunctionDeclaration = {
  name: 'transfer_to_human',
  description:
    'Transfers the active phone call to a human agent extension when the caller asks for human support, a live representative, supervisor, or department escalation (sales, technical/NOC, or billing).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      reason: {
        type: Type.STRING,
        description: 'Brief reason the caller requested a human transfer.',
      },
      department: {
        type: Type.STRING,
        description:
          'Optional department: sales, technical, billing, or default.',
      },
      targetExtension: {
        type: Type.STRING,
        description:
          'Optional extension override if specified; otherwise routes via configured department or default transfer extension.',
      },
    },
    required: ['reason'],
  },
};

const reportCustomerComplaintDeclaration: FunctionDeclaration = {
  name: 'report_customer_complaint',
  description:
    'Logs a customer complaint, internet outage, slow speed, red light (LOS), billing dispute, refund request, or dissatisfaction and IMMEDIATELY sends a live Telegram alert to the support team.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      summary: {
        type: Type.STRING,
        description:
          'Clear, concise summary of the issue, including username, router status, callback number, or details mentioned.',
      },
      category: {
        type: Type.STRING,
        description:
          'Category such as service_outage, technical_support, billing_dispute, delivery, product_defect, staff_behavior, or other.',
      },
      severity: {
        type: Type.STRING,
        description: 'Urgency level: low, medium, high, or urgent.',
      },
      customerName: {
        type: Type.STRING,
        description: 'Optional caller name if stated during the conversation.',
      },
      phoneNumber: {
        type: Type.STRING,
        description: 'Optional callback phone number provided by the caller.',
      },
      address: {
        type: Type.STRING,
        description: 'Optional customer address or area if provided.',
      },
    },
    required: ['summary', 'category', 'severity'],
  },
};

const notifyTeamTelegramDeclaration: FunctionDeclaration = {
  name: 'notify_team_telegram',
  description:
    'IMMEDIATELY sends a Telegram notification to the sales, billing, or support team whenever a caller wants a new connection, internet package, MAC reseller, corporate line, callback, quote, or whenever you tell the caller that your sales/support team will contact or call them back.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      requestType: {
        type: Type.STRING,
        description:
          'Type of team request: sales_lead, new_connection, reseller_inquiry, callback_request, billing_followup, technical_support, or team_message.',
      },
      summary: {
        type: Type.STRING,
        description:
          'Clear summary of what the caller wants (e.g. desired package, reseller inquiry, callback reason, username, or notes for the team).',
      },
      customerName: {
        type: Type.STRING,
        description: 'Caller name if stated.',
      },
      phoneNumber: {
        type: Type.STRING,
        description: 'Phone number the caller wants to be called back on (if stated).',
      },
      address: {
        type: Type.STRING,
        description: 'Caller location/address if stated (especially for new connections).',
      },
      severity: {
        type: Type.STRING,
        description: 'Priority level: low, medium, high, or urgent (use high for hot sales leads or urgent callbacks).',
      },
    },
    required: ['requestType', 'summary'],
  },
};

const recordBillingOutcomeDeclaration: FunctionDeclaration = {
  name: 'record_billing_outcome',
  description:
    'Records the customer response during an outbound campaign, follow-up, or left-customer exit review call (e.g. will_pay, already_paid, dnd/do not call, callback_requested with delay, billing_dispute, wrong_number, resolved, left_review, or new_lead).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      outcome: {
        type: Type.STRING,
        description:
          'Outcome code: will_pay, already_paid, dnd, callback_requested, billing_dispute, wrong_number, new_lead, resolved, left_review, or other.',
      },
      note: {
        type: Type.STRING,
        description:
          'Short summary of what the customer said (e.g. "Left due to frequent drops; rated 3/5; maybe reconnect").',
      },
      promiseDate: {
        type: Type.STRING,
        description:
          'Optional payment promise date/time mentioned by customer (e.g. "Tonight", "Tomorrow", "15 Dec").',
      },
      callbackDelayMinutes: {
        type: Type.NUMBER,
        description:
          'Optional minutes until callback if customer asked to call back later (e.g. 60 for 1 hour, 120 for 2 hours).',
      },
      doNotCall: {
        type: Type.BOOLEAN,
        description:
          'Set true if the customer explicitly asked not to be called again (DND / opt-out).',
      },
      leftReason: {
        type: Type.STRING,
        description:
          'For left_exit_review calls: concise reason why the customer stopped using the internet service (e.g. Slow speed, Frequent disconnects, High price, Relocated, Switched ISP, Poor support).',
      },
      reviewScore: {
        type: Type.NUMBER,
        description:
          'For left_exit_review calls: customer rating from 1 to 5 (integer 1-5) if given or clearly implied.',
      },
      reviewFeedback: {
        type: Type.STRING,
        description:
          'For left_exit_review calls: customer honest feedback/suggestions for improvement.',
      },
      reconnectInterest: {
        type: Type.STRING,
        description:
          'For left_exit_review calls: whether they would consider reconnecting with an offer: yes, maybe, or no.',
      },
    },
    required: ['outcome', 'note'],
  },
};

const checkIspBillingCustomerDeclaration: FunctionDeclaration = {
  name: 'check_isp_billing_customer',
  description:
    'Looks up an internet customer account in the connected ISP billing software (SmartISP or custom billing panel) by phone number, PPPoE username, or customer name to check their live monthly bill, due amount, package, expiry date, active/expired status, and ONU/user online status. Sharing username and phone number is permitted; NEVER share any password or secret login credential.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description:
          'Customer phone number (e.g. 01711000001), PPPoE username (e.g. rahim102), or customer name.',
      },
    },
    required: ['query'],
  },
};

const checkLineConnectionStatusDeclaration: FunctionDeclaration = {
  name: 'check_line_connection_status',
  description:
    'Checks whether a customer PPPoE connection and fiber ONU are currently ONLINE or OFFLINE, including live OLT optical signal (Rx/Tx dBm power, Red LOS, Dying Gasp / power off, PON port) and automatic diagnosis (diagnosisBn/diagnosisEn) distinguishing fiber cut vs ONU power off vs Wi-Fi router PPPoE issue. Use whenever a caller reports no internet, slow speed, red light/LOS, or asks if their line/ONU is online. NEVER disclose any PPPoE password.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description:
          'Customer PPPoE username (e.g. rahim102) or phone number.',
      },
    },
    required: ['query'],
  },
};

const sendCustomerMessageDeclaration: FunctionDeclaration = {
  name: 'send_customer_message',
  description:
    'Queues or sends a WhatsApp or SMS message (such as bKash/Nagad payment instructions, due bill info, or support ticket confirmation) to the customer without needing paid Meta/Twilio APIs. Use when a caller asks to receive payment numbers, bill details, or ticket updates on WhatsApp or SMS.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      channel: {
        type: Type.STRING,
        description: 'Channel: whatsapp or sms.',
      },
      templateKind: {
        type: Type.STRING,
        description: 'Optional preset type: payment or ticket.',
      },
      message: {
        type: Type.STRING,
        description:
          'Optional custom message text (Bengali or English). If omitted, uses the configured payment or ticket template.',
      },
      customerName: {
        type: Type.STRING,
        description: 'Customer name if known.',
      },
      phoneNumber: {
        type: Type.STRING,
        description: 'Customer mobile number if known.',
      },
    },
    required: ['channel'],
  },
};

const checkPackagesAndCoverageDeclaration: FunctionDeclaration = {
  name: 'check_packages_and_coverage',
  description:
    'Returns active ISP internet packages (speed, monthly price, setup fee, features) and checks fiber coverage availability for a given area/zone.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      area: {
        type: Type.STRING,
        description:
          'Optional neighborhood, road, or zone name asked by the caller to check coverage availability.',
      },
    },
  },
};

const mikrotikLineActionDeclaration: FunctionDeclaration = {
  name: 'mikrotik_line_action',
  description:
    'Performs a safe MikroTik RouterOS PPPoE troubleshooting action on a customer line when they report slow speed, stuck session, or router MAC lock: kick_session (refresh/restart PPPoE session), clear_mac_lock (clear caller-id binding when customer changed router), or change_profile (switch speed profile).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      action: {
        type: Type.STRING,
        description: 'One of: kick_session, clear_mac_lock, change_profile',
      },
      username: {
        type: Type.STRING,
        description: 'Customer PPPoE username.',
      },
      profileName: {
        type: Type.STRING,
        description: 'Target MikroTik PPPoE profile name (only for change_profile).',
      },
    },
    required: ['action', 'username'],
  },
};

const submitPaymentTrxDeclaration: FunctionDeclaration = {
  name: 'submit_payment_trx',
  description:
    'Submits and auto-verifies a bKash, Nagad, or Rocket transaction ID (TrxID) spoken by the caller against received mobile banking cash-in SMS records, and triggers automatic or dashboard PPPoE reconnection if matched.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      trxId: {
        type: Type.STRING,
        description: 'bKash / Nagad / Rocket transaction ID (e.g. BKA9X2M4P1).',
      },
      provider: {
        type: Type.STRING,
        description: 'Optional payment method: bkash, nagad, or rocket.',
      },
      amount: {
        type: Type.NUMBER,
        description: 'Optional BDT amount paid by the caller.',
      },
      username: {
        type: Type.STRING,
        description: 'Optional customer PPPoE username.',
      },
    },
    required: ['trxId'],
  },
};

export interface ReportedComplaintPayload {
  summary: string;
  category: string;
  severity: 'low' | 'medium' | 'high' | 'urgent';
  customerName?: string;
  phoneNumber?: string;
  address?: string;
}

export interface BillingOutcomeDetails {
  outcome: string;
  note: string;
  promiseDate?: string;
  callbackDelayMinutes?: number;
  doNotCall?: boolean;
  leftReason?: string;
  reviewScore?: number;
  reviewFeedback?: string;
  reconnectInterest?: 'yes' | 'maybe' | 'no';
}

export interface GeminiLiveBridgeCallbacks {
  onAudioOutput24kBase64: (base64Pcm24k: string) => void;
  onInterrupted: () => void;
  onTurnComplete: () => void;
  onInputTranscript: (text: string) => void;
  onOutputTranscript: (text: string) => void;
  onTransferRequested: (targetExtension: string, reason: string) => void;
  onComplaintReported: (complaint: ReportedComplaintPayload) => void;
  onBillingOutcomeRecorded?: (details: BillingOutcomeDetails) => void;
  onLookupIspCustomer?: (
    query: string
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onCheckLineStatus?: (
    query: string
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onSendCustomerMessage?: (payload: {
    channel: 'whatsapp' | 'sms';
    templateKind?: 'payment' | 'ticket';
    message?: string;
    customerName?: string;
    phoneNumber?: string;
  }) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onMikrotikLineAction?: (payload: {
    action: 'kick' | 'clear_mac' | 'change_profile';
    username: string;
    profile?: string;
  }) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onSubmitPaymentTrx?: (payload: {
    trxId: string;
    provider?: string;
    amount?: number;
    username?: string;
  }) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onOutboundHangupRequested?: (reason: string) => void;
  onError: (message: string) => void;
  onLog: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export class GeminiLiveBridge {
  private session: Session | null = null;
  private closed = false;
  private connectedOnce = false;
  private deliveredInitialGreeting = false;
  private reconnecting = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pendingTransfer: { targetExtension: string; reason: string } | null =
    null;
  private transferTimer: NodeJS.Timeout | null = null;
  private pendingOutboundHangup: { reason: string } | null = null;
  private outboundHangupTimer: NodeJS.Timeout | null = null;

  private activeCallerLabel = '';
  private activeKeySource: GeminiKeySourceInput = undefined;
  private activeOutboundContext: OutboundCallContext | undefined = undefined;
  private activeCallerProfile: InboundCallerProfile | undefined = undefined;
  private activeCandidate: CandidateGeminiKey | null = null;
  private sessionConfirmedHealthy = false;
  private startupFailedHashes = new Set<string>();
  private recentTurns: string[] = [];

  private readonly config: AgentConfig;
  private readonly callbacks: GeminiLiveBridgeCallbacks;

  constructor(config: AgentConfig, callbacks: GeminiLiveBridgeCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
  }

  async connect(
    callerLabel: string,
    keySource?: GeminiKeySourceInput,
    outboundContext?: OutboundCallContext,
    callerProfile?: InboundCallerProfile
  ): Promise<void> {
    this.activeCallerLabel = callerLabel;
    this.activeKeySource = keySource;
    this.activeOutboundContext = outboundContext;
    this.activeCallerProfile = callerProfile;
    this.startupFailedHashes.clear();
    await this.openLiveSession(false);
  }

  private resolveCandidates(
    excludeHashes?: Set<string>,
    rotateHealthy = true
  ): CandidateGeminiKey[] {
    let rawPool: CandidateGeminiKey[] = [];

    if (typeof this.activeKeySource === 'function') {
      rawPool = this.activeKeySource();
    } else if (Array.isArray(this.activeKeySource)) {
      rawPool = this.activeKeySource;
    } else if (
      typeof this.activeKeySource === 'string' &&
      this.activeKeySource.trim().length > 0
    ) {
      const trimmed = this.activeKeySource.trim();
      rawPool = [
        {
          id: 'override',
          label: 'Custom API Key',
          maskedPreview: maskApiKey(trimmed),
          apiKey: trimmed,
          keyHash: hashApiKey(trimmed),
          source: 'personal',
        },
        ...resolveServerEnvGeminiKeys(),
      ];
    } else {
      rawPool = resolveServerEnvGeminiKeys();
    }

    return orderCandidateKeys(rawPool, excludeHashes, { rotateHealthy });
  }

  private async openLiveSession(
    isReconnect: boolean,
    excludeHashes?: Set<string>
  ): Promise<void> {
    if (this.closed) return;

    const candidates = this.resolveCandidates(excludeHashes, !isReconnect);
    if (candidates.length === 0) {
      throw new Error(
        'No Gemini API keys are configured. Add one or more keys in Admin Panel / Personal API Pool, or set GEMINI_API_KEY / GEMINI_API_KEYS in Settings > Secrets or .env.'
      );
    }

    const outboundContext = this.activeOutboundContext;
    const callerLabel = this.activeCallerLabel;
    const systemInstruction = buildTelephonySystemPrompt(
      this.config,
      callerLabel,
      outboundContext,
      this.activeCallerProfile
    );
    const voiceName = this.config.voiceName || 'Kore';

    const declarations: FunctionDeclaration[] = [
      transferToHumanDeclaration,
      reportCustomerComplaintDeclaration,
      notifyTeamTelegramDeclaration,
      ...(this.callbacks.onLookupIspCustomer &&
      this.config.smartIsp?.liveLookupOnCall !== false
        ? [checkIspBillingCustomerDeclaration]
        : []),
      ...(this.callbacks.onCheckLineStatus
        ? [checkLineConnectionStatusDeclaration]
        : []),
      ...(this.callbacks.onMikrotikLineAction &&
      this.config.mikrotik?.enabled &&
      this.config.mikrotik?.allowAiControl
        ? [mikrotikLineActionDeclaration]
        : []),
      ...(this.callbacks.onSubmitPaymentTrx
        ? [submitPaymentTrxDeclaration]
        : []),
      ...(this.callbacks.onSendCustomerMessage
        ? [sendCustomerMessageDeclaration]
        : []),
      ...((this.config.ispPackages?.some((p) => p.active) ||
        (this.config.coverageAreas?.length ?? 0) > 0)
        ? [checkPackagesAndCoverageDeclaration]
        : []),
      ...(outboundContext ? [recordBillingOutcomeDeclaration] : []),
    ];

    let lastError: Error | null = null;

    for (let i = 0; i < candidates.length; i++) {
      if (this.closed) return;
      const candidate = candidates[i];
      const activeClient = getCachedLiveAiClient(candidate.apiKey);

      this.callbacks.onLog(
        'info',
        `${isReconnect ? 'Failover reconnecting' : 'Connecting'} Gemini Live session via ${candidate.label} (${candidate.maskedPreview}, ${i + 1}/${candidates.length} in pool, voice=${voiceName}, lang=${this.config.languageMode}${outboundContext ? `, outbound=${outboundContext.username}` : ''})`
      );

      try {
        let localSessionClosedEarly = false;
        const openedAt = Date.now();
        this.activeCandidate = candidate;
        this.sessionConfirmedHealthy = false;

        const session = await activeClient.live.connect({
          model: 'gemini-4-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            tools: [{ functionDeclarations: declarations }],
            systemInstruction,
          },
          callbacks: {
            onopen: () => {
              this.connectedOnce = true;
              this.reconnecting = false;
              this.reconnectAttempts = 0;
              this.callbacks.onLog(
                'info',
                isReconnect
                  ? `Gemini Live reconnected seamlessly via ${candidate.label} (${candidate.maskedPreview})`
                  : `Gemini Live connected via ${candidate.label} (${candidate.maskedPreview})`
              );
            },
            onmessage: (message: LiveServerMessage) => {
              if (this.closed) return;
              if (!this.sessionConfirmedHealthy) {
                this.sessionConfirmedHealthy = true;
                reportKeySuccess(candidate.keyHash);
              }
              this.handleServerMessage(message);
            },
            onerror: (err: ErrorEvent) => {
              const msg = err?.message || 'Gemini Live WebSocket error';
              const { category, cooldownMs } = reportKeyFailure(
                candidate.keyHash,
                msg
              );
              this.callbacks.onLog(
                'warn',
                `Key ${candidate.label} (${candidate.maskedPreview}) error [${category}, cooldown ${Math.round(cooldownMs / 1000)}s]: ${msg}`
              );
              if (!this.sessionConfirmedHealthy) {
                this.startupFailedHashes.add(candidate.keyHash);
              }
            },
            onclose: (ev: CloseEvent) => {
              localSessionClosedEarly = true;
              if (this.closed) return;

              // Only treat as active session drop if this is still our current session
              const isCurrentCandidate =
                this.activeCandidate?.keyHash === candidate.keyHash;
              if (!isCurrentCandidate) return;

              const closeReason =
                ev.reason || `WebSocket closed (code=${ev.code})`;
              const lifetimeMs = Date.now() - openedAt;
              const isAbnormalClose =
                ev.code !== 1000 || !this.sessionConfirmedHealthy || lifetimeMs < 3000;

              if (isAbnormalClose) {
                const { category, cooldownMs } = reportKeyFailure(
                  candidate.keyHash,
                  closeReason,
                  ev.code
                );
                if (!this.sessionConfirmedHealthy) {
                  this.startupFailedHashes.add(candidate.keyHash);
                }
                this.callbacks.onLog(
                  'warn',
                  `Key ${candidate.label} (${candidate.maskedPreview}) closed (code=${ev.code}${ev.reason ? `, reason=${ev.reason}` : ''}) [${category}, cooldown ${Math.round(cooldownMs / 1000)}s] — switching to next available key with zero call drop`
                );
              } else {
                this.callbacks.onLog(
                  'warn',
                  `Gemini Live WebSocket closed (code=${ev.code}) — keeping call alive & reconnecting`
                );
              }

              this.session = null;

              // Check if another untried / healthy key exists for instant failover
              const allRemaining = this.resolveCandidates(
                !this.sessionConfirmedHealthy
                  ? this.startupFailedHashes
                  : undefined,
                false
              );

              if (
                !this.deliveredInitialGreeting &&
                !this.sessionConfirmedHealthy &&
                allRemaining.length === 0
              ) {
                const finalMsg = `All configured Gemini API keys failed (${closeReason}). Check your key pool or add backup keys.`;
                this.callbacks.onLog('error', finalMsg);
                this.callbacks.onError(finalMsg);
                return;
              }

              const hasInstantBackup = allRemaining.some(
                (k) => k.keyHash !== candidate.keyHash
              );
              this.scheduleSessionReconnect(hasInstantBackup);
            },
          },
        });

        if (this.closed) {
          try {
            session.close();
          } catch {
            // ignore
          }
          return;
        }

        if (localSessionClosedEarly) {
          lastError = new Error(
            `Gemini Live session closed immediately on ${candidate.label}`
          );
          continue;
        }

        this.session = session;

        if (!this.deliveredInitialGreeting) {
          this.deliveredInitialGreeting = true;
          const outageActive =
            this.config.outageNotice?.enabled &&
            (this.config.outageNotice.area || this.config.outageNotice.message);
          const profile = this.activeCallerProfile;
          let greetingHint: string;

          if (outboundContext?.manualTopic) {
            greetingHint =
              this.config.languageMode === 'en'
                ? `This is a direct outbound call to ${outboundContext.name}. Greet them politely in 1-2 short English sentences and discuss this topic: ${outboundContext.manualTopic}`
                : `This is a direct outbound call to ${outboundContext.name}. Greet them warmly in 1-2 short, natural Bengali (বাংলা) sentences and address this topic: ${outboundContext.manualTopic}`;
          } else if (outboundContext?.isFollowUp) {
            greetingHint =
              this.config.languageMode === 'en'
                ? `This is a polite resolution follow-up call to ${outboundContext.name} regarding their recent support issue (${outboundContext.followUpContext || 'internet service'}). In 1-2 short sentences, greet them and ask if their internet connection is working smoothly now.`
                : `This is a polite resolution follow-up call to ${outboundContext.name} regarding their recent support issue (${outboundContext.followUpContext || 'internet service'}). In 1-2 short, natural Bengali (বাংলা) sentences, greet them warmly and ask if their internet connection is working smoothly now.`;
          } else if (outboundContext?.campaignMode === 'left_exit_review') {
            greetingHint =
              this.config.languageMode === 'en'
                ? `This is a polite Left Customer Exit Review call to former subscriber ${outboundContext.name} (username: ${outboundContext.username}${outboundContext.zone ? `, area: ${outboundContext.zone}` : ''}). In 1-2 warm, respectful English sentences, greet them, politely ask why they discontinued the internet service, and ask for a quick 1-to-5 rating/review so we can improve.`
                : `This is a polite Left Customer Exit Review call to former subscriber ${outboundContext.name} (username: "${outboundContext.username}"${outboundContext.zone ? `, area: ${outboundContext.zone}` : ''}). In 1-2 warm, respectful Bengali (বাংলা) sentences, greet them ("আসসালামু আলাইকুম ${outboundContext.name}, আমাদের ইন্টারনেট সেবা ব্যবহার করার জন্য ধন্যবাদ।"), politely ask why they stopped using the connection and request a quick 1-5 rating/review so we can improve.`;
          } else if (outboundContext) {
            const modeDesc =
              outboundContext.campaignMode === 'package_upgrade'
                ? 'special speed upgrade offer call'
                : outboundContext.campaignMode === 'winback'
                  ? 'reconnection win-back offer call'
                  : outboundContext.campaignMode === 'feedback_survey'
                    ? 'quick internet service feedback call'
                    : 'billing reminder call';
            greetingHint =
              this.config.languageMode === 'en'
                ? `The outbound ${modeDesc} to ${outboundContext.name} has just been answered. In 1-2 short, polite sentences in English, greet ${outboundContext.name} (username: ${outboundContext.username}, expiry/status: ${outboundContext.expiredDate}${outboundContext.billAmount ? `, package/bill: ${outboundContext.billAmount}` : ''}) and deliver the campaign message concisely. Finish within 1 minute.`
                : `The outbound ${modeDesc} to ${outboundContext.name} has just been answered. In 1-2 short, polite sentences in natural Bengali (বাংলা), greet ${outboundContext.name} (username: "${outboundContext.username}", expiry/status: ${outboundContext.expiredDate}${outboundContext.billAmount ? `, package/bill: ${outboundContext.billAmount}` : ''}) and deliver the campaign message concisely. Finish within 1 minute.`;
          } else {
            const nameNote = profile
              ? ` We recognized this caller from our customer database as ${profile.name} (username: ${profile.username}${profile.billAmount ? `, package/due: ${profile.billAmount}` : ''}). Greet them politely by name.`
              : '';
            const outageNote = outageActive
              ? ` Also briefly mention our active outage notice (${this.config.outageNotice.area ? `Area: ${this.config.outageNotice.area}. ` : ''}${this.config.outageNotice.message}${this.config.outageNotice.eta ? ` ETA: ${this.config.outageNotice.eta}.` : ''}) if relevant.`
              : '';
            greetingHint =
              this.config.languageMode === 'bn'
                ? `The incoming call has just connected. Greet the caller warmly in natural Bangladeshi Bengali (আসসালামু আলাইকুম দিয়ে শুরু করে ভদ্রভাবে জিজ্ঞেস করুন কীভাবে সাহায্য করতে পারেন).${nameNote}${outageNote}`
                : this.config.languageMode === 'en'
                  ? `The incoming call has just connected. Greet the caller warmly in English and ask how you can help.${nameNote}${outageNote}`
                  : `The incoming call has just connected. Start warmly in natural Bangladeshi Bengali ("আসসালামু আলাইকুম, স্বাগতম! কীভাবে সাহায্য করতে পারি?") and only switch to English if the caller speaks English.${nameNote}${outageNote}`;
          }

          this.session.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: greetingHint }] }],
            turnComplete: true,
          });
        } else if (this.recentTurns.length > 0) {
          const callerAlreadySpoke = this.recentTurns.some((t) =>
            t.startsWith('Caller:')
          );
          this.session.sendClientContent({
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: callerAlreadySpoke
                      ? `[System resume: The live phone call is still active — do NOT repeat an opening greeting. Continue listening and responding naturally based on recent context:\n${this.recentTurns.join('\n')}]`
                      : `[System resume: Your opening greeting was interrupted mid-sentence (${this.recentTurns.join(' ')}). Immediately finish your polite greeting and ask how you can help the caller.]`,
                  },
                ],
              },
            ],
            turnComplete: !callerAlreadySpoke,
          });
        }

        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastError = err instanceof Error ? err : new Error(msg);
        const { category, cooldownMs } = reportKeyFailure(candidate.keyHash, msg);
        this.startupFailedHashes.add(candidate.keyHash);
        this.callbacks.onLog(
          'warn',
          `Key ${candidate.label} (${candidate.maskedPreview}) connect failed [${category}, cooldown ${Math.round(cooldownMs / 1000)}s]: ${msg}${i + 1 < candidates.length ? ' — trying next key immediately' : ''}`
        );
      }
    }

    throw (
      lastError ||
      new Error('All configured Gemini API keys failed to connect.')
    );
  }

  private scheduleSessionReconnect(instantFailover = false): void {
    if (this.closed || this.reconnecting || this.reconnectTimer) return;
    this.reconnecting = true;
    // Instant ~100ms switchover when a healthy backup key is ready; backoff only when pool is stressed
    const delayMs = instantFailover
      ? 100
      : Math.min(4000, 400 * Math.pow(2, Math.min(this.reconnectAttempts, 3)));
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.closed) return;
      try {
        await this.openLiveSession(true);
      } catch (err) {
        this.reconnecting = false;
        const msg = err instanceof Error ? err.message : String(err);
        this.callbacks.onLog('warn', `Gemini Live failover reconnect failed: ${msg}`);
        if (!this.closed) {
          this.scheduleSessionReconnect(false);
        }
      }
    }, delayMs);
  }

  sendAudio16kBase64(base64Pcm16k: string): void {
    if (this.closed || this.reconnecting || !this.session) return;
    try {
      this.session.sendRealtimeInput({
        audio: {
          data: base64Pcm16k,
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch (err) {
      if (!this.closed && !this.reconnecting) {
        const msg = err instanceof Error ? err.message : String(err);
        this.callbacks.onLog('warn', `Failed sending audio to Gemini: ${msg}`);
      }
    }
  }

  sendAudioStreamEnd(): void {
    if (this.closed || this.reconnecting || !this.session) return;
    try {
      this.session.sendRealtimeInput({
        audioStreamEnd: true,
      });
    } catch {
      // ignore transient stream-end error
    }
  }

  notifyTransferUnavailable(targetExtension: string, reason: string): void {
    if (this.closed || !this.session) return;
    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: `[System update: Transfer to human extension ${targetExtension} could not connect right now (${reason}). The customer is STILL on the line — do NOT hang up. Politely apologize that the human agent is currently busy or unavailable, and continue helping the customer yourself.]`,
              },
            ],
          },
        ],
        turnComplete: true,
      });
    } catch {
      // ignore
    }
  }

  notifyBrowserTransferSimulated(targetExtension: string): void {
    if (this.closed || !this.session) return;
    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: `[System update: This is a browser mic preview call, so real SIP extension ${targetExtension} is not bridged here, and the call has been kept open. Briefly let the user know that in a live SIP call they would now be bridged to extension ${targetExtension}, and stay on the line to continue testing.]`,
              },
            ],
          },
        ],
        turnComplete: true,
      });
    } catch {
      // ignore
    }
  }

  sendOperatorWhisper(instruction: string): boolean {
    const clean = String(instruction || '').trim();
    if (!clean || this.closed || !this.session) return false;
    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: `[LIVE SUPERVISOR WHISPER — The caller CANNOT hear this text. Follow this instruction naturally in your very next spoken response without mentioning any supervisor or system message: "${clean}"]`,
              },
            ],
          },
        ],
        turnComplete: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  notifyOutboundWrapUp(): void {
    if (this.closed || !this.session || !this.activeOutboundContext) return;
    if (!this.pendingOutboundHangup) {
      this.pendingOutboundHangup = {
        reason: 'Billing reminder wrapped up within 1-minute limit',
      };
    }
    try {
      this.session.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: '[System update: 45 seconds have passed. Maximum billing reminder call length is 1 minute. Do NOT drag out the conversation or ask more questions. If you have not logged the outcome yet, call record_billing_outcome now, then say ONE very short polite goodbye sentence so the call ends immediately.]',
              },
            ],
          },
        ],
        turnComplete: true,
      });
    } catch {
      // ignore
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.reconnecting = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.transferTimer) {
      clearTimeout(this.transferTimer);
      this.transferTimer = null;
    }
    if (this.outboundHangupTimer) {
      clearTimeout(this.outboundHangupTimer);
      this.outboundHangupTimer = null;
    }
    this.pendingOutboundHangup = null;
    if (this.session) {
      try {
        this.session.close();
      } catch {
        // ignore close error
      }
      this.session = null;
    }
  }

  private handleServerMessage(message: LiveServerMessage): void {
    const serverContent = message.serverContent;

    if (serverContent?.interrupted) {
      this.callbacks.onInterrupted();
    }

    if (serverContent?.inputTranscription?.text) {
      const text = serverContent.inputTranscription.text.trim();
      if (text) {
        this.recentTurns = [...this.recentTurns.slice(-11), `Caller: ${text}`];
        this.callbacks.onInputTranscript(text);
      }
    }

    if (serverContent?.outputTranscription?.text) {
      const text = serverContent.outputTranscription.text.trim();
      if (text) {
        this.recentTurns = [...this.recentTurns.slice(-11), `Agent: ${text}`];
        this.callbacks.onOutputTranscript(text);
      }
    }

    for (const part of serverContent?.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) {
        this.callbacks.onAudioOutput24kBase64(part.inlineData.data);
      }
    }

    if (message.toolCall?.functionCalls?.length) {
      for (const call of message.toolCall.functionCalls) {
        if (call.name === 'transfer_to_human') {
          const args = (call.args || {}) as {
            reason?: string;
            department?: string;
            targetExtension?: string;
          };
          const dept = (args.department || '').toLowerCase().trim();
          const deptExt =
            dept === 'sales'
              ? this.config.departmentExtensions?.sales
              : dept === 'technical' || dept === 'tech' || dept === 'noc'
                ? this.config.departmentExtensions?.technical
                : dept === 'billing' || dept === 'accounts'
                  ? this.config.departmentExtensions?.billing
                  : '';
          const targetExt =
            (args.targetExtension && String(args.targetExtension).trim()) ||
            (deptExt && deptExt.trim()) ||
            this.config.transferExtension ||
            '101';
          const reason =
            (args.reason && String(args.reason).trim()) ||
            (dept
              ? `Caller routed to ${dept} department`
              : 'Caller requested human assistance');

          this.callbacks.onLog(
            'info',
            `Gemini invoked transfer_to_human -> ext ${targetExt} (${reason})`
          );

          this.pendingTransfer = { targetExtension: targetExt, reason };

          this.session?.sendToolResponse({
            functionResponses: [
              {
                id: call.id,
                name: call.name,
                response: {
                  status: 'transfer_scheduled',
                  targetExtension: targetExt,
                  message:
                    'Inform the caller politely that you are transferring them to a human specialist now.',
                },
              },
            ],
          });

          // Safety fallback timer in case turnComplete takes longer than 3.5s
          if (this.transferTimer) clearTimeout(this.transferTimer);
          this.transferTimer = setTimeout(() => {
            this.executePendingTransfer();
          }, 3500);
        } else if (
          call.name === 'report_customer_complaint' ||
          call.name === 'notify_team_telegram'
        ) {
          const args = (call.args || {}) as {
            summary?: string;
            category?: string;
            requestType?: string;
            severity?: string;
            customerName?: string;
            phoneNumber?: string;
            address?: string;
          };
          const isTeamNotify = call.name === 'notify_team_telegram';
          const summary =
            (args.summary && String(args.summary).trim()) ||
            (isTeamNotify
              ? 'Customer requested follow-up / callback from the team.'
              : 'Customer reported a complaint during the call.');
          const category =
            (args.requestType && String(args.requestType).trim()) ||
            (args.category && String(args.category).trim()) ||
            (isTeamNotify ? 'callback_request' : 'other');
          const defaultSev = isTeamNotify ? 'high' : 'medium';
          const rawSev = (args.severity || defaultSev).toLowerCase().trim();
          const severity: 'low' | 'medium' | 'high' | 'urgent' =
            rawSev === 'low' ||
            rawSev === 'high' ||
            rawSev === 'urgent'
              ? rawSev
              : 'medium';
          const customerName = args.customerName
            ? String(args.customerName).trim()
            : undefined;
          const phoneNumber = args.phoneNumber
            ? String(args.phoneNumber).trim()
            : undefined;
          const address = args.address
            ? String(args.address).trim()
            : undefined;

          this.callbacks.onLog(
            'info',
            `Gemini invoked ${call.name} [${severity}/${category}]: ${summary}`
          );
          this.callbacks.onComplaintReported({
            summary,
            category,
            severity,
            customerName,
            phoneNumber,
            address,
          });

          this.session?.sendToolResponse({
            functionResponses: [
              {
                id: call.id,
                name: call.name,
                response: {
                  status: isTeamNotify ? 'team_notified' : 'complaint_logged',
                  message: isTeamNotify
                    ? 'Telegram alert sent to the sales/support team right now. Politely confirm to the caller that their details have been forwarded to the team and they will be contacted shortly.'
                    : 'Complaint recorded and supervisor alerted on Telegram. Apologize sincerely and reassure the caller that the support team will follow up shortly.',
                },
              },
            ],
          });
        } else if (call.name === 'record_billing_outcome') {
          const args = (call.args || {}) as {
            outcome?: string;
            note?: string;
            promiseDate?: string;
            callbackDelayMinutes?: number;
            doNotCall?: boolean;
            leftReason?: string;
            reviewScore?: number;
            reviewFeedback?: string;
            reconnectInterest?: string;
          };
          const doNotCall = Boolean(args.doNotCall);
          const outcome = doNotCall
            ? 'dnd'
            : (args.outcome && String(args.outcome).trim()) ||
              (this.activeOutboundContext?.campaignMode === 'left_exit_review'
                ? 'left_review'
                : 'other');
          const note =
            (args.note && String(args.note).trim()) ||
            'Customer responded to outbound call.';
          const promiseDate =
            typeof args.promiseDate === 'string' && args.promiseDate.trim()
              ? args.promiseDate.trim().slice(0, 60)
              : undefined;
          const callbackDelayMinutes =
            typeof args.callbackDelayMinutes === 'number' &&
            Number.isFinite(args.callbackDelayMinutes) &&
            args.callbackDelayMinutes > 0
              ? Math.min(24 * 60, Math.round(args.callbackDelayMinutes))
              : undefined;
          const leftReason =
            typeof args.leftReason === 'string' && args.leftReason.trim()
              ? args.leftReason.trim().slice(0, 140)
              : undefined;
          const reviewScore =
            typeof args.reviewScore === 'number' &&
            Number.isFinite(args.reviewScore)
              ? Math.min(5, Math.max(1, Math.round(args.reviewScore)))
              : undefined;
          const reviewFeedback =
            typeof args.reviewFeedback === 'string' && args.reviewFeedback.trim()
              ? args.reviewFeedback.trim().slice(0, 320)
              : undefined;
          const rawInterest =
            typeof args.reconnectInterest === 'string'
              ? args.reconnectInterest.trim().toLowerCase()
              : '';
          const reconnectInterest: 'yes' | 'maybe' | 'no' | undefined =
            rawInterest === 'yes' || rawInterest === 'maybe' || rawInterest === 'no'
              ? rawInterest
              : undefined;

          this.callbacks.onLog(
            'info',
            `Outbound outcome [${outcome}]: ${note}${promiseDate ? ` (Promise: ${promiseDate})` : ''}${callbackDelayMinutes ? ` (Callback in ${callbackDelayMinutes}m)` : ''}${leftReason ? ` (Reason: ${leftReason})` : ''}${reviewScore ? ` (${reviewScore}/5)` : ''}`
          );
          this.callbacks.onBillingOutcomeRecorded?.({
            outcome,
            note,
            promiseDate,
            callbackDelayMinutes,
            doNotCall,
            leftReason,
            reviewScore,
            reviewFeedback,
            reconnectInterest,
          });

          // Automatically wrap up and end outbound billing reminder calls right after the short goodbye
          if (this.activeOutboundContext && !this.pendingTransfer) {
            this.pendingOutboundHangup = {
              reason: `Billing reminder completed (${outcome}) — auto-ended`,
            };
            if (this.outboundHangupTimer) clearTimeout(this.outboundHangupTimer);
            this.outboundHangupTimer = setTimeout(() => {
              this.executePendingOutboundHangup();
            }, 6500);
          }

          this.session?.sendToolResponse({
            functionResponses: [
              {
                id: call.id,
                name: call.name,
                response: {
                  status: 'outcome_recorded',
                  message:
                    'Outcome saved. Say ONE brief, polite closing goodbye sentence now (do NOT ask if they need anything else and do NOT continue talking). The call will end automatically right after your goodbye.',
                },
              },
            ],
          });
        } else if (call.name === 'check_isp_billing_customer') {
          const args = (call.args || {}) as Record<string, unknown>;
          const query = String(args.query || '').trim();
          this.callbacks.onLog(
            'info',
            `AI requested live ISP billing check for "${query || 'empty'}"`
          );

          if (!this.callbacks.onLookupIspCustomer) {
            this.session?.sendToolResponse({
              functionResponses: [
                {
                  id: call.id,
                  name: call.name,
                  response: {
                    found: false,
                    message: 'ISP billing panel lookup is not connected.',
                  },
                },
              ],
            });
          } else {
            const callIdForResp = call.id;
            const callNameForResp = call.name;
            void Promise.resolve(this.callbacks.onLookupIspCustomer(query))
              .then((lookupResult) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: lookupResult,
                    },
                  ],
                });
              })
              .catch((err) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: {
                        found: false,
                        error:
                          err instanceof Error
                            ? err.message
                            : 'Lookup failed',
                      },
                    },
                  ],
                });
              });
          }
        } else if (call.name === 'check_line_connection_status') {
          const args = (call.args || {}) as Record<string, unknown>;
          const query = String(args.query || '').trim();
          this.callbacks.onLog(
            'info',
            `AI requested live ONU/PPPoE connection status check for "${query || 'empty'}"`
          );

          if (!this.callbacks.onCheckLineStatus) {
            this.session?.sendToolResponse({
              functionResponses: [
                {
                  id: call.id,
                  name: call.name,
                  response: {
                    ok: false,
                    message: 'Live ONU/connection status checker is not enabled.',
                  },
                },
              ],
            });
          } else {
            const callIdForResp = call.id;
            const callNameForResp = call.name;
            void Promise.resolve(this.callbacks.onCheckLineStatus(query))
              .then((statusResult) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: statusResult,
                    },
                  ],
                });
              })
              .catch((err) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: {
                        ok: false,
                        error:
                          err instanceof Error
                            ? err.message
                            : 'Line status check failed',
                      },
                    },
                  ],
                });
              });
          }
        } else if (call.name === 'send_customer_message') {
          const args = (call.args || {}) as Record<string, unknown>;
          const rawChannel = String(args.channel || '').toLowerCase().trim();
          const channel: 'whatsapp' | 'sms' =
            rawChannel === 'sms' ? 'sms' : 'whatsapp';
          const rawKind = String(args.templateKind || '').toLowerCase().trim();
          const templateKind: 'payment' | 'ticket' | undefined =
            rawKind === 'ticket'
              ? 'ticket'
              : rawKind === 'payment'
                ? 'payment'
                : undefined;
          const message =
            typeof args.message === 'string' && args.message.trim()
              ? args.message.trim()
              : undefined;
          const customerName =
            typeof args.customerName === 'string' && args.customerName.trim()
              ? args.customerName.trim()
              : undefined;
          const phoneNumber =
            typeof args.phoneNumber === 'string' && args.phoneNumber.trim()
              ? args.phoneNumber.trim()
              : undefined;

          this.callbacks.onLog(
            'info',
            `AI requested send_customer_message (${channel}${templateKind ? `/${templateKind}` : ''})`
          );

          if (!this.callbacks.onSendCustomerMessage) {
            this.session?.sendToolResponse({
              functionResponses: [
                {
                  id: call.id,
                  name: call.name,
                  response: {
                    ok: false,
                    message: 'Customer messaging service is not enabled.',
                  },
                },
              ],
            });
          } else {
            const callIdForResp = call.id;
            const callNameForResp = call.name;
            void Promise.resolve(
              this.callbacks.onSendCustomerMessage({
                channel,
                templateKind,
                message,
                customerName,
                phoneNumber,
              })
            )
              .then((sendResult) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: sendResult,
                    },
                  ],
                });
              })
              .catch((err) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: {
                        ok: false,
                        error:
                          err instanceof Error
                            ? err.message
                            : 'Failed dispatching message',
                      },
                    },
                  ],
                });
              });
          }
        } else if (call.name === 'check_packages_and_coverage') {
          const args = (call.args || {}) as Record<string, unknown>;
          const askedArea = String(args.area || '').trim();
          const activePkgs = (this.config.ispPackages || []).filter((p) => p.active);
          const areas = this.config.coverageAreas || [];
          const normalizedArea = askedArea.toLowerCase();
          const matchedAreas = normalizedArea
            ? areas.filter(
                (a) =>
                  a.toLowerCase().includes(normalizedArea) ||
                  normalizedArea.includes(a.toLowerCase())
              )
            : areas;

          this.callbacks.onLog(
            'info',
            `AI checked packages (${activePkgs.length}) & coverage${askedArea ? ` for "${askedArea}"` : ''}`
          );

          this.session?.sendToolResponse({
            functionResponses: [
              {
                id: call.id,
                name: call.name,
                response: {
                  packages: activePkgs.map((p) => ({
                    name: p.name,
                    speedMbps: p.speedMbps,
                    monthlyPrice: p.monthlyPrice,
                    setupFee: p.setupFee || 'Standard',
                    features: p.features || '',
                  })),
                  coverageAreas: areas,
                  askedArea: askedArea || null,
                  areaCovered: askedArea
                    ? matchedAreas.length > 0
                    : areas.length > 0,
                  matchedAreas,
                },
              },
            ],
          });
        } else if (call.name === 'mikrotik_line_action') {
          const args = (call.args || {}) as Record<string, unknown>;
          const rawAction = String(args.action || '').toLowerCase().trim();
          const action: 'kick' | 'clear_mac' | 'change_profile' =
            rawAction === 'clear_mac_lock' || rawAction === 'clear_mac'
              ? 'clear_mac'
              : rawAction === 'change_profile'
                ? 'change_profile'
                : 'kick';
          const username = String(args.username || '').trim();
          const profile =
            typeof args.profileName === 'string' && args.profileName.trim()
              ? args.profileName.trim()
              : undefined;

          this.callbacks.onLog(
            'info',
            `AI requested MikroTik ${action} for "${username || 'empty'}"`
          );

          if (
            !this.callbacks.onMikrotikLineAction ||
            !this.config.mikrotik?.allowAiControl
          ) {
            this.session?.sendToolResponse({
              functionResponses: [
                {
                  id: call.id,
                  name: call.name,
                  response: {
                    ok: false,
                    message:
                      'Automated MikroTik line control is not enabled. Escalate or notify technical support.',
                  },
                },
              ],
            });
          } else {
            const callIdForResp = call.id;
            const callNameForResp = call.name;
            void Promise.resolve(
              this.callbacks.onMikrotikLineAction({ action, username, profile })
            )
              .then((actionRes) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: actionRes,
                    },
                  ],
                });
              })
              .catch((err) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: {
                        ok: false,
                        error:
                          err instanceof Error ? err.message : 'MikroTik control failed',
                      },
                    },
                  ],
                });
              });
          }
        } else if (call.name === 'submit_payment_trx') {
          const args = (call.args || {}) as Record<string, unknown>;
          const trxId = String(args.trxId || '').trim();
          const provider =
            typeof args.provider === 'string' ? args.provider.trim() : undefined;
          const amount =
            typeof args.amount === 'number' && Number.isFinite(args.amount)
              ? args.amount
              : undefined;
          const username =
            typeof args.username === 'string' && args.username.trim()
              ? args.username.trim()
              : undefined;

          this.callbacks.onLog(
            'info',
            `AI submitted payment TrxID "${trxId}"${username ? ` for ${username}` : ''}`
          );

          if (!this.callbacks.onSubmitPaymentTrx) {
            this.session?.sendToolResponse({
              functionResponses: [
                {
                  id: call.id,
                  name: call.name,
                  response: {
                    ok: false,
                    message: 'Payment verification tool is unavailable.',
                  },
                },
              ],
            });
          } else {
            const callIdForResp = call.id;
            const callNameForResp = call.name;
            void Promise.resolve(
              this.callbacks.onSubmitPaymentTrx({ trxId, provider, amount, username })
            )
              .then((payRes) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: payRes,
                    },
                  ],
                });
              })
              .catch((err) => {
                if (this.closed) return;
                this.session?.sendToolResponse({
                  functionResponses: [
                    {
                      id: callIdForResp,
                      name: callNameForResp,
                      response: {
                        ok: false,
                        error:
                          err instanceof Error ? err.message : 'Payment check failed',
                      },
                    },
                  ],
                });
              });
          }
        }
      }
    }

    if (serverContent?.turnComplete) {
      this.callbacks.onTurnComplete();
      if (this.pendingTransfer) {
        // Cancel outbound auto-hangup if transferring to human
        this.pendingOutboundHangup = null;
        if (this.outboundHangupTimer) {
          clearTimeout(this.outboundHangupTimer);
          this.outboundHangupTimer = null;
        }
        // Give RTP pacer ~800ms to finish playing the transfer farewell sentence
        if (this.transferTimer) clearTimeout(this.transferTimer);
        this.transferTimer = setTimeout(() => {
          this.executePendingTransfer();
        }, 900);
      } else if (this.pendingOutboundHangup) {
        // Short buffer after model turn finishes; VoiceAgentManager also drains remaining RTP audio
        if (this.outboundHangupTimer) clearTimeout(this.outboundHangupTimer);
        this.outboundHangupTimer = setTimeout(() => {
          this.executePendingOutboundHangup();
        }, 700);
      }
    }
  }

  private executePendingTransfer(): void {
    if (!this.pendingTransfer || this.closed) return;
    const { targetExtension, reason } = this.pendingTransfer;
    this.pendingTransfer = null;
    if (this.transferTimer) {
      clearTimeout(this.transferTimer);
      this.transferTimer = null;
    }
    this.callbacks.onTransferRequested(targetExtension, reason);
  }

  private executePendingOutboundHangup(): void {
    if (!this.pendingOutboundHangup || this.closed || this.pendingTransfer) return;
    const { reason } = this.pendingOutboundHangup;
    this.pendingOutboundHangup = null;
    if (this.outboundHangupTimer) {
      clearTimeout(this.outboundHangupTimer);
      this.outboundHangupTimer = null;
    }
    this.callbacks.onOutboundHangupRequested?.(reason);
  }
}

function buildTelephonySystemPrompt(
  config: AgentConfig,
  callerLabel: string,
  outboundContext?: OutboundCallContext,
  callerProfile?: InboundCallerProfile
): string {
  const tokenSaver = config.tokenSaverEnabled !== false;
  const languageDirective =
    config.languageMode === 'bn'
      ? 'Language: Speak strictly in natural, polite Bangladeshi Bengali (বাংলাদেশি স্বাভাবিক কথ্য বাংলা — যেমন ঢাকা/বাংলাদেশি টোনে কথা বলুন, কঠিন বা অনুবাদসুলভ সাধু ভাষা এড়িয়ে চলুন).'
      : config.languageMode === 'en'
        ? 'Language: Speak strictly in clear, polite English.'
        : 'Language: Default to natural, polite Bangladeshi Bengali (বাংলাদেশি স্বাভাবিক কথ্য বাংলা). If the caller speaks Banglish (e.g. "net slow vai", "bil koto"), ALWAYS reply in natural Bangladeshi Bengali. Switch to English ONLY if the caller speaks full English.';

  const transferExt = config.transferExtension || '101';
  const depts = config.departmentExtensions || { sales: '', technical: '', billing: '' };
  const deptRoutes: string[] = [];
  if (depts.sales) deptRoutes.push(`Sales/New Connection -> ext ${depts.sales}`);
  if (depts.technical) deptRoutes.push(`Technical/Red Light/NOC -> ext ${depts.technical}`);
  if (depts.billing) deptRoutes.push(`Billing/Accounts -> ext ${depts.billing}`);

  const lines: string[] = [];

  const bstClock = getBstAiClockContext();

  if (outboundContext && tokenSaver) {
    lines.push(
      'You are a polite, concise voice assistant making a live outbound customer call.',
      languageDirective,
      `Current Date & Time: ${bstClock}.`,
      `Caller: "${callerLabel}".`
    );
  } else {
    lines.push(
      config.systemPrompt.trim(),
      '',
      languageDirective,
      `Current Date & Time: ${bstClock}.`,
      `Call Context: Active caller identifier is "${callerLabel}".`
    );
  }

  // Area Outage / Maintenance Broadcast (highest priority for inbound callers)
  if (
    !outboundContext &&
    config.outageNotice?.enabled &&
    (config.outageNotice.area || config.outageNotice.message)
  ) {
    lines.push(
      '',
      'ACTIVE NETWORK OUTAGE / MAINTENANCE BROADCAST (HIGH PRIORITY):',
      `- Affected Area: ${config.outageNotice.area || 'Service Area'}`,
      `- Notice: ${config.outageNotice.message || 'Temporary fiber maintenance is underway.'}`,
      ...(config.outageNotice.eta ? [`- Expected Restoration (ETA): ${config.outageNotice.eta}`] : []),
      '- Instruction: Proactively reassure callers from this area with this outage notice and ETA so they know technicians are already working on it.'
    );
  }

  // Caller ID Auto-Recognition Profile
  if (!outboundContext && callerProfile) {
    const lineStatusParts: string[] = [];
    if (callerProfile.onlineStatus && callerProfile.onlineStatus !== 'unknown') {
      lineStatusParts.push(`User: ${callerProfile.onlineStatus.toUpperCase()}`);
    }
    if (callerProfile.onuStatus && callerProfile.onuStatus !== 'unknown') {
      lineStatusParts.push(`ONU: ${callerProfile.onuStatus.toUpperCase()}`);
    }
    if (callerProfile.onuPower) lineStatusParts.push(`Optical Power: ${callerProfile.onuPower}`);
    if (callerProfile.ponPort) lineStatusParts.push(`PON/VLAN: ${callerProfile.ponPort}`);
    if (callerProfile.oltName) lineStatusParts.push(`OLT: ${callerProfile.oltName}`);
    if (callerProfile.onuDistance) lineStatusParts.push(`Distance: ${callerProfile.onuDistance}`);
    if (callerProfile.onuMac) lineStatusParts.push(`ONU MAC: ${callerProfile.onuMac}`);
    if (callerProfile.routerBrand) lineStatusParts.push(`Router/ONU Brand: ${callerProfile.routerBrand}`);
    if (callerProfile.onuUpdatedAt) lineStatusParts.push(`ONU Updated: ${callerProfile.onuUpdatedAt}`);
    if (callerProfile.uptime) lineStatusParts.push(`Uptime: ${callerProfile.uptime}`);
    if (callerProfile.lastLogout) lineStatusParts.push(`Last Logout: ${callerProfile.lastLogout}`);
    if (callerProfile.ipAddress) lineStatusParts.push(`IP: ${callerProfile.ipAddress}`);

    lines.push(
      '',
      'RECOGNIZED CUSTOMER PROFILE (AUTO-LOOKUP BY CALLER ID):',
      `- Customer Name: ${callerProfile.name}`,
      `- PPPoE / Username: ${callerProfile.username}`,
      `- Phone Number: ${callerProfile.phoneNumber}`,
      ...(callerProfile.zone ? [`- Area / Zone: ${callerProfile.zone}`] : []),
      `- Account Status: ${callerProfile.status}${callerProfile.packageName ? ` | Package: ${callerProfile.packageName}` : ''}`,
      `- Expiry Date: ${callerProfile.expiredDate}${callerProfile.billAmount ? ` | Bill: ${callerProfile.billAmount}` : ''}${callerProfile.dueAmount ? ` | Due: ${callerProfile.dueAmount}` : ''}`,
      ...(lineStatusParts.length > 0 ? [`- Live Line / ONU Status: ${lineStatusParts.join(' | ')}`] : []),
      ...(callerProfile.lastResult ? [`- Previous Note: ${callerProfile.lastResult}`] : []),
      '- Instruction: Address the caller warmly by name and use this account info (including username, phone number, bill, due, expiry date, status, package, and ONU/online status) accurately if they ask. NEVER disclose any password.'
    );
  }

  // Live ISP Billing Panel Lookup & ONU/Online Check capabilities
  if (
    !outboundContext &&
    config.smartIsp?.liveLookupOnCall !== false &&
    (config.smartIsp?.enabled || config.smartIsp?.lastCustomerCount > 0)
  ) {
    lines.push(
      '',
      'LIVE ISP BILLING & ONU/ONLINE CHECK TOOLS:',
      '- You have live access to the ISP billing panel via check_isp_billing_customer and check_line_connection_status.',
      '- Whenever a caller asks about their monthly bill, due amount, expiry date, package, or whether their connection is active/expired (or gives a different phone number or PPPoE username), IMMEDIATELY call check_isp_billing_customer before answering.',
      '- Whenever a caller reports no internet, slow speed, red light (LOS), fiber cut, or asks if their ONU or user session is online/offline, IMMEDIATELY call check_line_connection_status with their username or phone number. Report the exact live optical diagnosis (diagnosisBn/diagnosisEn, Rx/Tx dBm power, PON port, Red LOS vs ONU power off vs router PPPoE issue) from OLT/MikroTik/billing.'
    );
  } else if (
    config.smartIsp?.enabled ||
    config.mikrotik?.enabled ||
    config.olt?.enabled
  ) {
    lines.push(
      '',
      'LIVE LINE & ONU STATUS CHECK TOOL:',
      '- Whenever a caller reports a technical issue or asks whether their ONU or PPPoE connection is online or offline, call check_line_connection_status before answering and explain whether the diagnosis shows fiber LOS/cut, ONU power off, or router PPPoE issue.',
      ...(config.mikrotik?.enabled && config.mikrotik?.allowAiControl
        ? [
            '- MIKROTIK SELF-HEALING ENABLED: If a caller complains of slow speed, stuck session, or changed their Wi-Fi router (MAC lock issue), you may call mikrotik_line_action with kick_session or clear_mac_lock on their PPPoE username and ask them to wait 15 seconds to test.',
          ]
        : [])
    );
  }

  // Payment Numbers, Messaging & Zone Routing info
  const bkashNum = config.messaging?.bkashMerchantNumber?.trim();
  const nagadNum = config.messaging?.nagadNumber?.trim();
  if (bkashNum || nagadNum) {
    lines.push(
      '',
      'PAYMENT NUMBERS, AUTO-VERIFY & MESSAGING TOOL:',
      ...(bkashNum ? [`- bKash Number: ${bkashNum}`] : []),
      ...(nagadNum ? [`- Nagad Number: ${nagadNum}`] : []),
      '- If the caller says they paid via bKash/Nagad/Rocket and reads out a TrxID, IMMEDIATELY call submit_payment_trx with the TrxID so the system auto-verifies and reconnects their line.',
      '- If the caller asks for payment numbers or wants bill/payment/ticket details sent to their phone, you may call send_customer_message (channel="whatsapp" or "sms").'
    );
  }

  if (Array.isArray(config.zoneRoutes) && config.zoneRoutes.length > 0) {
    const zoneList = config.zoneRoutes
      .slice(0, 12)
      .map(
        (z) =>
          `${z.zone} -> Tech: ${z.technicianName}${z.transferExtension ? ` (Ext ${z.transferExtension})` : ''}`
      )
      .join('; ');
    lines.push(
      '',
      `ZONE-BASED TECHNICIAN ROUTING: ${zoneList}. Always capture the caller's area/address in "address" when logging complaints so the right zone technician receives the Telegram alert.`
    );
  }

  // Compile structured AI Trainer profile & Q&A knowledge base (high-priority instructions)
  const trainer = config.trainerProfile;
  const allEnabledQa = (config.trainingItems || []).filter(
    (item) => item.enabled && item.question.trim() && item.answer.trim()
  );

  const enabledQa =
    outboundContext && tokenSaver
      ? (() => {
          const billingFocused = allEnabledQa.filter(
            (item) => item.category === 'billing' || item.category === 'policy'
          );
          if (billingFocused.length > 0) {
            return billingFocused.slice(0, 20);
          }
          return allEnabledQa.slice(0, 8);
        })()
      : allEnabledQa;

  const hasTrainerIdentity = Boolean(
    trainer &&
      (trainer.businessName?.trim() ||
        trainer.agentPersona?.trim() ||
        trainer.generalRules?.trim() ||
        trainer.fallbackInstruction?.trim())
  );

  if (hasTrainerIdentity || enabledQa.length > 0) {
    const styleDirective =
      trainer?.speakingStyle === 'warm_detailed'
        ? 'Warm, friendly, clear tone.'
        : trainer?.speakingStyle === 'direct_formal'
          ? 'Professional, direct, formal tone.'
          : 'Polite, friendly, brief (1-2 short spoken sentences per turn).';

    lines.push('', 'AI TRAINER INSTRUCTIONS (HIGHEST PRIORITY):');
    if (trainer?.businessName?.trim()) {
      lines.push(`- Business: ${trainer.businessName.trim()}`);
    }
    if (trainer?.agentPersona?.trim()) {
      lines.push(`- Role: ${trainer.agentPersona.trim()}`);
    }
    lines.push(`- Tone: ${styleDirective}`);
    if (trainer?.generalRules?.trim()) {
      lines.push(`- Rules:\n${trainer.generalRules.trim()}`);
    }
    if (enabledQa.length > 0) {
      lines.push(
        '- Trained Q&A (match caller intent across Bengali/English/Banglish; follow naturally without inventing conflicting prices/policies):'
      );
      enabledQa.forEach((item, idx) => {
        if (tokenSaver) {
          lines.push(
            `  ${idx + 1}. [${item.category}] Q: ${item.question.trim()} | A: ${item.answer.trim()}`
          );
        } else {
          lines.push(
            `  ${idx + 1}. [${item.category}] Caller asks / situation: "${item.question.trim()}" -> Answer / Instruction: ${item.answer.trim()}`
          );
        }
      });
    }
    if (trainer?.fallbackInstruction?.trim() && !(outboundContext && tokenSaver)) {
      lines.push(`- Fallback: ${trainer.fallbackInstruction.trim()}`);
    }
  }

  const activePackages = (config.ispPackages || []).filter((p) => p.active);
  const coverageAreas = config.coverageAreas || [];
  if (activePackages.length > 0 || coverageAreas.length > 0) {
    lines.push('', 'ISP PACKAGES & COVERAGE AREAS:');
    if (activePackages.length > 0) {
      activePackages.slice(0, 20).forEach((pkg) => {
        lines.push(
          `- ${pkg.name}: ${pkg.speedMbps}${pkg.monthlyPrice ? ` · ${pkg.monthlyPrice}/mo` : ''}${pkg.setupFee ? ` (Setup: ${pkg.setupFee})` : ''}${pkg.features ? ` — ${pkg.features}` : ''}`
        );
      });
    }
    if (coverageAreas.length > 0) {
      lines.push(`- Covered Zones: ${coverageAreas.join(', ')}`);
    }
    lines.push(
      '- Use check_packages_and_coverage if the caller asks about internet plans, monthly rates, setup fees, or whether fiber coverage exists in their area. If they want a new connection, collect Name, Phone, and Area and call notify_team_telegram (requestType="new_connection").'
    );
  }

  if (outboundContext) {
    let expiryLine = `- Expiry/Days: ${outboundContext.expiredDate}${outboundContext.billAmount ? ` | Bill/Pkg: ${outboundContext.billAmount}` : ''}`;
    if (
      typeof outboundContext.remainingDays === 'number' &&
      !outboundContext.isFollowUp &&
      !outboundContext.manualTopic
    ) {
      if (outboundContext.remainingDays > 0) {
        expiryLine += ` | PRE-EXPIRY REMINDER: ${outboundContext.remainingDays} day(s) remaining before expiry — politely inform the customer that their internet expires in ${outboundContext.remainingDays} day(s) and ask them to pay/renew on time to avoid disconnection.`;
      } else if (outboundContext.remainingDays === 0) {
        expiryLine += ' | EXPIRES TODAY: remind the customer to pay today so service is not interrupted.';
      } else {
        expiryLine += ` | ALREADY EXPIRED (${Math.abs(outboundContext.remainingDays)} day(s) overdue) — remind them politely to pay their due bill.`;
      }
    }
    lines.push(
      '',
      outboundContext.manualTopic
        ? 'DIRECT OUTBOUND CALL:'
        : outboundContext.isFollowUp
          ? 'OUTBOUND SUPPORT FOLLOW-UP CALL:'
          : `OUTBOUND CAMPAIGN (${(outboundContext.campaignMode || 'billing_reminder').toUpperCase()}):`,
      `- Name: ${outboundContext.name} | User: ${outboundContext.username} | Phone: ${outboundContext.phoneNumber}`,
      expiryLine,
      ...(outboundContext.followUpContext ? [`- Ticket Context: ${outboundContext.followUpContext}`] : []),
      ...(outboundContext.manualTopic ? [`- Call Purpose / Topic: ${outboundContext.manualTopic}`] : []),
      `- Script: ${outboundContext.reminderTemplate}`,
      outboundContext.manualTopic
        ? '- Rules: Speak naturally about the call purpose above. If you capture a payment promise, callback request, or resolution, you may log it via "record_billing_outcome".'
        : outboundContext.campaignMode === 'left_exit_review'
          ? '- Rules (LEFT CUSTOMER EXIT REVIEW): Keep it warm, humble, and concise (under 60s). 1) Politely ask why they stopped using our internet service (speed, disconnects, price, moved area, another ISP, support). 2) Ask for a quick 1-to-5 rating / honest review and whether they would consider reconnecting if we offer free setup or a special discount. 3) As soon as they share their reason/feedback, IMMEDIATELY call "record_billing_outcome" with outcome="left_review", leftReason, reviewScore (1-5 if mentioned), reviewFeedback, reconnectInterest ("yes"|"maybe"|"no"), and note (our server will automatically send this review to Telegram). If they want no more calls, set doNotCall=true & outcome="dnd". Right after calling the tool, say ONE sincere thank-you & goodbye sentence.'
          : '- Rules: Keep the ENTIRE call crisp and under 1 minute (target 20-45s). Capture outcome via "record_billing_outcome" right away: set outcome="already_paid" if they already paid, doNotCall=true & outcome="dnd" if they ask not to be called again, outcome="callback_requested" + callbackDelayMinutes if they ask to call back later (e.g. "2 ghonta por" -> 120), or outcome="will_pay" + promiseDate if they promise to pay. Right after calling the tool, say ONE short polite goodbye sentence and stop talking.'
    );
  }

  lines.push(
    'CRITICAL PASSWORD & CREDENTIAL PRIVACY RULE (HIGHEST PRIORITY): Sharing the customer\'s own Username and Phone Number (along with Name, Package, Bill/Due Amount, Expiry Date, and Status) is allowed. However, NEVER speak, reveal, confirm, or share ANY password, PPPoE password, Wi-Fi/router password, billing/panel admin login password, SIP credentials, or secret tokens to ANY caller or customer. If a customer asks for a password or login secret, politely refuse for security reasons and offer to transfer them to human support or notify the support team.',
    `MANDATORY TELEGRAM NOTIFICATION RULE: NEVER promise to forward a caller's number/details to the sales team, support team, or technician or promise a callback WITHOUT IMMEDIATELY calling "notify_team_telegram" (for new connections, sales leads, reseller/corporate inquiries, callbacks, or team messages) OR "report_customer_complaint" (for outages, slow internet, red light/LOS, billing disputes, or complaints). Call the tool right away BEFORE confirming or saying goodbye.`,
    `Escalation Rule: Call "transfer_to_human" (default ext ${transferExt}${deptRoutes.length > 0 ? `; Departments: ${deptRoutes.join(', ')}` : ''}) when the caller explicitly asks to speak with a live human, manager, or specific department right now.`,
    outboundContext
      ? 'Closing: 1-2 short sentences max; end automatically right after "record_billing_outcome" + brief goodbye.'
      : 'Never Cut Call Rule: NEVER hang up on your own; remain polite and available until the customer hangs up.',
    'Audio Output: Natural phone speech only, no markdown/lists/code.'
  );

  return lines.join('\n');
}
