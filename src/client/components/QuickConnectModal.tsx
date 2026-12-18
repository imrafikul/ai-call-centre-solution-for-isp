import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Loader2,
  PhoneCall,
  Plug,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import type {
  IspPanelAuthMode,
  IspSoftwareType,
  PublicAgentConfig,
  SipRegistrationState,
  SipTransport,
  SmartIspSyncSummary,
} from '../../shared/types.ts';

interface QuickConnectModalProps {
  open: boolean;
  config: PublicAgentConfig | null;
  sipState: SipRegistrationState;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onClose: () => void;
  onApplied: (
    updatedConfig: PublicAgentConfig,
    smartIspSummary?: SmartIspSyncSummary
  ) => void;
}

type SetupTab = 'sip' | 'billing' | 'telegram';

export const QuickConnectModal: React.FC<QuickConnectModalProps> = ({
  open,
  config,
  sipState,
  authFetch,
  onClose,
  onApplied,
}) => {
  const [tab, setTab] = useState<SetupTab>('sip');

  // Step 1: SIP
  const [sipDomain, setSipDomain] = useState('');
  const [sipPort, setSipPort] = useState(5060);
  const [sipUsername, setSipUsername] = useState('');
  const [sipAuthUser, setSipAuthUser] = useState('');
  const [sipPassword, setSipPassword] = useState('');
  const [sipTransport, setSipTransport] = useState<SipTransport>('UDP');
  const [publicIp, setPublicIp] = useState('');
  const [transferExtension, setTransferExtension] = useState('');

  // Step 2: Billing Portal
  const [softwareType, setSoftwareType] = useState<IspSoftwareType>('smartisp');
  const [authMode, setAuthMode] = useState<IspPanelAuthMode>('web_login');
  const [panelUrl, setPanelUrl] = useState('');
  const [panelUsername, setPanelUsername] = useState('');
  const [panelPassword, setPanelPassword] = useState('');

  // Step 3: Telegram
  const [telegramEnabled, setTelegramEnabled] = useState(true);
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !config) return;
    setSipDomain(config.sipDomain || '');
    setSipPort(config.sipPort || 5060);
    setSipUsername(config.sipUsername || '');
    setSipAuthUser(config.sipAuthUser || '');
    setSipPassword('');
    setSipTransport(config.sipTransport || 'UDP');
    setPublicIp(config.publicIp || '');
    setTransferExtension(config.transferExtension || '');

    setSoftwareType(config.smartIsp?.softwareType || 'smartisp');
    setAuthMode(config.smartIsp?.authMode || 'web_login');
    setPanelUrl(config.smartIsp?.panelUrl || '');
    setPanelUsername(config.smartIsp?.username || '');
    setPanelPassword('');

    setTelegramEnabled(config.telegramEnabled !== false);
    setTelegramBotToken('');
    setTelegramChatId(config.telegramChatId || '');

    setError(null);
    setNotice(null);
  }, [open, config]);

  if (!open) return null;

  const sipConnected =
    sipState === 'registered' ||
    Boolean(config?.sipDomain && config?.sipUsername && config?.sipPasswordSet);
  const billingConnected = Boolean(
    config?.smartIsp?.enabled && config?.smartIsp?.panelUrl
  );
  const telegramConnected = Boolean(
    config?.telegramEnabled &&
      config?.telegramBotTokenSet &&
      config?.telegramChatId
  );

  const buildPayload = () => ({
    sip: {
      sipDomain: sipDomain.trim(),
      sipPort: Number(sipPort) || 5060,
      sipUsername: sipUsername.trim(),
      sipAuthUser: sipAuthUser.trim(),
      ...(sipPassword.trim() ? { sipPassword: sipPassword.trim() } : {}),
      sipTransport,
      publicIp: publicIp.trim(),
      transferExtension: transferExtension.trim(),
    },
    smartIsp: {
      enabled: Boolean(panelUrl.trim()),
      softwareType,
      authMode,
      panelUrl: panelUrl.trim(),
      username: panelUsername.trim(),
      ...(panelPassword.trim() ? { password: panelPassword.trim() } : {}),
    },
    telegram: {
      telegramEnabled:
        telegramEnabled &&
        Boolean(telegramChatId.trim() || config?.telegramChatId) &&
        Boolean(telegramBotToken.trim() || config?.telegramBotTokenSet),
      ...(telegramBotToken.trim()
        ? { telegramBotToken: telegramBotToken.trim() }
        : {}),
      telegramChatId: telegramChatId.trim(),
      dailySummaryTelegramEnabled: true,
    },
  });

  const handleSaveAll = async (alsoSyncBilling = false, alsoRegisterSip = false) => {
    setBusyAction(alsoSyncBilling ? 'sync_billing' : alsoRegisterSip ? 'reg_sip' : 'save_all');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/quick-setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload()),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed saving quick setup.');
      }

      if (alsoRegisterSip) {
        await authFetch('/api/sip/register', { method: 'POST' });
      }

      let syncMessage = '';
      if (alsoSyncBilling && panelUrl.trim()) {
        const syncRes = await authFetch('/api/smartisp/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ loadIntoCampaign: false }),
        });
        const syncData = await syncRes.json().catch(() => ({}));
        if (!syncRes.ok) {
          throw new Error(syncData.error || 'Saved, but billing sync failed.');
        }
        syncMessage = ` Synced ${syncData.summary?.customerCount || 0} customers.`;
      }

      onApplied(data.config as PublicAgentConfig, data.smartIspSummary as SmartIspSyncSummary);
      setNotice(
        `Connected & saved! WhatsApp AI, Call Reminders, Invoice Auto-Gen & Auto-Reconnect are active (Auto Outage stays OFF).${syncMessage}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Quick setup failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestBilling = async () => {
    setBusyAction('test_billing');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/smartisp/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          softwareType,
          authMode,
          panelUrl: panelUrl.trim(),
          username: panelUsername.trim(),
          ...(panelPassword.trim() ? { password: panelPassword.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Billing portal test failed.');
      setNotice(data.message || 'Billing portal connection succeeded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Billing portal test failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestTelegram = async () => {
    setBusyAction('test_telegram');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/telegram/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(telegramBotToken.trim()
            ? { telegramBotToken: telegramBotToken.trim() }
            : {}),
          ...(telegramChatId.trim() ? { telegramChatId: telegramChatId.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Telegram test failed.');
      setNotice('Telegram test message delivered successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Telegram test failed.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Plug className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Quick Connect (SIP · Billing Portal · Telegram)
              </h2>
              <p className="text-[11px] text-slate-500">
                All AI, WhatsApp, Invoice &amp; Auto-Reconnect rules are pre-enabled automatically (Auto Outage OFF).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-Tab Switcher */}
        <div className="grid grid-cols-3 gap-2 border-b border-slate-200 bg-white px-5 py-3">
          <button
            type="button"
            onClick={() => setTab('sip')}
            className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
              tab === 'sip'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <PhoneCall className="h-3.5 w-3.5 shrink-0" />
              <span className="text-xs font-semibold truncate">1. SIP Server</span>
            </div>
            <CheckCircle2
              className={`h-3.5 w-3.5 shrink-0 ${
                sipConnected
                  ? tab === 'sip'
                    ? 'text-emerald-400'
                    : 'text-emerald-600'
                  : 'opacity-30'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => setTab('billing')}
            className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
              tab === 'billing'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Database className="h-3.5 w-3.5 shrink-0" />
              <span className="text-xs font-semibold truncate">2. Billing Portal</span>
            </div>
            <CheckCircle2
              className={`h-3.5 w-3.5 shrink-0 ${
                billingConnected
                  ? tab === 'billing'
                    ? 'text-emerald-400'
                    : 'text-emerald-600'
                  : 'opacity-30'
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => setTab('telegram')}
            className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
              tab === 'telegram'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Send className="h-3.5 w-3.5 shrink-0" />
              <span className="text-xs font-semibold truncate">3. Telegram Bot</span>
            </div>
            <CheckCircle2
              className={`h-3.5 w-3.5 shrink-0 ${
                telegramConnected
                  ? tab === 'telegram'
                    ? 'text-emerald-400'
                    : 'text-emerald-600'
                  : 'opacity-30'
              }`}
            />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
              {notice}
            </div>
          )}

          {tab === 'sip' && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="sm:col-span-2 space-y-1">
                  <span className="font-medium text-slate-700">SIP Server Host / IP *</span>
                  <input
                    type="text"
                    value={sipDomain}
                    onChange={(e) => setSipDomain(e.target.value)}
                    placeholder="e.g. pbx.yourisp.bd or 103.x.x.x"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">SIP Port</span>
                  <input
                    type="number"
                    value={sipPort}
                    onChange={(e) => setSipPort(Number(e.target.value) || 5060)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">SIP Extension / User *</span>
                  <input
                    type="text"
                    value={sipUsername}
                    onChange={(e) => setSipUsername(e.target.value)}
                    placeholder="e.g. 100"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Auth Username (Optional)</span>
                  <input
                    type="text"
                    value={sipAuthUser}
                    onChange={(e) => setSipAuthUser(e.target.value)}
                    placeholder="Same as user if blank"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">
                    SIP Password {config?.sipPasswordSet ? '(Saved)' : '*'}
                  </span>
                  <input
                    type="password"
                    value={sipPassword}
                    onChange={(e) => setSipPassword(e.target.value)}
                    placeholder={config?.sipPasswordSet ? 'Leave blank to keep' : 'Enter SIP secret'}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Transport</span>
                  <select
                    value={sipTransport}
                    onChange={(e) => setSipTransport(e.target.value as SipTransport)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  >
                    <option value="UDP">UDP</option>
                    <option value="TCP">TCP</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Public IP (NAT, Optional)</span>
                  <input
                    type="text"
                    value={publicIp}
                    onChange={(e) => setPublicIp(e.target.value)}
                    placeholder="Auto-detect via rport"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Human Transfer Ext.</span>
                  <input
                    type="text"
                    value={transferExtension}
                    onChange={(e) => setTransferExtension(e.target.value)}
                    placeholder="e.g. 101"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleSaveAll(false, true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Save &amp; Register SIP Now
                </button>
              </div>
            </div>
          )}

          {tab === 'billing' && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Software Type</span>
                  <select
                    value={softwareType}
                    onChange={(e) => setSoftwareType(e.target.value as IspSoftwareType)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  >
                    <option value="smartisp">SmartISP / Neon</option>
                    <option value="radiusmanager">RadiusManager</option>
                    <option value="isp_digital">ISP Digital</option>
                    <option value="custom">Custom Panel</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Login Mode</span>
                  <select
                    value={authMode}
                    onChange={(e) => setAuthMode(e.target.value as IspPanelAuthMode)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                  >
                    <option value="web_login">Web Admin Login</option>
                    <option value="api_key">API Key / Token</option>
                  </select>
                </label>
                <label className="sm:col-span-2 space-y-1">
                  <span className="font-medium text-slate-700">Billing Panel URL *</span>
                  <input
                    type="url"
                    value={panelUrl}
                    onChange={(e) => setPanelUrl(e.target.value)}
                    placeholder="https://admin.yourisp.bd"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Panel Username</span>
                  <input
                    type="text"
                    value={panelUsername}
                    onChange={(e) => setPanelUsername(e.target.value)}
                    placeholder="admin"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">
                    {authMode === 'api_key' ? 'API Token' : 'Panel Password'}{' '}
                    {config?.smartIsp?.passwordSet ? '(Saved)' : ''}
                  </span>
                  <input
                    type="password"
                    value={panelPassword}
                    onChange={(e) => setPanelPassword(e.target.value)}
                    placeholder={config?.smartIsp?.passwordSet ? 'Leave blank to keep' : 'Enter password'}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busyAction !== null || !panelUrl.trim()}
                  onClick={() => void handleTestBilling()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  Test Connection
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || !panelUrl.trim()}
                  onClick={() => void handleSaveAll(true, false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Save &amp; Sync Customers
                </button>
              </div>
            </div>
          )}

          {tab === 'telegram' && (
            <div className="space-y-3 text-xs">
              <label className="flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={telegramEnabled}
                  onChange={(e) => setTelegramEnabled(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Enable Telegram alerts (Complaints, Exit Reviews, Payments, NetWatch, Daily Summary)
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">
                    Bot Token {config?.telegramBotTokenSet ? '(Saved)' : '*'}
                  </span>
                  <input
                    type="password"
                    value={telegramBotToken}
                    onChange={(e) => setTelegramBotToken(e.target.value)}
                    placeholder={
                      config?.telegramBotTokenSet
                        ? 'Leave blank to keep saved token'
                        : '123456789:ABCdef...'
                    }
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Group / Chat ID *</span>
                  <input
                    type="text"
                    value={telegramChatId}
                    onChange={(e) => setTelegramChatId(e.target.value)}
                    placeholder="-1001234567890"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-xs"
                  />
                </label>
              </div>
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleTestTelegram()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send Test Telegram Message
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="text-[11px] text-slate-500">
            Status: {[sipConnected, billingConnected, telegramConnected].filter(Boolean).length}/3 connected
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleSaveAll(false, false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              {busyAction === 'save_all' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save All &amp; Enable Automation
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
