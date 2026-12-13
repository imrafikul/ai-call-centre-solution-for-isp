import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';

export interface CandidateGeminiKey {
  id: string;
  label: string;
  maskedPreview: string;
  apiKey: string;
  keyHash: string;
  source: 'personal' | 'platform' | 'env';
}

export type GeminiFailureCategory = 'quota' | 'auth' | 'transient';

interface KeyHealthRecord {
  cooldownUntil: number;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  lastError: string | null;
  lastFailureCategory: GeminiFailureCategory | null;
  lastUsedAt: string | null;
  lastFailedAt: string | null;
}

const healthByHash = new Map<string, KeyHealthRecord>();
const liveClientCache = new Map<string, GoogleGenAI>();
const standardClientCache = new Map<string, GoogleGenAI>();

export function hashApiKey(secret: string): string {
  return crypto.createHash('sha256').update(secret.trim(), 'utf8').digest('hex');
}

export function maskApiKey(secret: string): string {
  const clean = secret.trim();
  if (clean.length <= 8) return '****';
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

export function parseRawApiKeyList(raw: string): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const results: string[] = [];

  for (const token of raw.split(/[\r\n,;]+/)) {
    const cleaned = token.trim().replace(/^["']+|["']+$/g, '').trim();
    if (!cleaned || cleaned === 'MY_GEMINI_API_KEY' || cleaned.length < 8) {
      continue;
    }
    const h = hashApiKey(cleaned);
    if (!seen.has(h)) {
      seen.add(h);
      results.push(cleaned);
    }
  }
  return results;
}

export function resolveServerEnvGeminiKeys(): CandidateGeminiKey[] {
  const rawSources: Array<{ labelPrefix: string; value?: string }> = [
    { labelPrefix: 'Env GEMINI_API_KEY', value: process.env.GEMINI_API_KEY },
    { labelPrefix: 'Env GEMINI_API_KEYS', value: process.env.GEMINI_API_KEYS },
  ];

  // Collect unlimited numbered environment keys: GEMINI_API_KEY_1, GEMINI_API_KEY_2, ...
  const numberedEnvNames = Object.keys(process.env)
    .filter((k) => /^GEMINI_API_KEY_\d+$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.split('_').pop() || '0');
      const nb = Number(b.split('_').pop() || '0');
      return na - nb;
    });

  for (const envName of numberedEnvNames) {
    rawSources.push({ labelPrefix: `Env ${envName}`, value: process.env[envName] });
  }

  rawSources.push(
    { labelPrefix: 'Env GOOGLE_API_KEY', value: process.env.GOOGLE_API_KEY },
    { labelPrefix: 'Env API_KEY', value: process.env.API_KEY }
  );

  const seen = new Set<string>();
  const candidates: CandidateGeminiKey[] = [];

  for (const src of rawSources) {
    if (!src.value) continue;
    const keys = parseRawApiKeyList(src.value);
    keys.forEach((apiKey, idx) => {
      const keyHash = hashApiKey(apiKey);
      if (seen.has(keyHash)) return;
      seen.add(keyHash);
      const label =
        keys.length > 1 ? `${src.labelPrefix} #${idx + 1}` : src.labelPrefix;
      candidates.push({
        id: `env-${keyHash.slice(0, 10)}`,
        label,
        maskedPreview: maskApiKey(apiKey),
        apiKey,
        keyHash,
        source: 'env',
      });
    });
  }

  return candidates;
}

