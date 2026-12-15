import http from 'http';
import https from 'https';
import type {
  MikrotikActiveSessionSummary,
  MikrotikConfig,
  MikrotikPppSecretSummary,
} from '../../shared/types.ts';

export function getDefaultMikrotikConfig(): MikrotikConfig {
  return {
    enabled: false,
    host: '',
    username: 'api-read',
    password: '',
    verifyTls: false,
    allowAiControl: false,
    autoReconnectOnPayment: false,
  };
}

export function sanitizeMikrotikConfig(
  input: Partial<MikrotikConfig> | undefined,
  fallback: MikrotikConfig = getDefaultMikrotikConfig()
): MikrotikConfig {
  if (!input || typeof input !== 'object') return fallback;
  let host = fallback.host;
  if (typeof input.host === 'string') {
    const trimmed = input.host.trim().replace(/\/+$/, '').slice(0, 240);
    if (!trimmed) {
      host = '';
    } else {
      const normalized = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;
      try {
        const u = new URL(normalized);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          host = `${u.protocol}//${u.host}`;
        }
      } catch {
        // keep fallback
      }
    }
  }

  return {
    enabled:
      typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    host,
    username:
      typeof input.username === 'string'
        ? input.username.trim().slice(0, 80)
        : fallback.username,
    password:
      typeof input.password === 'string' && input.password.length > 0
        ? input.password.slice(0, 200)
        : fallback.password,
    verifyTls:
      typeof input.verifyTls === 'boolean'
        ? input.verifyTls
        : fallback.verifyTls,
    allowAiControl:
      typeof input.allowAiControl === 'boolean'
        ? input.allowAiControl
        : Boolean(fallback.allowAiControl),
    autoReconnectOnPayment:
      typeof input.autoReconnectOnPayment === 'boolean'
        ? input.autoReconnectOnPayment
        : Boolean(fallback.autoReconnectOnPayment),
  };
}

