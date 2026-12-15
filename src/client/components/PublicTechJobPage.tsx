import { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Loader2,
  MapPin,
  Phone,
  Play,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import type {
  ComplaintRecord,
  TechPortalJobData,
  TicketMaterialUsage,
  TicketStatus,
} from '../../shared/types.ts';
import { formatBstDateTime } from '../../shared/dateTime.ts';

interface PublicTechJobPageProps {
  uid: string;
  token: string;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed reading photo file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported image format.'));
      img.onload = () => {
        const maxSide = 1024;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          const ratio = Math.min(maxSide / width, maxSide / height);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas compression unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.78);
        resolve(compressed);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export function PublicTechJobPage({ uid, token }: PublicTechJobPageProps) {
  const [data, setData] = useState<TechPortalJobData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'active' | TicketStatus>(
    'active'
  );

  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);
  const [expandedResolveId, setExpandedResolveId] = useState<string | null>(
    null
  );
  const [noteByTicket, setNoteByTicket] = useState<Record<string, string>>({});
  const [photoByTicket, setPhotoByTicket] = useState<Record<string, string>>(
    {}
  );
  const [otpByTicket, setOtpByTicket] = useState<Record<string, string>>({});
  const [materialsByTicket, setMaterialsByTicket] = useState<
    Record<string, Record<string, string>>
  >({});

  const loadJobs = useCallback(
    async (silent = false) => {
      if (!token) {
        setError('Missing technician authorization token in URL.');
        setLoading(false);
        return;
      }
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/public/tech/${encodeURIComponent(uid)}/jobs?token=${encodeURIComponent(token)}`,
          {
            headers: { 'x-tech-token': token },
            cache: 'no-store',
          }
        );
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || 'Unauthorized technician link.');
        }
        setData(body as TechPortalJobData);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed loading field jobs.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [uid, token]
  );

  useEffect(() => {
    void loadJobs(false);
  }, [loadJobs]);

  const handleUpdateTicket = async (
    ticketId: string,
    status: TicketStatus,
    includeResolutionFields = false
  ) => {
    setBusyTicketId(ticketId);
    setError(null);
    setNotice(null);
    try {
      const selectedMats = materialsByTicket[ticketId] || {};
      const materialsUsed: TicketMaterialUsage[] = (data?.inventory || [])
        .map((item) => {
          const qty = Number(selectedMats[item.id] || 0);
          return Number.isFinite(qty) && qty > 0
            ? {
                itemId: item.id,
                name: item.name,
                unit: item.unit,
                quantity: qty,
              }
            : null;
        })
        .filter((x): x is TicketMaterialUsage => Boolean(x));

      const otpCode = (otpByTicket[ticketId] || '').trim();
      if (includeResolutionFields && data?.otpRequired && !/^\d{4}$/.test(otpCode)) {
        throw new Error('Enter the 4-digit customer verification OTP before closing.');
      }

      const res = await fetch(
        `/api/public/tech/${encodeURIComponent(uid)}/tickets/${encodeURIComponent(ticketId)}/update`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-tech-token': token,
          },
          body: JSON.stringify({
            status,
            ...(includeResolutionFields
              ? {
                  resolutionNote: (noteByTicket[ticketId] || '').trim(),
                  ...(photoByTicket[ticketId]
                    ? { resolutionPhotoDataUrl: photoByTicket[ticketId] }
                    : {}),
                  ...(otpCode ? { otpCode } : {}),
                  ...(materialsUsed.length > 0 ? { materialsUsed } : {}),
                }
              : {}),
          }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed updating job.');
      setData(body as TechPortalJobData);
      if (status === 'resolved') {
        setExpandedResolveId(null);
        setNotice('Job marked resolved, stock updated & synced with NOC/Telegram.');
      } else if (status === 'in_progress') {
        setNotice('Job started (In Progress).');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed updating job.');
    } finally {
      setBusyTicketId(null);
    }
  };

  const handlePhotoSelected = async (
    ticketId: string,
    file: File | undefined
  ) => {
    if (!file) return;
    setError(null);
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setPhotoByTicket((prev) => ({ ...prev, [ticketId]: dataUrl }));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to attach proof image.'
      );
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="flex items-center gap-2.5 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
          Loading field technician job board...
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl border border-red-200 bg-white p-6 space-y-2 text-center">
          <div className="text-sm font-semibold text-red-700">
            Technician Portal Unavailable
          </div>
          <p className="text-xs text-slate-600">
            {error || 'Invalid or expired technician zone link.'}
          </p>
        </div>
      </div>
    );
  }

  const allTickets = data.tickets || [];
  const filteredTickets = allTickets.filter((t) => {
    const st = t.status || 'open';
    if (statusFilter === 'active') return st !== 'resolved';
    return st === statusFilter;
  });

  const openCount = allTickets.filter((t) => (t.status || 'open') === 'open').length;
  const inProgCount = allTickets.filter((t) => t.status === 'in_progress').length;
  const resolvedCount = allTickets.filter((t) => t.status === 'resolved').length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-2xl px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
              <Wrench className="h-3.5 w-3.5 shrink-0" />
              Field Tech App · {data.zone}
            </div>
            <h1 className="text-base font-bold text-slate-900 truncate">
              {data.technicianName} — {data.businessName}
            </h1>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadJobs(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer min-h-[44px]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
            />
            Sync
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 pt-5 space-y-4">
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

        {/* Filter Bar */}
        <div className="grid grid-cols-4 gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5">
          {[
            { id: 'active' as const, label: `Active (${openCount + inProgCount})` },
            { id: 'open' as const, label: `Open (${openCount})` },
            { id: 'in_progress' as const, label: `Working (${inProgCount})` },
            { id: 'resolved' as const, label: `Done (${resolvedCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`rounded-lg px-2 py-2.5 text-xs font-semibold transition-colors cursor-pointer min-h-[44px] truncate ${
                statusFilter === tab.id
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Job Cards */}
        {filteredTickets.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
            No jobs in this filter right now. Tap Sync to check for new tickets.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredTickets.map((ticket: ComplaintRecord) => {
              const st = ticket.status || 'open';
              const isBusy = busyTicketId === ticket.id;
              const isResolveOpen = expandedResolveId === ticket.id;
              const phone = (ticket.phoneNumber || ticket.callerNumber || '').trim();
              const safePhoto =
                ticket.resolutionPhotoDataUrl &&
                /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(
                  ticket.resolutionPhotoDataUrl
                )
                  ? ticket.resolutionPhotoDataUrl
                  : null;
              const pendingPhoto = photoByTicket[ticket.id];

              return (
                <article
                  key={ticket.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={`font-bold uppercase ${
                            ticket.severity === 'urgent' ||
                            ticket.severity === 'high'
                              ? 'text-red-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {ticket.severity}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="font-semibold text-slate-900">
                          {ticket.category}
                        </span>
                        <span className="font-mono text-[11px] text-slate-400">
                          #{ticket.id.slice(-6).toUpperCase()}
                        </span>
                      </div>
                      <h2 className="text-sm font-bold text-slate-900">
                        {ticket.customerName || 'Subscriber'}{' '}
                        {phone && (
                          <span className="font-mono font-normal text-slate-600">
                            ({phone})
                          </span>
                        )}
                      </h2>
                    </div>

                    <span
                      className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase shrink-0 ${
                        st === 'resolved'
                          ? 'bg-emerald-100 text-emerald-800'
                          : st === 'in_progress'
                            ? 'bg-sky-100 text-sky-800'
                            : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {st.replace('_', ' ')}
                    </span>
                  </div>

                  {ticket.address && (
                    <div className="flex items-start gap-1.5 text-xs text-slate-600">
                      <MapPin className="h-3.5 w-3.5 text-slate-400 shrink-0 mt-0.5" />
                      <span>{ticket.address}</span>
                    </div>
                  )}

                  <p className="rounded-lg bg-slate-50 px-3 py-2.5 text-xs text-slate-800 leading-relaxed">
                    {ticket.summary}
                  </p>

                  <div className="text-[11px] text-slate-400 font-mono">
                    Logged {formatBstDateTime(ticket.createdAt)} BST
                  </div>

                  {st === 'resolved' ? (
                    <div className="space-y-2 border-t border-slate-100 pt-3 text-xs">
                      {ticket.otpVerified && (
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                          <CheckCircle2 className="h-3 w-3" />
                          Customer OTP Verified
                        </span>
                      )}
                      {ticket.resolutionNote && (
                        <div className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-900">
                          <span className="font-semibold">Note: </span>
                          {ticket.resolutionNote}
                        </div>
                      )}
                      {ticket.materialsUsed && ticket.materialsUsed.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 text-[11px]">
                          <span className="font-semibold text-slate-600">Materials Used:</span>
                          {ticket.materialsUsed.map((m) => (
                            <span
                              key={m.itemId}
                              className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-slate-800"
                            >
                              {m.name}: {m.quantity} {m.unit}
                            </span>
                          ))}
                        </div>
                      )}
                      {safePhoto && (
                        <img
                          src={safePhoto}
                          alt="Proof of repair"
                          className="max-h-48 rounded-lg border border-slate-200 object-contain"
                        />
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3 border-t border-slate-100 pt-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {phone && (
                          <a
                            href={`tel:${phone}`}
                            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-xs font-semibold text-slate-900 hover:bg-slate-50 min-h-[44px]"
                          >
                            <Phone className="h-3.5 w-3.5 text-emerald-700" />
                            Call Customer
                          </a>
                        )}

                        {st === 'open' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleUpdateTicket(ticket.id, 'in_progress')
                            }
                            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-700 px-3 py-2.5 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-50 cursor-pointer min-h-[44px]"
                          >
                            {isBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            Start Work
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            setExpandedResolveId(
                              isResolveOpen ? null : ticket.id
                            )
                          }
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer min-h-[44px]"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {isResolveOpen ? 'Hide Form' : 'Finish & Close'}
                        </button>
                      </div>

                      {isResolveOpen && (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3">
                          <div>
                            <label className="block text-xs font-medium text-slate-700">
                              Repair / Optical Signal Note
                            </label>
                            <textarea
                              rows={2}
                              value={noteByTicket[ticket.id] || ''}
                              onChange={(e) =>
                                setNoteByTicket((prev) => ({
                                  ...prev,
                                  [ticket.id]: e.target.value,
                                }))
                              }
                              placeholder="e.g. Spliced drop fiber at pole #4, RX -19.2 dBm, customer tested OK."
                              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-medium text-slate-700">
                              Customer 4-Digit Completion OTP{' '}
                              {data.otpRequired ? (
                                <span className="text-red-600">(Required)</span>
                              ) : (
                                <span className="text-slate-400">(Optional — ask subscriber / portal)</span>
                              )}
                            </label>
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={4}
                              value={otpByTicket[ticket.id] || ''}
                              onChange={(e) =>
                                setOtpByTicket((prev) => ({
                                  ...prev,
                                  [ticket.id]: e.target.value.replace(/\D/g, '').slice(0, 4),
                                }))
                              }
                              placeholder="e.g. 4821"
                              className="mt-1 w-40 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tracking-widest text-slate-900 focus:border-slate-900 focus:outline-none min-h-[44px]"
                            />
                          </div>

                          {data.inventory && data.inventory.length > 0 && (
                            <div className="space-y-1.5">
                              <div className="text-xs font-medium text-slate-700">
                                Materials Used (Auto-deducts from NOC Stock)
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {data.inventory.map((item) => (
                                  <div
                                    key={item.id}
                                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                                  >
                                    <div className="min-w-0">
                                      <div className="font-medium text-slate-900 truncate">
                                        {item.name}
                                      </div>
                                      <div className="font-mono text-[10px] text-slate-500">
                                        Stock: {item.quantity} {item.unit}
                                      </div>
                                    </div>
                                    <input
                                      type="number"
                                      min={0}
                                      max={item.quantity}
                                      step={1}
                                      placeholder="0"
                                      value={materialsByTicket[ticket.id]?.[item.id] || ''}
                                      onChange={(e) =>
                                        setMaterialsByTicket((prev) => ({
                                          ...prev,
                                          [ticket.id]: {
                                            ...(prev[ticket.id] || {}),
                                            [item.id]: e.target.value,
                                          },
                                        }))
                                      }
                                      className="w-20 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                                    />
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer min-h-[44px]">
                              <Camera className="h-3.5 w-3.5 text-slate-700" />
                              {pendingPhoto
                                ? 'Change Proof Photo'
                                : 'Attach Proof Photo'}
                              <input
                                type="file"
                                accept="image/*"
                                capture="environment"
                                className="hidden"
                                onChange={(e) =>
                                  void handlePhotoSelected(
                                    ticket.id,
                                    e.target.files?.[0]
                                  )
                                }
                              />
                            </label>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleUpdateTicket(
                                  ticket.id,
                                  'resolved',
                                  true
                                )
                              }
                              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer min-h-[44px]"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              )}
                              Confirm Resolved
                            </button>
                          </div>

                          {pendingPhoto && (
                            <img
                              src={pendingPhoto}
                              alt="Proof preview"
                              className="max-h-40 rounded-lg border border-slate-200 object-contain bg-white"
                            />
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
