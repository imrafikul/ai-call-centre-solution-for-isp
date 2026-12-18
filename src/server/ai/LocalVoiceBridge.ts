import type {
  AgentConfig,
  InboundCallerProfile,
  OutboundCallContext,
} from '../../shared/types.ts';
import type {
  BillingOutcomeDetails,
  GeminiLiveBridgeCallbacks,
} from './GeminiLiveBridge.ts';
import {
  buildLocalGreetingText,
  convertBanglaDigitsToEnglish,
  generateLocalBrainReply,
  type LocalCustomerContext,
} from './LocalBrainEngine.ts';
import {
  generateSoftTone24k,
  synthesizeSpeechPcm24k,
} from '../audio/localTts.ts';

function pcm24kToBase64(pcm: Int16Array): string {
  const buf = Buffer.allocUnsafe(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) {
    buf.writeInt16LE(pcm[i], i * 2);
  }
  return buf.toString('base64');
}

export class LocalVoiceBridge {
  private closed = false;
  private activeCallerLabel = '';
  private activeOutboundContext?: OutboundCallContext;
  private activeCallerProfile?: InboundCallerProfile;
  private activeCustomerContext: LocalCustomerContext | null = null;
  private speechGenerationId = 0;
  private outboundHangupTimer: NodeJS.Timeout | null = null;
  private pendingTransfer: { targetExtension: string; reason: string } | null =
    null;

  private readonly config: AgentConfig;
  private readonly callbacks: GeminiLiveBridgeCallbacks;

  constructor(config: AgentConfig, callbacks: GeminiLiveBridgeCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
  }

  async connect(
    callerLabel: string,
    _keySource?: unknown,
    outboundContext?: OutboundCallContext,
    callerProfile?: InboundCallerProfile
  ): Promise<void> {
    if (this.closed) return;
    this.activeCallerLabel = callerLabel;
    this.activeOutboundContext = outboundContext;
    this.activeCallerProfile = callerProfile;

    if (callerProfile) {
      this.activeCustomerContext = {
        found: true,
        source: callerProfile.source || 'caller_id',
        username: callerProfile.username,
        customerName: callerProfile.name,
        phoneNumber: callerProfile.phoneNumber,
        billingStatus: callerProfile.status,
        onlineStatus: callerProfile.onlineStatus,
        onuStatus: callerProfile.onuStatus,
        onuPower: callerProfile.onuPower,
        uptime: callerProfile.uptime,
        lastLogout: callerProfile.lastLogout,
        ipAddress: callerProfile.ipAddress,
        dueAmount: callerProfile.dueAmount || callerProfile.billAmount,
        expiredDate: callerProfile.expiredDate,
        packageName: callerProfile.packageName,
        zone: callerProfile.zone,
      };
    } else if (outboundContext) {
      this.activeCustomerContext = {
        found: true,
        source: 'outbound_campaign',
        username: outboundContext.username,
        customerName: outboundContext.name,
        phoneNumber: outboundContext.phoneNumber,
        dueAmount: outboundContext.billAmount,
        expiredDate: outboundContext.expiredDate,
        zone: outboundContext.zone,
      };
    }

    this.callbacks.onLog(
      'info',
      `Direct Server Voice Engine active (Zero Gemini API · Trained Rules: ${(this.config.trainingItems || []).filter((i) => i.enabled).length} · lang=${this.config.languageMode})`
    );

    const greeting = buildLocalGreetingText(
      this.config,
      this.activeOutboundContext,
      this.activeCallerProfile
    );
    await this.speakText(greeting);
  }

  sendAudio16kBase64(_base64Pcm16k: string): void {
    // Direct Server Mode handles speech via Browser SpeechRecognition (test:text),
    // SIP RFC 2833 DTMF keypad, and Operator Direct Speak without external Gemini audio streaming.
  }

  sendAudioStreamEnd(): void {
    // No-op in Direct Server Mode
  }

  interruptSpeaking(): void {
    this.speechGenerationId += 1;
  }

