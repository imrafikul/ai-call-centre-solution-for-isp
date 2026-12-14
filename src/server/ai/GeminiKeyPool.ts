import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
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

export interface KeyHealthRecord {
  cooldownUntil: number;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  lastError: string | null;
  lastFailureCategory: GeminiFailureCategory | null;
  lastUsedAt: string | null;
  lastFailedAt: string | null;
  failingSince: string | null;
}

// Auto-remove API keys that continue failing for more than 2 days (48 hours)
export const KEY_AUTO_REMOVE_AFTER_MS = 48 * 60 * 60 * 1000;

const DATA_DIR = path.resolve(process.cwd(), 'data');
const KEY_HEALTH_PATH = path.join(DATA_DIR, 'gemini_key_health.json');

const healthByHash = new Map<string, KeyHealthRecord>();
const liveClientCache = new Map<string, GoogleGenAI>();
const standardClientCache = new Map<string, GoogleGenAI>();
const autoRemoveListeners = new Set<(keyHash: string) => void>();

let healthLoaded = false;

function ensureHealthDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function reloadKeyHealthFromDisk(): void {
  healthByHash.clear();
  healthLoaded = true;
  try {
    ensureHealthDataDir();
    if (!fs.existsSync(KEY_HEALTH_PATH)) return;
    const raw = fs.readFileSync(KEY_HEALTH_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;

    for (const [keyHash, rec] of Object.entries(parsed as Record<string, unknown>)) {
      if (!keyHash || !rec || typeof rec !== 'object') continue;
      const r = rec as Partial<KeyHealthRecord>;
      healthByHash.set(keyHash, {
        cooldownUntil:
          typeof r.cooldownUntil === 'number' && Number.isFinite(r.cooldownUntil)
            ? r.cooldownUntil
            : 0,
        consecutiveFailures:
          typeof r.consecutiveFailures === 'number' && Number.isFinite(r.consecutiveFailures)
            ? r.consecutiveFailures
            : 0,
        totalFailures:
          typeof r.totalFailures === 'number' && Number.isFinite(r.totalFailures)
            ? r.totalFailures
            : 0,
        totalSuccesses:
          typeof r.totalSuccesses === 'number' && Number.isFinite(r.totalSuccesses)
            ? r.totalSuccesses
            : 0,
        lastError: typeof r.lastError === 'string' ? r.lastError : null,
        lastFailureCategory:
          r.lastFailureCategory === 'quota' ||
          r.lastFailureCategory === 'auth' ||
          r.lastFailureCategory === 'transient'
            ? r.lastFailureCategory
            : null,
        lastUsedAt: typeof r.lastUsedAt === 'string' ? r.lastUsedAt : null,
        lastFailedAt: typeof r.lastFailedAt === 'string' ? r.lastFailedAt : null,
        failingSince:
          typeof r.failingSince === 'string'
            ? r.failingSince
            : typeof r.lastFailedAt === 'string' && (r.consecutiveFailures || 0) > 0
              ? r.lastFailedAt
              : null,
      });
    }
  } catch {
    // ignore corrupt/missing health file on startup
  }
}

function ensureHealthLoaded(): void {
  if (!healthLoaded) {
    reloadKeyHealthFromDisk();
  }
}

function persistKeyHealth(): void {
  try {
    ensureHealthDataDir();
    const out: Record<string, KeyHealthRecord> = {};
    for (const [k, v] of healthByHash.entries()) {
      out[k] = v;
    }
    const tmpPath = `${KEY_HEALTH_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(out, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, KEY_HEALTH_PATH);
  } catch {
    // best-effort persistence
  }
}

export function registerAutoRemoveCallback(
  listener: (keyHash: string) => void
): () => void {
  autoRemoveListeners.add(listener);
  return () => {
    autoRemoveListeners.delete(listener);
  };
}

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
  ensureHealthLoaded();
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
      failingSince: null,
    };
    healthByHash.set(keyHash, rec);
  }
  return rec;
}

export function isKeyEligibleForAutoRemoval(
  keyHash: string,
  nowMs = Date.now()
): boolean {
  ensureHealthLoaded();
  const rec = healthByHash.get(keyHash);
  if (!rec || !rec.failingSince) return false;
  const failingSinceMs = Date.parse(rec.failingSince);
  if (!Number.isFinite(failingSinceMs)) return false;
  if (nowMs - failingSinceMs <= KEY_AUTO_REMOVE_AFTER_MS) return false;
  return rec.consecutiveFailures >= 2 || rec.lastFailureCategory === 'auth';
}

export function isKeyAuthCoolingDown(
  keyHash: string,
  nowMs = Date.now()
): boolean {
  ensureHealthLoaded();
  const rec = healthByHash.get(keyHash);
  if (!rec) return false;
  return (
    rec.lastFailureCategory === 'auth' &&
    rec.consecutiveFailures > 0 &&
    rec.cooldownUntil > nowMs
  );
}

export function reportKeySuccess(keyHash: string): void {
  const rec = getOrCreateHealth(keyHash);
  rec.cooldownUntil = 0;
  rec.consecutiveFailures = 0;
  rec.totalSuccesses += 1;
  rec.lastError = null;
  rec.lastFailureCategory = null;
  rec.failingSince = null;
  rec.lastUsedAt = new Date().toISOString();
  persistKeyHealth();
}

export function reportKeyFailure(
  keyHash: string,
  errorMessage: string,
  closeCode?: number
): { category: GeminiFailureCategory; cooldownMs: number; autoRemoved: boolean } {
  const rec = getOrCreateHealth(keyHash);
  const category = classifyGeminiError(errorMessage, closeCode);
  const nowIso = new Date().toISOString();
  if (!rec.failingSince) {
    rec.failingSince = nowIso;
  }
  rec.consecutiveFailures += 1;
  rec.totalFailures += 1;
  rec.lastFailureCategory = category;
  rec.lastFailedAt = nowIso;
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
  persistKeyHealth();

  const shouldRemove = isKeyEligibleForAutoRemoval(keyHash);
  if (shouldRemove) {
    for (const listener of autoRemoveListeners) {
      try {
        listener(keyHash);
      } catch {
        // ignore listener failure
      }
    }
  }

  return { category, cooldownMs, autoRemoved: shouldRemove };
}

export function deleteKeyHealth(keyHash: string): void {
  ensureHealthLoaded();
  if (healthByHash.delete(keyHash)) {
    persistKeyHealth();
  }
}

export function resetKeyHealth(keyHash?: string): void {
  ensureHealthLoaded();
  if (keyHash) {
    const rec = healthByHash.get(keyHash);
    if (rec) {
      rec.cooldownUntil = 0;
      rec.consecutiveFailures = 0;
      rec.lastError = null;
      rec.lastFailureCategory = null;
      rec.failingSince = null;
      persistKeyHealth();
    }
    return;
  }
  let changed = false;
  for (const rec of healthByHash.values()) {
    rec.cooldownUntil = 0;
    rec.consecutiveFailures = 0;
    rec.lastError = null;
    rec.lastFailureCategory = null;
    rec.failingSince = null;
    changed = true;
  }
  if (changed) {
    persistKeyHealth();
  }
}

export function getKeyHealthSnapshot(keyHash: string): {
  isCoolingDown: boolean;
  cooldownUntil: string | null;
  lastError: string | null;
  lastFailureCategory: GeminiFailureCategory | null;
  failingSince: string | null;
  autoRemoveAt: string | null;
  successCount: number;
  failureCount: number;
  lastUsedAt: string | null;
} {
  ensureHealthLoaded();
  const rec = healthByHash.get(keyHash);
  if (!rec) {
    return {
      isCoolingDown: false,
      cooldownUntil: null,
      lastError: null,
      lastFailureCategory: null,
      failingSince: null,
      autoRemoveAt: null,
      successCount: 0,
      failureCount: 0,
      lastUsedAt: null,
    };
  }
  const now = Date.now();
  const isCoolingDown = rec.cooldownUntil > now;
  const failingSinceMs = rec.failingSince ? Date.parse(rec.failingSince) : NaN;
  const showAutoRemoveAt =
    Number.isFinite(failingSinceMs) &&
    (rec.consecutiveFailures >= 2 || rec.lastFailureCategory === 'auth')
      ? new Date(failingSinceMs + KEY_AUTO_REMOVE_AFTER_MS).toISOString()
      : null;

  return {
    isCoolingDown,
    cooldownUntil: isCoolingDown ? new Date(rec.cooldownUntil).toISOString() : null,
    lastError: rec.lastError,
    lastFailureCategory: rec.lastFailureCategory,
    failingSince: rec.failingSince,
    autoRemoveAt: showAutoRemoveAt,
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
  ensureHealthLoaded();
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
