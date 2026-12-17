import crypto from 'crypto';
import http from 'http';
import https from 'https';
import net from 'net';
import tls from 'tls';
import type {
  MikrotikActiveSessionSummary,
  MikrotikConfig,
  MikrotikIpPoolSummary,
  MikrotikLogEntry,
  MikrotikPppProfileSummary,
  MikrotikPppSecretSummary,
  MikrotikRouterHealth,
  MikrotikRouterProfile,
  MikrotikSimpleQueueSummary,
  MikrotikTrafficSample,
  PublicMikrotikRouterProfile,
} from '../../shared/types.ts';

type MikrotikTransportMode = 'https' | 'http' | 'api' | 'api-ssl';
const detectedTransportCache = new Map<string, MikrotikTransportMode>();

function rememberDetectedTransport(
  hostKey: string,
  mode: MikrotikTransportMode
): void {
  if (!hostKey) return;
  if (detectedTransportCache.size > 400) {
    const firstKey = detectedTransportCache.keys().next().value;
    if (firstKey) detectedTransportCache.delete(firstKey);
  }
  detectedTransportCache.set(hostKey, mode);
}

export function getDefaultMikrotikConfig(): MikrotikConfig {
  return {
    enabled: false,
    host: '',
    username: 'api-read',
    password: '',
    verifyTls: false,
    allowAiControl: false,
    autoReconnectOnPayment: false,
    autoImportEnabled: false,
    autoImportIntervalMinutes: 15,
    autoSyncEditsFromRouter: true,
    importProfilesAsPackages: true,
    lastAutoImportAt: null,
    lastAutoImportSummary: null,
  };
}

export function normalizeMikrotikHost(
  rawHost: string | undefined,
  fallback = ''
): string {
  if (typeof rawHost !== 'string') return fallback;
  const trimmed = rawHost.trim().replace(/\/+$/, '').slice(0, 240);
  if (!trimmed) return '';
  const hasScheme = /^(https?|api|api-ssl):\/\//i.test(trimmed);
  let normalized = trimmed;
  if (!hasScheme) {
    if (/:8728$/.test(trimmed)) {
      normalized = `api://${trimmed}`;
    } else if (/:8729$/.test(trimmed)) {
      normalized = `api-ssl://${trimmed}`;
    } else if (/:80$/.test(trimmed)) {
      normalized = `http://${trimmed}`;
    } else {
      normalized = `https://${trimmed}`;
    }
  }
  try {
    const u = new URL(normalized);
    if (
      u.protocol === 'http:' ||
      u.protocol === 'https:' ||
      u.protocol === 'api:' ||
      u.protocol === 'api-ssl:'
    ) {
      return `${u.protocol}//${u.host}`;
    }
  } catch {
    // keep fallback
  }
  return fallback;
}

export function sanitizeMikrotikConfig(
  input: Partial<MikrotikConfig> | undefined,
  fallback: MikrotikConfig = getDefaultMikrotikConfig()
): MikrotikConfig {
  if (!input || typeof input !== 'object') return fallback;
  const host =
    typeof input.host === 'string'
      ? normalizeMikrotikHost(input.host, fallback.host)
      : fallback.host;

  const rawInterval = Number(
    input.autoImportIntervalMinutes ?? fallback.autoImportIntervalMinutes ?? 15
  );
  const autoImportIntervalMinutes = Number.isFinite(rawInterval)
    ? Math.max(5, Math.min(1440, Math.round(rawInterval)))
    : 15;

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
    autoImportEnabled:
      typeof input.autoImportEnabled === 'boolean'
        ? input.autoImportEnabled
        : Boolean(fallback.autoImportEnabled),
    autoImportIntervalMinutes,
    autoSyncEditsFromRouter:
      typeof input.autoSyncEditsFromRouter === 'boolean'
        ? input.autoSyncEditsFromRouter
        : fallback.autoSyncEditsFromRouter !== false,
    importProfilesAsPackages:
      typeof input.importProfilesAsPackages === 'boolean'
        ? input.importProfilesAsPackages
        : fallback.importProfilesAsPackages !== false,
    lastAutoImportAt:
      input.lastAutoImportAt !== undefined
        ? input.lastAutoImportAt
        : fallback.lastAutoImportAt ?? null,
    lastAutoImportSummary:
      input.lastAutoImportSummary !== undefined
        ? input.lastAutoImportSummary
        : fallback.lastAutoImportSummary ?? null,
  };
}

export function sanitizeMikrotikRouters(
  input: unknown,
  existing: MikrotikRouterProfile[] = []
): MikrotikRouterProfile[] {
  if (!Array.isArray(input)) return existing;
  const now = new Date().toISOString();
  const existingById = new Map(existing.map((r) => [r.id, r]));
  const result: MikrotikRouterProfile[] = [];
  for (const raw of input.slice(0, 40)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<MikrotikRouterProfile>;
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 64)
        : `mk_${crypto.randomBytes(4).toString('hex')}`;
    const prev = existingById.get(id);
    const name = String(item.name ?? prev?.name ?? '').trim().slice(0, 80);
    const host =
      typeof item.host === 'string'
        ? normalizeMikrotikHost(item.host, prev?.host || '')
        : prev?.host || '';
    if (!name || !host) continue;
    result.push({
      id,
      name,
      zone: String(item.zone ?? prev?.zone ?? 'General').trim().slice(0, 120) || 'General',
      enabled:
        typeof item.enabled === 'boolean'
          ? item.enabled
          : prev?.enabled ?? true,
      host,
      username:
        typeof item.username === 'string' && item.username.trim()
          ? item.username.trim().slice(0, 80)
          : prev?.username || 'admin',
      password:
        typeof item.password === 'string' && item.password.length > 0
          ? item.password.slice(0, 200)
          : prev?.password || '',
      verifyTls:
        typeof item.verifyTls === 'boolean'
          ? item.verifyTls
          : Boolean(prev?.verifyTls),
      ...(item.notes !== undefined
        ? { notes: String(item.notes || '').trim().slice(0, 240) }
        : prev?.notes
          ? { notes: prev.notes }
          : {}),
      createdAt: prev?.createdAt || now,
      updatedAt: now,
    });
  }
  return result;
}

