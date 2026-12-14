import { spawn } from 'child_process';

const ttsCache = new Map<string, Int16Array>();
const MAX_CACHE_ENTRIES = 250;

function setCachedChunk(key: string, pcm: Int16Array): void {
  if (ttsCache.has(key)) {
    ttsCache.delete(key);
  }
  ttsCache.set(key, pcm);
  if (ttsCache.size > MAX_CACHE_ENTRIES) {
    const oldest = ttsCache.keys().next().value;
    if (oldest) ttsCache.delete(oldest);
  }
}

function prepareTextForSpeech(rawText: string, lang: 'bn' | 'en'): string {
  let text = String(rawText || '')
    .replace(/[*_`#•]+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/->|=>/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();

  if (lang === 'bn') {
    text = text
      .replace(/\/মাস/g, ' প্রতি মাসে')
      .replace(/\/mo\b/gi, ' প্রতি মাসে')
      .replace(/\bMbps\b/gi, 'এম বি পি এস')
      .replace(/\bGbps\b/gi, 'জি বি পি এস')
      .replace(/\bBDT\b/gi, 'টাকা')
      .replace(/৳/g, 'টাকা ')
      .replace(/\bTk\.?\b/gi, 'টাকা')
      .replace(/\bPPPoE\b/gi, 'পি পি পি ও ই')
      .replace(/\bONU\b/gi, 'ও এন ইউ')
      .replace(/\bLOS\b/gi, 'লস')
      .replace(/\bMAC\b/gi, 'ম্যাক')
      .replace(/\bTrxID\b|\bTxID\b/gi, 'ট্রানজেকশন আইডি')
      .replace(/\bbKash\b/gi, 'বিকাশ')
      .replace(/\bNagad\b/gi, 'নগদ')
      .replace(/\bRocket\b/gi, 'রকেট')
      .replace(/\bWi-?Fi\b/gi, 'ওয়াইফাই')
      .replace(/\bRouter\b/gi, 'রাউটার')
      .replace(/\bETA\b/gi, 'সম্ভাব্য সময়')
      .replace(/\s*—\s*/g, ', ')
      .replace(/\s*\|\s*/g, ', ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  return text;
}

function splitIntoTtsChunks(rawText: string, maxLen = 175): string[] {
  const clean = String(rawText || '')
    .replace(/[*_`#•]+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];

  const sentences = clean
    .split(/(?<=[।.!?\n])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const sentence of sentences) {
    if (sentence.length <= maxLen) {
      chunks.push(sentence);
      continue;
    }
    const subParts = sentence.split(/(?<=[,;:])\s+/);
    let current = '';
    for (const part of subParts) {
      if (part.length > maxLen) {
        if (current) {
          chunks.push(current.trim());
          current = '';
        }
        const words = part.split(/\s+/);
        let buf = '';
        for (const w of words) {
          if ((buf + ' ' + w).trim().length > maxLen) {
            if (buf) chunks.push(buf.trim());
            buf = w;
          } else {
            buf = buf ? `${buf} ${w}` : w;
          }
        }
        if (buf) chunks.push(buf.trim());
      } else if ((current + ' ' + part).trim().length > maxLen) {
        if (current) chunks.push(current.trim());
        current = part;
      } else {
        current = current ? `${current} ${part}` : part;
      }
    }
    if (current.trim()) chunks.push(current.trim());
  }

  return chunks;
}

function detectChunkLanguage(
  chunk: string,
  preferredLang: 'bn' | 'en' | 'bilingual'
): 'bn' | 'en' {
  if (/[\u0980-\u09FF]/.test(chunk)) return 'bn';
  if (preferredLang === 'bn') return 'bn';
  if (
    preferredLang === 'bilingual' &&
    /\b(assalamu|alaikum|vai|vaiya|bhai|apu|taka|koto|kivabe|amar|apnar|dhonnobad|bikash|bikas|nogod|notun|cholche)\b/i.test(
      chunk
    )
  ) {
    return 'bn';
  }
  return 'en';
}

function decodeMp3ToPcm24k(mp3Buffer: Buffer): Promise<Int16Array | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: Int16Array | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    try {
      const proc = spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-f',
          's16le',
          '-acodec',
          'pcm_s16le',
          '-ar',
          '24000',
          '-ac',
          '1',
          'pipe:1',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );

      const outChunks: Buffer[] = [];
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish(null);
      }, 6000);

      proc.stdout.on('data', (chunk: Buffer) => {
        outChunks.push(chunk);
      });

      proc.on('error', () => {
        clearTimeout(timer);
        finish(null);
      });

      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 || outChunks.length === 0) {
          finish(null);
          return;
        }
        const merged = Buffer.concat(outChunks);
        const sampleCount = Math.floor(merged.length / 2);
        if (sampleCount === 0) {
          finish(null);
          return;
        }
        const pcm = new Int16Array(sampleCount);
        for (let i = 0; i < sampleCount; i++) {
          pcm[i] = merged.readInt16LE(i * 2);
        }
        finish(pcm);
      });

      proc.stdin.on('error', () => {
        // ignore broken pipe
      });
      proc.stdin.end(mp3Buffer);
    } catch {
      finish(null);
    }
  });
}