function assertSafeRouterUrl(hostBase: string, restPath: string): URL {
  const url = new URL(`${hostBase.replace(/\/+$/, '')}${restPath}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('MikroTik host must use http:// or https://');
  }
  const hostname = url.hostname.toLowerCase();
  if (
    hostname === '169.254.169.254' ||
    hostname === 'metadata.google.internal' ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Blocked unsafe router hostname.');
  }
  return url;
}

function requestMikrotikJson<T>(
  cfg: MikrotikConfig,
  restPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  payload?: Record<string, unknown>
): Promise<T> {
  if (!cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS host, username, and password are required.');
  }
  const url = assertSafeRouterUrl(cfg.host, restPath);
  const auth = Buffer.from(`${cfg.username}:${cfg.password}`, 'utf-8').toString(
    'base64'
  );
  const isHttps = url.protocol === 'https:';
  const transport = isHttps ? https : http;
  const bodyStr = payload ? JSON.stringify(payload) : null;

  return new Promise<T>((resolve, reject) => {
    const headers: Record<string, string> = {
      Authorization: `Basic ${auth}`,
      Accept: 'application/json',
    };
    if (bodyStr !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(bodyStr, 'utf-8'));
    }

    const req = transport.request(
      url,
      {
        method,
        timeout: 6500,
        headers,
        ...(isHttps ? { rejectUnauthorized: Boolean(cfg.verifyTls) } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf-8');
          const status = res.statusCode || 0;
          if (status === 401 || status === 403) {
            reject(
              new Error(
                'MikroTik rejected credentials or write permission (HTTP 401/403).'
              )
            );
            return;
          }
          if (status === 404) {
            reject(
              new Error(
                'MikroTik REST API (/rest/*) returned 404. RouterOS v7.1+ with www/www-ssl enabled is required.'
              )
            );
            return;
          }
          if (status < 200 || status >= 300) {
            reject(
              new Error(
                `MikroTik REST API returned HTTP ${status}${body ? `: ${body.slice(0, 120)}` : ''}`
              )
            );
            return;
          }
          try {
            resolve((body ? JSON.parse(body) : null) as T);
          } catch {
            resolve(null as T);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('MikroTik connection timed out (6.5s).'));
    });
    req.on('error', (err) => {
      reject(err);
    });
    if (bodyStr !== null) {
      req.write(bodyStr);
    }
    req.end();
  });
}

export async function testMikrotikConnection(cfg: MikrotikConfig): Promise<{
  ok: boolean;
  identity?: string;
  version?: string;
  boardName?: string;
  activePppCount?: number;
  message: string;
}> {
  const resource = await requestMikrotikJson<Record<string, unknown>>(
    cfg,
    '/rest/system/resource'
  );
  let identityName = '';
  try {
    const idRes = await requestMikrotikJson<Record<string, unknown>>(
      cfg,
      '/rest/system/identity'
    );
    identityName = String(idRes?.name || '');
  } catch {
    // optional
  }

  let activePppCount: number | undefined;
  try {
    const active = await requestMikrotikJson<unknown[]>(cfg, '/rest/ppp/active');
    if (Array.isArray(active)) {
      activePppCount = active.length;
    }
  } catch {
    // optional
  }

  const version = String(resource?.version || 'RouterOS');
  const boardName = String(resource?.['board-name'] || '');
  return {
    ok: true,
    ...(identityName ? { identity: identityName } : {}),
    version,
    ...(boardName ? { boardName } : {}),
    ...(activePppCount !== undefined ? { activePppCount } : {}),
    message: `Connected to MikroTik ${identityName || boardName || 'Router'} (${version})${activePppCount !== undefined ? ` · ${activePppCount} active PPPoE session(s)` : ''}`,
  };
}

export interface MikrotikLiveLineStatus {
  checked: boolean;
  username: string;
  online: boolean;
  uptime?: string;
  ipAddress?: string;
  callerId?: string;
  service?: string;
  secretFound?: boolean;
  secretDisabled?: boolean;
  profile?: string;
  lastLoggedOut?: string;
  comment?: string;
  error?: string;
}

export async function checkMikrotikPppoeStatus(
  cfg: MikrotikConfig,
  username: string
): Promise<MikrotikLiveLineStatus> {
  const cleanUser = String(username || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    return {
      checked: false,
      username: cleanUser,
      online: false,
      error: 'MikroTik live check is not configured.',
    };
  }
  if (!cleanUser) {
    return {
      checked: false,
      username: '',
      online: false,
      error: 'No PPPoE username supplied.',
    };
  }

  const encoded = encodeURIComponent(cleanUser);
  try {
    const [activeList, secretList] = await Promise.all([
      requestMikrotikJson<Array<Record<string, unknown>>>(
        cfg,
        `/rest/ppp/active?name=${encoded}`
      ).catch(() => []),
      requestMikrotikJson<Array<Record<string, unknown>>>(
        cfg,
        `/rest/ppp/secret?name=${encoded}`
      ).catch(() => []),
    ]);

    const activeMatch = Array.isArray(activeList)
      ? activeList.find(
          (r) => String(r?.name || '').trim().toLowerCase() === cleanUser.toLowerCase()
        )
      : undefined;
    const secretMatch = Array.isArray(secretList)
      ? secretList.find(
          (r) => String(r?.name || '').trim().toLowerCase() === cleanUser.toLowerCase()
        )
      : undefined;

    // Never expose secretMatch.password or sensitive tokens!
    return {
      checked: true,
      username: cleanUser,
      online: Boolean(activeMatch),
      ...(activeMatch?.uptime ? { uptime: String(activeMatch.uptime) } : {}),
      ...(activeMatch?.address ? { ipAddress: String(activeMatch.address) } : {}),
      ...(activeMatch?.['caller-id']
        ? { callerId: String(activeMatch['caller-id']) }
        : {}),
      ...(activeMatch?.service ? { service: String(activeMatch.service) } : {}),
      secretFound: Boolean(secretMatch),
      secretDisabled:
        secretMatch?.disabled === true ||
        String(secretMatch?.disabled || '').toLowerCase() === 'true',
      ...(secretMatch?.profile ? { profile: String(secretMatch.profile) } : {}),
      ...(secretMatch?.['last-logged-out']
        ? { lastLoggedOut: String(secretMatch['last-logged-out']) }
        : {}),
      ...(secretMatch?.comment ? { comment: String(secretMatch.comment).slice(0, 120) } : {}),
    };
  } catch (err) {
    return {
      checked: false,
      username: cleanUser,
      online: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface MikrotikActionResult {
  ok: boolean;
  action: 'kick' | 'clear_mac' | 'enable' | 'disable' | 'change_profile';
  username: string;
  message: string;
  profile?: string;
}

async function findActivePppIds(cfg: MikrotikConfig, username: string): Promise<string[]> {
  const encoded = encodeURIComponent(username);
  const activeList = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    `/rest/ppp/active?name=${encoded}`
  ).catch(() => []);
  if (!Array.isArray(activeList)) return [];
  return activeList
    .filter((r) => String(r?.name || '').trim().toLowerCase() === username.toLowerCase())
    .map((r) => String(r?.['.id'] || r?.id || '').trim())
    .filter(Boolean);
}

async function findSecretRecord(
  cfg: MikrotikConfig,
  username: string
): Promise<{ id: string; profile?: string; disabled?: boolean } | null> {
  const encoded = encodeURIComponent(username);
  const secretList = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    `/rest/ppp/secret?name=${encoded}`
  );
  if (!Array.isArray(secretList)) return null;
  const match = secretList.find(
    (r) => String(r?.name || '').trim().toLowerCase() === username.toLowerCase()
  );
  if (!match) return null;
  const id = String(match['.id'] || match.id || '').trim();
  if (!id) return null;
  return {
    id,
    profile: match.profile ? String(match.profile) : undefined,
    disabled:
      match.disabled === true ||
      String(match.disabled || '').toLowerCase() === 'true',
  };
}

export async function listMikrotikProfiles(cfg: MikrotikConfig): Promise<string[]> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS integration is not enabled.');
  }
  const list = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/ppp/profile'
  );
  if (!Array.isArray(list)) return [];
  const names = new Set<string>();
  for (const row of list) {
    const name = String(row?.name || '').trim();
    if (name && name !== 'default-encryption') {
      names.add(name);
    }
  }
  if (list.some((r) => String(r?.name || '').trim() === 'default-encryption')) {
    names.add('default-encryption');
  }
  return Array.from(names);
}

export async function kickMikrotikPppoeSession(
  cfg: MikrotikConfig,
  username: string
): Promise<MikrotikActionResult> {
  const cleanUser = String(username || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser) {
    throw new Error('PPPoE username is required.');
  }
  const activeIds = await findActivePppIds(cfg, cleanUser);
  if (activeIds.length === 0) {
    return {
      ok: true,
      action: 'kick',
      username: cleanUser,
      message: `${cleanUser} has no active PPPoE session right now; router will reconnect cleanly if online.`,
    };
  }
  for (const id of activeIds) {
    await requestMikrotikJson(cfg, `/rest/ppp/active/${encodeURIComponent(id)}`, 'DELETE');
  }
  return {
    ok: true,
    action: 'kick',
    username: cleanUser,
    message: `Restarted ${activeIds.length} active PPPoE session(s) for ${cleanUser}.`,
  };
}

export async function clearMikrotikMacLock(
  cfg: MikrotikConfig,
  username: string
): Promise<MikrotikActionResult> {
  const cleanUser = String(username || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser) {
    throw new Error('PPPoE username is required.');
  }
  const secret = await findSecretRecord(cfg, cleanUser);
  if (!secret) {
    throw new Error(`PPPoE secret "${cleanUser}" not found on MikroTik.`);
  }
  await requestMikrotikJson(
    cfg,
    `/rest/ppp/secret/${encodeURIComponent(secret.id)}`,
    'PATCH',
    { 'caller-id': '' }
  );
  const activeIds = await findActivePppIds(cfg, cleanUser);
  for (const id of activeIds) {
    await requestMikrotikJson(
      cfg,
      `/rest/ppp/active/${encodeURIComponent(id)}`,
      'DELETE'
    ).catch(() => {});
  }
  return {
    ok: true,
    action: 'clear_mac',
    username: cleanUser,
    message: `Cleared MAC lock (caller-id) for ${cleanUser} and refreshed session.`,
  };
}

export async function setMikrotikSecretDisabled(
  cfg: MikrotikConfig,
  username: string,
  disabled: boolean
): Promise<MikrotikActionResult> {
  const cleanUser = String(username || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser) {
    throw new Error('PPPoE username is required.');
  }
  const secret = await findSecretRecord(cfg, cleanUser);
  if (!secret) {
    throw new Error(`PPPoE secret "${cleanUser}" not found on MikroTik.`);
  }
  await requestMikrotikJson(
    cfg,
    `/rest/ppp/secret/${encodeURIComponent(secret.id)}`,
    'PATCH',
    { disabled: disabled ? 'true' : 'false' }
  );
  if (disabled) {
    const activeIds = await findActivePppIds(cfg, cleanUser);
    for (const id of activeIds) {
      await requestMikrotikJson(
        cfg,
        `/rest/ppp/active/${encodeURIComponent(id)}`,
        'DELETE'
      ).catch(() => {});
    }
  }
  return {
    ok: true,
    action: disabled ? 'disable' : 'enable',
    username: cleanUser,
    message: disabled
      ? `Disabled PPPoE secret for ${cleanUser} and disconnected active session.`
      : `Enabled/reconnected PPPoE secret for ${cleanUser}.`,
  };
}

export async function changeMikrotikPppoeProfile(
  cfg: MikrotikConfig,
  username: string,
  profileName: string
): Promise<MikrotikActionResult> {
  const cleanUser = String(username || '').trim();
  const cleanProfile = String(profileName || '').trim().slice(0, 80);
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser || !cleanProfile) {
    throw new Error('PPPoE username and target profile are required.');
  }
  const secret = await findSecretRecord(cfg, cleanUser);
  if (!secret) {
    throw new Error(`PPPoE secret "${cleanUser}" not found on MikroTik.`);
  }
  await requestMikrotikJson(
    cfg,
    `/rest/ppp/secret/${encodeURIComponent(secret.id)}`,
    'PATCH',
    { profile: cleanProfile }
  );
  const activeIds = await findActivePppIds(cfg, cleanUser);
  for (const id of activeIds) {
    await requestMikrotikJson(
      cfg,
      `/rest/ppp/active/${encodeURIComponent(id)}`,
      'DELETE'
    ).catch(() => {});
  }
  return {
    ok: true,
    action: 'change_profile',
    username: cleanUser,
    profile: cleanProfile,
    message: `Updated ${cleanUser} PPPoE profile to "${cleanProfile}" and refreshed active session.`,
  };
}

export async function fetchMikrotikSecrets(
  cfg: MikrotikConfig
): Promise<MikrotikPppSecretSummary[]> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS integration is not enabled.');
  }
  const rows = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/ppp/secret'
  );
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      id: String(r?.['.id'] || r?.id || '').trim(),
      name: String(r?.name || '').trim(),
      ...(typeof r?.password === 'string' && r.password
        ? { password: r.password }
        : {}),
      service: String(r?.service || 'pppoe').trim() || 'pppoe',
      profile: String(r?.profile || 'default').trim() || 'default',
      ...(r?.['caller-id'] ? { callerId: String(r['caller-id']).trim() } : {}),
      ...(r?.['remote-address']
        ? { remoteAddress: String(r['remote-address']).trim() }
        : {}),
      disabled:
        r?.disabled === true ||
        String(r?.disabled || '').toLowerCase() === 'true',
      ...(r?.comment ? { comment: String(r.comment).trim().slice(0, 200) } : {}),
      ...(r?.['last-logged-out']
        ? { lastLoggedOut: String(r['last-logged-out']).trim() }
        : {}),
    }))
    .filter((item) => Boolean(item.name));
}

export async function fetchMikrotikActiveSessions(
  cfg: MikrotikConfig
): Promise<MikrotikActiveSessionSummary[]> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    return [];
  }
  const rows = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/ppp/active'
  ).catch(() => []);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      id: String(r?.['.id'] || r?.id || '').trim(),
      name: String(r?.name || '').trim(),
      service: String(r?.service || 'pppoe').trim() || 'pppoe',
      ...(r?.['caller-id'] ? { callerId: String(r['caller-id']).trim() } : {}),
      ...(r?.address ? { address: String(r.address).trim() } : {}),
      ...(r?.uptime ? { uptime: String(r.uptime).trim() } : {}),
    }))
    .filter((item) => Boolean(item.name));
}

export async function upsertMikrotikSecret(
  cfg: MikrotikConfig,
  params: {
    username: string;
    password?: string;
    profile?: string;
    service?: string;
    disabled?: boolean;
    comment?: string;
    callerId?: string;
    remoteAddress?: string;
  }
): Promise<{ created: boolean; updated: boolean; message: string }> {
  const cleanUser = String(params.username || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser) {
    throw new Error('PPPoE username is required.');
  }

  const existing = await findSecretRecord(cfg, cleanUser);
  const payload: Record<string, unknown> = {};
  if (params.password && params.password.trim()) {
    payload.password = params.password.trim();
  }
  if (params.profile && params.profile.trim()) {
    payload.profile = params.profile.trim().slice(0, 80);
  }
  if (params.service && params.service.trim()) {
    payload.service = params.service.trim().slice(0, 32);
  }
  if (typeof params.disabled === 'boolean') {
    payload.disabled = params.disabled ? 'true' : 'false';
  }
  if (typeof params.comment === 'string') {
    payload.comment = params.comment.trim().slice(0, 200);
  }
  if (typeof params.callerId === 'string' && params.callerId.trim()) {
    payload['caller-id'] = params.callerId.trim().slice(0, 64);
  }
  if (typeof params.remoteAddress === 'string' && params.remoteAddress.trim()) {
    payload['remote-address'] = params.remoteAddress.trim().slice(0, 64);
  }

  if (existing) {
    if (Object.keys(payload).length > 0) {
      await requestMikrotikJson(
        cfg,
        `/rest/ppp/secret/${encodeURIComponent(existing.id)}`,
        'PATCH',
        payload
      );
    }
    if (params.disabled || (params.profile && params.profile !== existing.profile)) {
      const activeIds = await findActivePppIds(cfg, cleanUser);
      for (const id of activeIds) {
        await requestMikrotikJson(
          cfg,
          `/rest/ppp/active/${encodeURIComponent(id)}`,
          'DELETE'
        ).catch(() => {});
      }
    }
    return {
      created: false,
      updated: true,
      message: `Updated MikroTik PPPoE secret "${cleanUser}".`,
    };
  }

  // RouterOS REST v7 uses PUT to create or POST /rest/ppp/secret/add; handle cleanly
  try {
    await requestMikrotikJson(cfg, '/rest/ppp/secret/add', 'POST', {
      name: cleanUser,
      password: params.password?.trim() || cleanUser,
      service: params.service?.trim() || 'pppoe',
      profile: params.profile?.trim() || 'default',
      disabled: params.disabled ? 'true' : 'false',
      ...(typeof params.comment === 'string' && params.comment.trim()
        ? { comment: params.comment.trim().slice(0, 200) }
        : {}),
      ...(params.callerId?.trim() ? { 'caller-id': params.callerId.trim() } : {}),
      ...(params.remoteAddress?.trim()
        ? { 'remote-address': params.remoteAddress.trim() }
        : {}),
    });
  } catch {
    await requestMikrotikJson(cfg, '/rest/ppp/secret', 'POST', {
      name: cleanUser,
      password: params.password?.trim() || cleanUser,
      service: params.service?.trim() || 'pppoe',
      profile: params.profile?.trim() || 'default',
      disabled: params.disabled ? 'true' : 'false',
      ...(typeof params.comment === 'string' && params.comment.trim()
        ? { comment: params.comment.trim().slice(0, 200) }
        : {}),
    });
  }
  return {
    created: true,
    updated: false,
    message: `Created MikroTik PPPoE secret "${cleanUser}".`,
  };
}

export async function deleteMikrotikSecret(
  cfg: MikrotikConfig,
  username: string
): Promise<{ ok: boolean; message: string }> {
  const cleanUser = String(username || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser) {
    throw new Error('PPPoE username is required.');
  }
  const activeIds = await findActivePppIds(cfg, cleanUser);
  for (const id of activeIds) {
    await requestMikrotikJson(
      cfg,
      `/rest/ppp/active/${encodeURIComponent(id)}`,
      'DELETE'
    ).catch(() => {});
  }
  const secret = await findSecretRecord(cfg, cleanUser);
  if (!secret) {
    return { ok: true, message: `Secret "${cleanUser}" not found on MikroTik.` };
  }
  await requestMikrotikJson(
    cfg,
    `/rest/ppp/secret/${encodeURIComponent(secret.id)}`,
    'DELETE'
  );
  return {
    ok: true,
    message: `Removed PPPoE secret "${cleanUser}" from MikroTik.`,
  };
}


