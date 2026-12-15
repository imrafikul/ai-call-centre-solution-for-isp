import dgram from 'dgram';
import crypto from 'crypto';
import {
  decodeG711ToPcm16,
  encodePcm16ToG711,
  resample8kTo16k,
  Downsampler24kTo8k,
  computeRmsEnergy,
} from '../audio/codec.ts';

export interface RtpSessionOptions {
  localBindIp: string;
  portRangeStart: number;
  portRangeEnd: number;
  remoteIp: string;
  remotePort: number;
  codec: 'PCMU' | 'PCMA';
  payloadType: number;
  telephoneEventPt: number | null;
  onAudio16k: (pcm16k: Int16Array, rmsEnergy: number) => void;
  onAudio8k?: (pcm8k: Int16Array) => void;
  onDtmfDigit?: (digit: string) => void;
  onSymmetricNatLatched?: (newEndpoint: string) => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

const FRAME_BYTES_8K = 160; // 20ms @ 8kHz, 1 byte per sample (G.711)
const FRAME_INTERVAL_MS = 20;

export class RtpSession {
  private socket: dgram.Socket;
  private localPort = 0;
  private remoteIp: string;
  private remotePort: number;
  private codec: 'PCMU' | 'PCMA';
  private payloadType: number;
  private telephoneEventPt: number | null;
  private readonly onAudio16k: (pcm16k: Int16Array, rmsEnergy: number) => void;
  private onAudio8k?: (pcm8k: Int16Array) => void;
  private readonly onDtmfDigit?: (digit: string) => void;
  private readonly onSymmetricNatLatched?: (newEndpoint: string) => void;
  private readonly onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;

  private readonly ssrc = crypto.randomBytes(4).readUInt32BE(0);
  private sequenceNumber = crypto.randomInt(0, 65535);
  private rtpTimestamp = crypto.randomInt(0, 0x7fffffff);
  private markerNext = true;

  private readonly downsampler = new Downsampler24kTo8k();
  private outboundChunks: Buffer[] = [];
  private outboundQueuedBytes = 0;
  private pacerTimer: NodeJS.Timeout | null = null;
  private nextPacerTickMs = 0;
  private inTalkspurt = false;
  private idleTickCount = 0;
  private closed = false;
  private symmetricLatched = false;
  private readonly options: RtpSessionOptions;
  private rxPackets = 0;
  private txPackets = 0;
  private lastSendErrorLogMs = 0;
  private pinholeTimers: NodeJS.Timeout[] = [];
  private lastDtmfTimestamp = -1;
  private lastDtmfEmittedAt = 0;

  constructor(options: RtpSessionOptions) {
    this.options = options;
    this.remoteIp = options.remoteIp;
    this.remotePort = options.remotePort;
    this.codec = options.codec;
    this.payloadType = options.payloadType;
    this.telephoneEventPt = options.telephoneEventPt;
    this.onAudio16k = options.onAudio16k;
    this.onAudio8k = options.onAudio8k;
    this.onDtmfDigit = options.onDtmfDigit;
    this.onSymmetricNatLatched = options.onSymmetricNatLatched;
    this.onLog = options.onLog;

    this.socket = dgram.createSocket('udp4');
  }

  async start(): Promise<number> {
    this.localPort = await this.bindPortInRange();

    try {
      this.socket.setRecvBufferSize(262144);
      this.socket.setSendBufferSize(262144);
    } catch {
      // ignore OS socket buffer limits
    }

    this.socket.on('message', (msg, rinfo) => {
      if (this.closed) return;
      this.handleIncomingRtp(msg, rinfo);
    });

    this.socket.on('error', (err) => {
      this.onLog?.('error', `RTP socket error: ${err.message}`);
    });

    // Send 3 immediate silence packets + staggered follow-ups to punch NAT pinhole (symmetric RTP)
    this.sendNatPinholeBurst();
    this.scheduleFollowUpPinholeBursts();

    // Start drift-compensated monotonic 20ms outbound pacing loop
    this.nextPacerTickMs = performance.now() + FRAME_INTERVAL_MS;
    this.scheduleNextPacerTick();

    this.onLog?.(
      'info',
      `RTP media bound on ${this.options.localBindIp}:${this.localPort} (${this.codec} PT=${this.payloadType}) -> ${this.remoteIp}:${this.remotePort}`
    );

    return this.localPort;
  }

