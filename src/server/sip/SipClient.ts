import dgram from 'dgram';
import dns from 'dns';
import net from 'net';
import os from 'os';
import crypto from 'crypto';
import type { AgentConfig, SipRegistrationState } from '../../shared/types.ts';
import {
  buildSdpAnswer,
  buildSdpOffer,
  parseSdp,
  type ParsedSdp,
} from './sdp.ts';

export interface SipMessage {
  isResponse: boolean;
  statusCode?: number;
  reasonPhrase?: string;
  method?: string;
  requestUri?: string;
  headers: Record<string, string[]>;
  body: string;
}

export interface IncomingInviteContext {
  callId: string;
  callerUri: string;
  callerNumber: string;
  fromHeader: string;
  toHeader: string;
  toTag: string;
  viaHeaders: string[];
  cseqHeader: string;
  contactUri: string;
  remoteSignalingIp: string;
  remoteSignalingPort: number;
  sdp: ParsedSdp;
  rawInvite: SipMessage;
}

export type IncomingCallHandlerResult =
  | {
      rtpPort: number;
      advertisedIp: string;
    }
  | {
      rejectCode: number;
      rejectReason: string;
    }
  | null;

export interface SipClientCallbacks {
  onStatusChange: (
    state: SipRegistrationState,
    message: string,
    meta: {
      natExternalAddress: string | null;
      localBindAddress: string | null;
      lastRegisterAt: string | null;
      lastKeepAliveAt: string | null;
    }
  ) => void;
  onIncomingCall: (
    invite: IncomingInviteContext
  ) => Promise<IncomingCallHandlerResult>;
  onCallAck: (callId: string, ackSdp?: ParsedSdp) => void;
  onCallReInvite?: (callId: string, reInviteSdp: ParsedSdp) => void;
  onCallHoldChange?: (callId: string, onHold: boolean) => void;
  onCallEnded: (callId: string, reason: string) => void;
  onTransferResult: (callId: string, success: boolean, detail: string) => void;
  onLog: (
    source: 'SIP' | 'NAT',
    level: 'info' | 'warn' | 'error',
    message: string
  ) => void;
}

interface ActiveDialog {
  callId: string;
  remoteTargetUri: string;
  fromHeader: string; // Our local To/From swapped for in-dialog requests
  toHeader: string;
  localCSeq: number;
  remoteIp: string;
  remotePort: number;
  answered: boolean;
  routeSet: string[];
  codec?: 'PCMU' | 'PCMA';
  payloadType?: number;
  telephoneEventPt?: number | null;
  lastInviteCSeq?: string;
  last200OkRaw?: string;
  lastRtpPort?: number;
  transferPending?: boolean;
  referPending?: {
    referTo: string;
    referredBy: string;
    cseqNum: number;
    branch: string;
    authRetries: number;
  };
}

export type OutboundInviteResult =
  | {
      ok: true;
      callId: string;
      sdp: ParsedSdp;
      remoteIp: string;
      remotePort: number;
    }
  | {
      ok: false;
      status: 'no_answer' | 'busy' | 'failed' | 'cancelled';
      reason: string;
    };

interface OutboundInviteState {
  callId: string;
  targetNumber: string;
  targetUri: string;
  fromHeader: string;
  toHeader: string;
  branch: string;
  localCSeq: number;
  rtpPort: number;
  sdpOffer: string;
  authRetries: number;
  ringTimeoutTimer: NodeJS.Timeout | null;
  cancelled: boolean;
  settled: boolean;
  onRinging?: () => void;
  resolve: (result: OutboundInviteResult) => void;
}

export class SipClient {
  private udpSocket: dgram.Socket | null = null;
  private tcpSocket: net.Socket | null = null;
  private tcpBuffer = '';
  private config: AgentConfig;

  private localIp = '127.0.0.1';
  private localPort = 0;
  private lastBoundUdpPort = 0;
  private udpSocketHealthy = false;
  private natIp: string | null = null;
  private natPort: number | null = null;
  private stunIp: string | null = null;
  private symmetricNat = false;
  private pbxRportConfirmed = false;

  private regCallId = generateId();
  private regFromTag = generateTag();
  private regCSeq = 1;
  private regAuthRetries = 0;
  private optionsCSeq = 1;

  private state: SipRegistrationState = 'unconfigured';
  private statusMessage = 'Waiting for SIP trunk credentials';
  private lastRegisterAt: string | null = null;
  private lastKeepAliveAt: string | null = null;

  private registerTimer: NodeJS.Timeout | null = null;
  private regTimeoutTimer: NodeJS.Timeout | null = null;
  private regRetryCount = 0;
  private regRefreshPending = false;
  private regRefreshSentAtMs = 0;
  private consecutiveRegisterFailures = 0;
  private stateEnteredAtMs = Date.now();
  private grantedExpiresSec = 120;
  private lastRegisterSuccessMs = 0;
  private lastInboundSipMs = 0;
  private lastNatReRegisterAtMs = 0;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private natCrlfTimer: NodeJS.Timeout | null = null;
  private awaitingOptionsReply = false;
  private optionsEverReplied = false;
  private missedOptionsCount = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private pendingTransportRestart = false;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private lastWatchdogTickMs = Date.now();
  private running = false;
  private resolvedSipIp: string | null = null;
  private dnsFailureActive = false;
  private lastDnsErrorKey: string | null = null;

  private dialogs = new Map<string, ActiveDialog>();
  private pendingIncomingInvites = new Map<
    string,
    {
      cancelRequested: boolean;
      ringingRaw: string;
      viaHeaders: string[];
      fromHeader: string;
      toHeader: string;
      cseqHeader: string;
      remoteIp: string;
      remotePort: number;
    }
  >();
  private lastRegisteredContactAddr: string | null = null;
  private outboundCalls = new Map<string, OutboundInviteState>();
  private readonly callbacks: SipClientCallbacks;

  constructor(initialConfig: AgentConfig, callbacks: SipClientCallbacks) {
    this.config = initialConfig;
    this.callbacks = callbacks;
  }

  hasDialog(callId: string): boolean {
    const matched = this.findDialogKey(callId);
    return Boolean(matched) || this.pendingIncomingInvites.has(callId);
  }

  private findDialogKey(callId: string): string | null {
    if (!callId) return null;
    if (this.dialogs.has(callId)) return callId;
    const norm = callId.trim().toLowerCase();
    for (const key of this.dialogs.keys()) {
      if (key.trim().toLowerCase() === norm) {
        return key;
      }
    }
    return null;
  }

  hasActiveCalls(): boolean {
    return (
      this.dialogs.size > 0 ||
      this.outboundCalls.size > 0 ||
      this.pendingIncomingInvites.size > 0
    );
  }

  requestGracefulRestart(): void {
    if (!this.running) return;
    if (this.hasActiveCalls()) {
      this.pendingTransportRestart = true;
      this.callbacks.onLog(
        'SIP',
        'info',
        'Active SIP call in progress — deferring SIP transport reload until call finishes'
      );
      return;
    }
    this.pendingTransportRestart = false;
    void this.start(this.config);
  }

  getAdvertisedIp(): string {
    return this.config.publicIp || this.natIp || this.stunIp || this.localIp;
  }

  /**
   * Always advertise our real routable external IP (explicit publicIp, PBX-confirmed received IP,
   * or STUN-observed public IP) so remote PBXs never drop private/link-local 169.254.x.x SDP.
   */
  getSdpAdvertisedIp(): string {
    return this.config.publicIp || this.natIp || this.stunIp || this.localIp;
  }

  getAdvertisedPort(): number {
    return this.natPort || this.localPort;
  }

  getStatusSnapshot() {
    return {
      sipState: this.state,
      sipStatusMessage: this.statusMessage,
      natExternalAddress:
        this.natIp && this.natPort
          ? `${this.natIp}:${this.natPort}`
          : this.config.publicIp
            ? `${this.config.publicIp}:${this.localPort}`
            : null,
      localBindAddress: this.localPort
        ? `${this.localIp}:${this.localPort}`
        : null,
      lastRegisterAt: this.lastRegisterAt,
      lastKeepAliveAt: this.lastKeepAliveAt,
    };
  }

  updateConfig(newConfig: AgentConfig): void {
    if (newConfig.sipDomain !== this.config.sipDomain) {
      this.resolvedSipIp = null;
      this.dnsFailureActive = false;
      this.lastDnsErrorKey = null;
      this.reconnectAttempts = 0;
    }
    this.config = newConfig;
  }

