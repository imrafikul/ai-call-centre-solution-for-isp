import type {
  FiberDiagnosisCode,
  OltConfig,
  OltVendor,
  PublicOltConfig,
  SmartIspCustomerRecord,
} from '../../shared/types.ts';

export function getDefaultOltConfig(): OltConfig {
  return {
    enabled: false,
    vendor: 'huawei',
    apiUrl: '',
    apiKey: '',
    rxWarnDbm: -25,
    rxCriticalDbm: -28,
  };
}

export function sanitizeOltConfig(
  input: Partial<OltConfig> | undefined,
  fallback: OltConfig = getDefaultOltConfig()
): OltConfig {
  if (!input || typeof input !== 'object') return fallback;
  const validVendors: OltVendor[] = [
    'huawei',
    'zte',
    'bdcom',
    'vsol',
    'cdata',
    'custom_api',
  ];
  const vendor = validVendors.includes(input.vendor as OltVendor)
    ? (input.vendor as OltVendor)
    : fallback.vendor;

  let apiUrl = fallback.apiUrl;
  if (typeof input.apiUrl === 'string') {
    const trimmed = input.apiUrl.trim().replace(/\/+$/, '').slice(0, 300);
    if (!trimmed) {
      apiUrl = '';
    } else if (/^https?:\/\//i.test(trimmed)) {
      apiUrl = trimmed;
    }
  }

  const rxWarn = Number(input.rxWarnDbm ?? fallback.rxWarnDbm);
  const rxCrit = Number(input.rxCriticalDbm ?? fallback.rxCriticalDbm);

  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : fallback.enabled,
    vendor,
    apiUrl,
    apiKey:
      typeof input.apiKey === 'string' && input.apiKey.trim().length > 0
        ? input.apiKey.trim().slice(0, 260)
        : fallback.apiKey,
    rxWarnDbm: Number.isFinite(rxWarn) ? Math.max(-35, Math.min(-15, rxWarn)) : -25,
    rxCriticalDbm: Number.isFinite(rxCrit)
      ? Math.max(-40, Math.min(-20, rxCrit))
      : -28,
  };
}

export function toPublicOltConfig(cfg?: OltConfig): PublicOltConfig {
  const resolved = cfg || getDefaultOltConfig();
  const { apiKey, ...rest } = resolved;
  return {
    ...rest,
    apiKeySet: Boolean(apiKey && apiKey.trim().length > 0),
  };
}

export interface OltLiveProbeResult {
  checked: boolean;
  source: string;
  onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  rxPowerDbm?: number;
  txPowerDbm?: number;
  onuPower?: string;
  ponPort?: string;
  onuId?: string;
  distanceMeters?: number;
  lastDownCause?: string;
  error?: string;
}

function parseDbm(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const m = val.match(/(-?\d+(?:\.\d+)?)/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= -50 && n <= 10) return n;
    }
  }
  return undefined;
}

function normalizeOnuStatus(
  raw: unknown,
  rxDbm?: number,
  critThreshold = -28
): 'online' | 'offline' | 'los' | 'power_off' | 'unknown' {
  const s = String(raw || '').trim().toLowerCase();
  if (/los|wire.?down|fiber.?cut|red|signal.?loss/.test(s)) return 'los';
  if (/dying.?gasp|power.?off|no.?power|power.?fail/.test(s)) return 'power_off';
  if (/offline|down|inactive|deregistered/.test(s)) return 'offline';
  if (/online|up|working|active|normal/.test(s)) {
    if (rxDbm !== undefined && rxDbm <= critThreshold) return 'los';
    return 'online';
  }
  if (rxDbm !== undefined) {
    return rxDbm <= critThreshold ? 'los' : 'online';
  }
  return 'unknown';
}

/**
 * Queries a live OLT / SNMP-HTTP bridge endpoint (Huawei/ZTE/BDCOM/V-SOL/C-Data)
 * using query params (?username=...&phone=...&vendor=...).
 */