async function synthesizeChunkPcm24k(
  chunk: string,
  lang: 'bn' | 'en'
): Promise<Int16Array | null> {
  const cacheKey = `${lang}:${chunk}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  try {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${lang}&q=${encodeURIComponent(chunk)}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Referer: 'https://translate.google.com/',
      },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    if (!arrayBuf || arrayBuf.byteLength < 64) return null;
    const pcm = await decodeMp3ToPcm24k(Buffer.from(arrayBuf));
    if (pcm && pcm.length > 0) {
      setCachedChunk(cacheKey, pcm);
      return pcm;
    }
    return null;
  } catch {
    return null;
  }
}

export async function synthesizeSpeechPcm24k(
  text: string,
  preferredLang: 'bn' | 'en' | 'bilingual' = 'bilingual'
): Promise<Int16Array | null> {
  const initialLang = detectChunkLanguage(text, preferredLang);
  const preparedText = prepareTextForSpeech(text, initialLang);
  const chunks = splitIntoTtsChunks(preparedText);
  if (chunks.length === 0) return null;

  const decodedParts: Int16Array[] = [];
  const gapSamples = 2400; // 100ms natural pause between sentences

  for (const chunk of chunks) {
    const lang = detectChunkLanguage(chunk, preferredLang);
    const spokenChunk = prepareTextForSpeech(chunk, lang);
    if (!spokenChunk) continue;
    const pcm = await synthesizeChunkPcm24k(spokenChunk, lang);
    if (pcm && pcm.length > 0) {
      decodedParts.push(pcm);
    }
  }

  if (decodedParts.length === 0) return null;

  const totalSamples =
    decodedParts.reduce((acc, part) => acc + part.length, 0) +
    Math.max(0, decodedParts.length - 1) * gapSamples;
  const combined = new Int16Array(totalSamples);
  let offset = 0;
  for (let i = 0; i < decodedParts.length; i++) {
    const part = decodedParts[i];
    combined.set(part, offset);
    offset += part.length;
    if (i < decodedParts.length - 1) {
      offset += gapSamples;
    }
  }
  return combined;
}

export function generateSoftTone24k(durationMs = 180, freqHz = 520): Int16Array {
  const sampleRate = 24000;
  const totalSamples = Math.floor((sampleRate * durationMs) / 1000);
  const out = new Int16Array(totalSamples);
  const fadeSamples = Math.min(480, Math.floor(totalSamples / 4));
  for (let i = 0; i < totalSamples; i++) {
    const env =
      i < fadeSamples
        ? i / fadeSamples
        : i > totalSamples - fadeSamples
          ? (totalSamples - i) / fadeSamples
          : 1;
    out[i] = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 2600 * env);
  }
  return out;
}

export function generateHoldChimePcm8k(): Int16Array {
  const sampleRate = 8000;
  // Two gentle chime notes (C5 -> E5) over ~0.9s + calm pause
  const totalSamples = Math.floor(sampleRate * 1.1);
  const out = new Int16Array(totalSamples);
  const notes = [
    { start: 0, dur: 0.36, freq: 523.25 },
    { start: 0.42, dur: 0.48, freq: 659.25 },
  ];
  for (const n of notes) {
    const sIdx = Math.floor(n.start * sampleRate);
    const nLen = Math.floor(n.dur * sampleRate);
    const attack = Math.floor(0.025 * sampleRate);
    for (let j = 0; j < nLen && sIdx + j < totalSamples; j++) {
      const env =
        j < attack ? j / attack : Math.pow(1 - j / nLen, 1.8);
      const sample =
        Math.sin((2 * Math.PI * n.freq * j) / sampleRate) * 2100 * env;
      out[sIdx + j] = Math.round(sample);
    }
  }
  return out;
}