  private async resolveSipTarget(domain: string): Promise<string> {
    const clean = domain.trim();
    if (net.isIP(clean) !== 0) {
      this.dnsFailureActive = false;
      this.lastDnsErrorKey = null;
      return clean;
    }
    try {
      const res = await dns.promises.lookup(clean, { family: 4 });
      this.dnsFailureActive = false;
      this.lastDnsErrorKey = null;
      return res.address;
    } catch (err) {
      this.dnsFailureActive = true;
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code || 'DNS_ERROR')
          : 'DNS_ERROR';
      const wrapped = new Error(
        `Cannot resolve SIP domain "${clean}" (${code}). Check domain spelling in Configuration (e.g. .com vs .co).`
      ) as Error & { isDnsError?: boolean; dnsCode?: string };
      wrapped.isDnsError = true;
      wrapped.dnsCode = code;
      throw wrapped;
    }
  }

  async start(newConfig?: AgentConfig): Promise<void> {
    if (newConfig) {
      this.config = newConfig;
    }

    // Never tear down sockets or dialogs while an active call is in progress
    if (this.running && this.hasActiveCalls()) {
      this.pendingTransportRestart = true;
      this.callbacks.onLog(
        'SIP',
        'info',
        'Preserving active SIP call — deferring transport reset until call completes'
      );
      return;
    }

    const preservePreviousRegIdentity =
      this.running &&
      this.config.sipTransport === 'UDP' &&
      this.udpSocketHealthy &&
      Boolean(this.udpSocket);

    await this.stop(false, false);

    if (!this.config.sipDomain || !this.config.sipUsername) {
      this.updateState('unconfigured', 'Enter SIP Domain and Extension Username to register');
      return;
    }

    this.running = true;
    this.pendingTransportRestart = false;
    if (!preservePreviousRegIdentity) {
      this.regCallId = generateId();
      this.regFromTag = generateTag();
      this.regCSeq = 1;
    }
    this.regAuthRetries = 0;
    this.regRetryCount = 0;
    this.consecutiveRegisterFailures = 0;
    this.natIp = null;
    this.natPort = null;
    this.stunIp = null;
    this.symmetricNat = false;
    this.pbxRportConfirmed = false;
    this.optionsEverReplied = false;

    this.localIp = detectLocalIp();

    this.updateState(
      'registering',
      `Connecting to ${this.config.sipDomain}:${this.config.sipPort} (${this.config.sipTransport})...`
    );

    try {
      this.resolvedSipIp = await this.resolveSipTarget(this.config.sipDomain);

      if (this.config.sipTransport === 'TCP') {
        await this.startTcpTransport();
      } else {
        await this.startUdpTransport();
      }

      // Probe multiple STUN servers to distinguish Cone NAT from Symmetric NAT
      if (this.config.sipTransport === 'UDP' && !this.config.publicIp) {
        await this.refreshNatDiscovery();
      }

      this.sendRegister();

      // Lightweight RFC 5626 CRLF NAT pinhole heartbeat every 7s during active calls (14s idle) so CGNAT/firewalls never drop inbound BYE
      let crlfIdleToggle = false;
      this.natCrlfTimer = setInterval(() => {
        if (!this.running) return;
        const activeCall = this.hasActiveCalls();
        crlfIdleToggle = !crlfIdleToggle;
        if (!activeCall && crlfIdleToggle) return;
        if (this.config.sipTransport === 'UDP' && this.udpSocket && this.udpSocketHealthy) {
          this.sendRaw('\r\n\r\n', this.config.sipDomain, this.config.sipPort);
        } else if (
          this.config.sipTransport === 'TCP' &&
          this.tcpSocket &&
          !this.tcpSocket.destroyed &&
          this.tcpSocket.writable
        ) {
          this.sendRaw('\r\n\r\n', this.config.sipDomain, this.config.sipPort);
        }
      }, 7_000);

      // Respect configured keepAliveIntervalSec (15s..45s) instead of flooding PBX every 10-18s
      const keepAliveMs =
        Math.max(15, Math.min(this.config.keepAliveIntervalSec || 25, 45)) * 1000;
      this.awaitingOptionsReply = false;
      this.missedOptionsCount = 0;
      this.keepAliveTimer = setInterval(() => {
        if (this.running) {
          this.sendOptionsKeepAlive();
        }
      }, keepAliveMs);

      // Watchdog ensures SIP recovers gracefully in-place without dropping active calls
      this.lastWatchdogTickMs = Date.now();
      this.watchdogTimer = setInterval(() => {
        this.runRegistrationWatchdog();
      }, 10_000);
    } catch (err) {
      const errObj = err as Error & { isDnsError?: boolean; dnsCode?: string };
      const message = errObj?.message || String(err);
      if (errObj?.isDnsError) {
        const errorKey = `${this.config.sipDomain}:${errObj.dnsCode || 'DNS_ERROR'}`;
        if (this.lastDnsErrorKey !== errorKey) {
          this.lastDnsErrorKey = errorKey;
          this.callbacks.onLog('SIP', 'info', message);
        }
        this.updateState('failed', message);
        this.scheduleReconnect(60_000, true);
        return;
      }
      this.callbacks.onLog('SIP', 'error', `SIP transport start failed: ${message}`);
      this.updateState('failed', `Transport error: ${message}`);
      this.scheduleReconnect();
    }
  }

  async stop(emitStopped = true, sendUnregister = emitStopped): Promise<void> {
    this.running = false;
    this.regRefreshPending = false;
    this.pendingTransportRestart = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.registerTimer) {
      clearTimeout(this.registerTimer);
      this.registerTimer = null;
    }
    if (this.regTimeoutTimer) {
      clearTimeout(this.regTimeoutTimer);
      this.regTimeoutTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.natCrlfTimer) {
      clearInterval(this.natCrlfTimer);
      this.natCrlfTimer = null;
    }

    // Only send Expires: 0 unregister on explicit shutdown/stop, never during auto-reconnect
    if (
      sendUnregister &&
      this.state === 'registered' &&
      (this.udpSocket || this.tcpSocket)
    ) {
      try {
        this.sendRegister(undefined, 0);
      } catch {
        // ignore unregister errors on shutdown
      }
    }

    for (const [callId, ob] of this.outboundCalls.entries()) {
      if (ob.ringTimeoutTimer) {
        clearTimeout(ob.ringTimeoutTimer);
        ob.ringTimeoutTimer = null;
      }
      if (!ob.settled) {
        this.cancelOutboundCall(callId);
        ob.settled = true;
        ob.resolve({
          ok: false,
          status: 'cancelled',
          reason: 'SIP transport stopped',
        });
      }
    }
    this.outboundCalls.clear();
    this.dialogs.clear();
    this.pendingIncomingInvites.clear();
    this.lastRegisteredContactAddr = null;

    if (this.udpSocket) {
      this.udpSocketHealthy = false;
      try {
        this.udpSocket.close();
      } catch {
        // ignore
      }
      this.udpSocket = null;
    }

    if (this.tcpSocket) {
      try {
        this.tcpSocket.destroy();
      } catch {
        // ignore
      }
      this.tcpSocket = null;
      this.tcpBuffer = '';
    }

    this.localPort = 0;

    if (emitStopped) {
      this.lastBoundUdpPort = 0;
      this.updateState('stopped', 'SIP registration stopped');
    }
  }

  private maybeRunDeferredRestart(): void {
    if (!this.pendingTransportRestart || !this.running) return;
    if (this.hasActiveCalls()) return;
    this.pendingTransportRestart = false;
    this.callbacks.onLog(
      'SIP',
      'info',
      'Active SIP call completed — applying deferred SIP transport update'
    );
    void this.start(this.config);
  }

  private async recoverRegistrationInPlace(reason: string): Promise<void> {
    if (!this.running || !this.config.sipDomain || !this.config.sipUsername) return;

    // On UDP with a healthy bound socket, re-register IN-PLACE without closing socket or changing port
    if (this.config.sipTransport === 'UDP' && this.udpSocket && this.udpSocketHealthy) {
      this.regRefreshPending = false;
      if (this.regTimeoutTimer) {
        clearTimeout(this.regTimeoutTimer);
        this.regTimeoutTimer = null;
      }
      this.regAuthRetries = 0;
      this.regRetryCount = 0;
      try {
        this.resolvedSipIp = await this.resolveSipTarget(this.config.sipDomain);
      } catch {
        // keep last resolved IP if transient DNS blip during active call
      }
      if (!this.config.publicIp && !this.pbxRportConfirmed) {
        await this.refreshNatDiscovery();
      }
      if (!this.running) return;
      this.callbacks.onLog('SIP', 'info', `${reason} (in-place on port ${this.localPort})`);
      this.sendRegister();
      return;
    }

    if (this.hasActiveCalls()) {
      this.pendingTransportRestart = true;
      this.callbacks.onLog(
        'SIP',
        'warn',
        `${reason} — active call running, deferring transport reset until call ends`
      );
      return;
    }

    void this.start(this.config);
  }

  private scheduleReconnect(delayOverrideMs?: number, silent = false): void {
    if (!this.running || this.reconnectTimer) return;
    const backoffMs =
      delayOverrideMs ??
      Math.min(30_000, 3500 * Math.pow(1.5, Math.min(this.reconnectAttempts, 5)));
    this.reconnectAttempts++;
    const delaySec = Math.round(backoffMs / 1000);
    if (!silent) {
      this.callbacks.onLog(
        'SIP',
        'info',
        `Scheduling automatic SIP recovery in ${delaySec}s without closing bound port`
      );
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.running) return;
      if (
        this.config.sipTransport === 'UDP' &&
        this.udpSocket &&
        this.udpSocketHealthy &&
        !this.dnsFailureActive
      ) {
        void this.recoverRegistrationInPlace('Running scheduled in-place SIP re-REGISTER');
        return;
      }
      if (this.hasActiveCalls()) {
        this.pendingTransportRestart = true;
        return;
      }
      void this.start(this.config);
    }, backoffMs);
  }

  private runRegistrationWatchdog(): void {
    if (!this.running) return;

    const now = Date.now();
    const tickGapMs = now - this.lastWatchdogTickMs;
    this.lastWatchdogTickMs = now;

    // Detect dead TCP socket immediately (defer teardown if call active)
    if (
      this.config.sipTransport === 'TCP' &&
      (!this.tcpSocket || this.tcpSocket.destroyed || !this.tcpSocket.writable)
    ) {
      if (this.hasActiveCalls()) {
        this.pendingTransportRestart = true;
        return;
      }
      this.callbacks.onLog(
        'SIP',
        'warn',
        'Watchdog detected dead SIP TCP socket — reconnecting cleanly'
      );
      void this.start(this.config);
      return;
    }

    // Detect dead UDP socket (closed unexpectedly)
    if (this.config.sipTransport === 'UDP' && (!this.udpSocket || !this.udpSocketHealthy)) {
      if (this.hasActiveCalls()) {
        this.pendingTransportRestart = true;
        return;
      }
      this.callbacks.onLog(
        'SIP',
        'warn',
        'Watchdog detected closed SIP UDP socket — restoring transport'
      );
      void this.start(this.config);
      return;
    }

    // Detect OS/container pause or CPU throttle gap (>24s between 10s ticks)
    if (tickGapMs > 24_000) {
      this.callbacks.onLog(
        'NAT',
        'warn',
        `Detected ${Math.round(tickGapMs / 1000)}s timer stall — refreshing SIP REGISTER in-place`
      );
      this.regRefreshPending = false;
      this.regAuthRetries = 0;
      this.regRetryCount = 0;
      if (this.config.sipTransport === 'UDP' && !this.config.publicIp && !this.pbxRportConfirmed) {
        void this.refreshNatDiscovery().then(() => {
          if (this.running) this.sendRegister();
        });
      } else {
        this.sendRegister();
      }
      return;
    }

    // Recover stuck REGISTER in-place instead of tearing down socket/dialogs
    if (this.regRefreshPending && this.regRefreshSentAtMs > 0 && now - this.regRefreshSentAtMs > 24_000) {
      this.regRefreshPending = false;
      void this.recoverRegistrationInPlace('Watchdog cleared stuck REGISTER refresh');
      return;
    }

    if (this.state === 'registering' && now - this.stateEnteredAtMs > 30_000) {
      void this.recoverRegistrationInPlace('Watchdog retrying stalled SIP registration');
      return;
    }

    if (this.state === 'registered' && !this.regRefreshPending) {
      const elapsedMs = now - this.lastRegisterSuccessMs;
      const renewThresholdMs =
        Math.max(20, Math.min(55, Math.floor(this.grantedExpiresSec * 0.6))) * 1000;
      if (this.lastRegisterSuccessMs > 0 && elapsedMs >= renewThresholdMs) {
        this.callbacks.onLog(
          'SIP',
          'info',
          `Watchdog triggering proactive REGISTER refresh (${Math.round(elapsedMs / 1000)}s since last OK)`
        );
        this.regAuthRetries = 0;
        this.regRetryCount = 0;
        this.sendRegister();
      }
      return;
    }

    if (this.state === 'failed' && !this.reconnectTimer) {
      this.scheduleReconnect(
        this.dnsFailureActive ? 60_000 : 5000,
        this.dnsFailureActive
      );
    }
  }

  hangupCall(callId: string): void {
    const dialog = this.dialogs.get(callId);
    if (!dialog) return;

    const branch = generateBranch();
    const cseq = ++dialog.localCSeq;
    const transport = this.config.sipTransport;
    const advertisedIp = this.getAdvertisedIp();
    const advertisedPort = this.getAdvertisedPort();

    const lines = [
      `BYE ${dialog.remoteTargetUri} SIP/2.0`,
      `Via: SIP/2.0/${transport} ${advertisedIp}:${advertisedPort};branch=${branch};rport`,
      ...dialog.routeSet.map((r) => `Route: ${r}`),
      `Max-Forwards: 70`,
      `From: ${dialog.fromHeader}`,
      `To: ${dialog.toHeader}`,
      `Call-ID: ${dialog.callId}`,
      `CSeq: ${cseq} BYE`,
      `User-Agent: AI-SIP-Voice-Agent/1.0`,
      `Content-Length: 0`,
      '',
      '',
    ];

    this.sendRaw(lines.join('\r\n'), dialog.remoteIp, dialog.remotePort);
    this.dialogs.delete(callId);
    this.callbacks.onLog('SIP', 'info', `Sent BYE for call ${callId}`);
    this.maybeRunDeferredRestart();
  }

  transferCall(callId: string, targetExtension: string): boolean {
    const dialog = this.dialogs.get(callId);
    if (!dialog) {
      this.callbacks.onLog(
        'SIP',
        'warn',
        `Cannot transfer call ${callId}: no active SIP dialog`
      );
      return false;
    }

    const cleanTarget = targetExtension.replace(/[^a-zA-Z0-9+@._-]/g, '');
    if (!cleanTarget) return false;

    const referTo = cleanTarget.includes('@')
      ? `<sip:${cleanTarget}>`
      : `<sip:${cleanTarget}@${this.config.sipDomain}>`;
    const referredBy = `<sip:${this.config.sipUsername}@${this.config.sipDomain}>`;

    dialog.transferPending = true;
    dialog.referPending = {
      referTo,
      referredBy,
      cseqNum: ++dialog.localCSeq,
      branch: generateBranch(),
      authRetries: 0,
    };

    this.sendReferRequest(dialog);
    this.callbacks.onLog(
      'SIP',
      'info',
      `Sent REFER for call ${callId} -> ${referTo}`
    );
    return true;
  }

  private sendReferRequest(dialog: ActiveDialog, authHeaderLine?: string): void {
    if (!dialog.referPending) return;
    const transport = this.config.sipTransport;
    const advertisedIp = this.getAdvertisedIp();
    const advertisedPort = this.getAdvertisedPort();

    const lines = [
      `REFER ${dialog.remoteTargetUri} SIP/2.0`,
      `Via: SIP/2.0/${transport} ${advertisedIp}:${advertisedPort};branch=${dialog.referPending.branch};rport`,
      ...dialog.routeSet.map((r) => `Route: ${r}`),
      `Max-Forwards: 70`,
      `From: ${dialog.fromHeader}`,
      `To: ${dialog.toHeader}`,
      `Call-ID: ${dialog.callId}`,
      `CSeq: ${dialog.referPending.cseqNum} REFER`,
      `Contact: <sip:${this.config.sipUsername}@${advertisedIp}:${advertisedPort};transport=${transport.toLowerCase()}>`,
      `Refer-To: ${dialog.referPending.referTo}`,
      `Referred-By: ${dialog.referPending.referredBy}`,
      `User-Agent: AI-SIP-Voice-Agent/1.0`,
    ];

    if (authHeaderLine) {
      lines.push(authHeaderLine);
    }

    lines.push('Content-Length: 0', '', '');
    this.sendRaw(lines.join('\r\n'), dialog.remoteIp, dialog.remotePort);
  }

  makeOutboundCall(params: {
    callId: string;
    targetNumber: string;
    rtpPort: number;
    advertisedIp: string;
    ringTimeoutSec: number;
    onRinging?: () => void;
  }): Promise<OutboundInviteResult> {
    if (this.state !== 'registered' || (!this.udpSocket && !this.tcpSocket)) {
      return Promise.resolve({
        ok: false,
        status: 'failed',
        reason: 'SIP extension is not registered.',
      });
    }

    const cleanTarget = params.targetNumber.replace(/[^0-9+*#a-zA-Z._-]/g, '');
    if (!cleanTarget) {
      return Promise.resolve({
        ok: false,
        status: 'failed',
        reason: 'Invalid destination phone number.',
      });
    }

    const domain = this.config.sipDomain;
    const user = this.config.sipUsername;
    const targetUri = `sip:${cleanTarget}@${domain}`;
    const fromHeader = `<sip:${user}@${domain}>;tag=${generateTag()}`;
    const toHeader = `<${targetUri}>`;
    const sdpOffer = buildSdpOffer({
      advertisedIp: params.advertisedIp || this.getAdvertisedIp(),
      rtpPort: params.rtpPort,
      sessionId: String(Math.floor(Date.now() / 1000)),
    });

    return new Promise((resolve) => {
      const ob: OutboundInviteState = {
        callId: params.callId,
        targetNumber: cleanTarget,
        targetUri,
        fromHeader,
        toHeader,
        branch: generateBranch(),
        localCSeq: 1,
        rtpPort: params.rtpPort,
        sdpOffer,
        authRetries: 0,
        ringTimeoutTimer: null,
        cancelled: false,
        settled: false,
        onRinging: params.onRinging,
        resolve,
      };

      const timeoutMs = Math.max(10, Math.min(60, params.ringTimeoutSec)) * 1000;
      ob.ringTimeoutTimer = setTimeout(() => {
        if (!ob.settled) {
          this.callbacks.onLog(
            'SIP',
            'warn',
            `Outbound call to ${cleanTarget} timed out after ${params.ringTimeoutSec}s`
          );
          this.cancelOutboundCall(ob.callId);
        }
      }, timeoutMs);

      this.outboundCalls.set(ob.callId, ob);
      this.sendOutboundInvite(ob);
      this.callbacks.onLog(
        'SIP',
        'info',
        `Dialing outbound INVITE -> ${targetUri} (RTP ${params.rtpPort})`
      );
    });
  }

  cancelOutboundCall(callId: string): void {
    const ob = this.outboundCalls.get(callId);
    if (!ob || ob.settled) return;

    ob.cancelled = true;
    if (ob.ringTimeoutTimer) {
      clearTimeout(ob.ringTimeoutTimer);
      ob.ringTimeoutTimer = null;
    }

    const transport = this.config.sipTransport;
    const advertisedIp = this.getAdvertisedIp();
    const advertisedPort = this.getAdvertisedPort();

    const cancelMsg = [
      `CANCEL ${ob.targetUri} SIP/2.0`,
      `Via: SIP/2.0/${transport} ${advertisedIp}:${advertisedPort};branch=${ob.branch};rport`,
      `Max-Forwards: 70`,
      `From: ${ob.fromHeader}`,
      `To: ${ob.toHeader}`,
      `Call-ID: ${ob.callId}`,
      `CSeq: ${ob.localCSeq} CANCEL`,
      `User-Agent: AI-SIP-Voice-Agent/1.0`,
      `Content-Length: 0`,
      '',
      '',
    ].join('\r\n');

    this.sendRaw(cancelMsg, this.config.sipDomain, this.config.sipPort);
    this.callbacks.onLog('SIP', 'info', `Sent CANCEL for outbound call ${ob.targetNumber}`);

    setTimeout(() => {
      if (!ob.settled) {
        ob.settled = true;
        this.outboundCalls.delete(ob.callId);
        ob.resolve({
          ok: false,
          status: 'cancelled',
          reason: 'Call cancelled or no answer',
        });
        this.maybeRunDeferredRestart();
      }
    }, 1800);
  }

  private sendOutboundInvite(
    ob: OutboundInviteState,
    authHeaderLine?: string
  ): void {
    const domain = this.config.sipDomain;
    const user = this.config.sipUsername;
    const transport = this.config.sipTransport;
    const advertisedIp = this.getAdvertisedIp();
    const advertisedPort = this.getAdvertisedPort();

    const lines = [
      `INVITE ${ob.targetUri} SIP/2.0`,
      `Via: SIP/2.0/${transport} ${advertisedIp}:${advertisedPort};branch=${ob.branch};rport`,
      `Max-Forwards: 70`,
      `From: ${ob.fromHeader}`,
      `To: ${ob.toHeader}`,
      `Call-ID: ${ob.callId}`,
      `CSeq: ${ob.localCSeq} INVITE`,
      `Contact: <sip:${user}@${advertisedIp}:${advertisedPort};transport=${transport.toLowerCase()}>`,
      `Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, REFER, NOTIFY, UPDATE, INFO, PRACK`,
      `Supported: timer, replaces`,
      `User-Agent: AI-SIP-Voice-Agent/1.0`,
    ];

    if (authHeaderLine) {
      lines.push(authHeaderLine);
    }

    lines.push(
      `Content-Type: application/sdp`,
      `Content-Length: ${Buffer.byteLength(ob.sdpOffer, 'utf8')}`,
      '',
      ob.sdpOffer
    );

    this.sendRaw(lines.join('\r\n'), domain, this.config.sipPort);
  }

  private sendOutboundAck(params: {
    targetUri: string;
    fromHeader: string;
    toHeader: string;
    callId: string;
    cseqNum: number;
    branch: string;
    routeSet?: string[];
    remoteIp: string;
    remotePort: number;
  }): void {
    const transport = this.config.sipTransport;
    const advertisedIp = this.getAdvertisedIp();
    const advertisedPort = this.getAdvertisedPort();
    const ackMsg = [
      `ACK ${params.targetUri} SIP/2.0`,
      `Via: SIP/2.0/${transport} ${advertisedIp}:${advertisedPort};branch=${params.branch};rport`,
      ...(params.routeSet || []).map((r) => `Route: ${r}`),
      `Max-Forwards: 70`,
      `From: ${params.fromHeader}`,
      `To: ${params.toHeader}`,
      `Call-ID: ${params.callId}`,
      `CSeq: ${params.cseqNum} ACK`,
      `User-Agent: AI-SIP-Voice-Agent/1.0`,
      `Content-Length: 0`,
      '',
      '',
    ].join('\r\n');

    this.sendRaw(ackMsg, params.remoteIp, params.remotePort);
  }

  private async startUdpTransport(): Promise<void> {
    const bindWithPort = (preferredPort: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        let settled = false;

        const onStartupError = (err: Error) => {
          if (!settled) {
            settled = true;
            try {
              sock.close();
            } catch {
              // ignore
            }
            reject(err);
          }
        };

        sock.once('error', onStartupError);

        sock.on('message', (buf, rinfo) => {
          this.handleRawPacket(buf.toString('utf8'), rinfo.address, rinfo.port);
        });

        sock.on('close', () => {
          if (this.udpSocket === sock) {
            this.udpSocketHealthy = false;
            this.udpSocket = null;
          }
        });

        sock.bind(preferredPort, '0.0.0.0', () => {
          if (settled) return;
          settled = true;
          sock.removeListener('error', onStartupError);
          // Permanent runtime error listener prevents unhandled UDP ICMP/ECONNREFUSED crashes
          sock.on('error', (err) => {
            if (!this.running) return;
            this.callbacks.onLog(
              'SIP',
              'warn',
              `SIP UDP socket notice: ${err.message}`
            );
          });

          this.udpSocket = sock;
          this.udpSocketHealthy = true;
          const addr = sock.address();
          this.localPort = typeof addr === 'object' ? addr.port : 5060;
          this.lastBoundUdpPort = this.localPort;
          this.callbacks.onLog(
            'SIP',
            'info',
            `SIP UDP socket listening on ${this.localIp}:${this.localPort}`
          );
          resolve();
        });
      });

    if (this.lastBoundUdpPort > 0) {
      try {
        await bindWithPort(this.lastBoundUdpPort);
        return;
      } catch {
        // Preferred port unavailable — fall back cleanly to ephemeral port
      }
    }
    await bindWithPort(0);
  }

  private startTcpTransport(): Promise<void> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({
        host: this.resolvedSipIp || this.config.sipDomain,
        port: this.config.sipPort,
      });
      this.tcpSocket = sock;
      sock.setTimeout(8000);

      const onError = (err: Error) => {
        if (!this.localPort) {
          reject(err);
        } else {
          this.callbacks.onLog('SIP', 'error', `SIP TCP error: ${err.message}`);
          if (!this.hasActiveCalls()) {
            this.updateState('failed', `TCP disconnected: ${err.message}`);
          } else {
            this.pendingTransportRestart = true;
          }
          this.scheduleReconnect();
        }
      };

      sock.on('timeout', () => {
        if (!this.localPort) {
          const timeoutErr = new Error(
            `SIP TCP connection timeout (${this.config.sipDomain}:${this.config.sipPort})`
          );
          sock.destroy(timeoutErr);
        }
      });

      sock.on('error', onError);

      sock.on('connect', () => {
        sock.setTimeout(0);
        sock.setKeepAlive(true, 15_000);
        sock.setNoDelay(true);
        this.localPort = sock.localPort || 5060;
        if (sock.localAddress && !sock.localAddress.startsWith('::')) {
          this.localIp = sock.localAddress;
        }
        this.callbacks.onLog(
          'SIP',
          'info',
          `SIP TCP connected to ${this.config.sipDomain}:${this.config.sipPort} from ${this.localIp}:${this.localPort}`
        );
        resolve();
      });

      sock.on('data', (chunk) => {
        this.tcpBuffer += chunk.toString('utf8');
        this.drainTcpSipBuffer();
      });

      sock.on('close', () => {
        if (this.running) {
          if (!this.hasActiveCalls()) {
            this.updateState('failed', 'SIP TCP connection closed by server');
          } else {
            this.pendingTransportRestart = true;
          }
          this.scheduleReconnect();
        }
      });
    });
  }

  private drainTcpSipBuffer(): void {
    while (true) {
      const headerEnd = this.tcpBuffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;

      const headerBlock = this.tcpBuffer.slice(0, headerEnd);
      const match = /Content-Length:\s*(\d+)/i.exec(headerBlock);
      const contentLength = match ? Number(match[1]) : 0;
      const totalLen = headerEnd + 4 + contentLength;

      if (this.tcpBuffer.length < totalLen) break;

      const fullMsg = this.tcpBuffer.slice(0, totalLen);
      this.tcpBuffer = this.tcpBuffer.slice(totalLen);
      this.handleRawPacket(
        fullMsg,
        this.config.sipDomain,
        this.config.sipPort
      );
    }
  }

  private async refreshNatDiscovery(): Promise<void> {
    const probe = await this.probeStun();
    if (!probe) {
      if (!this.pbxRportConfirmed) {
        this.natIp = null;
        this.natPort = null;
      }
      return;
    }
    if (probe.symmetric) {
      this.symmetricNat = true;
      this.stunIp = probe.observedIp;
      if (!this.pbxRportConfirmed) {
        this.natIp = probe.observedIp;
        this.natPort = probe.ports[0] ?? null;
      }
      this.callbacks.onLog(
        'NAT',
        'info',
        `Symmetric NAT detected (${probe.observedIp}: ports ${probe.ports.join(' vs ')}) — advertising public IP ${this.getAdvertisedIp()} (waiting for PBX rport)`
      );
      return;
    }
    this.symmetricNat = false;
    this.stunIp = probe.ip;
    if (!this.pbxRportConfirmed) {
      this.natIp = probe.ip;
      this.natPort = probe.port;
    }
    this.callbacks.onLog(
      'NAT',
      'info',
      `Cone NAT confirmed via STUN: external mapping ${probe.ip}:${probe.port}`
    );
  }

  private probeStun(): Promise<
    | { symmetric: false; ip: string; port: number }
    | { symmetric: true; observedIp: string; ports: number[] }
    | null
  > {
    return new Promise((resolve) => {
      if (!this.udpSocket) {
        resolve(null);
        return;
      }

      const stunServers: Array<{ host: string; port: number }> = [
        { host: 'stun.cloudflare.com', port: 3478 },
        { host: 'stun.voip.blackberry.com', port: 3478 },
        { host: 'stun.sipgate.net', port: 3478 },
        { host: 'stun.nextcloud.com', port: 443 },
        { host: 'stun.l.google.com', port: 19302 },
      ];

      const txIds = stunServers.map(() => crypto.randomBytes(12));
      const observations = new Map<string, { ip: string; port: number }>();
      let settled = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.udpSocket?.removeListener('message', onMsg);

        const list = Array.from(observations.values());
        if (list.length === 0) {
          resolve(null);
          return;
        }
        if (list.length === 1) {
          // Single STUN response cannot verify Cone NAT; if local IP is non-routable cloud link-local (169.254.x.x), avoid risky port pinning
          if (this.localIp.startsWith('169.254.')) {
            resolve({ symmetric: true, observedIp: list[0].ip, ports: [list[0].port] });
            return;
          }
          resolve({ symmetric: false, ip: list[0].ip, port: list[0].port });
          return;
        }
        const uniquePorts = Array.from(new Set(list.map((o) => o.port)));
        if (uniquePorts.length > 1) {
          resolve({
            symmetric: true,
            observedIp: list[0].ip,
            ports: uniquePorts,
          });
          return;
        }
        resolve({ symmetric: false, ip: list[0].ip, port: list[0].port });
      };

      const timer = setTimeout(finish, 950);

      const onMsg = (buf: Buffer, rinfo: dgram.RemoteInfo) => {
        if (buf.length < 20) return;
        // STUN Binding Success Response = 0x0101
        if (buf.readUInt16BE(0) !== 0x0101) return;
        const msgTx = buf.subarray(8, 20);
        if (!txIds.some((tx) => tx.equals(msgTx))) return;

        let offset = 20;
        while (offset + 4 <= buf.length) {
          const attrType = buf.readUInt16BE(offset);
          const attrLen = buf.readUInt16BE(offset + 2);
          const valOffset = offset + 4;
          if (valOffset + attrLen > buf.length) break;

          let mapped: { ip: string; port: number } | null = null;
          // XOR-MAPPED-ADDRESS (0x0020) or MAPPED-ADDRESS (0x0001)
          if (attrType === 0x0020 && attrLen >= 8 && buf[valOffset + 1] === 0x01) {
            const xPort = buf.readUInt16BE(valOffset + 2) ^ 0x2112;
            const xIp = buf.readUInt32BE(valOffset + 4) ^ 0x2112a442;
            const ip = [
              (xIp >>> 24) & 0xff,
              (xIp >>> 16) & 0xff,
              (xIp >>> 8) & 0xff,
              xIp & 0xff,
            ].join('.');
            mapped = { ip, port: xPort };
          } else if (attrType === 0x0001 && attrLen >= 8 && buf[valOffset + 1] === 0x01) {
            const port = buf.readUInt16BE(valOffset + 2);
            const ip = `${buf[valOffset + 4]}.${buf[valOffset + 5]}.${buf[valOffset + 6]}.${buf[valOffset + 7]}`;
            mapped = { ip, port };
          }

          if (mapped) {
            observations.set(rinfo.address, mapped);
            const list = Array.from(observations.values());
            const distinctPorts = new Set(list.map((o) => o.port));
            // Finish early if 2+ distinct servers show Symmetric NAT or 3+ match Cone NAT
            if (distinctPorts.size > 1 || observations.size >= 3) {
              finish();
            }
            return;
          }
          offset += 4 + Math.ceil(attrLen / 4) * 4;
        }
      };

      this.udpSocket.on('message', onMsg);

      for (let i = 0; i < stunServers.length; i++) {
        const { host, port } = stunServers[i];
        const stunReq = Buffer.alloc(20);
        stunReq.writeUInt16BE(0x0001, 0); // Binding Request
        stunReq.writeUInt16BE(0x0000, 2); // Length
        stunReq.writeUInt32BE(0x2112a442, 4); // Magic Cookie
        txIds[i].copy(stunReq, 8);
        this.udpSocket.send(stunReq, port, host, () => {
          // ignore individual STUN send errors; other STUN servers run in parallel
        });
      }
    });
  }

  private sendRegister(authHeaderLine?: string, expiresOverride?: number): void {
    if (!this.config.sipDomain || !this.config.sipUsername) return;

    const domain = this.config.sipDomain;
    const user = this.config.sipUsername;
    const transport = this.config.sipTransport;
    const advertisedIp = this.getAdvertisedIp();
    const advertisedPort = this.getAdvertisedPort();
    const branch = generateBranch();
    const cseq = this.regCSeq++;
    const expires =
      expiresOverride !== undefined ? expiresOverride : this.config.registerExpiresSec;

    if (expires > 0) {
      this.lastRegisteredContactAddr = `${advertisedIp}:${advertisedPort}`;
    }

    const lines = [
      `REGISTER sip:${domain} SIP/2.0`,
      `Via: SIP/2.0/${transport} ${advertisedIp}:${advertisedPort};branch=${branch};rport`,
      `Max-Forwards: 70`,
      `From: <sip:${user}@${domain}>;tag=${this.regFromTag}`,
      `To: <sip:${user}@${domain}>`,
      `Call-ID: ${this.regCallId}`,
      `CSeq: ${cseq} REGISTER`,
      `Contact: <sip:${user}@${advertisedIp}:${advertisedPort};transport=${transport.toLowerCase()}>;expires=${expires}`,
      `Expires: ${expires}`,
      `Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, REFER, NOTIFY, UPDATE, INFO, PRACK`,
      `Supported: timer, replaces`,
      `User-Agent: AI-SIP-Voice-Agent/1.0`,
    ];

    if (authHeaderLine) {
      lines.push(authHeaderLine);
    }

    lines.push('Content-Length: 0', '', '');
    this.sendRaw(lines.join('\r\n'), domain, this.config.sipPort);

    if (expires > 0) {
      this.regRefreshPending = true;
      this.regRefreshSentAtMs = Date.now();
      if (this.regTimeoutTimer) clearTimeout(this.regTimeoutTimer);
      this.regTimeoutTimer = setTimeout(() => {
        if (!this.running || !this.regRefreshPending) return;
        if (this.regRetryCount < 4) {
          this.regRetryCount++;
          this.callbacks.onLog(
            'SIP',
            'warn',
            `REGISTER timeout — retrying (${this.regRetryCount}/4) to ${domain}:${this.config.sipPort}`
          );
          // On last retry, send a fresh unauthenticated REGISTER so any stale nonce doesn't block challenge
          this.sendRegister(this.regRetryCount >= 3 ? undefined : authHeaderLine, expiresOverride);
        } else {
          this.regRefreshPending = false;
          this.consecutiveRegisterFailures++;
          const withinGrantedLease =
            this.state === 'registered' &&
            this.lastRegisterSuccessMs > 0 &&
            Date.now() - this.lastRegisterSuccessMs <
              Math.max(45_000, this.grantedExpiresSec * 900);

          // Do not flap to 'failed' or tear down active calls on a single transient refresh timeout
          if (this.hasActiveCalls() || (withinGrantedLease && this.consecutiveRegisterFailures < 2)) {
            this.callbacks.onLog(
              'SIP',
              'warn',
              `REGISTER refresh timed out (${this.consecutiveRegisterFailures}) — keeping bound socket & active calls alive, retrying cleanly in 6s`
            );
            this.scheduleReconnect(6000, true);
            return;
          }

          const msg = `No SIP response from ${domain}:${this.config.sipPort} (${transport}). Recovering automatically...`;
          this.callbacks.onLog(
            'SIP',
            this.reconnectAttempts === 0 ? 'warn' : 'info',
            msg
          );
          this.updateState('failed', msg);
          this.scheduleReconnect(undefined, this.reconnectAttempts > 0);
        }
      }, 4500);
    }
  }

  private sendOptionsKeepAlive(): void {
    if (!this.config.sipDomain || !this.config.sipUsername) return;

    const keepAliveMs =
      Math.max(15, Math.min(this.config.keepAliveIntervalSec || 25, 45)) * 1000;
    const msSinceInbound =
      this.lastInboundSipMs > 0 ? Date.now() - this.lastInboundSipMs : Infinity;

    // Any recent inbound SIP traffic proves the NAT pinhole and PBX path are healthy
    if (this.awaitingOptionsReply) {
      if (msSinceInbound < keepAliveMs * 2.5) {
        this.awaitingOptionsReply = false;
        this.missedOptionsCount = 0;
      } else {
        this.missedOptionsCount++;
        const missedThreshold = this.optionsEverReplied ? 3 : 4;
        if (this.missedOptionsCount >= missedThreshold && !this.regRefreshPending) {
          this.missedOptionsCount = 0;
          this.callbacks.onLog(
            'SIP',
            'info',
            'No recent inbound SIP signaling — sending proactive in-place REGISTER heartbeat'
          );
          this.regAuthRetries = 0;
          this.regRetryCount = 0;
          if (
            this.config.sipTransport === 'UDP' &&
            !this.config.publicIp &&
            !this.pbxRportConfirmed
          ) {
            void this.refreshNatDiscovery().then(() => {
              if (this.running) this.sendRegister();
            });
          } else {
            this.sendRegister();
          }
          return;
        }
      }
    }

    const domain = this.config.sipDomain;
    const user = this.config.sipUsername;
    const transport = this.config.sipTransport;
    const advertisedIp = this.getAdvertisedIp();
    const advertisedPort = this.getAdvertisedPort();

    if (transport === 'UDP') {
      this.sendRaw('\r\n\r\n', domain, this.config.sipPort);
    }

    const msg = [
      `OPTIONS sip:${domain} SIP/2.0`,
      `Via: SIP/2.0/${transport} ${advertisedIp}:${advertisedPort};branch=${generateBranch()};rport`,
      `Max-Forwards: 70`,
      `From: <sip:${user}@${domain}>;tag=${generateTag()}`,
      `To: <sip:${domain}>`,
      `Call-ID: ${generateId()}`,
      `CSeq: ${this.optionsCSeq++} OPTIONS`,
      `Contact: <sip:${user}@${advertisedIp}:${advertisedPort};transport=${transport.toLowerCase()}>`,
      `Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, REFER, NOTIFY, UPDATE, INFO, PRACK`,
      `User-Agent: AI-SIP-Voice-Agent/1.0`,
      `Content-Length: 0`,
      '',
      '',
    ].join('\r\n');

    this.awaitingOptionsReply = true;
    this.sendRaw(msg, domain, this.config.sipPort);
    this.lastKeepAliveAt = new Date().toISOString();
  }

  private handleRawPacket(raw: string, remoteIp: string, remotePort: number): void {
    // Ignore CRLF keep-alive packets
    if (raw.trim().length === 0) return;

    const msg = parseSipMessage(raw);
    if (!msg) return;

    this.lastInboundSipMs = Date.now();

    // Extract NAT rport / received from top Via header on responses
    if (msg.isResponse) {
      this.learnNatFromVia(msg);
      this.handleResponse(msg, remoteIp, remotePort);
    } else {
      this.handleRequest(msg, remoteIp, remotePort);
    }
  }

  private learnNatFromVia(msg: SipMessage): void {
    const topVia = getHeader(msg, 'via');
    if (!topVia) return;

    const receivedMatch = /;received=([0-9.]+)/i.exec(topVia);
    const rportMatch = /;rport=(\d+)/i.exec(topVia);

    const learnedIp = receivedMatch?.[1];
    const learnedPort = rportMatch ? Number(rportMatch[1]) : null;
    if (learnedPort) {
      this.pbxRportConfirmed = true;
    }

    // Behind Symmetric NAT, do not overwrite STUN/rport mapping unless PBX provides rport=<port>
    if (this.symmetricNat && !learnedPort) {
      if (learnedIp && learnedIp !== this.natIp) {
        this.natIp = learnedIp;
      }
      return;
    }

    if (
      (learnedIp && learnedIp !== this.natIp) ||
      (learnedPort && learnedPort !== this.natPort)
    ) {
      if (learnedIp) this.natIp = learnedIp;
      if (learnedPort) this.natPort = learnedPort;
      this.callbacks.onLog(
        'NAT',
        'info',
        `SIP rport mapped external signaling address to ${this.natIp || this.localIp}:${this.natPort || this.localPort}`
      );
      const currentContactAddr = `${this.getAdvertisedIp()}:${this.getAdvertisedPort()}`;
      const now = Date.now();
      if (
        this.running &&
        this.state === 'registered' &&
        !this.regRefreshPending &&
        this.lastRegisteredContactAddr &&
        this.lastRegisteredContactAddr !== currentContactAddr &&
        now - this.lastNatReRegisterAtMs > 15_000
      ) {
        this.lastNatReRegisterAtMs = now;
        this.callbacks.onLog(
          'NAT',
          'info',
          'External NAT mapping updated — refreshing REGISTER in-place'
        );
        this.regAuthRetries = 0;
        this.regRetryCount = 0;
        this.sendRegister();
      }
    }
  }

  private handleResponse(
    msg: SipMessage,
    remoteIp: string,
    remotePort: number
  ): void {
    const cseq = getHeader(msg, 'cseq') || '';
    const code = msg.statusCode || 0;

    if (cseq.includes('REGISTER')) {
      if (this.regTimeoutTimer) {
        clearTimeout(this.regTimeoutTimer);
        this.regTimeoutTimer = null;
      }
      this.regRetryCount = 0;

      if (code === 200) {
        this.regRefreshPending = false;
        this.regAuthRetries = 0;
        this.reconnectAttempts = 0;
        this.consecutiveRegisterFailures = 0;
        this.missedOptionsCount = 0;
        this.awaitingOptionsReply = false;
        this.lastRegisterAt = new Date().toISOString();
        this.lastRegisterSuccessMs = Date.now();
        const expiresHeader = getHeader(msg, 'expires');
        const contactHeader = getHeader(msg, 'contact') || '';
        const contactExp = /expires=(\d+)/i.exec(contactHeader);
        const grantedExpires = Math.max(
          0,
          Number(contactExp?.[1] || expiresHeader || this.config.registerExpiresSec)
        );

        if (grantedExpires === 0) {
          return;
        }

        this.grantedExpiresSec = grantedExpires;
        // Refresh at 50% of granted expiry, capped at 55s max so NAT mappings stay anchored without spamming PBX
        const refreshSec = Math.max(
          20,
          Math.min(
            55,
            Math.floor(grantedExpires * 0.5),
            Math.max(20, grantedExpires - 15)
          )
        );
        if (this.registerTimer) clearTimeout(this.registerTimer);
        this.registerTimer = setTimeout(() => {
          if (this.running) {
            this.regAuthRetries = 0;
            this.regRetryCount = 0;
            this.sendRegister();
          }
        }, refreshSec * 1000);

        this.updateState(
          'registered',
          `Registered as ${this.config.sipUsername}@${this.config.sipDomain} (refresh ${refreshSec}s)`
        );
        this.callbacks.onLog(
          'SIP',
          'info',
          `REGISTER 200 OK — ext ${this.config.sipUsername}@${this.config.sipDomain} (expires ${grantedExpires}s, renew in ${refreshSec}s)`
        );

        const expectedContactAddr = `${this.getAdvertisedIp()}:${this.getAdvertisedPort()}`;
        const now = Date.now();
        if (
          this.pbxRportConfirmed &&
          this.lastRegisteredContactAddr &&
          this.lastRegisteredContactAddr !== expectedContactAddr &&
          now - this.lastNatReRegisterAtMs > 15_000
        ) {
          this.lastNatReRegisterAtMs = now;
          this.callbacks.onLog(
            'NAT',
            'info',
            `Updating REGISTER Contact from ${this.lastRegisteredContactAddr} to PBX rport ${expectedContactAddr}`
          );
          this.regAuthRetries = 0;
          this.regRetryCount = 0;
          this.sendRegister();
        }
        return;
      }

      if (code === 401 || code === 407) {
        if (this.regAuthRetries >= 3) {
          this.regRefreshPending = false;
          this.updateState(
            'failed',
            `Authentication failed (${code} ${msg.reasonPhrase || ''})`
          );
          this.callbacks.onLog(
            'SIP',
            'error',
            `REGISTER rejected (${code}): check Extension Username, Auth User, and Password`
          );
          this.scheduleReconnect(25_000);
          return;
        }
        this.regAuthRetries++;
        const challenge =
          code === 401
            ? getHeader(msg, 'www-authenticate')
            : getHeader(msg, 'proxy-authenticate');
        if (!challenge) {
          this.regRefreshPending = false;
          this.updateState('failed', `Missing auth challenge on ${code}`);
          this.scheduleReconnect(15_000);
          return;
        }
        const authHeaderName =
          code === 401 ? 'Authorization' : 'Proxy-Authorization';
        const authValue = buildDigestAuthHeader({
          method: 'REGISTER',
          uri: `sip:${this.config.sipDomain}`,
          username: this.config.sipAuthUser || this.config.sipUsername,
          password: this.config.sipPassword,
          challenge,
        });
        this.sendRegister(`${authHeaderName}: ${authValue}`);
        return;
      }

      if (code >= 400) {
        this.regRefreshPending = false;
        this.consecutiveRegisterFailures++;
        if (code === 423) {
          const minExp = Number(getHeader(msg, 'min-expires') || 60);
          if (Number.isFinite(minExp) && minExp > 0) {
            this.grantedExpiresSec = Math.max(this.grantedExpiresSec, minExp);
            this.callbacks.onLog('SIP', 'info', `PBX requested Min-Expires: ${minExp}s — retrying REGISTER`);
            this.sendRegister(undefined, minExp);
            return;
          }
        }
        this.updateState(
          'failed',
          `SIP ${code} ${msg.reasonPhrase || 'Registration rejected'}`
        );
        this.callbacks.onLog(
          'SIP',
          'error',
          `REGISTER failed: ${code} ${msg.reasonPhrase || ''}`
        );
        this.scheduleReconnect();
      }
      return;
    }

    if (cseq.includes('OPTIONS')) {
      this.awaitingOptionsReply = false;
      this.optionsEverReplied = true;
      this.missedOptionsCount = 0;
      this.lastKeepAliveAt = new Date().toISOString();
      this.callbacks.onStatusChange(
        this.state,
        this.statusMessage,
        this.getStatusSnapshot()
      );
      return;
    }

    if (cseq.includes('REFER')) {
      const callId = getHeader(msg, 'call-id') || '';
      const dialog = this.dialogs.get(callId);
      if (code === 202 || code === 200) {
        this.callbacks.onLog(
          'SIP',
          'info',
          `REFER accepted (${code}) for call ${callId}`
        );
      } else if ((code === 401 || code === 407) && dialog?.referPending) {
        if (dialog.referPending.authRetries < 2) {
          const challenge =
            code === 401
              ? getHeader(msg, 'www-authenticate')
              : getHeader(msg, 'proxy-authenticate');
          if (challenge) {
            dialog.referPending.authRetries++;
            dialog.referPending.cseqNum = ++dialog.localCSeq;
            dialog.referPending.branch = generateBranch();
            const authHeaderName =
              code === 401 ? 'Authorization' : 'Proxy-Authorization';
            const authValue = buildDigestAuthHeader({
              method: 'REFER',
              uri: dialog.remoteTargetUri,
              username: this.config.sipAuthUser || this.config.sipUsername,
              password: this.config.sipPassword,
              challenge,
            });
            this.sendReferRequest(dialog, `${authHeaderName}: ${authValue}`);
            return;
          }
        }
        dialog.transferPending = false;
        dialog.referPending = undefined;
        this.callbacks.onTransferResult(
          callId,
          false,
          `REFER authentication failed (${code})`
        );
      } else if (code >= 400) {
        if (dialog) {
          dialog.transferPending = false;
          dialog.referPending = undefined;
        }
        this.callbacks.onTransferResult(
          callId,
          false,
          `REFER rejected (${code} ${msg.reasonPhrase || ''})`
        );
      }
      return;
    }

    if (cseq.includes('INVITE')) {
      const callId = getHeader(msg, 'call-id') || '';
      const ob = this.outboundCalls.get(callId);
      if (!ob || ob.settled) return;

      const remoteToHeader = getHeader(msg, 'to') || ob.toHeader;

      if (code >= 100 && code < 200) {
        if (code === 180 || code === 183) {
          this.callbacks.onLog(
            'SIP',
            'info',
            `Outbound call to ${ob.targetNumber} ringing (${code} ${msg.reasonPhrase || ''})`
          );
          ob.onRinging?.();
        }
        return;
      }

      if (code === 401 || code === 407) {
        // RFC 3261: ACK non-2xx final response with same branch
        this.sendOutboundAck({
          targetUri: ob.targetUri,
          fromHeader: ob.fromHeader,
          toHeader: remoteToHeader,
          callId: ob.callId,
          cseqNum: ob.localCSeq,
          branch: ob.branch,
          remoteIp,
          remotePort,
        });

        if (ob.authRetries >= 2) {
          if (ob.ringTimeoutTimer) clearTimeout(ob.ringTimeoutTimer);
          ob.settled = true;
          this.outboundCalls.delete(callId);
          ob.resolve({
            ok: false,
            status: 'failed',
            reason: `Outbound auth failed (${code})`,
          });
          return;
        }

        const challenge =
          code === 401
            ? getHeader(msg, 'www-authenticate')
            : getHeader(msg, 'proxy-authenticate');
        if (!challenge) {
          if (ob.ringTimeoutTimer) clearTimeout(ob.ringTimeoutTimer);
          ob.settled = true;
          this.outboundCalls.delete(callId);
          ob.resolve({
            ok: false,
            status: 'failed',
            reason: `Missing auth challenge (${code})`,
          });
          return;
        }

        ob.authRetries++;
        ob.localCSeq++;
        ob.branch = generateBranch();
        const authHeaderName =
          code === 401 ? 'Authorization' : 'Proxy-Authorization';
        const authValue = buildDigestAuthHeader({
          method: 'INVITE',
          uri: ob.targetUri,
          username: this.config.sipAuthUser || this.config.sipUsername,
          password: this.config.sipPassword,
          challenge,
        });
        this.sendOutboundInvite(ob, `${authHeaderName}: ${authValue}`);
        return;
      }

      if (code === 200) {
        if (ob.ringTimeoutTimer) {
          clearTimeout(ob.ringTimeoutTimer);
          ob.ringTimeoutTimer = null;
        }

        const contactHeader = getHeader(msg, 'contact') || '';
        const remoteTargetUri = extractSipUri(contactHeader, ob.targetUri);
        const routeSet = parseRecordRouteHeaders(msg.headers['record-route']).reverse();

        // Send ACK with Route set and new transaction branch for 2xx response
        this.sendOutboundAck({
          targetUri: remoteTargetUri,
          fromHeader: ob.fromHeader,
          toHeader: remoteToHeader,
          callId: ob.callId,
          cseqNum: ob.localCSeq,
          branch: generateBranch(),
          routeSet,
          remoteIp,
          remotePort,
        });

        const parsedSdp = parseSdp(msg.body);
        ob.settled = true;
        this.outboundCalls.delete(callId);

        if (!parsedSdp) {
          this.dialogs.set(callId, {
            callId,
            remoteTargetUri,
            fromHeader: ob.fromHeader,
            toHeader: remoteToHeader,
            localCSeq: ob.localCSeq,
            remoteIp,
            remotePort,
            answered: true,
            routeSet,
            lastRtpPort: ob.rtpPort,
          });
          this.hangupCall(callId);
          ob.resolve({
            ok: false,
            status: 'failed',
            reason: 'Remote 200 OK missing valid audio SDP',
          });
          return;
        }

        this.dialogs.set(callId, {
          callId,
          remoteTargetUri,
          fromHeader: ob.fromHeader,
          toHeader: remoteToHeader,
          localCSeq: ob.localCSeq,
          remoteIp,
          remotePort,
          answered: true,
          routeSet,
          codec: parsedSdp.codec,
          payloadType: parsedSdp.payloadType,
          telephoneEventPt: parsedSdp.telephoneEventPt,
          lastRtpPort: ob.rtpPort,
        });

        this.callbacks.onLog(
          'SIP',
          'info',
          `Outbound call answered by ${ob.targetNumber} (${parsedSdp.codec} -> ${parsedSdp.remoteIp}:${parsedSdp.remotePort})`
        );
        ob.resolve({
          ok: true,
          callId,
          sdp: parsedSdp,
          remoteIp,
          remotePort,
        });
        return;
      }

      if (code >= 300) {
        if (ob.ringTimeoutTimer) {
          clearTimeout(ob.ringTimeoutTimer);
          ob.ringTimeoutTimer = null;
        }
        this.sendOutboundAck({
          targetUri: ob.targetUri,
          fromHeader: ob.fromHeader,
          toHeader: remoteToHeader,
          callId: ob.callId,
          cseqNum: ob.localCSeq,
          branch: ob.branch,
          remoteIp,
          remotePort,
        });

        ob.settled = true;
        this.outboundCalls.delete(callId);

        const status: 'no_answer' | 'busy' | 'failed' | 'cancelled' =
          code === 486 || code === 600
            ? 'busy'
            : code === 480 || code === 408
              ? 'no_answer'
              : code === 487
                ? ob.cancelled
                  ? 'cancelled'
                  : 'no_answer'
                : 'failed';

        const reason = `SIP ${code} ${msg.reasonPhrase || ''}`.trim();
        this.callbacks.onLog(
          'SIP',
          'warn',
          `Outbound call to ${ob.targetNumber} ended: ${reason}`
        );
        ob.resolve({ ok: false, status, reason });
        this.maybeRunDeferredRestart();
        return;
      }
      return;
    }

    // Handle other unexpected responses if needed
    void remoteIp;
    void remotePort;
  }

  private async handleRequest(
    msg: SipMessage,
    remoteIp: string,
    remotePort: number
  ): Promise<void> {
    const method = msg.method || '';
    const callId = getHeader(msg, 'call-id') || '';

    const rawViaHeaders = msg.headers['via'] || [];
    const viaHeaders = annotateTopViaForResponse(rawViaHeaders, remoteIp, remotePort);

    if (method === 'OPTIONS') {
      const toHdr = getHeader(msg, 'to') || '';
      const taggedTo = toHdr.includes(';tag=') ? toHdr : `${toHdr};tag=${generateTag()}`;
      const transport = this.config.sipTransport.toLowerCase();
      const resp = buildResponseWithToTag(
        viaHeaders,
        getHeader(msg, 'from') || '',
        taggedTo,
        callId,
        getHeader(msg, 'cseq') || '',
        200,
        'OK',
        [
          `Contact: <sip:${this.config.sipUsername}@${this.getAdvertisedIp()}:${this.getAdvertisedPort()};transport=${transport}>`,
          `Accept: application/sdp`,
          `Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, REFER, NOTIFY, UPDATE, INFO, PRACK`,
          `Supported: timer, replaces`,
        ]
      );
      this.sendRaw(resp, remoteIp, remotePort);
      return;
    }

    if (method === 'INVITE') {
      const fromHeader = getHeader(msg, 'from') || '';
      const toHeader = getHeader(msg, 'to') || '';
      const cseqHeader = getHeader(msg, 'cseq') || '1 INVITE';
      const contactHeader = getHeader(msg, 'contact') || '';

      const dialogKey = this.findDialogKey(callId);
      const existingDialog = dialogKey ? this.dialogs.get(dialogKey) : undefined;
      if (existingDialog) {
        if (existingDialog.last200OkRaw && existingDialog.lastInviteCSeq === cseqHeader) {
          // Retransmitted initial INVITE or re-INVITE — re-send cached 200 OK
          this.sendRaw(existingDialog.last200OkRaw, remoteIp, remotePort);
          return;
        }
        // In-dialog re-INVITE (works for both inbound & outbound calls — Session-Timers / Hold / media refresh)
        const reInviteSdp = msg.body.trim() ? parseSdp(msg.body) : null;
        if (reInviteSdp) {
          const isHeld =
            reInviteSdp.remoteIp === '0.0.0.0' ||
            reInviteSdp.remotePort === 0 ||
            reInviteSdp.mediaDirection === 'sendonly' ||
            reInviteSdp.mediaDirection === 'inactive';
          this.callbacks.onCallHoldChange?.(existingDialog.callId, isHeld);
          if (reInviteSdp.remotePort > 0 && reInviteSdp.remoteIp !== '0.0.0.0') {
            this.callbacks.onCallReInvite?.(existingDialog.callId, reInviteSdp);
          }
        }
        if (contactHeader) {
          existingDialog.remoteTargetUri = extractSipUri(contactHeader, existingDialog.remoteTargetUri);
        }
        existingDialog.remoteIp = remoteIp;
        existingDialog.remotePort = remotePort;
        const sdpIp = this.getSdpAdvertisedIp();
        const rtpPort = existingDialog.lastRtpPort || this.config.rtpPortRangeStart;
        const sdpBody = buildSdpAnswer({
          advertisedIp: sdpIp,
          rtpPort,
          codec: reInviteSdp?.codec || existingDialog.codec || 'PCMU',
          payloadType: reInviteSdp?.payloadType ?? existingDialog.payloadType ?? 0,
          telephoneEventPt: reInviteSdp?.telephoneEventPt ?? existingDialog.telephoneEventPt ?? 101,
          sessionId: String(Math.floor(Date.now() / 1000)),
        });
        const transport = this.config.sipTransport;
        const sessionTimerHeaders = buildSessionTimerResponseHeaders(msg);
        const reOkToHeader = toHeader.includes(';tag=') ? toHeader : existingDialog.fromHeader;
        const reOk = buildResponseWithToTag(
          viaHeaders,
          fromHeader,
          reOkToHeader,
          callId,
          cseqHeader,
          200,
          'OK',
          [
            `Contact: <sip:${this.config.sipUsername}@${this.getAdvertisedIp()}:${this.getAdvertisedPort()};transport=${transport.toLowerCase()}>`,
            `Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, REFER, NOTIFY, UPDATE, INFO, PRACK`,
            `Supported: timer, replaces`,
            ...sessionTimerHeaders,
            `Content-Type: application/sdp`,
          ],
          sdpBody
        );
        existingDialog.lastInviteCSeq = cseqHeader;
        existingDialog.last200OkRaw = reOk;
        this.sendRaw(reOk, remoteIp, remotePort);
        return;
      }

      const pendingInvite = this.pendingIncomingInvites.get(callId);
      if (pendingInvite) {
        // Retransmitted INVITE while 200 OK setup is still running: re-send 180 Ringing (never treat as busy!)
        this.sendRaw(pendingInvite.ringingRaw, remoteIp, remotePort);
        return;
      }

      const hasSdpBody = msg.body.trim().length > 0;
      const parsedSdp = hasSdpBody ? parseSdp(msg.body) : null;

      if (hasSdpBody && !parsedSdp) {
        this.callbacks.onLog(
          'SIP',
          'warn',
          `Rejected incoming INVITE (${callId}) from ${remoteIp}:${remotePort}: 488 Not Acceptable Here (invalid SDP)`
        );
        this.sendRaw(
          buildResponseWithToTag(
            viaHeaders,
            fromHeader,
            toHeader,
            callId,
            cseqHeader,
            488,
            'Not Acceptable Here',
            []
          ),
          remoteIp,
          remotePort
        );
        return;
      }

      const effectiveSdp: ParsedSdp = parsedSdp || {
        remoteIp,
        remotePort: 0,
        codec: 'PCMU',
        payloadType: 0,
        ptime: 20,
        telephoneEventPt: 101,
      };

      // Send 100 Trying
      this.sendRaw(
        buildResponseWithToTag(
          viaHeaders,
          fromHeader,
          toHeader,
          callId,
          cseqHeader,
          100,
          'Trying',
          []
        ),
        remoteIp,
        remotePort
      );

      const toTag = generateTag();
      const taggedToHeader = toHeader.includes(';tag=')
        ? toHeader
        : `${toHeader};tag=${toTag}`;

      // Send 180 Ringing
      const ringingResp = buildResponseWithToTag(
        viaHeaders,
        fromHeader,
        taggedToHeader,
        callId,
        cseqHeader,
        180,
        'Ringing',
        []
      );
      this.sendRaw(ringingResp, remoteIp, remotePort);

      const callerUriMatch = /<([^>]+)>/.exec(fromHeader);
      const callerUri = callerUriMatch ? callerUriMatch[1] : fromHeader;
      const numMatch = /sip:([^@;>]+)/i.exec(callerUri);
      const callerNumber = numMatch ? numMatch[1] : 'Unknown';

      this.callbacks.onLog(
        'SIP',
        'info',
        `Incoming INVITE from ${callerNumber} (${remoteIp}:${remotePort}, ${effectiveSdp.codec} ${effectiveSdp.remoteIp}:${effectiveSdp.remotePort}, callId=${callId})`
      );

      const contactUriMatch = /<([^>]+)>/.exec(contactHeader);
      const remoteTargetUri = contactUriMatch
        ? contactUriMatch[1]
        : `sip:${callerNumber}@${remoteIp}:${remotePort}`;

      const pendingEntry = {
        cancelRequested: false,
        ringingRaw: ringingResp,
        viaHeaders,
        fromHeader,
        toHeader: taggedToHeader,
        cseqHeader,
        remoteIp,
        remotePort,
      };
      this.pendingIncomingInvites.set(callId, pendingEntry);

      const inviteCtx: IncomingInviteContext = {
        callId,
        callerUri,
        callerNumber,
        fromHeader,
        toHeader: taggedToHeader,
        toTag,
        viaHeaders,
        cseqHeader,
        contactUri: remoteTargetUri,
        remoteSignalingIp: remoteIp,
        remoteSignalingPort: remotePort,
        sdp: effectiveSdp,
        rawInvite: msg,
      };

      let mediaResult: IncomingCallHandlerResult = null;
      try {
        mediaResult = await this.callbacks.onIncomingCall(inviteCtx);
      } finally {
        this.pendingIncomingInvites.delete(callId);
      }

      // If caller sent CANCEL while we were setting up media, obey CANCEL cleanly
      if (pendingEntry.cancelRequested || !this.running) {
        if (mediaResult && 'rtpPort' in mediaResult) {
          this.callbacks.onCallEnded(callId, 'Caller cancelled before answer');
        }
        return;
      }

      if (!mediaResult || 'rejectCode' in mediaResult) {
        const rejectCode =
          mediaResult && 'rejectCode' in mediaResult
            ? mediaResult.rejectCode
            : 486;
        const rejectReason =
          mediaResult && 'rejectReason' in mediaResult
            ? mediaResult.rejectReason
            : 'Busy Here';
        this.sendRaw(
          buildResponseWithToTag(
            viaHeaders,
            fromHeader,
            taggedToHeader,
            callId,
            cseqHeader,
            rejectCode,
            rejectReason,
            []
          ),
          remoteIp,
          remotePort
        );
        return;
      }

      const sdpAdvertisedIp = mediaResult.advertisedIp || this.getSdpAdvertisedIp();
      const sipAdvertisedIp = this.getAdvertisedIp();
      const advertisedPort = this.getAdvertisedPort();
      const transport = this.config.sipTransport;
      const sessionId = String(Math.floor(Date.now() / 1000));
      const sdpAnswer = hasSdpBody
        ? buildSdpAnswer({
            advertisedIp: sdpAdvertisedIp,
            rtpPort: mediaResult.rtpPort,
            codec: effectiveSdp.codec,
            payloadType: effectiveSdp.payloadType,
            telephoneEventPt: effectiveSdp.telephoneEventPt,
            sessionId,
          })
        : buildSdpOffer({
            advertisedIp: sdpAdvertisedIp,
            rtpPort: mediaResult.rtpPort,
            sessionId,
          });

      const sessionTimerHeaders = buildSessionTimerResponseHeaders(msg);
      const okResp = buildResponseWithToTag(
        viaHeaders,
        fromHeader,
        taggedToHeader,
        callId,
        cseqHeader,
        200,
        'OK',
        [
          `Contact: <sip:${this.config.sipUsername}@${sipAdvertisedIp}:${advertisedPort};transport=${transport.toLowerCase()}>`,
          `Allow: INVITE, ACK, CANCEL, BYE, OPTIONS, REFER, NOTIFY, UPDATE, INFO, PRACK`,
          `Supported: timer, replaces`,
          ...sessionTimerHeaders,
          `Content-Type: application/sdp`,
        ],
        sdpAnswer
      );

      this.dialogs.set(callId, {
        callId,
        remoteTargetUri: extractSipUri(contactHeader, remoteTargetUri),
        // For server-initiated requests inside dialog (BYE/REFER), From is our local To, To is remote From
        fromHeader: taggedToHeader,
        toHeader: fromHeader,
        localCSeq: 100,
        remoteIp,
        remotePort,
        answered: true,
        routeSet: parseRecordRouteHeaders(msg.headers['record-route']),
        codec: effectiveSdp.codec,
        payloadType: effectiveSdp.payloadType,
        telephoneEventPt: effectiveSdp.telephoneEventPt,
        lastInviteCSeq: cseqHeader,
        last200OkRaw: okResp,
        lastRtpPort: mediaResult.rtpPort,
      });

      this.sendRaw(okResp, remoteIp, remotePort);
      this.callbacks.onLog(
        'SIP',
        'info',
        `Answered incoming INVITE from ${callerNumber} (${effectiveSdp.codec} SDP=${sdpAdvertisedIp}:${mediaResult.rtpPort}, remote=${effectiveSdp.remoteIp}:${effectiveSdp.remotePort})`
      );
      return;
    }

    if (method === 'ACK') {
      const ackSdp = msg.body.trim() ? parseSdp(msg.body) || undefined : undefined;
      this.callbacks.onCallAck(callId, ackSdp);
      return;
    }

    if (method === 'CANCEL') {
      this.sendRaw(
        buildResponseWithToTag(
          viaHeaders,
          getHeader(msg, 'from') || '',
          getHeader(msg, 'to') || '',
          callId,
          getHeader(msg, 'cseq') || '',
          200,
          'OK',
          []
        ),
        remoteIp,
        remotePort
      );

      const pending = this.pendingIncomingInvites.get(callId);
      if (pending) {
        pending.cancelRequested = true;
        this.sendRaw(
          buildResponseWithToTag(
            pending.viaHeaders,
            pending.fromHeader,
            pending.toHeader,
            callId,
            pending.cseqHeader,
            487,
            'Request Terminated',
            []
          ),
          pending.remoteIp,
          pending.remotePort
        );
      }

      this.dialogs.delete(callId);
      this.callbacks.onCallEnded(callId, 'Caller cancelled before answer');
      this.maybeRunDeferredRestart();
      return;
    }

    if (method === 'BYE') {
      const dialogKey = this.findDialogKey(callId) || callId;
      this.sendRaw(
        buildResponseWithToTag(
          viaHeaders,
          getHeader(msg, 'from') || '',
          getHeader(msg, 'to') || '',
          callId,
          getHeader(msg, 'cseq') || '',
          200,
          'OK',
          []
        ),
        remoteIp,
        remotePort
      );
      this.dialogs.delete(dialogKey);
      this.dialogs.delete(callId);
      const pendingOb = this.outboundCalls.get(dialogKey) || this.outboundCalls.get(callId);
      if (pendingOb && !pendingOb.settled) {
        if (pendingOb.ringTimeoutTimer) clearTimeout(pendingOb.ringTimeoutTimer);
        pendingOb.settled = true;
        this.outboundCalls.delete(pendingOb.callId);
        pendingOb.resolve({
          ok: false,
          status: 'no_answer',
          reason: 'Remote party hung up (BYE)',
        });
      }
      this.callbacks.onLog(
        'SIP',
        'info',
        `Received BYE from ${remoteIp}:${remotePort} for call ${dialogKey} — disconnecting immediately`
      );
      this.callbacks.onCallEnded(dialogKey, 'Caller hung up (BYE)');
      this.maybeRunDeferredRestart();
      return;
    }

    if (method === 'NOTIFY') {
      const toHdr = getHeader(msg, 'to') || '';
      const taggedTo = toHdr.includes(';tag=') ? toHdr : `${toHdr};tag=${generateTag()}`;
      this.sendRaw(
        buildResponseWithToTag(
          viaHeaders,
          getHeader(msg, 'from') || '',
          taggedTo,
          callId,
          getHeader(msg, 'cseq') || '',
          200,
          'OK',
          []
        ),
        remoteIp,
        remotePort
      );
      const dialog = this.dialogs.get(callId);
      const body = msg.body.trim();
      if (dialog?.transferPending && /SIP\/2\.0\s+200/i.test(body)) {
        dialog.transferPending = false;
        dialog.referPending = undefined;
        // Let the PBX bridge and send BYE cleanly first; only send fallback BYE if still open
        setTimeout(() => {
          if (this.dialogs.has(callId)) {
            this.callbacks.onTransferResult(
              callId,
              true,
              'Transfer completed (200 OK sipfrag)'
            );
            this.hangupCall(callId);
          }
        }, 1000);
      } else if (dialog?.transferPending && /SIP\/2\.0\s+[456]\d\d/i.test(body)) {
        dialog.transferPending = false;
        dialog.referPending = undefined;
        this.callbacks.onTransferResult(
          callId,
          false,
          `Transfer failed: ${body}`
        );
      }
      return;
    }

    if (method === 'INFO' || method === 'PRACK' || method === 'UPDATE') {
      const dialog = this.dialogs.get(callId);
      const toHdr = getHeader(msg, 'to') || '';
      const taggedTo = toHdr.includes(';tag=')
        ? toHdr
        : dialog?.fromHeader || `${toHdr};tag=${generateTag()}`;
      const extraHeaders: string[] = [];
      let responseBody = '';

      if (method === 'UPDATE') {
        extraHeaders.push(`Supported: timer, replaces`, ...buildSessionTimerResponseHeaders(msg));
        if (msg.body.trim()) {
          const updateSdp = parseSdp(msg.body);
          if (updateSdp) {
            const isHeld =
              updateSdp.remoteIp === '0.0.0.0' ||
              updateSdp.remotePort === 0 ||
              updateSdp.mediaDirection === 'sendonly' ||
              updateSdp.mediaDirection === 'inactive';
            this.callbacks.onCallHoldChange?.(dialog?.callId || callId, isHeld);
            if (updateSdp.remotePort > 0 && updateSdp.remoteIp !== '0.0.0.0') {
              this.callbacks.onCallReInvite?.(dialog?.callId || callId, updateSdp);
            }
            responseBody = buildSdpAnswer({
              advertisedIp: this.getSdpAdvertisedIp(),
              rtpPort: dialog?.lastRtpPort || this.config.rtpPortRangeStart,
              codec: updateSdp.codec,
              payloadType: updateSdp.payloadType,
              telephoneEventPt: updateSdp.telephoneEventPt,
              sessionId: String(Math.floor(Date.now() / 1000)),
            });
            extraHeaders.push('Content-Type: application/sdp');
          }
        }
      }

      this.sendRaw(
        buildResponseWithToTag(
          viaHeaders,
          getHeader(msg, 'from') || '',
          taggedTo,
          callId,
          getHeader(msg, 'cseq') || '',
          200,
          'OK',
          extraHeaders,
          responseBody
        ),
        remoteIp,
        remotePort
      );
      return;
    }
  }

  private sendRaw(payload: string, ip: string, port: number): void {
    const targetIp =
      ip === this.config.sipDomain && this.resolvedSipIp
        ? this.resolvedSipIp
        : ip;
    if (this.config.sipTransport === 'TCP') {
      if (this.tcpSocket && !this.tcpSocket.destroyed) {
        this.tcpSocket.write(payload);
      }
    } else if (this.udpSocket) {
      if (this.dnsFailureActive && net.isIP(targetIp) === 0) {
        return;
      }
      const buf = Buffer.from(payload, 'utf8');
      this.udpSocket.send(buf, port, targetIp, (err) => {
        if (err && this.running) {
          if (/ENOTFOUND|EAI_AGAIN/i.test(err.message) && this.dnsFailureActive) {
            return;
          }
          this.callbacks.onLog(
            'SIP',
            'warn',
            `UDP send to ${ip}:${port} error: ${err.message}`
          );
        }
      });
    }
  }

  private updateState(state: SipRegistrationState, message: string): void {
    if (this.state !== state) {
      this.stateEnteredAtMs = Date.now();
    }
    this.state = state;
    this.statusMessage = message;
    this.callbacks.onStatusChange(state, message, this.getStatusSnapshot());
  }
}

