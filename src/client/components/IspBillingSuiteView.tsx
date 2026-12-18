import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  BarChart3,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  CreditCard,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Gauge,
  Globe,
  Layers,
  Loader2,
  MessageSquare,
  PhoneCall,
  Play,
  Plus,
  Power,
  RefreshCw,
  Router,
  Search,
  Send,
  Server,
  Settings2,
  ShieldCheck,
  Terminal,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  Wallet,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type {
  BillingHandoverRecord,
  BillingInvoice,
  BillingLedgerEntry,
  BillingOverviewStats,
  BillingPackage,
  BillingPaymentMethod,
  BillingSettings,
  BillingSubscriber,
  BillingSubscriberStatus,
  CollectorPortalLinkItem,
  CustomerMessageChannel,
  ExitReviewAnalyticsPayload,
  MikrotikLogEntry,
  MikrotikPppProfileSummary,
  MikrotikPppSecretSummary,
  MikrotikRouterHealth,
  MikrotikSimpleQueueSummary,
  MikrotikTrafficSample,
  NetWatchTargetStatus,
  PaymentGatewayCheckoutSession,
  PaymentGatewayProvider,
  PublicMikrotikRouterProfile,
  PublicPaymentGatewayConfig,
  ResellerWalletConfig,
  ResellerWalletTransaction,
  SubscriberFiberDiagnosticResult,
} from '../../shared/types.ts';

