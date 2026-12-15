import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  CreditCard,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  Plus,
  Power,
  RefreshCw,
  Router,
  Search,
  Settings2,
  Trash2,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type {
  BillingInvoice,
  BillingLedgerEntry,
  BillingOverviewStats,
  BillingPackage,
  BillingPaymentMethod,
  BillingSettings,
  BillingSubscriber,
  BillingSubscriberStatus,
  ResellerWalletConfig,
  ResellerWalletTransaction,
} from '../../shared/types.ts';

interface IspBillingSuiteViewProps {
  isReseller: boolean;
  resellerZone?: string;
  mikrotikEnabled: boolean;
  billingRefreshNonce: number;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
}

type BillingSubTab =
  | 'overview'
  | 'subscribers'
  | 'invoices'
  | 'packages'
  | 'resellers'
  | 'accounting';

function getCurrentMonthBst(): string {
  const shifted = new Date(Date.now() + 6 * 3600 * 1000);
  return shifted.toISOString().slice(0, 7);
}

function getTodayBst(): string {
  const shifted = new Date(Date.now() + 6 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function formatBdt(val: number | undefined | null): string {
  const num = Math.round(Number(val || 0));
  return `৳${num.toLocaleString('en-US')}`;
}

export const IspBillingSuiteView: React.FC<IspBillingSuiteViewProps> = ({
  isReseller,
  resellerZone,
  mikrotikEnabled,
  billingRefreshNonce,
  authFetch,
}) => {
  const [subTab, setSubTab] = useState<BillingSubTab>('overview');
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [stats, setStats] = useState<BillingOverviewStats | null>(null);
  const [settings, setSettings] = useState<BillingSettings | null>(null);
  const [packages, setPackages] = useState<BillingPackage[]>([]);
  const [subscribers, setSubscribers] = useState<BillingSubscriber[]>([]);
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [ledger, setLedger] = useState<BillingLedgerEntry[]>([]);
  const [wallets, setWallets] = useState<ResellerWalletConfig[]>([]);
  const [resellerTxs, setResellerTxs] = useState<ResellerWalletTransaction[]>([]);
  const [mikrotikProfiles, setMikrotikProfiles] = useState<string[]>([]);

  // Filters
  const [subSearch, setSubSearch] = useState('');
  const [subStatusFilter, setSubStatusFilter] = useState('all');
  const [subZoneFilter, setSubZoneFilter] = useState('all');
  const [invSearch, setInvSearch] = useState('');
  const [invStatusFilter, setInvStatusFilter] = useState('all');
  const [invMonthFilter, setInvMonthFilter] = useState(getCurrentMonthBst());
  const [ledgerMonthFilter, setLedgerMonthFilter] = useState(getCurrentMonthBst());

  // Modals
  const [editingSub, setEditingSub] = useState<Partial<BillingSubscriber> | null>(null);
  const [syncSubToMikrotik, setSyncSubToMikrotik] = useState(true);
  const [recordSetupIncome, setRecordSetupIncome] = useState(true);

  const [renewTarget, setRenewTarget] = useState<BillingSubscriber | null>(null);
  const [renewMonths, setRenewMonths] = useState(1);
  const [renewAmount, setRenewAmount] = useState(0);
  const [renewMethod, setRenewMethod] = useState<BillingPaymentMethod>(
    isReseller ? 'reseller_wallet' : 'cash'
  );
  const [renewTrxId, setRenewTrxId] = useState('');
  const [renewNotes, setRenewNotes] = useState('');

  const [collectInvTarget, setCollectInvTarget] = useState<BillingInvoice | null>(null);
  const [collectAmount, setCollectAmount] = useState(0);
  const [collectMethod, setCollectMethod] = useState<BillingPaymentMethod>(
    isReseller ? 'reseller_wallet' : 'cash'
  );
  const [collectTrxId, setCollectTrxId] = useState('');

  const [editingPkg, setEditingPkg] = useState<Partial<BillingPackage> | null>(null);
  const [importPkgId, setImportPkgId] = useState('');

  const [topupWalletTarget, setTopupWalletTarget] =
    useState<ResellerWalletConfig | null>(null);
  const [topupType, setTopupType] = useState<'topup' | 'deduct' | 'refund'>('topup');
  const [topupAmount, setTopupAmount] = useState('');
  const [topupDesc, setTopupDesc] = useState('');

  const [newLedger, setNewLedger] = useState({
    kind: 'expense' as 'income' | 'expense',
    category: 'bandwidth',
    title: '',
    amount: '',
    method: 'cash' as 'cash' | 'bkash' | 'nagad' | 'rocket' | 'bank',
    date: getTodayBst(),
    referenceNo: '',
    notes: '',
  });

  const [sendBillNotifications, setSendBillNotifications] = useState(true);

  const loadAllBillingData = useCallback(async () => {
    try {
      setError(null);
      const [ovRes, subRes, invRes, pkgRes, walRes, ledRes] = await Promise.all([
        authFetch('/api/billing/overview'),
        authFetch('/api/billing/subscribers'),
        authFetch('/api/billing/invoices'),
        authFetch('/api/billing/packages'),
        authFetch('/api/billing/resellers/wallets'),
        !isReseller ? authFetch('/api/billing/ledger') : Promise.resolve(null),
      ]);

      if (ovRes.ok) {
        const ov = await ovRes.json();
        setStats(ov.stats);
        setSettings(ov.settings);
      }
      if (subRes.ok) {
        const sd = await subRes.json();
        setSubscribers(sd.subscribers || []);
      }
      if (invRes.ok) {
        const id = await invRes.json();
        setInvoices(id.invoices || []);
      }
      if (pkgRes.ok) {
        const pd = await pkgRes.json();
        setPackages(pd.packages || []);
      }
      if (walRes.ok) {
        const wd = await walRes.json();
        setWallets(wd.wallets || []);
        setResellerTxs(wd.transactions || []);
      }
      if (ledRes && ledRes.ok) {
        const ld = await ledRes.json();
        setLedger(ld.entries || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading ISP billing data.');
    } finally {
      setLoading(false);
    }
  }, [authFetch, isReseller]);

  useEffect(() => {
    void loadAllBillingData();
  }, [loadAllBillingData, billingRefreshNonce]);

  useEffect(() => {
    if (!mikrotikEnabled) return;
    void authFetch('/api/mikrotik/profiles')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.profiles)) setMikrotikProfiles(d.profiles);
      })
      .catch(() => {});
  }, [authFetch, mikrotikEnabled]);

  const zones = useMemo(() => {
    const set = new Set<string>();
    for (const s of subscribers) {
      if (s.zone) set.add(s.zone);
    }
    return Array.from(set).sort();
  }, [subscribers]);

  const filteredSubscribers = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return subscribers.filter((s) => {
      if (subStatusFilter === 'due' && !(s.dueAmount > 0)) return false;
      if (
        subStatusFilter !== 'all' &&
        subStatusFilter !== 'due' &&
        s.status !== subStatusFilter
      ) {
        return false;
      }
      if (subZoneFilter !== 'all' && s.zone !== subZoneFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.username.toLowerCase().includes(q) ||
        s.customerCode.toLowerCase().includes(q) ||
        s.phoneNumber.toLowerCase().includes(q) ||
        (s.zone || '').toLowerCase().includes(q) ||
        (s.ipAddress || '').toLowerCase().includes(q) ||
        (s.onuSerial || '').toLowerCase().includes(q)
      );
    });
  }, [subscribers, subSearch, subStatusFilter, subZoneFilter]);

  const filteredInvoices = useMemo(() => {
    const q = invSearch.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (invMonthFilter !== 'all' && inv.billingMonth !== invMonthFilter) return false;
      if (invStatusFilter !== 'all' && inv.status !== invStatusFilter) return false;
      if (!q) return true;
      return (
        inv.invoiceNo.toLowerCase().includes(q) ||
        inv.customerName.toLowerCase().includes(q) ||
        inv.username.toLowerCase().includes(q) ||
        inv.phoneNumber.toLowerCase().includes(q)
      );
    });
  }, [invoices, invMonthFilter, invStatusFilter, invSearch]);

  const filteredLedger = useMemo(() => {
    return ledger.filter(
      (e) => ledgerMonthFilter === 'all' || e.date.startsWith(ledgerMonthFilter)
    );
  }, [ledger, ledgerMonthFilter]);

  const handleDownloadProtectedFile = async (url: string, fallbackName: string) => {
    setBusyAction(fallbackName);
    setError(null);
    try {
      const res = await authFetch(url);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Download failed.');
      }
      const blob = await res.blob();
      const disp = res.headers.get('content-disposition') || '';
      const fnMatch = /filename="?([^"]+)"?/i.exec(disp);
      const filename = fnMatch?.[1] || fallbackName;
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setBusyAction('settings');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving billing settings.');
      setSettings(body.settings);
      setNotice('Billing automation settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed saving settings.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSubscriber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSub) return;
    setBusyAction('save_sub');
    setError(null);
    setNotice(null);
    try {
      const isEdit = Boolean(editingSub.id);
      const res = await authFetch(
        isEdit
          ? `/api/billing/subscribers/${encodeURIComponent(editingSub.id!)}`
          : '/api/billing/subscribers',
        {
          method: isEdit ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...editingSub,
            syncMikrotik: syncSubToMikrotik,
            recordSetupIncome: !isEdit && recordSetupIncome,
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving subscriber.');
      setEditingSub(null);
      setNotice(
        body.mikrotikMessage
          ? `Subscriber saved (${body.mikrotikMessage})`
          : 'Subscriber saved successfully.'
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed saving subscriber.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRenewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renewTarget) return;
    setBusyAction('renew');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/subscribers/${encodeURIComponent(renewTarget.id)}/renew`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            months: renewMonths,
            amountPaid: renewAmount,
            method: renewMethod,
            trxId: renewTrxId.trim() || undefined,
            notes: renewNotes.trim() || undefined,
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Renewal failed.');
      setRenewTarget(null);
      setRenewTrxId('');
      setRenewNotes('');
      setNotice(
        `Renewed ${body.subscriber?.username || ''} until ${body.subscriber?.expiryDate || ''} · Invoice ${body.invoice?.invoiceNo || ''}${body.mikrotikMessage ? ` · ${body.mikrotikMessage}` : ''}`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Renewal failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleSubStatus = async (
    sub: BillingSubscriber,
    target: BillingSubscriberStatus
  ) => {
    setBusyAction(`status_${sub.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/subscribers/${encodeURIComponent(sub.id)}/status`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: target, syncMikrotik: true }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed updating status.');
      setNotice(
        `${sub.username} marked ${target}${body.mikrotikMessage ? ` · ${body.mikrotikMessage}` : ''}`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteSub = async (sub: BillingSubscriber) => {
    setBusyAction(`del_${sub.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/subscribers/${encodeURIComponent(sub.id)}`,
        { method: 'DELETE' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed deleting subscriber.');
      setNotice(`Removed subscriber ${sub.username}.`);
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncMikrotikSingle = async (sub: BillingSubscriber) => {
    setBusyAction(`mk_${sub.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/subscribers/${encodeURIComponent(sub.id)}/mikrotik-sync`,
        { method: 'POST' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'MikroTik sync failed.');
      setNotice(body.message || `Synced ${sub.username} to MikroTik.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'MikroTik sync failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshSessions = async () => {
    setBusyAction('refresh_sessions');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/mikrotik/refresh-sessions', {
        method: 'POST',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed checking MikroTik sessions.');
      setNotice(`Refreshed MikroTik active sessions: ${body.onlineCount || 0} online now.`);
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Session check failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportMikrotik = async () => {
    setBusyAction('import_mk');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/subscribers/import-mikrotik', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultPackageId: importPkgId || undefined }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'MikroTik import failed.');
      setNotice(
        `Imported ${body.imported} PPPoE subscribers from MikroTik (${body.skipped} already existed).`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportSmartIsp = async () => {
    setBusyAction('import_smartisp');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/subscribers/import-smartisp', {
        method: 'POST',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'SmartISP import failed.');
      setNotice(
        `Imported ${body.imported} subscribers from SmartISP directory (${body.skipped} skipped).`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SmartISP import failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateMonthlyBills = async () => {
    setBusyAction('gen_bills');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/invoices/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          billingMonth: invMonthFilter !== 'all' ? invMonthFilter : getCurrentMonthBst(),
          sendNotifications: sendBillNotifications,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed generating invoices.');
      setNotice(
        `Generated ${body.createdCount} invoices for ${body.billingMonth} (${body.autoSettledFromAdvance} auto-paid via advance balance, ${body.notifiedCount} notifications queued).`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bill generation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCollectInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!collectInvTarget) return;
    setBusyAction('collect_inv');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/invoices/${encodeURIComponent(collectInvTarget.id)}/collect`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: collectAmount,
            method: collectMethod,
            trxId: collectTrxId.trim() || undefined,
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Payment collection failed.');
      setCollectInvTarget(null);
      setCollectTrxId('');
      setNotice(
        `Payment recorded for ${body.invoice?.invoiceNo || ''}${body.mikrotikMessage ? ` · ${body.mikrotikMessage}` : ''}`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Collection failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVoidInvoice = async (inv: BillingInvoice) => {
    setBusyAction(`void_${inv.id}`);
    setError(null);
    try {
      const res = await authFetch(
        `/api/billing/invoices/${encodeURIComponent(inv.id)}/void`,
        { method: 'POST' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed voiding invoice.');
      setNotice(`Voided ${inv.invoiceNo}.`);
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Void failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSavePackage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPkg) return;
    setBusyAction('save_pkg');
    setError(null);
    try {
      const res = await authFetch('/api/billing/packages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editingPkg),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving package.');
      setEditingPkg(null);
      setPackages(body.packages || []);
      setNotice('Package saved successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Package save failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeletePackage = async (id: string) => {
    setBusyAction(`del_pkg_${id}`);
    setError(null);
    try {
      const res = await authFetch(`/api/billing/packages/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed deleting package.');
      setPackages(body.packages || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleWalletTopup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topupWalletTarget) return;
    setBusyAction('wallet_topup');
    setError(null);
    try {
      const res = await authFetch('/api/billing/resellers/wallets/topup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resellerUid: topupWalletTarget.resellerUid,
          type: topupType,
          amount: Number(topupAmount),
          description: topupDesc,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Wallet update failed.');
      setWallets(body.wallets || []);
      setResellerTxs(body.transactions || []);
      setTopupWalletTarget(null);
      setTopupAmount('');
      setTopupDesc('');
      setNotice('Reseller wallet updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Wallet update failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateWalletConfig = async (
    w: ResellerWalletConfig,
    patch: Partial<ResellerWalletConfig>
  ) => {
    setBusyAction(`wcfg_${w.resellerUid}`);
    setError(null);
    try {
      const res = await authFetch('/api/billing/resellers/wallets/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resellerUid: w.resellerUid, ...patch }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed updating reseller config.');
      setWallets(body.wallets || []);
      setNotice(`Updated ${w.resellerName} commission & credit limit.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed updating config.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddLedger = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('add_ledger');
    setError(null);
    try {
      const res = await authFetch('/api/billing/ledger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...newLedger,
          amount: Number(newLedger.amount),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving entry.');
      setLedger(body.entries || []);
      setNewLedger((prev) => ({ ...prev, title: '', amount: '', referenceNo: '', notes: '' }));
      setNotice('Accounting entry recorded.');
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed saving entry.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteLedger = async (id: string) => {
    setBusyAction(`del_led_${id}`);
    setError(null);
    try {
      const res = await authFetch(`/api/billing/ledger/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Delete failed.');
      setLedger(body.entries || []);
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-slate-500 gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading ISP Billing Software...
      </div>
    );
  }

  const subTabs: Array<{ id: BillingSubTab; label: string; icon: typeof Users }> = [
    { id: 'overview', label: 'Overview & Automation', icon: Activity },
    { id: 'subscribers', label: `Subscribers (${subscribers.length})`, icon: Users },
    { id: 'invoices', label: `Invoices (${invoices.length})`, icon: FileText },
    ...(!isReseller
      ? [{ id: 'packages' as const, label: `Packages & MikroTik (${packages.length})`, icon: Layers }]
      : []),
    { id: 'resellers', label: 'Reseller Wallets', icon: Wallet },
    ...(!isReseller
      ? [{ id: 'accounting' as const, label: 'Accounts & Expenses', icon: CreditCard }]
      : []),
  ];

  return (
    <div className="space-y-6">
      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {subTabs.map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          {isReseller && resellerZone && (
            <span className="rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-medium text-sky-800">
              Zone: {resellerZone}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadAllBillingData()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700 flex items-center justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-500 hover:text-red-800 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800 flex items-center justify-between">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-600 hover:text-emerald-900 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ==========================================
          TAB 1: OVERVIEW & AUTOMATION
      ========================================== */}
      {subTab === 'overview' && stats && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Active Subscribers</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900">
                {stats.activeSubscribers}
                <span className="ml-1.5 text-xs font-normal text-slate-500">
                  / {stats.totalSubscribers}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {stats.expiredSubscribers} expired · {stats.suspendedSubscribers} suspended
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Collected This Month</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-700">
                {formatBdt(stats.collectedThisMonth)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Today: {formatBdt(stats.collectedToday)} · MRR: {formatBdt(stats.monthlyRecurringRevenue)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Total Receivable Due</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-rose-700">
                {formatBdt(stats.totalReceivableDue)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {stats.unpaidInvoicesCount} unpaid invoice(s) · Advance: {formatBdt(stats.totalAdvanceCredit)}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">
                {isReseller ? 'Online PPPoE Now' : 'Net Profit (This Month)'}
              </div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900">
                {isReseller
                  ? stats.onlinePppoeCount
                  : formatBdt(stats.netProfitThisMonth)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {isReseller
                  ? 'Live active sessions'
                  : `Expense: ${formatBdt(stats.expensesThisMonth)} · Online: ${stats.onlinePppoeCount}`}
              </div>
            </div>
          </div>

          {/* Quick Actions & Cashbook */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Quick Operations</h2>
                <Router className="h-4 w-4 text-slate-400" />
              </div>
              <div className="grid grid-cols-1 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSubTab('subscribers');
                    setEditingSub({
                      connectionType: 'pppoe',
                      billingCycle: settings?.defaultBillingCycle || 'monthly_fixed',
                      billingDay: settings?.defaultBillingDay || 10,
                      status: 'active',
                      zone: resellerZone || 'General',
                      packageId: packages[0]?.id,
                      packageName: packages[0]?.name || 'Standard',
                      monthlyFee: packages[0]?.monthlyPrice || 500,
                      mikrotikProfile: packages[0]?.mikrotikProfile || 'default',
                    });
                  }}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add New Subscriber
                </button>

                {!isReseller && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleGenerateMonthlyBills()}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      {busyAction === 'gen_bills'
                        ? 'Generating...'
                        : `Generate ${getCurrentMonthBst()} Monthly Bills`}
                    </button>

                    {mikrotikEnabled && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleImportMikrotik()}
                        className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                      >
                        <Router className="h-3.5 w-3.5" />
                        {busyAction === 'import_mk'
                          ? 'Importing...'
                          : 'Import PPPoE Secrets from MikroTik'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleImportSmartIsp()}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {busyAction === 'import_smartisp'
                        ? 'Importing...'
                        : 'Import from SmartISP Directory'}
                    </button>
                  </>
                )}

                {mikrotikEnabled && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRefreshSessions()}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                  >
                    <Activity className="h-3.5 w-3.5" />
                    {busyAction === 'refresh_sessions'
                      ? 'Checking MikroTik...'
                      : 'Refresh Live Online Sessions'}
                  </button>
                )}

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void handleDownloadProtectedFile(
                      '/api/billing/subscribers/export.xlsx',
                      `isp-subscribers-${getTodayBst()}.xlsx`
                    )
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Export BTRC / Subscriber Excel (.xlsx)
                </button>
              </div>
            </div>

            {!isReseller && settings && (
              <form
                onSubmit={handleSaveSettings}
                className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Settings2 className="h-4 w-4 text-slate-500" />
                    <h2 className="text-sm font-semibold text-slate-900">
                      Billing Automation &amp; Invoice Rules
                    </h2>
                  </div>
                  <button
                    type="submit"
                    disabled={busyAction === 'settings'}
                    className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === 'settings' ? 'Saving...' : 'Save Rules'}
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">Company Name (Invoice)</span>
                    <input
                      type="text"
                      value={settings.companyName}
                      onChange={(e) =>
                        setSettings({ ...settings, companyName: e.target.value })
                      }
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">Billing Hotline Phone</span>
                    <input
                      type="text"
                      value={settings.companyPhone}
                      onChange={(e) =>
                        setSettings({ ...settings, companyPhone: e.target.value })
                      }
                      placeholder="017XXXXXXXX"
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">Invoice Prefix</span>
                    <input
                      type="text"
                      value={settings.invoicePrefix}
                      onChange={(e) =>
                        setSettings({ ...settings, invoicePrefix: e.target.value })
                      }
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">Monthly Bill Day (1-28)</span>
                    <input
                      type="number"
                      min={1}
                      max={28}
                      value={settings.defaultBillingDay}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          defaultBillingDay: Number(e.target.value) || 10,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">Grace Days Before Suspend</span>
                    <input
                      type="number"
                      min={0}
                      max={30}
                      value={settings.defaultGraceDays}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          defaultGraceDays: Number(e.target.value) || 0,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">
                      Expired MikroTik Profile (Optional)
                    </span>
                    <input
                      type="text"
                      value={settings.expiredMikrotikProfile}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          expiredMikrotikProfile: e.target.value,
                        })
                      }
                      placeholder="Blank = Disable PPPoE secret"
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 text-xs text-slate-700">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoGenerateMonthlyBills}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          autoGenerateMonthlyBills: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300"
                    />
                    Auto-generate monthly bills on billing day
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoApplyAdvanceBalance}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          autoApplyAdvanceBalance: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300"
                    />
                    Auto-pay invoices from subscriber advance balance
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoSendInvoiceWhatsApp}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          autoSendInvoiceWhatsApp: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300"
                    />
                    Auto-send bill alert on WhatsApp
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoSuspendExpired}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          autoSuspendExpired: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300"
                    />
                    Auto-suspend MikroTik PPPoE after grace days
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.autoReconnectOnInvoicePay}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          autoReconnectOnInvoicePay: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300"
                    />
                    Auto-reconnect MikroTik on invoice payment
                  </label>
                </div>

                <div className="border-t border-slate-100 pt-3">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
                    This Month Net Cashbook by Channel
                  </div>
                  <div className="grid grid-cols-5 gap-2 text-xs">
                    {(['cash', 'bkash', 'nagad', 'rocket', 'bank'] as const).map((ch) => (
                      <div
                        key={ch}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2"
                      >
                        <div className="text-[10px] uppercase text-slate-500">{ch}</div>
                        <div className="font-semibold tabular-nums text-slate-900">
                          {formatBdt(stats.cashbookByMethod[ch])}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ==========================================
          TAB 2: SUBSCRIBERS DIRECTORY
      ========================================== */}
      {subTab === 'subscribers' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  placeholder="Search name, PPPoE ID, phone, IP, ONU..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs"
                />
              </div>

              <select
                value={subStatusFilter}
                onChange={(e) => setSubStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Status</option>
                <option value="active">Active</option>
                <option value="expired">Expired</option>
                <option value="suspended">Suspended</option>
                <option value="due">Has Due</option>
                <option value="left">Left</option>
              </select>

              {zones.length > 0 && !isReseller && (
                <select
                  value={subZoneFilter}
                  onChange={(e) => setSubZoneFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="all">All Zones</option>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {mikrotikEnabled && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRefreshSessions()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Activity className="h-3.5 w-3.5 text-emerald-600" />
                  Live Online
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  void handleDownloadProtectedFile(
                    '/api/billing/subscribers/export.xlsx',
                    `isp-subscribers-${getTodayBst()}.xlsx`
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Excel
              </button>
              <button
                type="button"
                onClick={() =>
                  setEditingSub({
                    connectionType: 'pppoe',
                    billingCycle: settings?.defaultBillingCycle || 'monthly_fixed',
                    billingDay: settings?.defaultBillingDay || 10,
                    status: 'active',
                    zone: resellerZone || 'General',
                    packageId: packages[0]?.id,
                    packageName: packages[0]?.name || 'Standard',
                    monthlyFee: packages[0]?.monthlyPrice || 500,
                    mikrotikProfile: packages[0]?.mikrotikProfile || 'default',
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Subscriber
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Subscriber</th>
                  <th className="px-4 py-2.5">PPPoE / Network</th>
                  <th className="px-4 py-2.5">Package &amp; Fee</th>
                  <th className="px-4 py-2.5">Expiry</th>
                  <th className="px-4 py-2.5">Balance</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredSubscribers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                      No subscribers match your filter. Add a subscriber or import from MikroTik / SmartISP.
                    </td>
                  </tr>
                ) : (
                  filteredSubscribers.map((sub) => (
                    <tr key={sub.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-semibold text-slate-900">{sub.name}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {sub.customerCode} · {sub.phoneNumber}
                        </div>
                        <div className="text-[11px] text-slate-400">{sub.zone}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5 font-mono font-medium text-slate-800">
                          <span
                            className={`h-2 w-2 rounded-full ${
                              sub.onlineStatus === 'online'
                                ? 'bg-emerald-500'
                                : sub.onlineStatus === 'offline'
                                  ? 'bg-slate-300'
                                  : 'bg-amber-300'
                            }`}
                            title={sub.onlineStatus || 'unknown'}
                          />
                          {sub.username}
                        </div>
                        {(sub.ipAddress || sub.uptime) && (
                          <div className="text-[11px] text-slate-500 font-mono">
                            {sub.ipAddress || ''} {sub.uptime ? `(${sub.uptime})` : ''}
                          </div>
                        )}
                        {sub.onuSerial && (
                          <div className="text-[10px] text-slate-400 font-mono">
                            ONU: {sub.onuSerial}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{sub.packageName}</div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          {formatBdt(sub.monthlyFee - sub.discount)}/mo
                          {sub.discount > 0 ? ` (-${formatBdt(sub.discount)})` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700">
                        {sub.expiryDate}
                      </td>
                      <td className="px-4 py-2.5 tabular-nums">
                        {sub.dueAmount > 0 ? (
                          <span className="font-semibold text-rose-600">
                            Due {formatBdt(sub.dueAmount)}
                          </span>
                        ) : (
                          <span className="text-emerald-700 font-medium">Clear</span>
                        )}
                        {sub.advanceBalance > 0 && (
                          <div className="text-[10px] text-sky-700">
                            Adv {formatBdt(sub.advanceBalance)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold capitalize ${
                            sub.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : sub.status === 'expired'
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : sub.status === 'suspended'
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-slate-100 text-slate-600 border border-slate-200'
                          }`}
                        >
                          {sub.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setRenewTarget(sub);
                              setRenewMonths(1);
                              setRenewAmount(
                                Math.max(0, sub.monthlyFee - sub.discount + sub.dueAmount)
                              );
                              setRenewMethod(isReseller ? 'reseller_wallet' : 'cash');
                            }}
                            className="rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                          >
                            Renew
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSub(sub)}
                            className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                            title="Edit Subscriber"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleToggleSubStatus(
                                sub,
                                sub.status === 'suspended' ? 'active' : 'suspended'
                              )
                            }
                            className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                            title={
                              sub.status === 'suspended'
                                ? 'Re-enable Connection'
                                : 'Suspend Connection'
                            }
                          >
                            <Power
                              className={`h-3.5 w-3.5 ${
                                sub.status === 'suspended'
                                  ? 'text-emerald-600'
                                  : 'text-amber-600'
                              }`}
                            />
                          </button>
                          {mikrotikEnabled && (
                            <button
                              type="button"
                              onClick={() => void handleSyncMikrotikSingle(sub)}
                              className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                              title="Push Secret to MikroTik"
                            >
                              <Router className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {!isReseller && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteSub(sub)}
                              className="rounded-md border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50 cursor-pointer"
                              title="Delete Subscriber"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==========================================
          TAB 3: INVOICES & COLLECTION
      ========================================== */}
      {subTab === 'invoices' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={invSearch}
                  onChange={(e) => setInvSearch(e.target.value)}
                  placeholder="Search invoice #, user, phone..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs"
                />
              </div>
              <input
                type="month"
                value={invMonthFilter === 'all' ? '' : invMonthFilter}
                onChange={(e) => setInvMonthFilter(e.target.value || 'all')}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => setInvMonthFilter('all')}
                className={`rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                  invMonthFilter === 'all'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                All Months
              </button>
              <select
                value={invStatusFilter}
                onChange={(e) => setInvStatusFilter(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Status</option>
                <option value="unpaid">Unpaid</option>
                <option value="partial">Partial</option>
                <option value="paid">Paid</option>
                <option value="void">Void</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!isReseller && (
                <>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sendBillNotifications}
                      onChange={(e) => setSendBillNotifications(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Notify via WA/SMS
                  </label>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleGenerateMonthlyBills()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Generate Bills
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() =>
                  void handleDownloadProtectedFile(
                    `/api/billing/invoices/export.xlsx${invMonthFilter !== 'all' ? `?month=${encodeURIComponent(invMonthFilter)}` : ''}`,
                    `isp-collection-${invMonthFilter}.xlsx`
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Collection Excel
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Invoice</th>
                  <th className="px-4 py-2.5">Subscriber</th>
                  <th className="px-4 py-2.5">Month / Due</th>
                  <th className="px-4 py-2.5">Amount</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                      No invoices found for this filter.
                    </td>
                  </tr>
                ) : (
                  filteredInvoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-semibold text-slate-900">
                          {inv.invoiceNo}
                        </div>
                        <div className="text-[11px] text-slate-500">{inv.packageName}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{inv.customerName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {inv.username} · {inv.phoneNumber}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700">
                        <div>{inv.billingMonth}</div>
                        <div className="text-[11px] text-slate-400">Due: {inv.dueDate}</div>
                      </td>
                      <td className="px-4 py-2.5 tabular-nums">
                        <div className="font-semibold text-slate-900">
                          Total: {formatBdt(inv.totalAmount)}
                        </div>
                        <div className="text-[11px] text-emerald-700">
                          Paid: {formatBdt(inv.paidAmount)}
                          {inv.balanceDue > 0 && (
                            <span className="ml-2 text-rose-600 font-semibold">
                              Due: {formatBdt(inv.balanceDue)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold capitalize ${
                            inv.status === 'paid'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : inv.status === 'partial'
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : inv.status === 'void'
                                  ? 'bg-slate-100 text-slate-500 border border-slate-200'
                                  : 'bg-rose-50 text-rose-700 border border-rose-200'
                          }`}
                        >
                          {inv.status}
                        </span>
                        {inv.paymentMethod && (
                          <div className="text-[10px] text-slate-400 uppercase mt-0.5">
                            {inv.paymentMethod}
                            {inv.trxId ? ` · ${inv.trxId}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {(inv.status === 'unpaid' || inv.status === 'partial') && (
                            <button
                              type="button"
                              onClick={() => {
                                setCollectInvTarget(inv);
                                setCollectAmount(inv.balanceDue);
                                setCollectMethod(
                                  isReseller ? 'reseller_wallet' : 'cash'
                                );
                              }}
                              className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              Collect
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void handleDownloadProtectedFile(
                                `/api/billing/invoices/${encodeURIComponent(inv.id)}/invoice.pdf`,
                                `${inv.invoiceNo}.pdf`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            <Download className="h-3 w-3" />
                            PDF
                          </button>
                          {!isReseller && inv.status !== 'paid' && inv.status !== 'void' && (
                            <button
                              type="button"
                              onClick={() => void handleVoidInvoice(inv)}
                              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-500 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
                            >
                              Void
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==========================================
          TAB 4: PACKAGES & MIKROTIK IMPORT
      ========================================== */}
      {subTab === 'packages' && !isReseller && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                ISP Broadband Packages &amp; MikroTik Profiles
              </h2>
              <p className="text-xs text-slate-500">
                Configure retail prices, reseller wholesale rates, VAT, and RouterOS PPPoE profile mapping.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setEditingPkg({
                  name: '',
                  speedMbps: '15 Mbps',
                  monthlyPrice: 800,
                  resellerPrice: 640,
                  setupFee: 500,
                  mikrotikProfile: mikrotikProfiles[0] || 'default',
                  graceDays: settings?.defaultGraceDays ?? 3,
                  vatPercent: 0,
                  active: true,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Package
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {packages.map((pkg) => (
              <div
                key={pkg.id}
                className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between space-y-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-slate-900">{pkg.name}</div>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      {pkg.speedMbps}
                    </span>
                  </div>
                  <div className="text-lg font-bold tabular-nums text-emerald-700">
                    {formatBdt(pkg.monthlyPrice)}
                    <span className="text-xs font-normal text-slate-500">/mo</span>
                  </div>
                  <div className="text-[11px] text-slate-500 space-y-0.5">
                    <div>Reseller Wholesale: {formatBdt(pkg.resellerPrice)}</div>
                    <div>Setup Fee: {formatBdt(pkg.setupFee)} · Grace: {pkg.graceDays}d</div>
                    <div className="font-mono text-[11px] text-slate-600">
                      MikroTik Profile: {pkg.mikrotikProfile}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-2.5">
                  <button
                    type="button"
                    onClick={() => setEditingPkg(pkg)}
                    className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeletePackage(pkg.id)}
                    className="rounded-md border border-slate-200 px-2.5 py-1 text-xs text-rose-600 hover:bg-rose-50 cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Bulk Import from MikroTik */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Router className="h-4 w-4 text-slate-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Bulk Import Existing PPPoE Users from MikroTik
              </h3>
            </div>
            <p className="text-xs text-slate-500">
              Reads all secrets from RouterOS <code className="font-mono">/rest/ppp/secret</code> and imports any missing PPPoE usernames with their profile, IP, and comment.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <select
                value={importPkgId}
                onChange={(e) => setImportPkgId(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
              >
                <option value="">Auto-match by MikroTik profile name</option>
                {packages.map((p) => (
                  <option key={p.id} value={p.id}>
                    Fallback: {p.name} ({formatBdt(p.monthlyPrice)})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!mikrotikEnabled || busyAction === 'import_mk'}
                onClick={() => void handleImportMikrotik()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                {busyAction === 'import_mk' ? 'Importing...' : 'Import Now'}
              </button>
              {!mikrotikEnabled && (
                <span className="text-xs text-amber-700">
                  Enable MikroTik RouterOS in Configuration tab first.
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==========================================
          TAB 5: RESELLER WALLETS & LEDGER
      ========================================== */}
      {subTab === 'resellers' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {wallets.length === 0 ? (
              <div className="col-span-full rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                No area resellers configured yet. Create resellers in Account &amp; Licenses → Area Resellers.
              </div>
            ) : (
              wallets.map((w) => (
                <div
                  key={w.resellerUid}
                  className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{w.resellerName}</div>
                      <div className="text-[11px] text-slate-500">
                        @{w.resellerUsername} · Zone: {w.assignedZone}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] uppercase text-slate-400">Balance</div>
                      <div
                        className={`text-lg font-bold tabular-nums ${
                          w.balance >= 0 ? 'text-emerald-700' : 'text-rose-600'
                        }`}
                      >
                        {formatBdt(w.balance)}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 rounded-lg p-2.5 border border-slate-100">
                    <div>
                      <span className="text-slate-500">Credit Limit:</span>{' '}
                      <span className="font-semibold">{formatBdt(w.creditLimit)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Commission:</span>{' '}
                      <span className="font-semibold">{w.commissionPercent}%</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Recharged:</span>{' '}
                      <span className="font-medium">{formatBdt(w.totalRecharged)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Spent:</span>{' '}
                      <span className="font-medium">{formatBdt(w.totalSpent)}</span>
                    </div>
                  </div>

                  {!isReseller && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setTopupWalletTarget(w);
                          setTopupType('topup');
                          setTopupAmount('5000');
                          setTopupDesc('Reseller Wallet Recharge');
                        }}
                        className="flex-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                      >
                        Recharge / Adjust
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleUpdateWalletConfig(w, {
                            commissionPercent:
                              w.commissionPercent === 20 ? 25 : w.commissionPercent === 25 ? 15 : 20,
                          })
                        }
                        className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Cycle commission rate (15% / 20% / 25%)"
                      >
                        {w.commissionPercent}% Comm
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <div className="border-b border-slate-200 px-4 py-3 text-xs font-semibold text-slate-900">
              Reseller Wallet Transaction Ledger
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2">Date</th>
                  <th className="px-4 py-2">Reseller</th>
                  <th className="px-4 py-2">Type</th>
                  <th className="px-4 py-2">Description</th>
                  <th className="px-4 py-2 text-right">Amount</th>
                  <th className="px-4 py-2 text-right">Balance After</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {resellerTxs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      No wallet transactions recorded yet.
                    </td>
                  </tr>
                ) : (
                  resellerTxs.slice(0, 60).map((tx) => (
                    <tr key={tx.id}>
                      <td className="px-4 py-2 font-mono text-[11px] text-slate-500">
                        {tx.createdAt.replace('T', ' ').slice(0, 16)}
                      </td>
                      <td className="px-4 py-2 font-medium text-slate-900">
                        {tx.resellerName}
                      </td>
                      <td className="px-4 py-2 capitalize text-slate-600">
                        {tx.type.replace('_', ' ')}
                      </td>
                      <td className="px-4 py-2 text-slate-700">{tx.description}</td>
                      <td
                        className={`px-4 py-2 text-right font-semibold tabular-nums ${
                          tx.type === 'topup' || tx.type === 'refund'
                            ? 'text-emerald-700'
                            : 'text-rose-600'
                        }`}
                      >
                        {tx.type === 'topup' || tx.type === 'refund' ? '+' : '-'}
                        {formatBdt(tx.amount)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-800">
                        {formatBdt(tx.balanceAfter)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==========================================
          TAB 6: ACCOUNTS & EXPENSES
      ========================================== */}
      {subTab === 'accounting' && !isReseller && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleAddLedger}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 h-fit"
          >
            <h2 className="text-sm font-semibold text-slate-900">
              Record Expense or Other Income
            </h2>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() =>
                  setNewLedger({ ...newLedger, kind: 'expense', category: 'bandwidth' })
                }
                className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium cursor-pointer border ${
                  newLedger.kind === 'expense'
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-white text-slate-700 border-slate-200'
                }`}
              >
                <ArrowUpRight className="h-3.5 w-3.5" />
                Expense
              </button>
              <button
                type="button"
                onClick={() =>
                  setNewLedger({ ...newLedger, kind: 'income', category: 'onu_sale' })
                }
                className={`inline-flex items-center justify-center gap-1 rounded-lg py-1.5 text-xs font-medium cursor-pointer border ${
                  newLedger.kind === 'income'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-200'
                }`}
              >
                <ArrowDownLeft className="h-3.5 w-3.5" />
                Other Income
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-600">Category</span>
                <select
                  value={newLedger.category}
                  onChange={(e) =>
                    setNewLedger({ ...newLedger, category: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                >
                  {newLedger.kind === 'expense' ? (
                    <>
                      <option value="bandwidth">Upstream Bandwidth Bill</option>
                      <option value="salary">Staff Salary</option>
                      <option value="pop_rent">POP / Office Rent</option>
                      <option value="electricity">Electricity / Backup</option>
                      <option value="fiber_hardware">Fiber / ONU / Router Purchase</option>
                      <option value="maintenance">Line Maintenance</option>
                      <option value="marketing">Marketing</option>
                      <option value="other">Other Expense</option>
                    </>
                  ) : (
                    <>
                      <option value="connection_fee">New Connection Fee</option>
                      <option value="onu_sale">ONU / Router Sale</option>
                      <option value="cable_charge">Extra Cable Charge</option>
                      <option value="other">Other Income</option>
                    </>
                  )}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-600">Description / Title</span>
                <input
                  type="text"
                  required
                  value={newLedger.title}
                  onChange={(e) =>
                    setNewLedger({ ...newLedger, title: e.target.value })
                  }
                  placeholder="e.g. Summit Upstream 2Gbps Bill"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                />
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-600">Amount (BDT)</span>
                  <input
                    type="number"
                    required
                    min={1}
                    value={newLedger.amount}
                    onChange={(e) =>
                      setNewLedger({ ...newLedger, amount: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="font-medium text-slate-600">Account</span>
                  <select
                    value={newLedger.method}
                    onChange={(e) =>
                      setNewLedger({
                        ...newLedger,
                        method: e.target.value as typeof newLedger.method,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                  >
                    <option value="cash">Cash</option>
                    <option value="bkash">bKash</option>
                    <option value="nagad">Nagad</option>
                    <option value="rocket">Rocket</option>
                    <option value="bank">Bank</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-medium text-slate-600">Date</span>
                <input
                  type="date"
                  value={newLedger.date}
                  onChange={(e) =>
                    setNewLedger({ ...newLedger, date: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={busyAction === 'add_ledger'}
              className="w-full rounded-lg bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              {busyAction === 'add_ledger' ? 'Saving...' : 'Save Entry'}
            </button>
          </form>

          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
              <div className="text-xs font-semibold text-slate-900">
                Income &amp; Expense Ledger
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="month"
                  value={ledgerMonthFilter === 'all' ? '' : ledgerMonthFilter}
                  onChange={(e) => setLedgerMonthFilter(e.target.value || 'all')}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => setLedgerMonthFilter('all')}
                  className="rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  All
                </button>
              </div>
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2">Date</th>
                  <th className="px-4 py-2">Title &amp; Category</th>
                  <th className="px-4 py-2">Method</th>
                  <th className="px-4 py-2 text-right">Amount</th>
                  <th className="px-4 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLedger.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                      No income/expense entries recorded for this period.
                    </td>
                  </tr>
                ) : (
                  filteredLedger.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-4 py-2 font-mono text-[11px] text-slate-500">
                        {entry.date}
                      </td>
                      <td className="px-4 py-2">
                        <div className="font-medium text-slate-900">{entry.title}</div>
                        <div className="text-[11px] text-slate-400 capitalize">
                          {entry.category.replace('_', ' ')} · by {entry.recordedBy}
                        </div>
                      </td>
                      <td className="px-4 py-2 uppercase text-[11px] text-slate-600">
                        {entry.method}
                      </td>
                      <td
                        className={`px-4 py-2 text-right font-semibold tabular-nums ${
                          entry.kind === 'income' ? 'text-emerald-700' : 'text-rose-600'
                        }`}
                      >
                        {entry.kind === 'income' ? '+' : '-'}
                        {formatBdt(entry.amount)}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDeleteLedger(entry.id)}
                          className="rounded-md p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==========================================
          MODAL: ADD / EDIT SUBSCRIBER
      ========================================== */}
      {editingSub && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveSubscriber}
            className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingSub.id ? `Edit Subscriber (${editingSub.username})` : 'Add New Subscriber'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingSub(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Full Name *</span>
                <input
                  type="text"
                  required
                  value={editingSub.name || ''}
                  onChange={(e) => setEditingSub({ ...editingSub, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">PPPoE Username *</span>
                <input
                  type="text"
                  required
                  value={editingSub.username || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, username: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">PPPoE Password</span>
                <input
                  type="text"
                  value={editingSub.pppoePassword || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, pppoePassword: e.target.value })
                  }
                  placeholder="Defaults to username"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-600">Mobile Phone *</span>
                <input
                  type="text"
                  required
                  value={editingSub.phoneNumber || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, phoneNumber: e.target.value })
                  }
                  placeholder="017XXXXXXXX"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Zone / Area</span>
                <input
                  type="text"
                  value={editingSub.zone || ''}
                  readOnly={isReseller && Boolean(resellerZone)}
                  onChange={(e) => setEditingSub({ ...editingSub, zone: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Package Plan</span>
                <select
                  value={editingSub.packageId || ''}
                  onChange={(e) => {
                    const pkg = packages.find((p) => p.id === e.target.value);
                    setEditingSub({
                      ...editingSub,
                      packageId: pkg?.id,
                      packageName: pkg?.name || editingSub.packageName,
                      monthlyFee: pkg?.monthlyPrice ?? editingSub.monthlyFee,
                      setupFee: pkg?.setupFee ?? editingSub.setupFee,
                      mikrotikProfile:
                        pkg?.mikrotikProfile || editingSub.mikrotikProfile,
                    });
                  }}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                >
                  <option value="">Custom Plan</option>
                  {packages.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({formatBdt(p.monthlyPrice)})
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-600">Monthly Fee (BDT)</span>
                <input
                  type="number"
                  min={0}
                  value={editingSub.monthlyFee ?? 500}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, monthlyFee: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Discount (BDT)</span>
                <input
                  type="number"
                  min={0}
                  value={editingSub.discount ?? 0}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, discount: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Expiry Date</span>
                <input
                  type="date"
                  value={editingSub.expiryDate || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, expiryDate: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>

              <label className="space-y-1">
                <span className="font-medium text-slate-600">MikroTik Profile</span>
                <input
                  type="text"
                  value={editingSub.mikrotikProfile || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, mikrotikProfile: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">ONU Serial / MAC</span>
                <input
                  type="text"
                  value={editingSub.onuSerial || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, onuSerial: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Status</span>
                <select
                  value={editingSub.status || 'active'}
                  onChange={(e) =>
                    setEditingSub({
                      ...editingSub,
                      status: e.target.value as BillingSubscriberStatus,
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                >
                  <option value="active">Active</option>
                  <option value="expired">Expired</option>
                  <option value="suspended">Suspended</option>
                  <option value="left">Left</option>
                </select>
              </label>

              <label className="sm:col-span-2 space-y-1">
                <span className="font-medium text-slate-600">Full Address</span>
                <input
                  type="text"
                  value={editingSub.address || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, address: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">NID / Setup Fee</span>
                <input
                  type="number"
                  min={0}
                  value={editingSub.setupFee ?? 0}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, setupFee: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 pt-1">
              {mikrotikEnabled && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncSubToMikrotik}
                    onChange={(e) => setSyncSubToMikrotik(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Create/Update PPPoE Secret on MikroTik immediately
                </label>
              )}
              {!editingSub.id && (
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={recordSetupIncome}
                    onChange={(e) => setRecordSetupIncome(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Record Setup Fee in Accounting Ledger
                </label>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setEditingSub(null)}
                className="rounded-lg border border-slate-200 px-4 py-1.5 text-xs font-medium text-slate-600 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'save_sub'}
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {busyAction === 'save_sub' ? 'Saving...' : 'Save Subscriber'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==========================================
          MODAL: RENEW & PAY SUBSCRIBER
      ========================================== */}
      {renewTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleRenewSubmit}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Renew Subscription · {renewTarget.name}
                </h3>
                <p className="text-[11px] text-slate-500 font-mono">
                  {renewTarget.username} · Current Expiry: {renewTarget.expiryDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRenewTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Renew Months</span>
                <select
                  value={renewMonths}
                  onChange={(e) => {
                    const m = Number(e.target.value);
                    setRenewMonths(m);
                    setRenewAmount(
                      Math.max(
                        0,
                        (renewTarget.monthlyFee - renewTarget.discount) * m +
                          renewTarget.dueAmount
                      )
                    );
                  }}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                >
                  <option value={1}>1 Month</option>
                  <option value={3}>3 Months</option>
                  <option value={6}>6 Months</option>
                  <option value={12}>12 Months</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Amount Collected (BDT)</span>
                <input
                  type="number"
                  min={0}
                  value={renewAmount}
                  onChange={(e) => setRenewAmount(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Payment Method</span>
                <select
                  value={renewMethod}
                  onChange={(e) => setRenewMethod(e.target.value as BillingPaymentMethod)}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                >
                  {isReseller ? (
                    <option value="reseller_wallet">Reseller Wallet</option>
                  ) : (
                    <>
                      <option value="cash">Cash</option>
                      <option value="bkash">bKash</option>
                      <option value="nagad">Nagad</option>
                      <option value="rocket">Rocket</option>
                      <option value="bank">Bank Transfer</option>
                    </>
                  )}
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">TrxID (Optional)</span>
                <input
                  type="text"
                  value={renewTrxId}
                  onChange={(e) => setRenewTrxId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setRenewTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-1.5 text-xs font-medium text-slate-600 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'renew'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {busyAction === 'renew' ? 'Processing...' : 'Confirm Renew & Enable'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==========================================
          MODAL: COLLECT INVOICE PAYMENT
      ========================================== */}
      {collectInvTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCollectInvoice}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Collect Payment · {collectInvTarget.invoiceNo}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {collectInvTarget.customerName} ({collectInvTarget.username})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCollectInvTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Amount (BDT)</span>
                <input
                  type="number"
                  required
                  min={1}
                  value={collectAmount}
                  onChange={(e) => setCollectAmount(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Method</span>
                <select
                  value={collectMethod}
                  onChange={(e) => setCollectMethod(e.target.value as BillingPaymentMethod)}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                >
                  {isReseller ? (
                    <option value="reseller_wallet">Reseller Wallet</option>
                  ) : (
                    <>
                      <option value="cash">Cash</option>
                      <option value="bkash">bKash</option>
                      <option value="nagad">Nagad</option>
                      <option value="rocket">Rocket</option>
                      <option value="bank">Bank</option>
                    </>
                  )}
                </select>
              </label>
              <label className="col-span-2 space-y-1">
                <span className="font-medium text-slate-600">TrxID / Reference</span>
                <input
                  type="text"
                  value={collectTrxId}
                  onChange={(e) => setCollectTrxId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setCollectInvTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-1.5 text-xs font-medium text-slate-600 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'collect_inv'}
                className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
              >
                {busyAction === 'collect_inv' ? 'Saving...' : 'Confirm Payment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==========================================
          MODAL: ADD / EDIT PACKAGE
      ========================================== */}
      {editingPkg && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSavePackage}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingPkg.id ? 'Edit Package' : 'Add Broadband Package'}
              </h3>
              <button
                type="button"
                onClick={() => setEditingPkg(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Package Name *</span>
                <input
                  type="text"
                  required
                  value={editingPkg.name || ''}
                  onChange={(e) => setEditingPkg({ ...editingPkg, name: e.target.value })}
                  placeholder="Home 15 Mbps"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Speed</span>
                <input
                  type="text"
                  value={editingPkg.speedMbps || ''}
                  onChange={(e) =>
                    setEditingPkg({ ...editingPkg, speedMbps: e.target.value })
                  }
                  placeholder="15 Mbps"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Retail Price (BDT)</span>
                <input
                  type="number"
                  min={0}
                  value={editingPkg.monthlyPrice ?? 500}
                  onChange={(e) =>
                    setEditingPkg({ ...editingPkg, monthlyPrice: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Reseller Rate (BDT)</span>
                <input
                  type="number"
                  min={0}
                  value={editingPkg.resellerPrice ?? 400}
                  onChange={(e) =>
                    setEditingPkg({
                      ...editingPkg,
                      resellerPrice: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">MikroTik Profile</span>
                <input
                  type="text"
                  value={editingPkg.mikrotikProfile || ''}
                  onChange={(e) =>
                    setEditingPkg({ ...editingPkg, mikrotikProfile: e.target.value })
                  }
                  placeholder="15M"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Grace Days</span>
                <input
                  type="number"
                  min={0}
                  max={30}
                  value={editingPkg.graceDays ?? 3}
                  onChange={(e) =>
                    setEditingPkg({ ...editingPkg, graceDays: Number(e.target.value) })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setEditingPkg(null)}
                className="rounded-lg border border-slate-200 px-4 py-1.5 text-xs font-medium text-slate-600 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'save_pkg'}
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                Save Package
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==========================================
          MODAL: RESELLER WALLET TOP-UP / DEDUCT
      ========================================== */}
      {topupWalletTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleWalletTopup}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Reseller Wallet · {topupWalletTarget.resellerName}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Current Balance: {formatBdt(topupWalletTarget.balance)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTopupWalletTarget(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                {(['topup', 'deduct', 'refund'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTopupType(t)}
                    className={`rounded-lg py-1.5 font-medium capitalize border cursor-pointer ${
                      topupType === t
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <label className="block space-y-1">
                <span className="font-medium text-slate-600">Amount (BDT)</span>
                <input
                  type="number"
                  required
                  min={1}
                  value={topupAmount}
                  onChange={(e) => setTopupAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium text-slate-600">Note / Reference</span>
                <input
                  type="text"
                  value={topupDesc}
                  onChange={(e) => setTopupDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                />
              </label>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setTopupWalletTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-1.5 text-xs font-medium text-slate-600 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction === 'wallet_topup'}
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