function parseSipMessage(raw: string): SipMessage | null {
  const cleanedRaw = raw.replace(/^[\r\n]+/, '');
  const splitIdx = cleanedRaw.indexOf('\r\n\r\n');
  const altSplitIdx = splitIdx === -1 ? cleanedRaw.indexOf('\n\n') : splitIdx;
  const headerPart = altSplitIdx >= 0 ? cleanedRaw.slice(0, altSplitIdx) : cleanedRaw;
  const body =
    altSplitIdx >= 0
      ? cleanedRaw.slice(altSplitIdx + (splitIdx >= 0 ? 4 : 2))
      : '';

  const lines = headerPart.split(/\r?\n/);
  if (lines.length === 0) return null;

  const startLine = lines[0].trim();
  const headers: Record<string, string[]> = {};

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = normalizeHeaderName(line.slice(0, colonIdx).trim().toLowerCase());
    const val = line.slice(colonIdx + 1).trim();
    if (!headers[key]) headers[key] = [];
    headers[key].push(val);
  }

  if (startLine.startsWith('SIP/2.0 ')) {
    const m = /^SIP\/2\.0\s+(\d{3})\s*(.*)$/.exec(startLine);
    if (!m) return null;
    return {
      isResponse: true,
      statusCode: Number(m[1]),
      reasonPhrase: m[2] || '',
      headers,
      body,
    };
  }

  const reqMatch = /^([A-Z]+)\s+(\S+)\s+SIP\/2\.0$/i.exec(startLine);
  if (!reqMatch) return null;

  return {
    isResponse: false,
    method: reqMatch[1].toUpperCase(),
    requestUri: reqMatch[2],
    headers,
    body,
  };
}

