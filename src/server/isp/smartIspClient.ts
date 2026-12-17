import dns from 'dns/promises';
import net from 'net';
import type {
  SmartIspConfig,
  SmartIspCustomerRecord,
} from '../../shared/types.ts';
import { normalizePhoneKey } from '../campaign/campaignTools.ts';
import { parseCampaignSpreadsheet } from '../campaign/spreadsheet.ts';

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

const SOFTWARE_CLIENT_PATHS: Record<SmartIspConfig['softwareType'], string[]> = {
  smartisp: [
    '/client-accounts.php',
    '/client-list.php?protocolType=pppoe',
    '/client-list.php',
    '/client-list',
    '/clients',
    '/client/list',
    '/admin/clients',
    '/admin/client-list',
    '/billing/clients',
    '/billing/due',
    '/customers',
    '/api/clients',
  ],
  radiusmanager: [
    '/admin.php?cont=list_users',
    '/admin/users',
    '/users',
    '/clients',
    '/api/users',
  ],
  isp_digital: [
    '/customers',
    '/customer-list',
    '/clients',
    '/billing/due',
    '/admin/customers',
    '/api/customers',
  ],
  custom: [
    '/clients',
    '/client-list',
    '/customers',
    '/customer-list',
    '/users',
    '/billing/clients',
    '/api/clients',
    '/api/v1/clients',
  ],
};

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface CachedSession {
  panelOrigin: string;
  username: string;
  cookies: Map<string, string>;
  createdAt: number;
}

const sessionCache = new Map<string, CachedSession>();
const SESSION_TTL_MS = 20 * 60 * 1000;

