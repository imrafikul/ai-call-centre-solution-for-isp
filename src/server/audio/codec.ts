/**
 * Real-time Telephony Audio Codec & Resampling Engine
 * - ITU-T G.711 mu-law (PCMU) & A-law (PCMA) <-> 16-bit Linear PCM
 * - 8kHz -> 16kHz 4-tap Catmull-Rom upsampling (SIP -> Gemini Live)
 * - 24kHz -> 8kHz Anti-aliased 7-tap FIR low-pass + 3:1 decimation (Gemini Live -> SIP)
 */

const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;

const MULAW_TO_LINEAR = new Int16Array(256);
const ALAW_TO_LINEAR = new Int16Array(256);

// Precompute ITU-T G.711 lookup tables for zero-overhead decoding
(function initG711Tables() {
  for (let i = 0; i < 256; i++) {
    // mu-law decode
    const mu = ~i & 0xff;
    const sign = mu & 0x80;
    const exponent = (mu >> 4) & 0x07;
    const mantissa = mu & 0x0f;
    let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
    sample -= MULAW_BIAS;
    MULAW_TO_LINEAR[i] = sign ? -sample : sample;

    // A-law decode
    const alaw = i ^ 0x55;
    const aSign = alaw & 0x80;
    const aExp = (alaw & 0x70) >> 4;
    let data = (alaw & 0x0f) << 4;
    data += 8;
    if (aExp !== 0) {
      data += 0x100;
    }
    if (aExp > 1) {
      data <<= aExp - 1;
    }
    ALAW_TO_LINEAR[i] = aSign ? data : -data;
  }
})();

export function linearToMulaw(sample: number): number {
  let s = sample;
  let sign = 0;
  if (s < 0) {
    sign = 0x80;
    s = -s;
  }
  if (s > MULAW_CLIP) s = MULAW_CLIP;
  s += MULAW_BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (s & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {
    // find highest set bit
  }
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  const mulawByte = ~(sign | (exponent << 4) | mantissa) & 0xff;
  return mulawByte;
}

export function linearToAlaw(sample: number): number {
  let s = sample;
  let sign = 0x80;
  if (s < 0) {
    sign = 0x00;
    s = -s - 1;
  }
  if (s > 32767) s = 32767;

  let exponent = 7;
  let mask = 0x4000;
  while ((s & mask) === 0 && exponent > 0) {
    exponent--;
    mask >>= 1;
  }

  let mantissa: number;
  if (exponent === 0) {
    mantissa = (s >> 4) & 0x0f;
  } else {
    mantissa = (s >> (exponent + 3)) & 0x0f;
  }

  return (sign | (exponent << 4) | mantissa) ^ 0x55;
}

export function decodeG711ToPcm16(
  payload: Uint8Array,
  codec: 'PCMU' | 'PCMA'
): Int16Array {
  const out = new Int16Array(payload.length);
  const table = codec === 'PCMU' ? MULAW_TO_LINEAR : ALAW_TO_LINEAR;
  for (let i = 0; i < payload.length; i++) {
    out[i] = table[payload[i]];
  }
  return out;
}

export function encodePcm16ToG711(
  pcm: Int16Array,
  codec: 'PCMU' | 'PCMA'
): Buffer {
  const out = Buffer.allocUnsafe(pcm.length);
  if (codec === 'PCMU') {
    for (let i = 0; i < pcm.length; i++) {
      out[i] = linearToMulaw(pcm[i]);
    }
  } else {
    for (let i = 0; i < pcm.length; i++) {
      out[i] = linearToAlaw(pcm[i]);
    }
  }
  return out;
}

/**
 * 8kHz -> 16kHz 2x Upsampler using 4-tap Catmull-Rom cubic interpolation
 * Preserves original samples at even indices and interpolates midpoints smoothly.
 */
export function resample8kTo16k(pcm8k: Int16Array): Int16Array {
  const n = pcm8k.length;
  if (n === 0) return new Int16Array(0);
  const out = new Int16Array(n * 2);

  for (let i = 0; i < n; i++) {
    out[i * 2] = pcm8k[i];

    const p0 = pcm8k[i - 1 < 0 ? 0 : i - 1];
    const p1 = pcm8k[i];
    const p2 = pcm8k[i + 1 >= n ? n - 1 : i + 1];
    const p3 = pcm8k[i + 2 >= n ? n - 1 : i + 2];

    // Catmull-Rom at t = 0.5: (-p0 + 9*p1 + 9*p2 - p3) / 16
    const mid = (-p0 + 9 * p1 + 9 * p2 - p3) / 16;
    out[i * 2 + 1] = clampInt16(mid);
  }
  return out;
}

/**
 * Stateful 24kHz -> 8kHz Anti-Aliased Downsampler
 * Uses a 7-tap symmetric low-pass FIR filter before 3:1 decimation
 * and carries overlap samples across chunks so streaming audio is click-free.
 */
export class Downsampler24kTo8k {
  private tail = new Int16Array(0);
  private phase = 0;

  reset(): void {
    this.tail = new Int16Array(0);
    this.phase = 0;
  }

  process(pcm24k: Int16Array): Int16Array {
    if (pcm24k.length === 0) return new Int16Array(0);

    const combined = new Int16Array(this.tail.length + pcm24k.length);
    combined.set(this.tail, 0);
    combined.set(pcm24k, this.tail.length);

    // Keep at least 6 samples of tail for the 7-tap FIR window
    if (combined.length < 7) {
      this.tail = combined;
      return new Int16Array(0);
    }

    const usableEnd = combined.length - 3;
    const estimatedOut = Math.ceil((usableEnd - Math.max(3, this.phase)) / 3);
    const out = new Int16Array(Math.max(0, estimatedOut));
    let outIdx = 0;
    let idx = Math.max(3, this.phase);

    while (idx < usableEnd) {
      // 7-tap low-pass FIR coefficients (cutoff ~3.6kHz @ 24kHz)
      const acc =
        combined[idx - 3] * 0.04 +
        combined[idx - 2] * 0.1 +
        combined[idx - 1] * 0.21 +
        combined[idx] * 0.3 +
        combined[idx + 1] * 0.21 +
        combined[idx + 2] * 0.1 +
        combined[idx + 3] * 0.04;
      out[outIdx++] = clampInt16(acc);
      idx += 3;
    }

    const keepFrom = Math.max(0, idx - 3);
    this.tail = combined.slice(keepFrom);
    this.phase = idx - keepFrom;

    return outIdx === out.length ? out : out.subarray(0, outIdx);
  }
}

export function pcm16ToBase64(pcm: Int16Array): string {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString(
    'base64'
  );
}

export function base64ToPcm16(b64: string): Int16Array {
  const buf = Buffer.from(b64, 'base64');
  const alignedLen = buf.byteLength - (buf.byteLength % 2);
  const out = new Int16Array(alignedLen / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

export function computeRmsEnergy(pcm: Int16Array): number {
  if (pcm.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / pcm.length);
}

function clampInt16(v: number): number {
  if (v > 32767) return 32767;
  if (v < -32768) return -32768;
  return Math.round(v);
}
