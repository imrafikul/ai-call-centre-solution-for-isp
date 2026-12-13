import fs from 'fs';
import path from 'path';
import { getTenantDir } from '../config/store.ts';
import { Downsampler24kTo8k } from './codec.ts';

const SAMPLE_RATE = 8000;
const BUCKET_SAMPLES = SAMPLE_RATE; // 1 second per bucket
const MAX_RECORDING_SECONDS = 30 * 60; // 30 minute safety cap
const MAX_STORED_RECORDINGS = 200;

export function assertValidRecordingId(id: string): string {
  const clean = String(id || '').trim();
  if (!/^[a-zA-Z0-9_\-]{3,96}$/.test(clean)) {
    throw new Error('Invalid recording identifier.');
  }
  return clean;
}

export function getRecordingsDir(uid: string): string {
  const dir = path.join(getTenantDir(uid), 'recordings');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function getRecordingFilePath(uid: string, recordingId: string): string {
  const cleanId = assertValidRecordingId(recordingId);
  const recordingsDir = getRecordingsDir(uid);
  const resolved = path.resolve(recordingsDir, `${cleanId}.wav`);
  if (!resolved.startsWith(recordingsDir + path.sep)) {
    throw new Error('Recording path escapes tenant recordings directory.');
  }
  return resolved;
}

export function recordingExists(uid: string, recordingId: string): boolean {
  try {
    const p = getRecordingFilePath(uid, recordingId);
    return fs.existsSync(p) && fs.statSync(p).size > 44;
  } catch {
    return false;
  }
}

export function clearTenantRecordings(uid: string): void {
  try {
    const dir = getRecordingsDir(uid);
    for (const file of fs.readdirSync(dir)) {
      if (file.endsWith('.wav')) {
        try {
          fs.unlinkSync(path.join(dir, file));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

function pruneOldRecordings(uid: string): void {
  try {
    const dir = getRecordingsDir(uid);
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.wav'))
      .map((name) => {
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        return { full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const stale of files.slice(MAX_STORED_RECORDINGS)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

export function getRecordingStorageStats(
  uid: string,
  retentionDays: number
): {
  count: number;
  totalBytes: number;
  retentionDays: number;
  oldestAt: string | null;
  newestAt: string | null;
} {
  try {
    const dir = getRecordingsDir(uid);
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.wav'))
      .map((name) => {
        const full = path.resolve(dir, name);
        if (!full.startsWith(dir + path.sep)) return null;
        const stat = fs.statSync(full);
        return { size: stat.size, mtimeMs: stat.mtimeMs };
      })
      .filter((x): x is { size: number; mtimeMs: number } => Boolean(x));

    if (files.length === 0) {
      return {
        count: 0,
        totalBytes: 0,
        retentionDays,
        oldestAt: null,
        newestAt: null,
      };
    }

    let totalBytes = 0;
    let oldestMs = files[0].mtimeMs;
    let newestMs = files[0].mtimeMs;
    for (const f of files) {
      totalBytes += f.size;
      if (f.mtimeMs < oldestMs) oldestMs = f.mtimeMs;
      if (f.mtimeMs > newestMs) newestMs = f.mtimeMs;
    }

    return {
      count: files.length,
      totalBytes,
      retentionDays,
      oldestAt: new Date(oldestMs).toISOString(),
      newestAt: new Date(newestMs).toISOString(),
    };
  } catch {
    return {
      count: 0,
      totalBytes: 0,
      retentionDays,
      oldestAt: null,
      newestAt: null,
    };
  }
}

export function pruneRecordingsOlderThanDays(
  uid: string,
  days: number
): { deletedCount: number; freedBytes: number } {
  const safeDays = Math.max(1, Math.min(365, Math.round(days)));
  const cutoffMs = Date.now() - safeDays * 24 * 60 * 60 * 1000;
  let deletedCount = 0;
  let freedBytes = 0;

  try {
    const dir = getRecordingsDir(uid);
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.wav')) continue;
      const full = path.resolve(dir, name);
      if (!full.startsWith(dir + path.sep)) continue;
      try {
        const stat = fs.statSync(full);
        if (stat.mtimeMs < cutoffMs) {
          fs.unlinkSync(full);
          deletedCount++;
          freedBytes += stat.size;
        }
      } catch {
        // ignore single file errors
      }
    }
  } catch {
    // ignore
  }

  return { deletedCount, freedBytes };
}

function crc32Buffer(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Packages up to 100 latest WAV recordings for a tenant into a valid standard ZIP buffer (store method, zero external dependencies).
 */
export function buildTenantRecordingsZip(uid: string): Buffer {
  const dir = getRecordingsDir(uid);
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.wav'))
    .map((name) => {
      const full = path.resolve(dir, name);
      if (!full.startsWith(dir + path.sep)) return null;
      const stat = fs.statSync(full);
      return { name, full, mtimeMs: stat.mtimeMs };
    })
    .filter((x): x is { name: string; full: string; mtimeMs: number } => Boolean(x))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 100);

  if (files.length === 0) {
    throw new Error('No call recordings available to export.');
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const data = fs.readFileSync(file.full);
    const nameBuf = Buffer.from(file.name, 'utf-8');
    const crc = crc32Buffer(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // store (WAV is fast & already compact 8kHz mono)
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function downsample16kTo8k(pcm16k: Int16Array): Int16Array {
  const outLen = Math.floor(pcm16k.length / 2);
  if (outLen <= 0) return new Int16Array(0);
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    out[i] = Math.round((pcm16k[i * 2] + pcm16k[i * 2 + 1]) * 0.5);
  }
  return out;
}

/**
 * Dual-track timestamp-aligned 8kHz mono WAV call recorder.
 * Captures caller speech + AI (or bridged human) speech into a single
 * clean browser-playable WAV file with zero external binary dependencies.
 */
export class CallAudioRecorder {
  private readonly tenantUid: string;
  private readonly recordingId: string;
  private readonly startedAtMs: number;
  private readonly aiDownsampler = new Downsampler24kTo8k();

  private buckets = new Map<number, Int32Array>();
  private maxSampleIndex = 0;
  private callerCursor = 0;
  private aiCursor = 0;
  private hasAudio = false;
  private finalized = false;

  constructor(tenantUid: string, recordingId: string) {
    this.tenantUid = tenantUid;
    this.recordingId = assertValidRecordingId(recordingId);
    this.startedAtMs = Date.now();
  }

  getRecordingId(): string {
    return this.recordingId;
  }

  private getElapsedSamples(): number {
    const elapsedMs = Math.max(0, Date.now() - this.startedAtMs);
    return Math.min(
      MAX_RECORDING_SECONDS * SAMPLE_RATE,
      Math.floor((elapsedMs / 1000) * SAMPLE_RATE)
    );
  }

  private mixIntoTimeline(samples8k: Int16Array, startSample: number): number {
    if (this.finalized || samples8k.length === 0) return startSample;

    const maxAllowed = MAX_RECORDING_SECONDS * SAMPLE_RATE;
    let cursor = Math.max(0, startSample);

    for (let i = 0; i < samples8k.length; i++) {
      if (cursor >= maxAllowed) break;
      const bucketIdx = Math.floor(cursor / BUCKET_SAMPLES);
      const offset = cursor - bucketIdx * BUCKET_SAMPLES;
      let bucket = this.buckets.get(bucketIdx);
      if (!bucket) {
        bucket = new Int32Array(BUCKET_SAMPLES);
        this.buckets.set(bucketIdx, bucket);
      }
      bucket[offset] += samples8k[i];
      cursor++;
    }

    if (cursor > this.maxSampleIndex) {
      this.maxSampleIndex = cursor;
    }
    this.hasAudio = true;
    return cursor;
  }

  appendCallerPcm16k(pcm16k: Int16Array): void {
    if (this.finalized || pcm16k.length === 0) return;
    const pcm8k = downsample16kTo8k(pcm16k);
    this.appendCallerPcm8k(pcm8k);
  }

  appendCallerPcm8k(pcm8k: Int16Array): void {
    if (this.finalized || pcm8k.length === 0) return;
    const nowSample = this.getElapsedSamples();
    // Snap forward only if a real silence/jitter gap > 200ms occurred
    if (nowSample > this.callerCursor + 1600 || this.callerCursor === 0) {
      this.callerCursor = Math.max(0, nowSample - pcm8k.length);
    }
    this.callerCursor = this.mixIntoTimeline(pcm8k, this.callerCursor);
  }

  appendAiPcm24k(pcm24k: Int16Array): void {
    if (this.finalized || pcm24k.length === 0) return;
    const pcm8k = this.aiDownsampler.process(pcm24k);
    this.appendAiPcm8k(pcm8k);
  }

  appendAiPcm8k(pcm8k: Int16Array): void {
    if (this.finalized || pcm8k.length === 0) return;
    const nowSample = this.getElapsedSamples();
    // Gemini sends bursts ahead of real-time; keep burst continuous, snap forward after idle gaps
    if (this.aiCursor === 0 || nowSample > this.aiCursor + 1200) {
      this.aiCursor = nowSample;
    }
    this.aiCursor = this.mixIntoTimeline(pcm8k, this.aiCursor);
  }

  /**
   * When caller barges in and interrupts buffered AI playback, realign AI cursor to real time.
   */
  handleAiInterrupted(): void {
    if (this.finalized) return;
    this.aiDownsampler.reset();
    const nowSample = this.getElapsedSamples();
    if (this.aiCursor > nowSample) {
      this.aiCursor = nowSample;
    }
  }

  finalize(): { saved: boolean; recordingId: string; durationSec: number } {
    if (this.finalized) {
      return { saved: false, recordingId: this.recordingId, durationSec: 0 };
    }
    this.finalized = true;

    if (!this.hasAudio || this.maxSampleIndex < 800) {
      this.buckets.clear();
      return { saved: false, recordingId: this.recordingId, durationSec: 0 };
    }

    const totalSamples = this.maxSampleIndex;
    const dataByteLength = totalSamples * 2;
    const wavBuffer = Buffer.alloc(44 + dataByteLength);

    // Standard RIFF/WAVE header (8kHz, 16-bit signed PCM, mono)
    wavBuffer.write('RIFF', 0, 4, 'ascii');
    wavBuffer.writeUInt32LE(36 + dataByteLength, 4);
    wavBuffer.write('WAVE', 8, 4, 'ascii');
    wavBuffer.write('fmt ', 12, 4, 'ascii');
    wavBuffer.writeUInt32LE(16, 16); // PCM fmt chunk size
    wavBuffer.writeUInt16LE(1, 20); // PCM format = 1
    wavBuffer.writeUInt16LE(1, 22); // Mono = 1 channel
    wavBuffer.writeUInt32LE(SAMPLE_RATE, 24);
    wavBuffer.writeUInt32LE(SAMPLE_RATE * 2, 28); // Byte rate
    wavBuffer.writeUInt16LE(2, 32); // Block align
    wavBuffer.writeUInt16LE(16, 34); // Bits per sample
    wavBuffer.write('data', 36, 4, 'ascii');
    wavBuffer.writeUInt32LE(dataByteLength, 40);

    for (const [bucketIdx, bucket] of this.buckets.entries()) {
      const baseSample = bucketIdx * BUCKET_SAMPLES;
      const limit = Math.min(BUCKET_SAMPLES, totalSamples - baseSample);
      for (let i = 0; i < limit; i++) {
        let mixed = bucket[i];
        if (mixed > 32767) mixed = 32767;
        else if (mixed < -32768) mixed = -32768;
        wavBuffer.writeInt16LE(mixed, 44 + (baseSample + i) * 2);
      }
    }

    this.buckets.clear();

    try {
      const outPath = getRecordingFilePath(this.tenantUid, this.recordingId);
      fs.writeFileSync(outPath, wavBuffer, { mode: 0o600 });
      pruneOldRecordings(this.tenantUid);
      return {
        saved: true,
        recordingId: this.recordingId,
        durationSec: Math.max(1, Math.round(totalSamples / SAMPLE_RATE)),
      };
    } catch {
      return { saved: false, recordingId: this.recordingId, durationSec: 0 };
    }
  }
}