export function clearSmartIspSession(uid: string): void {
  sessionCache.delete(uid);
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to a private, loopback,
 * link-local, metadata, or reserved range that must NEVER be fetched server-side.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (!clean) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (clean.startsWith('::ffff:')) {
    const v4 = clean.slice(7);
    if (net.isIPv4(v4)) return isPrivateOrReservedIp(v4);
  }

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(clean)) return true; // link-local fe80::/10
    if (clean.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

/**
 * Validates that a user-provided SmartISP panel URL targets a public external host
 * and does not resolve to localhost, private LAN, or cloud metadata IPs.
 */
export async function assertSafeSmartIspUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(
      'Invalid SmartISP panel URL. Include https:// or http:// (e.g. https://billing.yourisp.com).'
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// SmartISP URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Do not embed credentials inside the URL.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error(
      'Localhost or internal network URLs are not permitted for SmartISP sync.'
    );
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(
        'Private or loopback IP addresses cannot be accessed from the cloud server.'
      );
    }
    return parsed;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve SmartISP hostname "${host}".`);
  }

  if (!addresses || addresses.length === 0) {
    throw new Error(`No DNS records found for "${host}".`);
  }
  for (const addr of addresses) {
    if (isPrivateOrReservedIp(addr.address)) {
      throw new Error(
        `SmartISP hostname "${host}" resolves to a private or restricted IP address.`
      );
    }
  }

  return parsed;
}

function collectSetCookies(res: Response, jar: Map<string, string>): void {
  const headersAny = res.headers as unknown as {
    getSetCookie?: () => string[];
  };
  let rawCookies: string[] = [];
  if (typeof headersAny.getSetCookie === 'function') {
    rawCookies = headersAny.getSetCookie();
  } else {
    const single = res.headers.get('set-cookie');
    if (single) rawCookies = single.split(/,(?=\s*[A-Za-z0-9_\-]+=)/);
  }
  for (const line of rawCookies) {
    const firstPart = line.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eq = firstPart.indexOf('=');
    if (eq <= 0) continue;
    const key = firstPart.slice(0, eq).trim();
    const val = firstPart.slice(eq + 1).trim();
    if (key) jar.set(key, val);
  }
}

function serializeCookies(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function readBoundedBuffer(res: Response): Promise<Buffer> {
  const reader = res.body?.getReader();
  if (!reader) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MAX_RESPONSE_BYTES) {
      throw new Error('SmartISP response exceeded 8 MB size limit.');
    }
    return Buffer.from(ab);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        throw new Error('SmartISP response exceeded 8 MB size limit.');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks);
}

interface SafeFetchResult {
  status: number;
  finalUrl: string;
  contentType: string;
  buffer: Buffer;
  text: string;
}

async function safeSessionFetch(
  targetUrl: string,
  jar: Map<string, string>,
  init: {
    method?: 'GET' | 'POST';
    body?: string;
    headers?: Record<string, string>;
  } = {}
): Promise<SafeFetchResult> {
  let currentUrl = targetUrl;
  let method = init.method || 'GET';
  let body = init.body;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeSmartIspUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let res: Response;
    try {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept:
          'text/html,application/xhtml+xml,application/json,text/csv,*/*;q=0.8',
        ...(init.headers || {}),
      };
      const cookieHeader = serializeCookies(jar);
      if (cookieHeader) headers.Cookie = cookieHeader;

      res = await fetch(currentUrl, {
        method,
        headers,
        body: method === 'POST' ? body : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(
          'SmartISP panel timed out (15s). Verify the URL is reachable from the internet.'
        );
      }
      throw new Error(
        `Could not connect to SmartISP panel: ${
          err instanceof Error ? err.message : 'network error'
        }`
      );
    }
    clearTimeout(timer);

    collectSetCookies(res, jar);

    if (
      res.status >= 300 &&
      res.status < 400 &&
      res.headers.get('location')
    ) {
      const loc = res.headers.get('location')!;
      currentUrl = new URL(loc, currentUrl).toString();
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        method = 'GET';
        body = undefined;
      }
      continue;
    }

    const buffer = await readBoundedBuffer(res);
    const contentType = res.headers.get('content-type') || '';
    const text = buffer.toString('utf-8');
    return {
      status: res.status,
      finalUrl: currentUrl,
      contentType,
      buffer,
      text,
    };
  }

  throw new Error('SmartISP panel redirected too many times.');
}

function detectBotChallenge(html: string): string | null {
  const lower = html.toLowerCase();
  if (
    lower.includes('cf-browser-verification') ||
    lower.includes('just a moment...') ||
    lower.includes('challenges.cloudflare.com')
  ) {
    return 'Cloudflare bot protection is active on this SmartISP login page. Whitelist our server IP or use the ISP Billing Webhook instead.';
  }
  if (
    lower.includes('g-recaptcha') ||
    lower.includes('recaptcha/api.js') ||
    lower.includes('h-captcha')
  ) {
    return 'This SmartISP login page requires a CAPTCHA (reCAPTCHA/hCaptcha) which blocks automated login. Disable CAPTCHA for a read-only staff role or use the ISP Billing Webhook.';
  }
  return null;
}

interface ParsedLoginForm {
  actionUrl: string;
  usernameField: string;
  passwordField: string;
  hiddenFields: Record<string, string>;
  csrfToken: string | null;
}

function extractAttr(tag: string, name: string): string | null {
  const re = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    'i'
  );
  const m = tag.match(re);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function parseLoginForm(html: string, pageUrl: string): ParsedLoginForm {
  const forms = html.match(/<form\b[\s\S]*?<\/form>/gi) || [];
  let targetForm =
    forms.find((f) => /type\s*=\s*["']?password/i.test(f)) || forms[0] || html;

  const formTagMatch = targetForm.match(/<form\b[^>]*>/i);
  const rawAction = formTagMatch ? extractAttr(formTagMatch[0], 'action') : null;
  const actionUrl = rawAction
    ? new URL(rawAction, pageUrl).toString()
    : pageUrl;

  const hiddenFields: Record<string, string> = {};
  let usernameField = 'username';
  let passwordField = 'password';
  let foundUserField = false;

  const inputs = targetForm.match(/<input\b[^>]*>/gi) || [];
  for (const inp of inputs) {
    const type = (extractAttr(inp, 'type') || 'text').toLowerCase();
    const name = extractAttr(inp, 'name');
    const value = extractAttr(inp, 'value') ?? '';
    if (!name) continue;

    if (type === 'hidden') {
      hiddenFields[name] = value;
    } else if (type === 'password') {
      passwordField = name;
    } else if (
      !foundUserField &&
      (type === 'text' || type === 'email' || type === 'tel') &&
      /user|email|login|phone|mobile|id|name/i.test(name)
    ) {
      usernameField = name;
      foundUserField = true;
    }
  }

  // Fallback if first visible text/email input wasn't matched by name heuristic
  if (!foundUserField) {
    for (const inp of inputs) {
      const type = (extractAttr(inp, 'type') || 'text').toLowerCase();
      const name = extractAttr(inp, 'name');
      if (name && (type === 'email' || type === 'text')) {
        usernameField = name;
        break;
      }
    }
  }

  const metaCsrfMatch = html.match(
    /<meta\b[^>]*name\s*=\s*["']csrf-token["'][^>]*>/i
  );
  const metaCsrf = metaCsrfMatch ? extractAttr(metaCsrfMatch[0], 'content') : null;
  const csrfToken =
    hiddenFields._token ||
    hiddenFields.csrf_token ||
    hiddenFields.csrfmiddlewaretoken ||
    metaCsrf ||
    null;

  return {
    actionUrl,
    usernameField,
    passwordField,
    hiddenFields,
    csrfToken,
  };
}

function looksLikeLoginPage(html: string, finalUrl: string): boolean {
  const hasPasswordInput = /<input\b[^>]*type\s*=\s*["']?password["']?/i.test(
    html
  );
  if (!hasPasswordInput) return false;
  const lowerUrl = finalUrl.toLowerCase();
  if (lowerUrl.includes('/login') || lowerUrl.includes('/signin')) return true;
  const lower = html.toLowerCase();
  return (
    lower.includes('invalid') ||
    lower.includes('incorrect') ||
    lower.includes('wrong password') ||
    lower.includes('credentials do not match') ||
    lower.includes('sign in') ||
    lower.includes('log in')
  );
}

/**
 * Authenticates against a SmartISP web panel using a cookie jar & CSRF extraction.
 */
export async function loginToSmartIspPanel(
  uid: string,
  cfg: SmartIspConfig,
  forceRefresh = false
): Promise<{
  cookies: Map<string, string>;
  panelOrigin: string;
  landingUrl: string;
  landingHtml: string;
}> {
  if (!cfg.panelUrl.trim()) {
    throw new Error('Enter your SmartISP Panel URL first.');
  }
  if (!cfg.username.trim() || !cfg.password) {
    throw new Error('Enter your SmartISP staff username and password.');
  }

  const baseUrl = await assertSafeSmartIspUrl(cfg.panelUrl);
  const panelOrigin = baseUrl.origin;

  if (!forceRefresh) {
    const cached = sessionCache.get(uid);
    if (
      cached &&
      cached.panelOrigin === panelOrigin &&
      cached.username === cfg.username &&
      Date.now() - cached.createdAt < SESSION_TTL_MS &&
      cached.cookies.size > 0
    ) {
      return {
        cookies: cached.cookies,
        panelOrigin,
        landingUrl: panelOrigin,
        landingHtml: '',
      };
    }
  }

  const jar = new Map<string, string>();
  const loginPath = cfg.loginPath?.trim() || '/login';
  const loginUrl = new URL(loginPath, baseUrl).toString();

  let loginPage = await safeSessionFetch(loginUrl, jar, { method: 'GET' });
  if (loginPage.status === 404 && loginPath !== '/') {
    loginPage = await safeSessionFetch(baseUrl.toString(), jar, {
      method: 'GET',
    });
  }

  const challenge = detectBotChallenge(loginPage.text);
  if (challenge) throw new Error(challenge);

  const form = parseLoginForm(loginPage.text, loginPage.finalUrl);
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(form.hiddenFields)) {
    params.set(k, v);
  }
  params.set(form.usernameField, cfg.username.trim());
  params.set(form.passwordField, cfg.password);

  const xsrfCookie = jar.get('XSRF-TOKEN');
  const postHeaders: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Origin: panelOrigin,
    Referer: loginPage.finalUrl,
  };
  if (form.csrfToken) {
    postHeaders['X-CSRF-TOKEN'] = form.csrfToken;
  } else if (xsrfCookie) {
    try {
      postHeaders['X-XSRF-TOKEN'] = decodeURIComponent(xsrfCookie);
    } catch {
      postHeaders['X-XSRF-TOKEN'] = xsrfCookie;
    }
  }

  const afterLogin = await safeSessionFetch(form.actionUrl, jar, {
    method: 'POST',
    body: params.toString(),
    headers: postHeaders,
  });

  const postChallenge = detectBotChallenge(afterLogin.text);
  if (postChallenge) throw new Error(postChallenge);

  if (afterLogin.status === 401 || afterLogin.status === 403) {
    throw new Error(
      `SmartISP rejected login (HTTP ${afterLogin.status}). Check username/password or Login Path.`
    );
  }
  if (looksLikeLoginPage(afterLogin.text, afterLogin.finalUrl)) {
    throw new Error(
      'SmartISP login did not complete — check your username, password, and Login Path (e.g. /login or /admin/login).'
    );
  }

  sessionCache.set(uid, {
    panelOrigin,
    username: cfg.username,
    cookies: jar,
    createdAt: Date.now(),
  });

  return {
    cookies: jar,
    panelOrigin,
    landingUrl: afterLogin.finalUrl,
    landingHtml: afterLogin.text,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    });
}

function stripHtmlNonRenderedSections(html: string): string {
  const raw = String(html || '');
  const withoutScripts = raw
    .replace(
      /<script(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*[^/])?>[\s\S]*?<\/script>/gi,
      ' '
    )
    .replace(/<style(?:\s+[^>]*)?>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript(?:\s+[^>]*)?>[\s\S]*?<\/noscript>/gi, ' ');
  const withoutComments = withoutScripts.replace(/<!--[\s\S]*?-->/g, ' ');
  if (withoutScripts.length > 1000 && withoutComments.length < withoutScripts.length * 0.1) {
    return withoutScripts;
  }
  return withoutComments;
}

function looksLikeJsCodeFragment(val: string): boolean {
  const s = String(val || '').trim();
  if (!s) return false;
  return (
    /escHtml\s*\(/i.test(s) ||
    /['"]\s*\+\s*[a-zA-Z_$]/.test(s) ||
    /[a-zA-Z_$][\w.]*\s*\+\s*['"]/.test(s) ||
    /\$\{[^}]+\}/.test(s) ||
    /=>|\bfunction\s*\(/.test(s)
  );
}

function cleanDisplayValue(val?: string): string {
  const s = String(val || '').trim();
  if (!s) return '';
  if (looksLikeJsCodeFragment(s)) return '';
  if (/^(?:-|—|--|n\/a|na|null|undefined|loading\.{0,3})$/i.test(s)) return '';
  return s;
}

function stripHtmlTags(cellHtml: string): string {
  return decodeHtmlEntities(
    cellHtml
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCustomerStatus(
  raw: string,
  remainingDays: number | null
): 'active' | 'expired' | 'disabled' | 'unknown' {
  const lower = raw.toLowerCase();
  if (/expir|due|unpaid|overdue|inactive|suspend/.test(lower)) return 'expired';
  if (/disabl|left|disconnect|cancel|off|block/.test(lower)) return 'disabled';
  if (/active|paid|online|running|enable/.test(lower)) return 'active';
  if (typeof remainingDays === 'number' && remainingDays <= 0) return 'expired';
  if (typeof remainingDays === 'number' && remainingDays > 0) return 'active';
  return 'unknown';
}

function parseRemainingDaysVal(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const m = String(raw).match(/-?\d+/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function extractPhoneFromText(raw: string): string {
  const cleaned = raw.replace(/[^\d+]/g, '');
  if (cleaned.length >= 9 && cleaned.length <= 16) return cleaned;
  const match = raw.match(/(?:\+?88)?01[3-9]\d{8}/);
  return match ? match[0] : '';
}

function inferStatusFromHtmlOrText(
  rawHtml: string,
  remainingDays: number | null
): 'active' | 'expired' | 'disabled' | 'unknown' {
  const lowerHtml = String(rawHtml || '').toLowerCase();
  const stripped = stripHtmlTags(rawHtml);
  const byText = normalizeCustomerStatus(stripped, null);
  if (byText !== 'unknown') return byText;
  if (/badge-danger|text-danger|bg-danger/.test(lowerHtml)) return 'expired';
  if (/badge-secondary|badge-dark|text-muted/.test(lowerHtml)) return 'disabled';
  if (/badge-success|text-success|bg-success/.test(lowerHtml)) return 'active';
  return normalizeCustomerStatus('', remainingDays);
}

function normalizeOnlineStatus(
  rawHtmlOrBool: unknown
): 'online' | 'offline' | 'unknown' {
  if (rawHtmlOrBool === true || rawHtmlOrBool === 1) return 'online';
  if (rawHtmlOrBool === false || rawHtmlOrBool === 0) return 'offline';
  const raw = String(rawHtmlOrBool ?? '').trim();
  if (!raw) return 'unknown';
  const text = stripHtmlTags(raw).toLowerCase();
  const html = raw.toLowerCase();

  if (/\boffline\b|\bdisconnect(?:ed)?\b|\bnot\s*connected\b|\binactive\b|\bdown\b/.test(text)) {
    return 'offline';
  }
  if (/\bonline\b|\bconnected\b|\brunning\b|\bup\b/.test(text)) {
    return 'online';
  }
  if (text === '1' || text === 'true' || text === 'yes') return 'online';
  if (text === '0' || text === 'false' || text === 'no') return 'offline';

  if (/status-offline|user-offline|is-offline|dot-red|badge-danger|text-danger|bg-danger/.test(html)) {
    return 'offline';
  }
  if (/status-online|user-online|is-online|dot-green|badge-success|text-success|bg-success/.test(html)) {
    return 'online';
  }
  return 'unknown';
}

function normalizeOnuStatus(
  rawHtmlOrBool: unknown
): 'online' | 'offline' | 'los' | 'power_off' | 'unknown' {
  if (rawHtmlOrBool === true || rawHtmlOrBool === 1) return 'online';
  if (rawHtmlOrBool === false || rawHtmlOrBool === 0) return 'offline';
  const raw = String(rawHtmlOrBool ?? '').trim();
  if (!raw) return 'unknown';
  const text = stripHtmlTags(raw).toLowerCase();
  const html = raw.toLowerCase();

  if (/\blos\b|red\s*light|fiber\s*cut|wire\s*down|link\s*loss|no\s*signal/.test(text)) {
    return 'los';
  }
  if (/power[\s_-]*off|dying[\s_-]*gasp|unplugged|no\s*power/.test(text)) {
    return 'power_off';
  }
  if (/\boffline\b|\bdown\b|\bdisconnect(?:ed)?\b|\binactive\b|\bfalse\b|^0$/.test(text)) {
    return 'offline';
  }
  if (/\bonline\b|\bup\b|\bworking\b|\bnormal\b|\bconnected\b|\btrue\b|^1$/.test(text)) {
    return 'online';
  }
  if (/badge-danger|text-danger|bg-danger/.test(html)) return 'offline';
  if (/badge-warning|text-warning|bg-warning/.test(html)) return 'los';
  if (/badge-success|text-success|bg-success/.test(html)) return 'online';
  return 'unknown';
}

export function parseOnuDbmValue(raw?: string): number | undefined {
  if (!raw) return undefined;
  const clean = stripHtmlTags(raw);
  const m = clean.match(/(-?\d{1,2}(?:\.\d{1,2})?)\s*dBm/i);
  if (m) {
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= -50 && n <= 10 ? n : undefined;
  }
  const numOnly = clean.match(/^(-?\d{1,2}(?:\.\d{1,2})?)$/);
  if (numOnly) {
    const n = Number(numOnly[1]);
    return Number.isFinite(n) && n >= -50 && n <= 10 ? n : undefined;
  }
  return undefined;
}

export function parseOnuDistanceMeters(raw?: string): number | undefined {
  if (!raw) return undefined;
  const clean = stripHtmlTags(raw).trim();
  const kmMatch = clean.match(/(\d+(?:\.\d+)?)\s*km\b/i);
  if (kmMatch) {
    const n = Number(kmMatch[1]) * 1000;
    return Number.isFinite(n) ? Math.round(n) : undefined;
  }
  const mMatch = clean.match(/(\d+(?:\.\d+)?)\s*m?\b/i);
  if (mMatch) {
    const n = Number(mMatch[1]);
    return Number.isFinite(n) ? Math.round(n) : undefined;
  }
  return undefined;
}

function extractOnuPowerText(raw: string): string | undefined {
  const clean = stripHtmlTags(raw);
  if (!clean || looksLikeJsCodeFragment(clean)) return undefined;
  const dbmMatch = clean.match(/(-?\d{1,2}(?:\.\d{1,2})?)\s*dBm/i);
  if (dbmMatch) return `${dbmMatch[1]} dBm`;
  const numOnly = clean.match(/^(-\d{1,2}(?:\.\d{1,2})?)$/);
  if (numOnly) return `${numOnly[1]} dBm`;
  if (/^(?:--|n\/a|na|-|—|0|loading\.{0,3})$/i.test(clean)) return undefined;
  return clean.length <= 32 ? clean : undefined;
}

function extractInlineSignalFromHtml(html: string): {
  onlineStatus?: 'online' | 'offline' | 'unknown';
  onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
} {
  const clean = stripHtmlTags(stripHtmlNonRenderedSections(html));
  const res: {
    onlineStatus?: 'online' | 'offline' | 'unknown';
    onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
    onuPower?: string;
  } = {};

  const onuExplicit = clean.match(
    /(?:onu|olt|pon)\s*(?:status|state)?\s*[:\-]?\s*(online|offline|los|dying\s*gasp|power\s*off|wire\s*down|down|up)/i
  );
  if (onuExplicit) {
    const parsed = normalizeOnuStatus(onuExplicit[1]);
    if (parsed !== 'unknown') res.onuStatus = parsed;
  }

  const userOnlineExplicit = clean.match(
    /(?:pppoe|user|client|mikrotik|connection|session)\s*(?:status|state)?\s*[:\-]?\s*(online|offline|connected|disconnected)/i
  );
  if (userOnlineExplicit) {
    const parsed = normalizeOnlineStatus(userOnlineExplicit[1]);
    if (parsed !== 'unknown') res.onlineStatus = parsed;
  }

  const rxMatch = clean.match(
    /(?:rx|optical|onu)\s*(?:power|signal)?\s*[:\-]?\s*(-?\d{1,2}(?:\.\d{1,2})?\s*dBm)/i
  );
  if (rxMatch) {
    res.onuPower = rxMatch[1].replace(/\s+/g, ' ').trim();
  }

  return res;
}

function extractTableHeaders(html: string): string[] {
  const safeHtml = stripHtmlNonRenderedSections(html);
  const tables = safeHtml.match(/<table\b[\s\S]*?<\/table>/gi) || [];
  let best: string[] = [];
  for (const table of tables) {
    const trMatches = table.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    for (const tr of trMatches) {
      const ths = tr.match(/<th\b[\s\S]*?<\/th>/gi);
      if (ths && ths.length > best.length) {
        best = ths.map((c) => stripHtmlTags(c).toLowerCase());
        break;
      }
    }
  }
  return best;
}

function extractPageFilterDefaults(html: string): Record<string, string> {
  const defaults: Record<string, string> = {};
  const inputMatches = html.matchAll(/<input\b[^>]*>/gi);
  for (const m of inputMatches) {
    const tag = m[0];
    const type = (extractAttr(tag, 'type') || 'text').toLowerCase();
    if (type !== 'hidden') continue;
    const name = extractAttr(tag, 'name') || extractAttr(tag, 'id');
    const val = extractAttr(tag, 'value') ?? '';
    if (
      name &&
      val &&
      !/token|csrf/i.test(name) &&
      /reseller|admin|protocol|server|zone|status/i.test(name)
    ) {
      defaults[name] = val;
    }
  }
  const selectMatches = html.matchAll(/<select\b[^>]*>[\s\S]*?<\/select>/gi);
  for (const m of selectMatches) {
    const block = m[0];
    const openTag = block.match(/<select\b[^>]*>/i)?.[0] || '';
    const name = extractAttr(openTag, 'name') || extractAttr(openTag, 'id');
    if (!name) continue;
    const selOpt = block.match(/<option\b[^>]*\bselected\b[^>]*>/i);
    if (selOpt) {
      const val = extractAttr(selOpt[0], 'value') ?? '';
      if (val) defaults[name] = val;
    }
  }
  return defaults;
}

function discoverAjaxDataEndpoints(
  html: string,
  pagePath: string,
  softwareType: SmartIspConfig['softwareType']
): Array<{ path: string; serverSide: boolean }> {
  const found: Array<{ path: string; serverSide: boolean }> = [];
  const seen = new Set<string>();
  const add = (path: string, serverSide: boolean) => {
    const clean = path.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    found.push({ path: clean, serverSide });
  };

  const isSmartIsp =
    softwareType === 'smartisp' ||
    /smartisp|ajaxDataFetchAccountController|ajaxDataFetchClientList|fetchClientListData|fetchAccountsData/i.test(
      html
    );

  if (isSmartIsp) {
    if (/client-accounts/i.test(pagePath)) {
      add('/app/Controller/ajaxDataFetchAccountController.php', true);
      add('/app/Controller/ajaxDataFetchClientList.php', false);
    } else if (/client-list/i.test(pagePath)) {
      add('/app/Controller/ajaxDataFetchClientList.php', false);
      add('/app/Controller/ajaxDataFetchAccountController.php', true);
    } else {
      add('/app/Controller/ajaxDataFetchAccountController.php', true);
      add('/app/Controller/ajaxDataFetchClientList.php', false);
    }
  }

  const urlPatterns = [
    /(?:dataRequestUrl|ajaxUrl|url|ajax)\s*[:=]\s*["']([^"']+(?:client|customer|account|subscriber|user|billing|due|list)[^"']*)["']/gi,
    /["']((?:\/?api\/|\/?app\/Controller\/|\/?ajax\/)[^"']+(?:client|customer|account|user|list|billing)[^"']*)["']/gi,
  ];
  for (const re of urlPatterns) {
    for (const m of html.matchAll(re)) {
      const raw = m[1]?.trim();
      if (!raw || raw.startsWith('http://') || raw.startsWith('https://')) {
        continue;
      }
      if (/\.(css|js|png|jpg|svg|ico)(\?|$)/i.test(raw)) continue;
      if (/session|logout|theme|bulk|delete|recharge/i.test(raw)) continue;
      add(
        raw.startsWith('/') ? raw : `/${raw}`,
        /serverSide\s*:\s*true/i.test(html)
      );
    }
  }

  return found.slice(0, 6);
}

function parseArrayRowWithHeaders(
  cellsRaw: unknown[],
  headers: string[],
  rowIndex: number,
  syncedAt: string
): SmartIspCustomerRecord | null {
  const rawStrings = cellsRaw.map((v) => String(v ?? ''));
  const cleanCols = rawStrings.map((v) => stripHtmlTags(v));

  const findCol = (patterns: RegExp[]): number => {
    for (const re of patterns) {
      const idx = headers.findIndex((h) => re.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const nameIdx = findCol([/client\s*name|customer\s*name|^name$|full\s*name/i]);
  const userIdx = findCol([
    /^c\.?\s*id$|user\s*name|pppoe|user\s*id|client\s*id|subscription|login|code/i,
  ]);
  const phoneIdx = findCol([/mobile|phone|contact|cell/i]);
  const pkgIdx = findCol([/package|plan|profile|mbps|speed/i]);
  const billIdx = findCol([/m\.?\s*bill|monthly\s*bill|^bill$|amount|price/i]);
  const dueIdx = findCol([/^due$|due\s*amount|balance|payable/i]);
  const expIdx = findCol([/expir|exp\.?\s*date|bill\s*date|due\s*date/i]);
  const rDaysIdx = findCol([/r\.?\s*days|rem\.?\s*days|remaining/i]);
  const statusIdx = findCol([/^(?!.*onu).*status|state|billing/i]);
  const onlineIdx = findCol([
    /online|live\s*status|mikrotik|ppp\s*status|session|running|conn\.?\s*status/i,
  ]);
  const onuIdx = findCol([/onu\s*status|onu\s*state|olt\s*status|pon\s*status|^onu$/i]);
  const onuPowerIdx = findCol([/rx\s*power|onu\s*power|optical|dbm|signal/i]);
  const uptimeIdx = findCol([/uptime|up\s*time|connected\s*for|session\s*time/i]);
  const lastLogoutIdx = findCol([/last\s*logout|last\s*offline|last\s*seen/i]);
  const ipIdx = findCol([/^ip$|ip\s*address|remote\s*ip|framed\s*ip/i]);
  const zoneIdx = findCol([/zone|area|box|pop/i]);

  const cell = (idx: number) =>
    idx >= 0 && idx < cleanCols.length ? cleanCols[idx].trim() : '';
  const rawCell = (idx: number) =>
    idx >= 0 && idx < rawStrings.length ? rawStrings[idx] : '';

  let phoneNumber = extractPhoneFromText(cell(phoneIdx));
  if (!phoneNumber) {
    for (const c of cleanCols) {
      const hit = extractPhoneFromText(c);
      if (hit) {
        phoneNumber = hit;
        break;
      }
    }
  }

  const username = cell(userIdx);
  const name = cell(nameIdx);
  if (!phoneNumber && !username) return null;

  const remainingDays = parseRemainingDaysVal(cell(rDaysIdx));
  const rawStatusHtml =
    statusIdx >= 0 && statusIdx < rawStrings.length
      ? rawStrings[statusIdx]
      : userIdx >= 0 && userIdx < rawStrings.length
        ? rawStrings[userIdx]
        : '';

  let onlineStatus: 'online' | 'offline' | 'unknown' = 'unknown';
  if (onlineIdx >= 0) {
    onlineStatus = normalizeOnlineStatus(rawCell(onlineIdx));
  } else if (
    userIdx >= 0 &&
    /online|offline|fa-circle|dot-green|dot-red|status-online|status-offline/i.test(
      rawCell(userIdx)
    )
  ) {
    onlineStatus = normalizeOnlineStatus(rawCell(userIdx));
  }

  const onuStatus = onuIdx >= 0 ? normalizeOnuStatus(rawCell(onuIdx)) : 'unknown';
  const onuPower = onuPowerIdx >= 0 ? extractOnuPowerText(rawCell(onuPowerIdx)) : undefined;

  const uptime = cleanDisplayValue(cell(uptimeIdx));
  const lastLogout = cleanDisplayValue(cell(lastLogoutIdx));
  const ipAddress = cleanDisplayValue(cell(ipIdx));

  return {
    id: `sisp_arr_${rowIndex + 1}_${Date.now().toString(36)}`,
    name: name || username || phoneNumber,
    username: username || name || phoneNumber,
    phoneNumber,
    packageName: cell(pkgIdx) || undefined,
    billAmount: cell(billIdx) || undefined,
    dueAmount: cell(dueIdx) || undefined,
    expiredDate: cell(expIdx) || 'N/A',
    remainingDays,
    status: inferStatusFromHtmlOrText(rawStatusHtml, remainingDays),
    ...(onlineStatus !== 'unknown' ? { onlineStatus } : {}),
    ...(onuStatus !== 'unknown' ? { onuStatus } : {}),
    ...(onuPower ? { onuPower } : {}),
    ...(uptime ? { uptime } : {}),
    ...(lastLogout ? { lastLogout } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    zone: cell(zoneIdx) || undefined,
    syncedAt,
  };
}

export function parseRowsFromJson(
  rawText: string,
  syncedAt: string = new Date().toISOString(),
  tableHeaders: string[] = []
): SmartIspCustomerRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return [];
  }

  let rows: unknown[] = [];
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    for (const key of ['data', 'clients', 'customers', 'users', 'items', 'rows']) {
      if (Array.isArray(obj[key])) {
        rows = obj[key] as unknown[];
        break;
      }
      if (
        obj[key] &&
        typeof obj[key] === 'object' &&
        Array.isArray((obj[key] as Record<string, unknown>).data)
      ) {
        rows = (obj[key] as Record<string, unknown>).data as unknown[];
        break;
      }
    }
  }

  const out: SmartIspCustomerRecord[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const item = rows[i];
    if (!item) continue;

    if (Array.isArray(item)) {
      const parsedArr = parseArrayRowWithHeaders(
        item,
        tableHeaders,
        i,
        syncedAt
      );
      if (parsedArr) {
        const dedupeKey = `${normalizePhoneKey(parsedArr.phoneNumber)}|${parsedArr.username.toLowerCase()}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          out.push(parsedArr);
        }
      }
      continue;
    }

    if (typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;

    const pickRaw = (...keys: string[]): string => {
      for (const k of keys) {
        const val = rec[k];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          return String(val);
        }
      }
      return '';
    };

    const pick = (...keys: string[]): string => stripHtmlTags(pickRaw(...keys));

    const rawPhone = pick(
      'mobileNo',
      'mobile_no',
      'mobile',
      'phoneNumber',
      'phone_number',
      'phone',
      'contactNo',
      'contact_no',
      'contact',
      'cell'
    );
    const phoneNumber = extractPhoneFromText(rawPhone);
    const rawSubStatus = pickRaw(
      'subscriptionIdStatus',
      'subscription_id_status'
    );
    const username = pick(
      'subscriptionId',
      'subscription_id',
      'subscriptionIdStatus',
      'username',
      'userName',
      'pppoe_user',
      'pppoeUser',
      'pppoe_username',
      'pppoeUsername',
      'user_id',
      'userId',
      'client_code',
      'clientCode',
      'customer_id',
      'customerId',
      'acId',
      'login'
    );
    const name = pick(
      'clientName',
      'customerName',
      'name',
      'client_name',
      'customer_name',
      'full_name',
      'fullName',
      'fullname'
    );

    if (!phoneNumber && !username) continue;

    const dedupeKey = `${normalizePhoneKey(phoneNumber)}|${username.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const remainingDays = parseRemainingDaysVal(
      rec.remainDays ??
        rec.remainingDays ??
        rec.remaining_days ??
        rec.r_days ??
        rec.rDays ??
        rec.days_left ??
        rec.daysLeft
    );
    const expiredDate = pick(
      'expireDate',
      'expiredDate',
      'expiryDate',
      'expire_date',
      'expired_date',
      'expiry_date',
      'expiry',
      'exp_date',
      'expDate',
      'bill_date',
      'billDate',
      'due_date',
      'dueDate',
      'next_billing_date'
    );
    const billAmount = pick(
      'monthlyBill',
      'monthly_bill',
      'billAmount',
      'bill_amount',
      'bill',
      'packagePrice',
      'package_price',
      'planPrice',
      'price',
      'amount'
    );
    const dueAmount = pick(
      'dueAmount',
      'due_amount',
      'due',
      'balanceDue',
      'balance_due',
      'payable'
    );
    const packageName = pick(
      'planName',
      'packageName',
      'package',
      'package_name',
      'plan',
      'plan_name',
      'profile',
      'profileName'
    );
    const zone = pick(
      'zoneName',
      'zone_name',
      'zone',
      'areaName',
      'area',
      'subZone',
      'sub_zone'
    );
    const rawStatus = pickRaw(
      'status',
      'subscriptionStatus',
      'billingStatus',
      'billing_status',
      'state'
    );
    const rawOnlineVal =
      rec.onlineStatus ??
      rec.online_status ??
      rec.isOnline ??
      rec.is_online ??
      rec.online ??
      rec.mikrotikStatus ??
      rec.mikrotik_status ??
      rec.pppStatus ??
      rec.ppp_status ??
      rec.sessionStatus ??
      rec.session_status ??
      rec.activeStatus ??
      rec.active_status ??
      rec.runningStatus ??
      rec.running_status ??
      rec.liveStatus ??
      rec.live_status ??
      rec.connectionStatus ??
      rec.connection_status ??
      rec.radacctStatus;
    let onlineStatus = normalizeOnlineStatus(rawOnlineVal);
    if (
      onlineStatus === 'unknown' &&
      rawSubStatus &&
      /online|offline|fa-circle|dot-green|dot-red|status-online|status-offline/i.test(
        rawSubStatus
      )
    ) {
      onlineStatus = normalizeOnlineStatus(rawSubStatus);
    }

    const rawOnuVal =
      rec.onuStatus ??
      rec.onu_status ??
      rec.onuState ??
      rec.onu_state ??
      rec.oltStatus ??
      rec.olt_status ??
      rec.ponStatus ??
      rec.pon_status ??
      rec.onuOnline ??
      rec.onu_online ??
      rec.onu;
    const onuStatus = normalizeOnuStatus(rawOnuVal);
    const rawOnuPower = pickRaw(
      'onuPower',
      'onu_power',
      'rxPower',
      'rx_power',
      'opticalPower',
      'optical_power',
      'signalStrength',
      'rx_dbm',
      'dbm'
    );
    const onuPower = extractOnuPowerText(rawOnuPower);
    const uptime = cleanDisplayValue(
      pick('uptime', 'up_time', 'sessionTime', 'session_time')
    );
    const lastLogout = cleanDisplayValue(
      pick(
        'lastLogout',
        'last_logout',
        'lastOffline',
        'last_offline',
        'lastSeen',
        'last_seen',
        'lastDisconnected'
      )
    );
    const ipAddress = cleanDisplayValue(
      pick(
        'ipAddress',
        'ip_address',
        'framedIpAddress',
        'remoteAddress',
        'callerId',
        'caller_id'
      )
    );

    out.push({
      id: `sisp_${i + 1}_${Date.now().toString(36)}`,
      name: name || username || phoneNumber,
      username: username || name || phoneNumber,
      phoneNumber,
      packageName: packageName || undefined,
      billAmount: billAmount || undefined,
      dueAmount: dueAmount || undefined,
      expiredDate: expiredDate || 'N/A',
      remainingDays,
      status: inferStatusFromHtmlOrText(rawStatus || rawSubStatus, remainingDays),
      ...(onlineStatus !== 'unknown' ? { onlineStatus } : {}),
      ...(onuStatus !== 'unknown' ? { onuStatus } : {}),
      ...(onuPower ? { onuPower } : {}),
      ...(uptime ? { uptime } : {}),
      ...(lastLogout ? { lastLogout } : {}),
      ...(ipAddress ? { ipAddress } : {}),
      zone: zone || undefined,
      syncedAt,
    });
  }

  return out;
}

/**
 * Extracts customer records from standard SmartISP HTML tables (<table><thead>/<tr>).
 */
export function parseSmartIspHtmlTables(
  html: string,
  syncedAt: string = new Date().toISOString()
): SmartIspCustomerRecord[] {
  const safeHtml = stripHtmlNonRenderedSections(html);
  const tables = safeHtml.match(/<table\b[\s\S]*?<\/table>/gi) || [];
  let bestCustomers: SmartIspCustomerRecord[] = [];

  for (const table of tables) {
    const trMatches = table.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    if (trMatches.length < 2) continue;

    let headers: string[] = [];
    const bodyRows: string[][] = [];
    const bodyRawRows: string[][] = [];

    for (const tr of trMatches) {
      const ths = tr.match(/<th\b[\s\S]*?<\/th>/gi);
      const tds = tr.match(/<td\b[\s\S]*?<\/td>/gi);
      if (ths && ths.length >= 3 && headers.length === 0) {
        headers = ths.map((c) => stripHtmlTags(c).toLowerCase());
      } else if (tds && tds.length >= 3) {
        const vals = tds.map((c) => stripHtmlTags(c));
        if (headers.length === 0) {
          headers = vals.map((v) => v.toLowerCase());
        } else {
          bodyRows.push(vals);
          bodyRawRows.push(tds);
        }
      }
    }

    if (headers.length < 3 || bodyRows.length === 0) continue;

    const findCol = (patterns: RegExp[]): number => {
      for (const re of patterns) {
        const idx = headers.findIndex((h) => re.test(h));
        if (idx >= 0) return idx;
      }
      return -1;
    };

    const nameIdx = findCol([
      /client\s*name|customer\s*name|^name$|full\s*name/i,
    ]);
    const userIdx = findCol([
      /user\s*name|pppoe|user\s*id|client\s*id|login|code/i,
    ]);
    const phoneIdx = findCol([/mobile|phone|contact|cell/i]);
    const pkgIdx = findCol([/package|plan|profile|mbps|speed/i]);
    const billIdx = findCol([/m\.?\s*bill|monthly\s*bill|^bill$|amount|price/i]);
    const dueIdx = findCol([/^due$|due\s*amount|balance|payable/i]);
    const expIdx = findCol([/expir|exp\.?\s*date|bill\s*date|due\s*date/i]);
    const rDaysIdx = findCol([/r\.?\s*days|rem\.?\s*days|remaining/i]);
    const statusIdx = findCol([/^(?!.*onu).*status|state|billing/i]);
    const onlineIdx = findCol([
      /online|live\s*status|mikrotik|ppp\s*status|session|running|conn\.?\s*status/i,
    ]);
    const onuIdx = findCol([/onu\s*status|onu\s*state|olt\s*status|pon\s*status|^onu$/i]);
    const onuPowerIdx = findCol([/rx\s*power|onu\s*power|optical|dbm|signal/i]);
    const uptimeIdx = findCol([/uptime|up\s*time|connected\s*for|session\s*time/i]);
    const lastLogoutIdx = findCol([/last\s*logout|last\s*offline|last\s*seen/i]);
    const ipIdx = findCol([/^ip$|ip\s*address|remote\s*ip|framed\s*ip/i]);
    const zoneIdx = findCol([/zone|area|box|pop/i]);

    // Must at least have phone or username column to be a customer table
    if (phoneIdx < 0 && userIdx < 0) continue;

    const parsed: SmartIspCustomerRecord[] = [];
    const seen = new Set<string>();

    for (let r = 0; r < bodyRows.length; r++) {
      const cols = bodyRows[r];
      const rawCols = bodyRawRows[r] || cols;
      const cell = (idx: number) =>
        idx >= 0 && idx < cols.length ? cols[idx].trim() : '';
      const rawCell = (idx: number) =>
        idx >= 0 && idx < rawCols.length ? rawCols[idx] : '';

      let phoneNumber = extractPhoneFromText(cell(phoneIdx));
      if (!phoneNumber) {
        for (const c of cols) {
          const hit = extractPhoneFromText(c);
          if (hit) {
            phoneNumber = hit;
            break;
          }
        }
      }
      const username = cell(userIdx);
      const name = cell(nameIdx);

      if (!phoneNumber && !username) continue;

      const key = `${normalizePhoneKey(phoneNumber)}|${username.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const remainingDays = parseRemainingDaysVal(cell(rDaysIdx));
      const statusText = cell(statusIdx);
      let onlineStatus: 'online' | 'offline' | 'unknown' = 'unknown';
      if (onlineIdx >= 0) {
        onlineStatus = normalizeOnlineStatus(rawCell(onlineIdx));
      } else if (
        userIdx >= 0 &&
        /online|offline|fa-circle|dot-green|dot-red|status-online|status-offline/i.test(
          rawCell(userIdx)
        )
      ) {
        onlineStatus = normalizeOnlineStatus(rawCell(userIdx));
      }
      const onuStatus =
        onuIdx >= 0 ? normalizeOnuStatus(rawCell(onuIdx)) : 'unknown';
      const onuPower =
        onuPowerIdx >= 0 ? extractOnuPowerText(rawCell(onuPowerIdx)) : undefined;

      const uptime = cleanDisplayValue(cell(uptimeIdx));
      const lastLogout = cleanDisplayValue(cell(lastLogoutIdx));
      const ipAddress = cleanDisplayValue(cell(ipIdx));

      parsed.push({
        id: `sisp_html_${r + 1}_${Date.now().toString(36)}`,
        name: name || username || phoneNumber,
        username: username || name || phoneNumber,
        phoneNumber,
        packageName: cell(pkgIdx) || undefined,
        billAmount: cell(billIdx) || undefined,
        dueAmount: cell(dueIdx) || undefined,
        expiredDate: cell(expIdx) || 'N/A',
        remainingDays,
        status: normalizeCustomerStatus(statusText, remainingDays),
        ...(onlineStatus !== 'unknown' ? { onlineStatus } : {}),
        ...(onuStatus !== 'unknown' ? { onuStatus } : {}),
        ...(onuPower ? { onuPower } : {}),
        ...(uptime ? { uptime } : {}),
        ...(lastLogout ? { lastLogout } : {}),
        ...(ipAddress ? { ipAddress } : {}),
        zone: cell(zoneIdx) || undefined,
        syncedAt,
      });
    }

    if (parsed.length > bestCustomers.length) {
      bestCustomers = parsed;
    }
  }

  return bestCustomers;
}