export async function probeOltOnuStatus(
  cfg: OltConfig | undefined,
  params: { username?: string; phoneNumber?: string; ipAddress?: string }
): Promise<OltLiveProbeResult> {
  if (!cfg?.enabled || !cfg.apiUrl) {
    return { checked: false, source: 'disabled', onuStatus: 'unknown' };
  }

  try {
    const url = new URL(cfg.apiUrl);
    if (params.username) url.searchParams.set('username', params.username);
    if (params.phoneNumber) url.searchParams.set('phone', params.phoneNumber);
    if (params.ipAddress) url.searchParams.set('ip', params.ipAddress);
    url.searchParams.set('vendor', cfg.vendor);

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (cfg.apiKey) {
      headers['Authorization'] = `Bearer ${cfg.apiKey}`;
      headers['X-API-Key'] = cfg.apiKey;
    }

    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) {
      throw new Error(`OLT API returned HTTP ${res.status}`);
    }

    const raw = (await res.json()) as Record<string, unknown>;
    const rec =
      (raw.data && typeof raw.data === 'object'
        ? (raw.data as Record<string, unknown>)
        : null) ||
      (raw.onu && typeof raw.onu === 'object'
        ? (raw.onu as Record<string, unknown>)
        : null) ||
      raw;

    const rxPowerDbm = parseDbm(
      rec.rxPowerDbm ?? rec.rx_power ?? rec.rxPower ?? rec.onuPower ?? rec.optical_rx
    );
    const txPowerDbm = parseDbm(
      rec.txPowerDbm ?? rec.tx_power ?? rec.txPower ?? rec.optical_tx
    );
    const rawStatus =
      rec.onuStatus ?? rec.onu_status ?? rec.status ?? rec.state ?? rec.runState;
    const rawCause = String(
      rec.lastDownCause ?? rec.downCause ?? rec.down_cause ?? ''
    ).trim();

    let onuStatus = normalizeOnuStatus(rawStatus, rxPowerDbm, cfg.rxCriticalDbm);
    if (onuStatus === 'offline' && /dying|power/i.test(rawCause)) {
      onuStatus = 'power_off';
    } else if (onuStatus === 'offline' && /los|fiber|wire/i.test(rawCause)) {
      onuStatus = 'los';
    }

    const ponPort = String(rec.ponPort ?? rec.pon_port ?? rec.port ?? '').trim() || undefined;
    const onuId = String(rec.onuId ?? rec.onu_id ?? rec.ontId ?? '').trim() || undefined;
    const distRaw = Number(rec.distanceMeters ?? rec.distance ?? NaN);
    const distanceMeters = Number.isFinite(distRaw) ? Math.round(distRaw) : undefined;

    return {
      checked: true,
      source: `olt_${cfg.vendor}`,
      onuStatus,
      rxPowerDbm,
      txPowerDbm,
      onuPower:
        rxPowerDbm !== undefined
          ? `${rxPowerDbm} dBm`
          : typeof rec.onuPower === 'string'
            ? rec.onuPower
            : undefined,
      ponPort,
      onuId,
      distanceMeters,
      ...(rawCause ? { lastDownCause: rawCause } : {}),
    };
  } catch (err) {
    return {
      checked: false,
      source: `olt_${cfg.vendor}`,
      onuStatus: 'unknown',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function diagnoseFiberConnection(params: {
  billingStatus?: SmartIspCustomerRecord['status'] | string;
  onlineStatus: 'online' | 'offline' | 'unknown';
  onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  rxPowerDbm?: number;
  onuPower?: string;
  rxWarnDbm?: number;
  rxCriticalDbm?: number;
}): {
  diagnosisCode: FiberDiagnosisCode;
  diagnosisBn: string;
  diagnosisEn: string;
} {
  const rx = params.rxPowerDbm ?? parseDbm(params.onuPower);
  const warnDbm = params.rxWarnDbm ?? -25;
  const critDbm = params.rxCriticalDbm ?? -28;

  if (params.onuStatus === 'los' || (rx !== undefined && rx <= critDbm)) {
    return {
      diagnosisCode: 'fiber_cut_los',
      diagnosisBn: `ফাইবার সিগন্যাল লস (Red LOS${rx !== undefined ? `, RX ${rx} dBm` : ''}) — হলুদ প্যাচ কর্ড ঢিলা হতে পারে অথবা বাইরে ফাইবার কেবল কাটা পড়েছে।`,
      diagnosisEn: `Fiber LOS detected${rx !== undefined ? ` (RX ${rx} dBm)` : ''} — check yellow patch cord or outdoor drop fiber cut.`,
    };
  }

  if (params.onuStatus === 'power_off') {
    return {
      diagnosisCode: 'onu_power_off',
      diagnosisBn:
        'ONU ডিভাইসে বিদ্যুৎ নেই (Power Off / Dying Gasp) — অনুগ্রহ করে কালো ONU বক্সের অ্যাডাপ্টার ও পাওয়ার সুইচ চেক করুন।',
      diagnosisEn:
        'ONU appears powered off (Dying Gasp). Ask subscriber to check ONU power adapter and outlet.',
    };
  }

  if (params.billingStatus === 'expired' || params.billingStatus === 'disabled') {
    return {
      diagnosisCode: 'billing_expired',
      diagnosisBn:
        'ফাইবার লাইন ও ONU সিগন্যাল ঠিক আছে, কিন্তু মাসিক বিল মেয়াদোত্তীর্ণ হওয়ায় সংযোগ বন্ধ রয়েছে।',
      diagnosisEn:
        'Optical link is fine, but subscription is expired/disabled in billing.',
    };
  }

  if (params.onuStatus === 'online' && params.onlineStatus === 'offline') {
    return {
      diagnosisCode: 'pppoe_or_router_issue',
      diagnosisBn: `ONU অনলাইন আছে${rx !== undefined ? ` (RX ${rx} dBm)` : ''}, কিন্তু রাউটারের PPPoE সেশন অফলাইন — ওয়াইফাই রাউটার রিস্টার্ট বা WAN কেবল চেক করতে হবে।`,
      diagnosisEn: `ONU is online${rx !== undefined ? ` (RX ${rx} dBm)` : ''}, but PPPoE session is down — likely router reboot or WAN port issue.`,
    };
  }

  if (rx !== undefined && rx <= warnDbm) {
    return {
      diagnosisCode: 'weak_signal',
      diagnosisBn: `অপটিক্যাল সিগন্যাল দুর্বল (RX ${rx} dBm) — ফাইবার বাঁকা বা কানেক্টরে ধুলো থাকলে স্পিড স্লো বা ড্রপ হতে পারে।`,
      diagnosisEn: `Weak optical RX signal (${rx} dBm) — may cause slow speed or packet loss.`,
    };
  }

  if (params.onuStatus === 'online' || params.onlineStatus === 'online') {
    return {
      diagnosisCode: 'healthy_online',
      diagnosisBn: `লাইন ও ONU সিগন্যাল স্বাভাবিক ও অনলাইন${rx !== undefined ? ` (RX ${rx} dBm)` : ''}।`,
      diagnosisEn: `Line and ONU optical signal are healthy and online${rx !== undefined ? ` (RX ${rx} dBm)` : ''}.`,
    };
  }

  if (params.onuStatus === 'offline' || params.onlineStatus === 'offline') {
    return {
      diagnosisCode: 'fiber_cut_los',
      diagnosisBn:
        'কাস্টমারের ONU এবং PPPoE দুটিই অফলাইন দেখাচ্ছে — ONU পাওয়ার বন্ধ অথবা ফাইবার ডিসকানেক্ট হতে পারে।',
      diagnosisEn:
        'Both ONU and PPPoE show offline — check ONU power or fiber drop line.',
    };
  }

  return {
    diagnosisCode: 'unknown',
    diagnosisBn: 'লাইভ OLT/MikroTik থেকে নির্দিষ্ট সিগন্যাল তথ্য পাওয়া যায়নি।',
    diagnosisEn: 'Live OLT/MikroTik diagnostic data unavailable for this subscriber.',
  };
}