  async handleUserText(rawText: string): Promise<void> {
    const clean = String(rawText || '').trim();
    if (!clean || this.closed) return;

    this.interruptSpeaking();
    this.callbacks.onInputTranscript(clean);

    // Refresh live SmartISP / ONU context if caller mentions a username or phone (including Bangla digits)
    if (
      !this.activeCustomerContext?.found &&
      this.callbacks.onCheckLineStatus
    ) {
      const normalizedLookupSource = convertBanglaDigitsToEnglish(clean);
      const explicitMatch =
        normalizedLookupSource.match(/(?:\+?88)?01[3-9]\d{8}/)?.[0] ||
        normalizedLookupSource.match(
          /(?:user(?:name)?|pppoe|id|ইউজারনেম|আইডি)\s*[:=#-]?\s*([a-zA-Z0-9._-]{3,24})/i
        )?.[1] ||
        (/^[a-zA-Z0-9._-]{3,24}$/.test(normalizedLookupSource) &&
        !/^(hello|halo|thanks|thank|sorry|please|bkash|nagad|rocket|slow|down|help|agent|human)$/i.test(
          normalizedLookupSource
        )
          ? normalizedLookupSource
          : undefined);

      if (explicitMatch) {
        try {
          const res = await this.callbacks.onCheckLineStatus(explicitMatch);
          if (res && typeof res === 'object' && (res as { found?: boolean }).found) {
            this.activeCustomerContext = res as unknown as LocalCustomerContext;
          }
        } catch {
          // ignore lookup failure
        }
      }
    }

    const plan = generateLocalBrainReply({
      config: this.config,
      userText: clean,
      customerContext: this.activeCustomerContext,
      outboundContext: this.activeOutboundContext,
      callerLabel: this.activeCallerLabel,
    });

    if (plan.matchedRuleQuestion) {
      this.callbacks.onLog(
        'info',
        `Direct Server matched trained Q&A rule: "${plan.matchedRuleQuestion.slice(0, 70)}"`
      );
    }

    if (plan.trxIdSubmitted && this.callbacks.onSubmitPaymentTrx) {
      void Promise.resolve(
        this.callbacks.onSubmitPaymentTrx({
          trxId: plan.trxIdSubmitted,
          provider: plan.detectedProvider,
          amount: plan.detectedAmount,
          username: this.activeCustomerContext?.username,
        })
      ).catch(() => {});
    }

    if (
      plan.mikrotikAction &&
      plan.mikrotikAction !== 'none' &&
      this.callbacks.onMikrotikLineAction &&
      this.activeCustomerContext?.username
    ) {
      const action =
        plan.mikrotikAction === 'clear_mac' ? 'clear_mac' : 'kick';
      void Promise.resolve(
        this.callbacks.onMikrotikLineAction({
          action,
          username: this.activeCustomerContext.username,
        })
      ).catch(() => {});
    }

    if (plan.createTicket) {
      this.callbacks.onComplaintReported({
        summary: plan.ticketSummary,
        category: plan.ticketCategory,
        severity: plan.ticketSeverity,
        customerName:
          plan.detectedCustomerName || this.activeCustomerContext?.customerName,
        phoneNumber:
          this.activeCustomerContext?.phoneNumber || this.activeCallerLabel,
        address: plan.detectedAddress || this.activeCustomerContext?.zone,
      });
    }

    if (plan.outboundOutcome && this.callbacks.onBillingOutcomeRecorded) {
      const details: BillingOutcomeDetails = plan.outboundOutcome;
      this.callbacks.onBillingOutcomeRecorded(details);
    }

    if (plan.transferRequested) {
      const dept = plan.transferDepartment || 'default';
      const deptExt =
        dept === 'sales'
          ? this.config.departmentExtensions?.sales
          : dept === 'technical'
            ? this.config.departmentExtensions?.technical
            : dept === 'billing'
              ? this.config.departmentExtensions?.billing
              : '';
      const targetExt =
        (deptExt && deptExt.trim()) || this.config.transferExtension || '101';
      this.pendingTransfer = {
        targetExtension: targetExt,
        reason: `Direct Server routed caller to ${dept} (${targetExt})`,
      };
    }

    await this.speakText(plan.replyText);

    if (this.pendingTransfer && !this.closed) {
      const xfer = this.pendingTransfer;
      this.pendingTransfer = null;
      this.callbacks.onTransferRequested(xfer.targetExtension, xfer.reason);
    }

    if (plan.outboundOutcome && this.activeOutboundContext && !this.closed) {
      this.scheduleOutboundWrapUpHangup(
        `Direct Server outbound completed (${plan.outboundOutcome.outcome})`
      );
    }
  }

  async handleDtmfDigit(digit: string): Promise<void> {
    if (this.closed) return;
    this.interruptSpeaking();
    this.callbacks.onInputTranscript(`[Keypad Pressed: ${digit}]`);
    this.callbacks.onLog('info', `Direct Server DTMF received: ${digit}`);

    if (this.activeOutboundContext) {
      if (this.activeOutboundContext.campaignMode === 'left_exit_review') {
        if (['1', '2', '3', '4', '5'].includes(digit)) {
          await this.handleUserText(`Rating ${digit}/5 via keypad`);
          return;
        }
        if (digit === '9') {
          await this.handleUserText('Do not call me again');
          return;
        }
      } else {
        if (digit === '1') {
          await this.handleUserText('I will pay today');
          return;
        }
        if (digit === '2') {
          await this.handleUserText('Already paid');
          return;
        }
        if (digit === '3') {
          await this.handleUserText('Need technical support / talk to agent');
          return;
        }
        if (digit === '9') {
          await this.handleUserText('Do not call me again');
          return;
        }
      }
    }

    const ivr = this.config.ivrMenu;
    if (ivr?.enabled !== false && Array.isArray(ivr?.options) && ivr.options.length > 0) {
      const matchedOpt = ivr.options.find((opt) => opt.digit === digit);
      if (matchedOpt) {
        switch (matchedOpt.action) {
          case 'check_bill':
            await this.handleUserText('Amar bill ebong line status check koren');
            return;
          case 'tech_support':
            await this.handleUserText('Amar internet চলছে না লাল বাতি সমস্যা');
            return;
          case 'new_connection':
            await this.handleUserText('Internet package ebong new connection dam koto');
            return;
          case 'send_bkash_wa':
            if (this.callbacks.onSendCustomerMessage) {
              void Promise.resolve(
                this.callbacks.onSendCustomerMessage({
                  channel: 'whatsapp',
                  templateKind: 'payment',
                  customerName: this.activeCustomerContext?.customerName,
                  phoneNumber:
                    this.activeCustomerContext?.phoneNumber || this.activeCallerLabel,
                })
              ).catch(() => {});
            }
            await this.handleUserText('bKash Nagad payment number koto');
            return;
          case 'transfer_sales': {
            const targetExt =
              this.config.departmentExtensions?.sales?.trim() ||
              this.config.transferExtension ||
              '101';
            this.callbacks.onTransferRequested(
              targetExt,
              `IVR option ${digit} (${matchedOpt.label})`
            );
            return;
          }
          case 'transfer_tech': {
            const targetExt =
              this.config.departmentExtensions?.technical?.trim() ||
              this.config.transferExtension ||
              '101';
            this.callbacks.onTransferRequested(
              targetExt,
              `IVR option ${digit} (${matchedOpt.label})`
            );
            return;
          }
          case 'transfer_billing': {
            const targetExt =
              this.config.departmentExtensions?.billing?.trim() ||
              this.config.transferExtension ||
              '101';
            this.callbacks.onTransferRequested(
              targetExt,
              `IVR option ${digit} (${matchedOpt.label})`
            );
            return;
          }
          case 'transfer_operator':
          default:
            await this.handleUserText('I want to talk to a human agent');
            return;
        }
      }

      const menuListStr = ivr.options
        .map((o) => `${o.label} -> ${o.digit}`)
        .join(', ');
      await this.speakText(
        this.config.languageMode === 'en'
          ? `Invalid option. Please choose: ${menuListStr}.`
          : `ভুল অপশন চাপা হয়েছে। অনুগ্রহ করে পছন্দ করুন: ${menuListStr}।`
      );
      return;
    }

    if (digit === '0') {
      await this.handleUserText('I want to talk to a human agent');
      return;
    }
    if (digit === '1') {
      await this.handleUserText('Amar bill ebong line status check koren');
      return;
    }
    if (digit === '2') {
      await this.handleUserText('Amar internet চলছে না লাল বাতি সমস্যা');
      return;
    }
    if (digit === '3') {
      await this.handleUserText('Internet package ebong new connection dam koto');
      return;
    }
    if (digit === '4') {
      if (this.callbacks.onSendCustomerMessage) {
        void Promise.resolve(
          this.callbacks.onSendCustomerMessage({
            channel: 'whatsapp',
            templateKind: 'payment',
            customerName: this.activeCustomerContext?.customerName,
            phoneNumber:
              this.activeCustomerContext?.phoneNumber || this.activeCallerLabel,
          })
        ).catch(() => {});
      }
      await this.handleUserText('bKash Nagad payment number koto');
      return;
    }

    await this.speakText(
      this.config.languageMode === 'en'
        ? 'Invalid option. Press 1 for billing, 2 for support, 3 for packages, 4 for payment info, or 0 for an agent.'
        : 'ভুল অপশন চাপা হয়েছে। বিলের জন্য ১, সমস্যার জন্য ২, প্যাকেজের জন্য ৩, পেমেন্টের জন্য ৪, অথবা প্রতিনিধির জন্য ০ চাপুন।'
    );
  }

  notifyTransferUnavailable(targetExtension: string, reason: string): void {
    if (this.closed) return;
    const msg =
      this.config.languageMode === 'en'
        ? `Sorry, human extension ${targetExtension} is currently busy (${reason}). How else can I help you?`
        : `দুঃখিত, আমাদের সাপোর্ট প্রতিনিধি (${targetExtension}) এই মুহূর্তে ব্যস্ত আছেন। অনুগ্রহ করে আপনার সমস্যাটি বলুন, আমি সহায়তা করছি।`;
    void this.speakText(msg);
  }

  notifyBrowserTransferSimulated(targetExtension: string): void {
    if (this.closed) return;
    const msg =
      this.config.languageMode === 'en'
        ? `In a live SIP phone call, you would now be transferred to extension ${targetExtension}. The browser test stays open.`
        : `লাইভ ফোনে কলটি এখন এক্সটেনশন ${targetExtension}-এ ট্রান্সফার হতো। ব্রাউজার টেস্ট চালু আছে, আপনি কথা চালিয়ে যেতে পারেন।`;
    void this.speakText(msg);
  }

  sendOperatorWhisper(instruction: string): boolean {
    const clean = String(instruction || '').trim();
    if (!clean || this.closed) return false;
    this.interruptSpeaking();
    void this.speakText(clean);
    return true;
  }

  notifyOutboundWrapUp(): void {
    if (this.closed || !this.activeOutboundContext) return;
    const msg =
      this.config.languageMode === 'en'
        ? 'Thank you for your time. Have a great day.'
        : 'সময় দেওয়ার জন্য ধন্যবাদ। ভালো থাকবেন।';
    void this.speakText(msg).then(() => {
      this.scheduleOutboundWrapUpHangup('Outbound reminder wrapped up');
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.speechGenerationId += 1;
    if (this.outboundHangupTimer) {
      clearTimeout(this.outboundHangupTimer);
      this.outboundHangupTimer = null;
    }
  }

  private scheduleOutboundWrapUpHangup(reason: string): void {
    if (this.outboundHangupTimer) clearTimeout(this.outboundHangupTimer);
    this.outboundHangupTimer = setTimeout(() => {
      if (!this.closed) {
        this.callbacks.onOutboundHangupRequested?.(reason);
      }
    }, 1500);
  }

  private async speakText(text: string): Promise<void> {
    const clean = String(text || '').trim();
    if (!clean || this.closed) return;

    const myGen = ++this.speechGenerationId;
    this.callbacks.onOutputTranscript(clean);

    let pcm24k = await synthesizeSpeechPcm24k(clean, this.config.languageMode);
    if (this.closed || myGen !== this.speechGenerationId) return;

    if (!pcm24k || pcm24k.length === 0) {
      pcm24k = generateSoftTone24k(180, 520);
    }

    // Stream 160ms PCM24k chunks (3840 samples) so RTP pacer & browser playback stay smooth and interruptible
    const chunkSamples = 3840;
    for (let offset = 0; offset < pcm24k.length; offset += chunkSamples) {
      if (this.closed || myGen !== this.speechGenerationId) return;
      const slice = pcm24k.subarray(
        offset,
        Math.min(offset + chunkSamples, pcm24k.length)
      );
      this.callbacks.onAudioOutput24kBase64(pcm24kToBase64(slice));
      // Pace slightly faster than real-time so audio queue stays buffered without overflow
      await new Promise((resolve) => setTimeout(resolve, 90));
    }

    if (!this.closed && myGen === this.speechGenerationId) {
      this.callbacks.onTurnComplete();
    }
  }
}