export function toPublicMikrotikRouters(
  routers: MikrotikRouterProfile[] | undefined
): PublicMikrotikRouterProfile[] {
  if (!Array.isArray(routers)) return [];
  return routers.map(({ password, ...rest }) => ({
    ...rest,
    passwordSet: Boolean(password && password.length > 0),
  }));
}

export function resolveEffectiveMikrotikConfig(
  primaryCfg: MikrotikConfig,
  routers: MikrotikRouterProfile[] | undefined,
  opts?: { routerId?: string; zone?: string }
): { config: MikrotikConfig; routerName: string; routerId?: string } {
  const list = Array.isArray(routers) ? routers : [];
  let matched: MikrotikRouterProfile | undefined;

  if (opts?.routerId && opts.routerId !== 'primary') {
    matched = list.find((r) => r.id === opts.routerId);
  }
  if (!matched && opts?.zone) {
    const targetZone = opts.zone.trim().toLowerCase();
    if (targetZone) {
      matched = list.find((r) => {
        if (!r.enabled || !r.host) return false;
        const routerZones = (r.zone || '')
          .split(',')
          .map((z) => z.trim().toLowerCase())
          .filter(Boolean);
        return (
          routerZones.includes(targetZone) ||
          (r.zone || '').trim().toLowerCase() === targetZone
        );
      });
    }
  }

  if (matched) {
    return {
      routerId: matched.id,
      routerName: matched.name,
      config: {
        ...primaryCfg,
        enabled: matched.enabled && Boolean(matched.host && matched.username),
        host: matched.host,
        username: matched.username,
        password: matched.password || primaryCfg.password,
        verifyTls: matched.verifyTls,
      },
    };
  }

  return {
    routerId: 'primary',
    routerName: primaryCfg.host ? 'Primary Router' : 'Unconfigured',
    config: primaryCfg,
  };
}