  private scheduleNextPacerTick(): void {
    if (this.closed) return;
    const delayMs = Math.max(1, Math.round(this.nextPacerTickMs - performance.now()));
    this.pacerTimer = setTimeout(() => {
      this.pacerTimer = null;
      if (this.closed) return;

      const now = performance.now();
      // Catch up up to 3 frames if event loop had brief jitter; resync if stalled > 200ms
      if (now - this.nextPacerTickMs > 200) {
        this.nextPacerTickMs = now;
      }

      let framesSent = 0;
      while (this.nextPacerTickMs <= now + 2 && framesSent < 3) {
        this.tickOutboundFrame();
        this.nextPacerTickMs += FRAME_INTERVAL_MS;
        framesSent++;
      }

      if (framesSent === 0) {
        this.tickOutboundFrame();
        this.nextPacerTickMs += FRAME_INTERVAL_MS;
      }

      this.scheduleNextPacerTick();
    }, delayMs);
  }

  getLocalPort(): number {
    return this.localPort;
  }

  getRemoteEndpoint(): string {
    return this.remoteIp && this.remotePort
      ? `${this.remoteIp}:${this.remotePort}`
      : 'pending';
  }

  setRemoteEndpoint(params: {
    remoteIp: string;
    remotePort: number;
    codec: 'PCMU' | 'PCMA';
    payloadType: number;
    telephoneEventPt: number | null;
  }): void {
    this.remoteIp = params.remoteIp;
    this.remotePort = params.remotePort;
    this.codec = params.codec;
    this.payloadType = params.payloadType;
    this.telephoneEventPt = params.telephoneEventPt;
    this.symmetricLatched = false;
    this.sendNatPinholeBurst();
    this.scheduleFollowUpPinholeBursts();
    this.onLog?.(
      'info',
      `RTP remote media configured -> ${this.remoteIp}:${this.remotePort} (${this.codec} PT=${this.payloadType})`
    );
  }

  getQueuedDurationMs(): number {
    return (this.outboundQueuedBytes / FRAME_BYTES_8K) * FRAME_INTERVAL_MS;
  }

  /**
   * Accepts 24kHz 16-bit PCM from Gemini Live API, downsamples to 8kHz,
   * encodes to G.711 (PCMU/PCMA), and queues for 20ms RTP pacing.
   */
  enqueueGeminiAudio24k(pcm24k: Int16Array): void {
    if (this.closed || pcm24k.length === 0) return;

    const pcm8k = this.downsampler.process(pcm24k);
    if (pcm8k.length === 0) return;

    const g711 = encodePcm16ToG711(pcm8k, this.codec);
    this.outboundChunks.push(g711);
    this.outboundQueuedBytes += g711.length;

    // Safety cap: max 6 seconds buffered audio so long sentences are never clipped mid-word
    const maxBytes = 8000 * 6;
    while (this.outboundQueuedBytes > maxBytes && this.outboundChunks.length > 0) {
      const dropped = this.outboundChunks.shift();
      if (dropped) this.outboundQueuedBytes -= dropped.length;
    }
  }

  setOnAudio8k(handler?: (pcm8k: Int16Array) => void): void {
    this.onAudio8k = handler;
  }

  /**
   * Accepts 8kHz 16-bit PCM directly from a bridged human RTP leg,
   * encodes to G.711, and caps queue latency for natural full-duplex speech.
   */
  enqueuePcm8k(pcm8k: Int16Array, maxLatencyMs = 360): void {
    if (this.closed || pcm8k.length === 0) return;

    const g711 = encodePcm16ToG711(pcm8k, this.codec);
    this.outboundChunks.push(g711);
    this.outboundQueuedBytes += g711.length;

    const maxBytes = Math.max(FRAME_BYTES_8K * 2, Math.floor((maxLatencyMs / 1000) * 8000));
    while (this.outboundQueuedBytes > maxBytes && this.outboundChunks.length > 0) {
      const dropped = this.outboundChunks.shift();
      if (dropped) this.outboundQueuedBytes -= dropped.length;
    }
  }

  /**
   * Immediate barge-in flush: clears all queued AI audio so caller speech
   * interrupts playback with zero residual tail.
   */
  flushOutboundQueue(): void {
    this.outboundChunks = [];
    this.outboundQueuedBytes = 0;
    this.downsampler.reset();
    this.inTalkspurt = false;
    this.markerNext = true;
  }

