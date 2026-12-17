import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Database,
  Loader2,
  PlugZap,
  Power,
  Radar,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  ShieldOff,
  UserCheck,
  Users,
} from 'lucide-react';
import type {
  CampaignState,
  IspPanelAuthMode,
  IspSoftwareType,
  PublicAgentConfig,
  SmartIspSyncSummary,
} from '../../shared/types.ts';
import { formatBstDateTime } from '../../shared/dateTime.ts';

interface IspBillingConnectCardProps {
  config: PublicAgentConfig | null;
  syncSummary: SmartIspSyncSummary | null;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onConfigUpdated: (next: PublicAgentConfig) => void;
  onCampaignUpdated: (next: CampaignState) => void;
}

const SOFTWARE_PRESETS: Array<{
  id: IspSoftwareType;
  label: string;
  defaultLoginPath: string;
  clientPathHint: string;
}> = [
  {
    id: 'smartisp',
    label: 'SmartISP (e.g. admin.neonbadda.bd)',
    defaultLoginPath: '/login',
    clientPathHint: 'Auto-detect or /client-accounts.php',
  },
  {
    id: 'radiusmanager',
    label: 'RadiusManager / DMA Softlab',
    defaultLoginPath: '/admin.php',
    clientPathHint: 'Auto-detect or e.g. /admin.php?cont=list_users',
  },
  {
    id: 'isp_digital',
    label: 'ISP Digital / ShadhinISP',
    defaultLoginPath: '/login',
    clientPathHint: 'Auto-detect or e.g. /customers, /billing/due',
  },
  {
    id: 'custom',
    label: 'Other / Custom ISP Billing Software',
    defaultLoginPath: '/login',
    clientPathHint: 'HTML table page, CSV/Excel export URL, or JSON endpoint',
  },
];

interface LookupMatch {
  name: string;
  username: string;
  phoneNumber: string;
  packageName?: string;
  billAmount?: string;
  dueAmount?: string;
  expiredDate: string;
  remainingDays?: number | null;
  status: string;
  onlineStatus?: 'online' | 'offline' | 'unknown';
  onuStatus?: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
  oltName?: string;
  onuMac?: string;
  ponPort?: string;
  onuDistance?: string;
  onuUpdatedAt?: string;
  uptime?: string;
  lastLogout?: string;
  ipAddress?: string;
  activeMac?: string;
  routerVendor?: string;
  nasServer?: string;
  dataUsed?: string;
  zone?: string;
}

interface LineStatusCheckResult {
  found: boolean;
  source: string;
  username: string;
  customerName?: string;
  phoneNumber?: string;
  billingStatus?: string;
  onlineStatus: 'online' | 'offline' | 'unknown';
  onuStatus: 'online' | 'offline' | 'los' | 'power_off' | 'unknown';
  onuPower?: string;
  rxPowerDbm?: number;
  txPowerDbm?: number;
  oltName?: string;
  onuMac?: string;
  ponPort?: string;
  onuId?: string;
  onuDistance?: string;
  distanceMeters?: number;
  onuUpdatedAt?: string;
  lastDownCause?: string;
  diagnosisCode?: string;
  diagnosisBn?: string;
  diagnosisEn?: string;
  uptime?: string;
  lastLogout?: string;
  ipAddress?: string;
  activeMac?: string;
  routerVendor?: string;
  nasServer?: string;
  dataUsed?: string;
  dueAmount?: string;
  expiredDate?: string;
  packageName?: string;
  zone?: string;
  mikrotikChecked?: boolean;
  mikrotikError?: string;
  oltChecked?: boolean;
  oltError?: string;
}

const SYNC_INTERVAL_PRESETS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Manual' },
  { value: 1, label: '1 min (Min)' },
  { value: 2, label: '2 mins' },
  { value: 3, label: '3 mins' },
  { value: 5, label: '5 mins' },
  { value: 10, label: '10 mins' },
  { value: 15, label: '15 mins' },
  { value: 20, label: '20 mins' },
  { value: 25, label: '25 mins' },
  { value: 30, label: '30 mins' },
  { value: 60, label: '1 hr' },
  { value: 180, label: '3 hrs' },
  { value: 360, label: '6 hrs' },
  { value: 720, label: '12 hrs' },
];

function resolveSyncMinutesFromConfig(
  smartIsp?: PublicAgentConfig['smartIsp']
): number {
  if (
    typeof smartIsp?.autoSyncIntervalMinutes === 'number' &&
    Number.isFinite(smartIsp.autoSyncIntervalMinutes)
  ) {
    return Math.max(0, Math.min(1440, Math.round(smartIsp.autoSyncIntervalMinutes)));
  }
  if (
    typeof smartIsp?.autoSyncIntervalHours === 'number' &&
    Number.isFinite(smartIsp.autoSyncIntervalHours)
  ) {
    return Math.max(0, Math.min(1440, Math.round(smartIsp.autoSyncIntervalHours * 60)));
  }
  return 180;
}