function assertSafeRouterUrl(hostBase: string, restPath = '/'): URL {
  const cleaned = hostBase.trim().replace(/\/+$/, '');
  const withScheme = /^(https?|api|api-ssl):\/\//i.test(cleaned)
    ? cleaned
    : `https://${cleaned}`;
  const url = new URL(`${withScheme}${restPath}`);
  if (
    url.protocol !== 'http:' &&
    url.protocol !== 'https:' &&
    url.protocol !== 'api:' &&
    url.protocol !== 'api-ssl:'
  ) {
    throw new Error(
      'MikroTik host must use https://, http://, api://, or api-ssl://'
    );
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

// ==========================================
// RouterOS Binary API Wire Codec (v6 & v7)
// ==========================================
function encodeApiLength(len: number): Buffer {
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  if (len < 0x4000) {
    return Buffer.from([((len >> 8) & 0x3f) | 0x80, len & 0xff]);
  }
  if (len < 0x200000) {
    return Buffer.from([
      ((len >> 16) & 0x1f) | 0xc0,
      (len >> 8) & 0xff,
      len & 0xff,
    ]);
  }
  if (len < 0x10000000) {
    return Buffer.from([
      ((len >> 24) & 0x0f) | 0xe0,
      (len >> 16) & 0xff,
      (len >> 8) & 0xff,
      len & 0xff,
    ]);
  }
  return Buffer.from([
    0xf0,
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
  ]);
}

function encodeApiSentence(words: string[]): Buffer {
  const parts: Buffer[] = [];
  for (const w of words) {
    const wordBuf = Buffer.from(w, 'utf8');
    parts.push(encodeApiLength(wordBuf.length));
    parts.push(wordBuf);
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

function parseSentenceAttributes(words: string[]): {
  tag: string;
  attrs: Record<string, string>;
} {
  const tag = words[0] || '';
  const attrs: Record<string, string> = {};
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w.startsWith('=')) {
      const eqIdx = w.indexOf('=', 1);
      if (eqIdx !== -1) {
        const key = w.slice(1, eqIdx);
        const val = w.slice(eqIdx + 1);
        attrs[key] = val;
      } else {
        attrs[w.slice(1)] = '';
      }
    }
  }
  return { tag, attrs };
}

interface BinaryCommandResult {
  rows: Record<string, string>[];
  doneAttrs: Record<string, string>;
}

async function runMikrotikBinarySession<T>(
  url: URL,
  username: string,
  password: string,
  verifyTls: boolean,
  isSsl: boolean,
  runner: (
    execCmd: (words: string[]) => Promise<BinaryCommandResult>
  ) => Promise<T>,
  timeoutMs = 5500
): Promise<T> {
  const port = Number(url.port) || (isSsl ? 8729 : 8728);
  const host = url.hostname;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    let currentWords: string[] = [];

    let pendingRows: Record<string, string>[] = [];
    let pendingResolver: {
      resolve: (res: BinaryCommandResult) => void;
      reject: (err: Error) => void;
    } | null = null;
    let pendingTrapError: string | null = null;

    const socket: net.Socket | tls.TLSSocket = isSsl
      ? tls.connect({
          host,
          port,
          rejectUnauthorized: Boolean(verifyTls),
          servername: net.isIP(host) ? undefined : host,
        })
      : net.connect({ host, port });

    const cleanup = () => {
      socket.removeAllListeners();
      if (!socket.destroyed) {
        socket.destroy();
      }
    };

    const failAll = (err: Error) => {
      if (settled) return;
      settled = true;
      if (pendingResolver) {
        const r = pendingResolver;
        pendingResolver = null;
        r.reject(err);
      }
      cleanup();
      reject(err);
    };

    socket.setTimeout(timeoutMs, () => {
      failAll(
        new Error(
          `MikroTik RouterOS API connection timed out (${Math.round(timeoutMs / 100) / 10}s).`
        )
      );
    });

    socket.on('error', (err) => {
      failAll(err instanceof Error ? err : new Error(String(err)));
    });

    socket.on('close', () => {
      if (!settled) {
        failAll(new Error('MikroTik API socket closed unexpectedly.'));
      }
    });

    const handleSentence = (words: string[]) => {
      if (words.length === 0) return;
      const { tag, attrs } = parseSentenceAttributes(words);
      if (tag === '!re') {
        pendingRows.push(attrs);
      } else if (tag === '!trap') {
        pendingTrapError =
          attrs.message || attrs.category || 'MikroTik API returned !trap';
      } else if (tag === '!fatal') {
        const msg = attrs.message || 'MikroTik API fatal disconnect';
        if (pendingResolver) {
          const r = pendingResolver;
          pendingResolver = null;
          r.reject(new Error(msg));
        }
      } else if (tag === '!done') {
        if (pendingResolver) {
          const r = pendingResolver;
          const rows = pendingRows;
          const trap = pendingTrapError;
          pendingResolver = null;
          pendingRows = [];
          pendingTrapError = null;
          if (trap) {
            r.reject(new Error(trap));
          } else {
            r.resolve({ rows, doneAttrs: attrs });
          }
        }
      }
    };

    socket.on('data', (chunk: Buffer) => {
      if (settled) return;
      buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk]) : chunk;

      // Fast detect if an HTTP server answered a Binary API handshake
      if (
        buffer.length >= 5 &&
        currentWords.length === 0 &&
        buffer.subarray(0, 5).toString('ascii') === 'HTTP/'
      ) {
        failAll(
          new Error(
            'NOT_MIKROTIK_API: Remote port speaks HTTP instead of RouterOS Binary API.'
          )
        );
        return;
      }

      while (buffer.length > 0) {
        const b0 = buffer[0];
        let lenBytes = 1;
        let wordLen = 0;

        if ((b0 & 0x80) === 0) {
          wordLen = b0;
        } else if ((b0 & 0xc0) === 0x80) {
          if (buffer.length < 2) break;
          lenBytes = 2;
          wordLen = ((b0 & 0x3f) << 8) + buffer[1];
        } else if ((b0 & 0xe0) === 0xc0) {
          if (buffer.length < 3) break;
          lenBytes = 3;
          wordLen = ((b0 & 0x1f) << 16) + (buffer[1] << 8) + buffer[2];
        } else if ((b0 & 0xf0) === 0xe0) {
          if (buffer.length < 4) break;
          lenBytes = 4;
          wordLen =
            ((b0 & 0x0f) << 24) +
            (buffer[1] << 16) +
            (buffer[2] << 8) +
            buffer[3];
        } else if (b0 === 0xf0) {
          if (buffer.length < 5) break;
          lenBytes = 5;
          wordLen =
            ((buffer[1] << 24) >>> 0) +
            (buffer[2] << 16) +
            (buffer[3] << 8) +
            buffer[4];
        } else {
          failAll(
            new Error('NOT_MIKROTIK_API: Invalid RouterOS API frame byte.')
          );
          return;
        }

        if (wordLen > 2 * 1024 * 1024) {
          failAll(
            new Error('NOT_MIKROTIK_API: Oversized RouterOS API word frame.')
          );
          return;
        }

        if (buffer.length < lenBytes + wordLen) break;

        if (wordLen === 0) {
          buffer = buffer.subarray(lenBytes);
          const finished = currentWords;
          currentWords = [];
          handleSentence(finished);
        } else {
          const word = buffer
            .subarray(lenBytes, lenBytes + wordLen)
            .toString('utf8');
          buffer = buffer.subarray(lenBytes + wordLen);
          currentWords.push(word);
        }
      }
    });

    const execCmd = (words: string[]): Promise<BinaryCommandResult> =>
      new Promise<BinaryCommandResult>((res, rej) => {
        if (settled || socket.destroyed) {
          rej(new Error('MikroTik API socket is closed.'));
          return;
        }
        pendingRows = [];
        pendingTrapError = null;
        pendingResolver = { resolve: res, reject: rej };
        socket.write(encodeApiSentence(words));
      });

    const connectEvent = isSsl ? 'secureConnect' : 'connect';
    socket.once(connectEvent, async () => {
      try {
        // Authenticate: supports modern RouterOS 6.43+/v7 and legacy pre-6.43 MD5 challenge
        let challengeRet = '';
        try {
          const loginRes = await execCmd([
            '/login',
            `=name=${username}`,
            `=password=${password}`,
          ]);
          if (loginRes.doneAttrs.ret) {
            challengeRet = loginRes.doneAttrs.ret;
          }
        } catch (loginErr) {
          const msg =
            loginErr instanceof Error ? loginErr.message.toLowerCase() : '';
          // Very old RouterOS (< 6.43) rejects =password= in initial /login
          if (
            msg.includes('invalid user name or password') ||
            msg.includes('cannot log in') ||
            msg.includes('authentication')
          ) {
            const legacyPrompt = await execCmd(['/login']).catch(() => null);
            if (legacyPrompt?.doneAttrs?.ret) {
              challengeRet = legacyPrompt.doneAttrs.ret;
            } else {
              throw new Error(
                'MikroTik rejected API username or password (check API permission group).'
              );
            }
          } else {
            throw loginErr;
          }
        }

        if (challengeRet) {
          const challengeBuf = Buffer.from(challengeRet, 'hex');
          const digest = crypto
            .createHash('md5')
            .update(
              Buffer.concat([
                Buffer.from([0x00]),
                Buffer.from(password, 'utf8'),
                challengeBuf,
              ])
            )
            .digest('hex');
          await execCmd([
            '/login',
            `=name=${username}`,
            `=response=00${digest}`,
          ]).catch(() => {
            throw new Error(
              'MikroTik rejected API username or password (check API permission group).'
            );
          });
        }

        const result = await runner(execCmd);
        settled = true;
        try {
          socket.write(encodeApiSentence(['/quit']));
        } catch {
          // ignore
        }
        cleanup();
        resolve(result);
      } catch (err) {
        failAll(err instanceof Error ? err : new Error(String(err)));
      }
    });
  });
}