function normalizeHeaderName(name: string): string {
  switch (name) {
    case 'v':
      return 'via';
    case 'f':
      return 'from';
    case 't':
      return 'to';
    case 'i':
      return 'call-id';
    case 'm':
      return 'contact';
    case 'c':
      return 'content-type';
    case 'l':
      return 'content-length';
    default:
      return name;
  }
}

function getHeader(msg: SipMessage, name: string): string | undefined {
  return msg.headers[name.toLowerCase()]?.[0];
}

function annotateTopViaForResponse(
  viaHeaders: string[],
  remoteIp: string,
  remotePort: number
): string[] {
  if (viaHeaders.length === 0) return viaHeaders;
  return viaHeaders.map((via, idx) => {
    if (idx !== 0) return via;
    let updated = via;
    if (!/;received=/i.test(updated) && remoteIp) {
      updated += `;received=${remoteIp}`;
    }
    if (/;rport(?=[;\s]|$)/i.test(updated) && !/;rport=\d+/i.test(updated) && remotePort > 0) {
      updated = updated.replace(/;rport(?=[;\s]|$)/i, `;rport=${remotePort}`);
    }
    return updated;
  });
}


function buildResponseWithToTag(
  viaHeaders: string[],
  fromHeader: string,
  toHeader: string,
  callId: string,
  cseqHeader: string,
  statusCode: number,
  reason: string,
  extraHeaders: string[],
  body = ''
): string {
  const lines = [`SIP/2.0 ${statusCode} ${reason}`];
  for (const via of viaHeaders) {
    lines.push(`Via: ${via}`);
  }
  lines.push(`From: ${fromHeader}`);
  lines.push(`To: ${toHeader}`);
  lines.push(`Call-ID: ${callId}`);
  lines.push(`CSeq: ${cseqHeader}`);
  lines.push(`User-Agent: AI-SIP-Voice-Agent/1.0`);
  for (const h of extraHeaders) {
    lines.push(h);
  }
  lines.push(`Content-Length: ${Buffer.byteLength(body, 'utf8')}`);
  lines.push('');
  lines.push(body);
  return lines.join('\r\n');
}

