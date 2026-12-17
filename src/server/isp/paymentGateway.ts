import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  PaymentGatewayCheckoutSession,
  PaymentGatewayConfig,
  PaymentGatewayProvider,
  PaymentProvider,
  PublicPaymentGatewayConfig,
} from '../../shared/types.ts';
import { getTenantDir } from '../config/store.ts';

const VALID_GATEWAY_PROVIDERS: PaymentGatewayProvider[] = [
  'none',
  'bkash_tokenized',
  'sslcommerz',
  'uddoktapay',
  'aamarpay',
  'custom_api',
];

export function getPaymentGatewayLabel(provider: PaymentGatewayProvider): string {
  switch (provider) {
    case 'bkash_tokenized':
      return 'bKash Checkout';
    case 'sslcommerz':
      return 'SSLCommerz';
    case 'uddoktapay':
      return 'UddoktaPay';
    case 'aamarpay':
      return 'aamarPay';
    case 'custom_api':
      return 'Online Payment Gateway';
    default:
      return 'Manual TrxID';
  }
}

export function mapGatewayToPaymentProvider(
  provider: PaymentGatewayProvider
): PaymentProvider {
  if (provider === 'bkash_tokenized') return 'bkash';
  return 'manual';
}

export function getDefaultPaymentGatewayConfig(): PaymentGatewayConfig {
  return {
    enabled: false,
    provider: 'none',
    sandbox: true,
    baseUrl: '',
    storeId: '',
    storePassword: '',
    apiKey: '',
    username: '',
    password: '',
    webhookSecret: '',
    currency: 'BDT',
    autoReconnectOnGatewayPay: true,
  };
}

function isBlockedPrivateOrMetadataHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h === '169.254.169.254' ||
    h === 'metadata.google.internal' ||
    h.endsWith('.internal') ||
    h.endsWith('.local')
  ) {
    return true;
  }
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\./.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function assertSafeGatewayUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Payment gateway URL must use https:// or http://.');
  }
  if (isBlockedPrivateOrMetadataHost(url.hostname)) {
    throw new Error('Blocked private or internal payment gateway host.');
  }
  return url;
}