  stop(): void {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.pinholeTimers) {
      clearTimeout(t);
    }
    this.pinholeTimers = [];
    if (this.pacerTimer) {
      clearTimeout(this.pacerTimer);
      this.pacerTimer = null;
    }
    this.outboundChunks = [];
    this.outboundQueuedBytes = 0;
    try {
      this.socket.close();
    } catch {
      // ignore socket already closed
    }
    this.onLog?.(
      'info',
      `RTP session closed (RX ${this.rxPackets} pkts, TX ${this.txPackets} pkts)`
    );
  }

  private handleIncomingRtp(packet: Buffer, rinfo: dgram.RemoteInfo): void {
    if (packet.length < 12) return;

    const version = (packet[0] >> 6) & 0x03;
    if (version !== 2) return;

    const padding = (packet[0] >> 5) & 0x01;
    const hasExtension = (packet[0] >> 4) & 0x01;
    const csrcCount = packet[0] & 0x0f;
    const pt = packet[1] & 0x7f;

    let offset = 12 + csrcCount * 4;
    if (hasExtension) {
      if (packet.length < offset + 4) return;
      const extLenWords = packet.readUInt16BE(offset + 2);
      offset += 4 + extLenWords * 4;
    }

    let end = packet.length;
    if (padding && end > offset) {
      const padLen = packet[end - 1];
      if (padLen > 0 && padLen <= end - offset) {
        end -= padLen;
      }
    }

    if (end <= offset) return;

    // Symmetric RTP NAT latching: follow the actual remote source IP/port
    if (
      !this.symmetricLatched ||
      rinfo.address !== this.remoteIp ||
      rinfo.port !== this.remotePort
    ) {
      if (rinfo.address !== this.remoteIp || rinfo.port !== this.remotePort) {
        this.remoteIp = rinfo.address;
        this.remotePort = rinfo.port;
        const latched = `${this.remoteIp}:${this.remotePort}`;
        this.onLog?.(
          'info',
          `Symmetric RTP latched onto NAT endpoint ${latched}`
        );
        this.onSymmetricNatLatched?.(latched);
      }
      this.symmetricLatched = true;
    }

    // Parse RFC 2833/4733 DTMF telephone-event packets
    if (this.telephoneEventPt !== null && pt === this.telephoneEventPt) {
      if (end - offset >= 4 && this.onDtmfDigit) {
        const eventCode = packet[offset];
        const endFlag = (packet[offset + 1] & 0x80) !== 0;
        const rtpTs = packet.readUInt32BE(4);
        const now = Date.now();
        if (
          endFlag &&
          (rtpTs !== this.lastDtmfTimestamp || now - this.lastDtmfEmittedAt > 250)
        ) {
          this.lastDtmfTimestamp = rtpTs;
          this.lastDtmfEmittedAt = now;
          const digit =
            eventCode >= 0 && eventCode <= 9
              ? String(eventCode)
              : eventCode === 10
                ? '*'
                : eventCode === 11
                  ? '#'
                  : null;
          if (digit) {
            this.onDtmfDigit(digit);
          }
        }
      }
      return;
    }

    // Determine codec from PT if valid
    const activeCodec: 'PCMU' | 'PCMA' =
      pt === 8 ? 'PCMA' : pt === 0 ? 'PCMU' : this.codec;

    this.rxPackets++;
    const payload = packet.subarray(offset, end);
    const pcm8k = decodeG711ToPcm16(payload, activeCodec);
    if (this.onAudio8k) {
      this.onAudio8k(pcm8k);
    }
    const rmsEnergy = computeRmsEnergy(pcm8k);
    const pcm16k = resample8kTo16k(pcm8k);

    this.onAudio16k(pcm16k, rmsEnergy);
  }

  private tickOutboundFrame(): void {
    if (this.closed) return;

    if (this.outboundQueuedBytes < FRAME_BYTES_8K) {
      this.inTalkspurt = false;
      // Send 1 quiet G.711 silence frame every 200ms (10 ticks * 20ms) when idle
      // so NAT pinholes stay open and PBX jitter buffers/rtptimeout stay locked.
      this.idleTickCount++;
      if (this.idleTickCount >= 10 && this.remoteIp && this.remotePort) {
        this.idleTickCount = 0;
        const silenceByte = this.codec === 'PCMU' ? 0xff : 0xd5;
        this.sendRtpPacket(Buffer.alloc(FRAME_BYTES_8K, silenceByte));
      } else {
        this.rtpTimestamp = (this.rtpTimestamp + FRAME_BYTES_8K) >>> 0;
      }
      return;
    }

    if (!this.inTalkspurt) {
      this.inTalkspurt = true;
      this.markerNext = true;
    }
    this.idleTickCount = 0;
    const frame = this.consumeOutboundBytes(FRAME_BYTES_8K);
    this.sendRtpPacket(frame);
  }

