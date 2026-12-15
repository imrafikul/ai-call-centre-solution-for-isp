import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { DataVaultStatus, LicenseKeyRecord } from '../../shared/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const USERS_PATH = path.join(DATA_DIR, 'users.json');
const LICENSES_PATH = path.join(DATA_DIR, 'licenses.json');
const TENANTS_DIR = path.join(DATA_DIR, 'tenants');
const VAULT_META_PATH = path.join(DATA_DIR, 'vault-sync.json');

const MAX_ROLLING_SNAPSHOTS = 12;

interface VaultSyncMeta {
  cloudSyncUrl?: string;
  cloudSyncToken?: string;
  lastCloudSyncAt?: string | null;
  lastCloudSyncError?: string | null;
}

export interface VaultExportBundle {
  version: 1;
  exportedAt: string;
  users: Array<Record<string, unknown>>;
  licenses: LicenseKeyRecord[];
  tenants: Record<string, Record<string, unknown>>;
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function readVaultMeta(): VaultSyncMeta {
  return readJsonSafe<VaultSyncMeta>(VAULT_META_PATH, {});
}

function writeVaultMeta(meta: VaultSyncMeta): void {
  writeJsonAtomic(VAULT_META_PATH, meta);
}

function listTenantJsonFiles(tenantDir: string): string[] {
  if (!fs.existsSync(tenantDir)) return [];
  try {
    return fs
      .readdirSync(tenantDir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && ent.name.endsWith('.json'))
      .map((ent) => ent.name);
  } catch {
    return [];
  }
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      total += dirSizeBytes(full);
    } else if (ent.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        // ignore
      }
    }
  }
  return total;
}

export function listVaultBackups(): Array<{
  name: string;
  createdAt: string;
  sizeBytes: number;
  userCount: number;
}> {
  ensureDir(BACKUPS_DIR);
  const dirs = fs
    .readdirSync(BACKUPS_DIR, { withFileTypes: true })
    .filter((ent) => ent.isDirectory())
    .map((ent) => ent.name)
    .sort()
    .reverse();

  return dirs.map((name) => {
    const snapDir = path.join(BACKUPS_DIR, name);
    const stat = fs.statSync(snapDir);
    const users = readJsonSafe<unknown[]>(path.join(snapDir, 'users.json'), []);
    return {
      name,
      createdAt: stat.mtime.toISOString(),
      sizeBytes: dirSizeBytes(snapDir),
      userCount: Array.isArray(users) ? users.length : 0,
    };
  });
}