async function requestMikrotikBinaryFromRest<T>(
  cfg: MikrotikConfig,
  url: URL,
  isSsl: boolean,
  restPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  payload?: Record<string, unknown>,
  timeoutMs = 5500
): Promise<T> {
  return runMikrotikBinarySession(
    url,
    cfg.username,
    cfg.password,
    Boolean(cfg.verifyTls),
    isSsl,
    async (execCmd) => {
      const [rawPath, rawQuery] = restPath.split('?');
      const path = rawPath.replace(/^\/rest/, '');
      const params = new URLSearchParams(rawQuery || '');

      if (method === 'GET') {
        if (path === '/system/resource') {
          const r = await execCmd(['/system/resource/print']);
          return (r.rows[0] || {}) as unknown as T;
        }
        if (path === '/system/identity') {
          const r = await execCmd(['/system/identity/print']);
          return (r.rows[0] || {}) as unknown as T;
        }
        if (path === '/ppp/active') {
          const words = ['/ppp/active/print'];
          const name = params.get('name');
          if (name) words.push(`?name=${name}`);
          const r = await execCmd(words);
          return r.rows as unknown as T;
        }
        if (path === '/ppp/secret') {
          const words = ['/ppp/secret/print'];
          const name = params.get('name');
          if (name) words.push(`?name=${name}`);
          const r = await execCmd(words);
          return r.rows as unknown as T;
        }
        if (path === '/ppp/profile') {
          const r = await execCmd(['/ppp/profile/print']);
          return r.rows as unknown as T;
        }
        const r = await execCmd([`${path}/print`]);
        return r.rows as unknown as T;
      }

      if (method === 'POST') {
        if (path === '/interface/monitor-traffic') {
          const words = ['/interface/monitor-traffic'];
          if (payload?.interface) {
            words.push(`=interface=${String(payload.interface)}`);
          }
          words.push('=once=');
          const r = await execCmd(words);
          return r.rows as unknown as T;
        }
        const cleanBase = path.replace(/\/add$/, '');
        const words = [`${cleanBase}/add`];
        if (payload) {
          for (const [k, v] of Object.entries(payload)) {
            if (v !== undefined && v !== null) {
              words.push(`=${k}=${String(v)}`);
            }
          }
        }
        const r = await execCmd(words);
        return (r.doneAttrs.ret ? { '.id': r.doneAttrs.ret } : null) as T;
      }

      if (method === 'PATCH') {
        const lastSlash = path.lastIndexOf('/');
        const base = path.slice(0, lastSlash);
        const itemId = decodeURIComponent(path.slice(lastSlash + 1));
        const setWords = [`${base}/set`, `=.id=${itemId}`];
        const unsetKeys: string[] = [];

        if (payload) {
          for (const [k, v] of Object.entries(payload)) {
            if (v === undefined || v === null) continue;
            const strVal = String(v);
            if (
              strVal === '' &&
              (k === 'remote-address' ||
                k === 'local-address' ||
                k === 'caller-id' ||
                k === 'rate-limit' ||
                k === 'burst-limit')
            ) {
              unsetKeys.push(k);
            } else {
              setWords.push(`=${k}=${strVal}`);
            }
          }
        }

        if (setWords.length > 2) {
          await execCmd(setWords);
        }
        for (const k of unsetKeys) {
          await execCmd([
            `${base}/unset`,
            `=.id=${itemId}`,
            `=value-name=${k}`,
          ]).catch(async () => {
            await execCmd([`${base}/set`, `=.id=${itemId}`, `=${k}=`]).catch(
              () => {}
            );
          });
        }
        return null as T;
      }

      if (method === 'DELETE') {
        const lastSlash = path.lastIndexOf('/');
        const base = path.slice(0, lastSlash);
        const itemId = decodeURIComponent(path.slice(lastSlash + 1));
        await execCmd([`${base}/remove`, `=.id=${itemId}`]);
        return null as T;
      }

      throw new Error(`Unsupported MikroTik operation: ${method} ${path}`);
    },
    timeoutMs
  );
}

// ==========================================
// RouterOS v7 REST Transport
// ==========================================
function requestMikrotikRest<T>(
  cfg: MikrotikConfig,
  url: URL,
  restPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  payload?: Record<string, unknown>,
  timeoutMs = 5500
): Promise<T> {
  const targetUrl = new URL(`${url.protocol}//${url.host}${restPath}`);
  const auth = Buffer.from(`${cfg.username}:${cfg.password}`, 'utf-8').toString(
    'base64'
  );
  const isHttps = targetUrl.protocol === 'https:';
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
      targetUrl,
      {
        method,
        timeout: timeoutMs,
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
                'MikroTik REST API (/rest/*) returned 404. RouterOS v7.1+ with www/www-ssl enabled is required, or use api://ip:port for RouterOS Native API.'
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
      req.destroy(
        new Error(
          `MikroTik REST connection timed out (${Math.round(timeoutMs / 100) / 10}s).`
        )
      );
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

function isProtocolMismatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('wrong version number') ||
    msg.includes('eproto') ||
    msg.includes('ssl') ||
    msg.includes('tls') ||
    msg.includes('econnreset') ||
    msg.includes('socket hang up') ||
    msg.includes('timed out') ||
    msg.includes('parse error') ||
    msg.includes('hpe_') ||
    msg.includes('not_mikrotik_api')
  );
}