function discoverClientLinksFromHtml(html: string, origin: string): string[] {
  const found: string[] = [];
  const hrefMatches = html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi);
  for (const m of hrefMatches) {
    const href = m[1]?.trim();
    if (!href) continue;
    if (!/client|customer|billing|due|expire|pppoe/i.test(href)) continue;
    try {
      const u = new URL(href, origin);
      if (u.origin === origin && !found.includes(u.pathname + u.search)) {
        found.push(u.pathname + u.search);
      }
    } catch {
      // ignore invalid link
    }
    if (found.length >= 6) break;
  }
  return found;
}

function buildApiKeyHeaders(cfg: SmartIspConfig): Record<string, string> {
  if (cfg.authMode !== 'api_key' || !cfg.password) return {};
  const headerName = cfg.apiKeyHeader?.trim() || 'X-Authorization';
  const val =
    headerName.toLowerCase() === 'authorization' &&
    !/^(bearer|basic|token)\s+/i.test(cfg.password)
      ? `Bearer ${cfg.password}`
      : cfg.password;
  return { [headerName]: val };
}

async function fetchSmartIspDashboardStats(
  panelOrigin: string,
  cookies: Map<string, string>,
  extraHeaders: Record<string, string>
): Promise<{ total: number; active: number; expired: number } | null> {
  try {
    const url = new URL(
      '/app/Controller/ajaxDashboardCard1Controller.php',
      panelOrigin
    ).toString();
    const res = await safeSessionFetch(url, cookies, {
      method: 'GET',
      headers: {
        Referer: panelOrigin,
        'X-Requested-With': 'XMLHttpRequest',
        ...extraHeaders,
      },
    });
    if (res.status < 200 || res.status >= 300) return null;
    const json = JSON.parse(res.text) as {
      status?: string;
      data?: Record<string, unknown>;
    };
    if (json?.status === 'success' && json.data) {
      const total = Number(json.data.countTotalClient ?? 0);
      const active = Number(json.data.countActiveClient ?? 0);
      const expired = Number(json.data.countTotalExpired ?? 0);
      if (Number.isFinite(total)) {
        return {
          total,
          active: Number.isFinite(active) ? active : 0,
          expired: Number.isFinite(expired) ? expired : 0,
        };
      }
    }
  } catch {
    // Non-SmartISP panel or endpoint unavailable
  }
  return null;
}

/**
 * Tests ISP billing panel connection without overwriting existing synced customers.
 */
