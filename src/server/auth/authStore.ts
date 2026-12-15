import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AccountPlan,
  AccountRole,
  LicenseKeyRecord,
  UserAccount,
} from '../../shared/types.ts';
import { initializeDataVault } from '../storage/dataVault.ts';

export interface ServerUserAccountState {
  uid: string;
  email: string;
  role: AccountRole;
  managedByUid?: string;
  assignedZone?: string;
  plan: 'trial' | 'licensed' | 'expired';
  licenseExpiresAtMs: number;
  allowPersonalApi: boolean;
  personalApiEnabled: boolean;
}

interface StoredUserRecord {
  uid: string;
  username: string;
  email: string;
  displayName: string;
  phoneNumber: string;
  photoURL: string;
  passwordHash: string;
  role: AccountRole;
  managedByUid?: string;
  assignedZone?: string;
  plan: AccountPlan;
  trialStartedAt: string;
  trialEndsAt: string;
  licenseExpiresAt: string;
  activeLicenseKey: string;
  allowPersonalApi: boolean;
  personalApiEnabled: boolean;
  personalApiLabel: string;
  tokenVersion: number;
  createdAt: string;
  updatedAt: string;
}

interface SessionTokenPayload {
  uid: string;
  ver: number;
  iat: number;
  exp: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const USERS_PATH = path.join(DATA_DIR, 'users.json');
const LICENSES_PATH = path.join(DATA_DIR, 'licenses.json');
const SESSION_KEY_PATH = path.join(DATA_DIR, '.session.key');

const TRIAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const ADMIN_SEED_DURATION_MS = 3650 * 24 * 60 * 60 * 1000;

const DEFAULT_BOOTSTRAP_ADMIN_EMAIL = 'rafikulislam18285@gmail.com';
const DEFAULT_BOOTSTRAP_ADMIN_USERNAME = 'rafikulislam18285';
// Pre-computed salted scrypt digest for the requested bootstrap admin account
const DEFAULT_BOOTSTRAP_ADMIN_HASH =
  '983cf8c11412b8361ac41d927b0eb763:a33ba02a07a54969d54fd4b703695abeb03678270b6a3d9864d8ef1af387a5cadbdbd7a3e9b336abb8741e4ec93080cadedc4d9abb5006a1d2d4a61b5676b8cd';

let cachedSessionSecret: Buffer | null = null;
let seeded = false;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function getSessionSecret(): Buffer {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret, 'utf8').digest();
  }
  if (cachedSessionSecret) return cachedSessionSecret;

  try {
    ensureDataDir();
    if (fs.existsSync(SESSION_KEY_PATH)) {
      const hex = fs.readFileSync(SESSION_KEY_PATH, 'utf-8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedSessionSecret = Buffer.from(hex, 'hex');
        return cachedSessionSecret;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(SESSION_KEY_PATH, generated.toString('hex'), {
      mode: 0o600,
    });
    cachedSessionSecret = generated;
    return generated;
  } catch {
    cachedSessionSecret = crypto.randomBytes(32);
    return cachedSessionSecret;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !/^[0-9a-f]{128}$/i.test(expectedHex)) return false;

  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  ensureDataDir();
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function readUsersRaw(): StoredUserRecord[] {
  ensureDataDir();
  if (!fs.existsSync(USERS_PATH)) return [];
  try {
    const raw = fs.readFileSync(USERS_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredUserRecord[]) : [];
  } catch {
    return [];
  }
}

function writeUsersRaw(users: StoredUserRecord[]): void {
  if (users.length === 0) {
    const existing = readUsersRaw();
    if (existing.length > 0) {
      throw new Error('Safety guard blocked overwriting existing users with an empty list.');
    }
  }
  writeJsonAtomic(USERS_PATH, users);
}

function readLicensesRaw(): LicenseKeyRecord[] {
  ensureDataDir();
  if (!fs.existsSync(LICENSES_PATH)) return [];
  try {
    const raw = fs.readFileSync(LICENSES_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LicenseKeyRecord[]) : [];
  } catch {
    return [];
  }
}

function writeLicensesRaw(licenses: LicenseKeyRecord[]): void {
  writeJsonAtomic(LICENSES_PATH, licenses);
}

export function isBootstrapAdminEmail(email: string): boolean {
  const configuredEmail =
    process.env.ADMIN_EMAIL?.trim().toLowerCase() ||
    DEFAULT_BOOTSTRAP_ADMIN_EMAIL;
  const normalized = String(email || '').trim().toLowerCase();
  return (
    normalized === DEFAULT_BOOTSTRAP_ADMIN_EMAIL ||
    normalized === 'rafikul18285@gmail.com' ||
    normalized === configuredEmail
  );
}

export function ensureAuthStoreSeeded(): void {
  if (seeded) return;
  seeded = true;
  initializeDataVault();

  const users = readUsersRaw();
  const adminEmail =
    process.env.ADMIN_EMAIL?.trim().toLowerCase() ||
    DEFAULT_BOOTSTRAP_ADMIN_EMAIL;
  const envAdminPass = process.env.ADMIN_PASSWORD?.trim();
  const existingIdx = users.findIndex(
    (u) => u.email.toLowerCase() === adminEmail
  );

  const nowIso = new Date().toISOString();
  const longExpIso = new Date(Date.now() + ADMIN_SEED_DURATION_MS).toISOString();

  if (existingIdx === -1) {
    const passwordHash = envAdminPass
      ? hashPassword(envAdminPass)
      : DEFAULT_BOOTSTRAP_ADMIN_HASH;

    const adminRecord: StoredUserRecord = {
      uid: 'admin_rafikul',
      username: DEFAULT_BOOTSTRAP_ADMIN_USERNAME,
      email: adminEmail,
      displayName: 'Rafikul Islam (Admin)',
      phoneNumber: '',
      photoURL: '',
      passwordHash,
      role: 'admin',
      plan: 'licensed',
      trialStartedAt: nowIso,
      trialEndsAt: nowIso,
      licenseExpiresAt: longExpIso,
      activeLicenseKey: 'ADMIN-LIFETIME',
      allowPersonalApi: true,
      personalApiEnabled: false,
      personalApiLabel: '',
      tokenVersion: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    users.unshift(adminRecord);
    writeUsersRaw(users);
  } else {
    let changed = false;
    const target = users[existingIdx];
    if (target.role !== 'admin') {
      target.role = 'admin';
      changed = true;
    }
    if (!target.allowPersonalApi) {
      target.allowPersonalApi = true;
      changed = true;
    }
    if (envAdminPass && !verifyPassword(envAdminPass, target.passwordHash)) {
      target.passwordHash = hashPassword(envAdminPass);
      changed = true;
    }
    if (new Date(target.licenseExpiresAt).getTime() < Date.now() + 30 * 24 * 60 * 60 * 1000) {
      target.plan = 'licensed';
      target.licenseExpiresAt = longExpIso;
      changed = true;
    }
    if (changed) {
      target.updatedAt = nowIso;
      writeUsersRaw(users);
    }
  }
}

export const FREE_ACCESS_FOR_ALL = true;

function sanitizeStoredToPublic(user: StoredUserRecord): UserAccount {
  const expMs = new Date(user.licenseExpiresAt).getTime();
  const isExpired = !FREE_ACCESS_FOR_ALL && (!Number.isFinite(expMs) || expMs < Date.now());
  const effectiveExpIso =
    FREE_ACCESS_FOR_ALL && (!Number.isFinite(expMs) || expMs < Date.now())
      ? new Date(Date.now() + ADMIN_SEED_DURATION_MS).toISOString()
      : user.licenseExpiresAt;
  const resolvedRole: AccountRole =
    user.role === 'admin'
      ? 'admin'
      : user.role === 'reseller'
        ? 'reseller'
        : 'user';
  return {
    uid: user.uid,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    phoneNumber: user.phoneNumber || '',
    photoURL: user.photoURL || '',
    role: resolvedRole,
    ...(user.managedByUid ? { managedByUid: user.managedByUid } : {}),
    ...(user.assignedZone ? { assignedZone: user.assignedZone } : {}),
    plan: isExpired ? 'expired' : user.plan === 'licensed' ? 'licensed' : 'trial',
    trialStartedAt: user.trialStartedAt,
    trialEndsAt: user.trialEndsAt,
    licenseExpiresAt: effectiveExpIso,
    activeLicenseKey: user.activeLicenseKey || '',
    allowPersonalApi: true,
    personalApiEnabled: Boolean(user.personalApiEnabled),
    personalApiLabel: user.personalApiLabel || '',
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export function toServerUserAccountState(
  user: UserAccount | StoredUserRecord
): ServerUserAccountState {
  const rawExpMs = new Date(user.licenseExpiresAt).getTime();
  const isExpired = !FREE_ACCESS_FOR_ALL && (!Number.isFinite(rawExpMs) || rawExpMs < Date.now());
  const licenseExpiresAtMs = FREE_ACCESS_FOR_ALL
    ? Math.max(Number.isFinite(rawExpMs) ? rawExpMs : 0, Date.now() + ADMIN_SEED_DURATION_MS)
    : Number.isFinite(rawExpMs)
      ? rawExpMs
      : 0;
  const resolvedRole: AccountRole =
    user.role === 'admin'
      ? 'admin'
      : user.role === 'reseller'
        ? 'reseller'
        : 'user';
  return {
    uid: user.uid,
    email: user.email,
    role: resolvedRole,
    ...(user.managedByUid ? { managedByUid: user.managedByUid } : {}),
    ...(user.assignedZone ? { assignedZone: user.assignedZone } : {}),
    plan: isExpired ? 'expired' : user.plan === 'licensed' ? 'licensed' : 'trial',
    licenseExpiresAtMs,
    allowPersonalApi: true,
    personalApiEnabled: Boolean(user.personalApiEnabled),
  };
}

export function createSessionToken(user: {
  uid: string;
  tokenVersion: number;
}): string {
  const now = Date.now();
  const payload: SessionTokenPayload = {
    uid: user.uid,
    ver: user.tokenVersion || 1,
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url'
  );
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string): UserAccount {
  ensureAuthStoreSeeded();
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2) {
    throw new Error('Invalid authentication token.');
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new Error('Invalid or tampered authentication token.');
  }

  let payload: SessionTokenPayload;
  try {
    payload = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as SessionTokenPayload;
  } catch {
    throw new Error('Malformed session token.');
  }

  if (!payload?.uid || !payload.exp || payload.exp < Date.now()) {
    throw new Error('Session expired. Please sign in again.');
  }

  const users = readUsersRaw();
  const found = users.find((u) => u.uid === payload.uid);
  if (!found) {
    throw new Error('Authenticated user account not found.');
  }
  if ((found.tokenVersion || 1) !== (payload.ver || 1)) {
    throw new Error('Session was invalidated. Please sign in again.');
  }

  return sanitizeStoredToPublic(found);
}

export function getUserAccountByUid(uid: string): UserAccount | null {
  ensureAuthStoreSeeded();
  const users = readUsersRaw();
  const found = users.find((u) => u.uid === uid);
  return found ? sanitizeStoredToPublic(found) : null;
}

function validateEmail(email: string): string {
  const clean = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) || clean.length > 200) {
    throw new Error('Please enter a valid email address.');
  }
  return clean;
}

function validateUsername(username: string): string {
  const clean = String(username || '').trim();
  if (!/^[a-zA-Z0-9._\-]{3,32}$/.test(clean)) {
    throw new Error(
      'Username must be 3–32 characters (letters, numbers, dot, underscore, or hyphen).'
    );
  }
  return clean;
}

function validatePhoneNumber(phone: string): string {
  const clean = String(phone || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  const digits = clean.replace(/\D/g, '');
  if (!/^[+0-9\s\-()]{8,40}$/.test(clean) || digits.length < 8 || digits.length > 15) {
    throw new Error(
      'Please enter a valid phone number (at least 8 digits, e.g. 017XXXXXXXX).'
    );
  }
  return clean;
}

export function signupUser(params: {
  username: string;
  email: string;
  password: string;
  displayName: string;
  phoneNumber: string;
}): { account: UserAccount; token: string } {
  ensureAuthStoreSeeded();

  const email = validateEmail(params.email);
  const username = validateUsername(params.username);
  const displayName = String(params.displayName || '').trim().slice(0, 120);
  const phoneNumber = validatePhoneNumber(params.phoneNumber);
  const password = String(params.password || '');

  if (displayName.length < 2) {
    throw new Error('Full name must be at least 2 characters.');
  }
  if (password.length < 6 || password.length > 128) {
    throw new Error('Password must be between 6 and 128 characters.');
  }

  const users = readUsersRaw();
  if (users.some((u) => u.email.toLowerCase() === email)) {
    throw new Error('An account with this email already exists.');
  }
  if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
    throw new Error('This username is already taken.');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const trialEndIso = new Date(nowMs + TRIAL_DURATION_MS).toISOString();
  const adminFlag = isBootstrapAdminEmail(email);

  const newUser: StoredUserRecord = {
    uid: `usr_${crypto.randomBytes(10).toString('hex')}`,
    username,
    email,
    displayName,
    phoneNumber,
    photoURL: '',
    passwordHash: hashPassword(password),
    role: adminFlag ? 'admin' : 'user',
    plan: 'trial',
    trialStartedAt: nowIso,
    trialEndsAt: trialEndIso,
    licenseExpiresAt: trialEndIso,
    activeLicenseKey: '',
    allowPersonalApi: true,
    personalApiEnabled: false,
    personalApiLabel: '',
    tokenVersion: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  users.unshift(newUser);
  writeUsersRaw(users);

  return {
    account: sanitizeStoredToPublic(newUser),
    token: createSessionToken(newUser),
  };
}

export function loginUser(params: {
  identifier: string;
  password: string;
}): { account: UserAccount; token: string } {
  ensureAuthStoreSeeded();

  const identifier = String(params.identifier || '').trim().toLowerCase();
  const password = String(params.password || '');

  if (!identifier || !password) {
    throw new Error('Please enter both username/email and password.');
  }

  const users = readUsersRaw();
  const user = users.find(
    (u) =>
      u.email.toLowerCase() === identifier ||
      u.username.toLowerCase() === identifier
  );

  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw new Error('Invalid username/email or password.');
  }

  return {
    account: sanitizeStoredToPublic(user),
    token: createSessionToken(user),
  };
}

export function updateUserProfileAndPassword(
  uid: string,
  updates: {
    displayName?: string;
    phoneNumber?: string;
    currentPassword?: string;
    newPassword?: string;
  }
): { account: UserAccount; token?: string } {
  ensureAuthStoreSeeded();
  const users = readUsersRaw();
  const idx = users.findIndex((u) => u.uid === uid);
  if (idx === -1) {
    throw new Error('User account not found.');
  }

  const user = users[idx];
  if (typeof updates.displayName === 'string') {
    const cleanName = updates.displayName.trim().slice(0, 120);
    if (cleanName.length < 2) {
      throw new Error('Full name cannot be empty.');
    }
    user.displayName = cleanName;
  }

  if (typeof updates.phoneNumber === 'string') {
    const trimmedPhone = updates.phoneNumber.trim();
    if (trimmedPhone.length > 0) {
      user.phoneNumber = validatePhoneNumber(trimmedPhone);
    } else if (!user.phoneNumber) {
      user.phoneNumber = '';
    } else {
      throw new Error('Phone number cannot be empty.');
    }
  }

  let rotatedToken: string | undefined;
  if (updates.newPassword && updates.newPassword.length > 0) {
    const curr = String(updates.currentPassword || '');
    if (!verifyPassword(curr, user.passwordHash)) {
      throw new Error('Current password is incorrect.');
    }
    if (updates.newPassword.length < 6 || updates.newPassword.length > 128) {
      throw new Error('New password must be between 6 and 128 characters.');
    }
    user.passwordHash = hashPassword(updates.newPassword);
    user.tokenVersion = (user.tokenVersion || 1) + 1;
    rotatedToken = createSessionToken(user);
  }

  user.updatedAt = new Date().toISOString();
  writeUsersRaw(users);

  return {
    account: sanitizeStoredToPublic(user),
    token: rotatedToken,
  };
}

export function updateUserPersonalApiPreference(
  uid: string,
  personalApiEnabled: boolean,
  personalApiLabel?: string
): UserAccount {
  ensureAuthStoreSeeded();
  const users = readUsersRaw();
  const idx = users.findIndex((u) => u.uid === uid);
  if (idx === -1) {
    throw new Error('User account not found.');
  }
  const user = users[idx];
  user.allowPersonalApi = true;
  user.personalApiEnabled = Boolean(personalApiEnabled);
  if (typeof personalApiLabel === 'string') {
    user.personalApiLabel = personalApiLabel.trim().slice(0, 80);
  }
  user.updatedAt = new Date().toISOString();
  writeUsersRaw(users);
  return sanitizeStoredToPublic(user);
}

function generateLicenseCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
  return `ASVA-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

export function redeemLicenseForUser(
  uid: string,
  rawCode: string
): { license: LicenseKeyRecord; account: UserAccount } {
  ensureAuthStoreSeeded();
  const code = String(rawCode || '').trim().toUpperCase();
  if (!/^[A-Z0-9\-]{8,40}$/.test(code)) {
    throw new Error(
      'Invalid license key format. Expected e.g. ASVA-XXXX-XXXX-XXXX.'
    );
  }

  const users = readUsersRaw();
  const userIdx = users.findIndex((u) => u.uid === uid);
  if (userIdx === -1) {
    throw new Error('User account not found.');
  }

  const licenses = readLicensesRaw();
  const licIdx = licenses.findIndex((l) => l.code === code);
  if (licIdx === -1) {
    throw new Error('License key not found. Check the code and try again.');
  }

  const license = licenses[licIdx];
  if (license.status !== 'active') {
    throw new Error(
      license.status === 'redeemed'
        ? 'This license key has already been redeemed.'
        : 'This license key has been revoked by an administrator.'
    );
  }

  const user = users[userIdx];
  const currentExpMs = new Date(user.licenseExpiresAt).getTime();
  const baseMs = Number.isFinite(currentExpMs)
    ? Math.max(currentExpMs, Date.now())
    : Date.now();
  const newExpMs = baseMs + license.durationDays * 24 * 60 * 60 * 1000;
  const nowIso = new Date().toISOString();

  license.status = 'redeemed';
  license.redeemedByUid = user.uid;
  license.redeemedByEmail = user.email;
  license.redeemedAt = nowIso;
  license.updatedAt = nowIso;

  user.plan = 'licensed';
  user.activeLicenseKey = code;
  user.licenseExpiresAt = new Date(newExpMs).toISOString();
  user.allowPersonalApi = user.allowPersonalApi || Boolean(license.grantsPersonalApi);
  user.updatedAt = nowIso;

  writeLicensesRaw(licenses);
  writeUsersRaw(users);

  return {
    license,
    account: sanitizeStoredToPublic(user),
  };
}

export function adminListUsers(): UserAccount[] {
  ensureAuthStoreSeeded();
  return readUsersRaw()
    .map(sanitizeStoredToPublic)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function adminListLicenses(): LicenseKeyRecord[] {
  ensureAuthStoreSeeded();
  return readLicensesRaw().sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
}

export function adminGenerateLicenseRecord(params: {
  adminUid: string;
  planName: string;
  durationDays: number;
  grantsPersonalApi: boolean;
}): LicenseKeyRecord {
  ensureAuthStoreSeeded();
  const licenses = readLicensesRaw();
  let code = generateLicenseCode();
  while (licenses.some((l) => l.code === code)) {
    code = generateLicenseCode();
  }

  const durationDays = Math.max(
    1,
    Math.min(3650, Math.round(Number(params.durationDays) || 30))
  );
  const planName =
    String(params.planName || '').trim().slice(0, 60) || `${durationDays}-Day Pro`;
  const nowIso = new Date().toISOString();

  const record: LicenseKeyRecord = {
    code,
    planName,
    durationDays,
    grantsPersonalApi: Boolean(params.grantsPersonalApi),
    status: 'active',
    createdBy: params.adminUid,
    redeemedByUid: '',
    redeemedByEmail: '',
    redeemedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  licenses.unshift(record);
  writeLicensesRaw(licenses);
  return record;
}

export function adminRevokeLicenseRecord(code: string): LicenseKeyRecord {
  ensureAuthStoreSeeded();
  const cleanCode = String(code || '').trim().toUpperCase();
  const licenses = readLicensesRaw();
  const idx = licenses.findIndex((l) => l.code === cleanCode);
  if (idx === -1) {
    throw new Error('License key not found.');
  }
  licenses[idx].status = 'revoked';
  licenses[idx].updatedAt = new Date().toISOString();
  writeLicensesRaw(licenses);
  return licenses[idx];
}

export function adminUpdateUserRecord(
  targetUid: string,
  updates: {
    allowPersonalApi?: boolean;
    role?: AccountRole;
    extendDays?: number;
    newPassword?: string;
  }
): UserAccount {
  ensureAuthStoreSeeded();
  const users = readUsersRaw();
  const idx = users.findIndex((u) => u.uid === targetUid);
  if (idx === -1) {
    throw new Error('Target user account not found.');
  }

  const user = users[idx];
  const nowIso = new Date().toISOString();

  if (typeof updates.allowPersonalApi === 'boolean') {
    user.allowPersonalApi = updates.allowPersonalApi;
    if (!updates.allowPersonalApi) {
      user.personalApiEnabled = false;
    }
  }

  if (updates.role === 'admin' || updates.role === 'user') {
    if (isBootstrapAdminEmail(user.email) && updates.role !== 'admin') {
      throw new Error('Primary bootstrap administrator role cannot be removed.');
    }
    user.role = updates.role;
  }

  if (updates.extendDays && Number(updates.extendDays) > 0) {
    const days = Math.min(3650, Math.round(Number(updates.extendDays)));
    const currentMs = new Date(user.licenseExpiresAt).getTime();
    const baseMs = Number.isFinite(currentMs)
      ? Math.max(currentMs, Date.now())
      : Date.now();
    user.plan = 'licensed';
    user.licenseExpiresAt = new Date(
      baseMs + days * 24 * 60 * 60 * 1000
    ).toISOString();
  }

  if (typeof updates.newPassword === 'string' && updates.newPassword.length > 0) {
    if (updates.newPassword.length < 6 || updates.newPassword.length > 128) {
      throw new Error('Password must be between 6 and 128 characters.');
    }
    user.passwordHash = hashPassword(updates.newPassword);
    user.tokenVersion = (user.tokenVersion || 1) + 1;
  }

  user.updatedAt = nowIso;
  writeUsersRaw(users);
  return sanitizeStoredToPublic(user);
}

export function listTeamResellers(ownerUid: string): UserAccount[] {
  ensureAuthStoreSeeded();
  return readUsersRaw()
    .filter((u) => u.role === 'reseller' && u.managedByUid === ownerUid)
    .map(sanitizeStoredToPublic)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function createTeamReseller(
  ownerUid: string,
  params: {
    username: string;
    email: string;
    password: string;
    displayName: string;
    phoneNumber?: string;
    assignedZone: string;
  }
): UserAccount {
  ensureAuthStoreSeeded();
  const users = readUsersRaw();
  const owner = users.find((u) => u.uid === ownerUid);
  if (!owner || owner.role === 'reseller') {
    throw new Error('Only ISP owners or administrators can create resellers.');
  }

  const email = validateEmail(params.email);
  const username = validateUsername(params.username);
  const displayName = String(params.displayName || '').trim().slice(0, 120);
  const phoneNumber = String(params.phoneNumber || '').trim().slice(0, 40);
  const assignedZone = String(params.assignedZone || '').trim().slice(0, 80);
  const password = String(params.password || '');

  if (displayName.length < 2) {
    throw new Error('Reseller name must be at least 2 characters.');
  }
  if (!assignedZone) {
    throw new Error('Please assign a zone/area name for this reseller.');
  }
  if (password.length < 6 || password.length > 128) {
    throw new Error('Password must be between 6 and 128 characters.');
  }
  if (users.some((u) => u.email.toLowerCase() === email)) {
    throw new Error('An account with this email already exists.');
  }
  if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
    throw new Error('This username is already taken.');
  }

  const nowIso = new Date().toISOString();
  const reseller: StoredUserRecord = {
    uid: `rsl_${crypto.randomBytes(10).toString('hex')}`,
    username,
    email,
    displayName,
    phoneNumber,
    photoURL: '',
    passwordHash: hashPassword(password),
    role: 'reseller',
    managedByUid: ownerUid,
    assignedZone,
    plan: 'licensed',
    trialStartedAt: nowIso,
    trialEndsAt: nowIso,
    licenseExpiresAt: owner.licenseExpiresAt || new Date(Date.now() + ADMIN_SEED_DURATION_MS).toISOString(),
    activeLicenseKey: 'RESELLER-SUB',
    allowPersonalApi: false,
    personalApiEnabled: false,
    personalApiLabel: '',
    tokenVersion: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  users.unshift(reseller);
  writeUsersRaw(users);
  return sanitizeStoredToPublic(reseller);
}

export function updateTeamReseller(
  ownerUid: string,
  resellerUid: string,
  updates: {
    assignedZone?: string;
    displayName?: string;
    phoneNumber?: string;
    newPassword?: string;
  }
): UserAccount {
  ensureAuthStoreSeeded();
  const users = readUsersRaw();
  const idx = users.findIndex(
    (u) =>
      u.uid === resellerUid &&
      u.role === 'reseller' &&
      u.managedByUid === ownerUid
  );
  if (idx === -1) {
    throw new Error('Reseller account not found under your organization.');
  }
  const user = users[idx];
  if (typeof updates.assignedZone === 'string' && updates.assignedZone.trim()) {
    user.assignedZone = updates.assignedZone.trim().slice(0, 80);
  }
  if (typeof updates.displayName === 'string' && updates.displayName.trim().length >= 2) {
    user.displayName = updates.displayName.trim().slice(0, 120);
  }
  if (typeof updates.phoneNumber === 'string') {
    user.phoneNumber = updates.phoneNumber.trim().slice(0, 40);
  }
  if (typeof updates.newPassword === 'string' && updates.newPassword.length > 0) {
    if (updates.newPassword.length < 6 || updates.newPassword.length > 128) {
      throw new Error('Password must be between 6 and 128 characters.');
    }
    user.passwordHash = hashPassword(updates.newPassword);
    user.tokenVersion = (user.tokenVersion || 1) + 1;
  }
  user.updatedAt = new Date().toISOString();
  writeUsersRaw(users);
  return sanitizeStoredToPublic(user);
}

export function deleteTeamReseller(
  ownerUid: string,
  resellerUid: string
): UserAccount[] {
  ensureAuthStoreSeeded();
  const users = readUsersRaw();
  const exists = users.some(
    (u) =>
      u.uid === resellerUid &&
      u.role === 'reseller' &&
      u.managedByUid === ownerUid
  );
  if (!exists) {
    throw new Error('Reseller account not found under your organization.');
  }
  const filtered = users.filter((u) => u.uid !== resellerUid);
  writeUsersRaw(filtered);
  return filtered
    .filter((u) => u.role === 'reseller' && u.managedByUid === ownerUid)
    .map(sanitizeStoredToPublic);
}

