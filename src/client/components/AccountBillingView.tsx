import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  KeyRound,
  Loader2,
  LogOut,
  Power,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  PersonalApiServerStatus,
  UserAccount,
} from '../../shared/types.ts';
import { redeemLicenseKey } from '../services/authService.ts';
import { formatBstDate } from '../../shared/dateTime.ts';

interface AccountBillingViewProps {
  account: UserAccount;
  personalApiStatus: PersonalApiServerStatus;
  getIdToken: () => Promise<string | null>;
  onAccountUpdated: () => Promise<void>;
  onPersonalApiChanged: (status: PersonalApiServerStatus) => void;
  onSignOut?: () => Promise<void> | void;
}

export function AccountBillingView({
  account,
  personalApiStatus,
  getIdToken,
  onAccountUpdated,
  onPersonalApiChanged,
  onSignOut,
}: AccountBillingViewProps) {
  const [licenseInput, setLicenseInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemSuccess, setRedeemSuccess] = useState<string | null>(null);
  const [redeemError, setRedeemError] = useState<string | null>(null);

  const [personalEnabled, setPersonalEnabled] = useState(
    account.personalApiEnabled
  );
  const [personalLabel, setPersonalLabel] = useState(
    account.personalApiLabel || 'Personal Workspace Provider'
  );
  const [personalToken, setPersonalToken] = useState('');
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [webhookUrl, setWebhookUrl] = useState(
    personalApiStatus.webhookUrl || ''
  );
  const [savingApi, setSavingApi] = useState(false);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);
  const [apiNotice, setApiNotice] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // Area Reseller / Sub-Admin Team Management
  const isReseller = account.role === 'reseller';
  const [resellers, setResellers] = useState<UserAccount[]>([]);
  const [loadingResellers, setLoadingResellers] = useState(false);
  const [rUsername, setRUsername] = useState('');
  const [rEmail, setREmail] = useState('');
  const [rPassword, setRPassword] = useState('');
  const [rDisplayName, setRDisplayName] = useState('');
  const [rPhone, setRPhone] = useState('');
  const [rZone, setRZone] = useState('');
  const [busyReseller, setBusyReseller] = useState(false);
  const [resellerNotice, setResellerNotice] = useState<string | null>(null);
  const [resellerError, setResellerError] = useState<string | null>(null);

  useEffect(() => {
    if (isReseller) return;
    let active = true;
    setLoadingResellers(true);
    getIdToken()
      .then((token) => {
        if (!token) return null;
        return fetch('/api/team/resellers', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
      })
      .then((res) => (res && res.ok ? res.json() : null))
      .then((data) => {
        if (active && data && Array.isArray(data.resellers)) {
          setResellers(data.resellers as UserAccount[]);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingResellers(false);
      });
    return () => {
      active = false;
    };
  }, [getIdToken, isReseller]);

  const handleCreateReseller = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyReseller(true);
    setResellerError(null);
    setResellerNotice(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch('/api/team/resellers', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          username: rUsername.trim(),
          email: rEmail.trim(),
          password: rPassword,
          displayName: rDisplayName.trim(),
          phoneNumber: rPhone.trim(),
          assignedZone: rZone.trim(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed creating area reseller.');
      if (Array.isArray(body.resellers)) {
        setResellers(body.resellers as UserAccount[]);
      }
      setRUsername('');
      setREmail('');
      setRPassword('');
      setRDisplayName('');
      setRPhone('');
      setResellerNotice(`Area reseller created for zone "${rZone.trim()}".`);
      setRZone('');
    } catch (err) {
      setResellerError(
        err instanceof Error ? err.message : 'Failed creating area reseller.'
      );
    } finally {
      setBusyReseller(false);
    }
  };

  const handleDeleteReseller = async (resellerUid: string) => {
    setBusyReseller(true);
    setResellerError(null);
    setResellerNotice(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch(
        `/api/team/resellers/${encodeURIComponent(resellerUid)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed removing reseller.');
      if (Array.isArray(body.resellers)) {
        setResellers(body.resellers as UserAccount[]);
      }
      setResellerNotice('Area reseller login removed.');
    } catch (err) {
      setResellerError(
        err instanceof Error ? err.message : 'Failed removing reseller.'
      );
    } finally {
      setBusyReseller(false);
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseInput.trim()) return;
    setRedeeming(true);
    setRedeemSuccess(null);
    setRedeemError(null);
    try {
      const token = await getIdToken();
      const { license } = await redeemLicenseKey(token, licenseInput);
      setLicenseInput('');
      setRedeemSuccess(
        `Activated "${license.planName}" (+${license.durationDays} days).`
      );
      await onAccountUpdated();
    } catch (err) {
      setRedeemError(
        err instanceof Error ? err.message : 'Failed to activate license key.'
      );
    } finally {
      setRedeeming(false);
    }
  };

  const handleSavePersonalApi = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingApi(true);
    setApiNotice(null);
    setApiError(null);

    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');

      const hasNewSecret = personalToken.trim().length > 0;
      const effectiveUsePersonalApi = personalEnabled || hasNewSecret;

      const res = await fetch('/api/account/personal-api', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          usePersonalApi: effectiveUsePersonalApi,
          personalApiLabel: personalLabel,
          webhookUrl: webhookUrl.trim(),
          ...(hasNewSecret
            ? {
                personalSecret: personalToken.trim(),
                keyLabel: newKeyLabel.trim() || undefined,
              }
            : {}),
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed to save personal API settings.');
      }

      const updatedStatus = (await res.json()) as PersonalApiServerStatus;
      onPersonalApiChanged(updatedStatus);
      if (effectiveUsePersonalApi && !personalEnabled) {
        setPersonalEnabled(true);
      }
      setPersonalToken('');
      setNewKeyLabel('');
      setApiNotice(
        `Personal failover pool saved (${updatedStatus.activeKeyCount ?? 0} active keys encrypted on server).`
      );
      await onAccountUpdated();
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed saving personal API.'
      );
    } finally {
      setSavingApi(false);
    }
  };

  const handleUpdatePersonalKey = async (
    keyId: string,
    payload: { enabled?: boolean; move?: 'up' | 'down'; resetHealth?: boolean }
  ) => {
    setBusyKeyId(keyId);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch(
        `/api/account/personal-api/keys/${encodeURIComponent(keyId)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed updating key.');
      }
      onPersonalApiChanged((await res.json()) as PersonalApiServerStatus);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Failed updating key.');
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleDeletePersonalKey = async (keyId: string) => {
    setBusyKeyId(keyId);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch(
        `/api/account/personal-api/keys/${encodeURIComponent(keyId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) throw new Error('Failed deleting key.');
      onPersonalApiChanged((await res.json()) as PersonalApiServerStatus);
      setApiNotice('API key removed from your failover pool.');
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Failed deleting key.');
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleResetPersonalCooldowns = async () => {
    setSavingApi(true);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch('/api/account/personal-api/reset-health', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed resetting cooldowns.');
      onPersonalApiChanged((await res.json()) as PersonalApiServerStatus);
      setApiNotice('Cooldowns cleared — all enabled keys are ready.');
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed resetting cooldowns.'
      );
    } finally {
      setSavingApi(false);
    }
  };

  const handleDisconnectPersonalApi = async () => {
    setSavingApi(true);
    setApiNotice(null);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');

      const res = await fetch('/api/account/personal-api', {
        method: 'DELETE',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        throw new Error('Failed clearing personal API credentials.');
      }
      const updated = (await res.json()) as PersonalApiServerStatus;
      setPersonalEnabled(false);
      setWebhookUrl('');
      setPersonalToken('');
      setNewKeyLabel('');
      onPersonalApiChanged(updated);
      setApiNotice('All personal API keys removed.');
      await onAccountUpdated();
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed removing personal API.'
      );
    } finally {
      setSavingApi(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Account, License &amp; Personal API
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Manage your trial/license, add personal API keys, or automatically use the shared system failover pool.
          </p>
        </div>
        {onSignOut && (
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
            Logout
          </button>
        )}
      </div>

      {/* 3-Column Account Summary */}
      <div className="grid grid-cols-1 divide-y sm:divide-y-0 sm:grid-cols-3 sm:divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Signed-In Account</div>
          <div className="mt-1.5 text-sm font-semibold text-slate-900 truncate">
            {account.displayName}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 truncate">
            {account.email} ·{' '}
            {account.role === 'admin'
              ? 'Admin'
              : account.role === 'reseller'
                ? `Area Reseller (${account.assignedZone || 'All'})`
                : 'Owner / Member'}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Access Plan
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="text-sm font-semibold text-emerald-700">
              Free Unlimited (All Users)
            </span>
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            All features unlocked for everyone — no license needed right now
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            API Key Pool Access
          </div>
          <div className="mt-1.5 text-sm font-semibold text-emerald-700">
            Open for Everyone
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {(personalApiStatus.activeKeyCount ?? 0) > 0 &&
            personalApiStatus.usePersonalApi
              ? `Using ${personalApiStatus.activeKeyCount} personal key(s) + shared backup`
              : (personalApiStatus.sharedHealthyKeyCount ?? 0) > 0
                ? `Auto-using ${personalApiStatus.sharedHealthyKeyCount} shared key(s)`
                : 'Add personal keys below or use shared backup'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        {/* License Key Redemption */}
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="border-b border-slate-100 pb-4">
            <h3 className="text-base font-semibold text-slate-900">
              Activate License Key (Optional)
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              All features are currently free for everyone. Optionally redeem an admin-issued license code here.
            </p>
          </div>

          <form onSubmit={handleRedeem} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                License Key
              </label>
              <input
                type="text"
                value={licenseInput}
                onChange={(e) => setLicenseInput(e.target.value.toUpperCase())}
                placeholder="ASVA-XXXX-XXXX-XXXX"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            {redeemError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                {redeemError}
              </div>
            )}

            {redeemSuccess && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-700 flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0" />
                {redeemSuccess}
              </div>
            )}

            <button
              type="submit"
              disabled={redeeming || !licenseInput.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {redeeming ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <KeyRound className="h-3.5 w-3.5" />
              )}
              Activate License
            </button>
          </form>

          {account.activeLicenseKey && (
            <div className="border-t border-slate-100 pt-4 text-xs text-slate-500 flex items-center justify-between">
              <span>Last Redeemed Key</span>
              <span className="font-mono text-slate-900">
                {account.activeLicenseKey}
              </span>
            </div>
          )}
        </section>

        {/* Personal API Connector (Open to All Accounts) */}
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="border-b border-slate-100 pb-4">
            <h3 className="text-base font-semibold text-slate-900">
              Personal &amp; Shared API Pool
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Anyone can add personal API keys. Valid keys work automatically across all accounts as failover, and keys failing over 2 days (48h) auto-remove.
            </p>
          </div>

          <div className="space-y-4">
              <form onSubmit={handleSavePersonalApi} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/50 px-3.5 py-2.5 text-xs text-emerald-800">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    Auto-Failover Pool Active
                  </span>
                  <span className="font-mono">
                    {personalApiStatus.healthyKeyCount ?? 0}/
                    {personalApiStatus.activeKeyCount ?? 0} personal
                    {(personalApiStatus.sharedActiveKeyCount ?? 0) > 0
                      ? ` · ${personalApiStatus.sharedHealthyKeyCount ?? 0}/${personalApiStatus.sharedActiveKeyCount} shared ready`
                      : ''}
                  </span>
                </div>

                <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={personalEnabled}
                    onChange={(e) => setPersonalEnabled(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  Use my personal API failover pool for voice sessions
                </label>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Workspace Pool Name
                    </label>
                    <input
                      type="text"
                      value={personalLabel}
                      onChange={(e) => setPersonalLabel(e.target.value)}
                      placeholder="My Business API"
                      maxLength={80}
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      New Key Label (Optional)
                    </label>
                    <input
                      type="text"
                      value={newKeyLabel}
                      onChange={(e) => setNewKeyLabel(e.target.value)}
                      placeholder="e.g. Key 1, Backup 2"
                      maxLength={60}
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Add Gemini API Key(s) — Unlimited (One per line or comma-separated, encrypted on server)
                  </label>
                  <textarea
                    rows={3}
                    value={personalToken}
                    onChange={(e) => setPersonalToken(e.target.value)}
                    placeholder={
                      personalApiStatus.hasPersonalSecret
                        ? 'Paste more backup Gemini API keys here to append to your pool (existing keys remain active).'
                        : 'Paste 1 or multiple Gemini API keys (one per line or comma-separated).'
                    }
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Optional CRM / Call Event Webhook URL (HTTPS)
                  </label>
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://api.yourdomain.com/voice-events"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                {apiError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                    {apiError}
                  </div>
                )}

                {apiNotice && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-700">
                    {apiNotice}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={savingApi}
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    {savingApi && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {personalToken.trim() ? 'Add Key(s) & Save' : 'Save Pool Settings'}
                  </button>

                  {(personalApiStatus.keys?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      disabled={savingApi}
                      onClick={handleResetPersonalCooldowns}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Reset Cooldowns
                    </button>
                  )}

                  {(personalApiStatus.hasPersonalSecret ||
                    (personalApiStatus.keys?.length ?? 0) > 0) && (
                    <button
                      type="button"
                      disabled={savingApi}
                      onClick={handleDisconnectPersonalApi}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Clear All
                    </button>
                  )}
                </div>
              </form>

              {(personalApiStatus.keys?.length ?? 0) > 0 && (
                <div className="space-y-2 border-t border-slate-100 pt-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Active Failover Order ({personalApiStatus.keys!.length} keys)
                  </p>
                  <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {personalApiStatus.keys!.map((item, idx, arr) => {
                      const isBusy = busyKeyId === item.id;
                      return (
                        <div
                          key={item.id}
                          className={`flex items-center justify-between gap-2 px-3 py-2 text-xs ${
                            !item.enabled ? 'opacity-55' : ''
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-900">
                              <span className="mr-1.5 font-mono text-slate-400">
                                #{idx + 1}
                              </span>
                              {item.label}
                              <span className="ml-2 font-mono text-[11px] text-slate-500">
                                {item.maskedPreview}
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-500">
                              <span
                                className={
                                  item.status === 'healthy'
                                    ? 'font-medium text-emerald-700'
                                    : item.status === 'cooldown'
                                      ? 'font-medium text-amber-700'
                                      : 'text-slate-400'
                                }
                              >
                                {item.status === 'healthy'
                                  ? 'Ready'
                                  : item.status === 'cooldown'
                                    ? 'Cooldown (auto-failover)'
                                    : 'Disabled'}
                              </span>
                              {' · '}
                              {item.successCount} ok / {item.failureCount} fail
                            </p>
                            {item.failingSince && (
                              <p
                                className="mt-0.5 text-[11px] text-amber-700 truncate"
                                title={item.lastError || undefined}
                              >
                                Failing since {formatBstDate(item.failingSince)}
                                {item.autoRemoveAt
                                  ? ' · auto-removes after 48h failure'
                                  : ''}
                              </p>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy || idx === 0}
                              onClick={() =>
                                void handleUpdatePersonalKey(item.id, {
                                  move: 'up',
                                })
                              }
                              title="Higher priority"
                              className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || idx === arr.length - 1}
                              onClick={() =>
                                void handleUpdatePersonalKey(item.id, {
                                  move: 'down',
                                })
                              }
                              title="Lower priority"
                              className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleUpdatePersonalKey(item.id, {
                                  enabled: !item.enabled,
                                })
                              }
                              title={item.enabled ? 'Disable' : 'Enable'}
                              className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 cursor-pointer"
                            >
                              <Power className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeletePersonalKey(item.id)}
                              title="Remove key"
                              className="rounded border border-slate-200 p-1 text-red-600 hover:bg-red-50 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
        </section>
      </div>

      {/* Area Resellers & Zone Sub-Admin Management */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <Users className="h-4 w-4 text-slate-700" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Area Resellers &amp; Sub-Admin Logins
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Create zone-scoped reseller logins. Resellers see only tickets and SmartISP subscribers in their assigned area, without access to SIP trunk secrets or gateway settings.
              </p>
            </div>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {isReseller
              ? `Scoped Zone: ${account.assignedZone || 'General'}`
              : `${resellers.length} sub-admins`}
          </span>
        </div>

        {isReseller ? (
          <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-4 py-3 text-xs text-sky-900">
            You are signed in as an Area Reseller assigned to{' '}
            <span className="font-semibold">
              {account.assignedZone || 'your designated zone'}
            </span>
            . Tickets, inbox conversations, and SmartISP subscribers are automatically filtered for your zone.
          </div>
        ) : (
          <div className="space-y-5">
            {resellerError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                {resellerError}
              </div>
            )}
            {resellerNotice && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
                {resellerNotice}
              </div>
            )}

            <form
              onSubmit={handleCreateReseller}
              className="grid grid-cols-1 gap-3 sm:grid-cols-3 rounded-lg border border-slate-200 bg-slate-50/60 p-4"
            >
              <input
                type="text"
                required
                value={rDisplayName}
                onChange={(e) => setRDisplayName(e.target.value)}
                placeholder="Reseller Name (e.g. Karim Telecom)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                required
                value={rZone}
                onChange={(e) => setRZone(e.target.value)}
                placeholder="Assigned Zone (e.g. Badda)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                required
                value={rUsername}
                onChange={(e) => setRUsername(e.target.value)}
                placeholder="Login Username (e.g. badda_reseller)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="email"
                required
                value={rEmail}
                onChange={(e) => setREmail(e.target.value)}
                placeholder="Email (reseller@isp.com)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="password"
                required
                value={rPassword}
                onChange={(e) => setRPassword(e.target.value)}
                placeholder="Password (min 6 chars)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={rPhone}
                  onChange={(e) => setRPhone(e.target.value)}
                  placeholder="Phone (optional)"
                  className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busyReseller}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {busyReseller ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <UserPlus className="h-3.5 w-3.5" />
                  )}
                  Create
                </button>
              </div>
            </form>

            {loadingResellers ? (
              <div className="text-xs text-slate-500">Loading area resellers...</div>
            ) : resellers.length === 0 ? (
              <div className="text-xs text-slate-500">
                No area resellers created yet. Add one above to delegate zone support and collection tracking.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {resellers.map((r) => (
                  <div
                    key={r.uid}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">
                          {r.displayName}
                        </span>
                        <span className="rounded bg-sky-50 border border-sky-200 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                          Zone: {r.assignedZone || 'Unassigned'}
                        </span>
                        <span className="font-mono text-slate-500">
                          @{r.username}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {r.email}
                        {r.phoneNumber ? ` · ${r.phoneNumber}` : ''}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={busyReseller}
                      onClick={() => void handleDeleteReseller(r.uid)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
