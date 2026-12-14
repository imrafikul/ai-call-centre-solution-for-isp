import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  MapPin,
  MessageSquare,
  Phone,
  Search,
  Send,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import type { PublicBookingPageData } from '../../shared/types.ts';

interface PublicBookingPageProps {
  uid: string;
}

export function PublicBookingPage({ uid }: PublicBookingPageProps) {
  const [data, setData] = useState<PublicBookingPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [coverageQuery, setCoverageQuery] = useState('');

  const [name, setName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [area, setArea] = useState('');
  const [address, setAddress] = useState('');
  const [packageName, setPackageName] = useState('');
  const [notes, setNotes] = useState('');
  const [chatOpen, setChatOpen] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<{
    ticketId: string;
    coveredArea: boolean;
    assignedTechnician?: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);

    fetch(`/api/public/booking/${encodeURIComponent(uid)}`, {
      cache: 'no-store',
    })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || 'Could not load booking page.');
        }
        return body as PublicBookingPageData;
      })
      .then((payload) => {
        if (!active) return;
        setData(payload);
        if (payload.ispPackages?.length > 0) {
          const first = payload.ispPackages[0];
          setPackageName(`${first.name} (${first.speedMbps})`);
        }
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(
          err instanceof Error ? err.message : 'Could not load booking page.'
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [uid]);

  const matchedAreas = useMemo(() => {
    const areas = data?.coverageAreas || [];
    const q = coverageQuery.trim().toLowerCase();
    if (!q) return areas;
    return areas.filter((a) => a.toLowerCase().includes(q));
  }, [coverageQuery, data?.coverageAreas]);

  const hasExactAreaMatch = useMemo(() => {
    const q = coverageQuery.trim().toLowerCase();
    if (!q || !data?.coverageAreas?.length) return null;
    return data.coverageAreas.some((a) => {
      const al = a.toLowerCase();
      return al.includes(q) || q.includes(al);
    });
  }, [coverageQuery, data?.coverageAreas]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch(`/api/public/booking/${encodeURIComponent(uid)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          phoneNumber: phoneNumber.trim(),
          area: area.trim() || coverageQuery.trim(),
          address: address.trim(),
          packageName: packageName.trim() || undefined,
          notes: notes.trim() || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || 'Failed submitting connection request.');
      }
      setSubmitted({
        ticketId: String(body.ticketId || ''),
        coveredArea: Boolean(body.coveredArea),
        assignedTechnician:
          typeof body.assignedTechnician === 'string'
            ? body.assignedTechnician
            : undefined,
      });
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Failed submitting connection request.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
          Loading connection booking &amp; coverage...
        </div>
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border border-red-200 bg-white p-6 text-center space-y-2">
          <h1 className="text-base font-semibold text-slate-900">
            Booking Page Unavailable
          </h1>
          <p className="text-xs text-red-700">
            {loadError || 'This connection booking link is invalid or expired.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 py-8 px-4 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6">
        {/* Header */}
        <header className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-semibold text-emerald-800">
              <Wifi className="h-3.5 w-3.5" />
              New Fiber Internet Connection &amp; Coverage Check
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {data.businessName}
            </h1>
            <p className="text-xs text-slate-500">
              এলাকা যাচাই করুন, পছন্দের প্যাকেজ বেছে নিন এবং মাত্র ১ মিনিটে নতুন সংযোগের আবেদন করুন।
            </p>
          </div>

          {(data.bkashMerchantNumber || data.nagadNumber) && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs space-y-1">
              <div className="font-semibold text-slate-800">
                Official Payment Numbers
              </div>
              {data.bkashMerchantNumber && (
                <div className="font-mono text-slate-700">
                  bKash: <span className="font-semibold">{data.bkashMerchantNumber}</span>
                </div>
              )}
              {data.nagadNumber && (
                <div className="font-mono text-slate-700">
                  Nagad: <span className="font-semibold">{data.nagadNumber}</span>
                </div>
              )}
            </div>
          )}
        </header>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {/* Left column: Coverage Check + Packages */}
          <div className="lg:col-span-5 space-y-6">
            {/* Coverage Checker */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3.5">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-emerald-700" />
                <h2 className="text-sm font-semibold text-slate-900">
                  Area Coverage Checker
                </h2>
              </div>

              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={coverageQuery}
                  onChange={(e) => {
                    setCoverageQuery(e.target.value);
                    if (!area) setArea(e.target.value);
                  }}
                  placeholder="Type your area / road (e.g. Badda, Gulshan)..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
                />
              </div>

              {hasExactAreaMatch === true && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span>
                    Good news! Fiber coverage is active in &ldquo;{coverageQuery.trim()}&rdquo;.
                  </span>
                </div>
              )}

              {hasExactAreaMatch === false && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  &ldquo;{coverageQuery.trim()}&rdquo; isn&apos;t listed yet — submit your address anyway and our field team will check nearest optical DP box availability.
                </div>
              )}

              {data.coverageAreas.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {matchedAreas.slice(0, 24).map((zone) => {
                    const selected =
                      area.trim().toLowerCase() === zone.trim().toLowerCase();
                    return (
                      <button
                        key={zone}
                        type="button"
                        onClick={() => {
                          setArea(zone);
                          setCoverageQuery(zone);
                        }}
                        className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                          selected
                            ? 'border-emerald-700 bg-emerald-700 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {zone}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  Enter your full area and street details in the form to request optical line check.
                </p>
              )}
            </section>

            {/* Packages */}
            {data.ispPackages.length > 0 && (
              <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                <h2 className="text-sm font-semibold text-slate-900">
                  Available Internet Packages ({data.ispPackages.length})
                </h2>
                <div className="space-y-2.5">
                  {data.ispPackages.map((pkg) => {
                    const label = `${pkg.name} (${pkg.speedMbps})`;
                    const isSelected = packageName === label;
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        onClick={() => setPackageName(label)}
                        className={`w-full text-left rounded-lg border p-3.5 transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-slate-50/60 hover:bg-slate-100 text-slate-900'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold">
                            {pkg.name} · {pkg.speedMbps}
                          </span>
                          <span
                            className={`font-mono text-sm font-bold ${
                              isSelected ? 'text-emerald-300' : 'text-emerald-700'
                            }`}
                          >
                            {pkg.monthlyPrice}/mo
                          </span>
                        </div>
                        {(pkg.setupFee || pkg.features) && (
                          <div
                            className={`mt-1 text-[11px] ${
                              isSelected ? 'text-slate-300' : 'text-slate-500'
                            }`}
                          >
                            {pkg.setupFee ? `Setup/OTC: ${pkg.setupFee}` : ''}
                            {pkg.setupFee && pkg.features ? ' · ' : ''}
                            {pkg.features || ''}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </div>

          {/* Right column: New Connection Booking Form */}
          <section className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6">
            {submitted ? (
              <div className="py-6 text-center space-y-4">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-slate-900">
                    আবেদন সফলভাবে জমা হয়েছে!
                  </h2>
                  <p className="text-xs text-slate-600">
                    আপনার নতুন সংযোগের লিড টিকেট তৈরি হয়েছে এবং আমাদের ফিল্ড টিমে পাঠানো হয়েছে।
                  </p>
                </div>

                <div className="mx-auto max-w-sm rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-left space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Ticket Reference:</span>
                    <span className="font-mono font-bold text-slate-900">
                      #{submitted.ticketId.slice(-6).toUpperCase()}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Coverage Status:</span>
                    <span
                      className={`font-semibold ${
                        submitted.coveredArea ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {submitted.coveredArea
                        ? 'Active Fiber Zone'
                        : 'Survey / Confirmation Pending'}
                    </span>
                  </div>
                  {submitted.assignedTechnician && (
                    <div className="flex justify-between">
                      <span className="text-slate-500">Zone Technician:</span>
                      <span className="font-semibold text-slate-900">
                        {submitted.assignedTechnician}
                      </span>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSubmitted(null);
                    setName('');
                    setPhoneNumber('');
                    setAddress('');
                    setNotes('');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Submit Another Request
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="border-b border-slate-100 pb-3">
                  <h2 className="text-base font-semibold text-slate-900">
                    Request New Connection
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Submit your contact details &amp; address — our local field team will contact you promptly.
                  </p>
                </div>

                {submitError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                    {submitError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Full Name (আপনার নাম) *
                    </label>
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Md. Rafikul Islam"
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Mobile Number (মোবাইল নম্বর) *
                    </label>
                    <div className="relative mt-1.5">
                      <Phone className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="tel"
                        required
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        placeholder="017XXXXXXXX"
                        className="w-full rounded-lg border border-slate-200 bg-white pl-8 pr-3.5 py-2 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Area / Zone (এলাকা) *
                    </label>
                    <input
                      type="text"
                      required
                      value={area}
                      onChange={(e) => setArea(e.target.value)}
                      placeholder="e.g. Uttar Badda"
                      className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      Selected Package
                    </label>
                    {data.ispPackages.length > 0 ? (
                      <select
                        value={packageName}
                        onChange={(e) => setPackageName(e.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                      >
                        <option value="">Choose later / Recommend best</option>
                        {data.ispPackages.map((pkg) => {
                          const label = `${pkg.name} (${pkg.speedMbps})`;
                          return (
                            <option key={pkg.id} value={label}>
                              {label} — {pkg.monthlyPrice}
                            </option>
                          );
                        })}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={packageName}
                        onChange={(e) => setPackageName(e.target.value)}
                        placeholder="e.g. 20 Mbps Home"
                        className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Full House / Road / Floor Address *
                  </label>
                  <input
                    type="text"
                    required
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="House #, Road #, Block, Floor / Google Maps Plus Code"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    Notes / Preferred Installation Time (Optional)
                  </label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Router needed, shifting from another ISP, or preferred call time..."
                    className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  Submit New Connection Request
                </button>
              </form>
            )}
          </section>
        </div>
      </div>

      {/* Floating Live AI Web Chat Widget */}
      <div className="fixed right-5 bottom-5 z-50 flex flex-col items-end gap-3">
        {chatOpen && (
          <div className="w-[360px] max-w-[calc(100vw-28px)] h-[500px] max-h-[calc(100vh-100px)] rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden">
            <iframe
              src={`/chat/${encodeURIComponent(uid)}?embed=1`}
              title="Live ISP Support Chat"
              className="h-full w-full border-0"
            />
          </div>
        )}
        <button
          type="button"
          onClick={() => setChatOpen((v) => !v)}
          className="inline-flex items-center gap-2 rounded-full bg-slate-900 px-4 py-3 text-xs font-semibold text-white shadow-lg hover:bg-slate-800 cursor-pointer"
        >
          {chatOpen ? (
            <>
              <X className="h-4 w-4" />
              Close Chat
            </>
          ) : (
            <>
              <MessageSquare className="h-4 w-4 text-emerald-400" />
              Live AI Support Chat
            </>
          )}
        </button>
      </div>
    </div>
  );
}