function isAuthOrRouterLogicError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('rejected credentials') ||
    msg.includes('rejected api username') ||
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('404') ||
    msg.includes('mikrotik api returned') ||
    msg.includes('no such item')
  );
}

async function requestMikrotikJsonWithMode<T>(
  cfg: MikrotikConfig,
  restPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  payload?: Record<string, unknown>
): Promise<{ data: T; usedMode: MikrotikTransportMode; detectedHostUrl: string }> {
  if (!cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS host, username, and password are required.');
  }
  const baseUrl = assertSafeRouterUrl(cfg.host, '/');
  const hostKey = baseUrl.host.toLowerCase();

  const runMode = async (
    mode: MikrotikTransportMode,
    timeoutMs: number
  ): Promise<T> => {
    const modeUrl = new URL(`${mode}://${baseUrl.host}`);
    if (mode === 'api' || mode === 'api-ssl') {
      return requestMikrotikBinaryFromRest<T>(
        cfg,
        modeUrl,
        mode === 'api-ssl',
        restPath,
        method,
        payload,
        timeoutMs
      );
    }
    return requestMikrotikRest<T>(
      cfg,
      modeUrl,
      restPath,
      method,
      payload,
      timeoutMs
    );
  };

  if (baseUrl.protocol === 'api:' || baseUrl.protocol === 'api-ssl:') {
    const mode: MikrotikTransportMode =
      baseUrl.protocol === 'api-ssl:' ? 'api-ssl' : 'api';
    const data = await runMode(mode, 6500);
    rememberDetectedTransport(hostKey, mode);
    return { data, usedMode: mode, detectedHostUrl: `${mode}://${baseUrl.host}` };
  }

  // Fast path: reuse previously detected transport for this host:port
  const cachedMode = detectedTransportCache.get(hostKey);
  if (cachedMode) {
    try {
      const data = await runMode(cachedMode, 6500);
      return {
        data,
        usedMode: cachedMode,
        detectedHostUrl: `${cachedMode}://${baseUrl.host}`,
      };
    } catch (err) {
      if (isAuthOrRouterLogicError(err)) throw err;
      detectedTransportCache.delete(hostKey);
    }
  }

  const initialMode: MikrotikTransportMode =
    baseUrl.protocol === 'http:' ? 'http' : 'https';
  const portNum = Number(baseUrl.port) || (initialMode === 'http' ? 80 : 443);

  // Order fallback candidates intelligently based on port & initial scheme
  const candidates: MikrotikTransportMode[] = [initialMode];
  if (portNum === 8728) {
    candidates.unshift('api');
  } else if (portNum === 8729) {
    candidates.unshift('api-ssl');
  } else if (initialMode === 'https') {
    candidates.push('api', 'http', 'api-ssl');
  } else {
    candidates.push('api', 'https', 'api-ssl');
  }

  const uniqueCandidates = Array.from(new Set(candidates));
  let firstError: unknown = null;

  for (let i = 0; i < uniqueCandidates.length; i++) {
    const mode = uniqueCandidates[i];
    const isLast = i === uniqueCandidates.length - 1;
    // Use brisk probe timeout when fallback options remain
    const timeoutMs = uniqueCandidates.length > 1 && !isLast ? 2600 : 5500;
    try {
      const data = await runMode(mode, timeoutMs);
      rememberDetectedTransport(hostKey, mode);
      return {
        data,
        usedMode: mode,
        detectedHostUrl: `${mode}://${baseUrl.host}`,
      };
    } catch (err) {
      if (!firstError) firstError = err;
      // If we hit real credentials/router logic error on the port, don't probe further unless it was NOT_MIKROTIK_API
      if (isAuthOrRouterLogicError(err)) {
        rememberDetectedTransport(hostKey, mode);
        throw err;
      }
      if (!isProtocolMismatchError(err) && isLast) {
        throw err;
      }
    }
  }

  throw firstError instanceof Error
    ? firstError
    : new Error('Failed connecting to MikroTik RouterOS.');
}

async function requestMikrotikJson<T>(
  cfg: MikrotikConfig,
  restPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
  payload?: Record<string, unknown>
): Promise<T> {
  const { data } = await requestMikrotikJsonWithMode<T>(
    cfg,
    restPath,
    method,
    payload
  );
  return data;
}

export async function testMikrotikConnection(cfg: MikrotikConfig): Promise<{
  ok: boolean;
  identity?: string;
  version?: string;
  boardName?: string;
  activePppCount?: number;
  protocol?: string;
  detectedHost?: string;
  message: string;
}> {
  const { data: resource, usedMode, detectedHostUrl } =
    await requestMikrotikJsonWithMode<Record<string, unknown>>(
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
  const protocolLabel =
    usedMode === 'api'
      ? 'RouterOS API'
      : usedMode === 'api-ssl'
        ? 'RouterOS API-SSL'
        : usedMode === 'http'
          ? 'REST HTTP'
          : 'REST HTTPS';

  return {
    ok: true,
    ...(identityName ? { identity: identityName } : {}),
    version,
    ...(boardName ? { boardName } : {}),
    ...(activePppCount !== undefined ? { activePppCount } : {}),
    protocol: protocolLabel,
    detectedHost: detectedHostUrl,
    message: `Connected to MikroTik ${identityName || boardName || 'Router'} (${version}) via ${protocolLabel}${activePppCount !== undefined ? ` · ${activePppCount} active PPPoE session(s)` : ''}`,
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

export async function fetchMikrotikProfileDetails(
  cfg: MikrotikConfig
): Promise<MikrotikPppProfileSummary[]> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS integration is not enabled.');
  }
  const list = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/ppp/profile'
  );
  if (!Array.isArray(list)) return [];
  return list
    .map((row) => ({
      id: String(row?.['.id'] || row?.id || '').trim(),
      name: String(row?.name || '').trim(),
      ...(row?.['rate-limit'] ? { rateLimit: String(row['rate-limit']).trim() } : {}),
      ...(row?.['local-address']
        ? { localAddress: String(row['local-address']).trim() }
        : {}),
      ...(row?.['remote-address']
        ? { remoteAddress: String(row['remote-address']).trim() }
        : {}),
      ...(row?.['only-one'] ? { onlyOne: String(row['only-one']).trim() } : {}),
      ...(row?.comment ? { comment: String(row.comment).trim().slice(0, 160) } : {}),
    }))
    .filter((p) => Boolean(p.name));
}

