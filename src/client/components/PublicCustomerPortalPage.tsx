import { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  Loader2,
  LogOut,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import type {
  CustomerPortalSelfDiagnosticResult,
  PaymentProvider,
  PublicPortalDashboardData,
} from '../../shared/types.ts';
import { formatBstDateTime } from '../../shared/dateTime.ts';

interface PublicCustomerPortalPageProps {
  uid: string;
}

const TOKEN_STORAGE_KEY_PREFIX = 'isp_customer_portal_token_';

export function PublicCustomerPortalPage({ uid }: PublicCustomerPortalPageProps) {
  const storageKey = `${TOKEN_STORAGE_KEY_PREFIX}${uid}`;

  const [queryInput, setQueryInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [portalToken, setPortalToken] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem(storageKey);
    } catch {
      return null;
    }
  });
  const [data, setData] = useState<PublicPortalDashboardData | null>(null);
  const [loadingSession, setLoadingSession] = useState<boolean>(() => {
    try {
      return Boolean(window.sessionStorage.getItem(storageKey));
    } catch {
      return false;
    }
  });
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'overview' | 'pay' | 'support'>(
    'overview'
  );

  // Payment TrxID submission form
  const [provider, setProvider] = useState<PaymentProvider>('bkash');
  const [trxId, setTrxId] = useState('');
  const [amount, setAmount] = useState('');
  const [submittingPay, setSubmittingPay] = useState(false);
  const [payingOnlineKey, setPayingOnlineKey] = useState<string | null>(null);
  const [downloadingPaymentId, setDownloadingPaymentId] = useState<
    string | null
  >(null);

  // Complaint / package change form
  const [ticketCategory, setTicketCategory] = useState<string>('slow_speed');
  const [ticketSummary, setTicketSummary] = useState('');
  const [submittingTicket, setSubmittingTicket] = useState(false);

  // Self-service line diagnostics & reconnect
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagResult, setDiagResult] =
    useState<CustomerPortalSelfDiagnosticResult | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  // Self-service line diagnostics & reconnect
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagResult, setDiagResult] =
    useState<CustomerPortalSelfDiagnosticResult | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const payStatus = sp.get('pay_status');
    const payMsg = sp.get('pay_msg');
    const trx = sp.get('trx');
    if (payStatus) {
      if (payStatus === 'paid') {
        setNotice(
          payMsg ||
            `Online payment verified${trx ? ` (TrxID: ${trx})` : ''}! Your bill and connection status are updated.`
        );
      } else {
        setError(payMsg || 'Online payment was not completed.');
        setActiveTab('pay');
      }
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const persistToken = (token: string | null) => {
    setPortalToken(token);
    try {
      if (token) {
        window.sessionStorage.setItem(storageKey, token);
      } else {
        window.sessionStorage.removeItem(storageKey);
      }
    } catch {
      // ignore storage quota errors
    }
  };

  useEffect(() => {
    if (!portalToken) {
      setLoadingSession(false);
      return;
    }
    let active = true;
    setLoadingSession(true);
    fetch(`/api/public/portal/${encodeURIComponent(uid)}/data`, {
      headers: { 'x-portal-token': portalToken },
      cache: 'no-store',
    })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Session expired.');
        return body as PublicPortalDashboardData;
      })
      .then((loaded) => {
        if (!active) return;
        setData(loaded);
        const parsedDue = Number(loaded.customer.dueAmount || 0);
        if (Number.isFinite(parsedDue) && parsedDue > 0 && !amount) {
          setAmount(String(parsedDue));
        }
      })
      .catch(() => {
        if (!active) return;
        persistToken(null);
        setData(null);
      })
      .finally(() => {
        if (active) setLoadingSession(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid]);

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = queryInput.trim();
    if (!clean) return;
    setLookingUp(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/lookup`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: clean }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          body.error || 'No matching subscriber found for this phone or ID.'
        );
      }
      const nextToken = String(body.portalToken || '');
      const loaded = body as PublicPortalDashboardData & { portalToken: string };
      persistToken(nextToken);
      setData(loaded);
      const parsedDue = Number(loaded.customer.dueAmount || 0);
      if (Number.isFinite(parsedDue) && parsedDue > 0) {
        setAmount(String(parsedDue));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Subscriber lookup failed.'
      );
    } finally {
      setLookingUp(false);
    }
  };

  const handleRefresh = async () => {
    if (!portalToken) return;
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/data`,
        {
          headers: { 'x-portal-token': portalToken },
          cache: 'no-store',
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Session expired.');
      setData(body as PublicPortalDashboardData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Refresh failed.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!portalToken || !trxId.trim()) return;
    setSubmittingPay(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/payment`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-portal-token': portalToken,
          },
          body: JSON.stringify({
            provider,
            trxId: trxId.trim(),
            ...(amount.trim() && Number(amount) > 0
              ? { amount: Number(amount) }
              : {}),
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Failed submitting payment TrxID.');
      }
      if (body.portal || body.portalData) {
        setData((body.portal || body.portalData) as PublicPortalDashboardData);
      } else {
        await handleRefresh();
      }
      setTrxId('');
      setNotice(
        body.message ||
          'TrxID submitted successfully. Our billing team/SMS matcher will verify and reconnect shortly.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed submitting TrxID.'
      );
    } finally {
      setSubmittingPay(false);
    }
  };

  const handlePayOnlineGateway = async (
    invoiceId?: string,
    customAmount?: number
  ) => {
    if (!portalToken) return;
    const key = invoiceId || 'custom';
    setPayingOnlineKey(key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/gateway-checkout`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-portal-token': portalToken,
          },
          body: JSON.stringify({
            ...(invoiceId ? { invoiceId } : {}),
            ...(customAmount && customAmount > 0 ? { amount: customAmount } : {}),
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.checkoutUrl) {
        throw new Error(
          body.error || 'Failed creating online payment checkout link.'
        );
      }
      window.location.href = String(body.checkoutUrl);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Online payment gateway checkout failed.'
      );
      setPayingOnlineKey(null);
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!portalToken || !ticketSummary.trim()) return;
    setSubmittingTicket(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/ticket`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-portal-token': portalToken,
          },
          body: JSON.stringify({
            category: ticketCategory,
            summary: ticketSummary.trim(),
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Failed submitting support request.');
      }
      if (body.portal || body.portalData) {
        setData((body.portal || body.portalData) as PublicPortalDashboardData);
      } else {
        await handleRefresh();
      }
      setTicketSummary('');
      setNotice(
        body.message ||
          'Request submitted and routed to your area technician.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed submitting request.'
      );
    } finally {
      setSubmittingTicket(false);
    }
  };

  const handleSelfDiagnose = async () => {
    if (!portalToken) return;
    setDiagLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/self-diagnose`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-portal-token': portalToken,
          },
          body: JSON.stringify({}),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Could not test line signal.');
      }
      setDiagResult(body as CustomerPortalSelfDiagnosticResult);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed running live line test.'
      );
    } finally {
      setDiagLoading(false);
    }
  };

  const handleSelfReconnect = async () => {
    if (!portalToken) return;
    setReconnecting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/self-reconnect`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-portal-token': portalToken,
          },
          body: JSON.stringify({}),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Could not reset stuck session.');
      }
      if (body.portal) {
        setData(body.portal as PublicPortalDashboardData);
      }
      setNotice(
        body.message ||
          'Session reset & MAC lock cleared. Please wait 15–30 seconds for your router to reconnect.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Self-reconnect failed.'
      );
    } finally {
      setReconnecting(false);
    }
  };

  const handleSelfDiagnose = async () => {
    if (!portalToken) return;
    setDiagLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/self-diagnose`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-portal-token': portalToken,
          },
          body: JSON.stringify({}),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Could not test line signal.');
      }
      setDiagResult(body as CustomerPortalSelfDiagnosticResult);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed running live line test.'
      );
    } finally {
      setDiagLoading(false);
    }
  };

  const handleSelfReconnect = async () => {
    if (!portalToken) return;
    setReconnecting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/self-reconnect`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-portal-token': portalToken,
          },
          body: JSON.stringify({}),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Could not reset stuck session.');
      }
      if (body.portal) {
        setData(body.portal as PublicPortalDashboardData);
      }
      setNotice(
        body.message ||
          'Session reset & MAC lock cleared. Please wait 15–30 seconds for your router to reconnect.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Self-reconnect failed.'
      );
    } finally {
      setReconnecting(false);
    }
  };

  const handleDownloadReceipt = async (paymentId: string, trxCode: string) => {
    if (!portalToken) return;
    setDownloadingPaymentId(paymentId);
    setError(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/payments/${encodeURIComponent(paymentId)}/receipt.pdf`,
        {
          headers: { 'x-portal-token': portalToken },
        }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Unable to generate receipt PDF.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `receipt-${trxCode || paymentId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed downloading PDF receipt.'
      );
    } finally {
      setDownloadingPaymentId(null);
    }
  };

  const handleDownloadInvoice = async (invoiceId: string, invoiceNo: string) => {
    if (!portalToken) return;
    setDownloadingPaymentId(invoiceId);
    setError(null);
    try {
      const res = await fetch(
        `/api/public/portal/${encodeURIComponent(uid)}/invoices/${encodeURIComponent(invoiceId)}/invoice.pdf`,
        {
          headers: { 'x-portal-token': portalToken },
        }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Unable to generate invoice PDF.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${invoiceNo || invoiceId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed downloading invoice PDF.'
      );
    } finally {
      setDownloadingPaymentId(null);
    }
  };

  const handleSignOutCustomer = () => {
    persistToken(null);
    setData(null);
    setNotice(null);
    setError(null);
  };

  if (loadingSession) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
          Loading customer portal...
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col justify-center px-4 py-10">
        <div className="mx-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-xs space-y-6">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700">
              <ShieldCheck className="h-4 w-4" />
              Customer Self-Service Portal
            </div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900">
              Check Your Internet Bill &amp; Line Status
            </h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              Enter your registered mobile number (e.g. 017...) or exact PPPoE username to view live connection status, pay bills via bKash/Nagad, download PDF receipts, or report an issue.
            </p>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleLookup} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Registered Mobile Number or PPPoE Username
              </label>
              <input
                type="text"
                required
                value={queryInput}
                onChange={(e) => setQueryInput(e.target.value)}
                placeholder="017XXXXXXXX or pppoe_username"
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none min-h-[44px]"
              />
            </div>

            <button
              type="submit"
              disabled={lookingUp || !queryInput.trim()}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer min-h-[46px]"
            >
              {lookingUp ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              View My Account
            </button>
          </form>

          <div className="border-t border-slate-100 pt-4 flex items-center justify-between text-xs text-slate-500">
            <a
              href={`/chat/${encodeURIComponent(uid)}`}
              className="inline-flex items-center gap-1.5 font-medium text-slate-700 hover:text-slate-900"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              Live Support Chat
            </a>
            <a
              href={`/book/${encodeURIComponent(uid)}`}
              className="inline-flex items-center gap-1.5 font-medium text-slate-700 hover:text-slate-900"
            >
              New Connection
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>
    );
  }

  const c = data.customer;
  const isOnline =
    c.onlineStatus === 'online' || c.onuStatus === 'online';
  const isOffline =
    c.onlineStatus === 'offline' ||
    c.onuStatus === 'offline' ||
    c.onuStatus === 'los' ||
    c.onuStatus === 'power_off';
  const onuReason =
    c.onuStatus && c.onuStatus !== 'unknown' && c.onuStatus !== 'online'
      ? c.onuStatus.replace('_', ' ').toUpperCase()
      : '';
  const dueNumber = Number(c.dueAmount || 0);
  const hasDue = Number.isFinite(dueNumber) && dueNumber > 0;
  const parsedOnuDbm =
    c.onuPower !== undefined && c.onuPower !== null
      ? Number.parseFloat(String(c.onuPower).replace(/[^\d.\-+]/g, ''))
      : Number.NaN;
  const isExpired = (c.status || '').toLowerCase() === 'expired';
  const weakOptical =
    Number.isFinite(parsedOnuDbm) && parsedOnuDbm <= -27;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-14">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-4xl px-4 py-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
              Customer Portal
            </div>
            <h1 className="text-lg font-bold text-slate-900">
              {data.businessName}
            </h1>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer min-h-[40px]"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
              />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleSignOutCustomer}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-red-50 hover:text-red-700 cursor-pointer min-h-[40px]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Switch Account
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-4 pt-6 space-y-6">
        {data.outageNotice?.enabled && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertCircle className="h-4 w-4 text-amber-700 shrink-0" />
              Service Notice
              {data.outageNotice.area ? ` — ${data.outageNotice.area}` : ''}
            </div>
            <p>{data.outageNotice.message}</p>
            {data.outageNotice.eta && (
              <p className="font-mono text-[11px] text-amber-800">
                Estimated restore: {data.outageNotice.eta}
              </p>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
            {notice}
          </div>
        )}

        {/* Subscriber Identity & Live Line Summary */}
        <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {c.name}
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono">
                <span>ID: {c.username}</span>
                {c.phoneNumber && (
                  <>
                    <span>·</span>
                    <span>{c.phoneNumber}</span>
                  </>
                )}
                {c.zone && (
                  <>
                    <span>·</span>
                    <span className="font-sans">{c.zone}</span>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                  isOnline
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : isOffline
                      ? 'border-red-200 bg-red-50 text-red-700'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                {isOnline ? (
                  <Wifi className="h-3.5 w-3.5" />
                ) : (
                  <WifiOff className="h-3.5 w-3.5" />
                )}
                {isOnline
                  ? 'ONU Online'
                  : isOffline
                    ? `Offline${onuReason ? ` (${onuReason})` : ''}`
                    : 'Status Tracked'}
              </span>

              <span
                className={`rounded-md border px-2.5 py-1 font-mono text-xs font-semibold uppercase ${
                  isExpired
                    ? 'border-red-200 bg-red-50 text-red-700'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-800'
                }`}
              >
                {c.status}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
            <div className="p-4">
              <div className="text-[11px] font-medium text-slate-500">
                Package
              </div>
              <div className="mt-1 text-sm font-semibold text-slate-900">
                {c.packageName || 'Standard Fiber'}
              </div>
              {c.billAmount ? (
                <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                  ৳{c.billAmount}/mo
                </div>
              ) : null}
            </div>

            <div className="p-4">
              <div className="text-[11px] font-medium text-slate-500">
                Current Due
              </div>
              <div
                className={`mt-1 font-mono text-lg font-bold tabular-nums ${
                  hasDue ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                ৳{Number.isFinite(dueNumber) ? dueNumber : 0}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {hasDue ? 'Payment pending' : 'No unpaid dues'}
              </div>
            </div>

            <div className="p-4">
              <div className="text-[11px] font-medium text-slate-500">
                Expiry Date
              </div>
              <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {c.expiredDate || '—'}
              </div>
              {typeof c.remainingDays === 'number' && (
                <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                  {c.remainingDays < 0
                    ? `Expired ${Math.abs(c.remainingDays)}d ago`
                    : `${c.remainingDays} days remaining`}
                </div>
              )}
            </div>

            <div className="p-4">
              <div className="text-[11px] font-medium text-slate-500">
                Fiber Optical Signal
              </div>
              <div
                className={`mt-1 font-mono text-sm font-semibold tabular-nums ${
                  weakOptical ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {Number.isFinite(parsedOnuDbm)
                  ? `${parsedOnuDbm} dBm`
                  : c.onuPower || '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {weakOptical
                  ? 'Weak signal — check patch cord'
                  : Number.isFinite(parsedOnuDbm)
                    ? 'Healthy optical level'
                    : 'Via billing panel'}
              </div>
            </div>
          </div>

          <div className="border-t border-slate-200 bg-slate-50/70 px-5 py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-slate-600">
              Experiencing slow speed or router disconnect? Run an instant live signal &amp; PPPoE check.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={diagLoading}
                onClick={() => void handleSelfDiagnose()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-200 bg-white px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-50 disabled:opacity-50 cursor-pointer min-h-[38px]"
              >
                {diagLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Activity className="h-3.5 w-3.5" />
                )}
                {diagLoading ? 'Testing Line...' : 'Test My Line Signal (Live)'}
              </button>

              {!isExpired &&
                (c.status || '').toLowerCase() === 'active' &&
                !hasDue &&
                c.username &&
                c.username !== '-' && (
                  <button
                    type="button"
                    disabled={reconnecting}
                    onClick={() => void handleSelfReconnect()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer min-h-[38px]"
                    title="Clear MAC lock and reset stuck PPPoE session on ISP router"
                  >
                    {reconnecting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Zap className="h-3.5 w-3.5 text-amber-300" />
                    )}
                    {reconnecting ? 'Resetting Session...' : 'Fix Stuck Connection'}
                  </button>
                )}
            </div>
          </div>

          {diagResult && (
            <div className="border-t border-slate-200 bg-white px-5 py-4 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  Live Line Diagnostic Result
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  <span
                    className={`rounded px-2 py-0.5 font-semibold ${
                      diagResult.pppoeOnline
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}
                  >
                    PPPoE: {diagResult.pppoeOnline ? `ONLINE (${diagResult.pppoeUptime || 'active'})` : 'OFFLINE'}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800">
                    ONU: {diagResult.onuStatus.toUpperCase()}
                    {diagResult.rxPowerDbm !== undefined ? ` · ${diagResult.rxPowerDbm} dBm` : ''}
                  </span>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-800 space-y-1">
                <p className="font-medium">{diagResult.diagnosisBn}</p>
                <p className="text-[11px] text-slate-500">{diagResult.diagnosisEn}</p>
              </div>
            </div>
          )}
        </section>

        {/* Action Navigation Tabs */}
        <div className="grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-white p-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`rounded-lg px-3 py-2.5 text-xs font-semibold transition-colors cursor-pointer min-h-[44px] ${
              activeTab === 'overview'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            Receipts &amp; Tickets
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pay')}
            className={`rounded-lg px-3 py-2.5 text-xs font-semibold transition-colors cursor-pointer min-h-[44px] ${
              activeTab === 'pay'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            Pay Bill / TrxID
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('support')}
            className={`rounded-lg px-3 py-2.5 text-xs font-semibold transition-colors cursor-pointer min-h-[44px] ${
              activeTab === 'support'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            Report / Package
          </button>
        </div>

        {/* Tab 1: Payment History + Tickets */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {Array.isArray(data.invoices) && data.invoices.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CreditCard className="h-4 w-4 text-slate-800" />
                    <h3 className="text-sm font-semibold text-slate-900">
                      Monthly Broadband Invoices ({data.invoices.length})
                    </h3>
                  </div>
                </div>
                <div className="divide-y divide-slate-100">
                  {data.invoices.map((inv) => {
                    const busyDl = downloadingPaymentId === inv.id;
                    return (
                      <div
                        key={inv.id}
                        className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-slate-900">
                              {inv.invoiceNo}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                              {inv.billingMonth}
                            </span>
                            <span className="font-mono font-semibold text-slate-900 tabular-nums">
                              ৳{Math.round(inv.totalAmount)}
                            </span>
                            {inv.balanceDue > 0 && (
                              <span className="font-mono font-semibold text-rose-600 tabular-nums">
                                Due ৳{Math.round(inv.balanceDue)}
                              </span>
                            )}
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                                inv.status === 'paid'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : inv.status === 'partial'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {inv.status}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {inv.packageName} · Due Date {inv.dueDate}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {data.paymentGateway?.enabled &&
                            (inv.status === 'unpaid' || inv.status === 'partial') && (
                              <button
                                type="button"
                                disabled={payingOnlineKey !== null}
                                onClick={() =>
                                  void handlePayOnlineGateway(inv.id, inv.balanceDue)
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer min-h-[40px]"
                              >
                                {payingOnlineKey === inv.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CreditCard className="h-3.5 w-3.5" />
                                )}
                                Pay Now
                              </button>
                            )}
                          <button
                            type="button"
                            disabled={busyDl}
                            onClick={() =>
                              void handleDownloadInvoice(inv.id, inv.invoiceNo)
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer min-h-[40px]"
                          >
                            {busyDl ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5 text-slate-700" />
                            )}
                            Invoice PDF
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-emerald-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Payment History &amp; PDF Money Receipts (
                    {data.payments.length})
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('pay')}
                  className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
                >
                  + Submit TrxID
                </button>
              </div>

              {data.payments.length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-slate-500">
                  No payment records logged yet. Submit your bKash/Nagad TrxID under &ldquo;Pay Bill / TrxID&rdquo;.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.payments.map((p) => {
                    const busyDl = downloadingPaymentId === p.id;
                    return (
                      <div
                        key={p.id}
                        className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-800">
                              {p.provider}
                            </span>
                            <span className="font-mono font-bold text-slate-900">
                              {p.trxId}
                            </span>
                            {p.amount ? (
                              <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                                ৳{p.amount}
                              </span>
                            ) : null}
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                                p.status === 'reconnected' ||
                                p.status === 'verified'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : p.status === 'rejected'
                                    ? 'bg-red-100 text-red-700'
                                    : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {p.status}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Submitted {formatBstDateTime(p.createdAt)} BST
                            {p.verifiedAt
                              ? ` · Verified ${formatBstDateTime(p.verifiedAt)} BST`
                              : ''}
                          </div>
                        </div>

                        {(p.status === 'verified' ||
                          p.status === 'reconnected') && (
                          <button
                            type="button"
                            disabled={busyDl}
                            onClick={() =>
                              void handleDownloadReceipt(p.id, p.trxId)
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer min-h-[40px]"
                          >
                            {busyDl ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5 text-emerald-700" />
                            )}
                            Receipt PDF
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-slate-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Support Tickets &amp; Requests ({data.tickets.length})
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('support')}
                  className="text-xs font-semibold text-slate-900 hover:underline cursor-pointer"
                >
                  + New Request
                </button>
              </div>

              {data.tickets.length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-slate-500">
                  No support tickets logged for this line.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.tickets.map((t) => {
                    const safePhoto =
                      t.resolutionPhotoDataUrl &&
                      /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(
                        t.resolutionPhotoDataUrl
                      )
                        ? t.resolutionPhotoDataUrl
                        : null;
                    return (
                      <div key={t.id} className="px-5 py-4 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold uppercase text-slate-900">
                              {t.category}
                            </span>
                            <span className="text-slate-300">·</span>
                            <span className="font-mono text-[11px] text-slate-500">
                              #{t.id.slice(-6).toUpperCase()}
                            </span>
                          </div>
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                              t.status === 'resolved'
                                ? 'bg-emerald-100 text-emerald-800'
                                : t.status === 'in_progress'
                                  ? 'bg-sky-100 text-sky-800'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {t.status || 'open'}
                          </span>
                        </div>
                        <p className="text-slate-700">{t.summary}</p>
                        {t.status !== 'resolved' && t.completionOtp && (
                          <div className="inline-flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-[11px] font-medium text-sky-900">
                            <span>Technician Completion OTP:</span>
                            <span className="font-mono text-sm font-bold tracking-wider text-slate-900">
                              {t.completionOtp}
                            </span>
                            <span className="text-[10px] text-sky-700">
                              (Share after technician fixes your line)
                            </span>
                          </div>
                        )}
                        {t.resolutionNote && (
                          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-emerald-900">
                            <span className="font-semibold">
                              Technician Note
                              {t.resolvedBy ? ` (${t.resolvedBy})` : ''}:{' '}
                            </span>
                            {t.resolutionNote}
                          </div>
                        )}
                        {safePhoto && (
                          <img
                            src={safePhoto}
                            alt="Repair confirmation"
                            className="max-h-44 rounded-lg border border-slate-200 object-contain"
                          />
                        )}
                        <div className="text-[11px] text-slate-400">
                          Created {formatBstDateTime(t.createdAt)} BST
                          {t.assignedTechnician
                            ? ` · Assigned: ${t.assignedTechnician}`
                            : ''}
                          {t.otpVerified ? ' · OTP Verified' : ''}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* Tab 2: Pay Bill / Submit TrxID */}
        {activeTab === 'pay' && (
          <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5">
            {data.paymentGateway?.enabled && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-emerald-900">
                      Instant Online Payment via {data.paymentGateway.label}
                    </div>
                    <p className="text-[11px] text-emerald-800 mt-0.5">
                      Pay directly online for instant automatic verification &amp; PPPoE reconnect.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={payingOnlineKey !== null}
                    onClick={() =>
                      void handlePayOnlineGateway(
                        undefined,
                        Number(amount) > 0
                          ? Number(amount)
                          : hasDue
                            ? dueNumber
                            : Number(c.billAmount || 0)
                      )
                    }
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer min-h-[42px]"
                  >
                    {payingOnlineKey === 'custom' ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CreditCard className="h-4 w-4" />
                    )}
                    Pay Now via {data.paymentGateway.label}
                    {Number(amount) > 0
                      ? ` (৳${Math.round(Number(amount))})`
                      : hasDue
                        ? ` (৳${dueNumber})`
                        : ''}
                  </button>
                </div>
              </div>
            )}

            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Pay Monthly Bill via bKash / Nagad
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Send your monthly bill using Send Money / Payment to any official number below, then submit the Transaction ID (TrxID) for verification &amp; instant PPPoE reconnect.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-500">
                  bKash Payment / Send Money
                </div>
                <div className="mt-1 font-mono text-base font-bold text-slate-900">
                  {data.bkashMerchantNumber || 'Contact ISP Office'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[11px] font-medium text-slate-500">
                  Nagad Number
                </div>
                <div className="mt-1 font-mono text-base font-bold text-slate-900">
                  {data.nagadNumber || 'Contact ISP Office'}
                </div>
              </div>
            </div>

            <form onSubmit={handleSubmitPayment} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Wallet Provider
                  </label>
                  <select
                    value={provider}
                    onChange={(e) =>
                      setProvider(e.target.value as PaymentProvider)
                    }
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none min-h-[44px]"
                  >
                    <option value="bkash">bKash</option>
                    <option value="nagad">Nagad</option>
                    <option value="rocket">Rocket</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Transaction ID (TrxID)
                  </label>
                  <input
                    type="text"
                    required
                    value={trxId}
                    onChange={(e) => setTrxId(e.target.value.toUpperCase())}
                    placeholder="e.g. BGH4X92K10"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 font-mono text-sm uppercase text-slate-900 focus:border-slate-900 focus:outline-none min-h-[44px]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Amount Paid (BDT)
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="e.g. 800"
                    className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none min-h-[44px]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submittingPay || !trxId.trim()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-5 py-3 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer min-h-[44px]"
              >
                {submittingPay ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                Submit Payment TrxID
              </button>
            </form>
          </section>
        )}

        {/* Tab 3: Complaint / Package Upgrade + Live Chat */}
        {activeTab === 'support' && (
          <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Report Internet Issue or Change Package
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Your request is tagged to your PPPoE ID ({c.username}) and sent directly to the area technician.
                </p>
              </div>
              <a
                href={`/chat/${encodeURIComponent(uid)}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 min-h-[40px]"
              >
                <MessageSquare className="h-3.5 w-3.5 text-emerald-700" />
                Open Live Chat
              </a>
            </div>

            {data.ispPackages.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-700">
                  Available Packages
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {data.ispPackages.map((pkg) => (
                    <button
                      key={pkg.id}
                      type="button"
                      onClick={() => {
                        setTicketCategory('package_change');
                        setTicketSummary(
                          `Requesting package change to ${pkg.name} (${pkg.speedMbps || ''} - ৳${pkg.monthlyPrice}/mo).`
                        );
                      }}
                      className="text-left rounded-lg border border-slate-200 bg-slate-50/70 p-3 hover:border-slate-900 transition-colors cursor-pointer"
                    >
                      <div className="text-xs font-semibold text-slate-900">
                        {pkg.name}
                      </div>
                      <div className="mt-0.5 font-mono text-xs text-emerald-700 font-bold tabular-nums">
                        {pkg.speedMbps ? `${pkg.speedMbps} · ` : ''}৳
                        {pkg.monthlyPrice}/mo
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form onSubmit={handleSubmitTicket} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Request Type
                </label>
                <select
                  value={ticketCategory}
                  onChange={(e) => setTicketCategory(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none min-h-[44px]"
                >
                  <option value="no_internet">
                    No Internet / Red LOS Light
                  </option>
                  <option value="slow_speed">
                    Slow Speed / High Ping / Buffering
                  </option>
                  <option value="package_change">
                    Package Upgrade / Downgrade Request
                  </option>
                  <option value="billing_dispute">
                    Billing / Expiry Correction
                  </option>
                  <option value="line_shift">
                    Home Shifting / Router Re-setup
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Details
                </label>
                <textarea
                  rows={4}
                  required
                  value={ticketSummary}
                  onChange={(e) => setTicketSummary(e.target.value)}
                  placeholder="Describe your issue (e.g., ONU LOS light blinking red since morning, or want to switch to 20 Mbps)..."
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submittingTicket || !ticketSummary.trim()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer min-h-[44px]"
              >
                {submittingTicket ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                Submit Support Request
              </button>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