  private consumeOutboundBytes(byteCount: number): Buffer {
    const out = Buffer.allocUnsafe(byteCount);
    let written = 0;

    while (written < byteCount && this.outboundChunks.length > 0) {
      const head = this.outboundChunks[0];
      const needed = byteCount - written;

      if (head.length <= needed) {
        head.copy(out, written);
        written += head.length;
        this.outboundQueuedBytes -= head.length;
        this.outboundChunks.shift();
      } else {
        head.copy(out, written, 0, needed);
        this.outboundChunks[0] = head.subarray(needed);
        this.outboundQueuedBytes -= needed;
        written += needed;
      }
    }

    return out;
  }

  private scheduleFollowUpPinholeBursts(): void {
    for (const t of this.pinholeTimers) {
      clearTimeout(t);
    }
    this.pinholeTimers = [];
    if (this.closed || !this.remoteIp || !this.remotePort) return;

    const t1 = setTimeout(() => {
      if (!this.closed && this.rxPackets === 0) {
        this.sendNatPinholeBurst();
      }
    }, 600);
    const t2 = setTimeout(() => {
      if (!this.closed && this.rxPackets === 0) {
        this.sendNatPinholeBurst();
      }
    }, 1800);
    const t3 = setTimeout(() => {
      if (!this.closed && this.rxPackets === 0) {
        this.onLog?.(
          'warn',
          `No inbound RTP packets received after 4s (expected from ${this.remoteIp}:${this.remotePort})`
        );
      }
    }, 4000);
    this.pinholeTimers.push(t1, t2, t3);
  }

  private sendNatPinholeBurst(): void {
    if (!this.remoteIp || !this.remotePort) return;
    const silenceByte = this.codec === 'PCMU' ? 0xff : 0xd5;
    const silenceFrame = Buffer.alloc(FRAME_BYTES_8K, silenceByte);
    for (let i = 0; i < 3; i++) {
      this.sendRtpPacket(silenceFrame);
    }
  }

  private sendRtpPacket(payload: Buffer): void {
    if (this.closed || !this.remoteIp || !this.remotePort) return;

    const packet = Buffer.allocUnsafe(12 + payload.length);
    packet[0] = 0x80; // V=2, P=0, X=0, CC=0
    packet[1] = (this.markerNext ? 0x80 : 0x00) | (this.payloadType & 0x7f);
    this.markerNext = false;

    packet.writeUInt16BE(this.sequenceNumber & 0xffff, 2);
    packet.writeUInt32BE(this.rtpTimestamp >>> 0, 4);
    packet.writeUInt32BE(this.ssrc >>> 0, 8);
    payload.copy(packet, 12);

    this.sequenceNumber = (this.sequenceNumber + 1) & 0xffff;
    this.rtpTimestamp = (this.rtpTimestamp + payload.length) >>> 0;
    this.txPackets++;

    try {
      this.socket.send(packet, this.remotePort, this.remoteIp, (err) => {
        if (err && !this.closed) {
          const now = Date.now();
          if (now - this.lastSendErrorLogMs > 5000) {
            this.lastSendErrorLogMs = now;
            this.onLog?.('warn', `RTP send notice: ${err.message}`);
          }
        }
      });
    } catch {
      // ignore if socket closed concurrently
    }
  }

  private async bindPortInRange(): Promise<number> {
    const start = this.options.portRangeStart;
    const end = this.options.portRangeEnd;

    // Prefer even RTP ports per RFC 3550
    for (let port = start % 2 === 0 ? start : start + 1; port <= end; port += 2) {
      const bound = await this.tryBind(port);
      if (bound !== null) return bound;
    }

    // Fallback to OS-assigned ephemeral UDP port
    const ephemeral = await this.tryBind(0);
    if (ephemeral !== null) return ephemeral;

    throw new Error('Failed to bind local RTP UDP socket');
  }

  private tryBind(port: number): Promise<number | null> {
    return new Promise((resolve) => {
      const onError = () => {
        this.socket.removeListener('listening', onListening);
        resolve(null);
      };
      const onListening = () => {
        this.socket.removeListener('error', onError);
        const addr = this.socket.address();
        resolve(typeof addr === 'object' ? addr.port : port);
      };
      this.socket.once('error', onError);
      this.socket.once('listening', onListening);
      try {
        this.socket.bind(port, '0.0.0.0');
      } catch {
        resolve(null);
      }
    });
  }
}