export function getCachedLiveAiClient(apiKey: string): GoogleGenAI {
  const keyHash = hashApiKey(apiKey);
  let client = liveClientCache.get(keyHash);
  if (!client) {
    client = new GoogleGenAI({
      apiKey: apiKey.trim(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    liveClientCache.set(keyHash, client);
  }
  return client;
}

export function getCachedStandardAiClient(apiKey: string): GoogleGenAI {
  const keyHash = hashApiKey(apiKey);
  let client = standardClientCache.get(keyHash);
  if (!client) {
    client = new GoogleGenAI({
      apiKey: apiKey.trim(),
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    standardClientCache.set(keyHash, client);
  }
  return client;
}

export function classifyGeminiError(
  errorMessage: string,
  closeCode?: number
): GeminiFailureCategory {
  const msg = (errorMessage || '').toLowerCase();

  if (
    closeCode === 4029 ||
    /\b429\b|resource_exhausted|quota|rate[\s_-]?limit|too many requests|limit exceeded|exhausted/.test(
      msg
    )
  ) {
    return 'quota';
  }

  if (
    /\b(400|401|403)\b|api_key_invalid|api key not valid|api key expired|permission_denied|unauthenticated|invalid api key|suspended|billing|access_token_scope_insufficient/.test(
      msg
    )
  ) {
    return 'auth';
  }

  if (closeCode === 1008) {
    return msg.includes('quota') || msg.includes('limit') ? 'quota' : 'auth';
  }

  return 'transient';
}

function getOrCreateHealth(keyHash: string): KeyHealthRecord {
  let rec = healthByHash.get(keyHash);
  if (!rec) {
    rec = {
      cooldownUntil: 0,
      consecutiveFailures: 0,
      totalFailures: 0,
      totalSuccesses: 0,
      lastError: null,
      lastFailureCategory: null,
      lastUsedAt: null,
      lastFailedAt: null,
    };
    healthByHash.set(keyHash, rec);
  }
  return rec;
}

export function reportKeySuccess(keyHash: string): void {
  const rec = getOrCreateHealth(keyHash);
  rec.cooldownUntil = 0;
  rec.consecutiveFailures = 0;
  rec.totalSuccesses += 1;
  rec.lastError = null;
  rec.lastFailureCategory = null;
  rec.lastUsedAt = new Date().toISOString();
}

export function reportKeyFailure(
  keyHash: string,
  errorMessage: string,
  closeCode?: number
): { category: GeminiFailureCategory; cooldownMs: number } {
  const rec = getOrCreateHealth(keyHash);
  const category = classifyGeminiError(errorMessage, closeCode);
  rec.consecutiveFailures += 1;
  rec.totalFailures += 1;
  rec.lastFailureCategory = category;
  rec.lastFailedAt = new Date().toISOString();
  rec.lastError = (errorMessage || `Error code ${closeCode ?? 'unknown'}`).slice(
    0,
    240
  );

  let cooldownMs: number;
  if (category === 'auth') {
    cooldownMs = 30 * 60_000; // 30 min cooldown for invalid/unauthorized key
  } else if (category === 'quota') {
    const schedule = [3 * 60_000, 10 * 60_000, 30 * 60_000, 60 * 60_000];
    cooldownMs =
      schedule[Math.min(rec.consecutiveFailures - 1, schedule.length - 1)];
  } else {
    const schedule = [30_000, 60_000, 180_000, 300_000];
    cooldownMs =
      schedule[Math.min(rec.consecutiveFailures - 1, schedule.length - 1)];
  }

  rec.cooldownUntil = Date.now() + cooldownMs;
  return { category, cooldownMs };
}

export function resetKeyHealth(keyHash?: string): void {
  if (keyHash) {
    const rec = healthByHash.get(keyHash);
    if (rec) {
      rec.cooldownUntil = 0;
      rec.consecutiveFailures = 0;
      rec.lastError = null;
      rec.lastFailureCategory = null;
    }
    return;
  }
  for (const rec of healthByHash.values()) {
    rec.cooldownUntil = 0;
    rec.consecutiveFailures = 0;
    rec.lastError = null;
    rec.lastFailureCategory = null;
  }
}

export function getKeyHealthSnapshot(keyHash: string): {
  isCoolingDown: boolean;
  cooldownUntil: string | null;
  lastError: string | null;
  successCount: number;
  failureCount: number;
  lastUsedAt: string | null;
} {
  const rec = healthByHash.get(keyHash);
  if (!rec) {
    return {
      isCoolingDown: false,
      cooldownUntil: null,
      lastError: null,
      successCount: 0,
      failureCount: 0,
      lastUsedAt: null,
    };
  }
  const now = Date.now();
  const isCoolingDown = rec.cooldownUntil > now;
  return {
    isCoolingDown,
    cooldownUntil: isCoolingDown ? new Date(rec.cooldownUntil).toISOString() : null,
    lastError: rec.lastError,
    successCount: rec.totalSuccesses,
    failureCount: rec.totalFailures,
    lastUsedAt: rec.lastUsedAt,
  };
}

const tierRotationCursors: Record<'personal' | 'platform' | 'env', number> = {
  personal: 0,
  platform: 0,
  env: 0,
};

export function orderCandidateKeys(
  candidates: CandidateGeminiKey[],
  excludeHashes?: Set<string>,
  options?: { rotateHealthy?: boolean }
): CandidateGeminiKey[] {
  const now = Date.now();
  const seen = new Set<string>();
  const healthyByTier: Record<'personal' | 'platform' | 'env', CandidateGeminiKey[]> = {
    personal: [],
    platform: [],
    env: [],
  };
  const cooling: Array<{ item: CandidateGeminiKey; cooldownUntil: number }> = [];

  for (const item of candidates) {
    if (!item.apiKey || seen.has(item.keyHash)) continue;
    if (excludeHashes?.has(item.keyHash)) continue;
    seen.add(item.keyHash);

    const rec = healthByHash.get(item.keyHash);
    if (!rec || rec.cooldownUntil <= now) {
      healthyByTier[item.source].push(item);
    } else {
      cooling.push({ item, cooldownUntil: rec.cooldownUntil });
    }
  }

  const orderedHealthy: CandidateGeminiKey[] = [];
  for (const tier of ['personal', 'platform', 'env'] as const) {
    const group = healthyByTier[tier];
    if (options?.rotateHealthy !== false && group.length > 1) {
      const offset = tierRotationCursors[tier] % group.length;
      tierRotationCursors[tier] = (tierRotationCursors[tier] + 1) % 1_000_000;
      orderedHealthy.push(...group.slice(offset), ...group.slice(0, offset));
    } else {
      orderedHealthy.push(...group);
    }
  }

  cooling.sort((a, b) => a.cooldownUntil - b.cooldownUntil);
  return [...orderedHealthy, ...cooling.map((c) => c.item)];
}
