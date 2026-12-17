import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  MapPin,
  Phone,
  Receipt,
  RefreshCw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import type { BillingInvoice, CollectorPortalData } from '../../shared/types.ts';
import { formatBstDateTime } from '../../shared/dateTime.ts';

interface PublicCollectorPortalPageProps {
  uid: string;
  token: string;
}

export function PublicCollectorPortalPage({
  uid,
  token,
}: PublicCollectorPortalPageProps) {
  const [data, setData] = useState<CollectorPortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<'due' | 'collected' | 'expiring'>('due');
  const [search, setSearch] = useState('');

  const [collectTarget, setCollectTarget] = useState<BillingInvoice | null>(null);
  const [collectAmount, setCollectAmount] = useState('');
  const [collectMethod, setCollectMethod] = useState<'cash' | 'bkash' | 'nagad'>(
    'cash'
  );
  const [collectTrxId, setCollectTrxId] = useState('');
  const [collectNotes, setCollectNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadData = useCallback(
    async (silent = false) => {
      if (!token) {
        setError('Missing field collector authorization token in URL.');
        setLoading(false);
        return;
      }
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/public/collector/${encodeURIComponent(uid)}/data?token=${encodeURIComponent(token)}`,
          {
            headers: { 'x-collector-token': token },
            cache: 'no-store',
          }
        );
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || 'Unauthorized collector portal link.');
        }
        setData(body as CollectorPortalData);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed loading collector portal.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [uid, token]
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const openCollectModal = (inv: BillingInvoice) => {
    setCollectTarget(inv);
    setCollectAmount(String(inv.balanceDue || inv.totalAmount || 0));
    setCollectMethod('cash');
    setCollectTrxId('');
    setCollectNotes('');
    setError(null);
  };

  const handleConfirmCollect = async () => {
    if (!collectTarget) return;
    const amt = Math.round(Number(collectAmount) || 0);
    if (amt <= 0) {
      setError('Enter a valid collection amount greater than 0.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/collector/${encodeURIComponent(uid)}/collect`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-collector-token': token,
          },
          body: JSON.stringify({
            token,
            invoiceId: collectTarget.id,
            amount: amt,
            method: collectMethod,
            trxId: collectTrxId.trim() || undefined,
            notes: collectNotes.trim() || undefined,
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Failed recording payment collection.');
      }
      setData(body.portal as CollectorPortalData);
      const mkNote = body.mikrotikMessage ? ` · ${body.mikrotikMessage}` : '';
      setNotice(
        `Collected ৳${amt.toLocaleString()} (${collectMethod.toUpperCase()}) for ${collectTarget.customerName} (${body.collectedInvoiceNo})${mkNote}`
      );
      setCollectTarget(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed recording payment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const q = search.trim().toLowerCase();
  const filteredInvoices = useMemo(() => {
    if (!data) return [];
    if (!q) return data.invoices;
    return data.invoices.filter(
      (i) =>
        i.customerName.toLowerCase().includes(q) ||
        i.username.toLowerCase().includes(q) ||
        i.phoneNumber.toLowerCase().includes(q) ||
        i.invoiceNo.toLowerCase().includes(q) ||
        (i.zone || '').toLowerCase().includes(q)
    );
  }, [data, q]);

  const filteredCollected = useMemo(() => {
    if (!data) return [];
    if (!q) return data.recentCollections;
    return data.recentCollections.filter(
      (i) =>
        i.customerName.toLowerCase().includes(q) ||
        i.username.toLowerCase().includes(q) ||
        i.phoneNumber.toLowerCase().includes(q) ||
        i.invoiceNo.toLowerCase().includes(q)
    );
  }, [data, q]);

  const filteredExpiring = useMemo(() => {
    if (!data) return [];
    if (!q) return data.expiringSubscribers;
    return data.expiringSubscribers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.username.toLowerCase().includes(q) ||
        s.phoneNumber.toLowerCase().includes(q) ||
        (s.zone || '').toLowerCase().includes(q)
    );
  }, [data, q]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="flex items-center gap-3 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
          Loading Field Collector Sheet...
        </div>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-xl border border-rose-200 bg-white p-6 text-center shadow-sm">
          <Wallet className="h-8 w-8 text-rose-500 mx-auto mb-3" />
          <h1 className="text-base font-semibold text-slate-900 mb-1">
            Collector Link Invalid
          </h1>
          <p className="text-xs text-slate-600">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Banknote className="h-4 w-4 text-emerald-600 shrink-0" />
              <h1 className="text-sm font-semibold text-slate-900 truncate">
                {data?.businessName || 'ISP'} · Bill Collector
              </h1>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2 truncate">
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3 w-3" /> {data?.zone}
              </span>
              <span>· {data?.collectorName}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadData(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 pt-4 space-y-4">
        {notice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              {notice}
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-emerald-700 hover:text-emerald-900"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
            {error}
          </div>
        )}

        {/* Daily Cash Handover & Zone KPIs */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-emerald-200 bg-white p-3 shadow-xs">
            <div className="text-[11px] font-medium text-emerald-700">
              Today&apos;s Collection
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5 tabular-nums">
              ৳{(data?.todayCollectedAmount || 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500">
              {data?.todayCollectedCount || 0} receipt(s)
            </div>
          </div>
          <div className="rounded-xl border border-amber-200 bg-white p-3 shadow-xs">
            <div className="text-[11px] font-medium text-amber-700">
              Pending Due
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5 tabular-nums">
              ৳{(data?.totalDueAmount || 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-500">
              {data?.pendingInvoiceCount || 0} unpaid bill(s)
            </div>
          </div>
          <div className="rounded-xl border border-sky-200 bg-white p-3 shadow-xs">
            <div className="text-[11px] font-medium text-sky-700">
              Expiring Soon
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5 tabular-nums">
              {data?.expiringSubscribers.length || 0}
            </div>
            <div className="text-[11px] text-slate-500">Next 5 days</div>
          </div>
        </div>

        {/* Search & View Switcher */}
        <div className="space-y-2.5">
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search subscriber name, PPPoE username, phone, or invoice..."
              className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="flex rounded-xl border border-slate-200 bg-white p-1 gap-1">
            <button
              type="button"
              onClick={() => setTab('due')}
              className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                tab === 'due'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Due Bills ({filteredInvoices.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('collected')}
              className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                tab === 'collected'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Handover ({filteredCollected.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('expiring')}
              className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                tab === 'expiring'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Expiring ({filteredExpiring.length})
            </button>
          </div>
        </div>

        {/* Due Bills Tab */}
        {tab === 'due' && (
          <div className="space-y-2.5">
            {filteredInvoices.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                No unpaid invoices matching your search in this zone.
              </div>
            ) : (
              filteredInvoices.map((inv) => (
                <div
                  key={inv.id}
                  className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-xs space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold text-slate-900">
                          {inv.customerName}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono text-slate-600">
                          {inv.username}
                        </span>
                        {inv.status === 'partial' && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                            Partial
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {inv.invoiceNo} · {inv.packageName} · {inv.zone} · Due{' '}
                        {inv.dueDate}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-base font-bold text-rose-600 tabular-nums">
                        ৳{inv.balanceDue.toLocaleString()}
                      </div>
                      {inv.paidAmount > 0 && (
                        <div className="text-[10px] text-slate-500">
                          Paid ৳{inv.paidAmount} / ৳{inv.totalAmount}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
                    <div className="flex items-center gap-2">
                      {inv.phoneNumber && (
                        <a
                          href={`tel:${inv.phoneNumber}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Phone className="h-3.5 w-3.5 text-slate-500" />
                          {inv.phoneNumber}
                        </a>
                      )}
                      <a
                        href={`/api/public/collector/${encodeURIComponent(uid)}/invoices/${encodeURIComponent(inv.id)}/receipt.pdf?token=${encodeURIComponent(token)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Bill PDF
                      </a>
                    </div>
                    <button
                      type="button"
                      onClick={() => openCollectModal(inv)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <Banknote className="h-3.5 w-3.5" />
                      Collect Cash
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Today's Collected / Handover Tab */}
        {tab === 'collected' && (
          <div className="space-y-2.5">
            {filteredCollected.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                No bills collected today yet.
              </div>
            ) : (
              filteredCollected.map((inv) => (
                <div
                  key={inv.id}
                  className="rounded-xl border border-emerald-200 bg-white p-3.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {inv.customerName} ({inv.username})
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {inv.invoiceNo} · {(inv.paymentMethod || 'cash').toUpperCase()} ·{' '}
                      {inv.collectorName || 'Collector'}
                      {inv.paidAt ? ` · ${formatBstDateTime(inv.paidAt)}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-bold text-emerald-700 tabular-nums">
                      ৳{inv.paidAmount.toLocaleString()}
                    </span>
                    <a
                      href={`/api/public/collector/${encodeURIComponent(uid)}/invoices/${encodeURIComponent(inv.id)}/receipt.pdf?token=${encodeURIComponent(token)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      title="Download Paid Receipt PDF"
                    >
                      <Receipt className="h-3 w-3" />
                      Receipt
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Expiring Soon Subscribers Tab */}
        {tab === 'expiring' && (
          <div className="space-y-2.5">
            {filteredExpiring.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                No subscribers expiring within the next 5 days.
              </div>
            ) : (
              filteredExpiring.map((sub) => (
                <div
                  key={sub.id}
                  className="rounded-xl border border-slate-200 bg-white p-3.5 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                      <span className="text-xs font-semibold text-slate-900 truncate">
                        {sub.name} ({sub.username})
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {sub.packageName} · Fee ৳{sub.monthlyFee - sub.discount} · Exp:{' '}
                      <span className="font-medium text-amber-700">
                        {sub.expiryDate}
                      </span>
                      {sub.address ? ` · ${sub.address}` : ''}
                    </p>
                  </div>
                  {sub.phoneNumber && (
                    <a
                      href={`tel:${sub.phoneNumber}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 shrink-0"
                    >
                      <Phone className="h-3 w-3" />
                      Call
                    </a>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </main>

      {/* Cash / Mobile Banking Collection Modal */}
      {collectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Receive Payment · {collectTarget.invoiceNo}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {collectTarget.customerName} ({collectTarget.username}) · Due ৳
                  {collectTarget.balanceDue.toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCollectTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Amount Collected (BDT)
                </label>
                <input
                  type="number"
                  value={collectAmount}
                  onChange={(e) => setCollectAmount(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Collection Method
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['cash', 'bkash', 'nagad'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setCollectMethod(m)}
                      className={`rounded-lg border px-2.5 py-2 text-xs font-semibold uppercase ${
                        collectMethod === m
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              {collectMethod !== 'cash' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    TrxID (Optional)
                  </label>
                  <input
                    type="text"
                    value={collectTrxId}
                    onChange={(e) => setCollectTrxId(e.target.value)}
                    placeholder="e.g. CJM74X92Q"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] font-medium text-slate-700 mb-1">
                  Handover Note (Optional)
                </label>
                <input
                  type="text"
                  value={collectNotes}
                  onChange={(e) => setCollectNotes(e.target.value)}
                  placeholder="Received in hand at home/shop"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCollectTarget(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmCollect()}
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                Confirm Collection
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
