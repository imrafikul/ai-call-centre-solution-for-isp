import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';
import path from 'path';
import fs from 'fs';
import express, { type Request, type Response, type NextFunction } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { TenantManagerPool } from './src/server/TenantManagerPool.ts';
import type { VoiceAgentManager } from './src/server/VoiceAgentManager.ts';
import {
  adminGenerateLicenseRecord,
  adminListLicenses,
  adminListUsers,
  adminRevokeLicenseRecord,
  adminUpdateUserRecord,
  createSessionToken,
  createTeamReseller,
  deleteTeamReseller,
  ensureAuthStoreSeeded,
  isBootstrapAdminEmail,
  listTeamResellers,
  loginUser,
  redeemLicenseForUser,
  signupUser,
  toServerUserAccountState,
  updateTeamReseller,
  updateUserPersonalApiPreference,
  updateUserProfileAndPassword,
  verifySessionToken,
} from './src/server/auth/authStore.ts';
import {
  deleteTenantPersonalApi,
  getTenantPersonalApiStatus,
  removeTenantApiKey,
  resetTenantKeyPoolHealth,
  saveTenantPersonalApi,
  startTenantKeyPoolMaintenance,
  updateTenantApiKey,
} from './src/server/config/tenantSecrets.ts';
import {
  assertValidRecordingId,
  getRecordingFilePath,
} from './src/server/audio/callRecorder.ts';
import {
  verifyMessengerSignature,
  verifyMessengerVerifyToken,
} from './src/server/messaging/messengerClient.ts';
import {
  createVaultSnapshot,
  exportFullVaultBundle,
  getDataVaultStatus,
  mergeRestoreVaultBundle,
  pushCloudVaultBackup,
  saveCloudSyncSettings,
} from './src/server/storage/dataVault.ts';
import type {
  AgentStatusSnapshot,
  TicketStatus,
  UserAccount,
} from './src/shared/types.ts';

const SESSION_COOKIE_NAME = 'asva_session';
const AUTH_RATE_WINDOW_MS = 10 * 60 * 1000;
const AUTH_RATE_MAX_ATTEMPTS = 25;
const authAttemptsByIp = new Map<string, { count: number; resetAt: number }>();