export function IspBillingConnectCard({
  config,
  syncSummary,
  authFetch,
  onConfigUpdated,
  onCampaignUpdated,
}: IspBillingConnectCardProps) {
  const smartIsp = config?.smartIsp;

  const [enabled, setEnabled] = useState(Boolean(smartIsp?.enabled));
  const [softwareType, setSoftwareType] = useState<IspSoftwareType>(
    smartIsp?.softwareType || 'smartisp'
  );
  const [authMode, setAuthMode] = useState<IspPanelAuthMode>(
    smartIsp?.authMode || 'web_login'
  );
  const [panelUrl, setPanelUrl] = useState(smartIsp?.panelUrl || '');
  const [username, setUsername] = useState(smartIsp?.username || '');
  const [password, setPassword] = useState('');
  const [apiKeyHeader, setApiKeyHeader] = useState(
    smartIsp?.apiKeyHeader || 'X-Authorization'
  );
  const [loginPath, setLoginPath] = useState(smartIsp?.loginPath || '/login');
  const [clientListPath, setClientListPath] = useState(
    smartIsp?.clientListPath || ''
  );
  const [liveSearchPath, setLiveSearchPath] = useState(
    smartIsp?.liveSearchPath || ''
  );
  const [autoSyncMinutes, setAutoSyncMinutes] = useState(
    String(resolveSyncMinutesFromConfig(smartIsp))
  );
  const [customSyncMode, setCustomSyncMode] = useState(() => {
    const mins = resolveSyncMinutesFromConfig(smartIsp);
    return !SYNC_INTERVAL_PRESETS.some((p) => p.value === mins);
  });
  const [liveLookupOnCall, setLiveLookupOnCall] = useState(
    smartIsp?.liveLookupOnCall !== false
  );
  const [autoRemindEnabled, setAutoRemindEnabled] = useState(
    smartIsp?.autoRemindEnabled !== false
  );
  const [autoRemindDaysBefore, setAutoRemindDaysBefore] = useState(
    String(smartIsp?.autoRemindDaysBefore ?? 3)
  );
  const [autoRemindIncludeExpired, setAutoRemindIncludeExpired] = useState(
    smartIsp?.autoRemindIncludeExpired !== false
  );
  const [autoRemindAutoStart, setAutoRemindAutoStart] = useState(
    smartIsp?.autoRemindAutoStart !== false
  );
  const [loadMaxDays, setLoadMaxDays] = useState('3');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [lookupQuery, setLookupQuery] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [checkingLine, setCheckingLine] = useState(false);
  const [lookupMatches, setLookupMatches] = useState<LookupMatch[] | null>(
    null
  );
  const [lookupSource, setLookupSource] = useState<string | null>(null);
  const [lineCheckResult, setLineCheckResult] =
    useState<LineStatusCheckResult | null>(null);
  const [mikrotikBusyAction, setMikrotikBusyAction] = useState<string | null>(
    null
  );
  const [mikrotikActionMsg, setMikrotikActionMsg] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [mikrotikProfiles, setMikrotikProfiles] = useState<string[]>([]);
  const [selectedMkProfile, setSelectedMkProfile] = useState('');
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [scanningOutage, setScanningOutage] = useState(false);
  const [outageScanMsg, setOutageScanMsg] = useState<string | null>(null);

  const [showSyncedList, setShowSyncedList] = useState(false);
  const [loadingSyncedList, setLoadingSyncedList] = useState(false);
  const [syncedCustomers, setSyncedCustomers] = useState<LookupMatch[]>([]);
  const [syncedTotal, setSyncedTotal] = useState(0);

  const loadSyncedCustomers = async () => {
    setLoadingSyncedList(true);
    try {
      const res = await authFetch('/api/smartisp/customers?limit=50');
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setSyncedCustomers((data.customers || []) as LookupMatch[]);
        setSyncedTotal(Number(data.total || 0));
      }
    } catch {
      // ignore preview error
    } finally {
      setLoadingSyncedList(false);
    }
  };

  useEffect(() => {
    if (!smartIsp) return;
    setEnabled(Boolean(smartIsp.enabled));
    setSoftwareType(smartIsp.softwareType || 'smartisp');
    setAuthMode(smartIsp.authMode || 'web_login');
    setPanelUrl(smartIsp.panelUrl || '');
    setUsername(smartIsp.username || '');
    setApiKeyHeader(smartIsp.apiKeyHeader || 'X-Authorization');
    setLoginPath(smartIsp.loginPath || '/login');
    setClientListPath(smartIsp.clientListPath || '');
    setLiveSearchPath(smartIsp.liveSearchPath || '');
    const mins = resolveSyncMinutesFromConfig(smartIsp);
    setAutoSyncMinutes(String(mins));
    setCustomSyncMode(!SYNC_INTERVAL_PRESETS.some((p) => p.value === mins));
    setLiveLookupOnCall(smartIsp.liveLookupOnCall !== false);
    setAutoRemindEnabled(smartIsp.autoRemindEnabled !== false);
    setAutoRemindDaysBefore(String(smartIsp.autoRemindDaysBefore ?? 3));
    setAutoRemindIncludeExpired(smartIsp.autoRemindIncludeExpired !== false);
    setAutoRemindAutoStart(smartIsp.autoRemindAutoStart !== false);
  }, [
    smartIsp?.enabled,
    smartIsp?.softwareType,
    smartIsp?.authMode,
    smartIsp?.panelUrl,
    smartIsp?.username,
    smartIsp?.apiKeyHeader,
    smartIsp?.loginPath,
    smartIsp?.clientListPath,
    smartIsp?.liveSearchPath,
    smartIsp?.autoSyncIntervalHours,
    smartIsp?.autoSyncIntervalMinutes,
    smartIsp?.liveLookupOnCall,
    smartIsp?.autoRemindEnabled,
    smartIsp?.autoRemindDaysBefore,
    smartIsp?.autoRemindIncludeExpired,
    smartIsp?.autoRemindAutoStart,
  ]);

  const buildPayload = () => {
    const parsedMinutes = Math.max(
      0,
      Math.min(1440, Math.round(Number(autoSyncMinutes) || 0))
    );
    return {
      enabled,
      softwareType,
      authMode,
      panelUrl: panelUrl.trim(),
      username: username.trim(),
      ...(password ? { password } : {}),
      apiKeyHeader: apiKeyHeader.trim() || 'X-Authorization',
      loginPath: loginPath.trim() || '/login',
      clientListPath: clientListPath.trim(),
      liveSearchPath: liveSearchPath.trim(),
      autoSyncIntervalMinutes: parsedMinutes,
      autoSyncIntervalHours:
        parsedMinutes > 0 ? Number((parsedMinutes / 60).toFixed(4)) : 0,
      liveLookupOnCall,
      autoRemindEnabled,
      autoRemindDaysBefore: Number(autoRemindDaysBefore) || 0,
      autoRemindIncludeExpired,
      autoRemindAutoStart,
    };
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/smartisp/config', {
        method: 'POST',
        body: JSON.stringify(buildPayload()),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed saving panel settings.');
      onConfigUpdated(data as PublicAgentConfig);
      setPassword('');
      setNotice('ISP Billing Panel settings saved securely.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed saving panel settings.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setError(null);
    setWarning(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/smartisp/test', {
        method: 'POST',
        body: JSON.stringify(buildPayload()),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Connection test failed.');
      if (data.panelClientStats && data.panelClientStats.total === 0) {
        setWarning(
          data.message ||
            'Login succeeded, but this billing panel account sees 0 clients.'
        );
      } else {
        setNotice(data.message || 'Connected to ISP Billing Panel successfully.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setTesting(false);
    }
  };

  const handleSync = async (loadIntoCampaign: boolean) => {
    if (loadIntoCampaign) {
      setLoadingQueue(true);
    } else {
      setSyncing(true);
    }
    setError(null);
    setWarning(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/smartisp/sync', {
        method: 'POST',
        body: JSON.stringify({
          config: buildPayload(),
          loadIntoCampaign,
          maxRemainingDays:
            loadMaxDays === 'all' ? null : Number(loadMaxDays),
          replaceExisting: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Sync failed.');
      if (data.campaign) {
        onCampaignUpdated(data.campaign as CampaignState);
      }
      setPassword('');
      if (data.warning) {
        setWarning(String(data.warning));
      } else {
        const parts: string[] = [
          `Synced ${data.summary?.customerCount ?? 0} customers (${data.summary?.expiredCount ?? 0} expired)`,
        ];
        if (data.updatedContacts > 0) {
          parts.push(`${data.updatedContacts} updated`);
        }
        if (data.importedToCampaign > 0) {
          parts.push(`queued ${data.importedToCampaign}`);
        }
        if (data.requeuedContacts > 0) {
          parts.push(`re-queued ${data.requeuedContacts} new cycle`);
        }
        if (data.markedAlreadyPaid > 0) {
          parts.push(`${data.markedAlreadyPaid} auto-marked paid`);
        }
        setNotice(`${parts.join(' · ')}.`);
      }
      if ((data.summary?.customerCount ?? 0) > 0) {
        setShowSyncedList(true);
        void loadSyncedCustomers();
      } else {
        setSyncedCustomers([]);
        setSyncedTotal(0);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setSyncing(false);
      setLoadingQueue(false);
    }
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupQuery.trim()) return;
    setLookingUp(true);
    setLineCheckResult(null);
    setError(null);
    try {
      const res = await authFetch('/api/smartisp/lookup', {
        method: 'POST',
        body: JSON.stringify({
          query: lookupQuery.trim(),
          allowLiveRefresh: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Customer lookup failed.');
      setLookupMatches((data.matches || []) as LookupMatch[]);
      setLookupSource(String(data.source || ''));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Customer lookup failed.');
    } finally {
      setLookingUp(false);
    }
  };

  const handleCheckLineStatus = async () => {
    if (!lookupQuery.trim()) return;
    setCheckingLine(true);
    setError(null);
    try {
      const res = await authFetch('/api/mikrotik/check', {
        method: 'POST',
        body: JSON.stringify({ query: lookupQuery.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Line/ONU check failed.');
      setLineCheckResult(data as LineStatusCheckResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Line/ONU check failed.');
    } finally {
      setCheckingLine(false);
    }
  };

  const handleLoadMikrotikProfiles = async () => {
    setLoadingProfiles(true);
    setMikrotikActionMsg(null);
    try {
      const res = await authFetch('/api/mikrotik/profiles');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed loading profiles.');
      const list = Array.isArray(data.profiles) ? (data.profiles as string[]) : [];
      setMikrotikProfiles(list);
      if (list.length > 0 && !selectedMkProfile) {
        setSelectedMkProfile(list[0]);
      }
      if (list.length === 0) {
        setMikrotikActionMsg({
          ok: false,
          text: 'No PPPoE profiles returned by MikroTik router.',
        });
      }
    } catch (err) {
      setMikrotikActionMsg({
        ok: false,
        text:
          err instanceof Error ? err.message : 'Failed loading PPPoE profiles.',
      });
    } finally {
      setLoadingProfiles(false);
    }
  };

  const handleMikrotikControl = async (
    action: 'kick' | 'clear_mac' | 'enable' | 'disable' | 'change_profile',
    explicitUsername?: string
  ) => {
    const targetUser = (
      explicitUsername ||
      lineCheckResult?.username ||
      lookupQuery
    ).trim();
    if (!targetUser) return;
    setMikrotikBusyAction(action);
    setMikrotikActionMsg(null);
    try {
      const res = await authFetch('/api/mikrotik/control', {
        method: 'POST',
        body: JSON.stringify({
          action,
          username: targetUser,
          ...(action === 'change_profile' ? { profile: selectedMkProfile } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'MikroTik command failed.');
      }
      setMikrotikActionMsg({
        ok: true,
        text: data.message || `Executed ${action} for ${targetUser}.`,
      });
      if (lookupQuery.trim()) {
        void handleCheckLineStatus();
      }
    } catch (err) {
      setMikrotikActionMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'MikroTik command failed.',
      });
    } finally {
      setMikrotikBusyAction(null);
    }
  };

  const handleScanPopOutages = async () => {
    setScanningOutage(true);
    setError(null);
    setOutageScanMsg(null);
    try {
      const res = await authFetch('/api/outage/scan-now', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'POP outage scan failed.');
      const alerts = Array.isArray(data.alerts) ? data.alerts : [];
      if (alerts.length === 0) {
        setOutageScanMsg(
          `POP Outage Scan: Checked ${data.scannedZones ?? 0} zone(s) — no mass fiber cut detected.`
        );
      } else {
        const summary = alerts
          .map(
            (a: { zone: string; offlineCount: number; totalCount: number; offlinePercent: number }) =>
              `${a.zone}: ${a.offlineCount}/${a.totalCount} offline (${a.offlinePercent}%)`
          )
          .join(' · ');
        setOutageScanMsg(`POP Alert Triggered: ${summary}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'POP outage scan failed.');
    } finally {
      setScanningOutage(false);
    }
  };

  const activePreset =
    SOFTWARE_PRESETS.find((p) => p.id === softwareType) || SOFTWARE_PRESETS[0];

  const syncedCount =
    syncSummary?.customerCount ?? smartIsp?.lastCustomerCount ?? 0;
  const expiredCount =
    syncSummary?.expiredCount ?? smartIsp?.lastExpiredCount ?? 0;
  const lastSyncAt = syncSummary?.lastSyncAt ?? smartIsp?.lastSyncAt ?? null;
  const lastSourcePath =
    syncSummary?.lastSourcePath ?? smartIsp?.lastSourcePath ?? null;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-slate-700 shrink-0" />
            <h3 className="text-base font-semibold text-slate-900">
              ISP Billing Software Live Connect (No API Required)
            </h3>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Connect SmartISP (e.g. <span className="font-mono text-slate-700">admin.neonbadda.bd</span>) or any other ISP billing panel using a read-only staff login or API key. AI automatically checks live bill, package &amp; expiry during calls and stops calling paid customers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs shrink-0">
          <div className="text-right">
            <div className="font-mono font-semibold text-slate-900 tabular-nums">
              {syncedCount} customers · {expiredCount} expired
            </div>
            <div className="text-[11px] text-slate-500">
              {lastSyncAt
                ? `Synced ${formatBstDateTime(lastSyncAt)} BST${lastSourcePath ? ` (${lastSourcePath})` : ''}`
                : 'Not synced yet'}
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}
      {warning && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <span>{warning}</span>
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800 flex items-center gap-2">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label className="block text-xs font-medium text-slate-700">
              Billing Software Preset
            </label>
            <select
              value={softwareType}
              onChange={(e) => {
                const next = e.target.value as IspSoftwareType;
                setSoftwareType(next);
                const preset = SOFTWARE_PRESETS.find((p) => p.id === next);
                if (preset) setLoginPath(preset.defaultLoginPath);
              }}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              {SOFTWARE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <label className="block text-xs font-medium text-slate-700">
              Connection Mode
            </label>
            <select
              value={authMode}
              onChange={(e) =>
                setAuthMode(e.target.value as IspPanelAuthMode)
              }
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="web_login">Web Login (No API needed)</option>
              <option value="api_key">API Key / Bearer Header</option>
            </select>
          </div>

          <div className="sm:col-span-5">
            <label className="block text-xs font-medium text-slate-700">
              Panel Base URL
            </label>
            <input
              type="url"
              value={panelUrl}
              onChange={(e) => setPanelUrl(e.target.value)}
              placeholder="https://admin.neonbadda.bd"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          {authMode === 'web_login' ? (
            <>
              <div className="sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700">
                  Staff Username / Email
                </label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Read-only staff user"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700">
                  Password
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    smartIsp?.passwordSet
                      ? 'Stored securely (leave blank to keep)'
                      : 'Enter staff password'
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700">
                  Login Path
                </label>
                <input
                  type="text"
                  value={loginPath}
                  onChange={(e) => setLoginPath(e.target.value)}
                  placeholder="/login"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </>
          ) : (
            <>
              <div className="sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700">
                  Auth Header Name
                </label>
                <input
                  type="text"
                  value={apiKeyHeader}
                  onChange={(e) => setApiKeyHeader(e.target.value)}
                  placeholder="X-Authorization or Authorization"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-5">
                <label className="block text-xs font-medium text-slate-700">
                  API Key / Bearer Token
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    smartIsp?.passwordSet
                      ? 'Stored securely (leave blank to keep)'
                      : 'Paste panel API key'
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </>
          )}

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700">
              Client List Path
            </label>
            <input
              type="text"
              value={clientListPath}
              onChange={(e) => setClientListPath(e.target.value)}
              placeholder={activePreset.clientPathHint}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700">
              Live Verify URL (Optional)
            </label>
            <input
              type="text"
              value={liveSearchPath}
              onChange={(e) => setLiveSearchPath(e.target.value)}
              placeholder="/clients?search={query}"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="space-y-3 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Enable Auto-Sync &amp; Update
            </label>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-500">Sync every:</span>
              <select
                value={customSyncMode ? 'custom' : autoSyncMinutes}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'custom') {
                    setCustomSyncMode(true);
                    if (Number(autoSyncMinutes) <= 0) {
                      setAutoSyncMinutes('5');
                    }
                  } else {
                    setCustomSyncMode(false);
                    setAutoSyncMinutes(val);
                  }
                }}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              >
                {SYNC_INTERVAL_PRESETS.map((preset) => (
                  <option key={preset.value} value={String(preset.value)}>
                    {preset.label}
                  </option>
                ))}
                <option value="custom">Custom (1-30+ mins)</option>
              </select>
              {customSyncMode && (
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={autoSyncMinutes}
                    onChange={(e) => setAutoSyncMinutes(e.target.value)}
                    className="w-16 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  />
                  <span className="text-[11px] text-slate-500">min</span>
                </div>
              )}
            </div>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={liveLookupOnCall}
                onChange={(e) => setLiveLookupOnCall(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              AI Live Bill Check on Calls
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-slate-200/80 bg-slate-50/60 px-3.5 py-2.5 text-xs text-slate-700">
            <label className="flex items-center gap-2 font-medium text-slate-900 cursor-pointer">
              <input
                type="checkbox"
                checked={autoRemindEnabled}
                onChange={(e) => setAutoRemindEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Auto-Call Before Expiry
            </label>

            <label className="flex items-center gap-1.5">
              <span className="text-slate-500">Window:</span>
              <select
                value={autoRemindDaysBefore}
                onChange={(e) => setAutoRemindDaysBefore(e.target.value)}
                disabled={!autoRemindEnabled}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-slate-900 focus:outline-none disabled:opacity-50"
              >
                <option value="1">1 day before</option>
                <option value="2">2 days before</option>
                <option value="3">3 days before (Default)</option>
                <option value="5">5 days before</option>
                <option value="7">7 days before</option>
                <option value="0">Expired only (0d)</option>
              </select>
            </label>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoRemindIncludeExpired}
                onChange={(e) => setAutoRemindIncludeExpired(e.target.checked)}
                disabled={!autoRemindEnabled}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900 disabled:opacity-50"
              />
              Include Expired
            </label>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoRemindAutoStart}
                onChange={(e) => setAutoRemindAutoStart(e.target.checked)}
                disabled={!autoRemindEnabled}
                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900 disabled:opacity-50"
              />
              Auto-Start Dialer on Sync
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save
            </button>

            <button
              type="button"
              disabled={testing || !panelUrl.trim()}
              onClick={() => void handleTest()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlugZap className="h-3.5 w-3.5" />
              )}
              Test Login
            </button>

            <button
              type="button"
              disabled={syncing || !panelUrl.trim()}
              onClick={() => void handleSync(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {syncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Sync &amp; Update Now
            </button>

            <div className="inline-flex items-center rounded-lg border border-slate-900 bg-slate-900 overflow-hidden">
              <select
                value={loadMaxDays}
                onChange={(e) => setLoadMaxDays(e.target.value)}
                aria-label="Due days filter for loading queue"
                className="bg-slate-800 px-2 py-1.5 text-[11px] font-medium text-white focus:outline-none cursor-pointer"
              >
                <option value="0">Expired (≤0d)</option>
                <option value="1">≤ 1 day</option>
                <option value="2">≤ 2 days</option>
                <option value="3">≤ 3 days</option>
                <option value="7">≤ 7 days</option>
                <option value="all">All</option>
              </select>
              <button
                type="button"
                disabled={loadingQueue || !panelUrl.trim()}
                onClick={() => void handleSync(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {loadingQueue ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <UserCheck className="h-3.5 w-3.5" />
                )}
                Load Due to Queue
              </button>
            </div>

            <button
              type="button"
              disabled={scanningOutage}
              onClick={() => void handleScanPopOutages()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {scanningOutage ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Radar className="h-3.5 w-3.5 text-amber-600" />
              )}
              Scan POP Outages
            </button>
          </div>
        </div>
      </form>

      {outageScanMsg && (
        <div
          className={`rounded-lg border px-3.5 py-2 text-xs font-medium ${
            outageScanMsg.startsWith('POP Alert')
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          {outageScanMsg}
        </div>
      )}

      {/* Live Customer Check Tester */}
      <div className="border-t border-slate-100 pt-4 space-y-3">
        <form onSubmit={handleLookup} className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={lookupQuery}
              onChange={(e) => setLookupQuery(e.target.value)}
              placeholder="Test live AI check: enter phone number or PPPoE username..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50/50 pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={lookingUp || !lookupQuery.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {lookingUp ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Search className="h-3.5 w-3.5" />
            )}
            Check Customer
          </button>
          <button
            type="button"
            disabled={checkingLine || !lookupQuery.trim()}
            onClick={() => void handleCheckLineStatus()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {checkingLine ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <PlugZap className="h-3.5 w-3.5" />
            )}
            Check ONU &amp; Online
          </button>
        </form>

        {lineCheckResult && (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1.5">
            {!lineCheckResult.found ? (
              <span className="text-slate-600">
                No matching user found in billing panel or MikroTik for &ldquo;{lineCheckResult.username || lookupQuery}&rdquo;.
              </span>
            ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div>
                        <span className="font-semibold text-slate-900">
                          {lineCheckResult.customerName || lineCheckResult.username}
                        </span>{' '}
                        <span className="font-mono text-slate-600">
                          ({lineCheckResult.username})
                        </span>
                        {lineCheckResult.zone && (
                          <span className="ml-2 text-slate-500">
                            · Zone: {lineCheckResult.zone}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Source: {lineCheckResult.source}
                        {lineCheckResult.nasServer ? ` · Server: ${lineCheckResult.nasServer}` : ''}
                        {lineCheckResult.uptime ? ` · Uptime: ${lineCheckResult.uptime}` : ''}
                        {lineCheckResult.ipAddress ? ` · IP: ${lineCheckResult.ipAddress}` : ''}
                        {lineCheckResult.activeMac ? ` · Router MAC: ${lineCheckResult.activeMac}` : ''}
                        {lineCheckResult.routerVendor ? ` (${lineCheckResult.routerVendor})` : ''}
                        {lineCheckResult.dataUsed ? ` · Data: ${lineCheckResult.dataUsed}` : ''}
                        {lineCheckResult.lastLogout ? ` · Last logout: ${lineCheckResult.lastLogout}` : ''}
                        {lineCheckResult.mikrotikError ? ` · RouterOS note: ${lineCheckResult.mikrotikError}` : ''}
                        {lineCheckResult.oltError ? ` · OLT note: ${lineCheckResult.oltError}` : ''}
                      </div>
                      {(lineCheckResult.oltName ||
                        lineCheckResult.onuMac ||
                        lineCheckResult.ponPort ||
                        lineCheckResult.onuId ||
                        lineCheckResult.onuPower ||
                        typeof lineCheckResult.rxPowerDbm === 'number' ||
                        lineCheckResult.onuDistance ||
                        typeof lineCheckResult.distanceMeters === 'number' ||
                        lineCheckResult.onuUpdatedAt ||
                        lineCheckResult.lastDownCause) && (
                        <div className="text-[11px] font-mono text-slate-600">
                          ONU Info
                          {lineCheckResult.oltName ? ` · OLT: ${lineCheckResult.oltName}` : ''}
                          {lineCheckResult.ponPort ? ` · PON/VLAN: ${lineCheckResult.ponPort}` : ''}
                          {lineCheckResult.onuMac
                            ? ` · MAC: ${lineCheckResult.onuMac}`
                            : lineCheckResult.onuId
                              ? ` · ONU #${lineCheckResult.onuId}`
                              : ''}
                          {typeof lineCheckResult.rxPowerDbm === 'number'
                            ? ` · Power: ${lineCheckResult.rxPowerDbm} dBm`
                            : lineCheckResult.onuPower
                              ? ` · Power: ${lineCheckResult.onuPower}`
                              : ''}
                          {lineCheckResult.onuDistance
                            ? ` · Distance: ${lineCheckResult.onuDistance}`
                            : typeof lineCheckResult.distanceMeters === 'number'
                              ? ` · Distance: ${lineCheckResult.distanceMeters}m`
                              : ''}
                          {lineCheckResult.onuUpdatedAt
                            ? ` · Updated: ${lineCheckResult.onuUpdatedAt}`
                            : ''}
                          {lineCheckResult.lastDownCause
                            ? ` · Cause: ${lineCheckResult.lastDownCause}`
                            : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] font-semibold uppercase">
                      <span
                        className={
                          lineCheckResult.onlineStatus === 'online'
                            ? 'text-emerald-700'
                            : lineCheckResult.onlineStatus === 'offline'
                              ? 'text-red-700'
                              : 'text-slate-500'
                        }
                      >
                        User: {lineCheckResult.onlineStatus}
                      </span>
                      <span
                        className={
                          lineCheckResult.onuStatus === 'online'
                            ? 'text-emerald-700'
                            : lineCheckResult.onuStatus !== 'unknown'
                              ? 'text-red-700'
                              : 'text-slate-500'
                        }
                      >
                        ONU:{' '}
                        {lineCheckResult.onuStatus !== 'unknown'
                          ? lineCheckResult.onuStatus
                          : lineCheckResult.onuPower ||
                              typeof lineCheckResult.rxPowerDbm === 'number'
                            ? 'detected'
                            : 'unknown'}
                        {typeof lineCheckResult.rxPowerDbm === 'number'
                          ? ` (RX ${lineCheckResult.rxPowerDbm} dBm${
                              typeof lineCheckResult.txPowerDbm === 'number'
                                ? ` / TX ${lineCheckResult.txPowerDbm} dBm`
                                : ''
                            })`
                          : lineCheckResult.onuPower
                            ? ` (${lineCheckResult.onuPower})`
                            : ''}
                      </span>
                    </div>
                  </div>
                  {(lineCheckResult.diagnosisBn || lineCheckResult.diagnosisEn) && (
                    <div
                      className={`rounded-md border px-2.5 py-2 text-[11px] leading-relaxed ${
                        lineCheckResult.diagnosisCode === 'healthy_online'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : lineCheckResult.diagnosisCode === 'fiber_cut_los' ||
                              lineCheckResult.diagnosisCode === 'billing_expired'
                            ? 'border-red-200 bg-red-50 text-red-900'
                            : 'border-amber-200 bg-amber-50 text-amber-900'
                      }`}
                    >
                      {lineCheckResult.diagnosisBn && (
                        <div className="font-semibold">{lineCheckResult.diagnosisBn}</div>
                      )}
                      {lineCheckResult.diagnosisEn && (
                        <div className="text-[10px] opacity-90">{lineCheckResult.diagnosisEn}</div>
                      )}
                    </div>
                  )}
                </div>
            )}

            {config?.mikrotik?.enabled &&
              (lineCheckResult.username || lookupQuery.trim()) && (
                <div className="border-t border-slate-200 pt-2.5 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold text-slate-600">
                    MikroTik Control:
                  </span>
                  <button
                    type="button"
                    disabled={mikrotikBusyAction !== null}
                    onClick={() =>
                      void handleMikrotikControl('kick', lineCheckResult.username)
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                  >
                    {mikrotikBusyAction === 'kick' ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RotateCw className="h-3 w-3 text-slate-700" />
                    )}
                    Kick / Refresh PPPoE
                  </button>
                  <button
                    type="button"
                    disabled={mikrotikBusyAction !== null}
                    onClick={() =>
                      void handleMikrotikControl('clear_mac', lineCheckResult.username)
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                  >
                    {mikrotikBusyAction === 'clear_mac' ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <ShieldOff className="h-3 w-3 text-amber-700" />
                    )}
                    Clear MAC Lock
                  </button>
                  <button
                    type="button"
                    disabled={mikrotikBusyAction !== null}
                    onClick={() =>
                      void handleMikrotikControl('enable', lineCheckResult.username)
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Power className="h-3 w-3" />
                    Enable
                  </button>
                  <button
                    type="button"
                    disabled={mikrotikBusyAction !== null}
                    onClick={() =>
                      void handleMikrotikControl('disable', lineCheckResult.username)
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer"
                  >
                    <Power className="h-3 w-3" />
                    Disable
                  </button>

                  {mikrotikProfiles.length === 0 ? (
                    <button
                      type="button"
                      disabled={loadingProfiles}
                      onClick={() => void handleLoadMikrotikProfiles()}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                    >
                      {loadingProfiles && (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      )}
                      Change Speed Profile...
                    </button>
                  ) : (
                    <div className="inline-flex items-center gap-1">
                      <select
                        value={selectedMkProfile}
                        onChange={(e) => setSelectedMkProfile(e.target.value)}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-800 focus:border-slate-900 focus:outline-none"
                      >
                        {mikrotikProfiles.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={
                          mikrotikBusyAction !== null || !selectedMkProfile
                        }
                        onClick={() =>
                          void handleMikrotikControl(
                            'change_profile',
                            lineCheckResult.username
                          )
                        }
                        className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        Apply Profile
                      </button>
                    </div>
                  )}
                </div>
              )}

            {mikrotikActionMsg && (
              <div
                className={`text-[11px] font-medium ${
                  mikrotikActionMsg.ok ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {mikrotikActionMsg.text}
              </div>
            )}
          </div>
        )}

        {lookupMatches !== null && (
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
            {lookupMatches.length === 0 ? (
              <span className="text-slate-500">
                No matching customer found in synced ISP billing directory or campaign sheet.
              </span>
            ) : (
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-slate-500">
                  Found {lookupMatches.length} match{lookupMatches.length === 1 ? '' : 'es'} (
                  {lookupSource === 'live_website_verified' ? (
                    <span className="font-semibold text-emerald-700">
                      Live Verified from Billing Website
                    </span>
                  ) : lookupSource === 'isp_billing_panel' ? (
                    'Synced Billing Directory'
                  ) : (
                    'Campaign Sheet'
                  )}
                  ):
                </div>
                {lookupMatches.map((m, i) => (
                  <div
                    key={`${m.username}-${i}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-2"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">{m.name}</span>{' '}
                      <span className="font-mono text-slate-600">({m.username})</span>
                      {m.phoneNumber && (
                        <span className="ml-2 font-mono text-slate-500">
                          {m.phoneNumber}
                        </span>
                      )}
                      {(m.uptime || m.ipAddress || m.lastLogout || m.nasServer || m.activeMac) && (
                        <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
                          {m.nasServer ? `Server: ${m.nasServer}` : ''}
                          {m.uptime ? `${m.nasServer ? ' · ' : ''}Uptime: ${m.uptime}` : ''}
                          {m.ipAddress ? `${m.nasServer || m.uptime ? ' · ' : ''}IP: ${m.ipAddress}` : ''}
                          {m.activeMac ? `${m.nasServer || m.uptime || m.ipAddress ? ' · ' : ''}MAC: ${m.activeMac}` : ''}
                          {m.lastLogout ? `${m.nasServer || m.uptime || m.ipAddress || m.activeMac ? ' · ' : ''}Last logout: ${m.lastLogout}` : ''}
                        </div>
                      )}
                      {(m.oltName || m.ponPort || m.onuMac || m.onuPower || m.onuDistance || m.onuUpdatedAt) && (
                        <div className="mt-0.5 text-[11px] text-slate-600 font-mono">
                          ONU
                          {m.oltName ? ` · OLT: ${m.oltName}` : ''}
                          {m.ponPort ? ` · PON: ${m.ponPort}` : ''}
                          {m.onuMac ? ` · MAC: ${m.onuMac}` : ''}
                          {m.onuPower ? ` · Power: ${m.onuPower}` : ''}
                          {m.onuDistance ? ` · Dist: ${m.onuDistance}` : ''}
                          {m.onuUpdatedAt ? ` · Upd: ${m.onuUpdatedAt}` : ''}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                      {m.packageName && (
                        <span className="text-slate-700">Pkg: {m.packageName}</span>
                      )}
                      {(m.dueAmount || m.billAmount) && (
                        <span className="text-slate-900 font-semibold">
                          Bill/Due: {m.dueAmount || m.billAmount}
                        </span>
                      )}
                      <span className="text-slate-600">Exp: {m.expiredDate}</span>
                      {m.onlineStatus && m.onlineStatus !== 'unknown' && (
                        <span
                          className={`font-semibold uppercase ${
                            m.onlineStatus === 'online'
                              ? 'text-emerald-700'
                              : 'text-red-700'
                          }`}
                        >
                          PPP: {m.onlineStatus}
                        </span>
                      )}
                      {((m.onuStatus && m.onuStatus !== 'unknown') || Boolean(m.onuPower)) && (
                        <span
                          className={`font-semibold uppercase ${
                            m.onuStatus === 'online'
                              ? 'text-emerald-700'
                              : m.onuStatus && m.onuStatus !== 'unknown'
                                ? 'text-red-700'
                                : 'text-slate-700'
                          }`}
                        >
                          ONU: {m.onuStatus && m.onuStatus !== 'unknown' ? m.onuStatus : 'info'}
                          {m.onuPower ? ` (${m.onuPower})` : ''}
                        </span>
                      )}
                      <span
                        className={`font-semibold uppercase ${
                          m.status === 'active'
                            ? 'text-emerald-700'
                            : m.status === 'expired'
                              ? 'text-red-700'
                              : 'text-slate-600'
                        }`}
                      >
                        {m.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Synced Customers Preview Toggle & Table */}
        <div className="pt-1">
          <button
            type="button"
            onClick={() => {
              const next = !showSyncedList;
              setShowSyncedList(next);
              if (next) void loadSyncedCustomers();
            }}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <Users className="h-3.5 w-3.5" />
            <span>
              {showSyncedList ? 'Hide' : 'View'} Synced Customers ({syncedCount})
            </span>
            {showSyncedList ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {showSyncedList && (
            <div className="mt-2.5 rounded-lg border border-slate-200 bg-white overflow-hidden">
              {loadingSyncedList ? (
                <div className="flex items-center gap-2 px-3.5 py-3 text-xs text-slate-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Loading synced customer directory...
                </div>
              ) : syncedCustomers.length === 0 ? (
                <div className="px-3.5 py-3 text-xs text-slate-500">
                  No customers synced yet. Click <span className="font-semibold text-slate-700">Sync Directory</span> above to pull your client list from the billing panel.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Customer</th>
                        <th className="px-3 py-2">Mobile</th>
                        <th className="px-3 py-2">Package</th>
                        <th className="px-3 py-2">Bill / Due</th>
                        <th className="px-3 py-2">Expiry</th>
                        <th className="px-3 py-2">Line &amp; ONU</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {syncedCustomers.map((c, idx) => (
                        <tr key={`${c.username}-${idx}`} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2">
                            <div className="font-medium text-slate-900">{c.name}</div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {c.username}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-700">
                            {c.phoneNumber || '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-700">
                            {c.packageName || '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-900">
                            {c.dueAmount || c.billAmount || '—'}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600">
                            {c.expiredDate}
                            {typeof c.remainingDays === 'number'
                              ? ` (${c.remainingDays}d)`
                              : ''}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px]">
                            <div className="flex flex-wrap items-center gap-2">
                              {c.onlineStatus && c.onlineStatus !== 'unknown' ? (
                                <span
                                  className={`font-semibold uppercase ${
                                    c.onlineStatus === 'online'
                                      ? 'text-emerald-700'
                                      : 'text-red-700'
                                  }`}
                                >
                                  PPP: {c.onlineStatus}
                                </span>
                              ) : (
                                <span className="text-slate-400">PPP: —</span>
                              )}
                              {((c.onuStatus && c.onuStatus !== 'unknown') || Boolean(c.onuPower)) && (
                                <span
                                  className={`font-semibold uppercase ${
                                    c.onuStatus === 'online'
                                      ? 'text-emerald-700'
                                      : c.onuStatus && c.onuStatus !== 'unknown'
                                        ? 'text-red-700'
                                        : 'text-slate-700'
                                  }`}
                                >
                                  ONU: {c.onuStatus && c.onuStatus !== 'unknown' ? c.onuStatus : 'info'}
                                  {c.onuPower ? ` (${c.onuPower})` : ''}
                                </span>
                              )}
                            </div>
                            {(c.ponPort || c.onuDistance || c.oltName || c.onuMac) && (
                              <div className="mt-0.5 text-[10px] text-slate-500">
                                {c.oltName ? `${c.oltName}` : ''}
                                {c.ponPort ? `${c.oltName ? ' · ' : ''}PON ${c.ponPort}` : ''}
                                {c.onuDistance ? ` · ${c.onuDistance}` : ''}
                                {c.onuMac ? ` · ${c.onuMac}` : ''}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] font-semibold uppercase">
                            <span
                              className={
                                c.status === 'active'
                                  ? 'text-emerald-700'
                                  : c.status === 'expired'
                                    ? 'text-red-700'
                                    : 'text-slate-500'
                              }
                            >
                              {c.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {syncedTotal > syncedCustomers.length && (
                    <div className="border-t border-slate-100 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-500">
                      Showing first {syncedCustomers.length} of {syncedTotal} synced customers. Use the search box above to check any specific customer.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
