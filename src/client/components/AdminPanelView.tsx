import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  KeyRound,
  Loader2,
  Mail,
  Phone,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  DataVaultStatus,
  LicenseKeyRecord,
  PersonalApiServerStatus,
  UserAccount,
} from '../../shared/types.ts';
import { formatBstDateTime, formatBstTime } from '../../shared/dateTime.ts';
import {
  adminFetchLicenses,
  adminFetchUsers,
  adminGenerateLicense,
  adminRevokeLicense,
  adminUpdateUserAccess,
} from '../services/authService.ts';

interface AdminPanelViewProps {
  currentAdmin: UserAccount;
  getIdToken: () => Promise<string | null>;
}

export function AdminPanelView({
  currentAdmin,
  getIdToken,
}: AdminPanelViewProps) {
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [licenses, setLicenses] = useState<LicenseKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [planName, setPlanName] = useState('1-Month Pro');
  const [durationDays, setDurationDays] = useState('30');
  const [grantsPersonalApi, setGrantsPersonalApi] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [resetPassUid, setResetPassUid] = useState<string | null>(null);
  const [resetPassValue, setResetPassValue] = useState('');
  const [userNotice, setUserNotice] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState('');

  // Admin API Provisioning state
  const [targetAccountId, setTargetAccountId] = useState('__platform__');
  const [targetApiStatus, setTargetApiStatus] =
    useState<PersonalApiServerStatus | null>(null);
  const [adminApiToken, setAdminApiToken] = useState('');
  const [adminApiKeyLabel, setAdminApiKeyLabel] = useState('');
  const [adminWebhookUrl, setAdminWebhookUrl] = useState('');
  const [adminApiActive, setAdminApiActive] = useState(true);
  const [savingApi, setSavingApi] = useState(false);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);
  const [apiNotice, setApiNotice] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // Update-Safe Data Vault & Cloud Backup Sync
  const [vaultStatus, setVaultStatus] = useState<DataVaultStatus | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [cloudWebhookUrl, setCloudWebhookUrl] = useState('');
  const [cloudWebhookToken, setCloudWebhookToken] = useState('');

  const loadVaultStatus = useCallback(async () => {
    try {
      const token = await getIdToken();
      if (!token) return;
      const res = await fetch('/api/admin/vault/status', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setVaultStatus((await res.json()) as DataVaultStatus);
      }
    } catch {
      // ignore transient error
    }
  }, [getIdToken]);

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const [u, l] = await Promise.all([
        adminFetchUsers(token),
        adminFetchLicenses(token),
      ]);
      setUsers(u);
      setLicenses(l);
      void loadVaultStatus();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed loading admin records.'
      );
    } finally {
      setLoading(false);
    }
  }, [getIdToken, loadVaultStatus]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  const loadTargetApiStatus = useCallback(
    async (uid: string) => {
      try {
        const token = await getIdToken();
        if (!token) return;
        const res = await fetch(
          `/api/admin/tenant-api/${encodeURIComponent(uid)}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (res.ok) {
          const data = (await res.json()) as PersonalApiServerStatus;
          setTargetApiStatus(data);
          setAdminWebhookUrl(data.webhookUrl || '');
          setAdminApiActive(
            uid === '__platform__' ? true : Boolean(data.usePersonalApi)
          );
        }
      } catch {
        // ignore transient fetch failure
      }
    },
    [getIdToken]
  );

  useEffect(() => {
    void loadTargetApiStatus(targetAccountId);
  }, [targetAccountId, loadTargetApiStatus]);

  const handleAssignApi = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingApi(true);
    setApiNotice(null);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');

      const res = await fetch(
        `/api/admin/tenant-api/${encodeURIComponent(targetAccountId)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            usePersonalApi: adminApiActive,
            webhookUrl: adminWebhookUrl.trim(),
            ...(adminApiToken.trim()
              ? {
                  personalSecret: adminApiToken.trim(),
                  keyLabel: adminApiKeyLabel.trim() || undefined,
                }
              : {}),
          }),
        }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed assigning API settings.');
      }
      const updated = (await res.json()) as PersonalApiServerStatus;
      setTargetApiStatus(updated);
      setAdminApiToken('');
      setAdminApiKeyLabel('');
      setApiNotice(
        targetAccountId === '__platform__'
          ? `Platform failover pool updated (${updated.activeKeyCount ?? 0} active keys encrypted on server).`
          : `User failover pool updated (${updated.activeKeyCount ?? 0} active keys encrypted on server).`
      );
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed assigning API settings.'
      );
    } finally {
      setSavingApi(false);
    }
  };

  const handleUpdatePoolKey = async (
    keyId: string,
    payload: { enabled?: boolean; move?: 'up' | 'down'; resetHealth?: boolean }
  ) => {
    setBusyKeyId(keyId);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch(
        `/api/admin/tenant-api/${encodeURIComponent(targetAccountId)}/keys/${encodeURIComponent(keyId)}`,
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
      const updated = (await res.json()) as PersonalApiServerStatus;
      setTargetApiStatus(updated);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Failed updating key.');
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleDeletePoolKey = async (keyId: string) => {
    setBusyKeyId(keyId);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch(
        `/api/admin/tenant-api/${encodeURIComponent(targetAccountId)}/keys/${encodeURIComponent(keyId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) throw new Error('Failed deleting API key.');
      const updated = (await res.json()) as PersonalApiServerStatus;
      setTargetApiStatus(updated);
      setApiNotice('API key removed from failover pool.');
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Failed deleting key.');
    } finally {
      setBusyKeyId(null);
    }
  };

  const handleResetAllPoolHealth = async () => {
    setSavingApi(true);
    setApiNotice(null);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch(
        `/api/admin/tenant-api/${encodeURIComponent(targetAccountId)}/reset-health`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) throw new Error('Failed resetting cooldowns.');
      const updated = (await res.json()) as PersonalApiServerStatus;
      setTargetApiStatus(updated);
      setApiNotice('All key cooldowns cleared. Every enabled key is ready.');
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed resetting cooldowns.'
      );
    } finally {
      setSavingApi(false);
    }
  };

  const handleClearAssignedApi = async () => {
    setSavingApi(true);
    setApiNotice(null);
    setApiError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch(
        `/api/admin/tenant-api/${encodeURIComponent(targetAccountId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) throw new Error('Failed removing assigned API.');
      const updated = (await res.json()) as PersonalApiServerStatus;
      setTargetApiStatus(updated);
      setAdminWebhookUrl('');
      setAdminApiToken('');
      setAdminApiKeyLabel('');
      setApiNotice('All API keys cleared for this scope.');
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed clearing API settings.'
      );
    } finally {
      setSavingApi(false);
    }
  };

  const handleGenerateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const created = await adminGenerateLicense(token, {
        planName,
        durationDays: Number(durationDays) || 30,
        grantsPersonalApi,
      });
      setLicenses((prev) => [created, ...prev]);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed generating license.'
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async (code: string) => {
    await navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  const handleRevoke = async (code: string) => {
    const token = await getIdToken();
    await adminRevokeLicense(token, code);
    setLicenses((prev) =>
      prev.map((l) => (l.code === code ? { ...l, status: 'revoked' } : l))
    );
  };

  const handleExtend30Days = async (target: UserAccount) => {
    setBusyUid(target.uid);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const updated = await adminUpdateUserAccess(token, target.uid, {
        extendDays: 30,
      });
      setUsers((prev) => prev.map((u) => (u.uid === target.uid ? updated : u)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed extending plan.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleToggleAdminRole = async (target: UserAccount) => {
    if (target.uid === currentAdmin.uid) return;
    setBusyUid(target.uid);
    setErrorMsg(null);
    try {
      const token = await getIdToken();
      const nextRole = target.role === 'admin' ? 'user' : 'admin';
      const updated = await adminUpdateUserAccess(token, target.uid, {
        role: nextRole,
      });
      setUsers((prev) => prev.map((u) => (u.uid === target.uid ? updated : u)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed updating role.');
    } finally {
      setBusyUid(null);
    }
  };

  const handleResetUserPassword = async (target: UserAccount) => {
    if (resetPassValue.length < 6) {
      setErrorMsg('New password must be at least 6 characters.');
      return;
    }
    setBusyUid(target.uid);
    setErrorMsg(null);
    setUserNotice(null);
    try {
      const token = await getIdToken();
      await adminUpdateUserAccess(token, target.uid, {
        newPassword: resetPassValue,
      });
      setResetPassUid(null);
      setResetPassValue('');
      setUserNotice(`Password updated for ${target.email}.`);
      setTimeout(() => setUserNotice(null), 4000);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed resetting password.'
      );
    } finally {
      setBusyUid(null);
    }
  };

  const handleCreateVaultSnapshot = async () => {
    setVaultBusy(true);
    setVaultNotice(null);
    setVaultError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch('/api/admin/vault/snapshot', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason: 'manual-admin' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed creating snapshot.');
      if (data.vault) setVaultStatus(data.vault as DataVaultStatus);
      setVaultNotice(
        `Snapshot created (${data.snapshot?.userCount ?? 0} users, ${data.snapshot?.tenantCount ?? 0} tenant folders saved).`
      );
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : 'Failed creating snapshot.'
      );
    } finally {
      setVaultBusy(false);
    }
  };

  const handleDownloadVaultExport = async () => {
    setVaultBusy(true);
    setVaultError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch('/api/admin/vault/export', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed exporting vault backup.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `isp-agent-vault-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : 'Failed exporting vault backup.'
      );
    } finally {
      setVaultBusy(false);
    }
  };

  const handleMergeRestoreUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setVaultBusy(true);
    setVaultNotice(null);
    setVaultError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch('/api/admin/vault/merge-restore', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ bundle: parsed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Merge-restore failed.');
      if (data.vault) setVaultStatus(data.vault as DataVaultStatus);
      setVaultNotice(
        `Non-destructive merge complete: added ${data.result?.addedUsers ?? 0} missing user(s), ${data.result?.addedLicenses ?? 0} license(s), ${data.result?.mergedTenants ?? 0} tenant record(s). Existing data untouched.`
      );
      void loadAdminData();
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : 'Failed merge-restoring backup.'
      );
    } finally {
      setVaultBusy(false);
    }
  };

  const handleCloudVaultSync = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultBusy(true);
    setVaultNotice(null);
    setVaultError(null);
    try {
      const token = await getIdToken();
      if (!token) throw new Error('Authentication session expired.');
      const res = await fetch('/api/admin/vault/cloud-sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(cloudWebhookUrl.trim() ? { webhookUrl: cloudWebhookUrl.trim() } : {}),
          ...(cloudWebhookToken.trim() ? { token: cloudWebhookToken.trim() } : {}),
          pushNow: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Cloud backup sync failed.');
      if (data.vault) setVaultStatus(data.vault as DataVaultStatus);
      if (data.syncResult?.ok === false) {
        setVaultError(data.syncResult.message || 'Cloud backup sync failed.');
      } else {
        setVaultNotice(
          data.syncResult?.message || 'Vault synced to external cloud webhook.'
        );
        setCloudWebhookToken('');
      }
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : 'Cloud backup sync failed.'
      );
    } finally {
      setVaultBusy(false);
    }
  };

  const activeUsersCount = users.filter((u) => u.plan !== 'expired').length;
  const personalApiUsersCount = users.filter((u) => u.allowPersonalApi).length;
  const unusedLicensesCount = licenses.filter(
    (l) => l.status === 'active'
  ).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Admin Panel — Licenses, Users &amp; API Access
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Generate activation licenses, assign server-side API credentials, and manage per-user access.
          </p>
        </div>

        <button
          type="button"
          onClick={loadAdminData}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Records
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Total Users</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {users.length}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Active Trials &amp; Pro
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
            {activeUsersCount}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Unused License Keys
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {unusedLicensesCount}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Personal API Enabled
          </div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {personalApiUsersCount}
          </div>
        </div>
      </div>

      {/* Admin Unlimited API Failover Pool & Webhook Provisioning */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Unlimited Gemini API Failover Pool &amp; Webhook
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Add unlimited encrypted Gemini API keys (single or bulk). Valid keys automatically serve everyone as failover, and keys failing continuously for over 2 days (48h) auto-remove.
            </p>
          </div>
          {targetApiStatus && (
            <div className="flex items-center gap-3 text-xs font-mono text-slate-600">
              <span>
                {targetApiStatus.healthyKeyCount ?? 0}/{targetApiStatus.activeKeyCount ?? 0} pool ready
                {(targetApiStatus.envKeyCount ?? 0) > 0
                  ? ` + ${targetApiStatus.envKeyCount} env`
                  : ''}
              </span>
              <button
                type="button"
                onClick={() => void loadTargetApiStatus(targetAccountId)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-sans font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                Refresh
              </button>
            </div>
          )}
        </div>

        <form onSubmit={handleAssignApi} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Target Scope
              </label>
              <select
                value={targetAccountId}
                onChange={(e) => setTargetAccountId(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                <option value="__platform__">
                  Platform Shared Default (All Users)
                </option>
                {users.map((u) => (
                  <option key={u.uid} value={u.uid}>
                    {u.displayName} ({u.email}{u.phoneNumber ? ` · ${u.phoneNumber}` : ''})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Key Label (Optional)
              </label>
              <input
                type="text"
                value={adminApiKeyLabel}
                onChange={(e) => setAdminApiKeyLabel(e.target.value)}
                placeholder="e.g. Primary Key, Backup Pool"
                maxLength={60}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                Call Event Webhook URL (HTTPS)
              </label>
              <input
                type="url"
                value={adminWebhookUrl}
                onChange={(e) => setAdminWebhookUrl(e.target.value)}
                placeholder="https://api.yourdomain.com/calls"
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Add Gemini API Key(s) — Unlimited (Paste one per line or comma-separated; encrypted on server)
            </label>
            <textarea
              rows={3}
              value={adminApiToken}
              onChange={(e) => setAdminApiToken(e.target.value)}
              placeholder={'Paste 1 or multiple Gemini API keys here (one per line or comma-separated).\nExisting keys stay saved — new keys are appended automatically.'}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={adminApiActive}
              onChange={(e) => setAdminApiActive(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Activate auto-failover key pool for this scope
          </label>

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

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={savingApi}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {savingApi ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Server className="h-3.5 w-3.5" />
              )}
              {adminApiToken.trim() ? 'Add Key(s) & Save Pool' : 'Save Pool Settings'}
            </button>

            {(targetApiStatus?.keys?.length ?? 0) > 0 && (
              <button
                type="button"
                disabled={savingApi}
                onClick={handleResetAllPoolHealth}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Cooldowns
              </button>
            )}

            {(targetApiStatus?.hasPersonalSecret ||
              (targetApiStatus?.keys?.length ?? 0) > 0 ||
              targetApiStatus?.webhookUrl) && (
              <button
                type="button"
                disabled={savingApi}
                onClick={handleClearAssignedApi}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Scope Pool
              </button>
            )}
          </div>
        </form>

        {/* Stored Key Pool List */}
        {(targetApiStatus?.keys?.length ?? 0) > 0 && (
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3.5 py-2.5">Priority</th>
                  <th className="px-3.5 py-2.5">Label &amp; Key</th>
                  <th className="px-3.5 py-2.5">Health</th>
                  <th className="px-3.5 py-2.5">Stats</th>
                  <th className="px-3.5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {targetApiStatus!.keys!.map((item, idx, arr) => {
                  const isBusy = busyKeyId === item.id;
                  return (
                    <tr key={item.id} className={!item.enabled ? 'opacity-55' : ''}>
                      <td className="px-3.5 py-2.5 font-mono text-slate-500">
                        #{idx + 1}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <p className="font-medium text-slate-900">{item.label}</p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {item.maskedPreview}
                        </p>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <span
                          className={
                            item.status === 'healthy'
                              ? 'font-medium text-emerald-700'
                              : item.status === 'cooldown'
                                ? 'font-medium text-amber-700'
                                : 'font-medium text-slate-400'
                          }
                        >
                          {item.status === 'healthy'
                            ? 'Ready'
                            : item.status === 'cooldown'
                              ? `Cooldown until ${item.cooldownUntil ? `${formatBstTime(item.cooldownUntil)} BST` : ''}`
                              : 'Disabled'}
                        </span>
                        {item.lastError && (
                          <p
                            className="mt-0.5 max-w-xs truncate text-[11px] text-slate-400"
                            title={item.lastError}
                          >
                            {item.lastError}
                          </p>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-600">
                        {item.successCount} ok / {item.failureCount} fail
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isBusy || idx === 0}
                            onClick={() =>
                              void handleUpdatePoolKey(item.id, { move: 'up' })
                            }
                            title="Higher priority"
                            className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || idx === arr.length - 1}
                            onClick={() =>
                              void handleUpdatePoolKey(item.id, { move: 'down' })
                            }
                            title="Lower priority"
                            className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          {item.status === 'cooldown' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleUpdatePoolKey(item.id, {
                                  resetHealth: true,
                                })
                              }
                              title="Reset cooldown now"
                              className="rounded border border-amber-200 p-1 text-amber-700 hover:bg-amber-50 cursor-pointer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleUpdatePoolKey(item.id, {
                                enabled: !item.enabled,
                              })
                            }
                            title={item.enabled ? 'Disable key' : 'Enable key'}
                            className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeletePoolKey(item.id)}
                            title="Delete key"
                            className="rounded border border-slate-200 p-1 text-red-600 hover:bg-red-50 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* License Key Generator */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="border-b border-slate-100 pb-4">
          <h3 className="text-base font-semibold text-slate-900">
            Generate New License Key
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Single-use activation keys redeemable by any signed-in user account.
          </p>
        </div>

        <form
          onSubmit={handleGenerateLicense}
          className="grid grid-cols-1 gap-4 md:grid-cols-4 items-end"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700">
              Plan Label
            </label>
            <input
              type="text"
              value={planName}
              onChange={(e) => setPlanName(e.target.value)}
              maxLength={60}
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Duration (Days)
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                type="number"
                value={durationDays}
                onChange={(e) => setDurationDays(e.target.value)}
                min={1}
                max={3650}
                className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  setDurationDays('30');
                  setPlanName('1-Month Pro');
                }}
                className="rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
              >
                30d
              </button>
              <button
                type="button"
                onClick={() => {
                  setDurationDays('365');
                  setPlanName('1-Year Pro');
                }}
                className="rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
              >
                1y
              </button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-700 py-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={grantsPersonalApi}
              onChange={(e) => setGrantsPersonalApi(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
            />
            Unlock Personal API Access
          </label>

          <button
            type="submit"
            disabled={generating}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {generating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Generate License
          </button>
        </form>

        {/* Licenses Table */}
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <th className="px-4 py-3 font-medium">License Code</th>
                <th className="px-4 py-3 font-medium">Plan</th>
                <th className="px-4 py-3 font-medium text-right">Duration</th>
                <th className="px-4 py-3 font-medium">Personal API</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Redeemed By</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {licenses.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center text-slate-500"
                  >
                    No license keys generated yet.
                  </td>
                </tr>
              ) : (
                licenses.map((lic) => (
                  <tr key={lic.code} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono font-medium text-slate-900">
                      {lic.code}
                    </td>
                    <td className="px-4 py-3 text-slate-700">{lic.planName}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                      {lic.durationDays}d
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {lic.grantsPersonalApi ? 'Included' : 'No'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-medium ${
                          lic.status === 'active'
                            ? 'text-emerald-700'
                            : lic.status === 'redeemed'
                              ? 'text-slate-600'
                              : 'text-red-700'
                        }`}
                      >
                        {lic.status === 'active'
                          ? 'Active'
                          : lic.status === 'redeemed'
                            ? 'Redeemed'
                            : 'Revoked'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600 truncate max-w-[180px]">
                      {lic.redeemedByEmail || '—'}
                    </td>
                    <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleCopy(lic.code)}
                        className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        {copiedCode === lic.code ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedCode === lic.code ? 'Copied' : 'Copy'}
                      </button>
                      {lic.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => handleRevoke(lic.code)}
                          className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 cursor-pointer"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Registered Users & Personal API Access Controls */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              User Accounts &amp; Personal API Permissions
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Registered account names, email addresses, phone numbers, roles, and password resets.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="Search name, email, phone..."
              className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        {userNotice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-700">
            {userNotice}
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Email</th>
                <th className="px-4 py-3 font-medium">Phone Number</th>
                <th className="px-4 py-3 font-medium">Role</th>
                <th className="px-4 py-3 font-medium">Plan</th>
                <th className="px-4 py-3 font-medium">Personal API Access</th>
                <th className="px-4 py-3 font-medium text-right">Quick Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(() => {
                const q = userSearch.trim().toLowerCase();
                const filteredUsers = q
                  ? users.filter(
                      (u) =>
                        (u.displayName || '').toLowerCase().includes(q) ||
                        (u.username || '').toLowerCase().includes(q) ||
                        (u.email || '').toLowerCase().includes(q) ||
                        (u.phoneNumber || '').toLowerCase().includes(q)
                    )
                  : users;
                if (filteredUsers.length === 0) {
                  return (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        No registered user matches your search.
                      </td>
                    </tr>
                  );
                }
                return filteredUsers.map((u) => {
                const isSelf = u.uid === currentAdmin.uid;
                const busy = busyUid === u.uid;
                const isResetting = resetPassUid === u.uid;
                return (
                  <tr key={u.uid} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">
                        {u.displayName}
                      </div>
                      {u.username && (
                        <div className="font-mono text-[11px] text-slate-500">
                          @{u.username}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="inline-flex items-center gap-1.5 text-slate-700 font-mono text-[11px]">
                        <Mail className="h-3 w-3 text-slate-400 shrink-0" />
                        <span>{u.email}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {u.phoneNumber ? (
                        <a
                          href={`tel:${u.phoneNumber}`}
                          className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-slate-800 hover:text-slate-950 whitespace-nowrap"
                        >
                          <Phone className="h-3 w-3 text-emerald-600 shrink-0" />
                          {u.phoneNumber}
                        </a>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={
                          u.role === 'admin'
                            ? 'font-semibold text-slate-900'
                            : 'text-slate-600'
                        }
                      >
                        {u.role === 'admin' ? 'Admin' : 'User'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium text-emerald-700 whitespace-nowrap">
                        {u.plan === 'licensed' ? 'Free (Licensed)' : 'Free Access'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
                        <KeyRound className="h-3 w-3" />
                        Open for All
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {isResetting ? (
                        <div className="inline-flex items-center gap-1.5">
                          <input
                            type="password"
                            value={resetPassValue}
                            onChange={(e) => setResetPassValue(e.target.value)}
                            placeholder="New password (6+)"
                            className="w-32 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResetUserPassword(u)}
                            className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetPassUid(null);
                              setResetPassValue('');
                            }}
                            className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleExtend30Days(u)}
                            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            +30d
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setResetPassUid(u.uid);
                              setResetPassValue('');
                            }}
                            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Reset Pass
                          </button>
                          {!isSelf && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleToggleAdminRole(u)}
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              {u.role === 'admin' ? 'Remove Admin' : 'Make Admin'}
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              });
              })()}
            </tbody>
          </table>
        </div>
      </section>

      {/* Update-Safe Persistent Data Vault & Cloud Backup Sync */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-emerald-700" />
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Update-Safe Data Vault &amp; Cloud Backup Sync
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Existing users, call history, tickets, and payments auto-snapshot on boot and use non-destructive merge-restore so code updates or git pushes never delete old accounts.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={vaultBusy}
              onClick={() => void handleCreateVaultSnapshot()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {vaultBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Database className="h-3.5 w-3.5" />
              )}
              Snapshot Now
            </button>
            <button
              type="button"
              disabled={vaultBusy}
              onClick={() => void handleDownloadVaultExport()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Export Full JSON
            </button>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer whitespace-nowrap">
              <Upload className="h-3.5 w-3.5" />
              Merge-Restore JSON
              <input
                type="file"
                accept=".json,application/json"
                disabled={vaultBusy}
                onChange={handleMergeRestoreUpload}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {vaultStatus && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4 text-xs">
            <div>
              <div className="text-[11px] text-slate-500">Protected Accounts</div>
              <div className="mt-0.5 font-mono text-base font-semibold text-slate-900">
                {vaultStatus.userCount} users · {vaultStatus.tenantCount} tenants
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Rolling Snapshots</div>
              <div className="mt-0.5 font-mono text-base font-semibold text-emerald-700">
                {vaultStatus.snapshotCount} saved
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Latest Snapshot</div>
              <div className="mt-0.5 font-mono text-xs font-medium text-slate-800 truncate">
                {vaultStatus.latestBackupAt
                  ? `${formatBstDateTime(vaultStatus.latestBackupAt)} BST`
                  : 'None yet'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">External Cloud Sync</div>
              <div className="mt-0.5 font-mono text-xs font-medium text-slate-800 truncate">
                {vaultStatus.lastCloudSyncAt
                  ? `Synced ${formatBstDateTime(vaultStatus.lastCloudSyncAt)} BST`
                  : vaultStatus.cloudSyncConfigured
                    ? 'Configured (pending push)'
                    : 'Not configured'}
              </div>
            </div>
          </div>
        )}

        <form
          onSubmit={handleCloudVaultSync}
          className="grid grid-cols-1 gap-3 sm:grid-cols-12 items-end"
        >
          <div className="sm:col-span-6">
            <label className="block text-xs font-medium text-slate-700">
              Off-Server Cloud Backup Webhook URL (Optional — e.g. S3/Cloudflare/Apps Script/Backup VPS)
            </label>
            <input
              type="url"
              value={cloudWebhookUrl}
              onChange={(e) => setCloudWebhookUrl(e.target.value)}
              placeholder={
                vaultStatus?.cloudSyncConfigured
                  ? 'Webhook URL stored (enter new URL to update)'
                  : 'https://backup.yourdomain.com/vault-sync'
              }
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-4">
            <label className="block text-xs font-medium text-slate-700">
              Bearer Token (Optional)
            </label>
            <input
              type="password"
              value={cloudWebhookToken}
              onChange={(e) => setCloudWebhookToken(e.target.value)}
              placeholder="Optional secret Bearer token"
              className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={vaultBusy}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Cloud className="h-3.5 w-3.5 text-sky-700" />
              Push Cloud Sync
            </button>
          </div>
        </form>

        {vaultError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {vaultError}
          </div>
        )}
        {vaultStatus?.lastCloudSyncError && !vaultError && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
            Last cloud sync warning: {vaultStatus.lastCloudSyncError}
          </div>
        )}
        {vaultNotice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-700">
            {vaultNotice}
          </div>
        )}
      </section>
    </div>
  );
}