export async function testSmartIspConnection(
  uid: string,
  cfg: SmartIspConfig
): Promise<{
  ok: boolean;
  message: string;
  landingUrl: string;
  panelClientStats?: { total: number; active: number; expired: number } | null;
}> {
  if (cfg.authMode === 'api_key') {
    if (!cfg.panelUrl.trim()) {
      throw new Error('Enter your ISP billing panel URL first.');
    }
    if (!cfg.password) {
      throw new Error('Enter your API Key / Bearer token first.');
    }
    const baseUrl = await assertSafeSmartIspUrl(cfg.panelUrl);
    const probePath = cfg.clientListPath?.trim() || '/api/clients';
    const fullUrl = new URL(probePath, baseUrl).toString();
    const res = await safeSessionFetch(fullUrl, new Map(), {
      method: 'GET',
      headers: buildApiKeyHeaders(cfg),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(
        `Billing panel API returned HTTP ${res.status} on ${probePath}. Check your API Key and Endpoint Path.`
      );
    }
    return {
      ok: true,
      message: `Connected to billing panel API successfully (HTTP ${res.status}).`,
      landingUrl: res.finalUrl,
    };
  }

  const session = await loginToSmartIspPanel(uid, cfg, true);
  let panelClientStats: { total: number; active: number; expired: number } | null =
    null;
  if (
    cfg.softwareType === 'smartisp' ||
    /smartisp/i.test(session.landingHtml)
  ) {
    panelClientStats = await fetchSmartIspDashboardStats(
      session.panelOrigin,
      session.cookies,
      {}
    );
  }

  let message = `Logged into billing panel successfully (${session.cookies.size} session cookie active).`;
  if (panelClientStats) {
    if (panelClientStats.total > 0) {
      message = `Login successful! Panel shows ${panelClientStats.total} total clients (${panelClientStats.active} active, ${panelClientStats.expired} expired). Click "Sync Directory" to import them.`;
    } else {
      message =
        'Login successful, but your billing panel dashboard currently reports 0 visible clients for this login account. Make sure this staff/reseller user has Client View, Zone, or Router permissions assigned in your billing software.';
    }
  }

  return {
    ok: true,
    message,
    landingUrl: session.landingUrl,
    panelClientStats,
  };
}

async function tryFetchDataTablesEndpoint(opts: {
  endpointPath: string;
  serverSide: boolean;
  panelOrigin: string;
  refererUrl: string;
  cookies: Map<string, string>;
  extraHeaders: Record<string, string>;
  filterDefaults: Record<string, string>;
  tableHeaders: string[];
  syncedAt: string;
}): Promise<{
  customers: SmartIspCustomerRecord[];
  confirmedEmptyJson: boolean;
  resolvedPath: string;
}> {
  const MAX_CUSTOMERS = 5000;
  const PAGE_SIZE = 1000;
  const allCustomers: SmartIspCustomerRecord[] = [];
  const seenKeys = new Set<string>();
  let confirmedEmptyJson = false;

  const buildUrl = (start: number, draw: number): string => {
    const u = new URL(opts.endpointPath, opts.panelOrigin);
    if (opts.serverSide) {
      u.searchParams.set('draw', String(draw));
      u.searchParams.set('start', String(start));
      u.searchParams.set('length', String(PAGE_SIZE));
      u.searchParams.set('search[value]', '');
      u.searchParams.set('search[regex]', 'false');
    }
    for (const [k, v] of Object.entries(opts.filterDefaults)) {
      if (v && !u.searchParams.has(k)) {
        u.searchParams.set(k, v);
      }
    }
    return u.toString();
  };

  for (let page = 0; page < 5; page++) {
    const targetUrl = buildUrl(page * PAGE_SIZE, page + 1);
    let res: SafeFetchResult;
    try {
      res = await safeSessionFetch(targetUrl, opts.cookies, {
        method: 'GET',
        headers: {
          Referer: opts.refererUrl,
          'X-Requested-With': 'XMLHttpRequest',
          Accept: 'application/json, text/javascript, */*; q=0.01',
          ...opts.extraHeaders,
        },
      });
    } catch {
      break;
    }

    if (res.status < 200 || res.status >= 300) break;
    const trimmed = res.text.trimStart();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) break;

    let totalRecords = 0;
    let rawDataLen = 0;
    try {
      const parsed = JSON.parse(res.text) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (Array.isArray(parsed.data)) {
          rawDataLen = parsed.data.length;
          totalRecords = Number(
            parsed.recordsTotal ?? parsed.count ?? parsed.data.length
          );
          if (rawDataLen === 0 && totalRecords === 0) {
            confirmedEmptyJson = true;
          }
        }
      }
    } catch {
      break;
    }

    const batch = parseRowsFromJson(res.text, opts.syncedAt, opts.tableHeaders);
    for (const c of batch) {
      const k = `${normalizePhoneKey(c.phoneNumber)}|${c.username.toLowerCase()}`;
      if (!seenKeys.has(k)) {
        seenKeys.add(k);
        allCustomers.push(c);
      }
    }

    if (
      !opts.serverSide ||
      rawDataLen < PAGE_SIZE ||
      allCustomers.length >= MAX_CUSTOMERS ||
      (totalRecords > 0 && (page + 1) * PAGE_SIZE >= totalRecords)
    ) {
      break;
    }
  }

  return {
    customers: allCustomers,
    confirmedEmptyJson,
    resolvedPath: opts.endpointPath,
  };
}

/**
 * Logs into any supported ISP billing panel (SmartISP, RadiusManager, ISP Digital, or Custom)
 * and pulls the customer list (supports JSON, DataTables AJAX, CSV/XLSX, and HTML tables).
 */
export async function syncSmartIspCustomers(
  uid: string,
  cfg: SmartIspConfig
): Promise<{
  customers: SmartIspCustomerRecord[];
  sourcePath: string;
  expiredCount: number;
  warning?: string;
}> {
  const syncedAt = new Date().toISOString();
  let cookies = new Map<string, string>();
  let panelOrigin: string;
  let landingHtml = '';
  const extraHeaders: Record<string, string> = {};

  if (cfg.authMode === 'api_key') {
    const baseUrl = await assertSafeSmartIspUrl(cfg.panelUrl);
    panelOrigin = baseUrl.origin;
    Object.assign(extraHeaders, buildApiKeyHeaders(cfg));
  } else {
    const session = await loginToSmartIspPanel(uid, cfg, false);
    cookies = session.cookies;
    panelOrigin = session.panelOrigin;
    landingHtml = session.landingHtml;
  }

  const candidatePaths: string[] = [];
  if (cfg.clientListPath && cfg.clientListPath.trim()) {
    candidatePaths.push(cfg.clientListPath.trim());
  } else {
    if (landingHtml) {
      candidatePaths.push(
        ...discoverClientLinksFromHtml(landingHtml, panelOrigin)
      );
    }
    const presetPaths =
      SOFTWARE_CLIENT_PATHS[cfg.softwareType || 'smartisp'] ||
      SOFTWARE_CLIENT_PATHS.custom;
    for (const p of presetPaths) {
      if (!candidatePaths.includes(p)) candidatePaths.push(p);
    }
  }

  let lastError = 'No customer table or JSON list found at the configured path.';
  let confirmedEmptyEndpoint: string | null = null;

  for (const relPath of candidatePaths) {
    const fullUrl = new URL(relPath, panelOrigin).toString();
    let res: SafeFetchResult;
    try {
      res = await safeSessionFetch(fullUrl, cookies, {
        method: 'GET',
        headers: { Referer: panelOrigin, ...extraHeaders },
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Fetch error';
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      lastError = `HTTP ${res.status} on ${relPath}`;
      continue;
    }

    // Re-login once if session expired and bounced back to login
    if (cfg.authMode !== 'api_key' && looksLikeLoginPage(res.text, res.finalUrl)) {
      const fresh = await loginToSmartIspPanel(uid, cfg, true);
      cookies = fresh.cookies;
      res = await safeSessionFetch(fullUrl, cookies, {
        method: 'GET',
        headers: { Referer: fresh.panelOrigin },
      });
      if (looksLikeLoginPage(res.text, res.finalUrl)) {
        throw new Error(
          'Billing panel redirected back to the login page. Please verify credentials or staff permissions.'
        );
      }
    }

    const ct = res.contentType.toLowerCase();

    // 1) JSON / DataTables API response
    if (
      ct.includes('application/json') ||
      res.text.trimStart().startsWith('{') ||
      res.text.trimStart().startsWith('[')
    ) {
      const jsonRows = parseRowsFromJson(res.text, syncedAt);
      if (jsonRows.length > 0) {
        const expiredCount = jsonRows.filter(
          (c) =>
            c.status === 'expired' ||
            (typeof c.remainingDays === 'number' && c.remainingDays <= 0)
        ).length;
        return { customers: jsonRows, sourcePath: relPath, expiredCount };
      }
    }

    // 2) Direct CSV or Excel export URL
    if (
      ct.includes('text/csv') ||
      ct.includes('spreadsheetml') ||
      ct.includes('ms-excel') ||
      /\.(csv|xlsx)(\?|$)/i.test(relPath)
    ) {
      try {
        const fileName =
          ct.includes('spreadsheetml') || /\.xlsx(\?|$)/i.test(relPath)
            ? 'billing.xlsx'
            : 'billing.csv';
        const parsedSheet = await parseCampaignSpreadsheet({
          fileName,
          buffer: res.buffer,
        });
        if (parsedSheet.contacts.length > 0) {
          const mapped: SmartIspCustomerRecord[] = parsedSheet.contacts.map(
            (c, i) => ({
              id: `sisp_csv_${i + 1}_${Date.now().toString(36)}`,
              name: c.name,
              username: c.username,
              phoneNumber: c.phoneNumber,
              billAmount: c.billAmount,
              expiredDate: c.expiredDate,
              remainingDays: null,
              status: normalizeCustomerStatus('', null),
              syncedAt,
            })
          );
          const expiredCount = mapped.filter(
            (c) =>
              c.status === 'expired' ||
              (typeof c.remainingDays === 'number' && c.remainingDays <= 0)
          ).length;
          return { customers: mapped, sourcePath: relPath, expiredCount };
        }
      } catch (err) {
        lastError =
          err instanceof Error ? err.message : 'Spreadsheet parse error';
      }
    }

    // 3) Static HTML Table parsing
    const htmlRows = parseSmartIspHtmlTables(res.text, syncedAt);
    if (htmlRows.length > 0) {
      const expiredCount = htmlRows.filter(
        (c) =>
          c.status === 'expired' ||
          (typeof c.remainingDays === 'number' && c.remainingDays <= 0)
      ).length;
      return { customers: htmlRows, sourcePath: relPath, expiredCount };
    }

    // 4) Dynamic DataTables / AJAX JSON auto-discovery (SmartISP, Laravel Yajra, PHP panels)
    const tableHeaders = extractTableHeaders(res.text);
    const filterDefaults = extractPageFilterDefaults(res.text);
    const ajaxEndpoints = discoverAjaxDataEndpoints(
      res.text,
      relPath,
      cfg.softwareType
    );

    for (const ep of ajaxEndpoints) {
      const ajaxRes = await tryFetchDataTablesEndpoint({
        endpointPath: ep.path,
        serverSide: ep.serverSide,
        panelOrigin,
        refererUrl: res.finalUrl,
        cookies,
        extraHeaders,
        filterDefaults,
        tableHeaders,
        syncedAt,
      });

      if (ajaxRes.customers.length > 0) {
        const hasOnlineField = ajaxRes.customers.some(
          (c) =>
            (c.onlineStatus && c.onlineStatus !== 'unknown') ||
            (c.onuStatus && c.onuStatus !== 'unknown')
        );
        if (
          !hasOnlineField &&
          cfg.softwareType === 'smartisp' &&
          ajaxRes.resolvedPath !== '/app/Controller/ajaxDataFetchClientList.php'
        ) {
          try {
            const pppHeadersRes = await safeSessionFetch(
              new URL('/client-list.php?protocolType=pppoe', panelOrigin).toString(),
              cookies,
              { method: 'GET', headers: { Referer: panelOrigin, ...extraHeaders } }
            ).catch(() => null);
            const pppHeaders =
              pppHeadersRes && pppHeadersRes.status >= 200 && pppHeadersRes.status < 300
                ? extractTableHeaders(pppHeadersRes.text)
                : [];
            const pppRes = await tryFetchDataTablesEndpoint({
              endpointPath: '/app/Controller/ajaxDataFetchClientList.php',
              serverSide: false,
              panelOrigin,
              refererUrl: panelOrigin,
              cookies,
              extraHeaders,
              filterDefaults: {},
              tableHeaders: pppHeaders,
              syncedAt,
            });
            if (pppRes.customers.length > 0) {
              const byUser = new Map<string, SmartIspCustomerRecord>();
              const byPhone = new Map<string, SmartIspCustomerRecord>();
              for (const pc of pppRes.customers) {
                if (pc.username) byUser.set(pc.username.toLowerCase(), pc);
                const pk = normalizePhoneKey(pc.phoneNumber);
                if (pk.length >= 8) byPhone.set(pk, pc);
              }
              for (const c of ajaxRes.customers) {
                const match =
                  (c.username ? byUser.get(c.username.toLowerCase()) : undefined) ||
                  (c.phoneNumber ? byPhone.get(normalizePhoneKey(c.phoneNumber)) : undefined);
                if (match) {
                  if (match.onlineStatus && !c.onlineStatus) c.onlineStatus = match.onlineStatus;
                  if (match.onuStatus && !c.onuStatus) c.onuStatus = match.onuStatus;
                  if (match.onuPower && !c.onuPower) c.onuPower = match.onuPower;
                  if (match.uptime && !c.uptime) c.uptime = match.uptime;
                  if (match.lastLogout && !c.lastLogout) c.lastLogout = match.lastLogout;
                  if (match.ipAddress && !c.ipAddress) c.ipAddress = match.ipAddress;
                }
              }
            }
          } catch {
            // Optional online/ONU enrichment failure should never fail billing sync
          }
        }
        const expiredCount = ajaxRes.customers.filter(
          (c) =>
            c.status === 'expired' ||
            (typeof c.remainingDays === 'number' && c.remainingDays <= 0)
        ).length;
        return {
          customers: ajaxRes.customers,
          sourcePath: ajaxRes.resolvedPath,
          expiredCount,
        };
      }

      if (ajaxRes.confirmedEmptyJson && !confirmedEmptyEndpoint) {
        confirmedEmptyEndpoint = ajaxRes.resolvedPath;
      }
    }
  }

  // Connected cleanly to the panel's live AJAX JSON endpoint, but this user sees 0 clients!
  if (confirmedEmptyEndpoint) {
    return {
      customers: [],
      sourcePath: confirmedEmptyEndpoint,
      expiredCount: 0,
      warning:
        'Connected and read live JSON from your billing panel, but this login account currently has 0 visible clients. Check if this staff/reseller user has Client View, Zone, or Router permissions assigned in your billing panel.',
    };
  }

  throw new Error(
    `Connected to billing panel, but could not find a customer list automatically (${lastError}). Open your panel's Client List page, copy its URL path (e.g. /client-accounts.php or CSV export path), and paste it into "Client List Path".`
  );
}

function computeRemainingDaysFromExpiry(expiredDate: string): number | null {
  const clean = String(expiredDate || '').trim();
  if (!clean || clean === 'N/A' || clean === '-') return null;

  let targetMs = Number.NaN;
  const dmy = clean.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const rawYear = Number(dmy[3]);
    const year = dmy[3].length === 2 ? 2000 + rawYear : rawYear;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      targetMs = Date.UTC(year, month - 1, day, 23, 59, 59) - 6 * 3600_000;
    }
  } else if (/^\d{4}-\d{2}-\d{2}/.test(clean)) {
    const parsed = Date.parse(`${clean.slice(0, 10)}T23:59:59+06:00`);
    if (Number.isFinite(parsed)) targetMs = parsed;
  }

  if (!Number.isFinite(targetMs)) return null;
  return Math.ceil((targetMs - Date.now()) / 86_400_000);
}

interface ProfileTableExtraction {
  pairs: Array<[string, string, string]>;
  onuPairs: Array<[string, string, string]>;
  serverPairs: Array<[string, string, string]>;
  uptimeRowHtml: string;
  onuSectionHtml: string;
  hasOnuSection: boolean;
}

