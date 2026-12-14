import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import type {
  ApiKeyPoolItemStatus,
  PersonalApiServerStatus,
} from '../../shared/types.ts';
import {
  deleteKeyHealth,
  getKeyHealthSnapshot,
  hashApiKey,
  isKeyAuthCoolingDown,
  isKeyEligibleForAutoRemoval,
  maskApiKey,
  parseRawApiKeyList,
  registerAutoRemoveCallback,
  resetKeyHealth,
  resolveServerEnvGeminiKeys,
  type CandidateGeminiKey,
} from '../ai/GeminiKeyPool.ts';

interface StoredApiKeyEntry {
  id: string;
  label: string;
  maskedPreview: string;
  keyHash: string;
  encryptedSecret: string;
  enabled: boolean;
  addedAt: string;
}

interface StoredTenantSecret {
  uid: string;
  usePersonalApi: boolean;
  webhookUrl: string;
  encryptedSecret?: string;
  keys?: StoredApiKeyEntry[];
  updatedAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const SECRETS_PATH = path.join(DATA_DIR, 'tenant_secrets.json');
const MASTER_KEY_PATH = path.join(DATA_DIR, '.master.key');

let isPruning = false;
let prunerStarted = false;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function getMasterKey(): Buffer {
  const envKey = process.env.TENANT_SECRET_KEY?.trim();
  if (envKey && envKey.length >= 16) {
    return crypto.createHash('sha256').update(envKey, 'utf8').digest();
  }

  ensureDataDir();
  if (fs.existsSync(MASTER_KEY_PATH)) {
    const hex = fs.readFileSync(MASTER_KEY_PATH, 'utf-8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) {
      return Buffer.from(hex, 'hex');
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(MASTER_KEY_PATH, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

function encryptText(plain: string): string {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptText(payload: string): string | null {
  try {
    const parts = payload.split(':');
    if (parts.length !== 3) return null;
    const key = getMasterKey();
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const encrypted = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

function normalizeEntryKeys(entry: StoredTenantSecret): StoredApiKeyEntry[] {
  const keys: StoredApiKeyEntry[] = Array.isArray(entry.keys)
    ? entry.keys.filter(
        (k): k is StoredApiKeyEntry =>
          Boolean(k && typeof k.id === 'string' && typeof k.encryptedSecret === 'string')
      )
    : [];

  // Backward-compatible migration from legacy single encryptedSecret field
  if (keys.length === 0 && entry.encryptedSecret) {
    const decrypted = decryptText(entry.encryptedSecret);
    if (decrypted) {
      keys.push({
        id: `key-${crypto.createHash('sha256').update(entry.uid + ':primary').digest('hex').slice(0, 10)}`,
        label: 'Primary Key',
        maskedPreview: maskApiKey(decrypted),
        keyHash: hashApiKey(decrypted),
        encryptedSecret: entry.encryptedSecret,
        enabled: true,
        addedAt: entry.updatedAt || new Date().toISOString(),
      });
    }
  }

  return keys;
}

function loadAllSecrets(): Record<string, StoredTenantSecret> {
  ensureDataDir();
  if (!fs.existsSync(SECRETS_PATH)) return {};
  try {
    const raw = fs.readFileSync(SECRETS_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, StoredTenantSecret>)
      : {};
  } catch {
    return {};
  }
}

function saveAllSecrets(map: Record<string, StoredTenantSecret>): void {
  ensureDataDir();
  const tmpPath = `${SECRETS_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2), {
    mode: 0o600,
  });
  fs.renameSync(tmpPath, SECRETS_PATH);
}

/**
 * Automatically deletes any stored API key that has continuously failed for > 2 days (48 hours).
 */
export function pruneExpiredFailingKeys(onlyKeyHash?: string): number {
  if (isPruning) return 0;
  isPruning = true;
  try {
    const all = loadAllSecrets();
    const removedHashes = new Set<string>();
    const remainingHashes = new Set<string>();
    let removedCount = 0;
    let mutated = false;
    const nowIso = new Date().toISOString();

    for (const [uid, entry] of Object.entries(all)) {
      if (!entry || typeof entry !== 'object') continue;
      const storedKeys = normalizeEntryKeys(entry);
      const kept: StoredApiKeyEntry[] = [];

      for (const k of storedKeys) {
        const matchesFilter = !onlyKeyHash || k.keyHash === onlyKeyHash;
        if (matchesFilter && isKeyEligibleForAutoRemoval(k.keyHash)) {
          removedCount++;
          mutated = true;
          removedHashes.add(k.keyHash);
          console.warn(
            `[KeyPool] Auto-removed API key ${k.maskedPreview || k.id} (scope=${uid}) after failing continuously for > 48 hours.`
          );
        } else {
          kept.push(k);
          remainingHashes.add(k.keyHash);
        }
      }

      if (kept.length !== storedKeys.length) {
        all[uid] = {
          ...entry,
          encryptedSecret: undefined,
          keys: kept,
          updatedAt: nowIso,
        };
      }
    }

    if (mutated) {
      saveAllSecrets(all);
      for (const h of removedHashes) {
        if (!remainingHashes.has(h)) {
          deleteKeyHealth(h);
        }
      }
    }

    return removedCount;
  } finally {
    isPruning = false;
  }
}

// Immediately purge >48h failing keys whenever reportKeyFailure crosses the 2-day mark
registerAutoRemoveCallback((keyHash) => {
  pruneExpiredFailingKeys(keyHash);
});

export function startTenantKeyPoolMaintenance(): void {
  if (prunerStarted) return;
  prunerStarted = true;
  pruneExpiredFailingKeys();
  const timer = setInterval(() => {
    try {
      pruneExpiredFailingKeys();
    } catch {
      // ignore scheduled pruner errors
    }
  }, 15 * 60 * 1000);
  timer.unref?.();
}

export function validatePublicWebhookUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid webhook URL format.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Webhook URL must start with https:// or http://.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local')
  ) {
    throw new Error('Loopback and local hostnames are not permitted.');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('Private or link-local IP addresses are not permitted.');
    }
  }

  return parsed.toString();
}

function isPrivateIp(ip: string): boolean {
  if (ip.startsWith('10.') || ip.startsWith('127.') || ip.startsWith('169.254.')) {
    return true;
  }
  if (ip.startsWith('192.168.')) return true;
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (ip === '::1' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) {
    return true;
  }
  return false;
}

/**
 * Returns all valid, enabled Gemini API keys contributed across Platform and all user pools
 * (excluding `excludeUid` so that user's own keys stay in their 'personal' tier first).
 * Donor labels/UIDs are stripped for cross-user privacy.
 */
export function getSharedValidKeyPool(excludeUid?: string): CandidateGeminiKey[] {
  pruneExpiredFailingKeys();
  const all = loadAllSecrets();
  const seen = new Set<string>();
  const sharedKeys: CandidateGeminiKey[] = [];

  const collectFromEntry = (entry: StoredTenantSecret | undefined, isPlatformScope: boolean) => {
    if (!entry) return;
    const storedKeys = normalizeEntryKeys(entry);
    for (const item of storedKeys) {
      if (!item.enabled) continue;
      const decrypted = decryptText(item.encryptedSecret);
      if (!decrypted || decrypted === 'MY_GEMINI_API_KEY') continue;
      const keyHash = item.keyHash || hashApiKey(decrypted);
      if (seen.has(keyHash)) continue;
      // Skip keys currently locked out by auth errors for other users
      if (!isPlatformScope && isKeyAuthCoolingDown(keyHash)) continue;
      seen.add(keyHash);
      sharedKeys.push({
        id: isPlatformScope ? item.id : `shared-${keyHash.slice(0, 10)}`,
        label: isPlatformScope
          ? item.label
          : `Shared Key #${sharedKeys.length + 1}`,
        maskedPreview: item.maskedPreview || maskApiKey(decrypted),
        apiKey: decrypted,
        keyHash,
        source: 'platform',
      });
    }
  };

  // Platform shared pool keys first (if enabled or unset)
  const platformEntry = all['__platform__'];
  if (platformEntry && platformEntry.usePersonalApi !== false) {
    collectFromEntry(platformEntry, true);
  }

  // Then all valid keys contributed by any account so everyone stays covered automatically
  for (const [uid, entry] of Object.entries(all)) {
    if (!entry || uid === '__platform__' || (excludeUid && uid === excludeUid)) {
      continue;
    }
    collectFromEntry(entry, false);
  }

  return sharedKeys;
}

export function hasAnyUsablePoolKey(excludeUid?: string): boolean {
  if (resolveServerEnvGeminiKeys().length > 0) return true;
  if (excludeUid) {
    const own = getDecryptedTenantKeyPool(excludeUid, 'personal');
    if (own.keys.length > 0) return true;
  }
  return getSharedValidKeyPool(excludeUid).length > 0;
}

export function getTenantPersonalApiStatus(
  uid: string
): PersonalApiServerStatus {
  pruneExpiredFailingKeys();
  const all = loadAllSecrets();
  const entry = all[uid];
  const envKeys = resolveServerEnvGeminiKeys();
  const sharedKeys = getSharedValidKeyPool(uid);

  const sharedSeen = new Set<string>();
  const sharedHealthyCandidates: string[] = [];
  for (const sk of [...sharedKeys, ...envKeys]) {
    if (sharedSeen.has(sk.keyHash)) continue;
    sharedSeen.add(sk.keyHash);
    const snap = getKeyHealthSnapshot(sk.keyHash);
    if (!snap.isCoolingDown) {
      sharedHealthyCandidates.push(sk.keyHash);
    }
  }

  if (!entry) {
    return {
      hasPersonalSecret: false,
      webhookUrl: '',
      usePersonalApi: false,
      keys: [],
      activeKeyCount: 0,
      healthyKeyCount: 0,
      envKeyCount: envKeys.length,
      sharedActiveKeyCount: sharedSeen.size,
      sharedHealthyKeyCount: sharedHealthyCandidates.length,
    };
  }

  const storedKeys = normalizeEntryKeys(entry);
  const keyStatuses: ApiKeyPoolItemStatus[] = storedKeys.map((k) => {
    const health = getKeyHealthSnapshot(k.keyHash);
    const status: ApiKeyPoolItemStatus['status'] = !k.enabled
      ? 'disabled'
      : health.isCoolingDown
        ? 'cooldown'
        : 'healthy';
    return {
      id: k.id,
      label: k.label,
      maskedPreview: k.maskedPreview,
      enabled: k.enabled,
      status,
      cooldownUntil: health.cooldownUntil,
      lastError: health.lastError,
      lastFailureCategory: health.lastFailureCategory,
      failingSince: health.failingSince,
      autoRemoveAt: health.autoRemoveAt,
      successCount: health.successCount,
      failureCount: health.failureCount,
      lastUsedAt: health.lastUsedAt,
      addedAt: k.addedAt,
    };
  });

  const activeKeys = keyStatuses.filter((k) => k.enabled);
  const healthyKeys = activeKeys.filter((k) => k.status === 'healthy');

  return {
    hasPersonalSecret: activeKeys.length > 0,
    webhookUrl: entry.webhookUrl || '',
    usePersonalApi: Boolean(entry.usePersonalApi),
    keys: keyStatuses,
    activeKeyCount: activeKeys.length,
    healthyKeyCount: healthyKeys.length,
    envKeyCount: envKeys.length,
    sharedActiveKeyCount: sharedSeen.size,
    sharedHealthyKeyCount: sharedHealthyCandidates.length,
  };
}

export function getDecryptedTenantKeyPool(
  uid: string,
  source: 'personal' | 'platform' = 'personal'
): {
  keys: CandidateGeminiKey[];
  webhookUrl: string;
  usePersonalApi: boolean;
} {
  pruneExpiredFailingKeys();
  const all = loadAllSecrets();
  const entry = all[uid];
  if (!entry) {
    return { keys: [], webhookUrl: '', usePersonalApi: false };
  }

  const storedKeys = normalizeEntryKeys(entry);
  const keys: CandidateGeminiKey[] = [];

  for (const item of storedKeys) {
    if (!item.enabled) continue;
    const decrypted = decryptText(item.encryptedSecret);
    if (!decrypted || decrypted === 'MY_GEMINI_API_KEY') continue;
    keys.push({
      id: item.id,
      label: item.label,
      maskedPreview: item.maskedPreview || maskApiKey(decrypted),
      apiKey: decrypted,
      keyHash: item.keyHash || hashApiKey(decrypted),
      source,
    });
  }

  return {
    keys,
    webhookUrl: entry.webhookUrl || '',
    usePersonalApi: Boolean(entry.usePersonalApi),
  };
}

export function getDecryptedTenantSecret(uid: string): {
  personalSecret: string | null;
  webhookUrl: string;
  usePersonalApi: boolean;
} {
  const pool = getDecryptedTenantKeyPool(
    uid,
    uid === '__platform__' ? 'platform' : 'personal'
  );
  return {
    personalSecret: pool.keys[0]?.apiKey ?? null,
    webhookUrl: pool.webhookUrl,
    usePersonalApi: pool.usePersonalApi,
  };
}

export function saveTenantPersonalApi(params: {
  uid: string;
  usePersonalApi: boolean;
  webhookUrl?: string;
  personalSecret?: string;
  keyLabel?: string;
  additionalSecrets?: Array<{ label?: string; secret: string }>;
}): PersonalApiServerStatus {
  const all = loadAllSecrets();
  const prev = all[params.uid];
  const existingKeys = prev ? normalizeEntryKeys(prev) : [];
  const existingHashes = new Set(existingKeys.map((k) => k.keyHash));

  const cleanWebhook =
    params.webhookUrl !== undefined
      ? validatePublicWebhookUrl(params.webhookUrl)
      : prev?.webhookUrl || '';

  const incomingEntries: Array<{ label?: string; secret: string }> = [];

  if (params.personalSecret && params.personalSecret.trim().length > 0) {
    const parsed = parseRawApiKeyList(params.personalSecret);
    parsed.forEach((secret, idx) => {
      const baseLabel = params.keyLabel?.trim();
      const label =
        baseLabel && parsed.length === 1
          ? baseLabel
          : baseLabel
            ? `${baseLabel} #${idx + 1}`
            : undefined;
      incomingEntries.push({ label, secret });
    });
  }

  if (Array.isArray(params.additionalSecrets)) {
    for (const item of params.additionalSecrets) {
      if (!item || typeof item.secret !== 'string') continue;
      for (const secret of parseRawApiKeyList(item.secret)) {
        incomingEntries.push({
          label: typeof item.label === 'string' ? item.label.trim() : undefined,
          secret,
        });
      }
    }
  }

  const nowIso = new Date().toISOString();
  const updatedKeys = [...existingKeys];

  for (const item of incomingEntries) {
    const keyHash = hashApiKey(item.secret);
    if (existingHashes.has(keyHash)) {
      // Re-enable & reset cooldown if the user re-submitted an existing key
      const existing = updatedKeys.find((k) => k.keyHash === keyHash);
      if (existing) {
        existing.enabled = true;
        if (item.label) existing.label = item.label.slice(0, 60);
        resetKeyHealth(keyHash);
      }
      continue;
    }

    existingHashes.add(keyHash);
    const nextIndex = updatedKeys.length + 1;
    updatedKeys.push({
      id: `key-${crypto.randomBytes(6).toString('hex')}`,
      label: (item.label || `Gemini Key #${nextIndex}`).slice(0, 60),
      maskedPreview: maskApiKey(item.secret),
      keyHash,
      encryptedSecret: encryptText(item.secret),
      enabled: true,
      addedAt: nowIso,
    });
  }

  // If keys were just added and caller didn't explicitly disable personal API, keep it active
  const nextUsePersonalApi =
    incomingEntries.length > 0 && !prev ? true : params.usePersonalApi;

  all[params.uid] = {
    uid: params.uid,
    usePersonalApi: nextUsePersonalApi,
    webhookUrl: cleanWebhook,
    keys: updatedKeys,
    updatedAt: nowIso,
  };

  saveAllSecrets(all);
  return getTenantPersonalApiStatus(params.uid);
}

export function updateTenantApiKey(params: {
  uid: string;
  keyId: string;
  enabled?: boolean;
  label?: string;
  move?: 'up' | 'down';
  resetHealth?: boolean;
}): PersonalApiServerStatus {
  const all = loadAllSecrets();
  const prev = all[params.uid];
  if (!prev) {
    return getTenantPersonalApiStatus(params.uid);
  }

  const keys = normalizeEntryKeys(prev);
  const idx = keys.findIndex((k) => k.id === params.keyId);
  if (idx === -1) {
    throw new Error('API key entry not found.');
  }

  if (typeof params.enabled === 'boolean') {
    keys[idx].enabled = params.enabled;
    if (params.enabled) {
      resetKeyHealth(keys[idx].keyHash);
    }
  }

  if (typeof params.label === 'string' && params.label.trim()) {
    keys[idx].label = params.label.trim().slice(0, 60);
  }

  if (params.resetHealth) {
    resetKeyHealth(keys[idx].keyHash);
  }

  if (params.move === 'up' && idx > 0) {
    const tmp = keys[idx - 1];
    keys[idx - 1] = keys[idx];
    keys[idx] = tmp;
  } else if (params.move === 'down' && idx < keys.length - 1) {
    const tmp = keys[idx + 1];
    keys[idx + 1] = keys[idx];
    keys[idx] = tmp;
  }

  all[params.uid] = {
    ...prev,
    encryptedSecret: undefined,
    keys,
    updatedAt: new Date().toISOString(),
  };

  saveAllSecrets(all);
  return getTenantPersonalApiStatus(params.uid);
}

export function removeTenantApiKey(
  uid: string,
  keyId: string
): PersonalApiServerStatus {
  const all = loadAllSecrets();
  const prev = all[uid];
  if (!prev) {
    return getTenantPersonalApiStatus(uid);
  }

  const keys = normalizeEntryKeys(prev);
  const target = keys.find((k) => k.id === keyId);
  if (target) {
    resetKeyHealth(target.keyHash);
  }
  const remaining = keys.filter((k) => k.id !== keyId);

  all[uid] = {
    ...prev,
    encryptedSecret: undefined,
    keys: remaining,
    updatedAt: new Date().toISOString(),
  };

  saveAllSecrets(all);
  return getTenantPersonalApiStatus(uid);
}

export function resetTenantKeyPoolHealth(uid: string): PersonalApiServerStatus {
  const all = loadAllSecrets();
  const prev = all[uid];
  if (prev) {
    for (const k of normalizeEntryKeys(prev)) {
      resetKeyHealth(k.keyHash);
    }
  }
  for (const envKey of resolveServerEnvGeminiKeys()) {
    resetKeyHealth(envKey.keyHash);
  }
  return getTenantPersonalApiStatus(uid);
}

export function deleteTenantPersonalApi(uid: string): PersonalApiServerStatus {
  const all = loadAllSecrets();
  const prev = all[uid];
  if (prev) {
    for (const k of normalizeEntryKeys(prev)) {
      resetKeyHealth(k.keyHash);
    }
  }
  delete all[uid];
  saveAllSecrets(all);
  return getTenantPersonalApiStatus(uid);
}