function buildDigestAuthHeader(params: {
  method: string;
  uri: string;
  username: string;
  password: string;
  challenge: string;
}): string {
  const realm = extractParam(params.challenge, 'realm') || '';
  const nonce = extractParam(params.challenge, 'nonce') || '';
  const opaque = extractParam(params.challenge, 'opaque');
  const qopRaw = extractParam(params.challenge, 'qop');
  const algorithm = (
    extractParam(params.challenge, 'algorithm') || 'MD5'
  ).toUpperCase();

  const ha1 = md5(`${params.username}:${realm}:${params.password}`);
  const ha2 = md5(`${params.method}:${params.uri}`);

  let responseHash: string;
  let qopClause = '';

  if (qopRaw && qopRaw.toLowerCase().includes('auth')) {
    const nc = '00000001';
    const cnonce = crypto.randomBytes(8).toString('hex');
    responseHash = md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
    qopClause = `, qop=auth, nc=${nc}, cnonce="${cnonce}"`;
  } else {
    responseHash = md5(`${ha1}:${nonce}:${ha2}`);
  }

  let header = `Digest username="${params.username}", realm="${realm}", nonce="${nonce}", uri="${params.uri}", response="${responseHash}", algorithm=${algorithm}${qopClause}`;
  if (opaque) {
    header += `, opaque="${opaque}"`;
  }
  return header;
}