function extractProfileTablePairs(rawHtml: string): ProfileTableExtraction {
  const html = stripHtmlNonRenderedSections(rawHtml);
  const pairs: Array<[string, string, string]> = [];
  const onuPairs: Array<[string, string, string]> = [];
  const serverPairs: Array<[string, string, string]> = [];
  let uptimeRowHtml = '';
  let onuSectionHtml = '';
  let hasOnuSection = false;

  const seenPairKeys = new Set<string>();
  const pushPair = (
    target: Array<[string, string, string]>,
    rawKey: string,
    rawCellHtml: string,
    allowEmptyValue = false
  ) => {
    const k = stripHtmlTags(rawKey).replace(/[:：]+$/, '').trim().toLowerCase();
    const v = stripHtmlTags(rawCellHtml).trim();
    if (!k || k.length > 50 || v.length > 200) return;
    if (looksLikeJsCodeFragment(k) || looksLikeJsCodeFragment(v)) return;
    if (!allowEmptyValue && !v) return;
    const dedupeTag = `${target === onuPairs ? 'onu' : target === serverPairs ? 'srv' : 'gen'}:${k}:${v}`;
    if (seenPairKeys.has(dedupeTag)) return;
    seenPairKeys.add(dedupeTag);
    pairs.push([k, v, rawCellHtml]);
    if (target !== pairs) target.push([k, v, rawCellHtml]);
  };

  const processTr = (
    tr: string,
    isOnuTable: boolean,
    bucket: Array<[string, string, string]>
  ) => {
    const cells = Array.from(tr.match(/<t[hd]\b[\s\S]*?<\/t[hd]>/gi) || []);
    if (cells.length === 0) return;

    const c0 = cells[0] ?? '';
    const c1 = cells[1] ?? '';
    const c2 = cells[2] ?? '';
    const firstKey = stripHtmlTags(c0).replace(/[:：]+$/, '').trim().toLowerCase();
    if (/^uptime$|^up\s*time$/.test(firstKey) && !uptimeRowHtml) {
      uptimeRowHtml = tr;
    }

    if (cells.length === 2) {
      pushPair(bucket, c0, c1, isOnuTable);
    } else if (cells.length === 3) {
      pushPair(bucket, c0, c1, isOnuTable);
      const thirdText = stripHtmlTags(c2).trim();
      if (thirdText || /online|offline|enabled|disabled|dot-|badge-|text-/i.test(c2)) {
        pushPair(bucket, `__extra_${firstKey}`, c2, true);
      }
    } else if (cells.length >= 4) {
      if (cells.length % 2 === 0) {
        for (let i = 0; i + 1 < cells.length; i += 2) {
          pushPair(bucket, cells[i] ?? '', cells[i + 1] ?? '', isOnuTable);
        }
      } else {
        const thTdPairs = Array.from(
          tr.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>\s*<td\b[^>]*>([\s\S]*?)<\/td>/gi)
        );
        if (thTdPairs.length > 0) {
          for (const p of thTdPairs) {
            pushPair(bucket, p[1] ?? '', p[2] ?? '', isOnuTable);
          }
        } else {
          for (let i = 0; i + 1 < cells.length; i += 2) {
            pushPair(bucket, cells[i] ?? '', cells[i + 1] ?? '', isOnuTable);
          }
        }
        if (/^uptime$|^up\s*time$|^billing\s*status$|^status$/.test(firstKey) && c2) {
          pushPair(bucket, `__extra_${firstKey}`, c2, true);
        }
      }
    }
  };

  const tableMatches = html.matchAll(/<table\b[\s\S]*?<\/table>/gi);
  for (const tm of tableMatches) {
    const tableHtml = tm[0];
    const tableIdx = tm.index ?? 0;
    const preContext = html.slice(Math.max(0, tableIdx - 600), tableIdx);
    const contextText = stripHtmlTags(`${preContext} ${tableHtml.slice(0, 500)}`).toLowerCase();

    const isOnuTable =
      /onu\s*information|laser\s*log|pon\s*id|\bolt\b/i.test(contextText) &&
      (/power|distance|pon|olt/i.test(contextText));
    const isServerTable =
      /server\s*information|active\s*mac|save\s*mac|\buptime\b|last\s*logout/i.test(contextText);

    if (isOnuTable) {
      hasOnuSection = true;
      onuSectionHtml += ' ' + tableHtml;
    }

    const bucket = isOnuTable ? onuPairs : isServerTable ? serverPairs : pairs;
    const trMatches = tableHtml.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    for (const tr of trMatches) {
      processTr(tr, isOnuTable, bucket);
    }
  }

  // Fallback for nested tables or partial fragments: scan all <tr> elements globally
  for (const trMatch of html.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
    const tr = trMatch[0];
    const trText = stripHtmlTags(tr).toLowerCase();
    const looksOnuRow = /\bolt\b|pon\s*id|onu\s*mac|\bpower\b|\bdistance\b/i.test(trText);
    const looksServerRow = /\buptime\b|last\s*logout|active\s*mac|save\s*mac|ip\s*address|data\s*used/i.test(trText);
    if (looksOnuRow) {
      hasOnuSection = true;
      onuSectionHtml += ' ' + tr;
    }
    processTr(
      tr,
      looksOnuRow,
      looksOnuRow ? onuPairs : looksServerRow ? serverPairs : pairs
    );
  }

  // Fallback for non-table Bootstrap div/row or list layouts
  if (pairs.length < 4) {
    for (const dm of html.matchAll(
      /<(div|li|p)\b[^>]*class=["'][^"']*(?:row|list-group-item|info-row|detail)[^"']*["'][^>]*>([\s\S]{5,600}?)<\/\1>/gi
    )) {
      const inner = dm[2] || '';
      const children = Array.from(
        inner.matchAll(/<(div|span|strong|b|label|small)\b[^>]*>([\s\S]*?)<\/\1>/gi)
      );
      if (children.length >= 2) {
        const kText = stripHtmlTags(children[0]?.[2] ?? '').replace(/[:：]+$/, '').trim().toLowerCase();
        const looksOnu = /^(?:olt|onu|pon|power|distance)$/.test(kText);
        pushPair(looksOnu ? onuPairs : pairs, children[0]?.[2] ?? '', children[1]?.[2] ?? '', looksOnu);
      }
    }
  }

  return { pairs, onuPairs, serverPairs, uptimeRowHtml, onuSectionHtml, hasOnuSection };
}

function buildLineAndOnuMetricsFromExtraction(
  ext: ProfileTableExtraction,
  rawHtml: string
): Partial<SmartIspCustomerRecord> {
  const { pairs, onuPairs, serverPairs, uptimeRowHtml, onuSectionHtml, hasOnuSection } = ext;
  const html = stripHtmlNonRenderedSections(rawHtml);

  const findIn = (
    list: Array<[string, string, string]>,
    re: RegExp
  ): string => {
    const hit = list.find(([k]) => re.test(k));
    return hit ? hit[1] : '';
  };
  const findRawIn = (
    list: Array<[string, string, string]>,
    re: RegExp
  ): string => {
    const hit = list.find(([k]) => re.test(k));
    return hit ? hit[2] : '';
  };
  const findVal = (re: RegExp): string => findIn(pairs, re);
  const findRawVal = (re: RegExp): string => findRawIn(pairs, re);

  const onlineRaw =
    findRawVal(/^__extra_uptime$|^__extra_up\s*time$/i) ||
    findRawVal(/online|mikrotik|ppp\s*status|session|running|conn/i) ||
    uptimeRowHtml;

  const uptime = cleanDisplayValue(
    findVal(/^uptime$|^up\s*time$|connected\s*for|session\s*time/i)
  );
  const lastLogout = cleanDisplayValue(
    findVal(/last\s*logout|last\s*offline|last\s*seen/i)
  );
  const ipAddress = cleanDisplayValue(
    findVal(/^ip$|ip\s*address|remote\s*ip|framed\s*ip/i)
  );
  const activeMac = cleanDisplayValue(
    findIn(serverPairs, /^active\s*mac$|^save\s*mac$|^mac\s*address$/i) ||
      findVal(/^active\s*mac$|^save\s*mac$/i)
  );
  const routerVendor = cleanDisplayValue(
    findIn(serverPairs, /device\s*\/?\s*vendor|vendor/i) ||
      findVal(/device\s*\/?\s*vendor|vendor/i)
  );
  const nasServer = cleanDisplayValue(
    findIn(serverPairs, /^server$|^nas$/i) ||
      findVal(/^server$|^nas$/i)
  );
  const dataUsed = cleanDisplayValue(
    findIn(serverPairs, /^data\s*used$|total\s*data/i) ||
      findVal(/^data\s*used$|total\s*data/i)
  );

  // ONU Information fields (preferring the dedicated Onu Information table when present)
  const oltName = cleanDisplayValue(
    findIn(onuPairs, /^olt(?:\s*name)?$/i) ||
      findVal(/^olt(?:\s*name)?$/i)
  );
  const onuMac = cleanDisplayValue(
    findIn(onuPairs, /^mac(?:\s*address)?$|^onu\s*mac$/i) ||
      findVal(/^onu\s*mac$/i)
  );
  const ponPort = cleanDisplayValue(
    findIn(onuPairs, /pon\s*id|pon\s*port|^pon$/i) ||
      findVal(/pon\s*id|pon\s*port/i)
  );
  const onuUpdatedAt = cleanDisplayValue(
    findIn(onuPairs, /^update(?:d)?(?:\s*at|\s*time)?$/i)
  );
  const onuDistance = cleanDisplayValue(
    findIn(onuPairs, /^distance$|onu\s*distance|fiber\s*distance/i) ||
      findVal(/onu\s*distance|fiber\s*distance|^distance$/i)
  );
  const onuRaw =
    findRawIn(onuPairs, /onu\s*status|olt\s*status|pon\s*status|^status$|^state$/i) ||
    findRawVal(/onu\s*status|onu\s*state|olt\s*status|pon\s*status|^onu$/i);
  const onuPowerRaw =
    findRawIn(onuPairs, /rx\s*power|onu\s*power|optical(?:\s*power)?|^power$|dbm|signal/i) ||
    findRawVal(/rx\s*power|onu\s*power|optical(?:\s*power)?|^(?!.*power\s*off)power$|dbm|signal/i);

  const inlineSignal = extractInlineSignalFromHtml(html);

  let onlineStatus = normalizeOnlineStatus(onlineRaw);
  if (onlineStatus === 'unknown' && uptimeRowHtml) {
    onlineStatus = normalizeOnlineStatus(uptimeRowHtml);
  }
  if (
    onlineStatus === 'unknown' &&
    uptime &&
    /\d+\s*[hmsd]|\d+:\d+/.test(uptime)
  ) {
    onlineStatus = 'online';
  }
  if (onlineStatus === 'unknown' && inlineSignal.onlineStatus) {
    onlineStatus = inlineSignal.onlineStatus;
  }

  const onuPower =
    extractOnuPowerText(onuPowerRaw) || inlineSignal.onuPower;
  const onuPowerDbm = parseOnuDbmValue(onuPower);

  let onuStatus = normalizeOnuStatus(onuRaw);
  if (onuStatus === 'unknown' && onuPowerRaw) {
    const fromPowerText = normalizeOnuStatus(onuPowerRaw);
    if (
      fromPowerText === 'los' ||
      fromPowerText === 'power_off' ||
      fromPowerText === 'offline'
    ) {
      onuStatus = fromPowerText;
    }
  }
  if (onuStatus === 'unknown' && onuPowerDbm !== undefined) {
    if (onuPowerDbm === 0 || onuPowerDbm <= -40) {
      onuStatus = 'offline';
    } else if (onuPowerDbm < 0 && onuPowerDbm > -40) {
      onuStatus = 'online';
    }
  }
  if (
    onuStatus === 'unknown' &&
    (hasOnuSection || oltName || onuMac || ponPort || onuDistance)
  ) {
    const strippedPower = stripHtmlTags(onuPowerRaw).trim().toLowerCase();
    const onuText = stripHtmlTags(onuSectionHtml).toLowerCase();
    if (/\blos\b|wire\s*down|fiber\s*cut/.test(onuText)) {
      onuStatus = 'los';
    } else if (/power\s*off|dying\s*gasp/.test(onuText)) {
      onuStatus = 'power_off';
    } else if (
      strippedPower === '-' ||
      strippedPower === '--' ||
      strippedPower === 'n/a' ||
      strippedPower === '0' ||
      /\boffline\b|\bdown\b|no\s*data/.test(onuText)
    ) {
      onuStatus = 'offline';
    }
  }
  if (onuStatus === 'unknown' && inlineSignal.onuStatus) {
    onuStatus = inlineSignal.onuStatus;
  }

  return {
    ...(onlineStatus !== 'unknown' ? { onlineStatus } : {}),
    ...(onuStatus !== 'unknown' ? { onuStatus } : {}),
    ...(onuPower ? { onuPower } : {}),
    ...(oltName ? { oltName } : {}),
    ...(onuMac ? { onuMac } : {}),
    ...(ponPort ? { ponPort } : {}),
    ...(onuDistance ? { onuDistance } : {}),
    ...(onuUpdatedAt ? { onuUpdatedAt } : {}),
    ...(uptime ? { uptime } : {}),
    ...(lastLogout ? { lastLogout } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    ...(activeMac ? { activeMac } : {}),
    ...(routerVendor ? { routerVendor } : {}),
    ...(nasServer ? { nasServer } : {}),
    ...(dataUsed ? { dataUsed } : {}),
  };
}

/**
 * Parses single-customer profile/detail HTML pages (e.g. SmartISP client-info.php with
 * Account Information, Billing Information, Server Information, and Onu Information tables).
 */
export function parseSmartIspProfilePage(
  html: string,
  fallbackQuery: string,
  syncedAt: string = new Date().toISOString()
): SmartIspCustomerRecord | null {
  const ext = extractProfileTablePairs(html);
  const { pairs } = ext;
  if (pairs.length < 2) return null;

  const findVal = (re: RegExp): string => {
    const hit = pairs.find(([k]) => re.test(k));
    return hit ? hit[1] : '';
  };

  const name = cleanDisplayValue(
    findVal(/client\s*name|customer\s*name|^name$|full\s*name/i)
  );
  const username = cleanDisplayValue(
    findVal(/user\s*name|pppoe|user\s*id|client\s*code|subscription\s*id|login/i)
  );
  const phoneNumber = extractPhoneFromText(
    findVal(/mobile|phone|contact|cell/i) || ''
  );
  const packageName = cleanDisplayValue(
    findVal(/package|plan(?!\s*price)|profile|bandwidth|speed/i)
  );
  const billAmount = cleanDisplayValue(
    findVal(/^bill$|monthly\s*bill|m\.?\s*bill|plan\s*price|package\s*price|amount/i)
  );
  const dueAmount = cleanDisplayValue(findVal(/^due$|due\s*amount|payable/i));
  const expiredDate = cleanDisplayValue(
    findVal(/expir|exp\.?\s*date|bill\s*date|due\s*date/i)
  );
  const parsedRemainingDays = parseRemainingDaysVal(
    findVal(/r\.?\s*days|rem\.?\s*days|remaining/i)
  );
  const remainingDays =
    parsedRemainingDays !== null
      ? parsedRemainingDays
      : computeRemainingDaysFromExpiry(expiredDate);

  const statusText =
    findVal(/^billing\s*status$/i) ||
    findVal(/^(?!.*onu)(?!.*online).*status|state/i);
  const extraStatusText = findVal(/^__extra_billing\s*status$|^__extra_status$/i);
  const combinedBillingStatus = `${statusText} ${extraStatusText}`.trim();
  const zone = cleanDisplayValue(findVal(/^zone$|area|pop|box/i));

  // Must actually look like a customer profile containing at least 2 real fields
  const score =
    (username ? 1 : 0) +
    (phoneNumber ? 1 : 0) +
    (expiredDate ? 1 : 0) +
    (billAmount || dueAmount ? 1 : 0) +
    (packageName ? 1 : 0);
  if (score < 2) return null;

  const lineMetrics = buildLineAndOnuMetricsFromExtraction(ext, html);

  return {
    id: `sisp_live_${Date.now().toString(36)}`,
    name: name || username || fallbackQuery,
    username: username || name || fallbackQuery,
    phoneNumber: phoneNumber || extractPhoneFromText(fallbackQuery),
    packageName: packageName || undefined,
    billAmount: billAmount || undefined,
    dueAmount: dueAmount || undefined,
    expiredDate: expiredDate || 'N/A',
    remainingDays,
    status: normalizeCustomerStatus(combinedBillingStatus, remainingDays),
    ...lineMetrics,
    zone: zone || undefined,
    syncedAt,
  };
}

function extractBalancedBraceBlock(source: string, openIdx: number): string {
  if (source[openIdx] !== '{') return '';
  let depth = 0;
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i] ?? '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(openIdx, i + 1);
      }
    }
  }
  return '';
}