function checkAuthRateLimit(ip: string): boolean {
  const now = Date.now();
  const key = ip || 'unknown';
  const entry = authAttemptsByIp.get(key);
  if (!entry || entry.resetAt <= now) {
    authAttemptsByIp.set(key, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
    if (authAttemptsByIp.size > 1000) {
      const oldest = authAttemptsByIp.keys().next().value;
      if (oldest) authAttemptsByIp.delete(oldest);
    }
    return true;
  }
  entry.count += 1;
  return entry.count <= AUTH_RATE_MAX_ATTEMPTS;
}

function clearAuthRateLimit(ip: string): void {
  if (ip) authAttemptsByIp.delete(ip);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const fwdSsl = String(req.headers['x-forwarded-ssl'] || '')
    .trim()
    .toLowerCase();
  const cfVisitor = String(req.headers['cf-visitor'] || '').toLowerCase();
  return (
    req.secure ||
    fwdProto === 'https' ||
    fwdSsl === 'on' ||
    cfVisitor.includes('"https"')
  );
}

function isCrossSiteIframeRequest(req: Request): boolean {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  const fetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  return fetchSite === 'cross-site' || fetchDest === 'iframe';
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = isHttpsRequest(req);
  const crossSiteIframe = secure && isCrossSiteIframeRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${14 * 24 * 60 * 60}`,
    crossSiteIframe ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure');
    if (crossSiteIframe) {
      parts.push('Partitioned');
    }
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const crossSiteIframe = secure && isCrossSiteIframeRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    crossSiteIframe ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (secure) {
    parts.push('Secure');
    if (crossSiteIframe) {
      parts.push('Partitioned');
    }
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

interface AuthenticatedRequest extends Request {
  authUser?: UserAccount;
  sessionToken?: string;
}

function extractRequestToken(req: Request): {
  token: string;
  viaCookie: boolean;
} {
  const header = String(req.headers.authorization || '').trim();
  if (header.toLowerCase().startsWith('bearer ')) {
    return { token: header.slice(7).trim(), viaCookie: false };
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME] || '';
  return { token: cookieToken, viaCookie: Boolean(cookieToken) };
}

function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const { token, viaCookie } = extractRequestToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  // CSRF check for cookie-authenticated state-changing requests
  const method = req.method.toUpperCase();
  if (
    viaCookie &&
    method !== 'GET' &&
    method !== 'HEAD' &&
    method !== 'OPTIONS'
  ) {
    const requestedWith = String(req.headers['x-requested-with'] || '');
    const origin = String(req.headers.origin || '');
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    let sameOrigin = false;
    if (origin && host) {
      try {
        sameOrigin = new URL(origin).host.toLowerCase() === host;
      } catch {
        sameOrigin = false;
      }
    }
    if (requestedWith !== 'XMLHttpRequest' && !sameOrigin) {
      res.status(403).json({ error: 'CSRF validation failed.' });
      return;
    }
  }

  try {
    const account = verifySessionToken(token);
    req.authUser = account;
    req.sessionToken = token;
    next();
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Unauthorized request.',
    });
  }
}

function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.authUser || req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}

function requireOwnerOrAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.authUser || req.authUser.role === 'reseller') {
    res.status(403).json({
      error: 'Owner or administrator privileges required for this action.',
    });
    return;
  }
  next();
}

function resolveEffectiveTenantUid(user: UserAccount): string {
  if (user.role === 'reseller' && user.managedByUid) {
    return user.managedByUid;
  }
  return user.uid;
}

function scopeSnapshotForUser(
  snapshot: AgentStatusSnapshot,
  user: UserAccount,
  mgr: VoiceAgentManager
): AgentStatusSnapshot {
  if (user.role !== 'reseller' || !user.assignedZone?.trim()) {
    return snapshot;
  }
  const zoneLower = user.assignedZone.trim().toLowerCase();
  const zoneCustomers = mgr
    .getSmartIspCustomersPreview('', 10000)
    .customers.filter((c) => (c.zone || '').toLowerCase().includes(zoneLower));
  const zoneUsernames = new Set(
    zoneCustomers
      .map((c) => c.username?.trim().toLowerCase())
      .filter((u): u is string => Boolean(u && u !== '-'))
  );
  const zonePhones = new Set(
    zoneCustomers
      .map((c) => String(c.phoneNumber || '').replace(/\D/g, '').slice(-10))
      .filter((p) => p.length >= 8)
  );

  const filteredTickets = snapshot.tickets.filter(
    (t) =>
      (t.address || '').toLowerCase().includes(zoneLower) ||
      t.summary.toLowerCase().includes(zoneLower)
  );

  const filteredPayments = (snapshot.payments || []).filter((p) => {
    const u = p.username?.trim().toLowerCase();
    const ph = String(p.customerPhone || '').replace(/\D/g, '').slice(-10);
    if (u && zoneUsernames.has(u)) return true;
    if (ph && zonePhones.has(ph)) return true;
    return false;
  });

  return {
    ...snapshot,
    tickets: filteredTickets,
    payments: filteredPayments,
  };
}

async function bootstrap(): Promise<void> {
  ensureAuthStoreSeeded();
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    express.json({
      limit: '16mb',
      verify: (req, _res, buf) => {
        if (
          typeof req.url === 'string' &&
          req.url.startsWith('/api/webhooks/messenger')
        ) {
          (req as Request & { rawBody?: Buffer }).rawBody = buf;
        }
      },
    })
  );
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader(
      'Cache-Control',
      'private, no-store, no-cache, must-revalidate, proxy-revalidate'
    );
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Vary', 'Authorization, Cookie');
    next();
  });

  const tenantPool = new TenantManagerPool();
  const getTenantManager = (req: AuthenticatedRequest): VoiceAgentManager =>
    tenantPool.getOrCreate(resolveEffectiveTenantUid(req.authUser!));

  // Track external origin for anti-sleep self-ping keep-alive when browser tabs close
  const keepAliveUrlFile = path.resolve(process.cwd(), 'data', '.keepalive-url');
  let externalOrigin: string | null = process.env.APP_URL?.trim().replace(/\/+$/, '') || null;
  if (!externalOrigin) {
    try {
      if (fs.existsSync(keepAliveUrlFile)) {
        const saved = fs.readFileSync(keepAliveUrlFile, 'utf-8').trim();
        if (/^https?:\/\/[^/\s]+$/i.test(saved)) {
          externalOrigin = saved;
        }
      }
    } catch {
      // ignore read errors
    }
  }

  app.use((req, _res, next) => {
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (
      rawHost &&
      !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(rawHost) &&
      /^[a-zA-Z0-9.-]+(:\d+)?$/.test(rawHost)
    ) {
      const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const candidate = `${proto === 'http' ? 'http' : 'https'}://${rawHost}`;
      if (candidate !== externalOrigin) {
        externalOrigin = candidate;
        try {
          fs.mkdirSync(path.dirname(keepAliveUrlFile), { recursive: true });
          fs.writeFileSync(keepAliveUrlFile, candidate, 'utf-8');
        } catch {
          // ignore write errors
        }
      }
    }
    next();
  });

  // Ephemeral in-memory token for internal self-loopback keep-alive streams
  const internalKeepAliveToken = crypto.randomBytes(24).toString('hex');

  // Public health & anti-sleep keep-alive endpoints
  app.get('/api/health', (_req, res) => {
    const runtime = tenantPool.getRuntimeSummary();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      awake: true,
      uptimeSec: Math.round(process.uptime()),
      ...runtime,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/keepalive', (_req, res) => {
    const runtime = tenantPool.getRuntimeSummary();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      awake: true,
      uptimeSec: Math.round(process.uptime()),
      ...runtime,
      timestamp: new Date().toISOString(),
    });
  });

  // Internal overlapping SSE stream (holds HTTP request open for 50s so cloud load balancers keep CPU unthrottled)
  app.get('/api/keepalive/stream', (req, res) => {
    const provided = String(req.headers['x-keepalive-token'] || '');
    if (provided !== internalKeepAliveToken) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`: awake ${Date.now()}\n\n`);

    const pulseTimer = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`: pulse ${Date.now()}\n\n`);
      }
    }, 10_000);

    const endTimer = setTimeout(() => {
      clearInterval(pulseTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }, 50_000);

    req.on('close', () => {
      clearInterval(pulseTimer);
      clearTimeout(endTimer);
    });
  });

  // Self-hosted Username / Email + Password Authentication & Account Routes
  app.post('/api/auth/signup', (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkAuthRateLimit(clientIp)) {
      res.status(429).json({
        error: 'Too many authentication attempts. Please wait a few minutes.',
      });
      return;
    }

    try {
      const { account, token } = signupUser({
        username: String(req.body?.username || ''),
        email: String(req.body?.email || ''),
        password: String(req.body?.password || ''),
        displayName: String(req.body?.displayName || ''),
        phoneNumber:
          typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : '',
      });
      clearAuthRateLimit(clientIp);
      if (isBootstrapAdminEmail(account.email)) {
        tenantPool.claimLegacyForBootstrapAdmin(account.uid);
      }
      tenantPool.getOrCreate(account.uid, toServerUserAccountState(account));
      setSessionCookie(req, res, token);
      res.json({
        account,
        token,
        personalApi: getTenantPersonalApiStatus(account.uid),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Sign up failed.',
      });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!checkAuthRateLimit(clientIp)) {
      res.status(429).json({
        error: 'Too many login attempts. Please wait a few minutes.',
      });
      return;
    }

    try {
      const { account, token } = loginUser({
        identifier: String(req.body?.identifier || req.body?.email || ''),
        password: String(req.body?.password || ''),
      });
      clearAuthRateLimit(clientIp);
      if (isBootstrapAdminEmail(account.email)) {
        tenantPool.claimLegacyForBootstrapAdmin(account.uid);
      }
      tenantPool.getOrCreate(
        resolveEffectiveTenantUid(account),
        account.role === 'reseller' ? undefined : toServerUserAccountState(account)
      );
      setSessionCookie(req, res, token);
      res.json({
        account,
        token,
        personalApi: getTenantPersonalApiStatus(resolveEffectiveTenantUid(account)),
      });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Invalid credentials.',
      });
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const account = req.authUser!;
    if (isBootstrapAdminEmail(account.email)) {
      tenantPool.claimLegacyForBootstrapAdmin(account.uid);
    }
    const effectiveUid = resolveEffectiveTenantUid(account);
    tenantPool.getOrCreate(
      effectiveUid,
      account.role === 'reseller' ? undefined : toServerUserAccountState(account)
    );
    res.json({
      account,
      token: req.sessionToken,
      personalApi: getTenantPersonalApiStatus(effectiveUid),
    });
  });

  app.patch(
    '/api/auth/profile',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      try {
        const result = updateUserProfileAndPassword(req.authUser!.uid, {
          displayName:
            typeof req.body?.displayName === 'string'
              ? req.body.displayName
              : undefined,
          phoneNumber:
            typeof req.body?.phoneNumber === 'string'
              ? req.body.phoneNumber
              : undefined,
          currentPassword:
            typeof req.body?.currentPassword === 'string'
              ? req.body.currentPassword
              : undefined,
          newPassword:
            typeof req.body?.newPassword === 'string'
              ? req.body.newPassword
              : undefined,
        });
        if (result.token) {
          setSessionCookie(req, res, result.token);
        }
        res.json({
          account: result.account,
          token: result.token || req.sessionToken,
        });
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed updating profile.',
        });
      }
    }
  );

  // Account session binding & license / personal API routes
  app.post(
    '/api/account/session',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const account = req.authUser!;
      if (isBootstrapAdminEmail(account.email)) {
        tenantPool.claimLegacyForBootstrapAdmin(account.uid);
      }
      const effectiveUid = resolveEffectiveTenantUid(account);
      const accountState = toServerUserAccountState(account);
      tenantPool.getOrCreate(
        effectiveUid,
        account.role === 'reseller' ? undefined : accountState
      );
      res.json({
        account,
        accountState,
        personalApi: getTenantPersonalApiStatus(effectiveUid),
      });
    }
  );

  app.post(
    '/api/licenses/redeem',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      try {
        const result = redeemLicenseForUser(
          req.authUser!.uid,
          String(req.body?.code || '')
        );
        tenantPool
          .getOrCreate(req.authUser!.uid)
          .setActiveTenant(toServerUserAccountState(result.account));
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed redeeming license.',
        });
      }
    }
  );

  app.get(
    '/api/account/personal-api',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      res.json(
        getTenantPersonalApiStatus(resolveEffectiveTenantUid(req.authUser!))
      );
    }
  );

  app.post(
    '/api/account/personal-api',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const caller = req.authUser!;
        const usePersonalApi = Boolean(req.body?.usePersonalApi);
        const updatedAccount = updateUserPersonalApiPreference(
          caller.uid,
          usePersonalApi,
          typeof req.body?.personalApiLabel === 'string'
            ? req.body.personalApiLabel
            : undefined
        );

        const updated = saveTenantPersonalApi({
          uid: caller.uid,
          usePersonalApi,
          webhookUrl:
            typeof req.body?.webhookUrl === 'string'
              ? req.body.webhookUrl
              : undefined,
          personalSecret:
            typeof req.body?.personalSecret === 'string'
              ? req.body.personalSecret
              : undefined,
          keyLabel:
            typeof req.body?.keyLabel === 'string'
              ? req.body.keyLabel
              : undefined,
          additionalSecrets: Array.isArray(req.body?.additionalSecrets)
            ? req.body.additionalSecrets
            : undefined,
        });

        getTenantManager(req).setActiveTenant(
          toServerUserAccountState(updatedAccount)
        );

        res.json(updated);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed saving personal API credentials.',
        });
      }
    }
  );

  app.patch(
    '/api/account/personal-api/keys/:keyId',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const keyId = String(req.params.keyId || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,64}$/.test(keyId)) {
          res.status(400).json({ error: 'Invalid API key ID.' });
          return;
        }
        const moveVal =
          req.body?.move === 'up' || req.body?.move === 'down'
            ? req.body.move
            : undefined;
        const updated = updateTenantApiKey({
          uid: req.authUser!.uid,
          keyId,
          enabled:
            typeof req.body?.enabled === 'boolean'
              ? req.body.enabled
              : undefined,
          label:
            typeof req.body?.label === 'string' ? req.body.label : undefined,
          move: moveVal,
          resetHealth: Boolean(req.body?.resetHealth),
        });
        res.json(updated);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed updating API key.',
        });
      }
    }
  );

  app.delete(
    '/api/account/personal-api/keys/:keyId',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const keyId = String(req.params.keyId || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,64}$/.test(keyId)) {
          res.status(400).json({ error: 'Invalid API key ID.' });
          return;
        }
        res.json(removeTenantApiKey(req.authUser!.uid, keyId));
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed deleting API key.',
        });
      }
    }
  );

  app.post(
    '/api/account/personal-api/reset-health',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        res.json(resetTenantKeyPoolHealth(req.authUser!.uid));
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed resetting key cooldowns.',
        });
      }
    }
  );

  app.delete(
    '/api/account/personal-api',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      const updatedAccount = updateUserPersonalApiPreference(
        req.authUser!.uid,
        false
      );
      const updated = deleteTenantPersonalApi(req.authUser!.uid);
      getTenantManager(req).setActiveTenant(
        toServerUserAccountState(updatedAccount)
      );
      res.json(updated);
    }
  );

  // ISP Owner Team & Area Reseller Sub-Admin Management
  app.get(
    '/api/team/resellers',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      res.json({ resellers: listTeamResellers(req.authUser!.uid) });
    }
  );

  app.post(
    '/api/team/resellers',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const reseller = createTeamReseller(req.authUser!.uid, {
          username: String(req.body?.username || ''),
          email: String(req.body?.email || ''),
          password: String(req.body?.password || ''),
          displayName: String(req.body?.displayName || ''),
          phoneNumber:
            typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : '',
          assignedZone: String(req.body?.assignedZone || ''),
        });
        res.json({
          reseller,
          resellers: listTeamResellers(req.authUser!.uid),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed creating reseller.',
        });
      }
    }
  );

  app.patch(
    '/api/team/resellers/:resellerUid',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const resellerUid = String(req.params.resellerUid || '').trim();
        const reseller = updateTeamReseller(req.authUser!.uid, resellerUid, {
          assignedZone:
            typeof req.body?.assignedZone === 'string'
              ? req.body.assignedZone
              : undefined,
          displayName:
            typeof req.body?.displayName === 'string'
              ? req.body.displayName
              : undefined,
          phoneNumber:
            typeof req.body?.phoneNumber === 'string'
              ? req.body.phoneNumber
              : undefined,
          newPassword:
            typeof req.body?.newPassword === 'string'
              ? req.body.newPassword
              : undefined,
        });
        res.json({
          reseller,
          resellers: listTeamResellers(req.authUser!.uid),
        });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed updating reseller.',
        });
      }
    }
  );

  app.delete(
    '/api/team/resellers/:resellerUid',
    requireAuth,
    requireOwnerOrAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const resellerUid = String(req.params.resellerUid || '').trim();
        const resellers = deleteTeamReseller(req.authUser!.uid, resellerUid);
        res.json({ resellers });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed deleting reseller.',
        });
      }
    }
  );

  // Admin-only User, License & API Provisioning routes
  app.get(
    '/api/admin/users',
    requireAuth,
    requireAdmin,
    (_req: AuthenticatedRequest, res) => {
      res.json({ users: adminListUsers() });
    }
  );

  app.patch(
    '/api/admin/users/:targetUid',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const targetUid = String(req.params.targetUid || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
          res.status(400).json({ error: 'Invalid target user ID.' });
          return;
        }
        const updated = adminUpdateUserRecord(targetUid, {
          allowPersonalApi:
            typeof req.body?.allowPersonalApi === 'boolean'
              ? req.body.allowPersonalApi
              : undefined,
          role:
            req.body?.role === 'admin' || req.body?.role === 'user'
              ? req.body.role
              : undefined,
          extendDays:
            typeof req.body?.extendDays === 'number'
              ? req.body.extendDays
              : undefined,
          newPassword:
            typeof req.body?.newPassword === 'string'
              ? req.body.newPassword
              : undefined,
        });
        tenantPool
          .getOrCreate(updated.uid)
          .setActiveTenant(toServerUserAccountState(updated));
        res.json({ user: updated });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed updating user.',
        });
      }
    }
  );

  app.get(
    '/api/admin/licenses',
    requireAuth,
    requireAdmin,
    (_req: AuthenticatedRequest, res) => {
      res.json({ licenses: adminListLicenses() });
    }
  );

  app.post(
    '/api/admin/licenses',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const created = adminGenerateLicenseRecord({
          adminUid: req.authUser!.uid,
          planName: String(req.body?.planName || ''),
          durationDays: Number(req.body?.durationDays || 30),
          grantsPersonalApi: Boolean(req.body?.grantsPersonalApi),
        });
        res.json({ license: created });
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed generating license.',
        });
      }
    }
  );

  app.post(
    '/api/admin/licenses/:code/revoke',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const license = adminRevokeLicenseRecord(String(req.params.code || ''));
        res.json({ license });
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed revoking license.',
        });
      }
    }
  );

  app.get(
    '/api/admin/tenant-api/:targetUid',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const targetUid = String(req.params.targetUid || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
          res.status(400).json({ error: 'Invalid target account ID.' });
          return;
        }
        res.json(getTenantPersonalApiStatus(targetUid));
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed loading API status.',
        });
      }
    }
  );

  app.post(
    '/api/admin/tenant-api/:targetUid',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const targetUid = String(req.params.targetUid || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
          res.status(400).json({ error: 'Invalid target account ID.' });
          return;
        }

        const usePersonalApi = Boolean(req.body?.usePersonalApi ?? true);
        const updated = saveTenantPersonalApi({
          uid: targetUid,
          usePersonalApi,
          webhookUrl:
            typeof req.body?.webhookUrl === 'string'
              ? req.body.webhookUrl
              : undefined,
          personalSecret:
            typeof req.body?.personalSecret === 'string'
              ? req.body.personalSecret
              : undefined,
          keyLabel:
            typeof req.body?.keyLabel === 'string'
              ? req.body.keyLabel
              : undefined,
          additionalSecrets: Array.isArray(req.body?.additionalSecrets)
            ? req.body.additionalSecrets
            : undefined,
        });

        if (targetUid !== '__platform__') {
          if (usePersonalApi) {
            adminUpdateUserRecord(targetUid, { allowPersonalApi: true });
          }
          const updatedAcc = updateUserPersonalApiPreference(
            targetUid,
            usePersonalApi
          );
          tenantPool
            .getOrCreate(targetUid)
            .setActiveTenant(toServerUserAccountState(updatedAcc));
        }

        res.json(updated);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed assigning API config.',
        });
      }
    }
  );

  app.patch(
    '/api/admin/tenant-api/:targetUid/keys/:keyId',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const targetUid = String(req.params.targetUid || '').trim();
        const keyId = String(req.params.keyId || '').trim();
        if (
          !/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid) ||
          !/^[a-zA-Z0-9_\-]{1,64}$/.test(keyId)
        ) {
          res.status(400).json({ error: 'Invalid target or key ID.' });
          return;
        }
        const moveVal =
          req.body?.move === 'up' || req.body?.move === 'down'
            ? req.body.move
            : undefined;
        const updated = updateTenantApiKey({
          uid: targetUid,
          keyId,
          enabled:
            typeof req.body?.enabled === 'boolean'
              ? req.body.enabled
              : undefined,
          label:
            typeof req.body?.label === 'string' ? req.body.label : undefined,
          move: moveVal,
          resetHealth: Boolean(req.body?.resetHealth),
        });
        res.json(updated);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed updating API key.',
        });
      }
    }
  );

  app.delete(
    '/api/admin/tenant-api/:targetUid/keys/:keyId',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const targetUid = String(req.params.targetUid || '').trim();
        const keyId = String(req.params.keyId || '').trim();
        if (
          !/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid) ||
          !/^[a-zA-Z0-9_\-]{1,64}$/.test(keyId)
        ) {
          res.status(400).json({ error: 'Invalid target or key ID.' });
          return;
        }
        res.json(removeTenantApiKey(targetUid, keyId));
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed removing API key.',
        });
      }
    }
  );

  app.post(
    '/api/admin/tenant-api/:targetUid/reset-health',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const targetUid = String(req.params.targetUid || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
          res.status(400).json({ error: 'Invalid target account ID.' });
          return;
        }
        res.json(resetTenantKeyPoolHealth(targetUid));
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : 'Failed resetting key pool health.',
        });
      }
    }
  );

  app.delete(
    '/api/admin/tenant-api/:targetUid',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const targetUid = String(req.params.targetUid || '').trim();
        if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
          res.status(400).json({ error: 'Invalid target account ID.' });
          return;
        }
        const cleared = deleteTenantPersonalApi(targetUid);
        if (targetUid !== '__platform__') {
          const updatedAcc = updateUserPersonalApiPreference(targetUid, false);
          tenantPool
            .getOrCreate(targetUid)
            .setActiveTenant(toServerUserAccountState(updatedAcc));
        }
        res.json(cleared);
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error ? err.message : 'Failed clearing API config.',
        });
      }
    }
  );

  // Update-Safe Data Vault & Cloud Backup Sync (Admin)
  app.get(
    '/api/admin/vault/status',
    requireAuth,
    requireAdmin,
    (_req: AuthenticatedRequest, res) => {
      res.json(getDataVaultStatus());
    }
  );

  app.post(
    '/api/admin/vault/snapshot',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const reason = String(req.body?.reason || 'manual').trim().slice(0, 40) || 'manual';
        const info = createVaultSnapshot(reason);
        res.json({ snapshot: info, vault: getDataVaultStatus() });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed creating snapshot.',
        });
      }
    }
  );

  app.get(
    '/api/admin/vault/export',
    requireAuth,
    requireAdmin,
    (_req: AuthenticatedRequest, res) => {
      try {
        const bundle = exportFullVaultBundle();
        const dateStr = new Date().toISOString().slice(0, 10);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="isp-agent-vault-${dateStr}.json"`
        );
        res.setHeader('Cache-Control', 'no-store');
        res.send(JSON.stringify(bundle, null, 2));
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed exporting vault backup.',
        });
      }
    }
  );

  app.post(
    '/api/admin/vault/merge-restore',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      try {
        const bundle = req.body?.bundle ?? req.body;
        const result = mergeRestoreVaultBundle(bundle);
        res.json({ result, vault: getDataVaultStatus() });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Failed merge-restoring vault backup.',
        });
      }
    }
  );

  app.post(
    '/api/admin/vault/cloud-sync',
    requireAuth,
    requireAdmin,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (
          typeof req.body?.webhookUrl === 'string' ||
          typeof req.body?.token === 'string'
        ) {
          saveCloudSyncSettings({
            cloudSyncUrl:
              typeof req.body?.webhookUrl === 'string' ? req.body.webhookUrl : undefined,
            cloudSyncToken:
              typeof req.body?.token === 'string' ? req.body.token : undefined,
          });
        }
        const pushNow = req.body?.pushNow !== false;
        const syncResult = pushNow ? await pushCloudVaultBackup() : null;
        res.json({ syncResult, vault: getDataVaultStatus() });
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Cloud backup sync failed.',
        });
      }
    }
  );

  // Per-Tenant Gateway Status & Config REST API
  app.get('/api/status', requireAuth, (req: AuthenticatedRequest, res) => {
    const mgr = getTenantManager(req);
    const snap = scopeSnapshotForUser(mgr.getSnapshot(), req.authUser!, mgr);
    res.json(snap);
  });

  app.get('/api/config', requireAuth, (req: AuthenticatedRequest, res) => {
    const cfg = getTenantManager(req).getPublicConfig();
    if (req.authUser?.role === 'reseller') {
      res.json({
        ...cfg,
        billingWebhookSecret: '',
        sipUsername: '',
      });
      return;
    }
    res.json(cfg);
  });

  app.get('/api/zone-routes/tech-links', requireAuth, (req: AuthenticatedRequest, res) => {
    const links = getTenantManager(req).getZoneTechLinks();
    if (req.authUser?.role === 'reseller' && req.authUser.assignedZone) {
      const z = req.authUser.assignedZone.trim().toLowerCase();
      res.json({
        links: links.filter(
          (l) => l.ruleId !== '__ALL__' && l.zone.toLowerCase().includes(z)
        ),
      });
      return;
    }
    res.json({ links });
  });

  app.post('/api/config', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const updated = await getTenantManager(req).updateConfig(req.body ?? {});
      res.json(updated);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to save settings',
      });
    }
  });

  app.get('/api/trainer', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).getTrainerData());
  });

  app.put('/api/trainer', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updated = getTenantManager(req).updateTrainer({
        trainerProfile:
          body.trainerProfile && typeof body.trainerProfile === 'object'
            ? (body.trainerProfile as Record<string, unknown>)
            : undefined,
        trainingItems: Array.isArray(body.trainingItems)
          ? body.trainingItems
          : undefined,
        ispPackages: Array.isArray(body.ispPackages)
          ? body.ispPackages
          : undefined,
        coverageAreas: Array.isArray(body.coverageAreas)
          ? body.coverageAreas
          : undefined,
      });
      res.json(updated);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to save AI Trainer instructions',
      });
    }
  });

  app.post('/api/trainer/test-reply', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const queryText = String(req.body?.queryText || '').trim();
      if (!queryText) {
        res.status(400).json({ error: 'Enter a test customer message or question.' });
        return;
      }
      const customerHint =
        typeof req.body?.customerHint === 'string'
          ? req.body.customerHint.trim()
          : undefined;
      const result = await getTenantManager(req).testTrainedReply(
        queryText,
        customerHint
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed testing trained reply.',
      });
    }
  });

  app.get('/api/assistant/chat', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const messages = getTenantManager(req).getAssistantChatHistory();
      res.json({ messages });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to load AI assistant chat history',
      });
    }
  });

  app.post('/api/assistant/chat', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const message = String(req.body?.message || '').trim();
      if (!message) {
        res.status(400).json({ error: 'Please write an instruction first.' });
        return;
      }
      const result = await getTenantManager(req).runAssistantInstruction(message);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to process AI configuration instruction',
      });
    }
  });

  app.delete('/api/assistant/chat', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const messages = getTenantManager(req).clearAssistantChatHistory();
      res.json({ messages });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to clear AI assistant chat history',
      });
    }
  });

  app.post('/api/telegram/test', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const botToken =
        typeof req.body?.telegramBotToken === 'string'
          ? req.body.telegramBotToken
          : undefined;
      const chatId =
        typeof req.body?.telegramChatId === 'string'
          ? req.body.telegramChatId
          : undefined;
      await getTenantManager(req).testTelegramNotification(botToken, chatId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed to send Telegram test notification',
      });
    }
  });

  app.post('/api/quick-setup', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).applyQuickSetup(req.body ?? {});
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed saving quick setup.',
      });
    }
  });

  app.get('/api/network/netwatch', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const targets = getTenantManager(req).getNetwatchStatuses();
      res.json({ targets });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Failed loading NetWatch status.',
      });
    }
  });

  app.post('/api/network/netwatch/check', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const targets = await getTenantManager(req).runNetwatchCheck(true);
      res.json({ targets });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Failed probing POP/OLT NetWatch targets.',
      });
    }
  });

  app.get('/api/analytics/retention', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const data = getTenantManager(req).getRetentionAndExitAnalytics(
        getResellerZoneFilter(req)
      );
      res.json(data);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Failed loading retention analytics.',
      });
    }
  });

  app.post('/api/sip/register', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    const mgr = getTenantManager(req);
    await mgr.registerSip();
    res.json({ ok: true, status: mgr.getSnapshot() });
  });

  app.post('/api/sip/stop', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    const mgr = getTenantManager(req);
    await mgr.stopSip();
    res.json({ ok: true, status: mgr.getSnapshot() });
  });

  app.post('/api/incoming-calls', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      if (typeof req.body?.enabled !== 'boolean') {
        res.status(400).json({ error: 'Provide boolean field "enabled".' });
        return;
      }
      const config = getTenantManager(req).setReceiveIncomingCalls(req.body.enabled);
      res.json({
        ok: true,
        receiveIncomingCalls: config.receiveIncomingCalls,
        config,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed updating incoming call receiving state.',
      });
    }
  });

  app.post('/api/call/dial', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).dialManualNumber({
        phoneNumber: String(req.body?.phoneNumber || '').trim(),
        customerName:
          typeof req.body?.customerName === 'string'
            ? req.body.customerName
            : undefined,
        topic: typeof req.body?.topic === 'string' ? req.body.topic : undefined,
        bypassDnd: Boolean(req.body?.bypassDnd),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed dialing number.',
      });
    }
  });

  app.post('/api/call/hangup', requireAuth, (req: AuthenticatedRequest, res) => {
    getTenantManager(req).hangupActiveCall();
    res.json({ ok: true });
  });

  app.post('/api/call/transfer', requireAuth, (req: AuthenticatedRequest, res) => {
    const ext =
      typeof req.body?.extension === 'string' ? req.body.extension : undefined;
    const ok = getTenantManager(req).transferActiveCall(ext);
    if (!ok) {
      res.status(400).json({ error: 'No active call or invalid extension' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/call/whisper', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const instruction = String(req.body?.instruction || '').trim();
      getTenantManager(req).sendLiveWhisper(instruction);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed sending live whisper.',
      });
    }
  });

  app.delete('/api/history', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    getTenantManager(req).clearHistory();
    res.json({ ok: true });
  });

  // Per-Tenant Authenticated Call Recording Playback & Download (Range-enabled WAV streaming)
  app.get('/api/recordings/:recordingId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const uid = req.authUser?.uid;
      if (!uid) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const recordingId = assertValidRecordingId(String(req.params.recordingId || ''));
      const filePath = getRecordingFilePath(uid, recordingId);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Call recording not found.' });
        return;
      }

      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const isDownload = req.query.download === '1' || req.query.download === 'true';

      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      if (isDownload) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="call-${recordingId}.wav"`
        );
      }

      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
        const [rawStart, rawEnd] = rangeHeader.replace(/bytes=/i, '').split('-');
        const start = rawStart ? Number(rawStart) : 0;
        const end = rawEnd ? Math.min(Number(rawEnd), fileSize - 1) : fileSize - 1;
        if (
          !Number.isFinite(start) ||
          !Number.isFinite(end) ||
          start < 0 ||
          start > end ||
          start >= fileSize
        ) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        const chunkSize = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.setHeader('Content-Length', String(chunkSize));
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }

      res.setHeader('Content-Length', String(fileSize));
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Invalid recording request.',
      });
    }
  });

  // Per-Tenant Outbound Billing Reminder Campaign API
  app.get('/api/campaign', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).getCampaign());
  });

  app.post('/api/campaign/import', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const fileName = String(req.body?.fileName || '').trim();
      const fileBase64 = String(req.body?.fileBase64 || '').trim();
      const replaceExisting = Boolean(req.body?.replaceExisting ?? true);
      if (!fileName || !fileBase64) {
        res.status(400).json({ error: 'Missing spreadsheet file payload.' });
        return;
      }
      const cleanBase64 = fileBase64.includes(',')
        ? fileBase64.split(',').pop() || ''
        : fileBase64;
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
        res.status(400).json({
          error: 'Spreadsheet or PDF file must be between 1 byte and 10 MB.',
        });
        return;
      }
      const rawMaxDays = req.body?.maxRemainingDays;
      const maxRemainingDays =
        rawMaxDays !== null &&
        rawMaxDays !== undefined &&
        rawMaxDays !== '' &&
        Number.isFinite(Number(rawMaxDays))
          ? Math.max(-365, Math.min(365, Math.round(Number(rawMaxDays))))
          : null;
      const result = await getTenantManager(req).importCampaignFromFile({
        fileName,
        buffer,
        replaceExisting,
        maxRemainingDays,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed importing spreadsheet.',
      });
    }
  });

  app.post('/api/campaign/contact', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const campaign = getTenantManager(req).addManualCampaignContact({
        name: String(req.body?.name || ''),
        username: String(req.body?.username || ''),
        phoneNumber: String(req.body?.phoneNumber || ''),
        expiredDate: String(req.body?.expiredDate || ''),
        billAmount:
          typeof req.body?.billAmount === 'string'
            ? req.body.billAmount
            : undefined,
      });
      res.json(campaign);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed adding contact.',
      });
    }
  });

  app.post('/api/campaign/contact/:id/call-now', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const result = await getTenantManager(req).dialContactNow(id);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed dialing contact.',
      });
    }
  });

  app.post('/api/callback/schedule', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const campaign = getTenantManager(req).scheduleManualCallback({
        contactId:
          typeof req.body?.contactId === 'string' ? req.body.contactId : undefined,
        phoneNumber:
          typeof req.body?.phoneNumber === 'string'
            ? req.body.phoneNumber
            : undefined,
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        delayMinutes: Number(req.body?.delayMinutes || 15),
        note: typeof req.body?.note === 'string' ? req.body.note : undefined,
      });
      res.json(campaign);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed scheduling callback.',
      });
    }
  });

  app.delete('/api/campaign/contact/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      res.json(getTenantManager(req).deleteCampaignContact(id));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed deleting contact.',
      });
    }
  });

  app.delete('/api/campaign/contacts', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).clearCampaignContacts());
  });

  app.post('/api/campaign/settings', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const campaign = getTenantManager(req).updateCampaignSettings(req.body ?? {});
      res.json(campaign);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed updating campaign settings.',
      });
    }
  });

  app.post('/api/campaign/start', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(getTenantManager(req).startCampaign());
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed starting campaign.',
      });
    }
  });

  app.post('/api/campaign/pause', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).pauseCampaign());
  });

  app.post('/api/campaign/stop', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).stopCampaign());
  });

  app.post('/api/campaign/reset', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      res.json(getTenantManager(req).resetPendingCampaignContacts());
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed resetting campaign.',
      });
    }
  });

  app.post('/api/campaign/import-google-sheet', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const sheetUrl = String(req.body?.sheetUrl || '').trim();
      const replaceExisting = Boolean(req.body?.replaceExisting ?? true);
      const rawMaxDays = req.body?.maxRemainingDays;
      const maxRemainingDays =
        rawMaxDays !== null &&
        rawMaxDays !== undefined &&
        rawMaxDays !== '' &&
        Number.isFinite(Number(rawMaxDays))
          ? Math.max(-365, Math.min(365, Math.round(Number(rawMaxDays))))
          : null;
      const result = await getTenantManager(req).importCampaignFromGoogleSheet({
        sheetUrl,
        replaceExisting,
        maxRemainingDays,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed syncing Google Sheet.',
      });
    }
  });

  app.post('/api/campaign/import-left-customers', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const source = req.body?.source === 'paste' ? 'paste' : 'billing';
      const rawList =
        typeof req.body?.rawList === 'string' ? req.body.rawList : undefined;
      const replaceExisting = req.body?.replaceExisting !== false;
      const switchToReviewMode = req.body?.switchToReviewMode !== false;
      const autoStart = Boolean(req.body?.autoStart);
      const result = await getTenantManager(req).importLeftCustomersToCampaign({
        source,
        rawList,
        replaceExisting,
        switchToReviewMode,
        autoStart,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed loading left customers into campaign.',
      });
    }
  });

  app.post('/api/campaign/contact/:id/send-telegram-review', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const result = await getTenantManager(req).sendContactReviewToTelegram(id);
      if (!result.sent) {
        res.status(400).json({
          error: result.error || 'Failed sending review to Telegram.',
          contact: result.contact,
        });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed sending contact review to Telegram.',
      });
    }
  });

  app.post('/api/campaign/send-reviews-telegram', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).sendAllCompletedReviewsToTelegram();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed sending reviews to Telegram.',
      });
    }
  });

  app.get('/api/campaign/export', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const csv = getTenantManager(req).exportCampaignCsv();
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="campaign-report-${dateStr}.csv"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.send(csv);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed exporting CSV.',
      });
    }
  });

  // Area Outage / Maintenance Broadcast
  app.post('/api/outage', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const updated = getTenantManager(req).updateOutageNotice(req.body ?? {});
      res.json(updated);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed updating outage notice.',
      });
    }
  });

  app.post('/api/outage/broadcast-whatsapp', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).broadcastOutageWhatsApp();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed starting WhatsApp outage broadcast.',
      });
    }
  });

  // DND / Blacklist Management
  app.post('/api/dnd', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const phoneNumber = String(req.body?.phoneNumber || '').trim();
      const list = getTenantManager(req).addDndNumber(phoneNumber);
      res.json({ dndNumbers: list });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed adding DND number.',
      });
    }
  });

  app.delete('/api/dnd/:phone', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const phone = decodeURIComponent(String(req.params.phone || '').trim());
      const list = getTenantManager(req).removeDndNumber(phone);
      res.json({ dndNumbers: list });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed removing DND number.',
      });
    }
  });

  // Complaint & Lead Ticket Tracker + Auto Follow-Up Call
  app.get('/api/tickets', requireAuth, (req: AuthenticatedRequest, res) => {
    const all = getTenantManager(req).getTickets();
    if (req.authUser?.role === 'reseller' && req.authUser.assignedZone) {
      const z = req.authUser.assignedZone.trim().toLowerCase();
      res.json({
        tickets: all.filter(
          (t) =>
            (t.address || '').toLowerCase().includes(z) ||
            t.summary.toLowerCase().includes(z)
        ),
      });
      return;
    }
    res.json({ tickets: all });
  });

  app.patch('/api/tickets/:ticketId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const ticketId = String(req.params.ticketId || '').trim();
      const status = String(req.body?.status || '').trim();
      if (status !== 'open' && status !== 'in_progress' && status !== 'resolved') {
        res.status(400).json({ error: 'Invalid ticket status.' });
        return;
      }
      const mgr = getTenantManager(req);
      if (req.authUser?.role === 'reseller' && req.authUser.assignedZone) {
        const z = req.authUser.assignedZone.trim().toLowerCase();
        const allowed = mgr
          .getTickets()
          .some(
            (t) =>
              t.id === ticketId &&
              ((t.address || '').toLowerCase().includes(z) ||
                t.summary.toLowerCase().includes(z))
          );
        if (!allowed) {
          res.status(403).json({
            error: 'Ticket is outside your assigned reseller zone.',
          });
          return;
        }
      }
      const tickets = mgr.updateTicketStatus(ticketId, status as TicketStatus, {
        resolutionNote:
          typeof req.body?.resolutionNote === 'string'
            ? req.body.resolutionNote
            : undefined,
        resolutionPhotoDataUrl:
          typeof req.body?.resolutionPhotoDataUrl === 'string'
            ? req.body.resolutionPhotoDataUrl
            : undefined,
        resolvedBy: req.authUser?.displayName || req.authUser?.username,
      });
      res.json({ tickets });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed updating ticket.',
      });
    }
  });

  app.post('/api/tickets/:ticketId/followup', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const ticketId = String(req.params.ticketId || '').trim();
      const result = await getTenantManager(req).dialTicketFollowUp(ticketId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed starting follow-up call.',
      });
    }
  });

  app.post('/api/tickets/:ticketId/csat', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const ticketId = String(req.params.ticketId || '').trim();
      const result = await getTenantManager(req).sendTicketCsatNow(ticketId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed sending CSAT survey.',
      });
    }
  });

  // Field Technician Cable / ONU / Material Stock Inventory
  app.get('/api/inventory', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ inventory: getTenantManager(req).getInventory() });
  });

  app.post('/api/inventory', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const inventory = getTenantManager(req).upsertInventoryItem({
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        name: String(req.body?.name || ''),
        unit: String(req.body?.unit || 'pcs'),
        quantity: Number(req.body?.quantity ?? 0),
        minAlert:
          req.body?.minAlert !== undefined && Number.isFinite(Number(req.body.minAlert))
            ? Number(req.body.minAlert)
            : undefined,
      });
      res.json({ inventory });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed saving inventory item.',
      });
    }
  });

  app.patch('/api/inventory/:itemId/adjust', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const itemId = String(req.params.itemId || '').trim();
      const delta = Number(req.body?.delta ?? 0);
      const inventory = getTenantManager(req).adjustInventoryItem(itemId, delta);
      res.json({ inventory });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed adjusting stock.',
      });
    }
  });

  app.delete('/api/inventory/:itemId', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const itemId = String(req.params.itemId || '').trim();
      const inventory = getTenantManager(req).deleteInventoryItem(itemId);
      res.json({ inventory });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed deleting inventory item.',
      });
    }
  });

  // Daily Telegram Summary Report
  app.post('/api/telegram/daily-summary', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).sendDailyTelegramSummaryNow();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed sending daily Telegram summary.',
      });
    }
  });

  // Recording Storage, Auto-Cleanup & ZIP Backup
  app.get('/api/recordings-storage', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).getRecordingStorageInfo());
  });

  app.post('/api/recordings-cleanup', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const rawDays = req.body?.days;
      const days =
        rawDays !== undefined && Number.isFinite(Number(rawDays))
          ? Number(rawDays)
          : undefined;
      res.json(getTenantManager(req).cleanupOldRecordingsNow(days));
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed cleaning recordings.',
      });
    }
  });

  app.get('/api/recordings-backup.zip', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const zipBuf = getTenantManager(req).exportRecordingsZip();
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="call-recordings-${dateStr}.zip"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed packaging recordings backup.',
      });
    }
  });

  // Universal ISP Billing Panel Connector (SmartISP / RadiusManager / ISP Digital / Custom)
  app.post('/api/smartisp/config', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const updated = getTenantManager(req).updateSmartIspConfig(req.body ?? {});
      res.json(updated);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed saving ISP billing panel settings.',
      });
    }
  });

  app.post('/api/smartisp/test', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).testSmartIspPanel(
        req.body && Object.keys(req.body).length > 0 ? req.body : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed connecting to ISP billing panel.',
      });
    }
  });

  app.post('/api/smartisp/sync', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body ?? {};
      const result = await getTenantManager(req).syncSmartIspPanel({
        overridePatch:
          body.config && typeof body.config === 'object'
            ? body.config
            : undefined,
        loadIntoCampaign: Boolean(body.loadIntoCampaign),
        maxRemainingDays:
          body.maxRemainingDays !== undefined &&
          body.maxRemainingDays !== null &&
          body.maxRemainingDays !== ''
            ? Number(body.maxRemainingDays)
            : null,
        replaceExisting: body.replaceExisting !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed syncing customers from ISP billing panel.',
      });
    }
  });

  app.post('/api/smartisp/lookup', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const query = String(req.body?.query || '').trim();
      const allowLive = Boolean(req.body?.allowLiveRefresh);
      const result = await getTenantManager(req).lookupSmartIspCustomer(
        query,
        allowLive,
        allowLive
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed looking up customer in ISP billing panel.',
      });
    }
  });

  app.get('/api/smartisp/customers', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const query = String(req.query?.q || '').trim();
      const limit = Number(req.query?.limit) || 50;
      const preview = getTenantManager(req).getSmartIspCustomersPreview(
        query,
        limit
      );
      if (req.authUser?.role === 'reseller' && req.authUser.assignedZone) {
        const z = req.authUser.assignedZone.trim().toLowerCase();
        const filtered = preview.customers.filter((c) =>
          (c.zone || '').toLowerCase().includes(z)
        );
        res.json({
          ...preview,
          totalCount: filtered.length,
          expiredCount: filtered.filter((c) => c.status === 'expired').length,
          customers: filtered,
        });
        return;
      }
      res.json(preview);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed loading synced ISP customers.',
      });
    }
  });

  // Customer WhatsApp & SMS Messaging (Zero-Paid-API + Webhook/Gateway)
  app.get('/api/messages', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ messages: getTenantManager(req).getMessages() });
  });

  app.post('/api/messages/send', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const channel = req.body?.channel === 'sms' ? 'sms' : 'whatsapp';
      const templateKind =
        req.body?.templateKind === 'ticket' ? 'ticket' : 'payment';
      const entry = await getTenantManager(req).sendCustomerMessage({
        channel,
        phoneNumber: String(req.body?.phoneNumber || '').trim(),
        customerName:
          typeof req.body?.customerName === 'string'
            ? req.body.customerName
            : undefined,
        username:
          typeof req.body?.username === 'string' ? req.body.username : undefined,
        text: typeof req.body?.text === 'string' ? req.body.text : undefined,
        templateKind,
        templateCtx:
          req.body?.templateCtx && typeof req.body.templateCtx === 'object'
            ? req.body.templateCtx
            : undefined,
        callId:
          typeof req.body?.callId === 'string' ? req.body.callId : undefined,
      });
      res.json(entry);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed sending customer message.',
      });
    }
  });

  app.post('/api/messages/test', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const channel = req.body?.channel === 'sms' ? 'sms' : 'whatsapp';
      const phoneNumber = String(req.body?.phoneNumber || '').trim();
      const entry = await getTenantManager(req).testMessagingGateway(
        channel,
        phoneNumber
      );
      res.json(entry);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed testing messaging gateway.',
      });
    }
  });

  app.post('/api/messaging/run-funnel', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).runSmartReminderFunnel(
        true,
        resolveRequestOrigin(req)
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed running smart reminder funnel.',
      });
    }
  });

  app.delete('/api/messages', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    res.json({ messages: getTenantManager(req).clearMessages() });
  });

  // Targeted Broadcast Campaign (WhatsApp / Messenger / SMS with Anti-Ban Delay)
  app.get('/api/broadcast/status', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).getBroadcastState());
  });

  app.post('/api/broadcast/start', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).startBroadcastCampaign({
        channel: req.body?.channel,
        audience: req.body?.audience,
        zone: typeof req.body?.zone === 'string' ? req.body.zone : undefined,
        template: String(req.body?.template || ''),
        delaySec:
          req.body?.delaySec !== undefined ? Number(req.body.delaySec) : 6,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed starting broadcast campaign.',
      });
    }
  });

  app.post('/api/broadcast/stop', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).stopBroadcastCampaign());
  });

  // Built-in WhatsApp Web QR Login Session (No external API required)
  app.get('/api/whatsapp/status', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).getWhatsAppStatus());
  });

  app.post('/api/whatsapp/connect', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const snap = await getTenantManager(req).connectWhatsAppQr(
        Boolean(req.body?.fresh)
      );
      res.json(snap);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed starting WhatsApp QR login.',
      });
    }
  });

  app.post('/api/whatsapp/disconnect', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const snap = await getTenantManager(req).disconnectWhatsAppQr();
      res.json(snap);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed disconnecting WhatsApp session.',
      });
    }
  });

  // Live ONU / PPPoE Status Check (Billing Software + Optional MikroTik RouterOS REST)
  app.post('/api/mikrotik/test', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).testMikrotikRouter(
        req.body && Object.keys(req.body).length > 0 ? req.body : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed connecting to MikroTik RouterOS REST API.',
      });
    }
  });

  app.post('/api/olt/test', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const override =
        req.body && typeof req.body === 'object'
          ? (req.body.olt && typeof req.body.olt === 'object' ? req.body.olt : req.body)
          : undefined;
      const sampleQuery =
        typeof req.body?.sampleQuery === 'string' ? req.body.sampleQuery : undefined;
      const result = await getTenantManager(req).testOltConfig(override, sampleQuery);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed probing OLT SNMP/HTTP API.',
      });
    }
  });

  app.post('/api/mikrotik/check', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const query = String(req.body?.query || req.body?.username || '').trim();
      const result = await getTenantManager(req).checkCustomerLineStatus(
        query,
        true
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed checking ONU/PPPoE line status.',
      });
    }
  });

  app.get('/api/mikrotik/profiles', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const profiles = await getTenantManager(req).getMikrotikProfiles(routerId);
      res.json({ profiles });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed loading MikroTik PPPoE profiles.',
      });
    }
  });

  app.post('/api/mikrotik/control', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const rawAction = String(req.body?.action || '').trim();
      if (
        rawAction !== 'kick' &&
        rawAction !== 'clear_mac' &&
        rawAction !== 'enable' &&
        rawAction !== 'disable' &&
        rawAction !== 'change_profile'
      ) {
        res.status(400).json({ error: 'Invalid MikroTik control action.' });
        return;
      }
      const result = await getTenantManager(req).executeMikrotikControl({
        routerId:
          typeof req.body?.routerId === 'string' ? req.body.routerId.trim() : undefined,
        action: rawAction,
        username: String(req.body?.username || '').trim(),
        profile:
          typeof req.body?.profile === 'string'
            ? req.body.profile.trim()
            : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'MikroTik control command failed.',
      });
    }
  });

  app.get('/api/mikrotik/routers', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const routers = getTenantManager(req).listMikrotikRouters();
      res.json({ routers });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed loading POP routers.',
      });
    }
  });

  app.post('/api/mikrotik/routers', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body ?? {};
      const routers = getTenantManager(req).upsertMikrotikRouter({
        id: typeof b.id === 'string' ? b.id : undefined,
        name: String(b.name || '').trim(),
        zone: typeof b.zone === 'string' ? b.zone : 'General',
        enabled: typeof b.enabled === 'boolean' ? b.enabled : true,
        host: String(b.host || '').trim(),
        username: String(b.username || '').trim(),
        password: typeof b.password === 'string' ? b.password : undefined,
        verifyTls: Boolean(b.verifyTls),
        notes: typeof b.notes === 'string' ? b.notes : undefined,
      });
      res.json({ routers });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed saving POP router.',
      });
    }
  });

  app.delete('/api/mikrotik/routers/:id', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const routers = getTenantManager(req).deleteMikrotikRouter(id);
      res.json({ routers });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed deleting POP router.',
      });
    }
  });

  app.get('/api/mikrotik/secrets', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const result = await getTenantManager(req).listMikrotikPppoeSecrets(routerId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed loading MikroTik PPPoE secrets.',
      });
    }
  });

  app.post('/api/mikrotik/secrets', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body ?? {};
      const result = await getTenantManager(req).saveMikrotikPppoeSecretDirect({
        routerId: typeof b.routerId === 'string' ? b.routerId.trim() : undefined,
        username: String(b.username || '').trim(),
        previousUsername:
          typeof b.previousUsername === 'string' ? b.previousUsername.trim() : undefined,
        password: typeof b.password === 'string' ? b.password : undefined,
        profile: typeof b.profile === 'string' ? b.profile.trim() : undefined,
        service: typeof b.service === 'string' ? b.service.trim() : undefined,
        disabled: typeof b.disabled === 'boolean' ? b.disabled : undefined,
        comment: typeof b.comment === 'string' ? b.comment : undefined,
        callerId: typeof b.callerId === 'string' ? b.callerId : undefined,
        remoteAddress: typeof b.remoteAddress === 'string' ? b.remoteAddress : undefined,
        syncToBilling: b.syncToBilling !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed saving MikroTik PPPoE secret.',
      });
    }
  });

  app.patch('/api/mikrotik/secrets/:username', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const targetUsername = decodeURIComponent(String(req.params.username || '').trim());
      const b = req.body ?? {};
      const result = await getTenantManager(req).saveMikrotikPppoeSecretDirect({
        routerId: typeof b.routerId === 'string' ? b.routerId.trim() : undefined,
        username: String(b.username || targetUsername).trim(),
        previousUsername: targetUsername,
        password: typeof b.password === 'string' ? b.password : undefined,
        profile: typeof b.profile === 'string' ? b.profile.trim() : undefined,
        service: typeof b.service === 'string' ? b.service.trim() : undefined,
        disabled: typeof b.disabled === 'boolean' ? b.disabled : undefined,
        comment: typeof b.comment === 'string' ? b.comment : undefined,
        callerId: typeof b.callerId === 'string' ? b.callerId : undefined,
        remoteAddress: typeof b.remoteAddress === 'string' ? b.remoteAddress : undefined,
        syncToBilling: b.syncToBilling !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed updating MikroTik PPPoE secret.',
      });
    }
  });

  app.delete('/api/mikrotik/secrets/:username', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const targetUsername = decodeURIComponent(String(req.params.username || '').trim());
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const result = await getTenantManager(req).deleteMikrotikPppoeSecretDirect(
        targetUsername,
        routerId
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed deleting MikroTik PPPoE secret.',
      });
    }
  });

  app.post('/api/mikrotik/auto-import', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).runMikrotikAutoImport({
        routerId:
          typeof req.body?.routerId === 'string' ? req.body.routerId.trim() : undefined,
        defaultPackageId:
          typeof req.body?.defaultPackageId === 'string'
            ? req.body.defaultPackageId
            : undefined,
        updateExisting:
          typeof req.body?.updateExisting === 'boolean'
            ? req.body.updateExisting
            : undefined,
        importProfilesAsPackages:
          typeof req.body?.importProfilesAsPackages === 'boolean'
            ? req.body.importProfilesAsPackages
            : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed auto-importing from MikroTik.',
      });
    }
  });

  app.get('/api/mikrotik/health', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const health = await getTenantManager(req).getMikrotikRouterHealth(routerId);
      res.json(health);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed loading MikroTik router health.',
      });
    }
  });

  app.post('/api/mikrotik/profiles', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body ?? {};
      const result = await getTenantManager(req).saveMikrotikProfileDirect({
        routerId: typeof b.routerId === 'string' ? b.routerId.trim() : undefined,
        name: String(b.name || '').trim(),
        previousName:
          typeof b.previousName === 'string' ? b.previousName.trim() : undefined,
        rateLimit: typeof b.rateLimit === 'string' ? b.rateLimit.trim() : undefined,
        localAddress:
          typeof b.localAddress === 'string' ? b.localAddress.trim() : undefined,
        remoteAddress:
          typeof b.remoteAddress === 'string' ? b.remoteAddress.trim() : undefined,
        onlyOne:
          b.onlyOne === 'yes' || b.onlyOne === 'no' || b.onlyOne === 'default'
            ? b.onlyOne
            : undefined,
        comment: typeof b.comment === 'string' ? b.comment : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed saving MikroTik PPP profile.',
      });
    }
  });

  app.delete('/api/mikrotik/profiles/:name', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const targetName = decodeURIComponent(String(req.params.name || '').trim());
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const result = await getTenantManager(req).deleteMikrotikProfileDirect(
        targetName,
        routerId
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed deleting MikroTik PPP profile.',
      });
    }
  });

  app.get('/api/mikrotik/queues', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const queues = await getTenantManager(req).listMikrotikSimpleQueues(routerId);
      res.json({ queues });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed loading MikroTik Simple Queues.',
      });
    }
  });

  app.post('/api/mikrotik/queues', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const b = req.body ?? {};
      const result = await getTenantManager(req).saveMikrotikSimpleQueueDirect({
        routerId: typeof b.routerId === 'string' ? b.routerId.trim() : undefined,
        id: typeof b.id === 'string' ? b.id : undefined,
        name: String(b.name || '').trim(),
        previousName:
          typeof b.previousName === 'string' ? b.previousName.trim() : undefined,
        target: String(b.target || '').trim(),
        maxLimit: String(b.maxLimit || '').trim(),
        burstLimit: typeof b.burstLimit === 'string' ? b.burstLimit : undefined,
        disabled: typeof b.disabled === 'boolean' ? b.disabled : undefined,
        comment: typeof b.comment === 'string' ? b.comment : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed saving MikroTik Simple Queue.',
      });
    }
  });

  app.delete('/api/mikrotik/queues/:idOrName', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const idOrName = decodeURIComponent(String(req.params.idOrName || '').trim());
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const result = await getTenantManager(req).deleteMikrotikSimpleQueueDirect(
        idOrName,
        routerId
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed deleting MikroTik Simple Queue.',
      });
    }
  });

  app.post('/api/mikrotik/traffic', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const username = String(req.body?.username || '').trim();
      const routerId =
        typeof req.body?.routerId === 'string' ? req.body.routerId.trim() : undefined;
      const resellerZone = getResellerZoneFilter(req);
      if (resellerZone) {
        const sub = getTenantManager(req)
          .getBillingEngine()
          .findSubscriberByHint(username);
        if (!sub || (sub.zone || '').toLowerCase() !== resellerZone.toLowerCase()) {
          res.status(403).json({
            error: 'Forbidden: subscriber is outside your reseller zone.',
          });
          return;
        }
      }
      const sample = await getTenantManager(req).monitorMikrotikPppoeTrafficLive(
        username,
        routerId
      );
      res.json(sample);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed monitoring live PPPoE bandwidth.',
      });
    }
  });

  app.get('/api/mikrotik/logs', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const limit = Number(req.query?.limit || 60);
      const routerId =
        typeof req.query?.routerId === 'string' ? req.query.routerId.trim() : undefined;
      const logs = await getTenantManager(req).getMikrotikLogs(limit, routerId);
      res.json({ logs });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed fetching MikroTik logs.',
      });
    }
  });

  // POP / OLT Outage Auto-Detector
  app.post('/api/outage/scan-now', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).runPopOutageDetector(false);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed scanning POP zones for outages.',
      });
    }
  });

  // Live WhatsApp Inbox & Human Takeover
  app.get('/api/whatsapp/inbox', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ threads: getTenantManager(req).getWhatsAppInbox() });
  });

  app.post('/api/whatsapp/inbox/:threadId/reply', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const threadId = decodeURIComponent(String(req.params.threadId || '').trim());
      const text = String(req.body?.text || '').trim();
      const result = await getTenantManager(req).replyToWhatsAppInbox(threadId, text);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed sending WhatsApp reply.',
      });
    }
  });

  app.post('/api/whatsapp/inbox/:threadId/ai-pause', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const threadId = decodeURIComponent(String(req.params.threadId || '').trim());
      const paused = Boolean(req.body?.paused);
      const threads = getTenantManager(req).setWhatsAppThreadAiPaused(threadId, paused);
      res.json({ threads });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed updating AI pause state.',
      });
    }
  });

  app.post('/api/whatsapp/inbox/:threadId/read', requireAuth, (req: AuthenticatedRequest, res) => {
    const threadId = decodeURIComponent(String(req.params.threadId || '').trim());
    const threads = getTenantManager(req).markWhatsAppThreadRead(threadId);
    res.json({ threads });
  });

  // bKash / Nagad Auto Payment Verify & MikroTik Auto-Reconnect
  app.get('/api/payments', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json(getTenantManager(req).getPaymentsState());
  });

  app.post('/api/payments/sms-ingest', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const rawText = String(req.body?.rawText || req.body?.message || req.body?.text || '').trim();
      const senderHeader =
        typeof req.body?.sender === 'string'
          ? req.body.sender
          : typeof req.body?.from === 'string'
            ? req.body.from
            : undefined;
      const result = await getTenantManager(req).ingestPaymentSms({
        rawText,
        senderHeader,
      });
      res.json({
        ...result,
        ...getTenantManager(req).getPaymentsState(),
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed parsing payment SMS.',
      });
    }
  });

  app.post('/api/payments/manual', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).submitCustomerPayment({
        trxId: String(req.body?.trxId || '').trim(),
        provider:
          typeof req.body?.provider === 'string' ? req.body.provider : undefined,
        amount:
          req.body?.amount !== undefined && Number.isFinite(Number(req.body.amount))
            ? Number(req.body.amount)
            : undefined,
        customerName:
          typeof req.body?.customerName === 'string'
            ? req.body.customerName
            : undefined,
        username:
          typeof req.body?.username === 'string' ? req.body.username : undefined,
        customerPhone:
          typeof req.body?.customerPhone === 'string'
            ? req.body.customerPhone
            : undefined,
        source: 'manual',
      });
      res.json({
        ...result,
        ...getTenantManager(req).getPaymentsState(),
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed submitting TrxID payment.',
      });
    }
  });

  app.post('/api/payments/:id/verify-reconnect', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const username =
        typeof req.body?.username === 'string' ? req.body.username.trim() : undefined;
      const result = await getTenantManager(req).verifyAndReconnectPayment(
        id,
        username
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed verifying/reconnecting payment.',
      });
    }
  });

  app.post('/api/payments/:id/reject', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      res.json(getTenantManager(req).rejectPayment(id));
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed rejecting payment.',
      });
    }
  });

  app.get('/api/payments/:id/receipt.pdf', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const { filename, buffer } = getTenantManager(req).getPaymentReceiptPdf(id);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error:
          err instanceof Error ? err.message : 'Failed generating receipt PDF.',
      });
    }
  });

  const resolveRequestOrigin = (req: Request): string => {
    if (externalOrigin) return externalOrigin;
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000')
      .split(',')[0]
      .trim();
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
      .split(',')[0]
      .trim();
    return `${rawProto === 'https' ? 'https' : 'http'}://${rawHost}`;
  };

  // Payment Gateway API Integration (bKash Tokenized, SSLCommerz, UddoktaPay, aamarPay, Custom API)
  app.get('/api/payment-gateway/config', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({
      gateway: getTenantManager(req).getPublicPaymentGatewayConfig(),
    });
  });

  app.post('/api/payment-gateway/config', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const gateway = getTenantManager(req).updatePaymentGatewayConfig(req.body ?? {});
      res.json({ gateway });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed saving payment gateway settings.',
      });
    }
  });

  app.post('/api/payment-gateway/test', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const override =
        req.body && Object.keys(req.body).length > 0 ? req.body : undefined;
      const result = await getTenantManager(req).testPaymentGateway(override);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Payment gateway test failed.',
      });
    }
  });

  app.get('/api/payment-gateway/sessions', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    res.json({ sessions: getTenantManager(req).listGatewaySessions() });
  });

  app.post('/api/payment-gateway/checkout', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const mgr = getTenantManager(req);
      const engine = mgr.getBillingEngine();
      const invoiceId =
        typeof req.body?.invoiceId === 'string' ? req.body.invoiceId.trim() : undefined;
      const subscriberId =
        typeof req.body?.subscriberId === 'string'
          ? req.body.subscriberId.trim()
          : undefined;
      if (invoiceId) {
        const inv = engine.getInvoiceById(invoiceId);
        if (inv) assertSubscriberInResellerZone(req, inv.zone);
      } else if (subscriberId) {
        const sub = engine.getSubscriberById(subscriberId);
        if (sub) assertSubscriberInResellerZone(req, sub.zone);
      }
      const result = await mgr.createPaymentGatewayCheckout({
        origin: resolveRequestOrigin(req),
        invoiceId,
        subscriberId,
        username: typeof req.body?.username === 'string' ? req.body.username : undefined,
        customerName:
          typeof req.body?.customerName === 'string' ? req.body.customerName : undefined,
        customerPhone:
          typeof req.body?.customerPhone === 'string' ? req.body.customerPhone : undefined,
        amount:
          req.body?.amount !== undefined && Number.isFinite(Number(req.body.amount))
            ? Number(req.body.amount)
            : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed initiating payment gateway checkout.',
      });
    }
  });

  app.post('/api/payment-gateway/verify/:sessionId', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const sessionId = String(req.params.sessionId || '').trim();
      const result = await getTenantManager(req).verifyGatewaySessionManually(sessionId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed verifying payment session.',
      });
    }
  });

  // ==========================================
  // Standalone ISP Billing Software APIs
  // ==========================================
  const getResellerZoneFilter = (req: AuthenticatedRequest): string | undefined =>
    req.authUser?.role === 'reseller' && req.authUser.assignedZone
      ? req.authUser.assignedZone.trim()
      : undefined;

  const assertSubscriberInResellerZone = (
    req: AuthenticatedRequest,
    zoneValue?: string
  ) => {
    const rz = getResellerZoneFilter(req);
    if (rz && !(zoneValue || '').toLowerCase().includes(rz.toLowerCase())) {
      throw new Error(`Access denied: subscriber is outside your assigned zone (${rz}).`);
    }
  };

  app.get('/api/billing/overview', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      res.json(engine.getOverview(getResellerZoneFilter(req)));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed loading billing overview.',
      });
    }
  });

  app.post('/api/billing/settings', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const settings = engine.updateSettings(req.body ?? {});
      res.json({ settings });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed saving billing settings.',
      });
    }
  });

  app.get('/api/billing/packages', requireAuth, (req: AuthenticatedRequest, res) => {
    const engine = getTenantManager(req).getBillingEngine();
    res.json({ packages: engine.listPackages() });
  });

  app.post('/api/billing/packages', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const packages = engine.upsertPackage(req.body ?? {});
      res.json({ packages });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed saving package.',
      });
    }
  });

  app.delete('/api/billing/packages/:id', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const packages = engine.deletePackage(String(req.params.id || '').trim());
      res.json({ packages });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed deleting package.',
      });
    }
  });

  app.get('/api/billing/subscribers', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const subscribers = engine.listSubscribers({
        q: typeof req.query?.q === 'string' ? req.query.q : undefined,
        status: typeof req.query?.status === 'string' ? req.query.status : undefined,
        zone: typeof req.query?.zone === 'string' ? req.query.zone : undefined,
        packageId:
          typeof req.query?.packageId === 'string' ? req.query.packageId : undefined,
        resellerZone: getResellerZoneFilter(req),
      });
      res.json({ subscribers });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed loading subscribers.',
      });
    }
  });

  app.post('/api/billing/subscribers', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const body = { ...(req.body ?? {}) };
      const rz = getResellerZoneFilter(req);
      if (rz) {
        body.zone = rz;
        body.assignedResellerUid = req.authUser!.uid;
        body.assignedResellerName =
          req.authUser!.displayName || req.authUser!.username;
      }
      const actor = req.authUser?.displayName || req.authUser?.username || 'Admin';
      const result = await engine.upsertSubscriber(body, actor);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed saving subscriber.',
      });
    }
  });

  app.patch('/api/billing/subscribers/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const id = String(req.params.id || '').trim();
      const existing = engine.getSubscriberById(id);
      if (!existing) {
        res.status(404).json({ error: 'Subscriber not found.' });
        return;
      }
      assertSubscriberInResellerZone(req, existing.zone);
      const actor = req.authUser?.displayName || req.authUser?.username || 'Admin';
      const result = await engine.upsertSubscriber(
        { ...(req.body ?? {}), id },
        actor
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed updating subscriber.',
      });
    }
  });

  app.delete('/api/billing/subscribers/:id', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const id = String(req.params.id || '').trim();
      const removeMikrotik = req.query?.mikrotik === '1';
      const result = await engine.deleteSubscriber(id, removeMikrotik);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed deleting subscriber.',
      });
    }
  });

  app.post('/api/billing/subscribers/:id/status', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const id = String(req.params.id || '').trim();
      const existing = engine.getSubscriberById(id);
      if (!existing) {
        res.status(404).json({ error: 'Subscriber not found.' });
        return;
      }
      assertSubscriberInResellerZone(req, existing.zone);
      const status = String(req.body?.status || '').trim();
      if (status !== 'active' && status !== 'suspended' && status !== 'left') {
        res.status(400).json({ error: 'Invalid target subscriber status.' });
        return;
      }
      const result = await engine.toggleSubscriberStatus(
        id,
        status,
        req.body?.syncMikrotik !== false
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed updating subscriber status.',
      });
    }
  });

  app.post('/api/billing/subscribers/:id/renew', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const id = String(req.params.id || '').trim();
      const existing = engine.getSubscriberById(id);
      if (!existing) {
        res.status(404).json({ error: 'Subscriber not found.' });
        return;
      }
      assertSubscriberInResellerZone(req, existing.zone);
      const isReseller = req.authUser?.role === 'reseller';
      const collectorName =
        req.authUser?.displayName || req.authUser?.username || 'Billing Desk';
      const result = await engine.renewSubscriber(id, {
        months: req.body?.months !== undefined ? Number(req.body.months) : 1,
        amountPaid:
          req.body?.amountPaid !== undefined ? Number(req.body.amountPaid) : undefined,
        method:
          typeof req.body?.method === 'string'
            ? (req.body.method as never)
            : isReseller
              ? 'reseller_wallet'
              : 'cash',
        collectorName,
        resellerUid: isReseller ? req.authUser!.uid : undefined,
        trxId: typeof req.body?.trxId === 'string' ? req.body.trxId : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed renewing subscriber.',
      });
    }
  });

  app.post('/api/billing/subscribers/:id/diagnose', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const result = await getTenantManager(req).diagnoseSubscriberFiber(
        id,
        getResellerZoneFilter(req)
      );
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Fiber diagnosis failed.';
      res.status(/forbidden/i.test(msg) ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/billing/subscribers/:id/mikrotik-sync', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const id = String(req.params.id || '').trim();
      const existing = engine.getSubscriberById(id);
      if (!existing) {
        res.status(404).json({ error: 'Subscriber not found.' });
        return;
      }
      assertSubscriberInResellerZone(req, existing.zone);
      const message = await engine.syncSubscriberToMikrotik(id);
      res.json({ ok: true, message });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'MikroTik secret sync failed.',
      });
    }
  });

  app.post('/api/billing/mikrotik/refresh-sessions', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const routerId =
        typeof req.body?.routerId === 'string' ? req.body.routerId.trim() : undefined;
      const result = await engine.refreshMikrotikSessions(routerId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed reading MikroTik active sessions.',
      });
    }
  });

  app.post('/api/billing/subscribers/import-mikrotik', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).runMikrotikAutoImport({
        routerId:
          typeof req.body?.routerId === 'string' ? req.body.routerId.trim() : undefined,
        defaultPackageId:
          typeof req.body?.defaultPackageId === 'string'
            ? req.body.defaultPackageId
            : undefined,
        updateExisting:
          typeof req.body?.updateExisting === 'boolean'
            ? req.body.updateExisting
            : undefined,
        importProfilesAsPackages:
          typeof req.body?.importProfilesAsPackages === 'boolean'
            ? req.body.importProfilesAsPackages
            : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed importing MikroTik secrets.',
      });
    }
  });

  app.get('/api/billing/collector-links', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const links = getTenantManager(req).getCollectorPortalLinks();
      res.json({ links });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed generating collector links.',
      });
    }
  });

  app.post('/api/billing/subscribers/import-smartisp', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const result = engine.importFromSmartIspDirectory();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed importing SmartISP customers.',
      });
    }
  });

  app.post('/api/billing/subscribers/import-csv', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const rz = getResellerZoneFilter(req);
      const result = await engine.importSubscribersFromCsv({
        csvText: String(req.body?.csvText || ''),
        defaultPackageId:
          typeof req.body?.defaultPackageId === 'string'
            ? req.body.defaultPackageId.trim()
            : undefined,
        updateExisting: Boolean(req.body?.updateExisting),
        importMissingPackages: req.body?.importMissingPackages !== false,
        syncMikrotik: !rz && Boolean(req.body?.syncMikrotik),
        zoneOverride: rz || (typeof req.body?.zoneOverride === 'string' ? req.body.zoneOverride.trim() : undefined),
        routerId:
          typeof req.body?.routerId === 'string' && req.body.routerId !== 'primary'
            ? req.body.routerId.trim()
            : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed importing CSV subscribers.',
      });
    }
  });

  app.post('/api/billing/subscribers/bulk-action', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const ids = Array.isArray(req.body?.ids)
        ? req.body.ids.map((x: unknown) => String(x || ''))
        : [];
      const action = String(req.body?.action || '').trim();
      if (
        action !== 'suspend' &&
        action !== 'activate' &&
        action !== 'sync_mikrotik' &&
        action !== 'change_package' &&
        action !== 'assign_router'
      ) {
        res.status(400).json({ error: 'Invalid bulk action.' });
        return;
      }
      const result = await engine.bulkActionSubscribers(
        {
          ids,
          action,
          packageId:
            typeof req.body?.packageId === 'string' ? req.body.packageId.trim() : undefined,
          routerId:
            typeof req.body?.routerId === 'string' ? req.body.routerId.trim() : undefined,
        },
        getResellerZoneFilter(req)
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Bulk subscriber action failed.',
      });
    }
  });

  app.post('/api/billing/run-cycle-now', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).runBillingCycleNow();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed running billing cycle.',
      });
    }
  });

  app.post('/api/billing/leads/:ticketId/convert', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const ticketId = String(req.params.ticketId || '').trim();
      if (!ticketId) {
        res.status(400).json({ error: 'Ticket ID is required.' });
        return;
      }
      const result = await getTenantManager(req).convertConnectionLeadToSubscriber(
        ticketId,
        {
          username:
            typeof req.body?.username === 'string' ? req.body.username : undefined,
          pppoePassword:
            typeof req.body?.pppoePassword === 'string'
              ? req.body.pppoePassword
              : undefined,
          packageId:
            typeof req.body?.packageId === 'string' ? req.body.packageId : undefined,
          zone: typeof req.body?.zone === 'string' ? req.body.zone : undefined,
          routerId:
            typeof req.body?.routerId === 'string' ? req.body.routerId : undefined,
          ipAddress:
            typeof req.body?.ipAddress === 'string' ? req.body.ipAddress : undefined,
          macAddress:
            typeof req.body?.macAddress === 'string' ? req.body.macAddress : undefined,
          onuSerial:
            typeof req.body?.onuSerial === 'string' ? req.body.onuSerial : undefined,
          oltPort:
            typeof req.body?.oltPort === 'string' ? req.body.oltPort : undefined,
          setupFee:
            req.body?.setupFee !== undefined && Number.isFinite(Number(req.body.setupFee))
              ? Number(req.body.setupFee)
              : undefined,
          actorName:
            req.authUser?.displayName || req.authUser?.username || 'Provisioning Desk',
          sendWelcome: req.body?.sendWelcome !== false,
          origin: resolveRequestOrigin(req),
        }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed converting lead to subscriber.',
      });
    }
  });

  app.post('/api/billing/subscribers/import-csv', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const rz = getResellerZoneFilter(req);
      const result = await engine.importSubscribersFromCsv({
        csvText: String(req.body?.csvText || ''),
        defaultPackageId:
          typeof req.body?.defaultPackageId === 'string'
            ? req.body.defaultPackageId.trim()
            : undefined,
        updateExisting: Boolean(req.body?.updateExisting),
        importMissingPackages: req.body?.importMissingPackages !== false,
        syncMikrotik: !rz && Boolean(req.body?.syncMikrotik),
        zoneOverride: rz || (typeof req.body?.zoneOverride === 'string' ? req.body.zoneOverride.trim() : undefined),
        routerId:
          typeof req.body?.routerId === 'string' && req.body.routerId !== 'primary'
            ? req.body.routerId.trim()
            : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed importing CSV subscribers.',
      });
    }
  });

  app.post('/api/billing/subscribers/bulk-action', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const ids = Array.isArray(req.body?.ids)
        ? req.body.ids.map((x: unknown) => String(x || ''))
        : [];
      const action = String(req.body?.action || '').trim();
      if (
        action !== 'suspend' &&
        action !== 'activate' &&
        action !== 'sync_mikrotik' &&
        action !== 'change_package' &&
        action !== 'assign_router'
      ) {
        res.status(400).json({ error: 'Invalid bulk action.' });
        return;
      }
      const result = await engine.bulkActionSubscribers(
        {
          ids,
          action,
          packageId:
            typeof req.body?.packageId === 'string' ? req.body.packageId.trim() : undefined,
          routerId:
            typeof req.body?.routerId === 'string' ? req.body.routerId.trim() : undefined,
        },
        getResellerZoneFilter(req)
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Bulk subscriber action failed.',
      });
    }
  });

  app.post('/api/billing/run-cycle-now', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const result = await getTenantManager(req).runBillingCycleNow();
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed running billing cycle.',
      });
    }
  });

  app.post('/api/billing/leads/:ticketId/convert', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const ticketId = String(req.params.ticketId || '').trim();
      if (!ticketId) {
        res.status(400).json({ error: 'Ticket ID is required.' });
        return;
      }
      const result = await getTenantManager(req).convertConnectionLeadToSubscriber(
        ticketId,
        {
          username:
            typeof req.body?.username === 'string' ? req.body.username : undefined,
          pppoePassword:
            typeof req.body?.pppoePassword === 'string'
              ? req.body.pppoePassword
              : undefined,
          packageId:
            typeof req.body?.packageId === 'string' ? req.body.packageId : undefined,
          zone: typeof req.body?.zone === 'string' ? req.body.zone : undefined,
          routerId:
            typeof req.body?.routerId === 'string' ? req.body.routerId : undefined,
          ipAddress:
            typeof req.body?.ipAddress === 'string' ? req.body.ipAddress : undefined,
          macAddress:
            typeof req.body?.macAddress === 'string' ? req.body.macAddress : undefined,
          onuSerial:
            typeof req.body?.onuSerial === 'string' ? req.body.onuSerial : undefined,
          oltPort:
            typeof req.body?.oltPort === 'string' ? req.body.oltPort : undefined,
          setupFee:
            req.body?.setupFee !== undefined && Number.isFinite(Number(req.body.setupFee))
              ? Number(req.body.setupFee)
              : undefined,
          actorName:
            req.authUser?.displayName || req.authUser?.username || 'Provisioning Desk',
          sendWelcome: req.body?.sendWelcome !== false,
          origin: resolveRequestOrigin(req),
        }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed converting lead to subscriber.',
      });
    }
  });

  app.get('/api/billing/subscribers/export.xlsx', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const buf = await engine.exportSubscribersWorkbook(getResellerZoneFilter(req));
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="isp-subscribers-${dateStr}.xlsx"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.send(buf);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed exporting subscribers Excel.',
      });
    }
  });

  app.get('/api/billing/invoices', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const invoices = engine.listInvoices({
        month: typeof req.query?.month === 'string' ? req.query.month : undefined,
        status: typeof req.query?.status === 'string' ? req.query.status : undefined,
        zone: typeof req.query?.zone === 'string' ? req.query.zone : undefined,
        q: typeof req.query?.q === 'string' ? req.query.q : undefined,
        resellerZone: getResellerZoneFilter(req),
      });
      res.json({ invoices });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed loading invoices.',
      });
    }
  });

  app.post('/api/billing/invoices/generate', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const result = await engine.generateMonthlyInvoices({
        billingMonth:
          typeof req.body?.billingMonth === 'string'
            ? req.body.billingMonth
            : undefined,
        sendNotifications: Boolean(req.body?.sendNotifications),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed generating monthly invoices.',
      });
    }
  });

  app.post('/api/billing/invoices/:id/collect', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const id = String(req.params.id || '').trim();
      const inv = engine.getInvoiceById(id);
      if (!inv) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      assertSubscriberInResellerZone(req, inv.zone);
      const isReseller = req.authUser?.role === 'reseller';
      const collectorName =
        req.authUser?.displayName || req.authUser?.username || 'Billing Desk';
      const result = await engine.collectInvoicePayment(id, {
        amount: Number(req.body?.amount ?? inv.balanceDue),
        method:
          typeof req.body?.method === 'string'
            ? (req.body.method as never)
            : isReseller
              ? 'reseller_wallet'
              : 'cash',
        collectorName,
        resellerUid: isReseller ? req.authUser!.uid : undefined,
        trxId: typeof req.body?.trxId === 'string' ? req.body.trxId : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed collecting invoice payment.',
      });
    }
  });

  app.post('/api/billing/invoices/:id/void', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const invoices = engine.voidInvoice(String(req.params.id || '').trim());
      res.json({ invoices });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed voiding invoice.',
      });
    }
  });

  app.post('/api/billing/invoices/remind-bulk', requireAuth, requireOwnerOrAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const result = await getTenantManager(req).sendBulkDueReminders({
        month: typeof req.body?.month === 'string' ? req.body.month : undefined,
        status:
          req.body?.status === 'unpaid' || req.body?.status === 'partial'
            ? req.body.status
            : 'all_due',
        zone: typeof req.body?.zone === 'string' ? req.body.zone : undefined,
        channel: req.body?.channel === 'sms' ? 'sms' : 'whatsapp',
        origin,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed sending due reminders.',
      });
    }
  });

  app.post('/api/billing/invoices/:id/remind', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const result = await getTenantManager(req).sendInvoicePaymentReminder({
        invoiceId: String(req.params.id || '').trim(),
        channel: req.body?.channel === 'sms' ? 'sms' : 'whatsapp',
        origin,
        resellerZone: getResellerZoneFilter(req),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed sending payment reminder.',
      });
    }
  });

  app.get('/api/billing/invoices/export.xlsx', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const month =
        typeof req.query?.month === 'string' ? req.query.month : undefined;
      const buf = await engine.exportCollectionWorkbook(
        month,
        getResellerZoneFilter(req)
      );
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="isp-collection-${month || dateStr}.xlsx"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.send(buf);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed exporting collection Excel.',
      });
    }
  });

  app.get('/api/billing/invoices/:id/invoice.pdf', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const mgr = getTenantManager(req);
      const inv = mgr.getBillingEngine().getInvoiceById(id);
      if (!inv) {
        res.status(404).json({ error: 'Invoice not found.' });
        return;
      }
      assertSubscriberInResellerZone(req, inv.zone);
      const { filename, buffer } = mgr.getBillingInvoicePdf(id);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Failed generating invoice PDF.',
      });
    }
  });

  app.get('/api/billing/ledger', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    const engine = getTenantManager(req).getBillingEngine();
    const month = typeof req.query?.month === 'string' ? req.query.month : undefined;
    res.json({ entries: engine.listLedger(month) });
  });

  app.post('/api/billing/ledger', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const entries = engine.addLedgerEntry({
        kind: req.body?.kind === 'income' ? 'income' : 'expense',
        category: String(req.body?.category || 'other'),
        title: String(req.body?.title || ''),
        amount: Number(req.body?.amount || 0),
        method: req.body?.method || 'cash',
        date: typeof req.body?.date === 'string' ? req.body.date : undefined,
        referenceNo:
          typeof req.body?.referenceNo === 'string' ? req.body.referenceNo : undefined,
        recordedBy:
          req.authUser?.displayName || req.authUser?.username || 'Admin',
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      res.json({ entries });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed saving ledger entry.',
      });
    }
  });

  app.delete('/api/billing/ledger/:id', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const entries = engine.deleteLedgerEntry(String(req.params.id || '').trim());
      res.json({ entries });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed deleting ledger entry.',
      });
    }
  });

  app.get('/api/billing/resellers/wallets', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const wallets = engine.listResellerWallets();
      const transactions = engine.listResellerTransactions(
        req.authUser?.role === 'reseller' ? req.authUser.uid : undefined
      );
      if (req.authUser?.role === 'reseller') {
        res.json({
          wallets: wallets.filter((w) => w.resellerUid === req.authUser!.uid),
          transactions,
        });
        return;
      }
      res.json({ wallets, transactions });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed loading reseller wallets.',
      });
    }
  });

  app.post('/api/billing/resellers/wallets/topup', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const result = engine.adjustResellerWallet({
        resellerUid: String(req.body?.resellerUid || '').trim(),
        type:
          req.body?.type === 'deduct' || req.body?.type === 'refund'
            ? req.body.type
            : 'topup',
        amount: Number(req.body?.amount || 0),
        description: String(req.body?.description || ''),
        performedBy:
          req.authUser?.displayName || req.authUser?.username || 'Admin',
      });
      res.json({
        ...result,
        transactions: engine.listResellerTransactions(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed adjusting reseller wallet.',
      });
    }
  });

  app.patch('/api/billing/resellers/wallets/config', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const wallets = engine.updateResellerWalletConfig({
        resellerUid: String(req.body?.resellerUid || '').trim(),
        creditLimit:
          req.body?.creditLimit !== undefined ? Number(req.body.creditLimit) : undefined,
        commissionPercent:
          req.body?.commissionPercent !== undefined
            ? Number(req.body.commissionPercent)
            : undefined,
        wholesaleMode: req.body?.wholesaleMode,
      });
      res.json({ wallets });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed updating reseller settings.',
      });
    }
  });

  app.get('/api/billing/btrc-report.xlsx', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const month =
        typeof req.query?.month === 'string' ? req.query.month : undefined;
      const buf = await engine.exportBtrcComplianceWorkbook(
        month,
        getResellerZoneFilter(req)
      );
      const dateStr = month || new Date().toISOString().slice(0, 7);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="btrc-compliance-report-${dateStr}.xlsx"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.send(buf);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Failed exporting BTRC compliance report.',
      });
    }
  });

  app.get('/api/billing/handovers', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      let handovers = engine.listHandovers();
      const resellerZone = getResellerZoneFilter(req);
      if (resellerZone) {
        const z = resellerZone.trim().toLowerCase();
        handovers = handovers.filter((h) => (h.zone || '').toLowerCase().includes(z));
      }
      res.json({ handovers });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed loading collector handovers.',
      });
    }
  });

  app.post('/api/billing/handovers', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const resellerZone = getResellerZoneFilter(req);
      const record = engine.submitHandover({
        collectorName: String(
          req.body?.collectorName ||
            req.authUser?.displayName ||
            req.authUser?.username ||
            ''
        ),
        zone: resellerZone || String(req.body?.zone || 'All Zones'),
        collectedAmount:
          req.body?.collectedAmount !== undefined
            ? Number(req.body.collectedAmount)
            : undefined,
        commissionPercent:
          req.body?.commissionPercent !== undefined
            ? Number(req.body.commissionPercent)
            : 0,
        collectedDate:
          typeof req.body?.collectedDate === 'string'
            ? req.body.collectedDate
            : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
        submittedBy:
          req.authUser?.displayName || req.authUser?.username || 'Staff',
      });
      res.json({ record, handovers: engine.listHandovers() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed submitting cash handover.',
      });
    }
  });

  app.post('/api/billing/handovers/:id/verify', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    try {
      const engine = getTenantManager(req).getBillingEngine();
      const id = String(req.params.id || '').trim();
      const record = engine.verifyHandover(
        id,
        req.authUser?.displayName || req.authUser?.username || 'Admin'
      );
      res.json({
        record,
        handovers: engine.listHandovers(),
        entries: engine.listLedger(),
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed verifying collector handover.',
      });
    }
  });

  // ISP Billing Webhook Sync (MikroTik / SmartISP / Custom Billing Panel)
  app.post('/api/billing-webhook/rotate-secret', requireAuth, requireOwnerOrAdmin, (req: AuthenticatedRequest, res) => {
    const secret = getTenantManager(req).rotateBillingWebhookSecret();
    res.json({ billingWebhookSecret: secret });
  });

  app.post('/api/webhook/billing/:uid', (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid account identifier.' });
        return;
      }
      const headerToken = String(req.headers['x-billing-token'] || '').trim();
      const authHeader = String(req.headers.authorization || '').trim();
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      const token = headerToken || bearerToken;
      if (!token) {
        res.status(401).json({ error: 'Missing billing webhook token.' });
        return;
      }
      const mgr = tenantPool.getOrCreate(targetUid);
      if (!mgr.verifyBillingWebhookToken(token)) {
        res.status(403).json({ error: 'Invalid billing webhook token.' });
        return;
      }
      const result = mgr.applyBillingWebhookSync(req.body ?? {});
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Billing webhook sync failed.',
      });
    }
  });

  // Android SMS Forwarder Webhook (bKash / Nagad / Rocket cash-in SMS)
  app.post('/api/webhook/sms/:uid', async (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid account identifier.' });
        return;
      }
      const headerToken = String(req.headers['x-billing-token'] || '').trim();
      const authHeader = String(req.headers.authorization || '').trim();
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      const token = headerToken || bearerToken;
      if (!token) {
        res.status(401).json({ error: 'Missing webhook token.' });
        return;
      }
      const mgr = tenantPool.getOrCreate(targetUid);
      if (!mgr.verifyBillingWebhookToken(token)) {
        res.status(403).json({ error: 'Invalid webhook token.' });
        return;
      }
      const rawText = String(
        req.body?.rawText || req.body?.message || req.body?.text || req.body?.body || ''
      ).trim();
      const senderHeader =
        typeof req.body?.sender === 'string'
          ? req.body.sender
          : typeof req.body?.from === 'string'
            ? req.body.from
            : undefined;
      const result = await mgr.ingestPaymentSms({ rawText, senderHeader });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'SMS webhook ingestion failed.',
      });
    }
  });

  // Public New Connection Booking & Coverage Check endpoints (no auth, rate-limited)
  const publicBookingHits = new Map<string, { count: number; resetAt: number }>();
  const checkPublicBookingRate = (ip: string): boolean => {
    const now = Date.now();
    const key = ip || 'unknown';
    const cur = publicBookingHits.get(key);
    if (!cur || cur.resetAt <= now) {
      publicBookingHits.set(key, { count: 1, resetAt: now + 10 * 60_000 });
      if (publicBookingHits.size > 1000) {
        const oldest = publicBookingHits.keys().next().value;
        if (oldest) publicBookingHits.delete(oldest);
      }
      return true;
    }
    cur.count += 1;
    return cur.count <= 30;
  };

  app.get('/api/public/booking/:uid', (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ error: 'Invalid booking link.' });
      return;
    }
    const mgr = tenantPool.getOrCreate(targetUid);
    res.json(mgr.getPublicBookingData());
  });

  app.post('/api/public/booking/:uid', async (req, res) => {
    try {
      if (!checkPublicBookingRate(req.ip || '')) {
        res.status(429).json({
          error: 'Too many requests from this IP. Please try again in a few minutes.',
        });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid booking link.' });
        return;
      }
      const mgr = tenantPool.getOrCreate(targetUid);
      const result = await mgr.createPublicBookingLead({
        name: String(req.body?.name || ''),
        phoneNumber: String(req.body?.phoneNumber || ''),
        area: String(req.body?.area || ''),
        address: String(req.body?.address || ''),
        packageName:
          typeof req.body?.packageName === 'string'
            ? req.body.packageName
            : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Failed submitting new connection request.',
      });
    }
  });

  // Public Web Chat Widget & Embeddable JS (Zero External API, session-token scoped)
  const publicWebChatHits = new Map<string, { count: number; resetAt: number }>();
  const checkPublicWebChatRate = (ip: string): boolean => {
    const now = Date.now();
    const key = ip || 'unknown';
    const cur = publicWebChatHits.get(key);
    if (!cur || cur.resetAt <= now) {
      publicWebChatHits.set(key, { count: 1, resetAt: now + 60_000 });
      if (publicWebChatHits.size > 1500) {
        const oldest = publicWebChatHits.keys().next().value;
        if (oldest) publicWebChatHits.delete(oldest);
      }
      return true;
    }
    cur.count += 1;
    return cur.count <= 45;
  };

  app.get('/api/public/webchat/:uid/info', (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ error: 'Invalid chat identifier.' });
      return;
    }
    res.json(tenantPool.getOrCreate(targetUid).getPublicWebChatInfo());
  });

  app.post('/api/public/webchat/:uid/session', (req, res) => {
    try {
      if (!checkPublicWebChatRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many requests. Please slow down.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid chat identifier.' });
        return;
      }
      const session = tenantPool.getOrCreate(targetUid).createWebChatSession();
      res.json(session);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to start web chat.',
      });
    }
  });

  app.get('/api/public/webchat/:uid/messages', (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ error: 'Invalid chat identifier.' });
      return;
    }
    const headerToken = String(req.headers['x-webchat-token'] || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const token = headerToken || bearer;
    if (!token) {
      res.status(401).json({ error: 'Missing web chat session token.' });
      return;
    }
    const result = tenantPool
      .getOrCreate(targetUid)
      .getWebChatMessagesForToken(token);
    if (!result) {
      res.status(401).json({ error: 'Invalid or expired chat session.' });
      return;
    }
    res.json(result);
  });

  app.post('/api/public/webchat/:uid/messages', async (req, res) => {
    try {
      if (!checkPublicWebChatRate(req.ip || '')) {
        res.status(429).json({
          error: 'Too many messages sent. Please wait a moment.',
        });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid chat identifier.' });
        return;
      }
      const headerToken = String(req.headers['x-webchat-token'] || '').trim();
      const bodyToken =
        typeof req.body?.sessionToken === 'string'
          ? req.body.sessionToken.trim()
          : '';
      const sessionToken = headerToken || bodyToken;
      if (!sessionToken) {
        res.status(401).json({ error: 'Missing web chat session token.' });
        return;
      }
      const result = await tenantPool
        .getOrCreate(targetUid)
        .handleIncomingWebChatMessage({
          sessionToken,
          text: String(req.body?.text || ''),
          customerName:
            typeof req.body?.customerName === 'string'
              ? req.body.customerName
              : undefined,
          phoneNumber:
            typeof req.body?.phoneNumber === 'string'
              ? req.body.phoneNumber
              : undefined,
        });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed sending chat message.',
      });
    }
  });

  app.get('/api/public/webchat-widget.js', (req, res) => {
    const rawUid = String(req.query?.uid || '').trim();
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(rawUid)) {
      res.status(400).send('// Invalid widget uid\n');
      return;
    }
    const rawHost = String(req.get('host') || '').trim();
    const safeHost = /^[a-zA-Z0-9.\-:]+$/.test(rawHost) ? rawHost : '';
    const proto = req.protocol === 'https' ? 'https' : 'http';
    const fallbackOrigin = safeHost ? `${proto}://${safeHost}` : externalOrigin || '';
    const originLiteral = JSON.stringify(fallbackOrigin);
    const uidLiteral = JSON.stringify(rawUid);

    const scriptBody = `(function () {
  var uid = ${uidLiteral};
  var hostOrigin = ${originLiteral};
  if (!uid || document.getElementById('isp-ai-webchat-root')) return;
  try {
    var cs = document.currentScript;
    if (cs && cs.src) {
      hostOrigin = new URL(cs.src).origin;
    }
  } catch (e) {}
  if (!hostOrigin) return;

  var root = document.createElement('div');
  root.id = 'isp-ai-webchat-root';
  root.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483000;font-family:system-ui,-apple-system,sans-serif;';

  var panel = document.createElement('div');
  panel.style.cssText = 'display:none;width:360px;max-width:calc(100vw - 24px);height:520px;max-height:calc(100vh - 96px);margin-bottom:12px;border-radius:16px;overflow:hidden;box-shadow:0 20px 50px rgba(15,23,42,0.28);border:1px solid #cbd5e1;background:#ffffff;';

  var iframe = document.createElement('iframe');
  iframe.setAttribute('src', hostOrigin + '/chat/' + encodeURIComponent(uid) + '?embed=1');
  iframe.setAttribute('title', 'Live ISP AI Support Chat');
  iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#ffffff;';
  panel.appendChild(iframe);

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Live Support Chat';
  btn.setAttribute('aria-label', 'Toggle Live Support Chat');
  btn.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;padding:12px 18px;border-radius:9999px;border:none;background:#0f172a;color:#ffffff;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 10px 25px rgba(15,23,42,0.25);margin-left:auto;';

  var opened = false;
  btn.addEventListener('click', function () {
    opened = !opened;
    panel.style.display = opened ? 'block' : 'none';
    btn.textContent = opened ? 'Close Chat' : 'Live Support Chat';
  });

  root.appendChild(panel);
  root.appendChild(btn);
  if (document.body) {
    document.body.appendChild(root);
  } else {
    window.addEventListener('DOMContentLoaded', function () {
      document.body.appendChild(root);
    });
  }
})();
`;
    res.send(scriptBody);
  });

  // Facebook Messenger Page Webhook (Meta Graph API — Free Page Token)
  app.get('/api/webhooks/messenger/:uid', (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
      res.status(400).send('Invalid account identifier');
      return;
    }
    const mode = String(req.query?.['hub.mode'] || '').trim();
    const token = String(req.query?.['hub.verify_token'] || '').trim();
    const challenge = String(req.query?.['hub.challenge'] || '').trim();
    const creds = tenantPool.getOrCreate(targetUid).getMessengerWebhookCredentials();

    if (
      mode === 'subscribe' &&
      creds.verifyToken &&
      verifyMessengerVerifyToken(token, creds.verifyToken)
    ) {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    res.status(403).send('Forbidden');
  });

  app.post('/api/webhooks/messenger/:uid', (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
      res.status(400).json({ error: 'Invalid account identifier.' });
      return;
    }
    const mgr = tenantPool.getOrCreate(targetUid);
    const creds = mgr.getMessengerWebhookCredentials();

    if (creds.appSecret) {
      const sigHeader = String(req.headers['x-hub-signature-256'] || '').trim();
      const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
      if (
        !rawBody ||
        !verifyMessengerSignature(rawBody, sigHeader, creds.appSecret)
      ) {
        res.status(403).json({ error: 'Invalid Messenger webhook signature.' });
        return;
      }
    }

    res.status(200).send('EVENT_RECEIVED');
    void mgr.handleIncomingMessengerWebhook(req.body).catch((err) => {
      console.warn(
        `[Messenger Webhook:${targetUid}] processing failed:`,
        err instanceof Error ? err.message : String(err)
      );
    });
  });

  // Customer Self-Service Portal APIs (/portal/:uid — rate-limited, exact-match + signed token)
  const portalRateHits = new Map<string, { count: number; resetAt: number }>();
  const checkPortalRate = (ip: string): boolean => {
    const now = Date.now();
    const key = ip || 'unknown';
    const cur = portalRateHits.get(key);
    if (!cur || cur.resetAt <= now) {
      portalRateHits.set(key, { count: 1, resetAt: now + 5 * 60_000 });
      if (portalRateHits.size > 1500) {
        const oldest = portalRateHits.keys().next().value;
        if (oldest) portalRateHits.delete(oldest);
      }
      return true;
    }
    cur.count += 1;
    return cur.count <= 35;
  };

  app.post('/api/public/portal/:uid/lookup', (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many lookup requests. Wait a few minutes.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const query = String(req.body?.query || '').trim();
      const data = tenantPool.getOrCreate(targetUid).lookupCustomerPortal(query);
      res.json(data);
    } catch (err) {
      res.status(404).json({
        error: err instanceof Error ? err.message : 'Subscriber lookup failed.',
      });
    }
  });

  app.get('/api/public/portal/:uid/data', (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.query?.token || ''
      ).trim();
      const data = tenantPool.getOrCreate(targetUid).getPortalDashboardData(token);
      res.json(data);
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Portal session expired.',
      });
    }
  });

  app.post('/api/public/portal/:uid/payment', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many requests. Wait a moment.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.body?.portalToken || ''
      ).trim();
      const result = await tenantPool.getOrCreate(targetUid).submitPortalPayment(
        token,
        {
          trxId: String(req.body?.trxId || '').trim(),
          provider:
            typeof req.body?.provider === 'string' ? req.body.provider : undefined,
          amount:
            req.body?.amount !== undefined && Number.isFinite(Number(req.body.amount))
              ? Number(req.body.amount)
              : undefined,
        }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed submitting TrxID payment.',
      });
    }
  });

  app.post('/api/public/portal/:uid/gateway-checkout', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many requests. Wait a moment.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.body?.portalToken || ''
      ).trim();
      const result = await tenantPool.getOrCreate(targetUid).createPortalGatewayCheckout({
        token,
        origin: resolveRequestOrigin(req),
        invoiceId:
          typeof req.body?.invoiceId === 'string' ? req.body.invoiceId.trim() : undefined,
        amount:
          req.body?.amount !== undefined && Number.isFinite(Number(req.body.amount))
            ? Number(req.body.amount)
            : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error ? err.message : 'Failed starting online payment checkout.',
      });
    }
  });

  const collectFlatPayload = (req: Request): Record<string, string> => {
    const out: Record<string, string> = {};
    if (req.query && typeof req.query === 'object') {
      for (const [k, v] of Object.entries(req.query)) {
        if (typeof v === 'string') out[k] = v;
        else if (Array.isArray(v) && typeof v[0] === 'string') out[k] = v[0];
      }
    }
    if (req.body && typeof req.body === 'object') {
      for (const [k, v] of Object.entries(req.body)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          out[k] = String(v);
        }
      }
    }
    return out;
  };

  const handleGatewayBrowserCallback = async (req: Request, res: express.Response) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
      res.status(400).send('Invalid payment callback identifier.');
      return;
    }
    const payload = collectFlatPayload(req);
    const sessionId = (
      payload.sessionId ||
      payload.tran_id ||
      payload.mer_txnid ||
      ''
    ).trim();
    const outcome = (payload.outcome || payload.status || '').trim();
    try {
      const result = await tenantPool.getOrCreate(targetUid).completeGatewayCallback({
        sessionId,
        outcome,
        callbackPayload: payload,
        viaIpn: false,
      });
      res.redirect(
        `/portal/${encodeURIComponent(targetUid)}?pay_status=${encodeURIComponent(result.status)}&session=${encodeURIComponent(result.session.id)}&trx=${encodeURIComponent(result.trxId || '')}&pay_msg=${encodeURIComponent(result.message)}`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Payment verification failed.';
      res.redirect(
        `/portal/${encodeURIComponent(targetUid)}?pay_status=error&session=${encodeURIComponent(sessionId)}&pay_msg=${encodeURIComponent(msg)}`
      );
    }
  };

  app.get('/api/webhook/payment-gateway/:uid/callback', (req, res) => {
    void handleGatewayBrowserCallback(req, res);
  });
  app.post('/api/webhook/payment-gateway/:uid/callback', (req, res) => {
    void handleGatewayBrowserCallback(req, res);
  });

  app.post('/api/webhook/payment-gateway/:uid/ipn', async (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid account identifier.' });
        return;
      }
      const payload = collectFlatPayload(req);
      const sessionId = (
        payload.sessionId ||
        payload.tran_id ||
        payload.mer_txnid ||
        ''
      ).trim();
      const headerSecret = String(
        req.headers['x-webhook-secret'] ||
          req.headers['rt-uddoktapay-api-key'] ||
          ''
      ).trim();
      const authHeader = String(req.headers.authorization || '').trim();
      const bearer = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      const providedSecret =
        headerSecret || bearer || payload.secret || payload.webhook_secret || '';

      const result = await tenantPool.getOrCreate(targetUid).completeGatewayCallback({
        sessionId,
        outcome: payload.outcome || payload.status,
        callbackPayload: payload,
        viaIpn: true,
        providedSecret,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gateway IPN failed.';
      const code = msg.toLowerCase().includes('secret') ? 403 : 400;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/public/portal/:uid/ticket', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many requests. Wait a moment.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.body?.portalToken || ''
      ).trim();
      const result = await tenantPool.getOrCreate(targetUid).createPortalTicket(
        token,
        {
          category: String(req.body?.category || 'support'),
          summary: String(req.body?.summary || ''),
        }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed submitting ticket.',
      });
    }
  });

  app.post('/api/public/portal/:uid/self-diagnose', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many diagnostic requests. Wait a minute.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.body?.portalToken || ''
      ).trim();
      const result = await tenantPool
        .getOrCreate(targetUid)
        .runCustomerPortalSelfDiagnostic(token);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed testing line.';
      const code = /session|tampered|expired|missing|token/i.test(msg) ? 401 : 400;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/public/portal/:uid/self-reconnect', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many reconnect attempts. Wait a minute.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.body?.portalToken || ''
      ).trim();
      const result = await tenantPool
        .getOrCreate(targetUid)
        .selfHealPortalSession(token);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Self-reconnect failed.';
      const code = /session|tampered|expired|missing|token/i.test(msg) ? 401 : 400;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/public/portal/:uid/self-diagnose', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many diagnostic requests. Wait a minute.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.body?.portalToken || ''
      ).trim();
      const result = await tenantPool
        .getOrCreate(targetUid)
        .runCustomerPortalSelfDiagnostic(token);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed testing line.';
      const code = /session|tampered|expired|missing|token/i.test(msg) ? 401 : 400;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/api/public/portal/:uid/self-reconnect', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many reconnect attempts. Wait a minute.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid portal identifier.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.body?.portalToken || ''
      ).trim();
      const result = await tenantPool
        .getOrCreate(targetUid)
        .selfHealPortalSession(token);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Self-reconnect failed.';
      const code = /session|tampered|expired|missing|token/i.test(msg) ? 401 : 400;
      res.status(code).json({ error: msg });
    }
  });

  app.get('/api/public/portal/:uid/payments/:paymentId/receipt.pdf', (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const paymentId = String(req.params.paymentId || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid) || !paymentId) {
        res.status(400).json({ error: 'Invalid receipt request.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.query?.token || ''
      ).trim();
      const { filename, buffer } = tenantPool
        .getOrCreate(targetUid)
        .getPortalPaymentReceiptPdf(token, paymentId);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(403).json({
        error: err instanceof Error ? err.message : 'Unable to download receipt.',
      });
    }
  });

  app.get('/api/public/portal/:uid/invoices/:invoiceId/invoice.pdf', (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const invoiceId = String(req.params.invoiceId || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid) || !invoiceId) {
        res.status(400).json({ error: 'Invalid invoice request.' });
        return;
      }
      const token = String(
        req.headers['x-portal-token'] || req.query?.token || ''
      ).trim();
      const { filename, buffer } = tenantPool
        .getOrCreate(targetUid)
        .getPortalInvoicePdf(token, invoiceId);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(403).json({
        error: err instanceof Error ? err.message : 'Unable to download invoice.',
      });
    }
  });

  // Field Technician Mobile Job View APIs (/tech/:uid?token=...)
  app.get('/api/public/tech/:uid/jobs', (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid account identifier.' });
        return;
      }
      const token = String(
        req.headers['x-tech-token'] || req.query?.token || ''
      ).trim();
      const data = tenantPool.getOrCreate(targetUid).getTechPortalJobs(token);
      res.json(data);
    } catch (err) {
      res.status(403).json({
        error: err instanceof Error ? err.message : 'Unauthorized technician link.',
      });
    }
  });

  app.post('/api/public/tech/:uid/tickets/:ticketId/update', (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const ticketId = String(req.params.ticketId || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid) || !ticketId) {
        res.status(400).json({ error: 'Invalid ticket request.' });
        return;
      }
      const token = String(
        req.headers['x-tech-token'] || req.body?.token || ''
      ).trim();
      const status = String(req.body?.status || '').trim();
      if (status !== 'open' && status !== 'in_progress' && status !== 'resolved') {
        res.status(400).json({ error: 'Invalid ticket status.' });
        return;
      }
      const rawMaterials = Array.isArray(req.body?.materialsUsed)
        ? (req.body.materialsUsed as Array<{ itemId?: unknown; quantity?: unknown }>)
            .map((m) => ({
              itemId: String(m?.itemId || '').trim(),
              quantity: Number(m?.quantity || 0),
            }))
            .filter((m) => m.itemId && Number.isFinite(m.quantity) && m.quantity > 0)
        : undefined;
      const data = tenantPool
        .getOrCreate(targetUid)
        .updateTechPortalTicket(token, ticketId, {
          status: status as TicketStatus,
          resolutionNote:
            typeof req.body?.resolutionNote === 'string'
              ? req.body.resolutionNote
              : undefined,
          resolutionPhotoDataUrl:
            typeof req.body?.resolutionPhotoDataUrl === 'string'
              ? req.body.resolutionPhotoDataUrl
              : undefined,
          otpCode:
            typeof req.body?.otpCode === 'string' ? req.body.otpCode : undefined,
          materialsUsed: rawMaterials,
        });
      res.json(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed updating ticket.';
      const statusCode = /token|unauthorized|expired/i.test(message) ? 403 : 400;
      res.status(statusCode).json({
        error: message,
      });
    }
  });

  // Field Bill Collector Mobile Portal APIs (/?collect=:uid&token=...)
  app.get('/api/public/collector/:uid/data', (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many requests. Wait a moment.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid account identifier.' });
        return;
      }
      const token = String(
        req.headers['x-collector-token'] || req.query?.token || ''
      ).trim();
      const data = tenantPool.getOrCreate(targetUid).getCollectorPortalData(token);
      res.json(data);
    } catch (err) {
      res.status(403).json({
        error: err instanceof Error ? err.message : 'Unauthorized collector portal link.',
      });
    }
  });

  app.post('/api/public/collector/:uid/collect', async (req, res) => {
    try {
      if (!checkPortalRate(req.ip || '')) {
        res.status(429).json({ error: 'Too many requests. Wait a moment.' });
        return;
      }
      const targetUid = String(req.params.uid || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid)) {
        res.status(400).json({ error: 'Invalid account identifier.' });
        return;
      }
      const token = String(
        req.headers['x-collector-token'] || req.body?.token || ''
      ).trim();
      const invoiceId = String(req.body?.invoiceId || '').trim();
      if (!invoiceId) {
        res.status(400).json({ error: 'Invoice ID is required.' });
        return;
      }
      const methodRaw = String(req.body?.method || 'cash').trim();
      const method =
        methodRaw === 'bkash' || methodRaw === 'nagad' ? methodRaw : 'cash';
      const result = await tenantPool
        .getOrCreate(targetUid)
        .collectInvoiceViaCollectorPortal(token, {
          invoiceId,
          amount:
            req.body?.amount !== undefined ? Number(req.body.amount) : undefined,
          method,
          trxId: typeof req.body?.trxId === 'string' ? req.body.trxId : undefined,
          notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
        });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed recording collection.';
      const statusCode = /token|unauthorized|forbidden|expired/i.test(msg) ? 403 : 400;
      res.status(statusCode).json({ error: msg });
    }
  });

  app.get('/api/public/collector/:uid/invoices/:invoiceId/receipt.pdf', (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim();
      const invoiceId = String(req.params.invoiceId || '').trim();
      if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(targetUid) || !invoiceId) {
        res.status(400).json({ error: 'Invalid receipt request.' });
        return;
      }
      const token = String(
        req.headers['x-collector-token'] || req.query?.token || ''
      ).trim();
      const { filename, buffer } = tenantPool
        .getOrCreate(targetUid)
        .getCollectorInvoicePdf(token, invoiceId);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(403).json({
        error: err instanceof Error ? err.message : 'Unable to download receipt.',
      });
    }
  });

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  // Use noServer mode so /ws (dashboard) and /ws-keepalive (internal anti-sleep loopback) share port cleanly
  const wss = new WebSocketServer({ noServer: true });
  const keepAliveWss = new WebSocketServer({ noServer: true });
  const aliveSockets = new WeakMap<WebSocket, boolean>();

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
      return;
    }
    if (reqUrl.pathname === '/ws-keepalive') {
      const provided = String(request.headers['x-keepalive-token'] || '');
      if (provided !== internalKeepAliveToken) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      keepAliveWss.handleUpgrade(request, socket, head, (ws) => {
        keepAliveWss.emit('connection', ws, request);
      });
      return;
    }
    socket.destroy();
  });

  keepAliveWss.on('connection', (ws) => {
    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }, 15_000);
    ws.on('close', () => clearInterval(pingTimer));
    ws.on('error', () => clearInterval(pingTimer));
  });

  // Keep WebSocket connections alive across mobile networks & reverse proxies
  const wsHeartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveSockets.get(client) === false) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      aliveSockets.set(client, false);
      try {
        client.ping();
      } catch {
        // ignore
      }
    }
  }, 20_000);
  wsHeartbeatTimer.unref?.();

  wss.on('connection', (ws, request) => {
    aliveSockets.set(ws, true);
    ws.on('pong', () => {
      aliveSockets.set(ws, true);
    });

    const cookieToken = parseCookies(request.headers.cookie)[SESSION_COOKIE_NAME] || '';
    let authenticated = false;
    const authTimer = setTimeout(() => {
      if (!authenticated) {
        try {
          ws.close(4001, 'WebSocket authentication timeout');
        } catch {
          // ignore
        }
      }
    }, 8000);

    const onAuthMessage = async (raw: Buffer | string) => {
      if (authenticated) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          token?: string;
        };
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
          return;
        }
        const providedToken =
          typeof msg.token === 'string' && msg.token.trim()
            ? msg.token.trim()
            : cookieToken;
        if (msg.type !== 'auth' || !providedToken) {
          ws.close(4001, 'Authentication required');
          return;
        }
        const account = verifySessionToken(providedToken);
        const effectiveUid = resolveEffectiveTenantUid(account);
        const accountState = toServerUserAccountState(account);
        authenticated = true;
        clearTimeout(authTimer);
        ws.off('message', onAuthMessage);
        if (ws.readyState !== 1) return;
        const mgr = tenantPool.getOrCreate(
          effectiveUid,
          account.role === 'reseller' ? undefined : accountState
        );
        mgr.attachDashboardClient(ws);
      } catch {
        clearTimeout(authTimer);
        try {
          ws.close(4001, 'Invalid or expired authentication token');
        } catch {
          // ignore
        }
      }
    };

    ws.on('message', onAuthMessage);
    ws.once('close', () => {
      clearTimeout(authTimer);
    });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  const distIndexPath = path.resolve(process.cwd(), 'dist', 'index.html');
  const isTsxDev =
    process.env.npm_lifecycle_event === 'dev' ||
    process.execArgv.some((arg) => arg.includes('tsx')) ||
    process.argv.some((arg) => arg.includes('tsx'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' &&
      !isTsxDev &&
      fs.existsSync(distIndexPath));

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const candidateDistDirs = [
      path.resolve(process.cwd(), 'dist'),
      typeof __dirname === 'string' ? __dirname : '',
      typeof __dirname === 'string' ? path.resolve(__dirname, 'dist') : '',
      path.resolve(process.cwd()),
    ].filter(Boolean);

    const distDir =
      candidateDistDirs.find((dir) =>
        fs.existsSync(path.join(dir, 'index.html'))
      ) || path.resolve(process.cwd(), 'dist');

    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  // Support cPanel Phusion Passenger, standard numeric ports (AI Studio / Docker / VPS), and Unix sockets
  const hasPassenger =
    typeof (globalThis as { PhusionPassenger?: unknown }).PhusionPassenger !==
    'undefined';
  const rawPort = String(process.env.PORT || '3000').trim();
  const isNumericPort = !hasPassenger && /^\d+$/.test(rawPort);
  const listenPort: number | string = hasPassenger
    ? 'passenger'
    : isNumericPort
      ? Number(rawPort)
      : rawPort;

  const onListening = () => {
    console.log(
      `AI SIP Voice Agent listening on ${hasPassenger ? 'Phusion Passenger' : isNumericPort ? `http://0.0.0.0:${listenPort}` : listenPort} (${isProd ? 'production' : 'development'})`
    );
    startTenantKeyPoolMaintenance();
    tenantPool.initExistingTenantsOnStartup();

    // Built-in Zero-Third-Party Anti-Sleep Engine:
    // 1) Overlapping 50s HTTP SSE self-loopback streams started every 40s (10s overlap = 0ms idle gap)
    // 2) Persistent self-loopback WebSocket (/ws-keepalive) through external origin (with clean fallback if behind auth proxy)
    let externalDirectBlocked = false;
    let lastExternalProbeMs = 0;

    const getLoopbackOrigin = (): string | null => {
      if (externalOrigin && !externalDirectBlocked) {
        return externalOrigin;
      }
      if (externalOrigin && Date.now() - lastExternalProbeMs > 5 * 60_000) {
        // Re-probe external origin every 5 minutes in case proxy/deployment became directly reachable
        externalDirectBlocked = false;
        return externalOrigin;
      }
      return isNumericPort ? `http://127.0.0.1:${listenPort}` : null;
    };

    const launchOverlappingStream = async () => {
      const origin = getLoopbackOrigin();
      if (!origin) return;
      const isExt = origin === externalOrigin;
      if (isExt) lastExternalProbeMs = Date.now();

      try {
        const res = await fetch(`${origin}/api/keepalive/stream`, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'x-keepalive-token': internalKeepAliveToken,
            'User-Agent': 'ai-sip-keepalive/2.0',
          },
          signal: AbortSignal.timeout(55_000),
        });

        if (
          isExt &&
          (res.status === 302 ||
            res.status === 401 ||
            res.status === 403 ||
            res.status >= 500)
        ) {
          externalDirectBlocked = true;
          return;
        }

        if (res.ok && res.body) {
          const reader = res.body.getReader();
          while (true) {
            const { done } = await reader.read();
            if (done) break;
          }
        }
      } catch {
        if (isExt) {
          externalDirectBlocked = true;
        }
      }
    };

    // Start overlapping 50s streams every 40s so an in-flight HTTP request is ALWAYS active
    setTimeout(() => void launchOverlappingStream(), 1500).unref?.();
    const overlapTimer = setInterval(() => {
      void launchOverlappingStream();
    }, 40_000);
    overlapTimer.unref?.();

    // Persistent self-loopback WebSocket to keep ingress & CPU continuously allocated
    let selfWs: WebSocket | null = null;
    const connectSelfLoopbackWs = () => {
      const origin = getLoopbackOrigin();
      if (!origin) return;
      const isExt = origin === externalOrigin;
      const wsOrigin = origin.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
      let opened = false;

      try {
        const ws = new WebSocket(`${wsOrigin}/ws-keepalive`, {
          headers: {
            'x-keepalive-token': internalKeepAliveToken,
            'User-Agent': 'ai-sip-keepalive/2.0',
          },
          handshakeTimeout: 6000,
        });
        selfWs = ws;

        ws.on('open', () => {
          opened = true;
        });

        ws.on('unexpected-response', (_req, _res) => {
          if (isExt) {
            externalDirectBlocked = true;
          }
          try {
            ws.close();
          } catch {
            // ignore
          }
        });

        ws.on('error', () => {
          if (isExt && !opened) {
            externalDirectBlocked = true;
          }
        });

        ws.on('close', () => {
          if (selfWs === ws) selfWs = null;
          const retryMs = externalDirectBlocked ? 30_000 : 2_000;
          setTimeout(connectSelfLoopbackWs, retryMs).unref?.();
        });
      } catch {
        if (isExt) {
          externalDirectBlocked = true;
        }
        setTimeout(connectSelfLoopbackWs, 10_000).unref?.();
      }
    };
    setTimeout(connectSelfLoopbackWs, 2500).unref?.();
  };

  if (typeof listenPort === 'number') {
    server.listen(listenPort, '0.0.0.0', onListening);
  } else {
    server.listen(listenPort, onListening);
  }
}

bootstrap().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