interface IspBillingSuiteViewProps {
  tenantUid?: string;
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
  | 'gateway'
  | 'resellers'
  | 'accounting'
  | 'analytics';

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

function formatBps(bps: number | undefined | null): string {
  const n = Number(bps || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 kbps';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(n / 1000)} kbps`;
}

export const IspBillingSuiteView: React.FC<IspBillingSuiteViewProps> = ({
  tenantUid,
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
  const [importUpdateExisting, setImportUpdateExisting] = useState(true);
  const [importProfilesAsPackages, setImportProfilesAsPackages] = useState(true);

  // MikroTik Direct Live NOC Manager & Multi-Router + Queues
  const [showMkSecretsModal, setShowMkSecretsModal] = useState(false);
  const [mkModalTab, setMkModalTab] = useState<
    'secrets' | 'active' | 'profiles' | 'queues' | 'routers' | 'logs'
  >('secrets');
  const [mkRouters, setMkRouters] = useState<PublicMikrotikRouterProfile[]>([]);
  const [selectedMkRouterId, setSelectedMkRouterId] = useState<string>('primary');
  const [mkSecretsLoading, setMkSecretsLoading] = useState(false);
  const [mkSecrets, setMkSecrets] = useState<MikrotikPppSecretSummary[]>([]);
  const [mkProfilesDetail, setMkProfilesDetail] = useState<MikrotikPppProfileSummary[]>([]);
  const [mkActiveCount, setMkActiveCount] = useState(0);
  const [mkHealth, setMkHealth] = useState<MikrotikRouterHealth | null>(null);
  const [mkTrafficMap, setMkTrafficMap] = useState<Record<string, MikrotikTrafficSample>>({});
  const [mkQueues, setMkQueues] = useState<MikrotikSimpleQueueSummary[]>([]);
  const [mkQueuesLoading, setMkQueuesLoading] = useState(false);
  const [mkLogs, setMkLogs] = useState<MikrotikLogEntry[]>([]);
  const [mkLogsLoading, setMkLogsLoading] = useState(false);
  const [mkLogFilter, setMkLogFilter] = useState('pppoe');
  const [mkSearch, setMkSearch] = useState('');
  const [reminderChannel, setReminderChannel] = useState<CustomerMessageChannel>('whatsapp');
  const [editingMkSecret, setEditingMkSecret] = useState<{
    isNew: boolean;
    previousUsername?: string;
    username: string;
    password: string;
    profile: string;
    remoteAddress: string;
    callerId: string;
    comment: string;
    disabled: boolean;
    syncToBilling: boolean;
  } | null>(null);
  const [editingMkProfile, setEditingMkProfile] = useState<{
    isNew: boolean;
    previousName?: string;
    name: string;
    rateLimit: string;
    localAddress: string;
    remoteAddress: string;
    onlyOne: 'yes' | 'no' | 'default';
    comment: string;
  } | null>(null);
  const [editingMkQueue, setEditingMkQueue] = useState<{
    isNew: boolean;
    id?: string;
    previousName?: string;
    name: string;
    target: string;
    maxLimit: string;
    burstLimit: string;
    disabled: boolean;
    comment: string;
  } | null>(null);
  const [editingMkRouter, setEditingMkRouter] = useState<{
    id?: string;
    name: string;
    zone: string;
    host: string;
    username: string;
    password: string;
    enabled: boolean;
    verifyTls: boolean;
    notes: string;
  } | null>(null);

  // Field Collector Portal Links & Live OLT+MikroTik Fiber Diagnostics
  const [collectorLinks, setCollectorLinks] = useState<CollectorPortalLinkItem[]>([]);
  const [diagTarget, setDiagTarget] = useState<BillingSubscriber | null>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagResult, setDiagResult] = useState<SubscriberFiberDiagnosticResult | null>(null);

  // Payment Gateway API Integration
  const [gatewayCfg, setGatewayCfg] = useState<PublicPaymentGatewayConfig | null>(null);
  const [gwForm, setGwForm] = useState({
    enabled: false,
    provider: 'none' as PaymentGatewayProvider,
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
  });
  const [gwSessions, setGwSessions] = useState<PaymentGatewayCheckoutSession[]>([]);
  const [gwCheckoutUsername, setGwCheckoutUsername] = useState('');
  const [gwCheckoutAmount, setGwCheckoutAmount] = useState('');
  const [generatedPayUrl, setGeneratedPayUrl] = useState<string | null>(null);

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

  // Collector Cash Handover, POP/OLT NetWatch & Retention/Exit Review Analytics
  const [handovers, setHandovers] = useState<BillingHandoverRecord[]>([]);
  const [handoverForm, setHandoverForm] = useState({
    collectorName: '',
    zone: 'All Zones',
    collectedAmount: '',
    commissionPercent: '0',
    collectedDate: getTodayBst(),
    notes: '',
  });
  const [netwatchTargets, setNetwatchTargets] = useState<NetWatchTargetStatus[]>([]);
  const [retentionData, setRetentionData] = useState<ExitReviewAnalyticsPayload | null>(null);

  const [sendBillNotifications, setSendBillNotifications] = useState(true);

  // Bulk CSV Importer & Multi-Select Subscriber Bulk Actions
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [csvPkgId, setCsvPkgId] = useState('');
  const [csvUpdateExisting, setCsvUpdateExisting] = useState(true);
  const [csvCreatePackages, setCsvCreatePackages] = useState(true);
  const [csvSyncMikrotik, setCsvSyncMikrotik] = useState(false);
  const [csvRouterId, setCsvRouterId] = useState('primary');
  const [csvResult, setCsvResult] = useState<{
    totalRows: number;
    imported: number;
    updated: number;
    skipped: number;
    packagesCreated: number;
    mikrotikSynced: number;
    errors: string[];
  } | null>(null);

  const [selectedSubIds, setSelectedSubIds] = useState<string[]>([]);
  const [bulkPkgId, setBulkPkgId] = useState('');
  const [bulkRouterId, setBulkRouterId] = useState('primary');

  // Reseller Policy Modal
  const [editingWalletPolicy, setEditingWalletPolicy] = useState<{
    resellerUid: string;
    resellerName: string;
    creditLimit: number;
    commissionPercent: number;
    wholesaleMode: 'percent' | 'package_price';
  } | null>(null);

  // NOC Active & Bandwidth Auto-Poll
  const [nocAutoPollSpeed, setNocAutoPollSpeed] = useState(false);

  const loadAllBillingData = useCallback(async () => {
    try {
      setError(null);
      const [
        ovRes,
        subRes,
        invRes,
        pkgRes,
        walRes,
        ledRes,
        gwCfgRes,
        gwSessRes,
        routersRes,
        collectorRes,
        netwatchRes,
        retentionRes,
        handoverRes,
      ] = await Promise.all([
        authFetch('/api/billing/overview'),
        authFetch('/api/billing/subscribers'),
        authFetch('/api/billing/invoices'),
        authFetch('/api/billing/packages'),
        authFetch('/api/billing/resellers/wallets'),
        !isReseller ? authFetch('/api/billing/ledger') : Promise.resolve(null),
        authFetch('/api/payment-gateway/config'),
        !isReseller ? authFetch('/api/payment-gateway/sessions') : Promise.resolve(null),
        authFetch('/api/mikrotik/routers'),
        !isReseller ? authFetch('/api/billing/collector-links') : Promise.resolve(null),
        authFetch('/api/network/netwatch'),
        authFetch('/api/analytics/retention'),
        !isReseller ? authFetch('/api/billing/handovers') : Promise.resolve(null),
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
      if (gwCfgRes.ok) {
        const gd = await gwCfgRes.json();
        if (gd.gateway) {
          const g = gd.gateway as PublicPaymentGatewayConfig;
          setGatewayCfg(g);
          setGwForm((prev) => ({
            ...prev,
            enabled: Boolean(g.enabled),
            provider: g.provider || 'none',
            sandbox: Boolean(g.sandbox),
            baseUrl: g.baseUrl || '',
            storeId: g.storeId || '',
            username: g.username || '',
            currency: g.currency || 'BDT',
            autoReconnectOnGatewayPay: g.autoReconnectOnGatewayPay !== false,
            storePassword: '',
            apiKey: '',
            password: '',
            webhookSecret: '',
          }));
        }
      }
      if (gwSessRes && gwSessRes.ok) {
        const gsd = await gwSessRes.json();
        setGwSessions(gsd.sessions || []);
      }
      if (routersRes.ok) {
        const rd = await routersRes.json();
        setMkRouters(rd.routers || []);
      }
      if (collectorRes && collectorRes.ok) {
        const cd = await collectorRes.json();
        setCollectorLinks(cd.links || []);
      }
      if (netwatchRes.ok) {
        const nd = await netwatchRes.json();
        setNetwatchTargets(nd.targets || []);
      }
      if (retentionRes.ok) {
        const retData = (await retentionRes.json()) as ExitReviewAnalyticsPayload;
        setRetentionData(retData);
      }
      if (handoverRes && handoverRes.ok) {
        const hd = await handoverRes.json();
        setHandovers(hd.handovers || []);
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

  const analyticsSummary = useMemo(() => {
    const currentMonth = getCurrentMonthBst();
    const todayMs = Date.parse(`${getTodayBst()}T00:00:00+06:00`);
    const zoneMap = new Map<
      string,
      {
        zone: string;
        total: number;
        active: number;
        expired: number;
        suspended: number;
        online: number;
        mrr: number;
        due: number;
        collectedThisMonth: number;
      }
    >();
    const pkgMap = new Map<string, { name: string; count: number; mrr: number }>();
    const expiringSoon: Array<{ sub: BillingSubscriber; daysLeft: number }> = [];

    for (const s of subscribers) {
      const zName = (s.zone || 'General').trim() || 'General';
      const zRow = zoneMap.get(zName) || {
        zone: zName,
        total: 0,
        active: 0,
        expired: 0,
        suspended: 0,
        online: 0,
        mrr: 0,
        due: 0,
        collectedThisMonth: 0,
      };
      zRow.total += 1;
      if (s.status === 'active') zRow.active += 1;
      else if (s.status === 'expired') zRow.expired += 1;
      else if (s.status === 'suspended') zRow.suspended += 1;
      if (s.onlineStatus === 'online') zRow.online += 1;
      const netFee = Math.max(0, (s.monthlyFee || 0) - (s.discount || 0));
      if (s.status !== 'left') zRow.mrr += netFee;
      zRow.due += s.dueAmount || 0;
      zoneMap.set(zName, zRow);

      if (s.status !== 'left') {
        const pName = s.packageName || 'Standard';
        const pRow = pkgMap.get(pName) || { name: pName, count: 0, mrr: 0 };
        pRow.count += 1;
        pRow.mrr += netFee;
        pkgMap.set(pName, pRow);
      }

      if ((s.status === 'active' || s.status === 'expired') && s.expiryDate) {
        const expMs = Date.parse(`${s.expiryDate.slice(0, 10)}T00:00:00+06:00`);
        if (Number.isFinite(expMs)) {
          const daysLeft = Math.round((expMs - todayMs) / (24 * 3600 * 1000));
          if (daysLeft >= -3 && daysLeft <= 7) {
            expiringSoon.push({ sub: s, daysLeft });
          }
        }
      }
    }

    for (const inv of invoices) {
      if (inv.billingMonth === currentMonth && inv.paidAmount > 0) {
        const zName = (inv.zone || 'General').trim() || 'General';
        const zRow = zoneMap.get(zName);
        if (zRow) zRow.collectedThisMonth += inv.paidAmount;
      }
    }

    const zoneStats = Array.from(zoneMap.values()).sort((a, b) => b.mrr - a.mrr);
    const totalMrr = zoneStats.reduce((sum, z) => sum + z.mrr, 0);
    const packageStats = Array.from(pkgMap.values())
      .map((p) => ({
        ...p,
        sharePercent: totalMrr > 0 ? Math.round((p.mrr / totalMrr) * 100) : 0,
      }))
      .sort((a, b) => b.mrr - a.mrr);
    expiringSoon.sort((a, b) => a.daysLeft - b.daysLeft);

    return {
      zoneStats,
      packageStats,
      expiringSoon,
      totalMrr,
    };
  }, [subscribers, invoices]);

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

  const handleRunCycleNow = async () => {
    setBusyAction('run_cycle');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/run-cycle-now', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed running billing cycle.');
      setNotice(
        `Billing Cycle Executed: Auto-suspended ${body.suspendedCount || 0}, Expired marked ${body.expiredMarkedCount || 0}, Invoices generated ${body.invoicesGenerated || 0}.`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cycle execution failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleImportCsv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!csvText.trim()) {
      setError('Upload a .csv file or paste CSV rows first.');
      return;
    }
    setBusyAction('import_csv');
    setError(null);
    setCsvResult(null);
    try {
      const res = await authFetch('/api/billing/subscribers/import-csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          csvText,
          defaultPackageId: csvPkgId || undefined,
          updateExisting: csvUpdateExisting,
          importMissingPackages: csvCreatePackages,
          syncMikrotik: csvSyncMikrotik,
          routerId: csvRouterId !== 'primary' ? csvRouterId : undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'CSV import failed.');
      setCsvResult(body);
      setNotice(
        `CSV Import Complete: ${body.imported || 0} imported, ${body.updated || 0} updated, ${body.packagesCreated || 0} packages created.`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleBulkSubAction = async (
    action: 'suspend' | 'activate' | 'sync_mikrotik' | 'change_package' | 'assign_router'
  ) => {
    if (selectedSubIds.length === 0) return;
    if (action === 'change_package' && !bulkPkgId) {
      setError('Select a target package before applying bulk package change.');
      return;
    }
    setBusyAction(`bulk_${action}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/subscribers/bulk-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: selectedSubIds,
          action,
          ...(action === 'change_package' ? { packageId: bulkPkgId } : {}),
          ...(action === 'assign_router' ? { routerId: bulkRouterId } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Bulk action failed.');
      setNotice(
        `Bulk ${action.replace('_', ' ')}: ${body.succeeded || 0}/${body.totalRequested || 0} succeeded${
          body.failed > 0 ? ` (${body.failed} failed)` : ''
        }.`
      );
      if (body.failed === 0) {
        setSelectedSubIds([]);
      }
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk action failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveWalletPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingWalletPolicy) return;
    setBusyAction(`wcfg_${editingWalletPolicy.resellerUid}`);
    setError(null);
    try {
      const res = await authFetch('/api/billing/resellers/wallets/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resellerUid: editingWalletPolicy.resellerUid,
          creditLimit: Math.max(0, Number(editingWalletPolicy.creditLimit) || 0),
          commissionPercent: Math.min(
            90,
            Math.max(0, Number(editingWalletPolicy.commissionPercent) || 0)
          ),
          wholesaleMode: editingWalletPolicy.wholesaleMode,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed updating reseller policy.');
      setWallets(body.wallets || []);
      setNotice(`Updated policy for ${editingWalletPolicy.resellerName}.`);
      setEditingWalletPolicy(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed updating policy.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSampleVisibleSpeeds = useCallback(async () => {
    const q = mkSearch.trim().toLowerCase();
    const visibleOnline = mkSecrets
      .filter((s) => s.online)
      .filter((s) => {
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.profile.toLowerCase().includes(q) ||
          (s.activeIp || '').toLowerCase().includes(q) ||
          (s.activeCallerId || '').toLowerCase().includes(q)
        );
      })
      .slice(0, 8);
    if (visibleOnline.length === 0) return;
    setBusyAction('mk_sample_batch');
    const rid = selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined;
    try {
      for (let i = 0; i < visibleOnline.length; i += 4) {
        const chunk = visibleOnline.slice(i, i + 4);
        await Promise.all(
          chunk.map(async (sec) => {
            try {
              const res = await authFetch('/api/mikrotik/traffic', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  username: sec.name,
                  ...(rid ? { routerId: rid } : {}),
                }),
              });
              if (!res.ok) return;
              const sample = (await res.json()) as MikrotikTrafficSample;
              setMkTrafficMap((prev) => ({ ...prev, [sec.name]: sample }));
            } catch {
              // skip single failure
            }
          })
        );
      }
    } finally {
      setBusyAction(null);
    }
  }, [authFetch, mkSearch, mkSecrets, selectedMkRouterId]);

  useEffect(() => {
    if (!showMkSecretsModal || mkModalTab !== 'active' || !nocAutoPollSpeed) {
      return;
    }
    const timer = window.setInterval(() => {
      void handleSampleVisibleSpeeds();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [showMkSecretsModal, mkModalTab, nocAutoPollSpeed, handleSampleVisibleSpeeds]);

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

  const handleRefreshSessions = async (routerId?: string) => {
    setBusyAction('refresh_sessions');
    setError(null);
    setNotice(null);
    try {
      const targetRouterId = routerId ?? (selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined);
      const res = await authFetch('/api/billing/mikrotik/refresh-sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(targetRouterId ? { routerId: targetRouterId } : {}),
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

  const handleImportMikrotik = async (routerId?: string) => {
    setBusyAction('import_mk');
    setError(null);
    setNotice(null);
    try {
      const targetRouterId = routerId ?? (selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined);
      const res = await authFetch('/api/billing/subscribers/import-mikrotik', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(targetRouterId ? { routerId: targetRouterId } : {}),
          defaultPackageId: importPkgId || undefined,
          updateExisting: importUpdateExisting,
          importProfilesAsPackages,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'MikroTik import failed.');
      setNotice(
        body.summaryText ||
          `Imported ${body.imported} PPPoE subscribers (${body.updated || 0} updated, ${body.skipped} skipped, ${body.packagesCreated || 0} package(s) created).`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const loadMikrotikSecrets = async (overrideRouterId?: string) => {
    const rid = overrideRouterId ?? selectedMkRouterId;
    const qs = rid && rid !== 'primary' ? `?routerId=${encodeURIComponent(rid)}` : '';
    setMkSecretsLoading(true);
    setError(null);
    try {
      const [secRes, healthRes] = await Promise.all([
        authFetch(`/api/mikrotik/secrets${qs}`),
        authFetch(`/api/mikrotik/health${qs}`).catch(() => null),
      ]);
      const body = await secRes.json().catch(() => ({}));
      if (!secRes.ok) throw new Error(body.error || 'Failed loading MikroTik PPPoE secrets.');
      setMkSecrets(body.secrets || []);
      setMkProfilesDetail(body.profiles || []);
      setMkActiveCount(body.activeCount || 0);
      if (Array.isArray(body.profiles) && body.profiles.length > 0) {
        setMikrotikProfiles(
          (body.profiles as MikrotikPppProfileSummary[]).map((p) => p.name)
        );
      }
      if (healthRes && healthRes.ok) {
        const hBody = await healthRes.json().catch(() => null);
        if (hBody && typeof hBody === 'object') {
          setMkHealth(hBody as MikrotikRouterHealth);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed reading MikroTik PPPoE secrets.');
    } finally {
      setMkSecretsLoading(false);
    }
  };

  const loadMikrotikLogs = async (overrideRouterId?: string) => {
    const rid = overrideRouterId ?? selectedMkRouterId;
    const ridParam = rid && rid !== 'primary' ? `&routerId=${encodeURIComponent(rid)}` : '';
    setMkLogsLoading(true);
    try {
      const res = await authFetch(`/api/mikrotik/logs?limit=80${ridParam}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed loading RouterOS logs.');
      setMkLogs(body.logs || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading RouterOS logs.');
    } finally {
      setMkLogsLoading(false);
    }
  };

  const handleQueueLeftExitReviewCalls = async () => {
    setBusyAction('left_exit_review');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/campaign/import-left-customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: 'billing',
          replaceExisting: true,
          switchToReviewMode: true,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Failed loading left customers into Outbound Campaign.');
      }
      setNotice(
        `Queued ${body.importedCount} Left subscriber(s) in Outbound Campaign (Exit Review + Telegram mode). Open Outbound Campaign tab to start calling.`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed loading left customers for exit review.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const loadMikrotikQueues = async (overrideRouterId?: string) => {
    const rid = overrideRouterId ?? selectedMkRouterId;
    const qs = rid && rid !== 'primary' ? `?routerId=${encodeURIComponent(rid)}` : '';
    setMkQueuesLoading(true);
    setError(null);
    try {
      const res = await authFetch(`/api/mikrotik/queues${qs}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed loading RouterOS Simple Queues.');
      setMkQueues(body.queues || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading Simple Queues.');
    } finally {
      setMkQueuesLoading(false);
    }
  };

  const handleSaveMikrotikQueueDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMkQueue) return;
    setBusyAction('save_mk_queue');
    setError(null);
    try {
      const rid = selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined;
      const res = await authFetch('/api/mikrotik/queues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(rid ? { routerId: rid } : {}),
          ...(editingMkQueue.id ? { id: editingMkQueue.id } : {}),
          ...(editingMkQueue.previousName
            ? { previousName: editingMkQueue.previousName }
            : {}),
          name: editingMkQueue.name.trim(),
          target: editingMkQueue.target.trim(),
          maxLimit: editingMkQueue.maxLimit.trim(),
          burstLimit: editingMkQueue.burstLimit.trim(),
          disabled: editingMkQueue.disabled,
          comment: editingMkQueue.comment.trim(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving Simple Queue.');
      setEditingMkQueue(null);
      setNotice(body.message || 'Saved Simple Queue on MikroTik.');
      await loadMikrotikQueues();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simple Queue save failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteMikrotikQueueDirect = async (idOrName: string) => {
    setBusyAction(`del_mk_q_${idOrName}`);
    setError(null);
    try {
      const qs =
        selectedMkRouterId !== 'primary'
          ? `?routerId=${encodeURIComponent(selectedMkRouterId)}`
          : '';
      const res = await authFetch(
        `/api/mikrotik/queues/${encodeURIComponent(idOrName)}${qs}`,
        { method: 'DELETE' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed deleting Simple Queue.');
      setNotice(body.message || 'Deleted Simple Queue from MikroTik.');
      await loadMikrotikQueues();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simple Queue delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveMikrotikRouter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMkRouter) return;
    setBusyAction('save_mk_router');
    setError(null);
    try {
      const res = await authFetch('/api/mikrotik/routers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(editingMkRouter.id ? { id: editingMkRouter.id } : {}),
          name: editingMkRouter.name.trim(),
          zone: editingMkRouter.zone.trim() || 'General',
          host: editingMkRouter.host.trim(),
          username: editingMkRouter.username.trim(),
          ...(editingMkRouter.password ? { password: editingMkRouter.password } : {}),
          enabled: editingMkRouter.enabled,
          verifyTls: editingMkRouter.verifyTls,
          notes: editingMkRouter.notes.trim(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving POP router.');
      setMkRouters(body.routers || []);
      setEditingMkRouter(null);
      setNotice('Saved POP MikroTik Router configuration.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'POP router save failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteMikrotikRouter = async (id: string) => {
    setBusyAction(`del_mk_router_${id}`);
    setError(null);
    try {
      const res = await authFetch(`/api/mikrotik/routers/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed removing POP router.');
      setMkRouters(body.routers || []);
      if (selectedMkRouterId === id) {
        setSelectedMkRouterId('primary');
      }
      setNotice('Removed POP router.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Remove failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestMikrotikRouterById = async (routerId: string) => {
    setBusyAction(`test_mk_router_${routerId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/mikrotik/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ routerId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) {
        throw new Error(body.message || body.error || 'MikroTik connection failed.');
      }
      setNotice(body.message || `Router ${body.identity || routerId} connected.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Router test failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiagnoseSubscriber = async (sub: BillingSubscriber) => {
    setDiagTarget(sub);
    setDiagLoading(true);
    setDiagResult(null);
    setError(null);
    try {
      const res = await authFetch(
        `/api/billing/subscribers/${encodeURIComponent(sub.id)}/diagnose`,
        { method: 'POST' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Fiber diagnostic failed.');
      setDiagResult(body as SubscriberFiberDiagnosticResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Diagnostic check failed.');
    } finally {
      setDiagLoading(false);
    }
  };

  const handleRunPreExpiryFunnel = async () => {
    setBusyAction('run_funnel');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/messaging/run-funnel', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Pre-expiry funnel failed.');
      setNotice(
        `Pre-Expiry Auto-Reminder Funnel: Scanned ${body.scanned || 0} subscribers · WhatsApp sent: ${body.waSent || 0}, SMS sent: ${body.smsSent || 0}, Voice due: ${body.voiceDueCount || 0}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Funnel run failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleMonitorMikrotikTraffic = async (username: string) => {
    setBusyAction(`mk_traffic_${username}`);
    setError(null);
    try {
      const rid = selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined;
      const res = await authFetch('/api/mikrotik/traffic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, ...(rid ? { routerId: rid } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed checking live traffic.');
      setMkTrafficMap((prev) => ({ ...prev, [username]: body as MikrotikTrafficSample }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Live traffic check failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickMikrotikAction = async (
    username: string,
    action: 'kick' | 'clear_mac' | 'enable' | 'disable'
  ) => {
    setBusyAction(`mk_act_${action}_${username}`);
    setError(null);
    try {
      const rid = selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined;
      const res = await authFetch('/api/mikrotik/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, action, ...(rid ? { routerId: rid } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'RouterOS command failed.');
      setNotice(body.message || `Executed ${action} for ${username}.`);
      await loadMikrotikSecrets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'RouterOS command failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveMikrotikProfileDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMkProfile) return;
    setBusyAction('save_mk_profile');
    setError(null);
    try {
      const rid = selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined;
      const res = await authFetch('/api/mikrotik/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(rid ? { routerId: rid } : {}),
          name: editingMkProfile.name.trim(),
          ...(editingMkProfile.previousName
            ? { previousName: editingMkProfile.previousName }
            : {}),
          rateLimit: editingMkProfile.rateLimit.trim(),
          localAddress: editingMkProfile.localAddress.trim(),
          remoteAddress: editingMkProfile.remoteAddress.trim(),
          onlyOne: editingMkProfile.onlyOne,
          comment: editingMkProfile.comment.trim(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving PPP profile.');
      setEditingMkProfile(null);
      setNotice(body.message || 'Saved MikroTik PPP profile.');
      await loadMikrotikSecrets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed saving PPP profile.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteMikrotikProfileDirect = async (name: string) => {
    setBusyAction(`del_mk_prof_${name}`);
    setError(null);
    try {
      const qs =
        selectedMkRouterId !== 'primary'
          ? `?routerId=${encodeURIComponent(selectedMkRouterId)}`
          : '';
      const res = await authFetch(
        `/api/mikrotik/profiles/${encodeURIComponent(name)}${qs}`,
        { method: 'DELETE' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed deleting PPP profile.');
      setNotice(body.message || `Deleted profile "${name}".`);
      await loadMikrotikSecrets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Profile delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveMikrotikSecretDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMkSecret) return;
    setBusyAction('save_mk_secret');
    setError(null);
    setNotice(null);
    try {
      const rid = selectedMkRouterId !== 'primary' ? selectedMkRouterId : undefined;
      const url = editingMkSecret.isNew
        ? '/api/mikrotik/secrets'
        : `/api/mikrotik/secrets/${encodeURIComponent(
            editingMkSecret.previousUsername || editingMkSecret.username
          )}`;
      const res = await authFetch(url, {
        method: editingMkSecret.isNew ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(rid ? { routerId: rid } : {}),
          username: editingMkSecret.username.trim(),
          ...(editingMkSecret.previousUsername
            ? { previousUsername: editingMkSecret.previousUsername }
            : {}),
          ...(editingMkSecret.password.trim()
            ? { password: editingMkSecret.password.trim() }
            : {}),
          profile: editingMkSecret.profile.trim(),
          remoteAddress: editingMkSecret.remoteAddress.trim(),
          callerId: editingMkSecret.callerId.trim(),
          comment: editingMkSecret.comment.trim(),
          disabled: editingMkSecret.disabled,
          syncToBilling: editingMkSecret.syncToBilling,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving PPPoE secret.');
      setEditingMkSecret(null);
      setNotice(
        `${body.message || 'Saved PPPoE secret on MikroTik.'}${body.syncedBilling ? ' Synced with Billing Subscriber.' : ''}`
      );
      await Promise.all([loadMikrotikSecrets(), loadAllBillingData()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed saving PPPoE secret.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteMikrotikSecretDirect = async (username: string) => {
    setBusyAction(`del_mk_${username}`);
    setError(null);
    try {
      const qs =
        selectedMkRouterId !== 'primary'
          ? `?routerId=${encodeURIComponent(selectedMkRouterId)}`
          : '';
      const res = await authFetch(
        `/api/mikrotik/secrets/${encodeURIComponent(username)}${qs}`,
        { method: 'DELETE' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed deleting PPPoE secret.');
      setNotice(body.message || `Removed "${username}" from MikroTik.`);
      await loadMikrotikSecrets();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveGatewayConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('save_gw');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/payment-gateway/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: gwForm.enabled,
          provider: gwForm.provider,
          sandbox: gwForm.sandbox,
          baseUrl: gwForm.baseUrl.trim(),
          storeId: gwForm.storeId.trim(),
          ...(gwForm.storePassword.trim()
            ? { storePassword: gwForm.storePassword.trim() }
            : {}),
          ...(gwForm.apiKey.trim() ? { apiKey: gwForm.apiKey.trim() } : {}),
          username: gwForm.username.trim(),
          ...(gwForm.password ? { password: gwForm.password } : {}),
          ...(gwForm.webhookSecret.trim()
            ? { webhookSecret: gwForm.webhookSecret.trim() }
            : {}),
          currency: gwForm.currency.trim() || 'BDT',
          autoReconnectOnGatewayPay: gwForm.autoReconnectOnGatewayPay,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed saving payment gateway settings.');
      setGatewayCfg(body.gateway);
      setGwForm((prev) => ({
        ...prev,
        storePassword: '',
        apiKey: '',
        password: '',
        webhookSecret: '',
      }));
      setNotice('Payment Gateway API settings saved securely.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed saving gateway config.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestGatewayConfig = async () => {
    setBusyAction('test_gw');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/payment-gateway/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          provider: gwForm.provider,
          sandbox: gwForm.sandbox,
          baseUrl: gwForm.baseUrl.trim(),
          storeId: gwForm.storeId.trim(),
          ...(gwForm.storePassword.trim()
            ? { storePassword: gwForm.storePassword.trim() }
            : {}),
          ...(gwForm.apiKey.trim() ? { apiKey: gwForm.apiKey.trim() } : {}),
          username: gwForm.username.trim(),
          ...(gwForm.password ? { password: gwForm.password } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) {
        throw new Error(body.message || body.error || 'Payment gateway test failed.');
      }
      setNotice(body.message || 'Payment gateway connection verified!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gateway test failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateCheckoutLink = async (params: {
    invoiceId?: string;
    username?: string;
    amount?: number;
  }) => {
    setBusyAction(params.invoiceId ? `paylink_${params.invoiceId}` : 'create_paylink');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/payment-gateway/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.checkoutUrl) {
        throw new Error(body.error || 'Failed creating checkout link.');
      }
      const url = String(body.checkoutUrl);
      setGeneratedPayUrl(url);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url).catch(() => {});
      }
      setNotice(`Created Payment Checkout Link (copied to clipboard): ${url}`);
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout link creation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyGatewaySession = async (sessionId: string) => {
    setBusyAction(`verify_gw_${sessionId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/payment-gateway/verify/${encodeURIComponent(sessionId)}`,
        { method: 'POST' }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Verification check failed.');
      setNotice(body.message || 'Session status updated.');
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendInvoiceReminder = async (inv: BillingInvoice) => {
    setBusyAction(`remind_${inv.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/invoices/${encodeURIComponent(inv.id)}/remind`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: reminderChannel }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed sending reminder.');
      setNotice(body.message || `Sent payment link to ${inv.username}.`);
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reminder failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleBulkSendDueReminders = async () => {
    setBusyAction('remind_bulk');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/invoices/remind-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month: invMonthFilter,
          status:
            invStatusFilter === 'unpaid' || invStatusFilter === 'partial'
              ? invStatusFilter
              : 'all_due',
          channel: reminderChannel,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Bulk reminder failed.');
      setNotice(
        `Due Reminders (${reminderChannel.toUpperCase()}): ${body.sent} sent, ${body.failed} failed, ${body.skippedNoPhone} skipped (no phone), ${body.totalMatched} total due.`
      );
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk reminder failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendCheckoutUrlViaMessage = async (
    usernameOrPhone: string,
    payUrl: string
  ) => {
    const hit = subscribers.find(
      (s) =>
        s.username.toLowerCase() === usernameOrPhone.trim().toLowerCase() ||
        s.phoneNumber.includes(usernameOrPhone.trim())
    );
    const phone = hit?.phoneNumber || '';
    if (!phone) {
      setError('Select a subscriber with a phone number to send checkout link.');
      return;
    }
    setBusyAction('send_checkout_msg');
    setError(null);
    try {
      const res = await authFetch('/api/messages/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: reminderChannel,
          phoneNumber: phone,
          customerName: hit?.name,
          username: hit?.username,
          text: `প্রিয় ${hit?.name || hit?.username}, আপনার ইন্টারনেট বিল অনলাইনে পরিশোধ করতে নিচের পেমেন্ট লিংকে ক্লিক করুন:\n${payUrl}`,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed sending link.');
      setNotice(
        `Sent payment link via ${reminderChannel.toUpperCase()} to ${hit?.username} (${phone}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Send failed.');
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

  const handleSubmitHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    const collectedAmount = Number(handoverForm.collectedAmount);
    if (!Number.isFinite(collectedAmount) || collectedAmount <= 0) {
      setError('Please enter a valid collected amount.');
      return;
    }
    setBusyAction('submit_handover');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/billing/handovers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          collectorName: handoverForm.collectorName.trim() || undefined,
          zone: handoverForm.zone.trim() || 'All Zones',
          collectedAmount,
          commissionPercent: Number(handoverForm.commissionPercent) || 0,
          collectedDate: handoverForm.collectedDate,
          notes: handoverForm.notes.trim() || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed submitting cash handover.');
      setHandovers(body.handovers || []);
      setHandoverForm({
        collectorName: '',
        zone: 'All Zones',
        collectedAmount: '',
        commissionPercent: '0',
        collectedDate: getTodayBst(),
        notes: '',
      });
      setNotice('Collector cash handover submitted for admin verification.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed submitting cash handover.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyHandover = async (id: string) => {
    setBusyAction(`verify_handover_${id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/billing/handovers/${encodeURIComponent(id)}/verify`, {
        method: 'POST',
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed verifying handover.');
      setHandovers(body.handovers || []);
      if (Array.isArray(body.entries)) {
        setLedger(body.entries);
      }
      setNotice('Handover verified and posted to Accounts Ledger.');
      await loadAllBillingData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed verifying handover.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckNetwatchNow = async () => {
    setBusyAction('check_netwatch');
    setError(null);
    try {
      const res = await authFetch('/api/network/netwatch/check', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'NetWatch probe failed.');
      setNetwatchTargets(body.targets || []);
      setNotice(`Probed ${Array.isArray(body.targets) ? body.targets.length : 0} POP/OLT endpoint(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'NetWatch probe failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendRetentionWhatsapp = async (target: {
    key: string;
    name: string;
    username: string;
    phoneNumber: string;
    mode: 'retention' | 'winback';
  }) => {
    if (!target.phoneNumber.trim()) {
      setError('Subscriber phone number is missing.');
      return;
    }
    setBusyAction(`wa_ret_${target.key}`);
    setError(null);
    setNotice(null);
    const biz = settings?.companyName || 'Our ISP';
    const text =
      target.mode === 'winback'
        ? `Assalamu Alaikum ${target.name} (${target.username}), ${biz} theke bolchi. Apnar purono fiber line ti abar chalu korte chaile amader special win-back offer paben (free reconnection support). Chalu korte chaile reply korun.`
        : `Assalamu Alaikum ${target.name} (${target.username}), ${biz} support desk theke bolchi. Apnar internet connection ba router/fiber quality niye kono somossa thakle ekhoni janaben — amader technician team priority bhabe check kore dibe.`;
    try {
      const res = await authFetch('/api/messages/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'whatsapp',
          phoneNumber: target.phoneNumber,
          customerName: target.name,
          username: target.username,
          text,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed sending WhatsApp message.');
      setNotice(
        `${target.mode === 'winback' ? 'Win-back' : 'Retention'} WhatsApp message sent to ${target.name}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed sending WhatsApp message.');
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
    ...(!isReseller
      ? [{ id: 'gateway' as const, label: 'Payment Gateway', icon: Globe }]
      : []),
    { id: 'resellers', label: 'Reseller Wallets', icon: Wallet },
    ...(!isReseller
      ? [{ id: 'accounting' as const, label: 'Accounts & Expenses', icon: CreditCard }]
      : []),
    { id: 'analytics', label: 'Analytics & Watchlist', icon: BarChart3 },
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

                {mikrotikEnabled && !isReseller && (
                  <button
                    type="button"
                    onClick={() => {
                      setMkModalTab('active');
                      setShowMkSecretsModal(true);
                      void loadMikrotikSecrets();
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-medium text-sky-900 hover:bg-sky-100 cursor-pointer"
                  >
                    <Cpu className="h-3.5 w-3.5" />
                    Open MikroTik Live NOC (CPU / Queues / POPs / Logs)
                  </button>
                )}

                {!isReseller && (
                  <>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleRunPreExpiryFunnel()}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                    >
                      <Clock className="h-3.5 w-3.5" />
                      {busyAction === 'run_funnel'
                        ? 'Sending Expiry Alerts...'
                        : 'Run Pre-Expiry Reminder Funnel'}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleRunCycleNow()}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900 hover:bg-rose-100 cursor-pointer disabled:opacity-50"
                      title="Immediately evaluate overdue grace periods, auto-suspend expired PPPoE lines, and generate due monthly bills"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {busyAction === 'run_cycle'
                        ? 'Running Billing Cycle...'
                        : 'Run Auto-Suspend & Billing Cycle'}
                    </button>
                  </>
                )}

                {tenantUid && (
                  <button
                    type="button"
                    onClick={() => {
                      const portalUrl = `${window.location.origin}/?portal=${encodeURIComponent(tenantUid)}`;
                      if (navigator.clipboard?.writeText) {
                        void navigator.clipboard.writeText(portalUrl);
                      }
                      setNotice(`Copied Customer Self-Service Portal Link: ${portalUrl}`);
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    Copy Customer Self-Service Portal URL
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
                  Export Subscribers Excel (.xlsx)
                </button>

                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void handleDownloadProtectedFile(
                      `/api/billing/btrc-report.xlsx?month=${encodeURIComponent(getCurrentMonthBst())}`,
                      `btrc-compliance-report-${getCurrentMonthBst()}.xlsx`
                    )
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Download BTRC Monthly Compliance (.xlsx)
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
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">
                      Referral Bonus (BDT Credit)
                    </span>
                    <input
                      type="number"
                      min={0}
                      value={settings.referralBonusAmount ?? 100}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          referralBonusAmount: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      placeholder="100"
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
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRefreshSessions()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Activity className="h-3.5 w-3.5 text-emerald-600" />
                    Live Online
                  </button>
                  {!isReseller && (
                    <>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => {
                          setShowMkSecretsModal(true);
                          void loadMikrotikSecrets();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        <Router className="h-3.5 w-3.5 text-sky-600" />
                        MikroTik Secrets
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => void handleImportMikrotik()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {busyAction === 'import_mk' ? 'Syncing...' : 'Sync / Import PPPoE'}
                      </button>
                    </>
                  )}
                </>
              )}
              {!isReseller && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleQueueLeftExitReviewCalls()}
                  title="Send all Left subscribers to Outbound Exit Review AI calls & Telegram review reporting"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                >
                  <PhoneCall className="h-3.5 w-3.5" />
                  {busyAction === 'left_exit_review'
                    ? 'Loading Left...'
                    : 'Exit Review Call (Left)'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setCsvResult(null);
                  setShowCsvModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                Import CSV
              </button>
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
                  void handleDownloadProtectedFile(
                    `/api/billing/btrc-report.xlsx?month=${encodeURIComponent(getCurrentMonthBst())}`,
                    `btrc-compliance-report-${getCurrentMonthBst()}.xlsx`
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                BTRC Report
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

          {selectedSubIds.length > 0 && (
            <div className="rounded-xl border border-slate-900 bg-slate-900 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shadow-sm">
              <div className="flex items-center gap-2 font-semibold">
                <span>{selectedSubIds.length} selected</span>
                <button
                  type="button"
                  onClick={() => setSelectedSubIds([])}
                  className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-normal text-slate-200 hover:bg-slate-700 cursor-pointer"
                >
                  Clear
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleBulkSubAction('activate')}
                  className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                >
                  Re-enable
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleBulkSubAction('suspend')}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50 cursor-pointer"
                >
                  Suspend
                </button>
                {mikrotikEnabled && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleBulkSubAction('sync_mikrotik')}
                    className="rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50 cursor-pointer"
                  >
                    Sync MikroTik
                  </button>
                )}
                {packages.length > 0 && (
                  <div className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-0.5">
                    <select
                      value={bulkPkgId}
                      onChange={(e) => setBulkPkgId(e.target.value)}
                      className="bg-transparent text-[11px] text-white focus:outline-none"
                    >
                      <option value="" className="text-slate-900">
                        Package...
                      </option>
                      {packages.map((p) => (
                        <option key={p.id} value={p.id} className="text-slate-900">
                          {p.name} ({formatBdt(p.monthlyPrice)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!bulkPkgId || busyAction !== null}
                      onClick={() => void handleBulkSubAction('change_package')}
                      className="rounded bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-900 disabled:opacity-40 cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                )}
                {!isReseller && mkRouters.length > 0 && (
                  <div className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-0.5">
                    <select
                      value={bulkRouterId}
                      onChange={(e) => setBulkRouterId(e.target.value)}
                      className="bg-transparent text-[11px] text-white focus:outline-none"
                    >
                      <option value="primary" className="text-slate-900">
                        Primary Router
                      </option>
                      {mkRouters.map((r) => (
                        <option key={r.id} value={r.id} className="text-slate-900">
                          {r.name} ({r.zone})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleBulkSubAction('assign_router')}
                      className="rounded bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-900 disabled:opacity-40 cursor-pointer"
                    >
                      Assign
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="pl-4 pr-2 py-2.5 w-8">
                    <input
                      type="checkbox"
                      aria-label="Select all visible subscribers"
                      checked={
                        filteredSubscribers.length > 0 &&
                        filteredSubscribers.every((s) => selectedSubIds.includes(s.id))
                      }
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedSubIds(filteredSubscribers.map((s) => s.id));
                        } else {
                          setSelectedSubIds([]);
                        }
                      }}
                      className="rounded border-slate-300"
                    />
                  </th>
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
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                      No subscribers match your filter. Add a subscriber or import from CSV / MikroTik / SmartISP.
                    </td>
                  </tr>
                ) : (
                  filteredSubscribers.map((sub) => (
                    <tr key={sub.id} className="hover:bg-slate-50/70">
                      <td className="pl-4 pr-2 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Select ${sub.username}`}
                          checked={selectedSubIds.includes(sub.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedSubIds((prev) =>
                                prev.includes(sub.id) ? prev : [...prev, sub.id]
                              );
                            } else {
                              setSelectedSubIds((prev) =>
                                prev.filter((id) => id !== sub.id)
                              );
                            }
                          }}
                          className="rounded border-slate-300"
                        />
                      </td>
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
                        {(sub.routerBrand || sub.referredByUsername) && (
                          <div className="flex flex-wrap items-center gap-1 mt-0.5">
                            {sub.routerBrand && (
                              <span className="inline-flex rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                                {sub.routerBrand}
                              </span>
                            )}
                            {sub.referredByUsername && (
                              <span className="inline-flex rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 border border-emerald-200">
                                Ref: {sub.referredByUsername}
                                {sub.referralBonusAwarded ? ' ✓' : ''}
                              </span>
                            )}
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
                            onClick={() => void handleDiagnoseSubscriber(sub)}
                            className="rounded-md border border-sky-200 bg-sky-50 p-1 text-sky-700 hover:bg-sky-100 cursor-pointer"
                            title="Run Live OLT + PPPoE Fiber Diagnostics"
                          >
                            <Wifi className="h-3.5 w-3.5" />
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
              <select
                value={reminderChannel}
                onChange={(e) =>
                  setReminderChannel(e.target.value as CustomerMessageChannel)
                }
                className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs"
                title="Channel for payment reminders"
              >
                <option value="whatsapp">WhatsApp</option>
                <option value="sms">SMS</option>
              </select>
              {!isReseller && (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleBulkSendDueReminders()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 cursor-pointer disabled:opacity-50"
                    title="Send payment links to all unpaid/partial invoices in current filter"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {busyAction === 'remind_bulk'
                      ? 'Sending...'
                      : 'Send Due Pay Links'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleRunPreExpiryFunnel()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                    title="Auto-send pre-expiry reminders with Customer Portal payment links"
                  >
                    <Clock className="h-3.5 w-3.5" />
                    {busyAction === 'run_funnel' ? 'Running...' : 'Pre-Expiry Funnel'}
                  </button>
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
                            <>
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
                              {gatewayCfg?.enabled && gatewayCfg.provider !== 'none' && (
                                <button
                                  type="button"
                                  disabled={busyAction === `paylink_${inv.id}`}
                                  onClick={() =>
                                    void handleCreateCheckoutLink({
                                      invoiceId: inv.id,
                                      amount: inv.balanceDue,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 cursor-pointer disabled:opacity-50"
                                  title="Create & Copy Online Payment Gateway Link"
                                >
                                  <Globe className="h-3 w-3" />
                                  {busyAction === `paylink_${inv.id}` ? '...' : 'Pay Link'}
                                </button>
                              )}
                              {inv.phoneNumber && (
                                <button
                                  type="button"
                                  disabled={busyAction === `remind_${inv.id}`}
                                  onClick={() => void handleSendInvoiceReminder(inv)}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                                  title={`Send Payment Reminder via ${reminderChannel.toUpperCase()}`}
                                >
                                  <Send className="h-3 w-3 text-emerald-600" />
                                  {busyAction === `remind_${inv.id}` ? '...' : 'Remind'}
                                </button>
                              )}
                            </>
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

          {!isReseller && collectorLinks.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Banknote className="h-4 w-4 text-emerald-700" />
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900">
                      Field Bill Collector Mobile Portals
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Share zone-locked links with field collectors for cash/bKash collection, daily handover totals &amp; thermal PDF receipts (no admin login needed).
                    </p>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {collectorLinks.map((link) => {
                  const fullUrl = `${window.location.origin}${link.relativeUrl}`;
                  return (
                    <div
                      key={link.ruleId}
                      className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 truncate">
                          {link.collectorName}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Zone: {link.zone === '*' ? 'All Zones' : link.zone}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (navigator.clipboard?.writeText) {
                              void navigator.clipboard.writeText(fullUrl);
                            }
                            setNotice(
                              `Copied Collector Mobile Portal link for ${link.collectorName}`
                            );
                          }}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <Copy className="h-3 w-3" />
                          Copy
                        </button>
                        <a
                          href={fullUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100"
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Router className="h-4 w-4 text-slate-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Bulk Import &amp; Direct Edit PPPoE Secrets via MikroTik API
                </h3>
              </div>
              {mikrotikEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    setShowMkSecretsModal(true);
                    void loadMikrotikSecrets();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Edit3 className="h-3.5 w-3.5 text-sky-600" />
                  Open PPPoE Secret Editor
                </button>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Reads secrets from RouterOS <code className="font-mono">/rest/ppp/secret</code> &amp; profiles from <code className="font-mono">/rest/ppp/profile</code>, imports missing PPPoE subscribers, and optionally syncs router edits back to Billing.
            </p>
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={importUpdateExisting}
                  onChange={(e) => setImportUpdateExisting(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Sync edits for existing subscribers (profile, IP, MAC, password, suspend state)
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={importProfilesAsPackages}
                  onChange={(e) => setImportProfilesAsPackages(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Auto-create packages for missing MikroTik profiles
              </label>
            </div>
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
                {busyAction === 'import_mk' ? 'Importing...' : 'Import & Sync Now'}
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
          TAB 4B: PAYMENT GATEWAY API INTEGRATION
      ========================================== */}
      {subTab === 'gateway' && !isReseller && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <form
              onSubmit={handleSaveGatewayConfig}
              className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-emerald-700" />
                    <h2 className="text-sm font-semibold text-slate-900">
                      Online Payment Gateway API Configuration
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Accept online payments directly via bKash Tokenized Checkout, SSLCommerz, UddoktaPay, aamarPay, or a custom REST payment gateway with instant webhook verification &amp; PPPoE reconnect.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction === 'test_gw' || gwForm.provider === 'none'}
                    onClick={() => void handleTestGatewayConfig()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    {busyAction === 'test_gw' ? 'Testing...' : 'Test Gateway'}
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction === 'save_gw'}
                    className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    {busyAction === 'save_gw' ? 'Saving...' : 'Save Gateway'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6 text-xs">
                <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gwForm.enabled}
                    onChange={(e) =>
                      setGwForm({ ...gwForm, enabled: e.target.checked })
                    }
                    className="rounded border-slate-300"
                  />
                  Enable Payment Gateway API on Customer Portal &amp; Invoices
                </label>

                <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gwForm.sandbox}
                    onChange={(e) =>
                      setGwForm({ ...gwForm, sandbox: e.target.checked })
                    }
                    className="rounded border-slate-300"
                  />
                  Sandbox / Test Mode
                </label>

                <label className="inline-flex items-center gap-2 text-emerald-800 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gwForm.autoReconnectOnGatewayPay}
                    onChange={(e) =>
                      setGwForm({
                        ...gwForm,
                        autoReconnectOnGatewayPay: e.target.checked,
                      })
                    }
                    className="rounded border-slate-300"
                  />
                  Auto-reconnect MikroTik PPPoE on verified payment
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="font-medium text-slate-600">Gateway Provider</span>
                  <select
                    value={gwForm.provider}
                    onChange={(e) =>
                      setGwForm({
                        ...gwForm,
                        provider: e.target.value as PaymentGatewayProvider,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                  >
                    <option value="none">None (Manual TrxID Only)</option>
                    <option value="bkash_tokenized">bKash Tokenized Checkout API</option>
                    <option value="sslcommerz">SSLCommerz Payment Gateway</option>
                    <option value="uddoktapay">UddoktaPay API</option>
                    <option value="aamarpay">aamarPay Payment Gateway</option>
                    <option value="custom_api">Custom Payment Gateway REST API</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-slate-600">
                    {gwForm.provider === 'uddoktapay' || gwForm.provider === 'custom_api'
                      ? 'Gateway Base URL *'
                      : 'Custom Base URL (Optional override)'}
                  </span>
                  <input
                    type="url"
                    value={gwForm.baseUrl}
                    onChange={(e) => setGwForm({ ...gwForm, baseUrl: e.target.value })}
                    placeholder={
                      gwForm.provider === 'uddoktapay'
                        ? 'https://pay.yourdomain.com'
                        : gwForm.provider === 'custom_api'
                          ? 'https://pay.example.com/api'
                          : 'Leave blank for default Sandbox/Live endpoint'
                    }
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                  />
                </label>

                {(gwForm.provider === 'bkash_tokenized' ||
                  gwForm.provider === 'sslcommerz' ||
                  gwForm.provider === 'aamarpay') && (
                  <>
                    <label className="space-y-1">
                      <span className="font-medium text-slate-600">
                        {gwForm.provider === 'bkash_tokenized'
                          ? 'App Key *'
                          : 'Store ID *'}
                      </span>
                      <input
                        type="text"
                        value={gwForm.storeId}
                        onChange={(e) =>
                          setGwForm({ ...gwForm, storeId: e.target.value })
                        }
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium text-slate-600">
                        {gwForm.provider === 'bkash_tokenized'
                          ? 'App Secret'
                          : gwForm.provider === 'aamarpay'
                            ? 'Signature Key'
                            : 'Store Password'}
                      </span>
                      <input
                        type="password"
                        value={gwForm.storePassword}
                        onChange={(e) =>
                          setGwForm({ ...gwForm, storePassword: e.target.value })
                        }
                        placeholder={
                          gatewayCfg?.storePasswordSet
                            ? 'Stored securely (leave blank to keep)'
                            : 'Enter secret / password'
                        }
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                  </>
                )}

                {gwForm.provider === 'bkash_tokenized' && (
                  <>
                    <label className="space-y-1">
                      <span className="font-medium text-slate-600">bKash API Username *</span>
                      <input
                        type="text"
                        value={gwForm.username}
                        onChange={(e) =>
                          setGwForm({ ...gwForm, username: e.target.value })
                        }
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium text-slate-600">bKash API Password</span>
                      <input
                        type="password"
                        value={gwForm.password}
                        onChange={(e) =>
                          setGwForm({ ...gwForm, password: e.target.value })
                        }
                        placeholder={
                          gatewayCfg?.passwordSet
                            ? 'Stored securely (leave blank to keep)'
                            : 'Enter API password'
                        }
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                      />
                    </label>
                  </>
                )}

                {(gwForm.provider === 'uddoktapay' ||
                  gwForm.provider === 'custom_api') && (
                  <label className="space-y-1">
                    <span className="font-medium text-slate-600">
                      {gwForm.provider === 'uddoktapay'
                        ? 'UddoktaPay API Key (RT-UDDOKTAPAY-API-KEY)'
                        : 'Bearer API Key'}
                    </span>
                    <input
                      type="password"
                      value={gwForm.apiKey}
                      onChange={(e) => setGwForm({ ...gwForm, apiKey: e.target.value })}
                      placeholder={
                        gatewayCfg?.apiKeySet
                          ? 'Stored securely (leave blank to keep)'
                          : 'Enter API key'
                      }
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                    />
                  </label>
                )}

                <label className="space-y-1">
                  <span className="font-medium text-slate-600">
                    IPN / Webhook Verification Secret (Optional)
                  </span>
                  <input
                    type="password"
                    value={gwForm.webhookSecret}
                    onChange={(e) =>
                      setGwForm({ ...gwForm, webhookSecret: e.target.value })
                    }
                    placeholder={
                      gatewayCfg?.webhookSecretSet
                        ? 'Stored securely (leave blank to keep)'
                        : 'Expected x-webhook-secret / Bearer header'
                    }
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-slate-600">Currency</span>
                  <input
                    type="text"
                    value={gwForm.currency}
                    onChange={(e) => setGwForm({ ...gwForm, currency: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono uppercase"
                  />
                </label>
              </div>
            </form>

            {/* Quick Checkout Link Generator */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-slate-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Generate Checkout Payment Link
                </h3>
              </div>
              <p className="text-xs text-slate-500">
                Create an instant online payment link for any subscriber and copy or send it via WhatsApp.
              </p>

              <div className="space-y-3 text-xs">
                <label className="block space-y-1">
                  <span className="font-medium text-slate-600">Subscriber / PPPoE Username</span>
                  <input
                    type="text"
                    list="gw-sub-usernames"
                    value={gwCheckoutUsername}
                    onChange={(e) => {
                      const val = e.target.value;
                      setGwCheckoutUsername(val);
                      const hit = subscribers.find(
                        (s) => s.username.toLowerCase() === val.trim().toLowerCase()
                      );
                      if (hit) {
                        const suggested =
                          hit.dueAmount > 0
                            ? hit.dueAmount
                            : Math.max(0, hit.monthlyFee - hit.discount);
                        setGwCheckoutAmount(String(suggested));
                      }
                    }}
                    placeholder="Type username or phone..."
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                  />
                  <datalist id="gw-sub-usernames">
                    {subscribers.slice(0, 200).map((s) => (
                      <option key={s.id} value={s.username}>
                        {s.name} ({s.phoneNumber})
                      </option>
                    ))}
                  </datalist>
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-slate-600">Amount (BDT)</span>
                  <input
                    type="number"
                    min={1}
                    value={gwCheckoutAmount}
                    onChange={(e) => setGwCheckoutAmount(e.target.value)}
                    placeholder="e.g. 800"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-semibold"
                  />
                </label>

                <button
                  type="button"
                  disabled={
                    !gatewayCfg?.enabled ||
                    !gwCheckoutUsername.trim() ||
                    busyAction === 'create_paylink'
                  }
                  onClick={() =>
                    void handleCreateCheckoutLink({
                      username: gwCheckoutUsername.trim(),
                      ...(Number(gwCheckoutAmount) > 0
                        ? { amount: Number(gwCheckoutAmount) }
                        : {}),
                    })
                  }
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                >
                  <Globe className="h-3.5 w-3.5" />
                  {busyAction === 'create_paylink'
                    ? 'Creating Session...'
                    : 'Create Payment Link'}
                </button>

                    {generatedPayUrl && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 space-y-1.5">
                        <div className="text-[11px] font-medium text-emerald-900">
                          Latest Checkout Link (copied):
                        </div>
                        <div className="break-all font-mono text-[10px] text-emerald-800">
                          {generatedPayUrl}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (navigator.clipboard?.writeText) {
                                void navigator.clipboard.writeText(generatedPayUrl);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2 py-1 text-[11px] font-medium text-emerald-800 cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                            Copy
                          </button>
                          <a
                            href={generatedPayUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2 py-1 text-[11px] font-medium text-emerald-800"
                          >
                            <ExternalLink className="h-3 w-3" />
                            Open
                          </a>
                          {gwCheckoutUsername.trim() && (
                            <button
                              type="button"
                              disabled={busyAction === 'send_checkout_msg'}
                              onClick={() =>
                                void handleSendCheckoutUrlViaMessage(
                                  gwCheckoutUsername,
                                  generatedPayUrl
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-sky-300 bg-white px-2 py-1 text-[11px] font-medium text-sky-800 cursor-pointer disabled:opacity-50"
                            >
                              <Send className="h-3 w-3" />
                              Send ({reminderChannel.toUpperCase()})
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {tenantUid && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-[11px]">
                        <div className="font-semibold text-slate-800">
                          Gateway IPN &amp; Callback URLs
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">IPN / Server Webhook URL</div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <span className="truncate font-mono text-[10px] text-slate-700">
                              {`${window.location.origin}/api/webhook/payment-gateway/${tenantUid}/ipn`}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const url = `${window.location.origin}/api/webhook/payment-gateway/${tenantUid}/ipn`;
                                if (navigator.clipboard?.writeText) {
                                  void navigator.clipboard.writeText(url);
                                }
                                setNotice('Copied IPN Webhook URL');
                              }}
                              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
                            >
                              Copy
                            </button>
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500">Return Callback URL</div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <span className="truncate font-mono text-[10px] text-slate-700">
                              {`${window.location.origin}/api/webhook/payment-gateway/${tenantUid}/callback`}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                const url = `${window.location.origin}/api/webhook/payment-gateway/${tenantUid}/callback`;
                                if (navigator.clipboard?.writeText) {
                                  void navigator.clipboard.writeText(url);
                                }
                                setNotice('Copied Callback URL');
                              }}
                              className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
                            >
                              Copy
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

          {/* Gateway Checkout Sessions History */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Payment Gateway Checkout Sessions ({gwSessions.length})
              </h3>
              <button
                type="button"
                onClick={() => void loadAllBillingData()}
                className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Session / Invoice</th>
                  <th className="px-4 py-2.5">Subscriber</th>
                  <th className="px-4 py-2.5">Provider</th>
                  <th className="px-4 py-2.5">Amount</th>
                  <th className="px-4 py-2.5">Status / TrxID</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gwSessions.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      No payment gateway checkout sessions yet.
                    </td>
                  </tr>
                ) : (
                  gwSessions.map((sess) => (
                    <tr key={sess.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <div className="font-mono font-semibold text-slate-900">
                          {sess.id}
                        </div>
                        {sess.invoiceNo && (
                          <div className="text-[11px] text-slate-500 font-mono">
                            Invoice: {sess.invoiceNo}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">
                          {sess.customerName}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {sess.username} {sess.customerPhone ? `· ${sess.customerPhone}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-700 uppercase">
                        {sess.provider}
                      </td>
                      <td className="px-4 py-2.5 font-semibold tabular-nums">
                        {formatBdt(sess.amount)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase ${
                            sess.status === 'paid'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : sess.status === 'failed' || sess.status === 'cancelled'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-amber-50 text-amber-800 border border-amber-200'
                          }`}
                        >
                          {sess.status}
                        </span>
                        {sess.trxId && (
                          <div className="text-[11px] text-emerald-700 font-mono mt-0.5">
                            TrxID: {sess.trxId}
                          </div>
                        )}
                        {sess.errorMessage && (
                          <div className="text-[10px] text-rose-600 mt-0.5">
                            {sess.errorMessage}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {sess.checkoutUrl && sess.status !== 'paid' && (
                            <button
                              type="button"
                              onClick={() => {
                                if (navigator.clipboard?.writeText) {
                                  void navigator.clipboard.writeText(sess.checkoutUrl!);
                                  setNotice(`Copied checkout link for ${sess.username}`);
                                }
                              }}
                              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              Copy URL
                            </button>
                          )}
                          {sess.status !== 'paid' && (
                            <button
                              type="button"
                              disabled={busyAction === `verify_gw_${sess.id}`}
                              onClick={() => void handleVerifyGatewaySession(sess.id)}
                              className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                            >
                              {busyAction === `verify_gw_${sess.id}`
                                ? 'Checking...'
                                : 'Verify Status'}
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
                      <span className="font-semibold">
                        {w.wholesaleMode === 'package_price'
                          ? 'Pkg Wholesale'
                          : `${w.commissionPercent}%`}
                      </span>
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
                          setEditingWalletPolicy({
                            resellerUid: w.resellerUid,
                            resellerName: w.resellerName,
                            creditLimit: w.creditLimit,
                            commissionPercent: w.commissionPercent,
                            wholesaleMode: w.wholesaleMode,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        title="Edit reseller credit limit, commission %, and wholesale billing mode"
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                        Edit Policy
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

          {/* Field Collector Cash Handover & Commission Verification */}
          <div className="lg:col-span-3 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Collector Cash Handover &amp; Commission Verification
                </h2>
                <p className="text-xs text-slate-500">
                  Staff submit field cash collections; Admin verifies to post net cash income &amp; commission expense to the ledger.
                </p>
              </div>
              <span className="text-xs font-medium text-amber-700">
                Pending verification: {handovers.filter((h) => h.status === 'pending').length}
              </span>
            </div>

            <form
              onSubmit={handleSubmitHandover}
              className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end text-xs rounded-lg border border-slate-200 bg-slate-50/70 p-3"
            >
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Collector Name</span>
                <input
                  type="text"
                  value={handoverForm.collectorName}
                  onChange={(e) =>
                    setHandoverForm({ ...handoverForm, collectorName: e.target.value })
                  }
                  placeholder="e.g. Rahim"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Zone</span>
                <input
                  type="text"
                  value={handoverForm.zone}
                  onChange={(e) =>
                    setHandoverForm({ ...handoverForm, zone: e.target.value })
                  }
                  placeholder="All Zones"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Collected Cash (BDT) *</span>
                <input
                  type="number"
                  required
                  min={1}
                  value={handoverForm.collectedAmount}
                  onChange={(e) =>
                    setHandoverForm({ ...handoverForm, collectedAmount: e.target.value })
                  }
                  placeholder="5000"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Commission (%)</span>
                <input
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  value={handoverForm.commissionPercent}
                  onChange={(e) =>
                    setHandoverForm({ ...handoverForm, commissionPercent: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Date &amp; Note</span>
                <input
                  type="date"
                  value={handoverForm.collectedDate}
                  onChange={(e) =>
                    setHandoverForm({ ...handoverForm, collectedDate: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                />
              </label>
              <button
                type="submit"
                disabled={busyAction === 'submit_handover'}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {busyAction === 'submit_handover' ? 'Submitting...' : 'Submit Handover'}
              </button>
            </form>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Collector / Zone</th>
                    <th className="px-3 py-2 text-right">Collected</th>
                    <th className="px-3 py-2 text-right">Commission</th>
                    <th className="px-3 py-2 text-right">Net Handover</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {handovers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                        No collector cash handovers submitted yet.
                      </td>
                    </tr>
                  ) : (
                    handovers.map((h) => (
                      <tr key={h.id} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                          {h.collectedDate}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-900">{h.collectorName}</div>
                          <div className="text-[11px] text-slate-400">
                            {h.zone} · by {h.submittedBy}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800">
                          {formatBdt(h.collectedAmount)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                          {formatBdt(h.commissionAmount)} ({h.commissionPercent}%)
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-emerald-700">
                          {formatBdt(h.netHandoverAmount)}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                              h.status === 'verified'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-amber-50 text-amber-800 border border-amber-200'
                            }`}
                          >
                            {h.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">
                          {h.status === 'pending' ? (
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleVerifyHandover(h.id)}
                              className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                            >
                              {busyAction === `verify_handover_${h.id}`
                                ? 'Posting...'
                                : 'Verify & Post Ledger'}
                            </button>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              {h.verifiedBy ? `Verified (${h.verifiedBy})` : 'Posted'}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==========================================
          TAB 7: ANALYTICS & EXPIRY WATCHLIST
      ========================================== */}
      {subTab === 'analytics' && stats && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Monthly Recurring Revenue</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900">
                {formatBdt(analyticsSummary.totalMrr)}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Across {analyticsSummary.zoneStats.length} zone(s)
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Collection Rate (Month)</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-700">
                {analyticsSummary.totalMrr > 0
                  ? `${Math.min(
                      100,
                      Math.round((stats.collectedThisMonth / analyticsSummary.totalMrr) * 100)
                    )}%`
                  : '0%'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {formatBdt(stats.collectedThisMonth)} collected
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Churn / Inactive Risk</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-amber-700">
                {stats.expiredSubscribers + stats.suspendedSubscribers}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                {stats.expiredSubscribers} expired · {stats.suspendedSubscribers} suspended · {stats.leftSubscribers} left
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs font-medium text-slate-500">Expiring Within 7 Days</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums text-rose-700">
                {analyticsSummary.expiringSoon.length}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Active/Grace accounts due soon
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Zone Performance Breakdown */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-emerald-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Zone Collection &amp; Subscribers
                  </h3>
                </div>
                <span className="text-[11px] text-slate-500">
                  {getCurrentMonthBst()}
                </span>
              </div>
              {analyticsSummary.zoneStats.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  No zone data yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {analyticsSummary.zoneStats.map((z) => {
                    const pct =
                      z.mrr > 0
                        ? Math.min(100, Math.round((z.collectedThisMonth / z.mrr) * 100))
                        : 0;
                    return (
                      <div
                        key={z.zone}
                        className="rounded-lg border border-slate-100 bg-slate-50 p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <div className="font-semibold text-slate-900">
                            {z.zone}{' '}
                            <span className="font-normal text-slate-500">
                              ({z.active}/{z.total} active · {z.online} online)
                            </span>
                          </div>
                          <div className="font-mono text-[11px] text-slate-700">
                            MRR {formatBdt(z.mrr)}
                          </div>
                        </div>
                        <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                          <div
                            className="h-full bg-emerald-600 rounded-full transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span className="text-emerald-700 font-medium">
                            Collected: {formatBdt(z.collectedThisMonth)} ({pct}%)
                          </span>
                          <span className={z.due > 0 ? 'text-rose-600 font-medium' : ''}>
                            Due: {formatBdt(z.due)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Package Mix & Revenue Share */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-sky-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Package Mix &amp; Revenue Share
                  </h3>
                </div>
                <span className="text-[11px] text-slate-500">
                  {analyticsSummary.packageStats.length} active plans
                </span>
              </div>
              {analyticsSummary.packageStats.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">
                  No package data yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {analyticsSummary.packageStats.map((p) => (
                    <div key={p.name} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-800">
                          {p.name}{' '}
                          <span className="text-slate-400 font-normal">
                            ({p.count} users)
                          </span>
                        </span>
                        <span className="font-mono text-slate-700">
                          {formatBdt(p.mrr)} ({p.sharePercent}%)
                        </span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-sky-600 rounded-full"
                          style={{ width: `${Math.max(4, p.sharePercent)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Expiring Soon Watchlist */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <h3 className="text-xs font-semibold text-slate-900">
                  Expiring Next 7 Days &amp; Grace Watchlist ({analyticsSummary.expiringSoon.length})
                </h3>
              </div>
              {!isReseller && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRunPreExpiryFunnel()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                >
                  <Clock className="h-3.5 w-3.5" />
                  {busyAction === 'run_funnel' ? 'Sending...' : 'Send Expiry Reminders'}
                </button>
              )}
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2">Subscriber</th>
                  <th className="px-4 py-2">Zone / Package</th>
                  <th className="px-4 py-2">Expiry Date</th>
                  <th className="px-4 py-2">Due</th>
                  <th className="px-4 py-2 text-right">Quick Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {analyticsSummary.expiringSoon.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      No subscribers expiring in the next 7 days.
                    </td>
                  </tr>
                ) : (
                  analyticsSummary.expiringSoon.slice(0, 40).map(({ sub, daysLeft }) => (
                    <tr key={sub.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2">
                        <div className="font-semibold text-slate-900">{sub.name}</div>
                        <div className="text-[11px] font-mono text-slate-500">
                          {sub.username} · {sub.phoneNumber}
                        </div>
                      </td>
                      <td className="px-4 py-2">
                        <div className="text-slate-800">{sub.packageName}</div>
                        <div className="text-[11px] text-slate-400">{sub.zone}</div>
                      </td>
                      <td className="px-4 py-2 font-mono">
                        <span
                          className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                            daysLeft < 0
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : daysLeft === 0
                                ? 'bg-amber-100 text-amber-900 border border-amber-200'
                                : 'bg-sky-50 text-sky-800 border border-sky-200'
                          }`}
                        >
                          {sub.expiryDate} (
                          {daysLeft < 0
                            ? `${Math.abs(daysLeft)}d overdue`
                            : daysLeft === 0
                              ? 'Today'
                              : `in ${daysLeft}d`}
                          )
                        </span>
                      </td>
                      <td className="px-4 py-2 font-mono font-semibold text-rose-600">
                        {formatBdt(
                          sub.dueAmount > 0
                            ? sub.dueAmount
                            : Math.max(0, sub.monthlyFee - sub.discount)
                        )}
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleDiagnoseSubscriber(sub)}
                            className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 cursor-pointer"
                          >
                            Diagnose
                          </button>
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
                            className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                          >
                            Renew
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* POP Router & OLT Live NetWatch Monitor */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 text-sky-700" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    POP Router &amp; OLT Live NetWatch Monitor
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Checks MikroTik &amp; OLT reachability every 2 minutes and sends Telegram outage alerts without enabling customer outage mode.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busyAction === 'check_netwatch'}
                onClick={() => void handleCheckNetwatchNow()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${busyAction === 'check_netwatch' ? 'animate-spin' : ''}`}
                />
                {busyAction === 'check_netwatch' ? 'Probing...' : 'Probe POP/OLT Now'}
              </button>
            </div>
            {netwatchTargets.length === 0 ? (
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-4 text-center text-xs text-slate-400">
                No POP Router or OLT endpoints configured for NetWatch monitoring yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {netwatchTargets.map((t) => (
                  <div
                    key={t.id}
                    className={`rounded-lg border p-3 text-xs space-y-1 ${
                      t.status === 'online'
                        ? 'border-emerald-200 bg-emerald-50/40'
                        : t.status === 'offline'
                          ? 'border-rose-200 bg-rose-50/50'
                          : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 truncate">
                        {t.name}
                      </span>
                      <span
                        className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          t.status === 'online'
                            ? 'bg-emerald-100 text-emerald-800'
                            : t.status === 'offline'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {t.status}
                        {t.latencyMs !== undefined && t.status === 'online'
                          ? ` · ${t.latencyMs}ms`
                          : ''}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-600">
                      {t.host}:{t.port} · {t.kind.toUpperCase()} · {t.zone}
                    </div>
                    {t.lastError && t.status === 'offline' && (
                      <div className="text-[11px] text-rose-600 truncate">
                        {t.lastError}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* AI Churn Risk & Exit Review Win-Back Radar */}
          {retentionData && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-rose-600" />
                    <h3 className="text-xs font-semibold text-slate-900">
                      AI Churn Risk Radar ({retentionData.churnRisks.length})
                    </h3>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    High &amp; Medium risk active users
                  </span>
                </div>
                <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                  {retentionData.churnRisks.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400">
                      No high/medium churn risk subscribers detected right now.
                    </div>
                  ) : (
                    retentionData.churnRisks.slice(0, 25).map((item) => (
                      <div
                        key={item.subscriberId}
                        className="p-3.5 flex items-start justify-between gap-3 hover:bg-slate-50/70 text-xs"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900 truncate">
                              {item.name}
                            </span>
                            <span
                              className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                item.riskLevel === 'high'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {item.riskScore}% {item.riskLevel}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {item.username} · {item.zone} · {item.packageName}
                            {item.dueAmount > 0 ? ` · Due ${formatBdt(item.dueAmount)}` : ''}
                          </div>
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {item.reasons.map((r, idx) => (
                              <span
                                key={idx}
                                className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-700"
                              >
                                {r}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={busyAction !== null}
                            onClick={() =>
                              void handleSendRetentionWhatsapp({
                                key: item.subscriberId,
                                name: item.name,
                                username: item.username,
                                phoneNumber: item.phoneNumber,
                                mode: 'retention',
                              })
                            }
                            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer disabled:opacity-50"
                          >
                            <MessageSquare className="h-3 w-3" />
                            Check-in
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <PhoneCall className="h-4 w-4 text-sky-700" />
                    <h3 className="text-xs font-semibold text-slate-900">
                      Exit Review Summary &amp; Win-Back Desk
                    </h3>
                  </div>
                  <div className="text-[11px] text-slate-600 font-medium">
                    Avg Rating:{' '}
                    {retentionData.avgReviewScore !== null
                      ? `${retentionData.avgReviewScore}/5`
                      : 'N/A'}{' '}
                    · {retentionData.reconnectInterestedCount} Reconnect Leads
                  </div>
                </div>

                {retentionData.reasonBreakdown.length > 0 && (
                  <div className="p-4 border-b border-slate-100 space-y-2 bg-slate-50/50">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Top Leave Reasons ({retentionData.totalLeftReviewed} reviewed)
                    </div>
                    <div className="space-y-1.5">
                      {retentionData.reasonBreakdown.slice(0, 5).map((b) => (
                        <div key={b.reason} className="space-y-0.5 text-[11px]">
                          <div className="flex justify-between text-slate-700">
                            <span className="capitalize">{b.reason.replace(/_/g, ' ')}</span>
                            <span className="font-mono">
                              {b.count} ({b.percent}%)
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                            <div
                              className="h-full bg-sky-600 rounded-full"
                              style={{ width: `${Math.max(4, b.percent)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                  {retentionData.winbackCandidates.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400">
                      No exit-reviewed win-back candidates yet. Run Left Customer calls in Outbound Campaigns to gather feedback.
                    </div>
                  ) : (
                    retentionData.winbackCandidates.map((c) => (
                      <div
                        key={c.id}
                        className="p-3.5 flex items-start justify-between gap-3 text-xs hover:bg-slate-50/70"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900 truncate">
                              {c.name}
                            </span>
                            {c.reconnectInterest && (
                              <span
                                className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                  c.reconnectInterest === 'yes'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                Reconnect: {c.reconnectInterest}
                              </span>
                            )}
                            {c.reviewScore ? (
                              <span className="text-[11px] font-mono text-slate-600">
                                ★ {c.reviewScore}/5
                              </span>
                            ) : null}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {c.username || c.phoneNumber}
                            {c.zone ? ` · ${c.zone}` : ''}
                            {c.leftReason ? ` · ${c.leftReason}` : ''}
                          </div>
                          {c.reviewFeedback && (
                            <div className="text-[11px] text-slate-600 italic truncate">
                              &ldquo;{c.reviewFeedback}&rdquo;
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void handleSendRetentionWhatsapp({
                              key: c.id,
                              name: c.name,
                              username: c.username,
                              phoneNumber: c.phoneNumber,
                              mode: 'winback',
                            })
                          }
                          className="shrink-0 inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-700 cursor-pointer disabled:opacity-50"
                        >
                          <Send className="h-3 w-3" />
                          Win-Back WA
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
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
                  list="mk-profiles-datalist"
                  value={editingSub.mikrotikProfile || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, mikrotikProfile: e.target.value })
                  }
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
                <datalist id="mk-profiles-datalist">
                  {mikrotikProfiles.map((mp) => (
                    <option key={mp} value={mp} />
                  ))}
                </datalist>
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">Static IP (Remote Address)</span>
                <input
                  type="text"
                  value={editingSub.ipAddress || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, ipAddress: e.target.value })
                  }
                  placeholder="Optional static IP"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">MAC Lock (Caller-ID)</span>
                <input
                  type="text"
                  value={editingSub.macAddress || ''}
                  onChange={(e) =>
                    setEditingSub({ ...editingSub, macAddress: e.target.value })
                  }
                  placeholder="Optional MAC address"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              <label className="space-y-1">
                <span className="font-medium text-slate-600">ONU Serial</span>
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
              {mkRouters.length > 0 && (
                <label className="space-y-1">
                  <span className="font-medium text-slate-600">POP / MikroTik Router</span>
                  <select
                    value={editingSub.routerId || ''}
                    onChange={(e) =>
                      setEditingSub({
                        ...editingSub,
                        routerId: e.target.value || undefined,
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                  >
                    <option value="">Auto by Zone / Primary Router</option>
                    {mkRouters.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.zone})
                      </option>
                    ))}
                  </select>
                </label>
              )}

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
              <label className="space-y-1">
                <span className="font-medium text-slate-600">
                  Referred By (PPPoE Username)
                </span>
                <input
                  type="text"
                  value={editingSub.referredByUsername || ''}
                  onChange={(e) =>
                    setEditingSub({
                      ...editingSub,
                      referredByUsername: e.target.value,
                    })
                  }
                  placeholder="Optional referrer username"
                  className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                />
              </label>
              {editingSub.routerBrand && (
                <div className="space-y-1">
                  <span className="font-medium text-slate-600 block">
                    Detected Router Brand
                  </span>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-800">
                    {editingSub.routerBrand}
                  </div>
                </div>
              )}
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
      {/* ==========================================
          MODAL: MIKROTIK LIVE NOC (SECRETS, ACTIVE BANDWIDTH, PROFILES, LOGS)
      ========================================== */}
      {showMkSecretsModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-5xl rounded-2xl border border-slate-200 bg-white p-6 space-y-4 my-8">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Router className="h-4 w-4 text-sky-600" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    MikroTik Live NOC{mkHealth?.identity ? ` · ${mkHealth.identity}` : ''}
                  </h3>
                  <span className="rounded bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-mono text-emerald-800">
                    {mkActiveCount} Online / {mkSecrets.length} Secrets
                  </span>
                  {mkHealth && (
                    <span className="rounded bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-mono text-slate-700">
                      CPU {mkHealth.cpuLoad}% · RAM {Math.max(0, mkHealth.totalMemoryMb - mkHealth.freeMemoryMb)}/{mkHealth.totalMemoryMb}MB{mkHealth.uptime ? ` · Up ${mkHealth.uptime}` : ''}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Manage PPPoE secrets, live session bandwidth, PPP profiles &amp; IP pools, and RouterOS logs directly.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {mkRouters.length > 0 && (
                  <select
                    value={selectedMkRouterId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedMkRouterId(nextId);
                      setMkTrafficMap({});
                      if (mkModalTab === 'queues') {
                        void loadMikrotikQueues(nextId);
                      } else if (mkModalTab === 'logs') {
                        void loadMikrotikLogs(nextId);
                      } else if (mkModalTab !== 'routers') {
                        void loadMikrotikSecrets(nextId);
                      }
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
                    title="Select Target POP MikroTik Router"
                  >
                    <option value="primary">Primary Router (Default)</option>
                    {mkRouters.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.zone})
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={mkSecretsLoading || mkLogsLoading || mkQueuesLoading}
                  onClick={() => {
                    if (mkModalTab === 'queues') void loadMikrotikQueues();
                    else if (mkModalTab === 'logs') void loadMikrotikLogs();
                    else if (mkModalTab !== 'routers') void loadMikrotikSecrets();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      mkSecretsLoading || mkLogsLoading || mkQueuesLoading
                        ? 'animate-spin'
                        : ''
                    }`}
                  />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMkSecretsModal(false);
                    setEditingMkSecret(null);
                    setEditingMkProfile(null);
                    setEditingMkQueue(null);
                    setEditingMkRouter(null);
                  }}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* NOC Modal Sub-Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'secrets', label: `PPPoE Secrets (${mkSecrets.length})`, icon: Router },
                    { id: 'active', label: `Active & Bandwidth (${mkSecrets.filter((s) => s.online).length})`, icon: Gauge },
                    { id: 'profiles', label: `PPP Profiles (${mkProfilesDetail.length})`, icon: Layers },
                    { id: 'queues', label: `Simple Queues (${mkQueues.length})`, icon: Activity },
                    { id: 'routers', label: `POP Routers (${mkRouters.length})`, icon: Server },
                    { id: 'logs', label: 'Router Logs', icon: Terminal },
                  ] as const
                ).map((t) => {
                  const Icon = t.icon;
                  const active = mkModalTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setMkModalTab(t.id);
                        if (t.id === 'logs' && mkLogs.length === 0) {
                          void loadMikrotikLogs();
                        }
                        if (t.id === 'queues' && mkQueues.length === 0) {
                          void loadMikrotikQueues();
                        }
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                        active
                          ? 'bg-slate-900 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {mkModalTab === 'secrets' && (
                <button
                  type="button"
                  onClick={() =>
                    setEditingMkSecret({
                      isNew: true,
                      username: '',
                      password: '',
                      profile: mkProfilesDetail[0]?.name || mikrotikProfiles[0] || 'default',
                      remoteAddress: '',
                      callerId: '',
                      comment: '',
                      disabled: false,
                      syncToBilling: true,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New PPPoE Secret
                </button>
              )}

              {mkModalTab === 'profiles' && (
                <button
                  type="button"
                  onClick={() =>
                    setEditingMkProfile({
                      isNew: true,
                      name: '',
                      rateLimit: '10M/10M',
                      localAddress: '',
                      remoteAddress: mkHealth?.ipPools?.[0]?.name || '',
                      onlyOne: 'yes',
                      comment: '',
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New PPP Profile
                </button>
              )}

              {mkModalTab === 'queues' && (
                <button
                  type="button"
                  onClick={() =>
                    setEditingMkQueue({
                      isNew: true,
                      name: '',
                      target: '',
                      maxLimit: '10M/10M',
                      burstLimit: '',
                      disabled: false,
                      comment: '',
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Simple Queue
                </button>
              )}

              {mkModalTab === 'routers' && (
                <button
                  type="button"
                  onClick={() =>
                    setEditingMkRouter({
                      name: '',
                      zone: 'Zone 2',
                      host: '',
                      username: 'admin',
                      password: '',
                      enabled: true,
                      verifyTls: false,
                      notes: '',
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add POP Router
                </button>
              )}
            </div>

            {/* TAB 1: PPPOE SECRETS */}
            {mkModalTab === 'secrets' && (
              <>
                {editingMkSecret && (
                  <form
                    onSubmit={handleSaveMikrotikSecretDirect}
                    className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-900">
                        {editingMkSecret.isNew
                          ? 'Create New PPPoE Secret on MikroTik'
                          : `Edit PPPoE Secret: ${editingMkSecret.previousUsername}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingMkSecret(null)}
                        className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        Close Form
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">PPPoE Username *</span>
                        <input
                          type="text"
                          required
                          value={editingMkSecret.username}
                          onChange={(e) =>
                            setEditingMkSecret({
                              ...editingMkSecret,
                              username: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">
                          Password {editingMkSecret.isNew ? '*' : '(Leave blank to keep)'}
                        </span>
                        <input
                          type="text"
                          required={editingMkSecret.isNew}
                          value={editingMkSecret.password}
                          onChange={(e) =>
                            setEditingMkSecret({
                              ...editingMkSecret,
                              password: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">PPP Profile *</span>
                        <input
                          type="text"
                          list="mk-modal-profiles"
                          required
                          value={editingMkSecret.profile}
                          onChange={(e) =>
                            setEditingMkSecret({
                              ...editingMkSecret,
                              profile: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                        <datalist id="mk-modal-profiles">
                          {mkProfilesDetail.map((p) => (
                            <option key={p.name} value={p.name}>
                              {p.rateLimit || p.name}
                            </option>
                          ))}
                        </datalist>
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Static IP (Remote Address)</span>
                        <input
                          type="text"
                          value={editingMkSecret.remoteAddress}
                          onChange={(e) =>
                            setEditingMkSecret({
                              ...editingMkSecret,
                              remoteAddress: e.target.value,
                            })
                          }
                          placeholder="Dynamic if empty"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">MAC Lock (Caller-ID)</span>
                        <input
                          type="text"
                          value={editingMkSecret.callerId}
                          onChange={(e) =>
                            setEditingMkSecret({
                              ...editingMkSecret,
                              callerId: e.target.value,
                            })
                          }
                          placeholder="Blank = clear MAC lock"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Comment</span>
                        <input
                          type="text"
                          value={editingMkSecret.comment}
                          onChange={(e) =>
                            setEditingMkSecret({
                              ...editingMkSecret,
                              comment: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
                      <div className="flex flex-wrap items-center gap-4">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-rose-700 font-medium">
                          <input
                            type="checkbox"
                            checked={editingMkSecret.disabled}
                            onChange={(e) =>
                              setEditingMkSecret({
                                ...editingMkSecret,
                                disabled: e.target.checked,
                              })
                            }
                            className="rounded border-slate-300"
                          />
                          Disabled (Suspend PPPoE)
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                          <input
                            type="checkbox"
                            checked={editingMkSecret.syncToBilling}
                            onChange={(e) =>
                              setEditingMkSecret({
                                ...editingMkSecret,
                                syncToBilling: e.target.checked,
                              })
                            }
                            className="rounded border-slate-300"
                          />
                          Sync change with Billing Subscriber
                        </label>
                      </div>
                      <button
                        type="submit"
                        disabled={busyAction === 'save_mk_secret'}
                        className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        {busyAction === 'save_mk_secret' ? 'Pushing to RouterOS...' : 'Save to MikroTik'}
                      </button>
                    </div>
                  </form>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[220px] max-w-sm">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={mkSearch}
                      onChange={(e) => setMkSearch(e.target.value)}
                      placeholder="Filter secrets by username, profile, IP, MAC, comment..."
                      className="w-full rounded-lg border border-slate-200 pl-8 pr-3 py-1.5 text-xs"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busyAction === 'import_mk'}
                    onClick={() => void handleImportMikrotik()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Import / Sync to Billing
                  </button>
                </div>

                <div className="max-h-[420px] overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Username</th>
                        <th className="px-3 py-2">Profile</th>
                        <th className="px-3 py-2">IP / MAC</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Comment</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {mkSecretsLoading && mkSecrets.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                            Reading PPPoE secrets from MikroTik RouterOS...
                          </td>
                        </tr>
                      ) : (
                        mkSecrets
                          .filter((sec) => {
                            const q = mkSearch.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              sec.name.toLowerCase().includes(q) ||
                              sec.profile.toLowerCase().includes(q) ||
                              (sec.remoteAddress || '').toLowerCase().includes(q) ||
                              (sec.activeIp || '').toLowerCase().includes(q) ||
                              (sec.callerId || '').toLowerCase().includes(q) ||
                              (sec.comment || '').toLowerCase().includes(q)
                            );
                          })
                          .map((sec) => (
                            <tr key={sec.id || sec.name} className="hover:bg-slate-50/70">
                              <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`h-2 w-2 rounded-full ${
                                      sec.online ? 'bg-emerald-500' : 'bg-slate-300'
                                    }`}
                                  />
                                  {sec.name}
                                </div>
                                {sec.activeUptime && (
                                  <div className="text-[10px] font-normal text-emerald-700">
                                    Up: {sec.activeUptime}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-700">
                                {sec.profile}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                                <div>{sec.activeIp || sec.remoteAddress || 'Dynamic'}</div>
                                {(sec.activeCallerId || sec.callerId) && (
                                  <div className="text-[10px] text-slate-400">
                                    {sec.activeCallerId || sec.callerId}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                    sec.disabled
                                      ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  }`}
                                >
                                  {sec.disabled ? 'Disabled' : 'Enabled'}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-slate-500 max-w-[160px] truncate">
                                {sec.comment || '—'}
                              </td>
                              <td className="px-3 py-2 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() =>
                                      void handleQuickMikrotikAction(
                                        sec.name,
                                        sec.disabled ? 'enable' : 'disable'
                                      )
                                    }
                                    className={`rounded border px-1.5 py-1 text-[11px] font-medium cursor-pointer disabled:opacity-50 ${
                                      sec.disabled
                                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                        : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                    }`}
                                    title={sec.disabled ? 'Enable Secret' : 'Disable Secret'}
                                  >
                                    <Power className="h-3 w-3" />
                                  </button>
                                  {sec.online && (
                                    <button
                                      type="button"
                                      disabled={busyAction !== null}
                                      onClick={() =>
                                        void handleQuickMikrotikAction(sec.name, 'kick')
                                      }
                                      className="rounded border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-sky-700 hover:bg-sky-50 cursor-pointer disabled:opacity-50"
                                      title="Kick / Reconnect Active PPPoE Session"
                                    >
                                      <Zap className="h-3 w-3" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditingMkSecret({
                                        isNew: false,
                                        previousUsername: sec.name,
                                        username: sec.name,
                                        password: sec.password || '',
                                        profile: sec.profile || 'default',
                                        remoteAddress: sec.remoteAddress || '',
                                        callerId: sec.callerId || '',
                                        comment: sec.comment || '',
                                        disabled: Boolean(sec.disabled),
                                        syncToBilling: true,
                                      })
                                    }
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyAction === `del_mk_${sec.name}`}
                                    onClick={() => void handleDeleteMikrotikSecretDirect(sec.name)}
                                    className="rounded border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                                    title="Delete PPPoE Secret"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* TAB 2: ACTIVE SESSIONS & LIVE BANDWIDTH */}
            {mkModalTab === 'active' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative flex-1 min-w-[220px] max-w-sm">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={mkSearch}
                      onChange={(e) => setMkSearch(e.target.value)}
                      placeholder="Filter active sessions..."
                      className="w-full rounded-lg border border-slate-200 pl-8 pr-3 py-1.5 text-xs"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyAction === 'mk_sample_batch'}
                      onClick={() => void handleSampleVisibleSpeeds()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-900 hover:bg-sky-100 disabled:opacity-50 cursor-pointer"
                    >
                      <Gauge className="h-3.5 w-3.5" />
                      {busyAction === 'mk_sample_batch'
                        ? 'Sampling...'
                        : 'Sample Visible Speeds (Top 8)'}
                    </button>
                    <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={nocAutoPollSpeed}
                        onChange={(e) => setNocAutoPollSpeed(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      Auto-Poll 6s
                    </label>
                  </div>
                </div>
                <div className="max-h-[430px] overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">PPPoE User</th>
                        <th className="px-3 py-2">Profile</th>
                        <th className="px-3 py-2">Active IP / MAC</th>
                        <th className="px-3 py-2">Uptime</th>
                        <th className="px-3 py-2">Live Bandwidth</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {mkSecrets
                        .filter((s) => s.online)
                        .filter((s) => {
                          const q = mkSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            s.name.toLowerCase().includes(q) ||
                            s.profile.toLowerCase().includes(q) ||
                            (s.activeIp || '').toLowerCase().includes(q) ||
                            (s.activeCallerId || '').toLowerCase().includes(q)
                          );
                        })
                        .map((sec) => {
                          const sample = mkTrafficMap[sec.name];
                          return (
                            <tr key={sec.name} className="hover:bg-slate-50/70">
                              <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                                <div className="flex items-center gap-1.5">
                                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                                  {sec.name}
                                </div>
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-700">{sec.profile}</td>
                              <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                                <div>{sec.activeIp || '—'}</div>
                                {sec.activeCallerId && (
                                  <div className="text-[10px] text-slate-400">{sec.activeCallerId}</div>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono text-emerald-700">
                                {sec.activeUptime || '—'}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11px]">
                                {sample ? (
                                  <div className="space-y-0.5">
                                    <div className="text-emerald-700">
                                      DL: {formatBps(sample.txBitsPerSecond)}
                                    </div>
                                    <div className="text-sky-700">
                                      UL: {formatBps(sample.rxBitsPerSecond)}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-slate-400">Not sampled</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={busyAction === `mk_traffic_${sec.name}`}
                                    onClick={() => void handleMonitorMikrotikTraffic(sec.name)}
                                    className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 cursor-pointer disabled:opacity-50"
                                  >
                                    <Gauge className="h-3 w-3" />
                                    {busyAction === `mk_traffic_${sec.name}` ? '...' : 'Live Speed'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => void handleQuickMikrotikAction(sec.name, 'kick')}
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                                  >
                                    Kick
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() =>
                                      void handleQuickMikrotikAction(sec.name, 'clear_mac')
                                    }
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                                  >
                                    Clear MAC
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      {mkSecrets.filter((s) => s.online).length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                            No active PPPoE sessions reported right now.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 3: PPP PROFILES & IP POOLS */}
            {mkModalTab === 'profiles' && (
              <div className="space-y-3">
                {editingMkProfile && (
                  <form
                    onSubmit={handleSaveMikrotikProfileDirect}
                    className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-900">
                        {editingMkProfile.isNew
                          ? 'Create RouterOS PPP Profile'
                          : `Edit PPP Profile: ${editingMkProfile.previousName}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingMkProfile(null)}
                        className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        Close Form
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Profile Name *</span>
                        <input
                          type="text"
                          required
                          value={editingMkProfile.name}
                          onChange={(e) =>
                            setEditingMkProfile({ ...editingMkProfile, name: e.target.value })
                          }
                          placeholder="e.g. 20Mbps-Home"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Rate Limit (rx/tx)</span>
                        <input
                          type="text"
                          value={editingMkProfile.rateLimit}
                          onChange={(e) =>
                            setEditingMkProfile({
                              ...editingMkProfile,
                              rateLimit: e.target.value,
                            })
                          }
                          placeholder="e.g. 20M/20M"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Local Address (Gateway)</span>
                        <input
                          type="text"
                          value={editingMkProfile.localAddress}
                          onChange={(e) =>
                            setEditingMkProfile({
                              ...editingMkProfile,
                              localAddress: e.target.value,
                            })
                          }
                          placeholder="e.g. 10.10.0.1"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Remote Address / IP Pool</span>
                        <input
                          type="text"
                          list="mk-ip-pools-list"
                          value={editingMkProfile.remoteAddress}
                          onChange={(e) =>
                            setEditingMkProfile({
                              ...editingMkProfile,
                              remoteAddress: e.target.value,
                            })
                          }
                          placeholder="Pool name or subnet"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                        <datalist id="mk-ip-pools-list">
                          {(mkHealth?.ipPools || []).map((pool) => (
                            <option key={pool.name} value={pool.name}>
                              {pool.ranges}
                            </option>
                          ))}
                        </datalist>
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Only One Session</span>
                        <select
                          value={editingMkProfile.onlyOne}
                          onChange={(e) =>
                            setEditingMkProfile({
                              ...editingMkProfile,
                              onlyOne: e.target.value as 'yes' | 'no' | 'default',
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        >
                          <option value="yes">yes (Prevent duplicate login)</option>
                          <option value="no">no</option>
                          <option value="default">default</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Comment</span>
                        <input
                          type="text"
                          value={editingMkProfile.comment}
                          onChange={(e) =>
                            setEditingMkProfile({
                              ...editingMkProfile,
                              comment: e.target.value,
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        />
                      </label>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={busyAction === 'save_mk_profile'}
                        className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        {busyAction === 'save_mk_profile' ? 'Saving...' : 'Save PPP Profile'}
                      </button>
                    </div>
                  </form>
                )}

                {mkHealth?.ipPools && mkHealth.ipPools.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                    <span className="font-medium text-slate-700">Router IP Pools:</span>
                    {mkHealth.ipPools.map((pool) => (
                      <span
                        key={pool.name}
                        className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono"
                      >
                        {pool.name}: {pool.ranges}
                      </span>
                    ))}
                  </div>
                )}

                <div className="max-h-[400px] overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Profile Name</th>
                        <th className="px-3 py-2">Rate Limit</th>
                        <th className="px-3 py-2">Local / Remote Pool</th>
                        <th className="px-3 py-2">Only One</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {mkProfilesDetail.map((prof) => (
                        <tr key={prof.id || prof.name} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                            {prof.name}
                            {prof.comment && (
                              <div className="text-[10px] font-sans font-normal text-slate-400">
                                {prof.comment}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-emerald-700">
                            {prof.rateLimit || 'Unlimited'}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                            <div>Local: {prof.localAddress || '—'}</div>
                            <div>Pool: {prof.remoteAddress || '—'}</div>
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-600">
                            {prof.onlyOne || 'default'}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  const numMatch = (prof.rateLimit || prof.name).match(/\d+/);
                                  const mbps = numMatch ? Number(numMatch[0]) : 10;
                                  setShowMkSecretsModal(false);
                                  setSubTab('packages');
                                  setEditingPkg({
                                    name: prof.name,
                                    speedMbps: `${mbps > 0 ? mbps : 10} Mbps`,
                                    monthlyPrice: Math.max(500, (mbps > 0 ? mbps : 10) * 50),
                                    mikrotikProfile: prof.name,
                                    graceDays: settings?.defaultGraceDays ?? 3,
                                    vatPercent: 0,
                                  });
                                }}
                                className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                              >
                                + Billing Pkg
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingMkProfile({
                                    isNew: false,
                                    previousName: prof.name,
                                    name: prof.name,
                                    rateLimit: prof.rateLimit || '',
                                    localAddress: prof.localAddress || '',
                                    remoteAddress: prof.remoteAddress || '',
                                    onlyOne:
                                      prof.onlyOne === 'yes' || prof.onlyOne === 'no'
                                        ? prof.onlyOne
                                        : 'default',
                                    comment: prof.comment || '',
                                  })
                                }
                                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                              >
                                Edit
                              </button>
                              {prof.name !== 'default' && prof.name !== 'default-encryption' && (
                                <button
                                  type="button"
                                  disabled={busyAction === `del_mk_prof_${prof.name}`}
                                  onClick={() =>
                                    void handleDeleteMikrotikProfileDirect(prof.name)
                                  }
                                  className="rounded border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 4: SIMPLE QUEUES (STATIC IP / DEDICATED CIRCUITS) */}
            {mkModalTab === 'queues' && (
              <div className="space-y-3">
                {editingMkQueue && (
                  <form
                    onSubmit={handleSaveMikrotikQueueDirect}
                    className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-900">
                        {editingMkQueue.isNew
                          ? 'Create RouterOS Simple Queue'
                          : `Edit Simple Queue: ${editingMkQueue.previousName}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingMkQueue(null)}
                        className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        Close Form
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Queue Name *</span>
                        <input
                          type="text"
                          required
                          value={editingMkQueue.name}
                          onChange={(e) =>
                            setEditingMkQueue({ ...editingMkQueue, name: e.target.value })
                          }
                          placeholder="e.g. Corp-Office-50M"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Target IP / Subnet *</span>
                        <input
                          type="text"
                          required
                          value={editingMkQueue.target}
                          onChange={(e) =>
                            setEditingMkQueue({ ...editingMkQueue, target: e.target.value })
                          }
                          placeholder="10.10.20.5/32"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Max Limit (UL/DL) *</span>
                        <input
                          type="text"
                          required
                          value={editingMkQueue.maxLimit}
                          onChange={(e) =>
                            setEditingMkQueue({ ...editingMkQueue, maxLimit: e.target.value })
                          }
                          placeholder="20M/20M"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Burst Limit (Optional)</span>
                        <input
                          type="text"
                          value={editingMkQueue.burstLimit}
                          onChange={(e) =>
                            setEditingMkQueue({
                              ...editingMkQueue,
                              burstLimit: e.target.value,
                            })
                          }
                          placeholder="30M/30M"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="sm:col-span-2 space-y-1">
                        <span className="font-medium text-slate-700">Comment</span>
                        <input
                          type="text"
                          value={editingMkQueue.comment}
                          onChange={(e) =>
                            setEditingMkQueue({ ...editingMkQueue, comment: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer text-rose-700 font-medium">
                        <input
                          type="checkbox"
                          checked={editingMkQueue.disabled}
                          onChange={(e) =>
                            setEditingMkQueue({
                              ...editingMkQueue,
                              disabled: e.target.checked,
                            })
                          }
                          className="rounded border-slate-300"
                        />
                        Disabled Queue
                      </label>
                      <button
                        type="submit"
                        disabled={busyAction === 'save_mk_queue'}
                        className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        {busyAction === 'save_mk_queue' ? 'Saving...' : 'Save Queue to RouterOS'}
                      </button>
                    </div>
                  </form>
                )}

                <div className="max-h-[400px] overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Queue Name</th>
                        <th className="px-3 py-2">Target IP</th>
                        <th className="px-3 py-2">Max / Burst</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {mkQueuesLoading ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                            Reading Simple Queues from MikroTik...
                          </td>
                        </tr>
                      ) : mkQueues.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                            No static Simple Queues found on this router.
                          </td>
                        </tr>
                      ) : (
                        mkQueues.map((q) => (
                          <tr key={q.id || q.name} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              {q.name}
                              {q.comment && (
                                <div className="text-[10px] font-sans font-normal text-slate-400">
                                  {q.comment}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-700">{q.target}</td>
                            <td className="px-3 py-2 font-mono text-emerald-700">
                              <div>{q.maxLimit || 'Unlimited'}</div>
                              {q.burstLimit && (
                                <div className="text-[10px] text-slate-400">
                                  Burst: {q.burstLimit}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                  q.disabled
                                    ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                    : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                }`}
                              >
                                {q.disabled ? 'Disabled' : 'Active'}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingMkQueue({
                                      isNew: false,
                                      id: q.id,
                                      previousName: q.name,
                                      name: q.name,
                                      target: q.target,
                                      maxLimit: q.maxLimit,
                                      burstLimit: q.burstLimit || '',
                                      disabled: q.disabled,
                                      comment: q.comment || '',
                                    })
                                  }
                                  className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  disabled={busyAction === `del_mk_q_${q.id || q.name}`}
                                  onClick={() => void handleDeleteMikrotikQueueDirect(q.id || q.name)}
                                  className="rounded border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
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

            {/* TAB 5: MULTI-POP MIKROTIK ROUTERS */}
            {mkModalTab === 'routers' && (
              <div className="space-y-3">
                {editingMkRouter && (
                  <form
                    onSubmit={handleSaveMikrotikRouter}
                    className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-900">
                        {editingMkRouter.id ? `Edit POP Router: ${editingMkRouter.name}` : 'Add Zone / POP MikroTik Router'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditingMkRouter(null)}
                        className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        Close Form
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Router / POP Name *</span>
                        <input
                          type="text"
                          required
                          value={editingMkRouter.name}
                          onChange={(e) =>
                            setEditingMkRouter({ ...editingMkRouter, name: e.target.value })
                          }
                          placeholder="e.g. Mirpur-POP-CCR"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Assigned Zone *</span>
                        <input
                          type="text"
                          required
                          value={editingMkRouter.zone}
                          onChange={(e) =>
                            setEditingMkRouter({ ...editingMkRouter, zone: e.target.value })
                          }
                          placeholder="e.g. Mirpur"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Host / API URL *</span>
                        <input
                          type="text"
                          required
                          value={editingMkRouter.host}
                          onChange={(e) =>
                            setEditingMkRouter({ ...editingMkRouter, host: e.target.value })
                          }
                          placeholder="103.x.x.x:8728 or https://..."
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">API Username *</span>
                        <input
                          type="text"
                          required
                          value={editingMkRouter.username}
                          onChange={(e) =>
                            setEditingMkRouter({ ...editingMkRouter, username: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">
                          API Password {editingMkRouter.id ? '(Leave blank to keep)' : '*'}
                        </span>
                        <input
                          type="password"
                          required={!editingMkRouter.id}
                          value={editingMkRouter.password}
                          onChange={(e) =>
                            setEditingMkRouter({ ...editingMkRouter, password: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-medium text-slate-700">Notes</span>
                        <input
                          type="text"
                          value={editingMkRouter.notes}
                          onChange={(e) =>
                            setEditingMkRouter({ ...editingMkRouter, notes: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-4">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editingMkRouter.enabled}
                            onChange={(e) =>
                              setEditingMkRouter({
                                ...editingMkRouter,
                                enabled: e.target.checked,
                              })
                            }
                            className="rounded border-slate-300"
                          />
                          Enabled
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editingMkRouter.verifyTls}
                            onChange={(e) =>
                              setEditingMkRouter({
                                ...editingMkRouter,
                                verifyTls: e.target.checked,
                              })
                            }
                            className="rounded border-slate-300"
                          />
                          Verify TLS Cert
                        </label>
                      </div>
                      <button
                        type="submit"
                        disabled={busyAction === 'save_mk_router'}
                        className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                      >
                        {busyAction === 'save_mk_router' ? 'Saving...' : 'Save POP Router'}
                      </button>
                    </div>
                  </form>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-800">Live NetWatch:</span>
                    {netwatchTargets.length === 0 ? (
                      <span className="text-slate-400">No POP/OLT endpoints probed yet</span>
                    ) : (
                      netwatchTargets.map((t) => (
                        <span
                          key={t.id}
                          className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium ${
                            t.status === 'online'
                              ? 'bg-emerald-100 text-emerald-800'
                              : t.status === 'offline'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {t.name}: {t.status.toUpperCase()}
                          {t.latencyMs !== undefined && t.status === 'online'
                            ? ` (${t.latencyMs}ms)`
                            : ''}
                        </span>
                      ))
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busyAction === 'check_netwatch'}
                    onClick={() => void handleCheckNetwatchNow()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-50 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${busyAction === 'check_netwatch' ? 'animate-spin' : ''}`}
                    />
                    Check Now
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {mkRouters.length === 0 ? (
                    <div className="col-span-full rounded-xl border border-slate-200 p-8 text-center text-xs text-slate-400">
                      No additional POP routers configured. Subscribers currently use the primary MikroTik router from Configuration.
                    </div>
                  ) : (
                    mkRouters.map((r) => (
                      <div
                        key={r.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold text-slate-900">
                              {r.name}{' '}
                              <span className="ml-1 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">
                                {r.zone}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-600 mt-0.5">
                              {r.host} · user: {r.username}
                            </div>
                          </div>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                              r.enabled
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-slate-100 text-slate-500 border border-slate-200'
                            }`}
                          >
                            {r.enabled ? 'Enabled' : 'Disabled'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                          <button
                            type="button"
                            disabled={busyAction === `test_mk_router_${r.id}`}
                            onClick={() => void handleTestMikrotikRouterById(r.id)}
                            className="rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                          >
                            {busyAction === `test_mk_router_${r.id}` ? 'Testing...' : 'Test'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedMkRouterId(r.id);
                              setMkModalTab('secrets');
                              void loadMikrotikSecrets(r.id);
                            }}
                            className="rounded border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 cursor-pointer"
                          >
                            Manage Live
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingMkRouter({
                                id: r.id,
                                name: r.name,
                                zone: r.zone,
                                host: r.host,
                                username: r.username,
                                password: '',
                                enabled: r.enabled,
                                verifyTls: r.verifyTls,
                                notes: r.notes || '',
                              })
                            }
                            className="rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={busyAction === `del_mk_router_${r.id}`}
                            onClick={() => void handleDeleteMikrotikRouter(r.id)}
                            className="rounded border border-slate-200 bg-white p-1 text-rose-600 hover:bg-rose-50 cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* TAB 6: ROUTEROS LOGS */}
            {mkModalTab === 'logs' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs">
                    {(['pppoe', 'error', 'all'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setMkLogFilter(f)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                          mkLogFilter === f
                            ? 'bg-slate-900 text-white'
                            : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {f === 'pppoe' ? 'PPPoE / PPP' : f === 'error' ? 'Errors / Auth' : 'All Logs'}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={mkLogsLoading}
                    onClick={() => void loadMikrotikLogs()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RefreshCw className={`h-3 w-3 ${mkLogsLoading ? 'animate-spin' : ''}`} />
                    Reload Logs
                  </button>
                </div>

                <div className="max-h-[420px] overflow-y-auto rounded-xl border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] text-slate-200 space-y-1">
                  {mkLogsLoading ? (
                    <div className="py-8 text-center text-slate-400">
                      Reading RouterOS logs...
                    </div>
                  ) : (
                    mkLogs
                      .filter((log) => {
                        if (mkLogFilter === 'all') return true;
                        const text = `${log.topics} ${log.message}`.toLowerCase();
                        if (mkLogFilter === 'pppoe') {
                          return text.includes('ppp') || text.includes('l2tp');
                        }
                        return (
                          text.includes('error') ||
                          text.includes('warn') ||
                          text.includes('fail') ||
                          text.includes('critical')
                        );
                      })
                      .map((log) => (
                        <div key={log.id} className="flex items-start gap-2 border-b border-slate-800/60 pb-1">
                          <span className="text-slate-500 shrink-0">{log.time}</span>
                          <span className="text-sky-400 shrink-0">[{log.topics}]</span>
                          <span
                            className={
                              log.topics.includes('error') || log.message.toLowerCase().includes('fail')
                                ? 'text-rose-400'
                                : 'text-slate-100'
                            }
                          >
                            {log.message}
                          </span>
                        </div>
                      ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==========================================
          MODAL: LIVE OLT ONU & MIKROTIK FIBER DIAGNOSTICS
      ========================================== */}
      {diagTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 space-y-4 my-8">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Wifi className="h-4 w-4 text-sky-600" />
                  Live OLT &amp; MikroTik Fiber Diagnostics
                </h3>
                <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                  {diagTarget.name} · {diagTarget.username}
                  {diagTarget.onuSerial ? ` · ONU ${diagTarget.onuSerial}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDiagTarget(null);
                  setDiagResult(null);
                }}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {diagLoading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                Probing MikroTik RouterOS &amp; OLT ONU Optical Power...
              </div>
            ) : diagResult ? (
              <div className="space-y-4 text-xs">
                <div className="rounded-xl border border-sky-200 bg-sky-50 p-3.5 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-sky-800">
                    Diagnosis: {diagResult.diagnosisCode.replace(/_/g, ' ')}
                  </div>
                  <div className="text-xs font-medium text-slate-900">
                    {diagResult.diagnosisBn}
                  </div>
                  <div className="text-[11px] text-slate-600">{diagResult.diagnosisEn}</div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-slate-200 p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-slate-500">
                      MikroTik PPPoE Status
                    </div>
                    {diagResult.routerName && (
                      <div className="text-[11px] text-slate-500">
                        Router: <span className="font-mono">{diagResult.routerName}</span>
                      </div>
                    )}
                    <div className="font-semibold">
                      {diagResult.mikrotikChecked ? (
                        diagResult.pppoeOnline ? (
                          <span className="text-emerald-700">ONLINE (Active Session)</span>
                        ) : (
                          <span className="text-rose-700">
                            OFFLINE {diagResult.pppoeDisabled ? '(Secret Disabled)' : ''}
                          </span>
                        )
                      ) : (
                        <span className="text-slate-400">
                          Not checked{diagResult.mikrotikError ? ` (${diagResult.mikrotikError})` : ''}
                        </span>
                      )}
                    </div>
                    {diagResult.pppoeIp && (
                      <div className="font-mono text-[11px] text-slate-700">
                        IP: {diagResult.pppoeIp}
                      </div>
                    )}
                    {diagResult.pppoeUptime && (
                      <div className="font-mono text-[11px] text-slate-700">
                        Uptime: {diagResult.pppoeUptime}
                      </div>
                    )}
                    {diagResult.pppoeCallerId && (
                      <div className="font-mono text-[11px] text-slate-500">
                        MAC: {diagResult.pppoeCallerId}
                        {diagResult.routerBrand ? ` (${diagResult.routerBrand})` : ''}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200 p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase text-slate-500">
                      OLT Optical ONU Signal
                    </div>
                    <div className="font-semibold uppercase">
                      {diagResult.oltChecked ? (
                        <span
                          className={
                            diagResult.onuStatus === 'online'
                              ? 'text-emerald-700'
                              : diagResult.onuStatus === 'los'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }
                        >
                          {diagResult.onuStatus.replace('_', ' ')}
                        </span>
                      ) : (
                        <span className="text-slate-400">
                          Not configured{diagResult.oltError ? ` (${diagResult.oltError})` : ''}
                        </span>
                      )}
                    </div>
                    {typeof diagResult.rxPowerDbm === 'number' && (
                      <div className="font-mono text-[11px] text-slate-800">
                        RX Optical:{' '}
                        <span
                          className={`font-semibold ${
                            diagResult.rxPowerDbm < -27
                              ? 'text-rose-700'
                              : diagResult.rxPowerDbm < -24
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {diagResult.rxPowerDbm} dBm
                        </span>
                      </div>
                    )}
                    {typeof diagResult.txPowerDbm === 'number' && (
                      <div className="font-mono text-[11px] text-slate-700">
                        TX Power: {diagResult.txPowerDbm} dBm
                      </div>
                    )}
                    {diagResult.ponPort && (
                      <div className="font-mono text-[11px] text-slate-600">
                        PON: {diagResult.ponPort}
                        {diagResult.onuId ? ` / ONU ${diagResult.onuId}` : ''}
                        {typeof diagResult.distanceMeters === 'number'
                          ? ` · ${diagResult.distanceMeters}m`
                          : ''}
                      </div>
                    )}
                    {diagResult.lastDownCause && (
                      <div className="text-[11px] text-slate-500">
                        Last Down: {diagResult.lastDownCause}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
                  <button
                    type="button"
                    onClick={() => void handleDiagnoseSubscriber(diagTarget)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Re-Probe Now
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDiagTarget(null);
                      setDiagResult(null);
                    }}
                    className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <div className="py-6 text-center text-xs text-rose-600">
                Unable to run fiber diagnostic check. Verify MikroTik or OLT configuration.
              </div>
            )}
          </div>
        </div>
      )}

      {/* CSV Subscriber Importer Modal */}
      {showCsvModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleImportCsv}
            className="w-full max-w-2xl rounded-2xl bg-white p-5 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Bulk Import Subscribers from CSV (SmartISP / Generic ISP)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Supports SmartISP Client List exports (&ldquo;C.ID&rdquo;, &ldquo;Name&rdquo;, &ldquo;Mobile&rdquo;, &ldquo;Package&rdquo;, &ldquo;R.Days&rdquo;, &ldquo;IP&rdquo;, &ldquo;Mac Address&rdquo;) and standard ISP CSV sheets.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-medium text-slate-800 hover:bg-slate-100 cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  Choose .CSV File
                  <input
                    type="file"
                    accept=".csv,.txt,text/csv"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const reader = new FileReader();
                      reader.onload = () => {
                        setCsvText(String(reader.result || ''));
                      };
                      reader.readAsText(file);
                    }}
                  />
                </label>
                <span className="text-[11px] text-slate-500">
                  {csvText
                    ? `${Math.max(0, csvText.trim().split(/\r?\n/).length - 1)} data line(s) loaded`
                    : 'Or paste CSV text below (max 2,000 rows per batch)'}
                </span>
              </div>

              <textarea
                rows={7}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'Name,Username,Mobile,Package,Fee,Expiry,Zone,IP,MAC,Status\nKarim Mia,karim_10,01711000000,10Mbps,500,2026-05-10,Uttara,10.10.1.5,,active'}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] focus:bg-white focus:outline-none"
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-medium text-slate-700">Fallback Package</span>
                  <select
                    value={csvPkgId}
                    onChange={(e) => setCsvPkgId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                  >
                    <option value="">Auto-detect or first package</option>
                    {packages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({formatBdt(p.monthlyPrice)})
                      </option>
                    ))}
                  </select>
                </label>
                {!isReseller && mkRouters.length > 0 && (
                  <label className="space-y-1">
                    <span className="font-medium text-slate-700">Assign POP Router</span>
                    <select
                      value={csvRouterId}
                      onChange={(e) => setCsvRouterId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                    >
                      <option value="primary">Primary / Auto by Zone</option>
                      {mkRouters.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.zone})
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={csvUpdateExisting}
                    onChange={(e) => setCsvUpdateExisting(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Update existing matching usernames
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={csvCreatePackages}
                    onChange={(e) => setCsvCreatePackages(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Auto-create missing packages
                </label>
                {mikrotikEnabled && !isReseller && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={csvSyncMikrotik}
                      onChange={(e) => setCsvSyncMikrotik(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Push secrets to MikroTik (up to 50)
                  </label>
                )}
              </div>

              {csvResult && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-900 space-y-1">
                  <div className="font-semibold">
                    Import Summary ({csvResult.totalRows} row(s) processed)
                  </div>
                  <div>
                    Imported: <b>{csvResult.imported}</b> · Updated: <b>{csvResult.updated}</b> · Skipped:{' '}
                    <b>{csvResult.skipped}</b> · Packages Created: <b>{csvResult.packagesCreated}</b>
                    {csvResult.mikrotikSynced > 0
                      ? ` · MikroTik Synced: ${csvResult.mikrotikSynced}`
                      : ''}
                  </div>
                  {csvResult.errors.length > 0 && (
                    <div className="text-[11px] text-rose-700 pt-1">
                      {csvResult.errors.slice(0, 5).join(' | ')}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={busyAction === 'import_csv' || !csvText.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {busyAction === 'import_csv' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                {busyAction === 'import_csv' ? 'Importing...' : 'Run CSV Import'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reseller Policy Modal */}
      {editingWalletPolicy && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSaveWalletPolicy}
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Edit Reseller Policy · {editingWalletPolicy.resellerName}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Configure wholesale deduction mode, commission rate, and overdraft credit limit.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingWalletPolicy(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Wholesale Billing Mode</span>
                <select
                  value={editingWalletPolicy.wholesaleMode}
                  onChange={(e) =>
                    setEditingWalletPolicy({
                      ...editingWalletPolicy,
                      wholesaleMode: e.target.value as 'percent' | 'package_price',
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                >
                  <option value="percent">Commission % Discount on Retail Fee</option>
                  <option value="package_price">Fixed Package Wholesale Price</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Commission (%)</span>
                <input
                  type="number"
                  min={0}
                  max={90}
                  step={1}
                  value={editingWalletPolicy.commissionPercent}
                  onChange={(e) =>
                    setEditingWalletPolicy({
                      ...editingWalletPolicy,
                      commissionPercent: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Credit Limit (BDT Overdraft)</span>
                <input
                  type="number"
                  min={0}
                  step={100}
                  value={editingWalletPolicy.creditLimit}
                  onChange={(e) =>
                    setEditingWalletPolicy({
                      ...editingWalletPolicy,
                      creditLimit: Number(e.target.value),
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setEditingWalletPolicy(null)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction?.startsWith('wcfg_')}
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {busyAction?.startsWith('wcfg_') ? 'Saving...' : 'Save Policy'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