function extractParam(challenge: string, key: string): string | undefined {
  const quoted = new RegExp(`${key}="([^"]*)"`, 'i').exec(challenge);
  if (quoted) return quoted[1];
  const unquoted = new RegExp(`${key}=([^,\\s]+)`, 'i').exec(challenge);
  return unquoted ? unquoted[1] : undefined;
}

function md5(input: string): string {
  return crypto.createHash('md5').update(input, 'utf8').digest('hex');
}

function generateBranch(): string {
  return `z9hG4bK-${crypto.randomBytes(8).toString('hex')}`;
}

function generateTag(): string {
  return crypto.randomBytes(6).toString('hex');
}

function generateId(): string {
  return `${crypto.randomBytes(10).toString('hex')}@ai-sip-agent`;
}

function parseRecordRouteHeaders(values: string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  const routes: string[] = [];
  for (const rawLine of values) {
    let current = '';
    let inAngles = false;
    for (let i = 0; i < rawLine.length; i++) {
      const ch = rawLine[i];
      if (ch === '<') inAngles = true;
      else if (ch === '>') inAngles = false;
      if (ch === ',' && !inAngles) {
        const trimmed = current.trim();
        if (trimmed) routes.push(trimmed);
        current = '';
      } else {
        current += ch;
      }
    }
    const trimmed = current.trim();
    if (trimmed) routes.push(trimmed);
  }
  return routes;
}

function extractSipUri(headerValue: string, fallback: string): string {
  if (!headerValue) return fallback;
  const bracketed = /<([^>]+)>/.exec(headerValue);
  if (bracketed?.[1]) return bracketed[1].trim();
  const bare = /(sips?:[^\s;>]+)/i.exec(headerValue);
  return bare?.[1]?.trim() || fallback;
}

function buildSessionTimerResponseHeaders(msg: SipMessage): string[] {
  const se = getHeader(msg, 'session-expires') || getHeader(msg, 'x');
  if (!se) return [];
  const hasRefresher = /;refresher=/i.test(se);
  const value = hasRefresher ? se.trim() : `${se.trim()};refresher=uac`;
  return [`Session-Expires: ${value}`, `Require: timer`];
}

function detectLocalIp(): string {
  const interfaces = os.networkInterfaces();
  for (const ifaceList of Object.values(interfaces)) {
    if (!ifaceList) continue;
    for (const iface of ifaceList) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}