export async function listMikrotikProfiles(cfg: MikrotikConfig): Promise<string[]> {
  const details = await fetchMikrotikProfileDetails(cfg);
  const names = new Set<string>();
  for (const row of details) {
    if (row.name && row.name !== 'default-encryption') {
      names.add(row.name);
    }
  }
  if (details.some((r) => r.name === 'default-encryption')) {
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

export async function fetchMikrotikSecretsWithStatus(
  cfg: MikrotikConfig
): Promise<{
  secrets: MikrotikPppSecretSummary[];
  profiles: MikrotikPppProfileSummary[];
  activeCount: number;
}> {
  const [secrets, activeSessions, profiles] = await Promise.all([
    fetchMikrotikSecrets(cfg),
    fetchMikrotikActiveSessions(cfg).catch(() => []),
    fetchMikrotikProfileDetails(cfg).catch(() => []),
  ]);
  const activeMap = new Map<string, MikrotikActiveSessionSummary>();
  for (const sess of activeSessions) {
    activeMap.set(sess.name.trim().toLowerCase(), sess);
  }
  const enriched = secrets.map((sec) => {
    const active = activeMap.get(sec.name.trim().toLowerCase());
    return {
      ...sec,
      online: Boolean(active),
      ...(active?.address ? { activeIp: active.address } : {}),
      ...(active?.uptime ? { activeUptime: active.uptime } : {}),
      ...(active?.callerId ? { activeCallerId: active.callerId } : {}),
    };
  });
  return {
    secrets: enriched,
    profiles,
    activeCount: activeSessions.length,
  };
}

export async function upsertMikrotikSecret(
  cfg: MikrotikConfig,
  params: {
    username: string;
    previousUsername?: string;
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
  const prevUser = String(params.previousUsername || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser) {
    throw new Error('PPPoE username is required.');
  }

  let existing = prevUser ? await findSecretRecord(cfg, prevUser) : null;
  if (!existing) {
    existing = await findSecretRecord(cfg, cleanUser);
  }

  const payload: Record<string, unknown> = {};
  if (existing && prevUser && prevUser.toLowerCase() !== cleanUser.toLowerCase()) {
    payload.name = cleanUser;
  }
  if (params.password !== undefined && params.password.trim()) {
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
  if (params.callerId !== undefined) {
    payload['caller-id'] = params.callerId.trim().slice(0, 64);
  }
  if (params.remoteAddress !== undefined) {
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
    const shouldDisconnectActive =
      params.disabled ||
      (params.profile && params.profile !== existing.profile) ||
      Boolean(payload.name) ||
      Boolean(payload.password);
    if (shouldDisconnectActive) {
      const targetActiveUser = prevUser || cleanUser;
      const activeIds = await findActivePppIds(cfg, targetActiveUser);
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
      ...(params.callerId?.trim() ? { 'caller-id': params.callerId.trim() } : {}),
      ...(params.remoteAddress?.trim()
        ? { 'remote-address': params.remoteAddress.trim() }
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

export async function fetchMikrotikIpPools(
  cfg: MikrotikConfig
): Promise<MikrotikIpPoolSummary[]> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    return [];
  }
  const rows = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/ip/pool'
  ).catch(() => []);
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      id: String(r?.['.id'] || r?.id || '').trim(),
      name: String(r?.name || '').trim(),
      ranges: String(r?.ranges || '').trim(),
    }))
    .filter((p) => Boolean(p.name));
}

export async function fetchMikrotikRouterHealth(
  cfg: MikrotikConfig
): Promise<MikrotikRouterHealth> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS integration is not enabled.');
  }
  const [resource, identity, active, secrets, profiles, ipPools] =
    await Promise.all([
      requestMikrotikJson<Record<string, unknown>>(cfg, '/rest/system/resource'),
      requestMikrotikJson<Record<string, unknown>>(
        cfg,
        '/rest/system/identity'
      ).catch(() => ({} as Record<string, unknown>)),
      fetchMikrotikActiveSessions(cfg).catch(() => []),
      fetchMikrotikSecrets(cfg).catch(() => []),
      fetchMikrotikProfileDetails(cfg).catch(() => []),
      fetchMikrotikIpPools(cfg).catch(() => []),
    ]);

  const toMb = (val: unknown) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(n / (1024 * 1024));
  };

  return {
    identity: String(identity?.name || 'MikroTik'),
    version: String(resource?.version || 'RouterOS'),
    boardName: String(resource?.['board-name'] || 'RouterBoard'),
    ...(resource?.['architecture-name']
      ? { architecture: String(resource['architecture-name']) }
      : {}),
    ...(resource?.uptime ? { uptime: String(resource.uptime) } : {}),
    cpuLoad: Math.max(0, Math.min(100, Number(resource?.['cpu-load'] || 0))),
    cpuCount: Math.max(1, Number(resource?.['cpu-count'] || 1)),
    freeMemoryMb: toMb(resource?.['free-memory']),
    totalMemoryMb: toMb(resource?.['total-memory']),
    activePppCount: active.length,
    totalSecretsCount: secrets.length,
    profileCount: profiles.length,
    ipPools,
  };
}