function extractJsScalarVars(
  scripts: string[],
  seed: Record<string, string>
): Record<string, string> {
  const vars: Record<string, string> = { ...seed };
  for (const script of scripts) {
    for (const m of script.matchAll(
      /\b(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=\s*(['"`])([^'"`\n]{1,140})\2/g
    )) {
      if (m[1] && m[3] !== undefined && !vars[m[1]]) {
        vars[m[1]] = m[3];
      }
    }
    for (const m of script.matchAll(
      /\b(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=\s*(\d{1,12})\b/g
    )) {
      if (m[1] && m[2] && !vars[m[1]]) {
        vars[m[1]] = m[2];
      }
    }
    for (const m of script.matchAll(
      /\b(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=\s*new\s+URLSearchParams\([^)]*\)\.get\(\s*(['"`])([^'"`]+)\2\s*\)/g
    )) {
      const varName = m[1];
      const paramName = m[3];
      if (varName && paramName) {
        const val = vars[paramName] || seed.subscriptionId || seed.clientId || '';
        if (val) vars[varName] = val;
      }
    }
  }
  return vars;
}

function resolveJsStringExpr(
  rawExpr: string,
  jsVars: Record<string, string>
): string {
  const expr = String(rawExpr || '').trim();
  if (!expr) return '';
  // Template literal: `...${foo}...`
  if (expr.startsWith('`') && expr.endsWith('`')) {
    return expr.slice(1, -1).replace(/\$\{([^}]+)\}/g, (_, inner) =>
      resolveJsStringExpr(inner, jsVars)
    );
  }
  // Split string concatenation on + outside quotes
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | '`' | null = null;
  let parenDepth = 0;
  let escaped = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i] ?? '';
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
    } else if (ch === '(') {
      parenDepth++;
      current += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (ch === '+' && parenDepth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  if (parts.length > 1) {
    return parts.map((p) => resolveJsStringExpr(p, jsVars)).join('');
  }

  const single = parts[0] || expr;
  if (
    (single.startsWith("'") && single.endsWith("'")) ||
    (single.startsWith('"') && single.endsWith('"'))
  ) {
    return single.slice(1, -1);
  }
  const encMatch = single.match(/^encodeURIComponent\((.+)\)$/);
  if (encMatch?.[1]) {
    return encodeURIComponent(resolveJsStringExpr(encMatch[1], jsVars));
  }
  if (/^\d+$/.test(single)) return single;
  if (/^[a-zA-Z_$][\w$]*$/.test(single)) {
    return jsVars[single] ?? '';
  }
  return '';
}

function parseJsObjectDataMap(
  objLiteral: string,
  jsVars: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  const inner = objLiteral.replace(/^\{|\}$/g, '').trim();
  if (!inner) return out;
  for (const m of inner.matchAll(
    /(['"]?)([a-zA-Z_$][\w-]*)\1\s*:\s*([^,\n}]+(?:\([^)]*\))?)/g
  )) {
    const k = m[2]?.trim();
    const rawVal = m[3]?.trim();
    if (!k || !rawVal) continue;
    let resolved = resolveJsStringExpr(rawVal, jsVars);
    if (!resolved && /^(?:subscription|sub|client|user|acct|pppoe).*id$|^id$/i.test(k)) {
      resolved = /client/i.test(k)
        ? jsVars.clientId || jsVars.subscriptionId || ''
        : jsVars.subscriptionId || jsVars.clientId || jsVars.username || '';
    } else if (!resolved && /^(?:username|pppoe|user)$/i.test(k)) {
      resolved = jsVars.username || jsVars.subscriptionId || '';
    }
    if (resolved) out[k] = resolved;
  }
  return out;
}

interface DiscoveredClientInfoRequest {
  url: string;
  method: 'GET' | 'POST';
  data?: Record<string, string>;
  priority: number;
}

export function extractClientInfoAjaxRequests(
  html: string,
  infoUrl: string,
  panelOrigin: string,
  jsVars: Record<string, string>,
  extraScripts: string[] = []
): DiscoveredClientInfoRequest[] {
  const inlineScripts = Array.from(
    html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)
  ).map((m) => m[1] || '');
  const scripts = [...inlineScripts, ...extraScripts].filter((s) => s.trim().length > 0);
  if (scripts.length === 0) return [];

  const mergedVars = extractJsScalarVars(scripts, jsVars);
  const requests: DiscoveredClientInfoRequest[] = [];
  const seen = new Set<string>();

  const isSafeReadUrlAndAction = (
    resolvedUrl: string,
    data?: Record<string, string>
  ): { safe: boolean; fullUrl: string; priority: number } => {
    if (!resolvedUrl || /\$\{/.test(resolvedUrl) || /=\s*$/.test(resolvedUrl)) {
      return { safe: false, fullUrl: '', priority: 0 };
    }
    try {
      const parsed = new URL(resolvedUrl, infoUrl);
      if (parsed.origin !== panelOrigin) {
        return { safe: false, fullUrl: '', priority: 0 };
      }
      if (/\.(css|js|png|jpg|jpeg|gif|svg|ico|woff|ttf)$/i.test(parsed.pathname)) {
        return { safe: false, fullUrl: '', priority: 0 };
      }
      const actionVal = (data?.action || parsed.searchParams.get('action') || '').toLowerCase();
      const combinedPath = `${parsed.pathname}${parsed.search}`.toLowerCase();
      if (
        /\/(?:logout|delete|remove|disconnect|kick|unbind|suspend|disable|enable|renew|pay|recharge|update|edit|save|insert|create|upload|login|password|clientsearchbykeyword)/i.test(
          combinedPath
        ) ||
        /^(?:delete|remove|disconnect|kick|unbind|suspend|disable|enable|renew|pay|recharge|update|edit|save|insert|create|clientsearchbykeyword)/i.test(
          actionVal
        )
      ) {
        return { safe: false, fullUrl: '', priority: 0 };
      }
      const relevanceStr = `${combinedPath} ${actionVal}`;
      const priority =
        /onu|olt|laser|optical|power|distance/i.test(relevanceStr)
          ? 100
          : /server|mikrotik|ppp|session|uptime|live|status/i.test(relevanceStr)
            ? 80
            : /client|info|detail/i.test(relevanceStr)
              ? 40
              : 10;
      return { safe: true, fullUrl: parsed.toString(), priority };
    } catch {
      return { safe: false, fullUrl: '', priority: 0 };
    }
  };

  const addReq = (
    rawUrl: string,
    method: 'GET' | 'POST',
    data?: Record<string, string>
  ) => {
    const check = isSafeReadUrlAndAction(rawUrl, data);
    if (!check.safe) return;
    let finalUrl = check.fullUrl;
    if (method === 'GET' && data && Object.keys(data).length > 0) {
      const u = new URL(finalUrl);
      for (const [k, v] of Object.entries(data)) {
        if (!u.searchParams.has(k)) u.searchParams.set(k, v);
      }
      finalUrl = u.toString();
    }
    const dedupeKey = `${method}|${finalUrl}|${method === 'POST' && data ? new URLSearchParams(data).toString() : ''}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    requests.push({
      url: finalUrl,
      method,
      ...(method === 'POST' && data && Object.keys(data).length > 0 ? { data } : {}),
      priority: check.priority,
    });
  };

  for (const script of scripts) {
    // 1) $.ajax({ ... }) / jQuery.ajax({ ... })
    for (const m of script.matchAll(/(?:\$|jQuery)\.ajax\s*\(\s*\{/g)) {
      const braceStart = (m.index ?? 0) + m[0].length - 1;
      const objBlock = extractBalancedBraceBlock(script, braceStart);
      if (!objBlock) continue;
      let resolvedUrl = '';
      const urlMatch = objBlock.match(/\burl\s*:\s*([^,}]+)/);
      if (urlMatch?.[1]) {
        resolvedUrl = resolveJsStringExpr(urlMatch[1], mergedVars);
      } else if (/\burl\s*,/.test(objBlock)) {
        resolvedUrl = mergedVars.url || '';
      }
      if (!resolvedUrl) continue;
      const methodMatch = objBlock.match(/\b(?:type|method)\s*:\s*(['"])(GET|POST)\1/i);
      const method: 'GET' | 'POST' =
        methodMatch?.[2]?.toUpperCase() === 'POST' ? 'POST' : 'GET';
      let dataMap: Record<string, string> | undefined;
      const dataIdx = objBlock.search(/\bdata\s*:\s*\{/);
      if (dataIdx >= 0) {
        const dBrace = objBlock.indexOf('{', dataIdx);
        const dBlock = extractBalancedBraceBlock(objBlock, dBrace);
        if (dBlock) dataMap = parseJsObjectDataMap(dBlock, mergedVars);
      } else {
        const strDataMatch = objBlock.match(/\bdata\s*:\s*([^,}]+)/);
        if (strDataMatch?.[1]) {
          const resolvedQs = resolveJsStringExpr(strDataMatch[1], mergedVars);
          if (resolvedQs.includes('=')) {
            dataMap = Object.fromEntries(new URLSearchParams(resolvedQs).entries());
          }
        }
      }
      addReq(resolvedUrl, method, dataMap);
    }

    // 2) $.post / $.get / $.getJSON / jQuery.post / jQuery.get
    for (const m of script.matchAll(
      /(?:\$|jQuery)\.(post|get|getJSON)\s*\(\s*((?:[^,()]+|\([^)]*\))+)(?:\s*,\s*(\{[^}]*\}))?/g
    )) {
      const fn = (m[1] || '').toLowerCase();
      const method: 'GET' | 'POST' = fn === 'post' ? 'POST' : 'GET';
      const resolvedUrl = resolveJsStringExpr(m[2] || '', mergedVars);
      const dataMap = m[3] ? parseJsObjectDataMap(m[3], mergedVars) : undefined;
      addReq(resolvedUrl, method, dataMap);
    }

    // 3) fetch(url, opts?)
    for (const m of script.matchAll(
      /\bfetch\s*\(\s*((?:[^,()]+|\([^)]*\))+)(?:\s*,\s*\{([\s\S]{0,600})\})?/g
    )) {
      const resolvedUrl = resolveJsStringExpr(m[1] || '', mergedVars);
      const opts = m[2] || '';
      const methodMatch = opts.match(/\bmethod\s*:\s*(['"])(GET|POST)\1/i);
      const method: 'GET' | 'POST' =
        methodMatch?.[2]?.toUpperCase() === 'POST' ? 'POST' : 'GET';
      let dataMap: Record<string, string> | undefined;
      const bodyObj = opts.match(/JSON\.stringify\s*\(\s*(\{[^}]*\})\s*\)/);
      if (bodyObj?.[1]) {
        dataMap = parseJsObjectDataMap(bodyObj[1], mergedVars);
      }
      addReq(resolvedUrl, method, dataMap);
    }

    // 4) XMLHttpRequest .open('GET'|'POST', url)
    for (const m of script.matchAll(
      /\.open\s*\(\s*(['"])(GET|POST)\1\s*,\s*((?:[^,()]+|\([^)]*\))+)/gi
    )) {
      const method: 'GET' | 'POST' =
        (m[2] || '').toUpperCase() === 'POST' ? 'POST' : 'GET';
      const resolvedUrl = resolveJsStringExpr(m[3] || '', mergedVars);
      addReq(resolvedUrl, method);
    }

    // 5) Fallback: explicit controller/API PHP URLs mentioning ONU/OLT/Server/Live
    for (const m of script.matchAll(
      /(['"`])((?:\/?(?:app\/Controller|api|ajax)\/|[a-zA-Z0-9_-]*(?:onu|olt|laser|optical|server|mikrotik|ppp|live))[a-zA-Z0-9_./-]*\.php(?:\?[^'"`\s]*)?)\1/gi
    )) {
      const raw = m[2] || '';
      if (!/onu|olt|laser|optical|server|mikrotik|ppp|live|uptime|signal/i.test(raw)) {
        continue;
      }
      const sep = raw.includes('?') ? '&' : '?';
      const subId = mergedVars.subscriptionId || mergedVars.clientId || '';
      const withId =
        subId && /=\s*$/.test(raw)
          ? `${raw}${encodeURIComponent(subId)}`
          : subId && !/subscriptionId=|clientId=|id=/i.test(raw)
            ? `${raw}${sep}subscriptionId=${encodeURIComponent(subId)}`
            : raw;
      addReq(withId, 'GET');
    }
  }

  return requests.sort((a, b) => b.priority - a.priority).slice(0, 8);
}

export function parseDynamicJsonProfileEnrichment(
  rawText: string
): Partial<SmartIspCustomerRecord> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const out: Partial<SmartIspCustomerRecord> = {};
  let rawVlan = '';

  const pickStr = (obj: Record<string, unknown>, keys: string[]): string => {
    for (const k of keys) {
      const v = obj[k];
      if (v === undefined || v === null) continue;
      const s = cleanDisplayValue(stripHtmlTags(String(v)));
      if (s) return s;
    }
    return '';
  };

  const inspectObject = (
    obj: Record<string, unknown>,
    depth: number,
    inOnuContext: boolean
  ) => {
    if (depth > 4) return;

    const nameVal = pickStr(obj, ['clientName', 'customerName', 'fullName', 'client_name']);
    if (nameVal && !out.name) out.name = nameVal;

    const usernameVal = pickStr(obj, [
      'pppoeUsername',
      'pppoe_username',
      'pppoeUser',
      'username',
      'userName',
      'subscriptionId',
    ]);
    if (usernameVal && !out.username) out.username = usernameVal;

    const phoneVal = extractPhoneFromText(
      pickStr(obj, ['mobileNo', 'mobile_no', 'mobile', 'phoneNumber', 'phone', 'contactNo'])
    );
    if (phoneVal && !out.phoneNumber) out.phoneNumber = phoneVal;

    const pkgVal = pickStr(obj, ['packagePlan', 'packageName', 'planName', 'package']);
    if (pkgVal && !out.packageName) out.packageName = pkgVal;

    const billVal = pickStr(obj, ['monthlyBill', 'billAmount', 'planPrice', 'bill']);
    if (billVal && !out.billAmount) out.billAmount = billVal;

    const dueVal = pickStr(obj, ['dueAmount', 'due_amount', 'due', 'payable']);
    if (dueVal && !out.dueAmount) out.dueAmount = dueVal;

    const expVal = pickStr(obj, ['expiryDate', 'expiredDate', 'expireDate', 'expire_date']);
    if (expVal && !out.expiredDate) out.expiredDate = expVal;

    const zoneVal = pickStr(obj, ['zoneName', 'zone_name', 'zone', 'subZone', 'area']);
    if (zoneVal && !out.zone) out.zone = zoneVal;

    const oltName = pickStr(obj, ['oltName', 'olt_name', 'oltTitle', 'oltDevice', 'olt']);
    if (oltName && !out.oltName) out.oltName = oltName;

    const onuMac = pickStr(
      obj,
      inOnuContext
        ? ['onuMac', 'onu_mac', 'ontMac', 'macAddress', 'mac']
        : ['onuMac', 'onu_mac', 'ontMac']
    );
    if (onuMac && !out.onuMac) out.onuMac = onuMac;

    const ponPort = pickStr(obj, ['ponPort', 'pon_port', 'ponId', 'pon_id', 'pon']);
    if (ponPort && !out.ponPort) out.ponPort = ponPort;

    const vlan = pickStr(obj, ['vlanId', 'vlan_id', 'vlan']);
    if (vlan && !rawVlan) rawVlan = vlan;

    const distRaw = pickStr(obj, ['onuDistance', 'onu_distance', 'fiberDistance', 'distance']);
    if (distRaw && !out.onuDistance) {
      out.onuDistance = /^\d+$/.test(distRaw) ? `${distRaw}M` : distRaw;
    }

    const updatedRaw = pickStr(obj, [
      'onuUpdatedAt',
      'updateTime',
      'update_time',
      'updatedAt',
      'updated_at',
      'lastUpdate',
      'last_update',
    ]);
    if (updatedRaw && !out.onuUpdatedAt) out.onuUpdatedAt = updatedRaw;

    const powerRaw = pickStr(obj, [
      'onuPower',
      'onu_power',
      'rxPower',
      'rx_power',
      'rxDbm',
      'rx_dbm',
      'onuRx',
      'onu_rx',
      'ponPower',
      'opticalPower',
      'optical_power',
      'laserPower',
      'power',
      'rx',
      'dbm',
      'signal',
    ]);
    if (powerRaw && !out.onuPower) {
      const normalizedPower = extractOnuPowerText(powerRaw);
      if (normalizedPower) out.onuPower = normalizedPower;
    }

    for (const htmlKey of ['html', 'content', 'table', 'body']) {
      const htmlVal = obj[htmlKey];
      if (typeof htmlVal === 'string' && /<t[rdh]\b/i.test(htmlVal)) {
        const frag = parseDynamicHtmlFragmentEnrichment(htmlVal);
        if (frag) {
          Object.assign(out, { ...frag, ...out });
        }
      }
    }

    const explicitOnuStatus = pickStr(obj, [
      'onuStatus',
      'onu_status',
      'laserStatus',
      'operStatus',
      'linkStatus',
      ...(inOnuContext ? ['status', 'state'] : []),
    ]);
    if (
      explicitOnuStatus &&
      !/^(?:success|ok|error|fail|failed)$/i.test(explicitOnuStatus) &&
      (!out.onuStatus || out.onuStatus === 'unknown')
    ) {
      const norm = normalizeOnuStatus(explicitOnuStatus);
      if (norm !== 'unknown') out.onuStatus = norm;
    }

    const onlineRaw =
      obj.onlineStatus ??
      obj.online_status ??
      obj.isOnline ??
      obj.is_online ??
      obj.online ??
      obj.pppStatus ??
      obj.mikrotikStatus;
    if (onlineRaw !== undefined && (!out.onlineStatus || out.onlineStatus === 'unknown')) {
      const normOnline = normalizeOnlineStatus(onlineRaw);
      if (normOnline !== 'unknown') out.onlineStatus = normOnline;
    }

    const uptime = pickStr(obj, ['uptime', 'upTime', 'up_time', 'sessionTime']);
    if (uptime && !out.uptime) out.uptime = uptime;

    const lastLogout = pickStr(obj, ['lastLogout', 'last_logout', 'lastOffline']);
    if (lastLogout && !out.lastLogout) out.lastLogout = lastLogout;

    const ipAddress = pickStr(obj, ['ipAddress', 'ip_address', 'framedIp', 'remoteIp']);
    if (ipAddress && !out.ipAddress) out.ipAddress = ipAddress;

    const activeMac = pickStr(obj, ['activeMac', 'active_mac', 'callerId', 'caller_id']);
    if (activeMac && !out.activeMac) out.activeMac = activeMac;

    const routerVendor = pickStr(obj, ['routerVendor', 'deviceVendor', 'vendor']);
    if (routerVendor && !out.routerVendor) out.routerVendor = routerVendor;

    const nasServer = pickStr(obj, ['nasServer', 'serverName', 'server', 'nas']);
    if (nasServer && !out.nasServer) out.nasServer = nasServer;

    const dataUsed = pickStr(obj, ['dataUsed', 'data_used', 'totalData']);
    if (dataUsed && !out.dataUsed) out.dataUsed = dataUsed;

    for (const [k, child] of Object.entries(obj)) {
      if (!child || typeof child !== 'object') continue;
      const childInOnu = inOnuContext || /onu|olt|laser|optical/i.test(k);
      if (Array.isArray(child)) {
        if (child[0] && typeof child[0] === 'object') {
          inspectObject(child[0] as Record<string, unknown>, depth + 1, childInOnu);
        }
      } else {
        inspectObject(child as Record<string, unknown>, depth + 1, childInOnu);
      }
    }
  };

  if (Array.isArray(parsed)) {
    if (parsed[0] && typeof parsed[0] === 'object') {
      inspectObject(parsed[0] as Record<string, unknown>, 0, true);
    }
  } else {
    const root = parsed as Record<string, unknown>;
    const rootLooksOnu = Boolean(
      root.oltName || root.onuMac || root.ponPort || root.power || root.rxPower || root.distance
    );
    inspectObject(root, 0, rootLooksOnu);
  }

  if (out.ponPort && rawVlan && !out.ponPort.toLowerCase().includes(rawVlan.toLowerCase())) {
    const formattedVlan = /^v/i.test(rawVlan) ? rawVlan : `V${rawVlan}`;
    out.ponPort = `${out.ponPort}, ${formattedVlan}`;
  } else if (!out.ponPort && rawVlan) {
    out.ponPort = /^v/i.test(rawVlan) ? rawVlan : `V${rawVlan}`;
  }

  const dbm = parseOnuDbmValue(out.onuPower);
  if ((!out.onuStatus || out.onuStatus === 'unknown') && dbm !== undefined) {
    out.onuStatus = dbm === 0 || dbm <= -40 ? 'offline' : 'online';
  }
  if ((!out.onuStatus || out.onuStatus === 'unknown') && out.onuPower) {
    const fromPower = normalizeOnuStatus(out.onuPower);
    if (fromPower !== 'unknown') out.onuStatus = fromPower;
  }
  if ((!out.onlineStatus || out.onlineStatus === 'unknown') && out.uptime) {
    if (/\d+\s*[hmsd]|\d+:\d+/.test(out.uptime)) {
      out.onlineStatus = 'online';
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

function parseDynamicHtmlFragmentEnrichment(
  rawHtml: string
): Partial<SmartIspCustomerRecord> | null {
  const safe = stripHtmlNonRenderedSections(rawHtml).trim();
  if (!safe) return null;
  const wrapped = /<table\b/i.test(safe)
    ? safe
    : `<table><tbody>${/<tr\b/i.test(safe) ? safe : ''}</tbody></table>`;
  const parsedFull = parseSmartIspProfilePage(wrapped, '', new Date().toISOString());
  if (parsedFull) return parsedFull;
  const ext = extractProfileTablePairs(wrapped);
  if (ext.pairs.length === 0) return null;
  const metrics = buildLineAndOnuMetricsFromExtraction(ext, wrapped);
  return Object.keys(metrics).length > 0 ? metrics : null;
}

function mergeDynamicEnrichment(
  profile: SmartIspCustomerRecord,
  enrichment: Partial<SmartIspCustomerRecord>
): SmartIspCustomerRecord {
  const next: SmartIspCustomerRecord = {
    ...profile,
    ...(enrichment.name && (!profile.name || profile.name === profile.username)
      ? { name: enrichment.name }
      : {}),
    ...(enrichment.username && (!profile.username || profile.username === '-')
      ? { username: enrichment.username }
      : {}),
    ...(enrichment.phoneNumber && !profile.phoneNumber
      ? { phoneNumber: enrichment.phoneNumber }
      : {}),
    ...(enrichment.packageName && !profile.packageName
      ? { packageName: enrichment.packageName }
      : {}),
    ...(enrichment.billAmount && !profile.billAmount
      ? { billAmount: enrichment.billAmount }
      : {}),
    ...(enrichment.dueAmount && !profile.dueAmount
      ? { dueAmount: enrichment.dueAmount }
      : {}),
    ...(enrichment.expiredDate && (!profile.expiredDate || profile.expiredDate === 'N/A')
      ? {
          expiredDate: enrichment.expiredDate,
          remainingDays:
            profile.remainingDays ?? computeRemainingDaysFromExpiry(enrichment.expiredDate),
        }
      : {}),
    ...(enrichment.status && enrichment.status !== 'unknown' && profile.status === 'unknown'
      ? { status: enrichment.status }
      : {}),
    ...(enrichment.zone && !profile.zone ? { zone: enrichment.zone } : {}),
    ...(enrichment.oltName ? { oltName: enrichment.oltName } : {}),
    ...(enrichment.onuMac ? { onuMac: enrichment.onuMac } : {}),
    ...(enrichment.ponPort ? { ponPort: enrichment.ponPort } : {}),
    ...(enrichment.onuDistance ? { onuDistance: enrichment.onuDistance } : {}),
    ...(enrichment.onuUpdatedAt ? { onuUpdatedAt: enrichment.onuUpdatedAt } : {}),
    ...(enrichment.onuPower ? { onuPower: enrichment.onuPower } : {}),
    ...(enrichment.onuStatus && enrichment.onuStatus !== 'unknown'
      ? { onuStatus: enrichment.onuStatus }
      : {}),
    ...(enrichment.uptime ? { uptime: enrichment.uptime } : {}),
    ...(enrichment.lastLogout ? { lastLogout: enrichment.lastLogout } : {}),
    ...(enrichment.ipAddress ? { ipAddress: enrichment.ipAddress } : {}),
    ...(enrichment.activeMac ? { activeMac: enrichment.activeMac } : {}),
    ...(enrichment.routerVendor ? { routerVendor: enrichment.routerVendor } : {}),
    ...(enrichment.nasServer ? { nasServer: enrichment.nasServer } : {}),
    ...(enrichment.dataUsed ? { dataUsed: enrichment.dataUsed } : {}),
    ...(enrichment.onlineStatus && enrichment.onlineStatus !== 'unknown'
      ? { onlineStatus: enrichment.onlineStatus }
      : {}),
  };

  if ((!next.onuStatus || next.onuStatus === 'unknown') && next.onuPower) {
    const dbm = parseOnuDbmValue(next.onuPower);
    if (dbm !== undefined) {
      next.onuStatus = dbm === 0 || dbm <= -40 ? 'offline' : 'online';
    } else {
      const fromText = normalizeOnuStatus(next.onuPower);
      if (fromText !== 'unknown') next.onuStatus = fromText;
    }
  }
  return next;
}

const externalScriptCache = new Map<string, { text: string; fetchedAt: number }>();

async function fetchLocalCustomScriptBodies(
  infoHtml: string,
  infoUrl: string,
  panelOrigin: string,
  cookies: Map<string, string>
): Promise<string[]> {
  const candidates: string[] = [];
  for (const m of infoHtml.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    const rawSrc = m[1]?.trim();
    if (!rawSrc) continue;
    if (
      /jquery|bootstrap|datatables|chart|select2|sweetalert|toastr|moment|popper|fontawesome|adminlte|pace|overlayscrollbars|apexcharts|echarts|summernote|codemirror|feather|lucide|alpine|tailwind/i.test(
        rawSrc
      )
    ) {
      continue;
    }
    try {
      const u = new URL(rawSrc, infoUrl);
      if (u.origin === panelOrigin && !candidates.includes(u.toString())) {
        candidates.push(u.toString());
      }
    } catch {
      // ignore invalid script src
    }
    if (candidates.length >= 3) break;
  }
  if (candidates.length === 0) return [];

  const now = Date.now();
  const bodies: string[] = [];
  await Promise.allSettled(
    candidates.map(async (srcUrl) => {
      const cached = externalScriptCache.get(srcUrl);
      if (cached && now - cached.fetchedAt < 10 * 60 * 1000) {
        bodies.push(cached.text);
        return;
      }
      try {
        const res = await safeSessionFetch(srcUrl, cookies, {
          method: 'GET',
          headers: { Referer: infoUrl },
        });
        if (res.status >= 200 && res.status < 300 && res.text && res.text.length < 350_000) {
          externalScriptCache.set(srcUrl, { text: res.text, fetchedAt: now });
          bodies.push(res.text);
        }
      } catch {
        // ignore optional script fetch failure
      }
    })
  );
  return bodies;
}

async function enrichProfileFromClientInfoScripts(
  profile: SmartIspCustomerRecord,
  infoHtml: string,
  infoUrl: string,
  panelOrigin: string,
  cookies: Map<string, string>,
  subscriptionIdParam: string
): Promise<SmartIspCustomerRecord> {
  const clientIdMatch = stripHtmlNonRenderedSections(infoHtml).match(
    /Client\s*ID\s*:?\s*<\/t[hd]>\s*<t[hd][^>]*>\s*([^<\s]+)/i
  );
  const clientId = clientIdMatch?.[1]?.trim() || '';
  const jsVarsSeed = {
    subscriptionId: subscriptionIdParam || profile.username,
    subId: subscriptionIdParam || profile.username,
    sub_id: subscriptionIdParam || profile.username,
    clientId: clientId || subscriptionIdParam || profile.username,
    client_id: clientId || subscriptionIdParam || profile.username,
    cid: clientId || subscriptionIdParam || profile.username,
    id: clientId || subscriptionIdParam || profile.username,
    username: profile.username,
    user: profile.username,
    pppoe: profile.username,
    pppoeUser: profile.username,
  };

  let requests = extractClientInfoAjaxRequests(infoHtml, infoUrl, panelOrigin, jsVarsSeed);
  const hasHighValueReq = requests.some((r) => r.priority >= 80);
  if (!hasHighValueReq) {
    const extScripts = await fetchLocalCustomScriptBodies(
      infoHtml,
      infoUrl,
      panelOrigin,
      cookies
    );
    if (extScripts.length > 0) {
      requests = extractClientInfoAjaxRequests(
        infoHtml,
        infoUrl,
        panelOrigin,
        jsVarsSeed,
        extScripts
      );
    }
  }
  if (requests.length === 0) return profile;

  let merged = profile;
  const results = await Promise.allSettled(
    requests.map(async (req) => {
      try {
        const res = await safeSessionFetch(req.url, cookies, {
          method: req.method,
          headers: {
            Referer: infoUrl,
            'X-Requested-With': 'XMLHttpRequest',
            ...(req.method === 'POST' && req.data
              ? { 'Content-Type': 'application/x-www-form-urlencoded' }
              : {}),
          },
          ...(req.method === 'POST' && req.data
            ? { body: new URLSearchParams(req.data).toString() }
            : {}),
        });
        if (res.status < 200 || res.status >= 300) return null;
        if (looksLikeLoginPage(res.text, res.finalUrl)) return null;
        const trimmed = res.text.trimStart();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          return parseDynamicJsonProfileEnrichment(res.text);
        }
        return parseDynamicHtmlFragmentEnrichment(res.text);
      } catch {
        return null;
      }
    })
  );

  for (const r of results) {
    if (r.status === 'fulfilled' && r.value) {
      merged = mergeDynamicEnrichment(merged, r.value);
    }
  }
  return merged;
}

/**
 * Verifies a customer's live billing/account status directly against the connected
 * ISP billing website (using Web Login session cookies — no API required).
 */
export async function liveVerifySmartIspCustomer(
  uid: string,
  cfg: SmartIspConfig,
  query: string
): Promise<{
  matches: SmartIspCustomerRecord[];
  verifiedPath: string;
} | null> {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || !cfg.panelUrl.trim()) return null;
  if (cfg.authMode === 'web_login' && (!cfg.username.trim() || !cfg.password)) {
    return null;
  }
  if (cfg.authMode === 'api_key' && !cfg.password) {
    return null;
  }

  const syncedAt = new Date().toISOString();
  let cookies = new Map<string, string>();
  let panelOrigin: string;
  const extraHeaders: Record<string, string> = {};

  if (cfg.authMode === 'api_key') {
    const baseUrl = await assertSafeSmartIspUrl(cfg.panelUrl);
    panelOrigin = baseUrl.origin;
    Object.assign(extraHeaders, buildApiKeyHeaders(cfg));
  } else {
    const session = await loginToSmartIspPanel(uid, cfg, false);
    cookies = session.cookies;
    panelOrigin = session.panelOrigin;
  }

  const encoded = encodeURIComponent(cleanQuery);

  const scoreProfileRichness = (p: SmartIspCustomerRecord): number =>
    (p.onuPower ? 5 : 0) +
    (p.oltName ? 3 : 0) +
    (p.ponPort ? 3 : 0) +
    (p.onuMac ? 2 : 0) +
    (p.uptime ? 2 : 0) +
    (p.expiredDate && p.expiredDate !== 'N/A' ? 2 : 0) +
    (p.packageName ? 1 : 0) +
    (p.billAmount || p.dueAmount ? 1 : 0) +
    (p.phoneNumber ? 1 : 0) +
    (p.ipAddress ? 1 : 0);

  const fetchClientInfoPage = async (
    candidateIds: Array<string | number | undefined>,
    fallbackLabel: string,
    fallbackName?: string
  ): Promise<SmartIspCustomerRecord | null> => {
    const tried = new Set<string>();
    let bestProfile: SmartIspCustomerRecord | null = null;
    let bestRichness = -1;

    for (const rawId of candidateIds) {
      const cleanId = stripHtmlTags(String(rawId ?? '')).trim();
      if (!cleanId || tried.has(cleanId)) continue;
      tried.add(cleanId);

      const infoUrl = new URL(
        `/client-info.php?subscriptionId=${encodeURIComponent(cleanId)}`,
        panelOrigin
      ).toString();
      try {
        let infoRes = await safeSessionFetch(infoUrl, cookies, {
          method: 'GET',
          headers: { Referer: panelOrigin },
        });
        if (
          cfg.authMode !== 'api_key' &&
          looksLikeLoginPage(infoRes.text, infoRes.finalUrl)
        ) {
          const fresh = await loginToSmartIspPanel(uid, cfg, true);
          cookies = fresh.cookies;
          infoRes = await safeSessionFetch(infoUrl, cookies, {
            method: 'GET',
            headers: { Referer: fresh.panelOrigin },
          });
        }
        if (
          infoRes.status >= 200 &&
          infoRes.status < 300 &&
          !looksLikeLoginPage(infoRes.text, infoRes.finalUrl)
        ) {
          const staticProfile = parseSmartIspProfilePage(
            infoRes.text,
            fallbackLabel || cleanId,
            syncedAt
          );
          const seedProfile: SmartIspCustomerRecord = staticProfile || {
            id: `sisp_live_${Date.now().toString(36)}`,
            name: fallbackName || fallbackLabel || cleanId,
            username: fallbackLabel || cleanId,
            phoneNumber: extractPhoneFromText(fallbackLabel),
            expiredDate: 'N/A',
            remainingDays: null,
            status: 'unknown',
            syncedAt,
          };

          const enriched = await enrichProfileFromClientInfoScripts(
            seedProfile,
            infoRes.text,
            infoUrl,
            panelOrigin,
            cookies,
            cleanId
          );

          const hasRealData =
            Boolean(staticProfile) ||
            Boolean(
              enriched.onuPower ||
                enriched.oltName ||
                enriched.ponPort ||
                enriched.onuMac ||
                enriched.uptime ||
                enriched.ipAddress ||
                (enriched.expiredDate && enriched.expiredDate !== 'N/A') ||
                enriched.packageName
            );

          if (hasRealData) {
            const richness = scoreProfileRichness(enriched);
            if (richness > bestRichness) {
              bestRichness = richness;
              bestProfile = enriched;
            }
            if (enriched.onuPower || (enriched.oltName && enriched.expiredDate !== 'N/A')) {
              return bestProfile;
            }
          } else {
            const extPreview = extractProfileTablePairs(infoRes.text);
            console.warn(
              `[SmartISP Live] No profile fields parsed from ${infoUrl} (html=${infoRes.text.length}B, pairs=${extPreview.pairs.length}, onuPairs=${extPreview.onuPairs.length}, serverPairs=${extPreview.serverPairs.length})`
            );
          }
        } else {
          console.warn(
            `[SmartISP Live] client-info fetch skipped ${infoUrl} (status=${infoRes.status}, finalUrl=${infoRes.finalUrl})`
          );
        }
      } catch (err) {
        console.warn(
          `[SmartISP Live] client-info error ${infoUrl}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    return bestProfile;
  };

  // Fast-path: SmartISP native live keyword search + client-info.php profile verification
  if (
    !cfg.liveSearchPath?.trim() &&
    cfg.authMode === 'web_login' &&
    cfg.softwareType === 'smartisp'
  ) {
    try {
      const searchUrl = new URL(
        '/app/Controller/ajaxDataFetchController.php',
        panelOrigin
      ).toString();
      const bodyParams = new URLSearchParams({
        keyword: cleanQuery,
        action: 'clientSearchByKeyword',
      });
      let sRes = await safeSessionFetch(searchUrl, cookies, {
        method: 'POST',
        body: bodyParams.toString(),
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: panelOrigin,
        },
      });
      if (looksLikeLoginPage(sRes.text, sRes.finalUrl)) {
        const fresh = await loginToSmartIspPanel(uid, cfg, true);
        cookies = fresh.cookies;
        sRes = await safeSessionFetch(searchUrl, cookies, {
          method: 'POST',
          body: bodyParams.toString(),
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Requested-With': 'XMLHttpRequest',
            Referer: fresh.panelOrigin,
          },
        });
      }
      if (sRes.status >= 200 && sRes.status < 300) {
        const sj = JSON.parse(sRes.text) as {
          status?: string;
          data?: Array<{ id?: string | number; subscriptionId?: string; clientName?: string }>;
        };
        if (sj?.status === 'success' && Array.isArray(sj.data) && sj.data.length > 0) {
          const verifiedMatches: SmartIspCustomerRecord[] = [];
          for (const hit of sj.data.slice(0, 3)) {
            if (!hit?.id && !hit?.subscriptionId) continue;
            const subLabel = stripHtmlTags(String(hit.subscriptionId || cleanQuery));
            const hitName = hit.clientName ? stripHtmlTags(String(hit.clientName)) : undefined;
            const profile = await fetchClientInfoPage(
              [hit.subscriptionId, hit.id],
              subLabel,
              hitName
            );
            if (profile) {
              verifiedMatches.push(profile);
              continue;
            }
            if (hit.subscriptionId || hit.clientName) {
              verifiedMatches.push({
                id: `sisp_kw_${String(hit.id ?? hit.subscriptionId)}`,
                name: stripHtmlTags(String(hit.clientName || hit.subscriptionId || cleanQuery)),
                username: subLabel || cleanQuery,
                phoneNumber: extractPhoneFromText(cleanQuery),
                expiredDate: 'N/A',
                remainingDays: null,
                status: 'unknown',
                syncedAt,
              });
            }
          }
          if (verifiedMatches.length > 0) {
            // If SmartISP client-info didn't include online/ONU status, probe live PPPoE client list quickly to enrich
            const needsOnlineEnrichList = verifiedMatches.filter(
              (m) => !m.onlineStatus || m.onlineStatus === 'unknown'
            );
            if (needsOnlineEnrichList.length > 0) {
              const enrichSearchTerm =
                needsOnlineEnrichList.length === 1
                  ? needsOnlineEnrichList[0]?.username || cleanQuery
                  : cleanQuery;
              try {
                const pppRes = await safeSessionFetch(
                  new URL(
                    `/app/Controller/ajaxDataFetchClientList.php?draw=1&start=0&length=10&search[value]=${encodeURIComponent(enrichSearchTerm)}`,
                    panelOrigin
                  ).toString(),
                  cookies,
                  {
                    method: 'GET',
                    headers: {
                      Referer: panelOrigin,
                      'X-Requested-With': 'XMLHttpRequest',
                      ...extraHeaders,
                    },
                  }
                );
                if (pppRes.status >= 200 && pppRes.status < 300) {
                  const pppRows = parseRowsFromJson(pppRes.text, syncedAt);
                  for (const vm of verifiedMatches) {
                    const matchRow = pppRows.find(
                      (r) =>
                        r.username.toLowerCase() === vm.username.toLowerCase() ||
                        (vm.phoneNumber &&
                          normalizePhoneKey(r.phoneNumber) ===
                            normalizePhoneKey(vm.phoneNumber))
                    );
                    if (matchRow) {
                      if (
                        (!vm.onlineStatus || vm.onlineStatus === 'unknown') &&
                        matchRow.onlineStatus &&
                        matchRow.onlineStatus !== 'unknown'
                      ) {
                        vm.onlineStatus = matchRow.onlineStatus;
                      }
                      if (
                        (!vm.onuStatus || vm.onuStatus === 'unknown') &&
                        matchRow.onuStatus &&
                        matchRow.onuStatus !== 'unknown'
                      ) {
                        vm.onuStatus = matchRow.onuStatus;
                      }
                      if (!vm.onuPower && matchRow.onuPower) {
                        vm.onuPower = matchRow.onuPower;
                      }
                      if (!vm.uptime && matchRow.uptime) {
                        vm.uptime = matchRow.uptime;
                      }
                      if (!vm.lastLogout && matchRow.lastLogout) {
                        vm.lastLogout = matchRow.lastLogout;
                      }
                      if (!vm.ipAddress && matchRow.ipAddress) {
                        vm.ipAddress = matchRow.ipAddress;
                      }
                    }
                  }
                }
              } catch {
                // optional enrichment failed cleanly
              }
            }
            return {
              matches: verifiedMatches,
              verifiedPath: '/client-info.php',
            };
          }
        }
      }
    } catch {
      // Fall through to direct client-info.php / generic URL search
    }

    // Direct client-info.php lookup if query looks like a subscriptionId / username (e.g. neon202)
    if (!/\s/.test(cleanQuery) && cleanQuery.length >= 2) {
      const directProfile = await fetchClientInfoPage([cleanQuery], cleanQuery);
      if (directProfile) {
        return {
          matches: [directProfile],
          verifiedPath: '/client-info.php',
        };
      }
    }
  }

  const candidateUrls: Array<{ url: string; label: string }> = [];

  if (cfg.liveSearchPath && cfg.liveSearchPath.trim()) {
    const rawTpl = cfg.liveSearchPath.trim();
    const expanded = rawTpl.includes('{query}')
      ? rawTpl.replace(/\{query\}/g, encoded)
      : `${rawTpl}${rawTpl.includes('?') ? '&' : '?'}search=${encoded}`;
    candidateUrls.push({
      url: new URL(expanded, panelOrigin).toString(),
      label: rawTpl,
    });
  } else {
    if (cfg.softwareType === 'smartisp') {
      candidateUrls.push({
        url: new URL(
          `/app/Controller/ajaxDataFetchClientList.php?draw=1&start=0&length=20&search[value]=${encoded}`,
          panelOrigin
        ).toString(),
        label: '/app/Controller/ajaxDataFetchClientList.php',
      });
      candidateUrls.push({
        url: new URL(
          `/app/Controller/ajaxDataFetchAccountController.php?draw=1&start=0&length=20&search[value]=${encoded}`,
          panelOrigin
        ).toString(),
        label: '/app/Controller/ajaxDataFetchAccountController.php',
      });
    }

    const basePaths: string[] = [];
    if (cfg.clientListPath?.trim()) basePaths.push(cfg.clientListPath.trim());
    if (
      cfg.lastSourcePath?.trim() &&
      !basePaths.includes(cfg.lastSourcePath.trim())
    ) {
      basePaths.push(cfg.lastSourcePath.trim());
    }
    const defaults =
      SOFTWARE_CLIENT_PATHS[cfg.softwareType || 'smartisp'] ||
      SOFTWARE_CLIENT_PATHS.custom;
    for (const p of defaults.slice(0, 3)) {
      if (!basePaths.includes(p)) basePaths.push(p);
    }

    const queryParams = ['search', 'q', 'keyword', 'search[value]'];
    for (const bp of basePaths.slice(0, 3)) {
      const sep = bp.includes('?') ? '&' : '?';
      for (const param of queryParams) {
        const pathWithQuery = `${bp}${sep}${param}=${encoded}`;
        candidateUrls.push({
          url: new URL(pathWithQuery, panelOrigin).toString(),
          label: `${bp}${sep}${param}=...`,
        });
      }
    }
  }

  const startedAt = Date.now();
  const MAX_LIVE_BUDGET_MS = 12_000;

  for (const cand of candidateUrls) {
    if (Date.now() - startedAt > MAX_LIVE_BUDGET_MS) break;

    let res: SafeFetchResult;
    try {
      res = await safeSessionFetch(cand.url, cookies, {
        method: 'GET',
        headers: { Referer: panelOrigin, ...extraHeaders },
      });
    } catch {
      continue;
    }

    if (res.status < 200 || res.status >= 300) continue;

    if (
      cfg.authMode !== 'api_key' &&
      looksLikeLoginPage(res.text, res.finalUrl)
    ) {
      try {
        const fresh = await loginToSmartIspPanel(uid, cfg, true);
        cookies = fresh.cookies;
        res = await safeSessionFetch(cand.url, cookies, {
          method: 'GET',
          headers: { Referer: fresh.panelOrigin },
        });
        if (looksLikeLoginPage(res.text, res.finalUrl)) return null;
      } catch {
        return null;
      }
    }

    const ct = res.contentType.toLowerCase();
    let parsedRows: SmartIspCustomerRecord[] = [];

    if (
      ct.includes('application/json') ||
      res.text.trimStart().startsWith('{') ||
      res.text.trimStart().startsWith('[')
    ) {
      parsedRows = parseRowsFromJson(res.text, syncedAt);
    } else {
      parsedRows = parseSmartIspHtmlTables(res.text, syncedAt);
      if (parsedRows.length === 0) {
        const profile = parseSmartIspProfilePage(res.text, cleanQuery, syncedAt);
        if (profile) parsedRows = [profile];
      }
    }

    if (parsedRows.length > 0) {
      const matched = searchSmartIspCustomers(cleanQuery, parsedRows);
      if (matched.length > 0) {
        if (
          cfg.softwareType === 'smartisp' &&
          cfg.authMode === 'web_login' &&
          matched[0]?.username &&
          (!matched[0].onuStatus || matched[0].onuStatus === 'unknown' || !matched[0].onuPower)
        ) {
          const infoProfile = await fetchClientInfoPage(
            [matched[0].username],
            matched[0].username
          );
          if (infoProfile) {
            matched[0] = {
              ...matched[0],
              ...(infoProfile.onlineStatus && (!matched[0].onlineStatus || matched[0].onlineStatus === 'unknown')
                ? { onlineStatus: infoProfile.onlineStatus }
                : {}),
              ...(infoProfile.onuStatus ? { onuStatus: infoProfile.onuStatus } : {}),
              ...(infoProfile.onuPower ? { onuPower: infoProfile.onuPower } : {}),
              ...(infoProfile.oltName ? { oltName: infoProfile.oltName } : {}),
              ...(infoProfile.onuMac ? { onuMac: infoProfile.onuMac } : {}),
              ...(infoProfile.ponPort ? { ponPort: infoProfile.ponPort } : {}),
              ...(infoProfile.onuDistance ? { onuDistance: infoProfile.onuDistance } : {}),
              ...(infoProfile.onuUpdatedAt ? { onuUpdatedAt: infoProfile.onuUpdatedAt } : {}),
              ...(infoProfile.uptime && !matched[0].uptime ? { uptime: infoProfile.uptime } : {}),
              ...(infoProfile.lastLogout && !matched[0].lastLogout
                ? { lastLogout: infoProfile.lastLogout }
                : {}),
              ...(infoProfile.ipAddress && !matched[0].ipAddress
                ? { ipAddress: infoProfile.ipAddress }
                : {}),
              ...(infoProfile.activeMac ? { activeMac: infoProfile.activeMac } : {}),
              ...(infoProfile.routerVendor ? { routerVendor: infoProfile.routerVendor } : {}),
              ...(infoProfile.nasServer ? { nasServer: infoProfile.nasServer } : {}),
              ...(infoProfile.dataUsed ? { dataUsed: infoProfile.dataUsed } : {}),
            };
          }
        }
        return { matches: matched, verifiedPath: cand.label };
      }
    }
  }

  return null;
}

/**
 * Looks up a SmartISP customer by phone number, PPPoE username, or name.
 */
export function searchSmartIspCustomers(
  query: string,
  customers: SmartIspCustomerRecord[]
): SmartIspCustomerRecord[] {
  const clean = String(query || '').trim();
  if (!clean || customers.length === 0) return [];

  const phoneKey = normalizePhoneKey(clean);
  const lower = clean.toLowerCase();

  // Exact phone or exact username first
  const exact = customers.filter((c) => {
    if (phoneKey.length >= 8 && normalizePhoneKey(c.phoneNumber) === phoneKey) {
      return true;
    }
    if (c.username && c.username.toLowerCase() === lower) {
      return true;
    }
    return false;
  });
  if (exact.length > 0) return exact.slice(0, 5);

  // Partial username or customer name fallback
  return customers
    .filter(
      (c) =>
        c.username.toLowerCase().includes(lower) ||
        c.name.toLowerCase().includes(lower) ||
        (phoneKey.length >= 6 &&
          normalizePhoneKey(c.phoneNumber).includes(phoneKey))
    )
    .slice(0, 5);
}