function pruneOldSnapshots(): void {
  ensureDir(BACKUPS_DIR);
  const dirs = fs
    .readdirSync(BACKUPS_DIR, { withFileTypes: true })
    .filter((ent) => ent.isDirectory())
    .map((ent) => ent.name)
    .sort()
    .reverse();

  for (const oldName of dirs.slice(MAX_ROLLING_SNAPSHOTS)) {
    try {
      fs.rmSync(path.join(BACKUPS_DIR, oldName), { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}

export function createVaultSnapshot(reason = 'manual'): {
  name: string;
  userCount: number;
  tenantCount: number;
} {
  ensureDir(DATA_DIR);
  ensureDir(BACKUPS_DIR);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'snap';
  const name = `${stamp}_${safeReason}`;
  const snapDir = path.join(BACKUPS_DIR, name);
  ensureDir(snapDir);

  const users = readJsonSafe<unknown[]>(USERS_PATH, []);
  const licenses = readJsonSafe<unknown[]>(LICENSES_PATH, []);
  writeJsonAtomic(path.join(snapDir, 'users.json'), users);
  writeJsonAtomic(path.join(snapDir, 'licenses.json'), licenses);

  let tenantCount = 0;
  if (fs.existsSync(TENANTS_DIR)) {
    const snapTenantsDir = path.join(snapDir, 'tenants');
    ensureDir(snapTenantsDir);
    for (const ent of fs.readdirSync(TENANTS_DIR, { withFileTypes: true })) {
      if (!ent.isDirectory() || !/^[a-zA-Z0-9_\-]{1,128}$/.test(ent.name)) continue;
      tenantCount++;
      const srcTenant = path.join(TENANTS_DIR, ent.name);
      const dstTenant = path.join(snapTenantsDir, ent.name);
      ensureDir(dstTenant);
      for (const fileName of listTenantJsonFiles(srcTenant)) {
        try {
          fs.copyFileSync(path.join(srcTenant, fileName), path.join(dstTenant, fileName));
        } catch {
          // ignore
        }
      }
    }
  }

  pruneOldSnapshots();
  return {
    name,
    userCount: Array.isArray(users) ? users.length : 0,
    tenantCount,
  };
}

let vaultInitialized = false;

/**
 * Called at boot BEFORE auth seeding.
 * 1) If users.json is missing/empty while a valid backup exists, restores users/licenses/tenants automatically.
 * 2) Otherwise creates a pre-update rolling snapshot so updates NEVER lose existing users.
 */
export function initializeDataVault(): void {
  if (vaultInitialized) return;
  vaultInitialized = true;

  ensureDir(DATA_DIR);
  ensureDir(BACKUPS_DIR);

  const currentUsers = readJsonSafe<unknown[]>(USERS_PATH, []);
  if (!Array.isArray(currentUsers) || currentUsers.length === 0) {
    const backups = listVaultBackups().filter((b) => b.userCount > 0);
    if (backups.length > 0) {
      const latest = backups[0];
      const snapDir = path.join(BACKUPS_DIR, latest.name);
      const backedUsers = readJsonSafe<unknown[]>(path.join(snapDir, 'users.json'), []);
      if (Array.isArray(backedUsers) && backedUsers.length > 0) {
        writeJsonAtomic(USERS_PATH, backedUsers);
        const backedLicenses = readJsonSafe<unknown[]>(
          path.join(snapDir, 'licenses.json'),
          []
        );
        if (Array.isArray(backedLicenses) && backedLicenses.length > 0) {
          writeJsonAtomic(LICENSES_PATH, backedLicenses);
        }
        const snapTenantsDir = path.join(snapDir, 'tenants');
        if (fs.existsSync(snapTenantsDir)) {
          ensureDir(TENANTS_DIR);
          for (const ent of fs.readdirSync(snapTenantsDir, { withFileTypes: true })) {
            if (!ent.isDirectory()) continue;
            const srcDir = path.join(snapTenantsDir, ent.name);
            const dstDir = path.join(TENANTS_DIR, ent.name);
            ensureDir(dstDir);
            for (const f of listTenantJsonFiles(srcDir)) {
              const dstFile = path.join(dstDir, f);
              if (!fs.existsSync(dstFile)) {
                try {
                  fs.copyFileSync(path.join(srcDir, f), dstFile);
                } catch {
                  // ignore
                }
              }
            }
          }
        }
        console.log(
          `[DataVault] Auto-recovered ${backedUsers.length} user(s) from snapshot ${latest.name}`
        );
        return;
      }
    }
  } else {
    // Only take a boot snapshot if the newest snapshot is older than 10 minutes or has fewer users
    const backups = listVaultBackups();
    const newest = backups[0];
    const newestAgeMs = newest ? Date.now() - Date.parse(newest.createdAt) : Infinity;
    if (!newest || newestAgeMs > 10 * 60_000 || newest.userCount !== currentUsers.length) {
      createVaultSnapshot('boot');
    }
  }
}

export function exportFullVaultBundle(): VaultExportBundle {
  ensureDir(DATA_DIR);
  const users = readJsonSafe<Array<Record<string, unknown>>>(USERS_PATH, []);
  const licenses = readJsonSafe<LicenseKeyRecord[]>(LICENSES_PATH, []);
  const tenants: Record<string, Record<string, unknown>> = {};

  if (fs.existsSync(TENANTS_DIR)) {
    for (const ent of fs.readdirSync(TENANTS_DIR, { withFileTypes: true })) {
      if (!ent.isDirectory() || !/^[a-zA-Z0-9_\-]{1,128}$/.test(ent.name)) continue;
      const tDir = path.join(TENANTS_DIR, ent.name);
      const tData: Record<string, unknown> = {};
      for (const fileName of listTenantJsonFiles(tDir)) {
        const parsed = readJsonSafe<unknown>(path.join(tDir, fileName), null);
        if (parsed !== null) {
          tData[fileName] = parsed;
        }
      }
      tenants[ent.name] = tData;
    }
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    users: Array.isArray(users) ? users : [],
    licenses: Array.isArray(licenses) ? licenses : [],
    tenants,
  };
}

/**
 * Non-destructive merge-restore: NEVER deletes or overwrites existing users/licenses/tenants!
 * Only adds users/licenses/tenant files that do not already exist locally.
 */
export function mergeRestoreVaultBundle(bundle: Partial<VaultExportBundle>): {
  addedUsers: number;
  addedLicenses: number;
  mergedTenants: number;
} {
  if (!bundle || typeof bundle !== 'object') {
    throw new Error('Invalid backup bundle payload.');
  }

  // Always snapshot current state first before merging
  createVaultSnapshot('pre-merge');

  const existingUsers = readJsonSafe<Array<Record<string, unknown>>>(USERS_PATH, []);
  const seenUids = new Set(
    existingUsers.map((u) => String(u.uid || '').trim()).filter(Boolean)
  );
  const seenEmails = new Set(
    existingUsers.map((u) => String(u.email || '').trim().toLowerCase()).filter(Boolean)
  );

  let addedUsers = 0;
  if (Array.isArray(bundle.users)) {
    for (const candidate of bundle.users) {
      if (!candidate || typeof candidate !== 'object') continue;
      const uid = String(candidate.uid || '').trim();
      const email = String(candidate.email || '').trim().toLowerCase();
      if (!uid || !email || seenUids.has(uid) || seenEmails.has(email)) continue;
      existingUsers.push(candidate);
      seenUids.add(uid);
      seenEmails.add(email);
      addedUsers++;
    }
    if (addedUsers > 0) {
      writeJsonAtomic(USERS_PATH, existingUsers);
    }
  }

  const existingLicenses = readJsonSafe<LicenseKeyRecord[]>(LICENSES_PATH, []);
  const seenCodes = new Set(existingLicenses.map((l) => l.code));
  let addedLicenses = 0;
  if (Array.isArray(bundle.licenses)) {
    for (const lic of bundle.licenses) {
      if (!lic?.code || seenCodes.has(lic.code)) continue;
      existingLicenses.push(lic);
      seenCodes.add(lic.code);
      addedLicenses++;
    }
    if (addedLicenses > 0) {
      writeJsonAtomic(LICENSES_PATH, existingLicenses);
    }
  }

  let mergedTenants = 0;
  if (bundle.tenants && typeof bundle.tenants === 'object') {
    ensureDir(TENANTS_DIR);
    for (const [uid, filesMap] of Object.entries(bundle.tenants)) {
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(uid) || !filesMap || typeof filesMap !== 'object') {
        continue;
      }
      const tDir = path.join(TENANTS_DIR, uid);
      ensureDir(tDir);
      let wroteTenantFile = false;
      for (const [fileName, data] of Object.entries(filesMap)) {
        if (!/^[a-zA-Z0-9_.\-]{1,80}\.json$/.test(fileName)) continue;
        const dst = path.join(tDir, fileName);
        if (!fs.existsSync(dst)) {
          writeJsonAtomic(dst, data);
          wroteTenantFile = true;
        }
      }
      if (wroteTenantFile) mergedTenants++;
    }
  }

  return { addedUsers, addedLicenses, mergedTenants };
}

export function getCloudSyncTarget(): { url: string; token: string } {
  const envUrl = process.env.CLOUD_BACKUP_WEBHOOK_URL?.trim() || '';
  const envToken = process.env.CLOUD_BACKUP_TOKEN?.trim() || '';
  const meta = readVaultMeta();
  return {
    url: envUrl || meta.cloudSyncUrl || '',
    token: envToken || meta.cloudSyncToken || '',
  };
}

export function saveCloudSyncSettings(params: {
  cloudSyncUrl?: string;
  cloudSyncToken?: string;
}): void {
  const current = readVaultMeta();
  const next: VaultSyncMeta = {
    ...current,
    ...(typeof params.cloudSyncUrl === 'string'
      ? { cloudSyncUrl: params.cloudSyncUrl.trim().slice(0, 500) }
      : {}),
    ...(typeof params.cloudSyncToken === 'string'
      ? { cloudSyncToken: params.cloudSyncToken.trim().slice(0, 300) }
      : {}),
  };
  writeVaultMeta(next);
}

export async function pushCloudVaultBackup(): Promise<{
  ok: boolean;
  message: string;
}> {
  const { url, token } = getCloudSyncTarget();
  if (!url) {
    return {
      ok: false,
      message:
        'Cloud backup webhook URL is not configured. Set CLOUD_BACKUP_WEBHOOK_URL or configure it below.',
    };
  }
  const bundle = exportFullVaultBundle();
  const meta = readVaultMeta();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        event: 'vault.sync',
        bundle,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from cloud backup endpoint`);
    }
    const nowIso = new Date().toISOString();
    writeVaultMeta({
      ...meta,
      lastCloudSyncAt: nowIso,
      lastCloudSyncError: null,
    });
    return {
      ok: true,
      message: `Synced ${bundle.users.length} user(s) & ${Object.keys(bundle.tenants).length} tenant(s) to cloud backup.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeVaultMeta({
      ...meta,
      lastCloudSyncError: msg,
    });
    return { ok: false, message: msg };
  }
}

export function getDataVaultStatus(): DataVaultStatus {
  const users = readJsonSafe<unknown[]>(USERS_PATH, []);
  const tenants = fs.existsSync(TENANTS_DIR)
    ? fs
        .readdirSync(TENANTS_DIR, { withFileTypes: true })
        .filter((e) => e.isDirectory())
    : [];
  const backups = listVaultBackups();
  const latest = backups[0] || null;
  const meta = readVaultMeta();
  const { url } = getCloudSyncTarget();

  return {
    dataDir: DATA_DIR,
    backupDir: BACKUPS_DIR,
    userCount: Array.isArray(users) ? users.length : 0,
    tenantCount: tenants.length,
    snapshotCount: backups.length,
    latestBackupAt: latest ? latest.createdAt : null,
    latestBackupName: latest ? latest.name : null,
    cloudSyncConfigured: Boolean(url),
    lastCloudSyncAt: meta.lastCloudSyncAt || null,
    lastCloudSyncError: meta.lastCloudSyncError || null,
    backups,
  };
}