export async function upsertMikrotikProfile(
  cfg: MikrotikConfig,
  params: {
    name: string;
    previousName?: string;
    rateLimit?: string;
    localAddress?: string;
    remoteAddress?: string;
    onlyOne?: 'yes' | 'no' | 'default';
    comment?: string;
  }
): Promise<{ created: boolean; updated: boolean; message: string }> {
  const cleanName = String(params.name || '').trim().slice(0, 80);
  const prevName = String(params.previousName || '').trim().slice(0, 80);
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanName) {
    throw new Error('PPP Profile name is required.');
  }

  const allProfiles = await fetchMikrotikProfileDetails(cfg);
  const existing =
    (prevName
      ? allProfiles.find(
          (p) => p.name.toLowerCase() === prevName.toLowerCase()
        )
      : undefined) ||
    allProfiles.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());

  const payload: Record<string, unknown> = {};
  if (existing && prevName && prevName.toLowerCase() !== cleanName.toLowerCase()) {
    payload.name = cleanName;
  }
  if (params.rateLimit !== undefined) {
    payload['rate-limit'] = params.rateLimit.trim().slice(0, 80);
  }
  if (params.localAddress !== undefined) {
    payload['local-address'] = params.localAddress.trim().slice(0, 64);
  }
  if (params.remoteAddress !== undefined) {
    payload['remote-address'] = params.remoteAddress.trim().slice(0, 80);
  }
  if (params.onlyOne) {
    payload['only-one'] = params.onlyOne;
  }
  if (params.comment !== undefined) {
    payload.comment = params.comment.trim().slice(0, 160);
  }

  if (existing) {
    await requestMikrotikJson(
      cfg,
      `/rest/ppp/profile/${encodeURIComponent(existing.id)}`,
      'PATCH',
      payload
    );
    return {
      created: false,
      updated: true,
      message: `Updated MikroTik PPP profile "${cleanName}".`,
    };
  }

  const addPayload: Record<string, unknown> = {
    name: cleanName,
    ...(params.rateLimit?.trim()
      ? { 'rate-limit': params.rateLimit.trim().slice(0, 80) }
      : {}),
    ...(params.localAddress?.trim()
      ? { 'local-address': params.localAddress.trim().slice(0, 64) }
      : {}),
    ...(params.remoteAddress?.trim()
      ? { 'remote-address': params.remoteAddress.trim().slice(0, 80) }
      : {}),
    ...(params.onlyOne ? { 'only-one': params.onlyOne } : {}),
    ...(params.comment?.trim()
      ? { comment: params.comment.trim().slice(0, 160) }
      : {}),
  };

  try {
    await requestMikrotikJson(cfg, '/rest/ppp/profile/add', 'POST', addPayload);
  } catch {
    await requestMikrotikJson(cfg, '/rest/ppp/profile', 'POST', addPayload);
  }
  return {
    created: true,
    updated: false,
    message: `Created MikroTik PPP profile "${cleanName}".`,
  };
}

export async function deleteMikrotikProfile(
  cfg: MikrotikConfig,
  profileName: string
): Promise<{ ok: boolean; message: string }> {
  const cleanName = String(profileName || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanName) {
    throw new Error('PPP Profile name is required.');
  }
  if (cleanName === 'default' || cleanName === 'default-encryption') {
    throw new Error('Built-in RouterOS profiles cannot be deleted.');
  }
  const all = await fetchMikrotikProfileDetails(cfg);
  const match = all.find(
    (p) => p.name.toLowerCase() === cleanName.toLowerCase()
  );
  if (!match) {
    return { ok: true, message: `Profile "${cleanName}" not found on MikroTik.` };
  }
  await requestMikrotikJson(
    cfg,
    `/rest/ppp/profile/${encodeURIComponent(match.id)}`,
    'DELETE'
  );
  return {
    ok: true,
    message: `Deleted PPP profile "${cleanName}" from MikroTik.`,
  };
}

export async function monitorMikrotikPppoeTraffic(
  cfg: MikrotikConfig,
  username: string
): Promise<MikrotikTrafficSample> {
  const cleanUser = String(username || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanUser) {
    throw new Error('PPPoE username is required.');
  }
  const ifaceCandidate = cleanUser.startsWith('<pppoe-')
    ? cleanUser
    : `<pppoe-${cleanUser}>`;

  let rows = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/interface/monitor-traffic',
    'POST',
    { interface: ifaceCandidate, once: '' }
  ).catch(() => [] as Array<Record<string, unknown>>);

  if (!Array.isArray(rows) || rows.length === 0) {
    // Fallback without angle brackets (if custom interface name)
    rows = await requestMikrotikJson<Array<Record<string, unknown>>>(
      cfg,
      '/rest/interface/monitor-traffic',
      'POST',
      { interface: `pppoe-${cleanUser}`, once: '' }
    ).catch(() => [] as Array<Record<string, unknown>>);
  }

  const sample = Array.isArray(rows) && rows[0] ? rows[0] : null;
  if (!sample) {
    throw new Error(
      `Active interface ${ifaceCandidate} not found on MikroTik (user may be offline).`
    );
  }

  return {
    username: cleanUser,
    interfaceName: String(sample.name || ifaceCandidate),
    rxBitsPerSecond: Math.max(0, Number(sample['rx-bits-per-second'] || 0)),
    txBitsPerSecond: Math.max(0, Number(sample['tx-bits-per-second'] || 0)),
    rxPacketsPerSecond: Math.max(
      0,
      Number(sample['rx-packets-per-second'] || 0)
    ),
    txPacketsPerSecond: Math.max(
      0,
      Number(sample['tx-packets-per-second'] || 0)
    ),
    sampledAt: new Date().toISOString(),
  };
}