export function sanitizePaymentGatewayConfig(
  input: Partial<PaymentGatewayConfig> | undefined,
  fallback: PaymentGatewayConfig = getDefaultPaymentGatewayConfig()
): PaymentGatewayConfig {
  if (!input || typeof input !== 'object') return fallback;

  const provider: PaymentGatewayProvider = VALID_GATEWAY_PROVIDERS.includes(
    input.provider as PaymentGatewayProvider
  )
    ? (input.provider as PaymentGatewayProvider)
    : fallback.provider;

  let baseUrl = fallback.baseUrl || '';
  if (typeof input.baseUrl === 'string') {
    const trimmed = input.baseUrl.trim().replace(/\/+$/, '').slice(0, 300);
    if (!trimmed) {
      baseUrl = '';
    } else {
      try {
        const u = assertSafeGatewayUrl(
          /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
        );
        baseUrl = `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
      } catch {
        // retain fallback on invalid URL
      }
    }
  }

  return {
    enabled:
      typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    provider,
    sandbox:
      typeof input.sandbox === 'boolean' ? input.sandbox : fallback.sandbox,
    baseUrl,
    storeId:
      typeof input.storeId === 'string'
        ? input.storeId.trim().slice(0, 160)
        : fallback.storeId || '',
    storePassword:
      typeof input.storePassword === 'string' && input.storePassword.trim().length > 0
        ? input.storePassword.trim().slice(0, 240)
        : fallback.storePassword || '',
    apiKey:
      typeof input.apiKey === 'string' && input.apiKey.trim().length > 0
        ? input.apiKey.trim().slice(0, 300)
        : fallback.apiKey || '',
    username:
      typeof input.username === 'string'
        ? input.username.trim().slice(0, 120)
        : fallback.username || '',
    password:
      typeof input.password === 'string' && input.password.length > 0
        ? input.password.slice(0, 200)
        : fallback.password || '',
    webhookSecret:
      typeof input.webhookSecret === 'string' && input.webhookSecret.trim().length > 0
        ? input.webhookSecret.trim().slice(0, 200)
        : fallback.webhookSecret || '',
    currency:
      typeof input.currency === 'string' && input.currency.trim()
        ? input.currency.trim().toUpperCase().slice(0, 8)
        : fallback.currency || 'BDT',
    autoReconnectOnGatewayPay:
      typeof input.autoReconnectOnGatewayPay === 'boolean'
        ? input.autoReconnectOnGatewayPay
        : fallback.autoReconnectOnGatewayPay !== false,
  };
}

export function toPublicPaymentGatewayConfig(
  cfg?: PaymentGatewayConfig
): PublicPaymentGatewayConfig {
  const resolved = cfg || getDefaultPaymentGatewayConfig();
  const { storePassword, apiKey, password, webhookSecret, ...rest } = resolved;
  return {
    ...rest,
    storePasswordSet: Boolean(storePassword && storePassword.trim().length > 0),
    apiKeySet: Boolean(apiKey && apiKey.trim().length > 0),
    passwordSet: Boolean(password && password.length > 0),
    webhookSecretSet: Boolean(webhookSecret && webhookSecret.trim().length > 0),
  };
}

function getSessionsPath(uid: string): string {
  return path.join(getTenantDir(uid), 'gateway_sessions.json');
}

export function loadGatewaySessions(uid: string): PaymentGatewayCheckoutSession[] {
  const filePath = getSessionsPath(uid);
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed)
      ? (parsed as PaymentGatewayCheckoutSession[])
      : [];
  } catch {
    return [];
  }
}

export function saveGatewaySessions(
  uid: string,
  sessions: PaymentGatewayCheckoutSession[]
): PaymentGatewayCheckoutSession[] {
  const filePath = getSessionsPath(uid);
  const trimmed = sessions.slice(0, 300);
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  fs.renameSync(tmp, filePath);
  return trimmed;
}

function resolveProviderEndpoints(cfg: PaymentGatewayConfig): {
  baseUrl: string;
} {
  if (cfg.baseUrl) {
    assertSafeGatewayUrl(cfg.baseUrl);
    return { baseUrl: cfg.baseUrl.replace(/\/+$/, '') };
  }
  switch (cfg.provider) {
    case 'bkash_tokenized':
      return {
        baseUrl: cfg.sandbox
          ? 'https://tokenized.sandbox.bka.sh/v1.2.0-beta'
          : 'https://tokenized.pay.bka.sh/v1.2.0-beta',
      };
    case 'sslcommerz':
      return {
        baseUrl: cfg.sandbox
          ? 'https://sandbox.sslcommerz.com'
          : 'https://securepay.sslcommerz.com',
      };
    case 'aamarpay':
      return {
        baseUrl: cfg.sandbox
          ? 'https://sandbox.aamarpay.com'
          : 'https://secure.aamarpay.com',
      };
    case 'uddoktapay':
      throw new Error('UddoktaPay base URL is required (e.g. https://pay.yourdomain.com).');
    case 'custom_api':
      throw new Error('Custom payment gateway base URL is required.');
    default:
      throw new Error('Select a payment gateway provider first.');
  }
}

async function fetchJsonWithTimeout(
  urlStr: string,
  init: RequestInit
): Promise<{ status: number; data: Record<string, unknown> }> {
  assertSafeGatewayUrl(urlStr);
  const res = await fetch(urlStr, {
    ...init,
    signal: AbortSignal.timeout(12_000),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    const parsed = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === 'object') {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = { rawText: text.slice(0, 300) };
  }
  return { status: res.status, data };
}

async function grantBkashToken(cfg: PaymentGatewayConfig, baseUrl: string): Promise<string> {
  if (!cfg.storeId || !cfg.storePassword || !cfg.username || !cfg.password) {
    throw new Error(
      'bKash App Key (Store ID), App Secret, Username, and Password are required.'
    );
  }
  const { status, data } = await fetchJsonWithTimeout(
    `${baseUrl}/tokenized/checkout/token/grant`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        username: cfg.username,
        password: cfg.password,
      },
      body: JSON.stringify({
        app_key: cfg.storeId,
        app_secret: cfg.storePassword,
      }),
    }
  );
  const token = typeof data.id_token === 'string' ? data.id_token : '';
  if (status >= 400 || !token) {
    throw new Error(
      String(data.statusMessage || data.msg || `bKash token grant failed (HTTP ${status})`)
    );
  }
  return token;
}

export async function testPaymentGatewayConnection(
  cfg: PaymentGatewayConfig
): Promise<{ ok: boolean; provider: PaymentGatewayProvider; message: string }> {
  if (cfg.provider === 'none') {
    return {
      ok: false,
      provider: cfg.provider,
      message: 'Select a payment gateway provider first.',
    };
  }
  const { baseUrl } = resolveProviderEndpoints(cfg);

  if (cfg.provider === 'bkash_tokenized') {
    await grantBkashToken(cfg, baseUrl);
    return {
      ok: true,
      provider: cfg.provider,
      message: `bKash Tokenized API (${cfg.sandbox ? 'Sandbox' : 'Live'}) authenticated successfully.`,
    };
  }

  if (cfg.provider === 'uddoktapay') {
    if (!cfg.apiKey) {
      throw new Error('UddoktaPay API Key is required.');
    }
    const { status, data } = await fetchJsonWithTimeout(
      `${baseUrl}/api/verify-payment`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'RT-UDDOKTAPAY-API-KEY': cfg.apiKey,
        },
        body: JSON.stringify({ invoice_id: 'TEST-PROBE-000' }),
      }
    );
    if (status === 401 || status === 403) {
      throw new Error('UddoktaPay rejected API key (HTTP 401/403).');
    }
    return {
      ok: true,
      provider: cfg.provider,
      message: `UddoktaPay gateway reachable (${baseUrl}) — API responded (${String(data.message || `HTTP ${status}`)}).`,
    };
  }

  if (cfg.provider === 'sslcommerz') {
    if (!cfg.storeId || !cfg.storePassword) {
      throw new Error('SSLCommerz Store ID and Store Password are required.');
    }
    const { status } = await fetchJsonWithTimeout(
      `${baseUrl}/validator/api/merchantTransIDvalidationAPI.php?tran_id=TEST_PROBE&store_id=${encodeURIComponent(cfg.storeId)}&store_passwd=${encodeURIComponent(cfg.storePassword)}&format=json`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );
    if (status === 401 || status === 403) {
      throw new Error('SSLCommerz rejected Store ID / Store Password.');
    }
    return {
      ok: true,
      provider: cfg.provider,
      message: `SSLCommerz (${cfg.sandbox ? 'Sandbox' : 'Live'}) API endpoint verified.`,
    };
  }

  if (cfg.provider === 'aamarpay') {
    if (!cfg.storeId || !cfg.storePassword) {
      throw new Error('aamarPay Store ID and Signature Key are required.');
    }
    const { status } = await fetchJsonWithTimeout(
      `${baseUrl}/api/v1/trxcheck/request.php?request_id=TEST_PROBE&store_id=${encodeURIComponent(cfg.storeId)}&signature_key=${encodeURIComponent(cfg.storePassword)}&type=json`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );
    if (status === 401 || status === 403) {
      throw new Error('aamarPay rejected Store ID / Signature Key.');
    }
    return {
      ok: true,
      provider: cfg.provider,
      message: `aamarPay (${cfg.sandbox ? 'Sandbox' : 'Live'}) API endpoint verified.`,
    };
  }

  // custom_api
  const { status } = await fetchJsonWithTimeout(baseUrl, {
    method: 'HEAD',
    headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {},
  }).catch(() => ({ status: 0 }));
  if (!status) {
    throw new Error(`Could not reach custom payment API at ${baseUrl}`);
  }
  return {
    ok: true,
    provider: cfg.provider,
    message: `Custom Payment Gateway API reachable at ${baseUrl} (HTTP ${status}).`,
  };
}

export async function initiateGatewayCheckout(params: {
  cfg: PaymentGatewayConfig;
  tenantUid: string;
  origin: string;
  sessionId: string;
  amount: number;
  customerName: string;
  customerPhone: string;
  username: string;
  invoiceNo?: string;
}): Promise<{
  checkoutUrl: string;
  gatewayPaymentId?: string;
}> {
  const { cfg, tenantUid, origin, sessionId, amount, customerName, customerPhone, username } =
    params;
  if (!cfg.enabled || cfg.provider === 'none') {
    throw new Error('Payment Gateway API is not enabled.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Payment amount must be greater than 0.');
  }
  const { baseUrl } = resolveProviderEndpoints(cfg);
  const currency = cfg.currency || 'BDT';
  const cleanOrigin = origin.replace(/\/+$/, '');
  const callbackBase = `${cleanOrigin}/api/webhook/payment-gateway/${encodeURIComponent(tenantUid)}/callback?sessionId=${encodeURIComponent(sessionId)}`;
  const ipnUrl = `${cleanOrigin}/api/webhook/payment-gateway/${encodeURIComponent(tenantUid)}/ipn?sessionId=${encodeURIComponent(sessionId)}`;

  if (cfg.provider === 'bkash_tokenized') {
    const idToken = await grantBkashToken(cfg, baseUrl);
    const { status, data } = await fetchJsonWithTimeout(
      `${baseUrl}/tokenized/checkout/create`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: idToken,
          'X-APP-Key': cfg.storeId || '',
        },
        body: JSON.stringify({
          mode: '0011',
          payerReference: customerPhone || username,
          callbackURL: callbackBase,
          amount: amount.toFixed(2),
          currency,
          intent: 'sale',
          merchantInvoiceNumber: params.invoiceNo || sessionId,
        }),
      }
    );
    const bkashUrl = typeof data.bkashURL === 'string' ? data.bkashURL : '';
    const paymentId = typeof data.paymentID === 'string' ? data.paymentID : '';
    if (status >= 400 || !bkashUrl) {
      throw new Error(
        String(data.statusMessage || `bKash create payment failed (HTTP ${status})`)
      );
    }
    return { checkoutUrl: bkashUrl, gatewayPaymentId: paymentId };
  }

  if (cfg.provider === 'uddoktapay') {
    if (!cfg.apiKey) throw new Error('UddoktaPay API Key is required.');
    const { status, data } = await fetchJsonWithTimeout(
      `${baseUrl}/api/checkout-v2`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'RT-UDDOKTAPAY-API-KEY': cfg.apiKey,
        },
        body: JSON.stringify({
          full_name: customerName || username,
          email: `${username.replace(/[^a-zA-Z0-9._-]/g, '') || 'customer'}@isp.local`,
          amount: String(Math.round(amount)),
          metadata: {
            session_id: sessionId,
            username,
            phone: customerPhone,
            invoice_no: params.invoiceNo || '',
          },
          redirect_url: `${callbackBase}&outcome=success`,
          return_type: 'GET',
          cancel_url: `${callbackBase}&outcome=cancelled`,
          webhook_url: ipnUrl,
        }),
      }
    );
    const paymentUrl =
      typeof data.payment_url === 'string' ? data.payment_url : '';
    if (status >= 400 || !paymentUrl) {
      throw new Error(
        String(data.message || `UddoktaPay checkout creation failed (HTTP ${status})`)
      );
    }
    return { checkoutUrl: paymentUrl };
  }

  if (cfg.provider === 'sslcommerz') {
    if (!cfg.storeId || !cfg.storePassword) {
      throw new Error('SSLCommerz Store ID and Store Password are required.');
    }
    const form = new URLSearchParams({
      store_id: cfg.storeId,
      store_passwd: cfg.storePassword,
      total_amount: String(amount),
      currency,
      tran_id: sessionId,
      success_url: `${callbackBase}&outcome=success`,
      fail_url: `${callbackBase}&outcome=failed`,
      cancel_url: `${callbackBase}&outcome=cancelled`,
      ipn_url: ipnUrl,
      shipping_method: 'NO',
      product_name: `ISP Internet Bill (${username})`,
      product_category: 'Internet Service',
      product_profile: 'non-physical-goods',
      cus_name: customerName || username,
      cus_email: `${username.replace(/[^a-zA-Z0-9._-]/g, '') || 'customer'}@isp.local`,
      cus_add1: 'Bangladesh',
      cus_city: 'Dhaka',
      cus_country: 'Bangladesh',
      cus_phone: customerPhone || '01700000000',
    });
    const { status, data } = await fetchJsonWithTimeout(
      `${baseUrl}/gwprocess/v4/api.php`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: form.toString(),
      }
    );
    const gatewayUrl =
      typeof data.GatewayPageURL === 'string' ? data.GatewayPageURL : '';
    const sessionKey =
      typeof data.sessionkey === 'string' ? data.sessionkey : undefined;
    if (status >= 400 || !gatewayUrl) {
      throw new Error(
        String(data.failedreason || `SSLCommerz checkout failed (HTTP ${status})`)
      );
    }
    return { checkoutUrl: gatewayUrl, gatewayPaymentId: sessionKey };
  }

  if (cfg.provider === 'aamarpay') {
    if (!cfg.storeId || !cfg.storePassword) {
      throw new Error('aamarPay Store ID and Signature Key are required.');
    }
    const { status, data } = await fetchJsonWithTimeout(`${baseUrl}/jsonpost.php`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        store_id: cfg.storeId,
        signature_key: cfg.storePassword,
        tran_id: sessionId,
        success_url: `${callbackBase}&outcome=success`,
        fail_url: `${callbackBase}&outcome=failed`,
        cancel_url: `${callbackBase}&outcome=cancelled`,
        amount: String(amount),
        currency,
        desc: `ISP Internet Bill (${username})`,
        cus_name: customerName || username,
        cus_email: `${username.replace(/[^a-zA-Z0-9._-]/g, '') || 'customer'}@isp.local`,
        cus_phone: customerPhone || '01700000000',
        opt_a: username,
        opt_b: params.invoiceNo || '',
        type: 'json',
      }),
    });
    const paymentUrl =
      typeof data.payment_url === 'string' ? data.payment_url : '';
    if (status >= 400 || !paymentUrl) {
      throw new Error(
        String(data.error || data.reason || `aamarPay init failed (HTTP ${status})`)
      );
    }
    return { checkoutUrl: paymentUrl };
  }

  // custom_api
  const { status, data } = await fetchJsonWithTimeout(`${baseUrl}/checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
    },
    body: JSON.stringify({
      sessionId,
      amount,
      currency,
      username,
      customerName,
      customerPhone,
      invoiceNo: params.invoiceNo || '',
      callbackUrl: callbackBase,
      ipnUrl,
    }),
  });
  const urlCandidate =
    (typeof data.checkoutUrl === 'string' && data.checkoutUrl) ||
    (typeof data.payment_url === 'string' && data.payment_url) ||
    (typeof data.url === 'string' && data.url) ||
    '';
  if (status >= 400 || !urlCandidate) {
    throw new Error(
      String(data.error || data.message || `Custom gateway checkout failed (HTTP ${status})`)
    );
  }
  return {
    checkoutUrl: urlCandidate,
    gatewayPaymentId:
      typeof data.paymentId === 'string' ? data.paymentId : undefined,
  };
}