export async function fetchMikrotikLogs(
  cfg: MikrotikConfig,
  limit = 60
): Promise<MikrotikLogEntry[]> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  const rows = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/log'
  );
  if (!Array.isArray(rows)) return [];
  const cleanLimit = Math.max(10, Math.min(200, Math.round(limit)));
  const sliced = rows.slice(-cleanLimit).reverse();
  return sliced.map((r, idx) => ({
    id: String(r?.['.id'] || r?.id || `log_${idx}`).trim(),
    time: String(r?.time || '').trim(),
    topics: String(r?.topics || '').trim(),
    message: String(r?.message || '').trim(),
  }));
}

export async function fetchMikrotikSimpleQueues(
  cfg: MikrotikConfig
): Promise<MikrotikSimpleQueueSummary[]> {
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS integration is not enabled.');
  }
  const rows = await requestMikrotikJson<Array<Record<string, unknown>>>(
    cfg,
    '/rest/queue/simple'
  );
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      id: String(r?.['.id'] || r?.id || '').trim(),
      name: String(r?.name || '').trim(),
      target: String(r?.target || '').trim(),
      maxLimit: String(r?.['max-limit'] || '').trim(),
      ...(r?.['burst-limit']
        ? { burstLimit: String(r['burst-limit']).trim() }
        : {}),
      ...(r?.priority ? { priority: String(r.priority).trim() } : {}),
      ...(r?.bytes ? { bytes: String(r.bytes).trim() } : {}),
      disabled:
        r?.disabled === true ||
        String(r?.disabled || '').toLowerCase() === 'true',
      ...(r?.comment ? { comment: String(r.comment).trim().slice(0, 160) } : {}),
    }))
    .filter((q) => Boolean(q.name));
}

export async function upsertMikrotikSimpleQueue(
  cfg: MikrotikConfig,
  params: {
    id?: string;
    name: string;
    previousName?: string;
    target: string;
    maxLimit: string;
    burstLimit?: string;
    disabled?: boolean;
    comment?: string;
  }
): Promise<{ created: boolean; updated: boolean; message: string }> {
  const cleanName = String(params.name || '').trim().slice(0, 80);
  const cleanTarget = String(params.target || '').trim().slice(0, 80);
  const cleanMaxLimit = String(params.maxLimit || '').trim().slice(0, 60);
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanName || !cleanTarget || !cleanMaxLimit) {
    throw new Error('Queue name, target IP/CIDR, and max-limit (e.g. 20M/20M) are required.');
  }

  const allQueues = await fetchMikrotikSimpleQueues(cfg).catch(() => []);
  const prevName = String(params.previousName || '').trim().toLowerCase();
  const existing =
    (params.id ? allQueues.find((q) => q.id === params.id) : undefined) ||
    (prevName ? allQueues.find((q) => q.name.toLowerCase() === prevName) : undefined) ||
    allQueues.find((q) => q.name.toLowerCase() === cleanName.toLowerCase());

  if (existing) {
    const patch: Record<string, unknown> = {
      name: cleanName,
      target: cleanTarget,
      'max-limit': cleanMaxLimit,
      ...(params.burstLimit !== undefined
        ? { 'burst-limit': params.burstLimit.trim().slice(0, 60) }
        : {}),
      ...(typeof params.disabled === 'boolean'
        ? { disabled: params.disabled ? 'true' : 'false' }
        : {}),
      ...(params.comment !== undefined
        ? { comment: params.comment.trim().slice(0, 160) }
        : {}),
    };
    await requestMikrotikJson(
      cfg,
      `/rest/queue/simple/${encodeURIComponent(existing.id)}`,
      'PATCH',
      patch
    );
    return {
      created: false,
      updated: true,
      message: `Updated Simple Queue "${cleanName}".`,
    };
  }

  const addPayload: Record<string, unknown> = {
    name: cleanName,
    target: cleanTarget,
    'max-limit': cleanMaxLimit,
    disabled: params.disabled ? 'true' : 'false',
    ...(params.burstLimit?.trim()
      ? { 'burst-limit': params.burstLimit.trim().slice(0, 60) }
      : {}),
    ...(params.comment?.trim()
      ? { comment: params.comment.trim().slice(0, 160) }
      : {}),
  };

  try {
    await requestMikrotikJson(cfg, '/rest/queue/simple/add', 'POST', addPayload);
  } catch {
    await requestMikrotikJson(cfg, '/rest/queue/simple', 'POST', addPayload);
  }

  return {
    created: true,
    updated: false,
    message: `Created Simple Queue "${cleanName}" (${cleanTarget} -> ${cleanMaxLimit}).`,
  };
}

export async function deleteMikrotikSimpleQueue(
  cfg: MikrotikConfig,
  idOrName: string
): Promise<{ ok: boolean; message: string }> {
  const cleanKey = String(idOrName || '').trim();
  if (!cfg.enabled || !cfg.host || !cfg.username || !cfg.password) {
    throw new Error('MikroTik RouterOS is not configured.');
  }
  if (!cleanKey) throw new Error('Queue ID or name is required.');
  const all = await fetchMikrotikSimpleQueues(cfg);
  const match = all.find(
    (q) => q.id === cleanKey || q.name.toLowerCase() === cleanKey.toLowerCase()
  );
  if (!match) {
    return { ok: true, message: `Queue "${cleanKey}" not found on MikroTik.` };
  }
  await requestMikrotikJson(
    cfg,
    `/rest/queue/simple/${encodeURIComponent(match.id)}`,
    'DELETE'
  );
  return {
    ok: true,
    message: `Removed Simple Queue "${match.name}" from MikroTik.`,
  };
}