export async function verifyGatewayTransactionWithProvider(params: {
  cfg: PaymentGatewayConfig;
  session: PaymentGatewayCheckoutSession;
  callbackPayload: Record<string, string>;
}): Promise<{
  paid: boolean;
  trxId: string;
  amount: number;
  gatewayPaymentId?: string;
  reason?: string;
}> {
  const { cfg, session, callbackPayload } = params;
  const { baseUrl } = resolveProviderEndpoints(cfg);

  if (cfg.provider === 'bkash_tokenized') {
    const paymentId =
      callbackPayload.paymentID ||
      callbackPayload.paymentId ||
      session.gatewayPaymentId ||
      '';
    if (!paymentId) {
      return {
        paid: false,
        trxId: '',
        amount: session.amount,
        reason: 'Missing bKash paymentID.',
      };
    }
    const idToken = await grantBkashToken(cfg, baseUrl);
    const { data: execData } = await fetchJsonWithTimeout(
      `${baseUrl}/tokenized/checkout/execute`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: idToken,
          'X-APP-Key': cfg.storeId || '',
        },
        body: JSON.stringify({ paymentID: paymentId }),
      }
    ).catch(() => ({ data: {} as Record<string, unknown> }));

    let statusData = execData;
    if (
      String(statusData.transactionStatus || '').toLowerCase() !== 'completed'
    ) {
      const queried = await fetchJsonWithTimeout(
        `${baseUrl}/tokenized/checkout/payment/status`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: idToken,
            'X-APP-Key': cfg.storeId || '',
          },
          body: JSON.stringify({ paymentID: paymentId }),
        }
      ).catch(() => ({ data: {} as Record<string, unknown> }));
      statusData = queried.data;
    }

    const txStatus = String(statusData.transactionStatus || '').toLowerCase();
    const trxId = String(statusData.trxID || '').trim();
    const paidAmt = Number(statusData.amount || session.amount) || session.amount;
    if (txStatus === 'completed' && trxId) {
      return {
        paid: true,
        trxId,
        amount: paidAmt,
        gatewayPaymentId: paymentId,
      };
    }
    return {
      paid: false,
      trxId,
      amount: paidAmt,
      gatewayPaymentId: paymentId,
      reason: String(statusData.statusMessage || `Status: ${txStatus || 'incomplete'}`),
    };
  }

  if (cfg.provider === 'uddoktapay') {
    if (!cfg.apiKey) throw new Error('UddoktaPay API Key missing.');
    const invoiceId =
      callbackPayload.invoice_id || session.gatewayPaymentId || '';
    if (!invoiceId) {
      return {
        paid: false,
        trxId: '',
        amount: session.amount,
        reason: 'Missing UddoktaPay invoice_id.',
      };
    }
    const { data } = await fetchJsonWithTimeout(`${baseUrl}/api/verify-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'RT-UDDOKTAPAY-API-KEY': cfg.apiKey,
      },
      body: JSON.stringify({ invoice_id: invoiceId }),
    });
    const st = String(data.status || '').toUpperCase();
    const trxId = String(
      data.transaction_id || data.invoice_id || invoiceId
    ).trim();
    const paidAmt = Number(data.amount || session.amount) || session.amount;
    return {
      paid: st === 'COMPLETED',
      trxId,
      amount: paidAmt,
      gatewayPaymentId: invoiceId,
      reason: st === 'COMPLETED' ? undefined : `UddoktaPay status: ${st || 'PENDING'}`,
    };
  }

  if (cfg.provider === 'sslcommerz') {
    if (!cfg.storeId || !cfg.storePassword) {
      throw new Error('SSLCommerz Store ID / Password missing.');
    }
    const valId = callbackPayload.val_id || '';
    if (valId) {
      const { data } = await fetchJsonWithTimeout(
        `${baseUrl}/validator/api/validationserverAPI.php?val_id=${encodeURIComponent(valId)}&store_id=${encodeURIComponent(cfg.storeId)}&store_passwd=${encodeURIComponent(cfg.storePassword)}&format=json`,
        { method: 'GET', headers: { Accept: 'application/json' } }
      );
      const st = String(data.status || '').toUpperCase();
      const trxId = String(
        data.bank_tran_id || data.tran_id || valId
      ).trim();
      const paidAmt = Number(data.amount || session.amount) || session.amount;
      return {
        paid: st === 'VALID' || st === 'VALIDATED',
        trxId,
        amount: paidAmt,
        gatewayPaymentId: valId,
        reason: st ? `SSLCommerz status: ${st}` : undefined,
      };
    }
    const { data } = await fetchJsonWithTimeout(
      `${baseUrl}/validator/api/merchantTransIDvalidationAPI.php?tran_id=${encodeURIComponent(session.id)}&store_id=${encodeURIComponent(cfg.storeId)}&store_passwd=${encodeURIComponent(cfg.storePassword)}&format=json`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );
    const elements = Array.isArray(data.element)
      ? (data.element as Array<Record<string, unknown>>)
      : [];
    const validRow = elements.find((el) => {
      const s = String(el.status || '').toUpperCase();
      return s === 'VALID' || s === 'VALIDATED';
    });
    if (validRow) {
      return {
        paid: true,
        trxId: String(validRow.bank_tran_id || validRow.tran_id || session.id),
        amount: Number(validRow.amount || session.amount) || session.amount,
        gatewayPaymentId: String(validRow.val_id || ''),
      };
    }
    return {
      paid: false,
      trxId: '',
      amount: session.amount,
      reason: 'Payment not yet validated by SSLCommerz.',
    };
  }

  if (cfg.provider === 'aamarpay') {
    if (!cfg.storeId || !cfg.storePassword) {
      throw new Error('aamarPay credentials missing.');
    }
    const { data } = await fetchJsonWithTimeout(
      `${baseUrl}/api/v1/trxcheck/request.php?request_id=${encodeURIComponent(session.id)}&store_id=${encodeURIComponent(cfg.storeId)}&signature_key=${encodeURIComponent(cfg.storePassword)}&type=json`,
      { method: 'GET', headers: { Accept: 'application/json' } }
    );
    const st = String(data.pay_status || '').toLowerCase();
    const trxId = String(
      data.pg_txnid || data.mer_txnid || session.id
    ).trim();
    const paidAmt = Number(data.amount || session.amount) || session.amount;
    return {
      paid: st === 'successful',
      trxId,
      amount: paidAmt,
      gatewayPaymentId: String(data.pg_txnid || ''),
      reason: st === 'successful' ? undefined : `aamarPay status: ${st || 'pending'}`,
    };
  }

  // custom_api
  const { data } = await fetchJsonWithTimeout(
    `${baseUrl}/verify?sessionId=${encodeURIComponent(session.id)}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
    }
  );
  const st = String(data.status || '').toLowerCase();
  const paid = data.paid === true || st === 'paid' || st === 'completed' || st === 'success';
  return {
    paid,
    trxId: String(data.trxId || callbackPayload.trxId || session.id).trim(),
    amount: Number(data.amount || session.amount) || session.amount,
    gatewayPaymentId:
      typeof data.paymentId === 'string' ? data.paymentId : session.gatewayPaymentId,
    reason: paid ? undefined : String(data.message || `Status: ${st || 'unpaid'}`),
  };
}

export function verifyWebhookSecretHeader(
  configuredSecret: string | undefined,
  providedSecret: string | undefined
): boolean {
  const expected = String(configuredSecret || '').trim();
  if (!expected) return true;
  const actual = String(providedSecret || '').trim();
  if (!actual) return false;
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(actual, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
