import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Ban,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  HardDrive,
  KeyRound,
  Loader2,
  Megaphone,
  MessageSquare,
  Package,
  Pause,
  PhoneCall,
  PhoneMissed,
  PhoneOutgoing,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  Star,
  Trash2,
  Wallet,
  Webhook,
  XCircle,
} from 'lucide-react';
import type {
  BroadcastAudience,
  BroadcastChannel,
  BroadcastState,
  CallHistoryRecord,
  CampaignState,
  ComplaintRecord,
  CustomerMessageChannel,
  CustomerMessageLog,
  InboxChannel,
  InventoryItem,
  PaymentProvider,
  PaymentSmsInboxRecord,
  PaymentTransactionRecord,
  PublicAgentConfig,
  RecordingStorageStats,
  SipRegistrationState,
  TicketStatus,
  WhatsAppChatThread,
  WhatsAppSessionSnapshot,
} from '../../shared/types.ts';
import {
  formatBstDateTime,
  formatBstTime,
  getBstDateKey,
  getBstWeekdayShort,
} from '../../shared/dateTime.ts';
import {
  buildCustomerQuickLinks,
  renderCustomerTemplate,
  getDefaultPaymentTemplate,
} from '../../shared/messagingLinks.ts';

interface InsightsTicketsViewProps {
  uid: string;
  isReseller?: boolean;
  history: CallHistoryRecord[];
  campaign: CampaignState;
  tickets: ComplaintRecord[];
  messages: CustomerMessageLog[];
  dndNumbers: string[];
  whatsappInbox: WhatsAppChatThread[];
  payments: PaymentTransactionRecord[];
  paymentSmsInbox: PaymentSmsInboxRecord[];
  broadcast?: BroadcastState;
  config: PublicAgentConfig | null;
  sipState: SipRegistrationState;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onTicketsUpdated: (next: ComplaintRecord[]) => void;
  onMessagesUpdated: (next: CustomerMessageLog[]) => void;
  onDndUpdated: (next: string[]) => void;
  onWhatsappInboxUpdated: (next: WhatsAppChatThread[]) => void;
  onPaymentsUpdated: (
    nextPayments: PaymentTransactionRecord[],
    nextSms?: PaymentSmsInboxRecord[]
  ) => void;
  onBroadcastUpdated?: (next: BroadcastState) => void;
  onConfigUpdated: (next: PublicAgentConfig) => void;
  onCampaignUpdated: (next: CampaignState) => void;
  onDialManual: (params: {
    phoneNumber: string;
    customerName?: string;
    topic?: string;
    bypassDnd?: boolean;
  }) => Promise<{ ok?: boolean; message?: string; matchedCustomer?: string }>;
  waSession?: WhatsAppSessionSnapshot;
  inventory?: InventoryItem[];
  onInventoryUpdated?: (next: InventoryItem[]) => void;
}

export function InsightsTicketsView({
  uid,
  isReseller = false,
  history,
  campaign,
  tickets,
  messages,
  dndNumbers,
  whatsappInbox,
  payments,
  paymentSmsInbox,
  broadcast,
  config,
  sipState,
  authFetch,
  onTicketsUpdated,
  onMessagesUpdated,
  onDndUpdated,
  onWhatsappInboxUpdated,
  onPaymentsUpdated,
  onBroadcastUpdated,
  onConfigUpdated,
  onCampaignUpdated,
  onDialManual,
  waSession,
  inventory = [],
  onInventoryUpdated,
}: InsightsTicketsViewProps) {
  const [ticketFilter, setTicketFilter] = useState<'all' | TicketStatus>('all');
  const [busyTicketId, setBusyTicketId] = useState<string | null>(null);
  const [dndInput, setDndInput] = useState('');
  const [busyDnd, setBusyDnd] = useState(false);

  const [storageStats, setStorageStats] =
    useState<RecordingStorageStats | null>(null);
  const [busyCleanup, setBusyCleanup] = useState(false);
  const [busyBackupZip, setBusyBackupZip] = useState(false);
  const [busyDailySummary, setBusyDailySummary] = useState(false);
  const [rotatingWebhook, setRotatingWebhook] = useState(false);
  const [copiedKey, setCopiedKey] = useState<
    'url' | 'token' | 'sms_url' | 'booking_url' | 'portal_url' | null
  >(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [msgChannel, setMsgChannel] =
    useState<CustomerMessageChannel>('whatsapp');
  const [msgPhone, setMsgPhone] = useState('');
  const [msgName, setMsgName] = useState('');
  const [msgText, setMsgText] = useState('');
  const [busyMsg, setBusyMsg] = useState(false);
  const [busyClearMsgs, setBusyClearMsgs] = useState(false);

  // Unified Multi-Channel Inbox & Human Takeover
  const [inboxChannelFilter, setInboxChannelFilter] = useState<
    'all' | InboxChannel
  >('all');
  const [selectedWaThreadId, setSelectedWaThreadId] = useState<string | null>(
    null
  );
  const [waReplyText, setWaReplyText] = useState('');
  const [busyWaReply, setBusyWaReply] = useState(false);
  const [busyWaPause, setBusyWaPause] = useState(false);

  // bKash / Nagad Payment Verification & MikroTik Reconnect
  const [manualTrxId, setManualTrxId] = useState('');
  const [manualProvider, setManualProvider] =
    useState<PaymentProvider>('bkash');
  const [manualAmount, setManualAmount] = useState('');
  const [manualUsername, setManualUsername] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [busyManualPay, setBusyManualPay] = useState(false);
  const [smsPasteText, setSmsPasteText] = useState('');
  const [busySmsIngest, setBusySmsIngest] = useState(false);
  const [busyPaymentId, setBusyPaymentId] = useState<string | null>(null);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const [pppoeOverrideByPayId, setPppoeOverrideByPayId] = useState<
    Record<string, string>
  >({});

  // Targeted Broadcast Campaign (Anti-Ban Delay)
  const [bcChannel, setBcChannel] = useState<BroadcastChannel>('whatsapp');
  const [bcAudience, setBcAudience] =
    useState<BroadcastAudience>('expiring_soon');
  const [bcZone, setBcZone] = useState('');
  const [bcDelaySec, setBcDelaySec] = useState(6);
  const [bcTemplate, setBcTemplate] = useState(
    'আসসালামু আলাইকুম {name}, আপনার ইন্টারনেট বিল {due} টাকা ({expiredDate} পর্যন্ত)। বিকাশ: {bkash} | নগদ: {nagad}।'
  );
  const [busyBroadcast, setBusyBroadcast] = useState(false);

  const [queueTab, setQueueTab] = useState<'callbacks' | 'missed' | 'promises'>(
    'callbacks'
  );
  const [cbPhone, setCbPhone] = useState('');
  const [cbName, setCbName] = useState('');
  const [cbDelayMin, setCbDelayMin] = useState(15);
  const [cbNote, setCbNote] = useState('');
  const [busyQueueKey, setBusyQueueKey] = useState<string | null>(null);
  const [reportMonth, setReportMonth] = useState(() =>
    getBstDateKey(new Date()).slice(0, 7)
  );
  const [invName, setInvName] = useState('');
  const [invUnit, setInvUnit] = useState('meters');
  const [invQty, setInvQty] = useState('100');
  const [invMin, setInvMin] = useState('20');
  const [busyInvId, setBusyInvId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    authFetch('/api/recordings-storage')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data) setStorageStats(data as RecordingStorageStats);
      })
      .catch(() => {
        // ignore transient fetch errors
      });
    return () => {
      active = false;
    };
  }, [authFetch, history.length]);

  const analytics = useMemo(() => {
    const totalCalls = history.length;
    const completedCalls = history.filter(
      (h) => h.status === 'completed' || h.status === 'transferred'
    ).length;
    const answerRate =
      totalCalls > 0 ? Math.round((completedCalls / totalCalls) * 100) : 0;
    const totalTalkMin =
      Math.round(
        (history.reduce((sum, h) => sum + (h.durationSec || 0), 0) / 60) * 10
      ) / 10;
    const savedSamples = history
      .map((h) => h.silenceSavedPct)
      .filter((v): v is number => typeof v === 'number' && v >= 0);
    const avgSilenceSavedPct =
      savedSamples.length > 0
        ? Math.round(
            savedSamples.reduce((a, b) => a + b, 0) / savedSamples.length
          )
        : 0;

    const outcomeCounts: Record<string, number> = {
      will_pay: 0,
      already_paid: 0,
      callback_requested: 0,
      voicemail_cut: 0,
      dnd: 0,
      new_lead: 0,
      complaint: 0,
    };

    for (const c of campaign.contacts) {
      if (c.outcomeTag && c.outcomeTag in outcomeCounts) {
        outcomeCounts[c.outcomeTag]++;
      }
    }
    for (const h of history) {
      if (h.outcomeTag === 'voicemail_cut') {
        outcomeCounts.voicemail_cut = Math.max(
          outcomeCounts.voicemail_cut,
          history.filter((x) => x.outcomeTag === 'voicemail_cut').length
        );
      }
      if (h.outcomeTag === 'new_lead') outcomeCounts.new_lead++;
      if (h.outcomeTag === 'complaint') outcomeCounts.complaint++;
    }

    // Last 7 days call count bars (grouped by Bangladesh Standard Time calendar day)
    const days: Array<{ key: string; label: string; count: number }> = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const key = getBstDateKey(d);
      const label = getBstWeekdayShort(d);
      const count = history.filter((h) => getBstDateKey(h.startedAt) === key).length;
      days.push({ key, label, count });
    }
    const maxDayCount = Math.max(1, ...days.map((d) => d.count));

    const openTickets = tickets.filter((t) => (t.status || 'open') !== 'resolved').length;
    const angryCalls = history.filter((h) => h.sentiment === 'angry').length;
    const callCsatScores = history
      .map((h) => h.csatScore)
      .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
    const avgCallCsat =
      callCsatScores.length > 0
        ? Math.round(
            (callCsatScores.reduce((a, b) => a + b, 0) / callCsatScores.length) *
              10
          ) / 10
        : null;

    return {
      totalCalls,
      answerRate,
      totalTalkMin,
      avgSilenceSavedPct,
      outcomeCounts,
      days,
      maxDayCount,
      openTickets,
      angryCalls,
      avgCallCsat,
      callCsatCount: callCsatScores.length,
    };
  }, [history, campaign.contacts, tickets]);

  const filteredTickets = tickets.filter((t) => {
    const status = t.status || 'open';
    return ticketFilter === 'all' ? true : status === ticketFilter;
  });

  const scheduledCallbacks = useMemo(() => {
    return campaign.contacts
      .filter(
        (c) =>
          c.status === 'pending' &&
          (c.outcomeTag === 'callback_requested' || Boolean(c.nextRetryAt))
      )
      .sort((a, b) => {
        const ta = a.nextRetryAt ? Date.parse(a.nextRetryAt) : Number.MAX_SAFE_INTEGER;
        const tb = b.nextRetryAt ? Date.parse(b.nextRetryAt) : Number.MAX_SAFE_INTEGER;
        return ta - tb;
      });
  }, [campaign.contacts]);

  const missedCalls = useMemo(() => {
    return history
      .filter((h) => h.status === 'missed' || h.status === 'failed')
      .slice(0, 20);
  }, [history]);

  const paymentPromises = useMemo(() => {
    return campaign.contacts
      .filter((c) => c.outcomeTag === 'will_pay')
      .slice(0, 40);
  }, [campaign.contacts]);

  const monthlyReport = useMemo(() => {
    const month = reportMonth || getBstDateKey(new Date()).slice(0, 7);
    const matchesMonth = (iso?: string | null) =>
      Boolean(iso && getBstDateKey(iso).startsWith(month));

    const monthCalls = history.filter((h) => matchesMonth(h.startedAt));
    const completedCalls = monthCalls.filter(
      (h) => h.status === 'completed' || h.status === 'transferred'
    ).length;
    const talkMin =
      Math.round(
        (monthCalls.reduce((sum, h) => sum + (h.durationSec || 0), 0) / 60) * 10
      ) / 10;

    const parseAmountBdt = (raw?: string): number => {
      if (!raw) return 0;
      const normalized = raw.replace(/,/g, '');
      const match = normalized.match(/(\d+(?:\.\d+)?)/);
      if (!match) return 0;
      const num = Number(match[1]);
      return Number.isFinite(num) && num > 0 ? num : 0;
    };

    const monthContacts = campaign.contacts.filter((c) =>
      c.lastCalledAt
        ? matchesMonth(c.lastCalledAt)
        : matchesMonth(campaign.updatedAt)
    );
    const promisedContacts = monthContacts.filter(
      (c) => c.outcomeTag === 'will_pay'
    );
    const alreadyPaidContacts = monthContacts.filter(
      (c) => c.outcomeTag === 'already_paid'
    );
    const promisedTotalBdt = promisedContacts.reduce(
      (sum, c) => sum + parseAmountBdt(c.billAmount),
      0
    );

    const monthTickets = tickets.filter((t) => matchesMonth(t.createdAt));
    const resolvedTickets = monthTickets.filter(
      (t) => (t.status || 'open') === 'resolved'
    );
    const resolutionRate =
      monthTickets.length > 0
        ? Math.round((resolvedTickets.length / monthTickets.length) * 100)
        : 0;

    const resolveSamplesMin: number[] = [];
    for (const t of resolvedTickets) {
      if (!t.resolvedAt) continue;
      const diffMin =
        (Date.parse(t.resolvedAt) - Date.parse(t.createdAt)) / 60000;
      if (Number.isFinite(diffMin) && diffMin >= 0) {
        resolveSamplesMin.push(diffMin);
      }
    }
    const avgResolutionMin =
      resolveSamplesMin.length > 0
        ? Math.round(
            resolveSamplesMin.reduce((a, b) => a + b, 0) /
              resolveSamplesMin.length
          )
        : null;

    const configuredZones = (config?.zoneRoutes || [])
      .map((z) => z.zone.trim())
      .filter(Boolean);
    const normalizeZone = (rawAddress?: string): string => {
      const addr = (rawAddress || '').trim();
      if (!addr) return 'Unspecified';
      const lower = addr.toLowerCase();
      const matched = configuredZones.find((z) =>
        lower.includes(z.toLowerCase())
      );
      return matched || addr;
    };

    const zoneMap = new Map<
      string,
      {
        zone: string;
        total: number;
        open: number;
        inProgress: number;
        resolved: number;
      }
    >();
    for (const t of monthTickets) {
      const zone = normalizeZone(t.address);
      const entry = zoneMap.get(zone) || {
        zone,
        total: 0,
        open: 0,
        inProgress: 0,
        resolved: 0,
      };
      entry.total += 1;
      const st = t.status || 'open';
      if (st === 'resolved') entry.resolved += 1;
      else if (st === 'in_progress') entry.inProgress += 1;
      else entry.open += 1;
      zoneMap.set(zone, entry);
    }
    const zoneRows = [...zoneMap.values()].sort((a, b) => b.total - a.total);

    const techMap = new Map<
      string,
      {
        technician: string;
        total: number;
        inProgress: number;
        resolved: number;
        resolveSamples: number[];
        csatScores: number[];
      }
    >();
    for (const t of monthTickets) {
      const tech = (t.assignedTechnician || '').trim() || 'Unassigned';
      const entry = techMap.get(tech) || {
        technician: tech,
        total: 0,
        inProgress: 0,
        resolved: 0,
        resolveSamples: [],
        csatScores: [],
      };
      entry.total += 1;
      if (typeof t.csatScore === 'number' && Number.isFinite(t.csatScore)) {
        entry.csatScores.push(t.csatScore);
      }
      const st = t.status || 'open';
      if (st === 'resolved') {
        entry.resolved += 1;
        if (t.resolvedAt) {
          const diffMin =
            (Date.parse(t.resolvedAt) - Date.parse(t.createdAt)) / 60000;
          if (Number.isFinite(diffMin) && diffMin >= 0) {
            entry.resolveSamples.push(diffMin);
          }
        }
      } else if (st === 'in_progress') {
        entry.inProgress += 1;
      }
      techMap.set(tech, entry);
    }
    const techRows = [...techMap.values()]
      .map((row) => ({
        technician: row.technician,
        total: row.total,
        inProgress: row.inProgress,
        resolved: row.resolved,
        avgMin:
          row.resolveSamples.length > 0
            ? Math.round(
                row.resolveSamples.reduce((a, b) => a + b, 0) /
                  row.resolveSamples.length
              )
            : null,
        avgCsat:
          row.csatScores.length > 0
            ? Math.round(
                (row.csatScores.reduce((a, b) => a + b, 0) /
                  row.csatScores.length) *
                  10
              ) / 10
            : null,
      }))
      .sort((a, b) => b.resolved - a.resolved || b.total - a.total);

    const verifiedPayments = payments.filter(
      (p) =>
        (p.status === 'verified' || p.status === 'reconnected') &&
        matchesMonth(p.verifiedAt || p.createdAt)
    );
    let collectedBdt = 0;
    let bkashBdt = 0;
    let nagadBdt = 0;
    let rocketBdt = 0;
    let otherBdt = 0;
    for (const p of verifiedPayments) {
      const amt = Number(p.amount || 0);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      collectedBdt += amt;
      if (p.provider === 'bkash') bkashBdt += amt;
      else if (p.provider === 'nagad') nagadBdt += amt;
      else if (p.provider === 'rocket') rocketBdt += amt;
      else otherBdt += amt;
    }

    return {
      month,
      callsCount: monthCalls.length,
      completedCalls,
      talkMin,
      promisedCount: promisedContacts.length,
      alreadyPaidCount: alreadyPaidContacts.length,
      promisedTotalBdt,
      promisedContacts,
      collectedBdt,
      verifiedPaymentsCount: verifiedPayments.length,
      bkashBdt,
      nagadBdt,
      rocketBdt,
      otherBdt,
      ticketsCount: monthTickets.length,
      resolvedCount: resolvedTickets.length,
      resolutionRate,
      avgResolutionMin,
      zoneRows,
      techRows,
    };
  }, [reportMonth, history, campaign.contacts, campaign.updatedAt, tickets, payments, config?.zoneRoutes]);

  const formatDurationShort = (minutes: number | null): string => {
    if (minutes === null) return '—';
    if (minutes < 60) return `${minutes}m`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  };

  const handleExportMonthlyCsv = () => {
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines: string[] = [
      ['Monthly ISP Report', monthlyReport.month].map(esc).join(','),
      '',
      ['Summary Metric', 'Value'].map(esc).join(','),
      ['Collected Revenue (BDT)', monthlyReport.collectedBdt].map(esc).join(','),
      ['Verified Payments (Count)', monthlyReport.verifiedPaymentsCount].map(esc).join(','),
      ['bKash Collected (BDT)', monthlyReport.bkashBdt].map(esc).join(','),
      ['Nagad Collected (BDT)', monthlyReport.nagadBdt].map(esc).join(','),
      ['Total Calls', monthlyReport.callsCount].map(esc).join(','),
      ['Completed / Transferred Calls', monthlyReport.completedCalls].map(esc).join(','),
      ['Talk Minutes', monthlyReport.talkMin].map(esc).join(','),
      ['Promised to Pay (Count)', monthlyReport.promisedCount].map(esc).join(','),
      ['Promised Recovery (BDT)', monthlyReport.promisedTotalBdt].map(esc).join(','),
      ['Already Paid (Auto-Skipped)', monthlyReport.alreadyPaidCount].map(esc).join(','),
      ['Tickets Logged', monthlyReport.ticketsCount].map(esc).join(','),
      ['Tickets Resolved', monthlyReport.resolvedCount].map(esc).join(','),
      ['Ticket Resolution Rate (%)', monthlyReport.resolutionRate].map(esc).join(','),
      ['Avg Resolution Time', formatDurationShort(monthlyReport.avgResolutionMin)].map(esc).join(','),
      '',
      ['Zone Performance', 'Total Tickets', 'Open', 'In Progress', 'Resolved'].map(esc).join(','),
      ...monthlyReport.zoneRows.map((z) =>
        [z.zone, z.total, z.open, z.inProgress, z.resolved].map(esc).join(',')
      ),
      '',
      ['Technician Performance', 'Assigned Tickets', 'In Progress', 'Resolved', 'Avg Resolve Time', 'Avg CSAT'].map(esc).join(','),
      ...monthlyReport.techRows.map((t) =>
        [
          t.technician,
          t.total,
          t.inProgress,
          t.resolved,
          formatDurationShort(t.avgMin),
          t.avgCsat !== null ? `${t.avgCsat}/5` : '',
        ]
          .map(esc)
          .join(',')
      ),
      '',
      ['Payment Promises', 'Username', 'Phone', 'Bill Amount', 'Promise Date', 'Last Result'].map(esc).join(','),
      ...monthlyReport.promisedContacts.map((c) =>
        [c.name, c.username, c.phoneNumber, c.billAmount || '', c.promiseDate || '', c.lastResult || '']
          .map(esc)
          .join(',')
      ),
    ];

    const blob = new Blob(['\uFEFF' + lines.join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `isp-monthly-report-${monthlyReport.month}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleUpdateTicketStatus = async (
    ticketId: string,
    status: TicketStatus
  ) => {
    setBusyTicketId(ticketId);
    setError(null);
    try {
      const res = await authFetch(`/api/tickets/${encodeURIComponent(ticketId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed updating ticket.');
      onTicketsUpdated(data.tickets as ComplaintRecord[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed updating ticket.');
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleProvisionLeadTicket = async (ticketId: string) => {
    setBusyTicketId(ticketId);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/leads/${encodeURIComponent(ticketId)}/convert`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sendWelcome: true }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed provisioning subscriber from lead.');
      }
      if (data.ticket) {
        onTicketsUpdated(
          tickets.map((t) =>
            t.id === ticketId ? (data.ticket as ComplaintRecord) : t
          )
        );
      }
      const sub = data.subscriber as
        | { username?: string; packageName?: string; expiryDate?: string }
        | undefined;
      setNotice(
        `Provisioned PPPoE subscriber "${sub?.username || 'new user'}" (${sub?.packageName || 'Standard'}, Expiry ${sub?.expiryDate || ''})${
          data.mikrotikMessage ? ` · MikroTik: ${data.mikrotikMessage}` : ''
        }.`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed provisioning subscriber from lead.'
      );
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleFollowUpCall = async (ticketId: string) => {
    setBusyTicketId(ticketId);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/tickets/${encodeURIComponent(ticketId)}/followup`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed starting follow-up call.');
      setNotice(data.message || 'Follow-up call initiated.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed starting follow-up call.'
      );
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleProvisionLeadTicket = async (ticketId: string) => {
    setBusyTicketId(ticketId);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/billing/leads/${encodeURIComponent(ticketId)}/convert`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sendWelcome: true }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed provisioning subscriber from lead.');
      }
      if (data.ticket) {
        onTicketsUpdated(
          tickets.map((t) =>
            t.id === ticketId ? (data.ticket as ComplaintRecord) : t
          )
        );
      }
      const sub = data.subscriber as
        | { username?: string; packageName?: string; expiryDate?: string }
        | undefined;
      setNotice(
        `Provisioned PPPoE subscriber "${sub?.username || 'new user'}" (${sub?.packageName || 'Standard'}, Expiry ${sub?.expiryDate || ''})${
          data.mikrotikMessage ? ` · MikroTik: ${data.mikrotikMessage}` : ''
        }.`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed provisioning subscriber from lead.'
      );
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleAddDnd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dndInput.trim()) return;
    setBusyDnd(true);
    setError(null);
    try {
      const res = await authFetch('/api/dnd', {
        method: 'POST',
        body: JSON.stringify({ phoneNumber: dndInput.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed adding DND number.');
      onDndUpdated(data.dndNumbers as string[]);
      setDndInput('');
      setNotice('Number added to DND blacklist.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed adding DND number.');
    } finally {
      setBusyDnd(false);
    }
  };

  const handleRemoveDnd = async (phone: string) => {
    setBusyDnd(true);
    setError(null);
    try {
      const res = await authFetch(`/api/dnd/${encodeURIComponent(phone)}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed removing DND number.');
      onDndUpdated(data.dndNumbers as string[]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed removing DND number.'
      );
    } finally {
      setBusyDnd(false);
    }
  };

  const handleSendDailySummary = async () => {
    setBusyDailySummary(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/telegram/daily-summary', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(data.error || 'Failed sending Telegram daily summary.');
      setNotice('Daily voice summary report sent to Telegram.');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed sending Telegram daily summary.'
      );
    } finally {
      setBusyDailySummary(false);
    }
  };

  const handleCleanupRecordings = async () => {
    setBusyCleanup(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/recordings-cleanup', {
        method: 'POST',
        body: JSON.stringify({
          days: config?.recordingRetentionDays || 30,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Cleanup failed.');
      if (data.stats) setStorageStats(data.stats as RecordingStorageStats);
      setNotice(
        `Cleaned ${data.deletedCount || 0} expired recording(s) older than ${config?.recordingRetentionDays || 30} days.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cleanup failed.');
    } finally {
      setBusyCleanup(false);
    }
  };

  const handleDownloadBackupZip = async () => {
    setBusyBackupZip(true);
    setError(null);
    try {
      const res = await authFetch('/api/recordings-backup.zip');
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'No recordings available to backup.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `call-recordings-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed downloading backup ZIP.'
      );
    } finally {
      setBusyBackupZip(false);
    }
  };

  const handleRotateWebhookSecret = async () => {
    setRotatingWebhook(true);
    setError(null);
    try {
      const res = await authFetch('/api/billing-webhook/rotate-secret', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed rotating token.');
      if (config && data.billingWebhookSecret) {
        onConfigUpdated({
          ...config,
          billingWebhookSecret: data.billingWebhookSecret,
        });
      }
      setNotice('Generated a fresh ISP billing webhook secret token.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed rotating token.');
    } finally {
      setRotatingWebhook(false);
    }
  };

  const webhookEndpoint = `${window.location.origin}/api/webhook/billing/${uid}`;
  const smsWebhookEndpoint = `${window.location.origin}/api/webhook/sms/${uid}`;
  const publicBookingUrl = `${window.location.origin}/book/${uid}`;
  const publicPortalUrl = `${window.location.origin}/portal/${uid}`;
  const webhookSecret = config?.billingWebhookSecret || '';

  const copyText = (
    val: string,
    key: 'url' | 'token' | 'sms_url' | 'booking_url' | 'portal_url'
  ) => {
    void navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleDownloadPaymentPdf = async (paymentId: string, trxId: string) => {
    setDownloadingPdfId(paymentId);
    setError(null);
    try {
      const res = await authFetch(
        `/api/payments/${encodeURIComponent(paymentId)}/receipt.pdf`
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed generating PDF receipt.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `receipt-${trxId || paymentId}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed downloading PDF receipt.'
      );
    } finally {
      setDownloadingPdfId(null);
    }
  };

  const handleStartBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bcTemplate.trim()) return;
    setBusyBroadcast(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/broadcast/start', {
        method: 'POST',
        body: JSON.stringify({
          channel: bcChannel,
          audience: bcAudience,
          ...(bcAudience === 'zone' && bcZone.trim()
            ? { zone: bcZone.trim() }
            : {}),
          delaySec: bcDelaySec,
          template: bcTemplate.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed starting broadcast.');
      if (onBroadcastUpdated) onBroadcastUpdated(data as BroadcastState);
      setNotice(
        `Broadcast started across ${data.total ?? 0} recipient(s) with ~${bcDelaySec}s anti-ban pacing.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed starting broadcast.'
      );
    } finally {
      setBusyBroadcast(false);
    }
  };

  const handleStopBroadcast = async () => {
    setBusyBroadcast(true);
    setError(null);
    try {
      const res = await authFetch('/api/broadcast/stop', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed stopping broadcast.');
      if (onBroadcastUpdated) onBroadcastUpdated(data as BroadcastState);
      setNotice('Broadcast campaign stopped.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed stopping broadcast.'
      );
    } finally {
      setBusyBroadcast(false);
    }
  };

  const resolveThreadChannel = (t: WhatsAppChatThread): InboxChannel =>
    t.channel ||
    (t.threadId.startsWith('web_')
      ? 'webchat'
      : t.threadId.startsWith('fb_')
        ? 'messenger'
        : 'whatsapp');

  const inboxChannelStats = useMemo(() => {
    const counts = { all: 0, whatsapp: 0, webchat: 0, messenger: 0 };
    const unread = { all: 0, whatsapp: 0, webchat: 0, messenger: 0 };
    for (const t of whatsappInbox) {
      const ch = resolveThreadChannel(t);
      counts.all += 1;
      counts[ch] += 1;
      const u = t.unreadCount || 0;
      unread.all += u;
      unread[ch] += u;
    }
    return { counts, unread };
  }, [whatsappInbox]);

  const filteredInbox = useMemo(() => {
    if (inboxChannelFilter === 'all') return whatsappInbox;
    return whatsappInbox.filter(
      (t) => resolveThreadChannel(t) === inboxChannelFilter
    );
  }, [whatsappInbox, inboxChannelFilter]);

  const activeWaThread = useMemo(() => {
    if (filteredInbox.length === 0) return null;
    if (selectedWaThreadId) {
      const found = filteredInbox.find((t) => t.threadId === selectedWaThreadId);
      if (found) return found;
    }
    return filteredInbox[0];
  }, [filteredInbox, selectedWaThreadId]);

  const handleSelectWaThread = async (thread: WhatsAppChatThread) => {
    setSelectedWaThreadId(thread.threadId);
    if ((thread.unreadCount || 0) > 0) {
      try {
        const res = await authFetch(
          `/api/whatsapp/inbox/${encodeURIComponent(thread.threadId)}/read`,
          { method: 'POST' }
        );
        const data = await res.json().catch(() => ({}));
        if (res.ok && Array.isArray(data.threads)) {
          onWhatsappInboxUpdated(data.threads as WhatsAppChatThread[]);
        }
      } catch {
        // ignore transient read-mark error
      }
    }
  };

  const handleToggleWaAiPause = async (
    threadId: string,
    nextPaused: boolean
  ) => {
    setBusyWaPause(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/whatsapp/inbox/${encodeURIComponent(threadId)}/ai-pause`,
        {
          method: 'POST',
          body: JSON.stringify({ paused: nextPaused }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed toggling AI bot.');
      if (Array.isArray(data.threads)) {
        onWhatsappInboxUpdated(data.threads as WhatsAppChatThread[]);
      }
      setNotice(
        nextPaused
          ? 'AI bot paused for this customer (Human Takeover active).'
          : 'AI bot resumed for this customer.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed toggling AI bot.');
    } finally {
      setBusyWaPause(false);
    }
  };

  const handleSendWaReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWaThread || !waReplyText.trim()) return;
    setBusyWaReply(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/whatsapp/inbox/${encodeURIComponent(activeWaThread.threadId)}/reply`,
        {
          method: 'POST',
          body: JSON.stringify({ text: waReplyText.trim() }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed sending reply.');
      if (Array.isArray(data.threads)) {
        onWhatsappInboxUpdated(data.threads as WhatsAppChatThread[]);
      }
      if (data.log) {
        const entry = data.log as CustomerMessageLog;
        onMessagesUpdated([entry, ...messages.filter((m) => m.id !== entry.id)]);
      }
      setWaReplyText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed sending reply.');
    } finally {
      setBusyWaReply(false);
    }
  };

  const handleSendTicketCsat = async (ticketId: string) => {
    setBusyTicketId(ticketId);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/tickets/${encodeURIComponent(ticketId)}/csat`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed sending CSAT survey.');
      setNotice(data.message || 'CSAT rating prompt sent via WhatsApp.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed sending CSAT survey.'
      );
    } finally {
      setBusyTicketId(null);
    }
  };

  const handleSubmitManualPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTrxId.trim()) return;
    setBusyManualPay(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/payments/manual', {
        method: 'POST',
        body: JSON.stringify({
          trxId: manualTrxId.trim(),
          provider: manualProvider,
          amount: manualAmount ? Number(manualAmount) : undefined,
          username: manualUsername.trim() || undefined,
          customerPhone: manualPhone.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed logging payment.');
      if (Array.isArray(data.payments)) {
        onPaymentsUpdated(
          data.payments as PaymentTransactionRecord[],
          data.smsInbox as PaymentSmsInboxRecord[] | undefined
        );
      }
      setNotice(data.message || 'Payment logged.');
      setManualTrxId('');
      setManualAmount('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed logging TrxID payment.'
      );
    } finally {
      setBusyManualPay(false);
    }
  };

  const handleIngestSms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smsPasteText.trim()) return;
    setBusySmsIngest(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/payments/sms-ingest', {
        method: 'POST',
        body: JSON.stringify({ rawText: smsPasteText.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed parsing SMS.');
      if (Array.isArray(data.payments)) {
        onPaymentsUpdated(
          data.payments as PaymentTransactionRecord[],
          data.smsInbox as PaymentSmsInboxRecord[] | undefined
        );
      }
      setNotice(data.message || 'SMS parsed.');
      if (data.parsed) setSmsPasteText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed parsing SMS.');
    } finally {
      setBusySmsIngest(false);
    }
  };

  const handleVerifyReconnectPayment = async (
    p: PaymentTransactionRecord
  ) => {
    setBusyPaymentId(p.id);
    setError(null);
    setNotice(null);
    try {
      const override = (pppoeOverrideByPayId[p.id] ?? p.username ?? '').trim();
      const res = await authFetch(
        `/api/payments/${encodeURIComponent(p.id)}/verify-reconnect`,
        {
          method: 'POST',
          body: JSON.stringify({
            ...(override ? { username: override } : {}),
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed verifying/reconnecting.');
      }
      if (Array.isArray(data.payments)) {
        onPaymentsUpdated(
          data.payments as PaymentTransactionRecord[],
          data.smsInbox as PaymentSmsInboxRecord[] | undefined
        );
      }
      const payRes = data.payment as PaymentTransactionRecord | undefined;
      setNotice(
        payRes?.status === 'reconnected'
          ? `Verified ${p.trxId} & reconnected PPPoE ${payRes.username}!`
          : `Payment ${p.trxId} verified${payRes?.mikrotikMessage ? ` (${payRes.mikrotikMessage})` : ''}.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed verifying/reconnecting.'
      );
    } finally {
      setBusyPaymentId(null);
    }
  };

  const handleRejectPayment = async (paymentId: string) => {
    setBusyPaymentId(paymentId);
    setError(null);
    try {
      const res = await authFetch(
        `/api/payments/${encodeURIComponent(paymentId)}/reject`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed rejecting payment.');
      if (Array.isArray(data.payments)) {
        onPaymentsUpdated(
          data.payments as PaymentTransactionRecord[],
          data.smsInbox as PaymentSmsInboxRecord[] | undefined
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed rejecting payment.'
      );
    } finally {
      setBusyPaymentId(null);
    }
  };

  const handleSendQuickMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgPhone.trim()) return;
    setBusyMsg(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/messages/send', {
        method: 'POST',
        body: JSON.stringify({
          channel: msgChannel,
          phoneNumber: msgPhone.trim(),
          customerName: msgName.trim() || undefined,
          text: msgText.trim() || undefined,
          templateKind: 'payment',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed sending message.');
      const entry = data as CustomerMessageLog;
      onMessagesUpdated([entry, ...messages.filter((m) => m.id !== entry.id)]);
      setNotice(
        entry.status === 'sent'
          ? `Delivered via ${entry.gatewayUsed || msgChannel} to ${entry.phoneNumber}.`
          : entry.status === 'failed'
            ? `Gateway failed (${entry.error || 'error'}) — logged with 1-click WA/SMS links below.`
            : `Logged message for ${entry.phoneNumber} with 1-click WhatsApp & SMS links.`
      );
      setMsgText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed sending message.');
    } finally {
      setBusyMsg(false);
    }
  };

  const handleClearMessages = async () => {
    setBusyClearMsgs(true);
    setError(null);
    try {
      const res = await authFetch('/api/messages', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed clearing messages.');
      onMessagesUpdated((data.messages || []) as CustomerMessageLog[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed clearing messages.');
    } finally {
      setBusyClearMsgs(false);
    }
  };

  const handleScheduleCallback = async (params: {
    phoneNumber: string;
    name?: string;
    delayMinutes: number;
    note?: string;
    busyKey: string;
  }) => {
    if (!params.phoneNumber.trim()) return;
    setBusyQueueKey(params.busyKey);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/callback/schedule', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumber: params.phoneNumber.trim(),
          name: params.name?.trim() || undefined,
          delayMinutes: params.delayMinutes,
          note: params.note?.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed scheduling callback.');
      onCampaignUpdated(data as CampaignState);
      setNotice(
        `Scheduled callback for ${params.phoneNumber.trim()} in ${params.delayMinutes}m.`
      );
      if (params.busyKey === 'cb_form') {
        setCbPhone('');
        setCbName('');
        setCbNote('');
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed scheduling callback.'
      );
    } finally {
      setBusyQueueKey(null);
    }
  };

  const handleCallCampaignContactNow = async (contactId: string) => {
    setBusyQueueKey(`call_${contactId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(
        `/api/campaign/contact/${encodeURIComponent(contactId)}/call-now`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed dialing contact.');
      setNotice(data.message || 'Call initiated via SIP trunk.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed dialing contact.'
      );
    } finally {
      setBusyQueueKey(null);
    }
  };

  const handleDialMissedCallback = async (call: CallHistoryRecord) => {
    setBusyQueueKey(`missed_dial_${call.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await onDialManual({
        phoneNumber: call.callerNumber,
        topic:
          'Calling back customer after a missed call; greet politely and ask how we can help.',
      });
      setNotice(res.message || `Calling back ${call.callerNumber}...`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed calling back number.'
      );
    } finally {
      setBusyQueueKey(null);
    }
  };

  const handleSendPromiseReminder = async (contact: CampaignState['contacts'][number]) => {
    setBusyQueueKey(`promise_msg_${contact.id}`);
    setError(null);
    setNotice(null);
    try {
      const channel: CustomerMessageChannel =
        config?.messaging?.smsGatewayUrl && !config?.messaging?.whatsappWebhookUrl
          ? 'sms'
          : 'whatsapp';
      const res = await authFetch('/api/messages/send', {
        method: 'POST',
        body: JSON.stringify({
          channel,
          phoneNumber: contact.phoneNumber,
          customerName: contact.name,
          username: contact.username,
          templateKind: 'payment',
          templateCtx: {
            due: contact.billAmount || '',
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed sending reminder.');
      const entry = data as CustomerMessageLog;
      onMessagesUpdated([entry, ...messages.filter((m) => m.id !== entry.id)]);
      setNotice(
        entry.status === 'sent'
          ? `Payment reminder sent via ${entry.gatewayUsed || channel} to ${contact.phoneNumber}.`
          : `Payment reminder logged with 1-click WhatsApp & SMS links for ${contact.phoneNumber}.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed sending payment reminder.'
      );
    } finally {
      setBusyQueueKey(null);
    }
  };

  const handleSaveInventoryItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invName.trim()) return;
    setBusyInvId('create');
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch('/api/inventory', {
        method: 'POST',
        body: JSON.stringify({
          name: invName.trim(),
          unit: invUnit.trim() || 'pcs',
          quantity: Math.max(0, Number(invQty) || 0),
          minAlert: Math.max(0, Number(invMin) || 0),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed saving inventory item.');
      if (Array.isArray(data.inventory)) {
        onInventoryUpdated?.(data.inventory as InventoryItem[]);
      }
      setInvName('');
      setNotice('Technician stock item saved.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed saving inventory item.'
      );
    } finally {
      setBusyInvId(null);
    }
  };

  const handleAdjustInventory = async (itemId: string, delta: number) => {
    setBusyInvId(itemId);
    setError(null);
    try {
      const res = await authFetch(
        `/api/inventory/${encodeURIComponent(itemId)}/adjust`,
        {
          method: 'PATCH',
          body: JSON.stringify({ delta }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed adjusting stock.');
      if (Array.isArray(data.inventory)) {
        onInventoryUpdated?.(data.inventory as InventoryItem[]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed adjusting stock.');
    } finally {
      setBusyInvId(null);
    }
  };

  const handleDeleteInventoryItem = async (itemId: string) => {
    setBusyInvId(itemId);
    setError(null);
    try {
      const res = await authFetch(
        `/api/inventory/${encodeURIComponent(itemId)}`,
        { method: 'DELETE' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed deleting stock item.');
      if (Array.isArray(data.inventory)) {
        onInventoryUpdated?.(data.inventory as InventoryItem[]);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed deleting stock item.'
      );
    } finally {
      setBusyInvId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Insights, Tickets &amp; Automation
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Track call outcomes, token savings, support tickets with AI follow-up calls, DND blacklist, recording storage, and ISP billing sync.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSendDailySummary}
          disabled={busyDailySummary}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
        >
          {busyDailySummary ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Send className="h-3.5 w-3.5" />
          )}
          Send Daily Telegram Summary
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {/* 6-Column KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <KpiCell label="Total Calls" value={analytics.totalCalls} />
        <KpiCell
          label="Completion Rate"
          value={`${analytics.answerRate}%`}
          tone="text-emerald-700"
        />
        <KpiCell label="Talk Minutes" value={`${analytics.totalTalkMin}m`} />
        <KpiCell
          label="Token Audio Saved"
          value={
            analytics.avgSilenceSavedPct > 0
              ? `~${analytics.avgSilenceSavedPct}%`
              : 'Active'
          }
          tone="text-emerald-700"
        />
        <KpiCell
          label="Open Tickets"
          value={analytics.openTickets}
          tone={analytics.openTickets > 0 ? 'text-amber-700' : 'text-slate-900'}
        />
        <KpiCell
          label="DND Blocked"
          value={dndNumbers.length}
          tone="text-slate-900"
        />
      </div>

      {/* 7-Day Activity + Outcome Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              7-Day Call Activity
            </h3>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              {analytics.avgCallCsat !== null && (
                <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
                  <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                  Post-Call CSAT {analytics.avgCallCsat}/5 ({analytics.callCsatCount})
                </span>
              )}
              <span>{analytics.angryCalls} urgent/angry calls</span>
            </div>
          </div>
          <div className="mt-5 grid grid-cols-7 gap-2 items-end h-32">
            {analytics.days.map((d) => {
              const heightPct = Math.max(
                8,
                Math.round((d.count / analytics.maxDayCount) * 100)
              );
              return (
                <div
                  key={d.key}
                  className="flex flex-col items-center justify-end gap-1.5 h-full"
                >
                  <span className="font-mono text-[11px] tabular-nums text-slate-600">
                    {d.count}
                  </span>
                  <div className="w-full flex-1 flex items-end">
                    <div
                      className={`w-full rounded-t-sm transition-all ${
                        d.count > 0 ? 'bg-slate-900' : 'bg-slate-100'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                  <span className="text-[11px] text-slate-500">{d.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">
            Smart Outcome Breakdown
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Automatically tagged by AI during outbound campaigns and inbound calls.
          </p>
          <div className="mt-4 space-y-2.5 text-xs">
            {[
              { label: 'Promised to Pay', count: analytics.outcomeCounts.will_pay, color: 'bg-emerald-600' },
              { label: 'Already Paid (Auto-Skipped)', count: analytics.outcomeCounts.already_paid, color: 'bg-sky-600' },
              { label: 'Callback Scheduled', count: analytics.outcomeCounts.callback_requested, color: 'bg-amber-500' },
              { label: 'Operator / Voicemail Auto-Cut', count: analytics.outcomeCounts.voicemail_cut, color: 'bg-slate-600' },
              { label: 'DND / Opt-Out', count: analytics.outcomeCounts.dnd, color: 'bg-red-600' },
              { label: 'New Sales Leads & Complaints', count: tickets.length, color: 'bg-indigo-600' },
            ].map((row) => {
              const denom = Math.max(
                1,
                campaign.contacts.length,
                history.length,
                tickets.length
              );
              const pct = Math.min(100, Math.round((row.count / denom) * 100));
              return (
                <div key={row.label} className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-700 font-medium">{row.label}</span>
                    <span className="font-mono tabular-nums text-slate-900 font-semibold">
                      {row.count}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-sm bg-slate-100 overflow-hidden">
                    <div
                      className={`h-full ${row.color}`}
                      style={{ width: `${row.count > 0 ? Math.max(4, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Monthly Collection, Zone & Team Performance Report */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Monthly Collection, Zone &amp; Team Report
            </h3>
            <p className="text-xs text-slate-500">
              Monthly promised recovery, call volume, ticket SLA, area breakdown, and technician performance.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="month"
              value={reportMonth}
              onChange={(e) => setReportMonth(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleExportMonthlyCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Export Monthly CSV
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200">
          <div className="p-4">
            <div className="text-xs text-slate-500">Collected Revenue</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-700">
              ৳{monthlyReport.collectedBdt.toLocaleString('en-US')}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              {monthlyReport.verifiedPaymentsCount} verified · bKash ৳{monthlyReport.bkashBdt.toLocaleString('en-US')} · Nagad ৳{monthlyReport.nagadBdt.toLocaleString('en-US')}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500">Promised Recovery</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-sky-700">
              ৳{monthlyReport.promisedTotalBdt.toLocaleString('en-US')}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              {monthlyReport.promisedCount} promised · {monthlyReport.alreadyPaidCount} paid
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500">Monthly Calls &amp; Talk</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
              {monthlyReport.callsCount}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              {monthlyReport.completedCalls} completed · {monthlyReport.talkMin}m talk
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500">Ticket Resolution Rate</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
              {monthlyReport.resolutionRate}%
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              {monthlyReport.resolvedCount} of {monthlyReport.ticketsCount} resolved
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500">Avg Resolution Time</div>
            <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-900">
              {formatDurationShort(monthlyReport.avgResolutionMin)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Across resolved tickets in {monthlyReport.month}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
          <div className="p-5">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-xs font-semibold text-slate-900">
                Zone Breakdown
              </h4>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {monthlyReport.zoneRows.length} areas
              </span>
            </div>
            {monthlyReport.zoneRows.length === 0 ? (
              <p className="py-4 text-xs text-slate-500">
                No tickets logged for {monthlyReport.month} yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                      <th className="py-2 pr-3">Zone / Area</th>
                      <th className="py-2 px-2 text-right">Open</th>
                      <th className="py-2 px-2 text-right">In Prog</th>
                      <th className="py-2 px-2 text-right">Resolved</th>
                      <th className="py-2 pl-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {monthlyReport.zoneRows.slice(0, 12).map((row) => (
                      <tr key={row.zone} className="hover:bg-slate-50/50">
                        <td className="py-2 pr-3 font-medium text-slate-800 truncate max-w-[180px]">
                          {row.zone}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-amber-700">
                          {row.open}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-sky-700">
                          {row.inProgress}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-emerald-700">
                          {row.resolved}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {row.total}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-1.5">
                <Award className="h-3.5 w-3.5 text-amber-600" />
                <h4 className="text-xs font-semibold text-slate-900">
                  Technician Performance Leaderboard
                </h4>
              </div>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {monthlyReport.techRows.length} assignees
              </span>
            </div>
            {monthlyReport.techRows.length === 0 ? (
              <p className="py-4 text-xs text-slate-500">
                No technician assignments recorded in {monthlyReport.month} yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                      <th className="py-2 pr-3">Technician</th>
                      <th className="py-2 px-2 text-right">Assigned</th>
                      <th className="py-2 px-2 text-right">Resolved</th>
                      <th className="py-2 px-2 text-right">Avg Time</th>
                      <th className="py-2 pl-2 text-right">CSAT</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {monthlyReport.techRows.slice(0, 12).map((row, idx) => (
                      <tr key={row.technician} className="hover:bg-slate-50/50">
                        <td className="py-2 pr-3 font-medium text-slate-800 truncate max-w-[180px]">
                          <span className="mr-1.5 font-mono text-[10px] text-slate-400">
                            #{idx + 1}
                          </span>
                          {row.technician}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-700">
                          {row.total}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-emerald-700">
                          {row.resolved}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600">
                          {formatDurationShort(row.avgMin)}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono tabular-nums text-amber-700">
                          {row.avgCsat !== null ? `${row.avgCsat}/5` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Follow-Up & Recovery Queue: Scheduled Callbacks, Missed Calls & Payment Promises */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Follow-Up &amp; Recovery Queue
            </h3>
            <p className="text-xs text-slate-500">
              Schedule callbacks, recover missed calls in 1 click, and follow up on customer payment promises.
            </p>
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 overflow-x-auto">
            <button
              type="button"
              onClick={() => setQueueTab('callbacks')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                queueTab === 'callbacks'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <CalendarClock className="h-3.5 w-3.5" />
              Callbacks ({scheduledCallbacks.length})
            </button>
            <button
              type="button"
              onClick={() => setQueueTab('missed')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                queueTab === 'missed'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <PhoneMissed className="h-3.5 w-3.5" />
              Missed Calls ({missedCalls.length})
            </button>
            <button
              type="button"
              onClick={() => setQueueTab('promises')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                queueTab === 'promises'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Wallet className="h-3.5 w-3.5" />
              Payment Promises ({paymentPromises.length})
            </button>
          </div>
        </div>

        {queueTab === 'callbacks' && (
          <div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleScheduleCallback({
                  phoneNumber: cbPhone,
                  name: cbName,
                  delayMinutes: cbDelayMin,
                  note: cbNote,
                  busyKey: 'cb_form',
                });
              }}
              className="border-b border-slate-100 bg-slate-50/50 px-5 py-3 flex flex-wrap items-end gap-2.5"
            >
              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  Phone Number
                </label>
                <input
                  type="text"
                  value={cbPhone}
                  onChange={(e) => setCbPhone(e.target.value)}
                  placeholder="01711000001"
                  className="mt-1 w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  Name (Optional)
                </label>
                <input
                  type="text"
                  value={cbName}
                  onChange={(e) => setCbName(e.target.value)}
                  placeholder="Customer name"
                  className="mt-1 w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  Call Back In
                </label>
                <select
                  value={cbDelayMin}
                  onChange={(e) => setCbDelayMin(Number(e.target.value))}
                  className="mt-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                >
                  <option value={5}>5 min</option>
                  <option value={15}>15 min</option>
                  <option value={30}>30 min</option>
                  <option value={60}>1 hour</option>
                  <option value={180}>3 hours</option>
                </select>
              </div>
              <div className="flex-1 min-w-[180px]">
                <label className="block text-[11px] font-medium text-slate-600">
                  Note (Optional)
                </label>
                <input
                  type="text"
                  value={cbNote}
                  onChange={(e) => setCbNote(e.target.value)}
                  placeholder="e.g. Busy now, asked to call after lunch"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busyQueueKey === 'cb_form' || !cbPhone.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {busyQueueKey === 'cb_form' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                Schedule Callback
              </button>
            </form>

            {scheduledCallbacks.length === 0 ? (
              <div className="px-6 py-8 text-center text-xs text-slate-500">
                No scheduled callbacks pending. Schedule one above or when a customer asks to call back later during a call.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {scheduledCallbacks.map((contact) => {
                  const busy = busyQueueKey === `call_${contact.id}`;
                  return (
                    <div
                      key={contact.id}
                      className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/50 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">
                            {contact.name}
                          </span>
                          <span className="font-mono text-slate-700">
                            {contact.phoneNumber}
                          </span>
                          {contact.username && contact.username !== '-' && (
                            <span className="font-mono text-slate-500">
                              ({contact.username})
                            </span>
                          )}
                          <span className="text-slate-300">·</span>
                          <span className="font-mono tabular-nums font-medium text-amber-700">
                            {contact.nextRetryAt
                              ? `Scheduled ${formatBstDateTime(contact.nextRetryAt)} BST`
                              : 'Pending Callback'}
                          </span>
                        </div>
                        {contact.lastResult && (
                          <p className="text-slate-600 truncate">
                            {contact.lastResult}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={busy || sipState !== 'registered'}
                        onClick={() => void handleCallCampaignContactNow(contact.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <PhoneOutgoing className="h-3.5 w-3.5 text-emerald-700" />
                        )}
                        Call Now
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {queueTab === 'missed' && (
          <div>
            {missedCalls.length === 0 ? (
              <div className="px-6 py-8 text-center text-xs text-slate-500">
                No missed or unanswered calls recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {missedCalls.map((call) => {
                  const busyDial = busyQueueKey === `missed_dial_${call.id}`;
                  const busySched = busyQueueKey === `missed_sched_${call.id}`;
                  return (
                    <div
                      key={call.id}
                      className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/50 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-slate-900">
                            {call.callerNumber}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="uppercase font-medium text-red-700">
                            {call.status}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {formatBstDateTime(call.startedAt)} BST
                          </span>
                        </div>
                        {(() => {
                          const lastNote =
                            call.transcript?.[call.transcript.length - 1]?.text;
                          return (
                            <p className="text-slate-600 truncate">
                              {call.direction === 'outbound'
                                ? 'Outbound'
                                : 'Inbound'}{' '}
                              · {call.durationSec || 0}s
                              {lastNote ? ` · ${lastNote}` : ''}
                            </p>
                          );
                        })()}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busySched}
                          onClick={() =>
                            void handleScheduleCallback({
                              phoneNumber: call.callerNumber,
                              delayMinutes: 15,
                              note: 'Missed call 15m follow-up',
                              busyKey: `missed_sched_${call.id}`,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {busySched ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CalendarClock className="h-3.5 w-3.5" />
                          )}
                          Schedule 15m
                        </button>
                        <button
                          type="button"
                          disabled={busyDial || sipState !== 'registered'}
                          onClick={() => void handleDialMissedCallback(call)}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {busyDial ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <PhoneOutgoing className="h-3.5 w-3.5" />
                          )}
                          Call Back Now
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {queueTab === 'promises' && (
          <div>
            {paymentPromises.length === 0 ? (
              <div className="px-6 py-8 text-center text-xs text-slate-500">
                No payment promises logged yet. Customers who agree to pay on a call appear here automatically.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {paymentPromises.map((contact) => {
                  const busyMsgRow = busyQueueKey === `promise_msg_${contact.id}`;
                  const busyCall = busyQueueKey === `call_${contact.id}`;
                  const qLinks = buildCustomerQuickLinks({
                    phoneNumber: contact.phoneNumber,
                    customerName: contact.name,
                    username: contact.username !== '-' ? contact.username : undefined,
                    dueAmount: contact.billAmount,
                    messaging: config?.messaging,
                    kind: 'payment',
                  });
                  return (
                    <div
                      key={contact.id}
                      className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/50 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900">
                            {contact.name}
                          </span>
                          <span className="font-mono text-slate-700">
                            {contact.phoneNumber}
                          </span>
                          {contact.billAmount && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="font-mono tabular-nums font-semibold text-emerald-700">
                                Due {contact.billAmount}
                              </span>
                            </>
                          )}
                          {contact.promiseDate && (
                            <>
                              <span className="text-slate-300">·</span>
                              <span className="font-medium text-slate-700">
                                Promise: {contact.promiseDate}
                              </span>
                            </>
                          )}
                        </div>
                        {contact.lastResult && (
                          <p className="text-slate-600 truncate">
                            {contact.lastResult}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {qLinks.waUrl && (
                          <a
                            href={qLinks.waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 whitespace-nowrap"
                          >
                            WA Pay Link
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={busyMsgRow}
                          onClick={() => void handleSendPromiseReminder(contact)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {busyMsgRow ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          Send Reminder
                        </button>
                        <button
                          type="button"
                          disabled={busyCall || sipState !== 'registered'}
                          onClick={() => void handleCallCampaignContactNow(contact.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {busyCall ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <PhoneCall className="h-3.5 w-3.5" />
                          )}
                          Call
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Complaint & Lead Ticket Tracker */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Support Tickets &amp; Sales Leads ({tickets.length})
            </h3>
            <p className="text-xs text-slate-500">
              Track complaints from Open to Resolved (or update live via Telegram inline buttons Start Work / Mark Resolved), and send AI Follow-Up Calls after repair.
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'open', label: 'Open' },
                { id: 'in_progress', label: 'In Progress' },
                { id: 'resolved', label: 'Resolved' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTicketFilter(tab.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  ticketFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {filteredTickets.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-slate-500">
            No tickets in this view yet. Complaints, outages, and sales leads captured during calls appear here automatically.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredTickets.slice(0, 50).map((ticket) => {
              const status = ticket.status || 'open';
              const busy = busyTicketId === ticket.id;
              return (
                <div
                  key={ticket.id}
                  className="px-5 py-4 flex flex-wrap items-start justify-between gap-4 hover:bg-slate-50/50"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`font-semibold uppercase ${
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
                      <span className="text-slate-300">·</span>
                      <span className="font-mono text-slate-700">
                        {ticket.phoneNumber || ticket.callerNumber}
                      </span>
                      {ticket.customerName && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-700">
                            {ticket.customerName}
                          </span>
                        </>
                      )}
                      {ticket.address && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="text-slate-500">{ticket.address}</span>
                        </>
                      )}
                      {ticket.assignedTechnician && (
                        <>
                          <span className="text-slate-300">·</span>
                          <span className="font-medium text-emerald-700">
                            Tech: {ticket.assignedTechnician}
                            {ticket.assignedTechnicianPhone
                              ? ` (${ticket.assignedTechnicianPhone})`
                              : ''}
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">
                      {ticket.summary}
                    </p>
                    {ticket.resolutionNote && (
                      <div className="rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-900">
                        <span className="font-semibold">
                          Resolution{ticket.resolvedBy ? ` (${ticket.resolvedBy})` : ''}:{' '}
                        </span>
                        {ticket.resolutionNote}
                      </div>
                    )}
                    {ticket.resolutionPhotoDataUrl &&
                      /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(
                        ticket.resolutionPhotoDataUrl
                      ) && (
                        <img
                          src={ticket.resolutionPhotoDataUrl}
                          alt="Field tech proof"
                          className="max-h-36 rounded-md border border-slate-200 object-contain bg-white"
                        />
                      )}
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span>
                        Logged {formatBstDateTime(ticket.createdAt)} BST
                        {ticket.followUpCalledAt && (
                          <>
                            {' · '}Follow-up called{' '}
                            {formatBstTime(ticket.followUpCalledAt)} BST
                          </>
                        )}
                      </span>
                      {typeof ticket.csatScore === 'number' && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          <Star className="h-2.5 w-2.5 fill-amber-500 text-amber-500" />
                          CSAT {ticket.csatScore}/5
                        </span>
                      )}
                      {status !== 'resolved' && ticket.completionOtp && (
                        <span className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800">
                          <KeyRound className="h-2.5 w-2.5" />
                          OTP: {ticket.completionOtp}
                        </span>
                      )}
                      {ticket.otpVerified && (
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          OTP Verified
                        </span>
                      )}
                      {Array.isArray(ticket.materialsUsed) &&
                        ticket.materialsUsed.length > 0 &&
                        ticket.materialsUsed.map((mat) => (
                          <span
                            key={`${ticket.id}_${mat.itemId}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-700"
                          >
                            <Package className="h-2.5 w-2.5 text-slate-500" />
                            {mat.name}: {mat.quantity} {mat.unit}
                          </span>
                        ))}
                      {(ticket.reopenedCount || 0) > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                          <RotateCcw className="h-2.5 w-2.5" />
                          Re-opened x{ticket.reopenedCount}
                        </span>
                      )}
                      {(() => {
                        const qLinks = buildCustomerQuickLinks({
                          phoneNumber: ticket.phoneNumber || ticket.callerNumber,
                          customerName: ticket.customerName,
                          ticketId: ticket.id.slice(-6).toUpperCase(),
                          messaging: config?.messaging,
                          kind: 'ticket',
                        });
                        if (!qLinks.waUrl && !qLinks.smsUrl) return null;
                        return (
                          <span className="inline-flex items-center gap-1.5">
                            {qLinks.waUrl && (
                              <a
                                href={qLinks.waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100"
                              >
                                WA Ticket
                              </a>
                            )}
                            {qLinks.smsUrl && (
                              <a
                                href={qLinks.smsUrl}
                                className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                SMS Ticket
                              </a>
                            )}
                          </span>
                        );
                      })()}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select
                      value={status}
                      disabled={busy}
                      onChange={(e) =>
                        void handleUpdateTicketStatus(
                          ticket.id,
                          e.target.value as TicketStatus
                        )
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-slate-900 focus:outline-none"
                    >
                      <option value="open">Open</option>
                      <option value="in_progress">In Progress</option>
                      <option value="resolved">Resolved</option>
                    </select>

                    {status !== 'resolved' &&
                      !isReseller &&
                      (ticket.category === 'sales_lead' ||
                        ticket.category === 'new_connection' ||
                        /new.?conn|sales.?lead/i.test(ticket.category)) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleProvisionLeadTicket(ticket.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          title="Create billing subscriber, push PPPoE secret to MikroTik, send welcome message & resolve lead"
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                          Provision Subscriber
                        </button>
                      )}

                    {status !== 'resolved' &&
                      !isReseller &&
                      (ticket.category === 'sales_lead' ||
                        ticket.category === 'new_connection' ||
                        /new.?conn|sales.?lead/i.test(ticket.category)) && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleProvisionLeadTicket(ticket.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          title="Create billing subscriber, push PPPoE secret to MikroTik, send welcome message & resolve lead"
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Plus className="h-3.5 w-3.5" />
                          )}
                          Provision Subscriber
                        </button>
                      )}

                    {status === 'resolved' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSendTicketCsat(ticket.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        <Star className="h-3.5 w-3.5 text-amber-600" />
                        Send CSAT
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={busy || sipState !== 'registered'}
                      title={
                        sipState !== 'registered'
                          ? 'Register SIP trunk first to place a follow-up call'
                          : 'Place an automated AI follow-up call to verify resolution'
                      }
                      onClick={() => void handleFollowUpCall(ticket.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {busy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <PhoneCall className="h-3.5 w-3.5 text-emerald-700" />
                      )}
                      AI Follow-Up Call
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Unified Multi-Channel Inbox & Human Takeover */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-emerald-700" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Unified Multi-Channel Inbox &amp; Human Takeover ({whatsappInbox.length})
              </h3>
              <p className="text-xs text-slate-500">
                WhatsApp, Website Live Chat &amp; Facebook Messenger messages in one place—auto-replied by your Trained AI with per-chat human takeover.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All Channels' },
                { id: 'whatsapp', label: 'WhatsApp' },
                { id: 'webchat', label: 'Web Chat' },
                { id: 'messenger', label: 'Messenger' },
              ] as const
            ).map((tab) => {
              const active = inboxChannelFilter === tab.id;
              const count = inboxChannelStats.counts[tab.id];
              const unread = inboxChannelStats.unread[tab.id];
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInboxChannelFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      active ? 'text-slate-300' : 'text-slate-400'
                    }`}
                  >
                    {count}
                  </span>
                  {unread > 0 && (
                    <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                      {unread}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {filteredInbox.length === 0 ? (
          <div className="px-6 py-10 text-center text-xs text-slate-500">
            {whatsappInbox.length === 0
              ? 'No incoming conversations yet. Connect WhatsApp QR, share your Web Chat link/widget, or connect Facebook Messenger Webhook in Configuration.'
              : `No conversations in ${inboxChannelFilter} yet.`}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[380px] max-h-[520px]">
            {/* Thread sidebar */}
            <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 overflow-y-auto divide-y divide-slate-100">
              {filteredInbox.map((thread) => {
                const isActive = activeWaThread?.threadId === thread.threadId;
                const ch = resolveThreadChannel(thread);
                const channelBadgeLabel =
                  ch === 'webchat'
                    ? 'Web'
                    : ch === 'messenger'
                      ? 'Messenger'
                      : 'WhatsApp';
                const channelBadgeClass = isActive
                  ? 'bg-white/15 text-white'
                  : ch === 'webchat'
                    ? 'bg-sky-50 text-sky-700 border border-sky-200'
                    : ch === 'messenger'
                      ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200';
                return (
                  <button
                    key={thread.threadId}
                    type="button"
                    onClick={() => void handleSelectWaThread(thread)}
                    className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                      isActive ? 'bg-slate-900 text-white' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold shrink-0 ${channelBadgeClass}`}
                        >
                          {channelBadgeLabel}
                        </span>
                        <span className="text-xs font-semibold truncate">
                          {thread.customerName}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {thread.aiPaused && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              isActive
                                ? 'bg-amber-400 text-slate-950'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            AI Paused
                          </span>
                        )}
                        {(thread.unreadCount || 0) > 0 && (
                          <span className="rounded-full bg-emerald-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                            {thread.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                    <div
                      className={`mt-0.5 font-mono text-[11px] truncate ${
                        isActive ? 'text-slate-300' : 'text-slate-500'
                      }`}
                    >
                      {thread.phoneNumber}
                      {thread.username ? ` · ${thread.username}` : ''}
                    </div>
                    <p
                      className={`mt-1 text-[11px] truncate ${
                        isActive ? 'text-slate-300' : 'text-slate-600'
                      }`}
                    >
                      {thread.lastMessagePreview}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* Active Conversation */}
            <div className="lg:col-span-8 flex flex-col bg-slate-50/40 min-h-[340px]">
              {activeWaThread ? (
                <>
                  {(() => {
                    const activeCh = resolveThreadChannel(activeWaThread);
                    const chLabel =
                      activeCh === 'webchat'
                        ? 'Web Chat'
                        : activeCh === 'messenger'
                          ? 'Facebook Messenger'
                          : 'WhatsApp';
                    return (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
                          <div>
                            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  activeCh === 'webchat'
                                    ? 'bg-sky-50 text-sky-700 border border-sky-200'
                                    : activeCh === 'messenger'
                                      ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                }`}
                              >
                                {chLabel}
                              </span>
                              <span>{activeWaThread.customerName}</span>
                              <span className="font-mono font-normal text-slate-500">
                                ({activeWaThread.phoneNumber})
                              </span>
                            </div>
                            {activeWaThread.username && (
                              <div className="font-mono text-[11px] text-slate-500 mt-0.5">
                                PPPoE: {activeWaThread.username}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={busyWaPause}
                            onClick={() =>
                              void handleToggleWaAiPause(
                                activeWaThread.threadId,
                                !activeWaThread.aiPaused
                              )
                            }
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 ${
                              activeWaThread.aiPaused
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                : 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                            }`}
                          >
                            {activeWaThread.aiPaused ? (
                              <>
                                <Play className="h-3.5 w-3.5" />
                                Resume AI Bot
                              </>
                            ) : (
                              <>
                                <Pause className="h-3.5 w-3.5" />
                                Pause AI (Human Takeover)
                              </>
                            )}
                          </button>
                        </div>

                        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 max-h-[360px]">
                          {activeWaThread.messages.map((m) => {
                            const isCust = m.sender === 'customer';
                            const safeImgSrc =
                              m.mediaDataUrl &&
                              /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(
                                m.mediaDataUrl
                              )
                                ? m.mediaDataUrl
                                : null;

                            return (
                              <div
                                key={m.id}
                                className={`flex flex-col ${
                                  isCust ? 'items-start' : 'items-end'
                                }`}
                              >
                                <div
                                  className={`max-w-[82%] rounded-xl px-3.5 py-2 text-xs space-y-1.5 ${
                                    isCust
                                      ? 'border border-slate-200 bg-white text-slate-900'
                                      : m.sender === 'staff'
                                        ? 'bg-slate-900 text-white'
                                        : 'border border-emerald-200 bg-emerald-50 text-slate-900'
                                  }`}
                                >
                                  <div
                                    className={`flex items-center justify-between gap-3 text-[10px] font-semibold ${
                                      m.sender === 'staff'
                                        ? 'text-slate-300'
                                        : isCust
                                          ? 'text-slate-500'
                                          : 'text-emerald-700'
                                    }`}
                                  >
                                    <span>
                                      {isCust
                                        ? activeWaThread.customerName
                                        : m.sender === 'staff'
                                          ? 'Staff (Manual)'
                                          : 'AI Bot'}
                                    </span>
                                    <span className="font-mono font-normal">
                                      {formatBstTime(m.timestamp, false)}
                                    </span>
                                  </div>
                                  {safeImgSrc && (
                                    <img
                                      src={safeImgSrc}
                                      alt="Customer attachment"
                                      className="max-h-56 rounded-lg border border-slate-200/60 object-contain bg-white"
                                    />
                                  )}
                                  {m.text && (
                                    <p className="whitespace-pre-wrap leading-relaxed">
                                      {m.text}
                                    </p>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <form
                          onSubmit={handleSendWaReply}
                          className="border-t border-slate-200 bg-white p-3 flex items-center gap-2"
                        >
                          <input
                            type="text"
                            value={waReplyText}
                            onChange={(e) => setWaReplyText(e.target.value)}
                            placeholder={`Write a manual ${chLabel} reply...`}
                            className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:bg-white focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={busyWaReply || !waReplyText.trim()}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                          >
                            {busyWaReply ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            Reply
                          </button>
                        </form>
                      </>
                    );
                  })()}
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* bKash / Nagad Auto Payment Verify & MikroTik Auto-Reconnect */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-emerald-700" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                bKash / Nagad Auto Payment Verify &amp; MikroTik Reconnect ({payments.length})
              </h3>
              <p className="text-xs text-slate-500">
                Matches customer TrxIDs from WhatsApp/Voice against forwarded bKash/Nagad cash-in SMS ({paymentSmsInbox.length} SMS buffered) and re-enables PPPoE lines.
              </p>
            </div>
          </div>
        </div>

        {/* Manual TrxID + SMS Cash-In Tester forms */}
        <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/50">
          <form onSubmit={handleSubmitManualPayment} className="p-4 space-y-2.5">
            <div className="text-xs font-semibold text-slate-800">
              Add Customer TrxID Claim (Auto-matches against SMS pool)
            </div>
            <div className="flex flex-wrap gap-2">
              <select
                value={manualProvider}
                onChange={(e) =>
                  setManualProvider(e.target.value as PaymentProvider)
                }
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
              >
                <option value="bkash">bKash</option>
                <option value="nagad">Nagad</option>
                <option value="rocket">Rocket</option>
              </select>
              <input
                type="text"
                value={manualTrxId}
                onChange={(e) => setManualTrxId(e.target.value)}
                placeholder="TrxID (e.g. BGH4X92K10)"
                className="w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs uppercase text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="number"
                value={manualAmount}
                onChange={(e) => setManualAmount(e.target.value)}
                placeholder="Amount ৳"
                className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                value={manualUsername}
                onChange={(e) => setManualUsername(e.target.value)}
                placeholder="PPPoE username"
                className="w-32 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                value={manualPhone}
                onChange={(e) => setManualPhone(e.target.value)}
                placeholder="Phone (017...)"
                className="w-32 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busyManualPay || !manualTrxId.trim()}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {busyManualPay ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                Submit
              </button>
            </div>
          </form>

          <form onSubmit={handleIngestSms} className="p-4 space-y-2.5">
            <div className="text-xs font-semibold text-slate-800">
              Paste / Test bKash or Nagad Cash-In SMS
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={smsPasteText}
                onChange={(e) => setSmsPasteText(e.target.value)}
                placeholder="e.g. You have received Tk 800.00 from 01711000001. TrxID BGH4X92K10..."
                className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busySmsIngest || !smsPasteText.trim()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-900 bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {busySmsIngest ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                Parse SMS
              </button>
            </div>
          </form>
        </div>

        {payments.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs text-slate-500">
            No payment TrxID claims yet. Customers sending TrxIDs over WhatsApp, Voice Call, or screenshot will appear here automatically.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
            {payments.slice(0, 60).map((p) => {
              const busyPay = busyPaymentId === p.id;
              return (
                <div
                  key={p.id}
                  className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/60 text-xs"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-800">
                        {p.provider}
                      </span>
                      <span className="font-mono font-bold text-slate-900">
                        {p.trxId}
                      </span>
                      {p.amount ? (
                        <span className="font-mono font-semibold text-emerald-700">
                          ৳{p.amount}
                        </span>
                      ) : null}
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                          p.status === 'reconnected'
                            ? 'bg-emerald-100 text-emerald-800'
                            : p.status === 'verified'
                              ? 'bg-sky-100 text-sky-800'
                              : p.status === 'rejected'
                                ? 'bg-red-100 text-red-700'
                                : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {p.status}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        via {p.source} · {formatBstDateTime(p.createdAt)} BST
                      </span>
                    </div>

                    <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-2">
                      {p.customerName && (
                        <span className="font-medium text-slate-800">
                          {p.customerName}
                        </span>
                      )}
                      {p.customerPhone && (
                        <span className="font-mono">{p.customerPhone}</span>
                      )}
                      {p.username && (
                        <span className="font-mono text-slate-700">
                          PPPoE: {p.username}
                        </span>
                      )}
                      {p.mikrotikMessage && (
                        <span className="text-emerald-700">
                          · {p.mikrotikMessage}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {(p.status === 'verified' || p.status === 'reconnected') && (
                      <button
                        type="button"
                        disabled={downloadingPdfId === p.id}
                        onClick={() => void handleDownloadPaymentPdf(p.id, p.trxId)}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                      >
                        {downloadingPdfId === p.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <FileText className="h-3 w-3 text-emerald-700" />
                        )}
                        Receipt PDF
                      </button>
                    )}

                    {p.status !== 'reconnected' && p.status !== 'rejected' && (
                      <>
                        <input
                          type="text"
                          value={pppoeOverrideByPayId[p.id] ?? p.username ?? ''}
                          onChange={(e) =>
                            setPppoeOverrideByPayId((prev) => ({
                              ...prev,
                              [p.id]: e.target.value,
                            }))
                          }
                          placeholder="PPPoE username"
                          className="w-28 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 focus:border-slate-900 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={busyPay}
                          onClick={() => void handleVerifyReconnectPayment(p)}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {busyPay ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          Verify &amp; Reconnect
                        </button>
                        <button
                          type="button"
                          disabled={busyPay}
                          onClick={() => void handleRejectPayment(p.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                        >
                          <XCircle className="h-3 w-3" />
                          Reject
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Targeted Broadcast Campaign (Anti-Ban Delay) */}
      {!isReseller && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-slate-800" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Targeted Broadcast Campaign (Anti-Ban Delay)
                </h3>
                <p className="text-xs text-slate-500">
                  Send segmented billing reminders, festival wishes, or maintenance notices across WhatsApp, Messenger, or SMS with randomized jitter.
                </p>
              </div>
            </div>
            {broadcast && broadcast.status !== 'idle' && (
              <div className="font-mono text-xs tabular-nums text-slate-700">
                Status:{' '}
                <span className="font-semibold uppercase text-emerald-700">
                  {broadcast.status}
                </span>{' '}
                · {broadcast.sent}/{broadcast.total} sent
                {broadcast.failed > 0
                  ? ` · ${broadcast.failed} failed`
                  : ''}
              </div>
            )}
          </div>

          <form onSubmit={handleStartBroadcast} className="p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  Channel
                </label>
                <select
                  value={bcChannel}
                  onChange={(e) =>
                    setBcChannel(e.target.value as BroadcastChannel)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                >
                  <option value="whatsapp">WhatsApp (QR / Webhook)</option>
                  <option value="messenger">Facebook Messenger Threads</option>
                  <option value="sms">Android SIM SMS Gateway</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  Target Segment
                </label>
                <select
                  value={bcAudience}
                  onChange={(e) =>
                    setBcAudience(e.target.value as BroadcastAudience)
                  }
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                >
                  <option value="expiring_soon">
                    Expiring Soon (&lt;= 3 days)
                  </option>
                  <option value="expired">Expired Subscribers</option>
                  <option value="active">Active Subscribers</option>
                  <option value="zone">Specific Zone / Area</option>
                  <option value="all">All Synced Subscribers</option>
                </select>
              </div>

              {bcAudience === 'zone' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600">
                    Zone Name Filter
                  </label>
                  <input
                    type="text"
                    required
                    value={bcZone}
                    onChange={(e) => setBcZone(e.target.value)}
                    placeholder="e.g. Badda"
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-[11px] font-medium text-slate-600">
                  Anti-Ban Delay: <span className="font-mono">{bcDelaySec}s</span>
                </label>
                <input
                  type="range"
                  min={3}
                  max={25}
                  value={bcDelaySec}
                  onChange={(e) => setBcDelaySec(Number(e.target.value))}
                  className="mt-2.5 w-full accent-slate-900"
                />
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label className="text-[11px] font-medium text-slate-600">
                  Message Template
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    '{name}',
                    '{username}',
                    '{due}',
                    '{expiredDate}',
                    '{bkash}',
                    '{nagad}',
                  ].map((token) => (
                    <button
                      key={token}
                      type="button"
                      onClick={() =>
                        setBcTemplate((prev) => `${prev}${prev ? ' ' : ''}${token}`)
                      }
                      className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      +{token}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                rows={3}
                required
                value={bcTemplate}
                onChange={(e) => setBcTemplate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>

            {broadcast && broadcast.status === 'running' && (
              <div className="space-y-1.5">
                <div className="h-2 w-full rounded-sm bg-slate-100 overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all"
                    style={{
                      width: `${
                        broadcast.total > 0
                          ? Math.min(
                              100,
                              Math.round(
                                ((broadcast.sent + broadcast.failed) /
                                  broadcast.total) *
                                  100
                              )
                            )
                          : 0
                      }%`,
                    }}
                  />
                </div>
                <div className="text-[11px] text-slate-500">
                  Sending... {broadcast.sent + broadcast.failed} of{' '}
                  {broadcast.total} processed.
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5">
              {broadcast?.status === 'running' ? (
                <button
                  type="button"
                  disabled={busyBroadcast}
                  onClick={() => void handleStopBroadcast()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop Broadcast
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={busyBroadcast || !bcTemplate.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {busyBroadcast ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  Start Broadcast
                </button>
              )}
              {broadcast?.lastError && (
                <span className="text-xs text-red-600">{broadcast.lastError}</span>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Customer WhatsApp & SMS Log + Manual Send */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-emerald-700" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Customer WhatsApp &amp; SMS Log ({messages.length})
              </h3>
              <p className="text-xs text-slate-500">
                {waSession?.state === 'connected'
                  ? `WhatsApp QR connected (${waSession.phoneNumber || 'linked device'}) — WhatsApp messages send automatically.`
                  : 'Link WhatsApp via QR in Configuration for direct delivery, or use 1-click WhatsApp & SMS links.'}
              </p>
            </div>
          </div>

          {messages.length > 0 && (
            <button
              type="button"
              disabled={busyClearMsgs}
              onClick={() => void handleClearMessages()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear Log
            </button>
          )}
        </div>

        <form
          onSubmit={handleSendQuickMessage}
          className="border-b border-slate-100 bg-slate-50/50 px-5 py-3.5 flex flex-wrap items-end gap-2.5"
        >
          <div>
            <label className="block text-[11px] font-medium text-slate-600">
              Channel
            </label>
            <select
              value={msgChannel}
              onChange={(e) =>
                setMsgChannel(e.target.value as CustomerMessageChannel)
              }
              className="mt-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
            >
              <option value="whatsapp">WhatsApp</option>
              <option value="sms">SMS</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600">
              Phone Number
            </label>
            <input
              type="text"
              value={msgPhone}
              onChange={(e) => setMsgPhone(e.target.value)}
              placeholder="017XXXXXXXX"
              className="mt-1 w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600">
              Name (Optional)
            </label>
            <input
              type="text"
              value={msgName}
              onChange={(e) => setMsgName(e.target.value)}
              placeholder="Customer name"
              className="mt-1 w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <div className="flex-1 min-w-[220px]">
            <div className="flex items-center justify-between">
              <label className="block text-[11px] font-medium text-slate-600">
                Message (leave blank for default payment template)
              </label>
              <button
                type="button"
                onClick={() =>
                  setMsgText(
                    renderCustomerTemplate(
                      config?.messaging?.paymentMessageTemplate ||
                        getDefaultPaymentTemplate(),
                      {
                        name: msgName.trim() || 'Customer',
                        phone: msgPhone.trim(),
                        bkash: config?.messaging?.bkashMerchantNumber || '-',
                        nagad: config?.messaging?.nagadNumber || '-',
                      }
                    )
                  )
                }
                className="text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Fill Template
              </button>
            </div>
            <input
              type="text"
              value={msgText}
              onChange={(e) => setMsgText(e.target.value)}
              placeholder="Custom message or blank to auto-fill bKash/Nagad template..."
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busyMsg || !msgPhone.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            {busyMsg ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            Send / Log
          </button>
        </form>

        {messages.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs text-slate-500">
            No customer WhatsApp or SMS messages logged yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {messages.slice(0, 60).map((m) => (
              <div
                key={m.id}
                className="px-5 py-3 flex flex-wrap items-start justify-between gap-3 hover:bg-slate-50/50 text-xs"
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold uppercase text-slate-900">
                      {m.channel === 'whatsapp' ? 'WA' : 'SMS'}
                    </span>
                    <span className="text-slate-300">·</span>
                    <span className="font-medium text-slate-900">
                      {m.customerName}
                    </span>
                    <span className="font-mono text-slate-600">
                      {m.phoneNumber}
                    </span>
                    {m.username && (
                      <span className="font-mono text-slate-500">
                        ({m.username})
                      </span>
                    )}
                    <span className="text-slate-300">·</span>
                    <span
                      className={`font-semibold uppercase text-[11px] ${
                        m.status === 'sent'
                          ? 'text-emerald-700'
                          : m.status === 'failed'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {m.status}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatBstDateTime(m.createdAt)} BST
                    </span>
                  </div>
                  <p className="text-slate-700 leading-relaxed">{m.text}</p>
                  {m.error && (
                    <div className="text-[11px] text-red-600">{m.error}</div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {m.waUrl && (
                    <a
                      href={m.waUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                    >
                      Open WA
                    </a>
                  )}
                  {m.smsUrl && (
                    <a
                      href={m.smsUrl}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Open SMS
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* DND Blacklist + Recording Storage & Billing Webhook */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* DND Manager */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Ban className="h-4 w-4 text-red-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              DND / Do-Not-Call Blacklist ({dndNumbers.length})
            </h3>
          </div>
          <p className="text-xs text-slate-500">
            Numbers listed here are automatically skipped during sheet imports and outbound calling. Customers who say “ar call diben na” are added here automatically.
          </p>

          <form onSubmit={handleAddDnd} className="flex gap-2">
            <input
              type="text"
              value={dndInput}
              onChange={(e) => setDndInput(e.target.value)}
              placeholder="01711000000"
              className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busyDnd || !dndInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Block Number
            </button>
          </form>

          {dndNumbers.length === 0 ? (
            <p className="text-xs text-slate-400">No blocked numbers yet.</p>
          ) : (
            <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {dndNumbers.map((phone) => (
                <div
                  key={phone}
                  className="flex items-center justify-between px-3 py-2 text-xs"
                >
                  <span className="font-mono text-slate-800">{phone}</span>
                  <button
                    type="button"
                    disabled={busyDnd}
                    onClick={() => void handleRemoveDnd(phone)}
                    className="inline-flex items-center gap-1 text-slate-500 hover:text-red-700 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Storage & Billing Webhook */}
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-slate-700" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Recording Storage &amp; Auto-Cleanup
                </h3>
              </div>
              <span className="font-mono text-xs text-slate-600">
                {storageStats
                  ? `${storageStats.count} WAV · ${(storageStats.totalBytes / (1024 * 1024)).toFixed(2)} MB`
                  : 'Loading...'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Recordings older than{' '}
              <span className="font-semibold text-slate-800">
                {config?.recordingRetentionDays || 30} days
              </span>{' '}
              are auto-cleaned to protect disk space. Adjust retention days in Configuration.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleDownloadBackupZip}
                disabled={busyBackupZip || !storageStats?.count}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                {busyBackupZip ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                Download Recordings ZIP
              </button>
              <button
                type="button"
                onClick={handleCleanupRecordings}
                disabled={busyCleanup}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                {busyCleanup ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                Clean Expired Now
              </button>
            </div>
          </div>

          {!isReseller && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Webhook className="h-4 w-4 text-slate-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    ISP Billing Panel Webhook Sync
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={handleRotateWebhookSecret}
                  disabled={rotatingWebhook}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  Rotate Token
                </button>
              </div>
              <p className="text-xs text-slate-500">
                Connect MikroTik, SmartISP, or your billing panel to auto-mark paid customers so they are skipped from calling immediately.
              </p>
              <div className="space-y-2 text-xs">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={webhookEndpoint}
                    className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() => copyText(webhookEndpoint, 'url')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedKey === 'url' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    URL
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={webhookSecret}
                    className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() => copyText(webhookSecret, 'token')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedKey === 'token' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Token
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={smsWebhookEndpoint}
                    className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() => copyText(smsWebhookEndpoint, 'sms_url')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedKey === 'sms_url' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    SMS URL
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-[11px] text-slate-100">
{`POST ${webhookEndpoint}
Header: x-billing-token: <YOUR_TOKEN>
Body:   { "action": "mark_paid", "phoneNumber": "01711000001" }

# Android SMS Forwarder Webhook (bKash / Nagad Cash-In):
POST ${smsWebhookEndpoint}
Header: x-billing-token: <YOUR_TOKEN>
Body:   { "rawText": "You have received Tk 800.00 from 017... TrxID BGH4X92K10", "sender": "bKash" }`}
                </pre>
              </div>
            </div>
          )}

          {/* Customer Self-Service Portal Link */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Customer Self-Service Portal Link
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Subscribers check live ONU/bill status, submit TrxIDs, download PDF money receipts, and report issues via phone/PPPoE lookup.
                </p>
              </div>
              <a
                href={publicPortalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Portal
              </a>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <input
                type="text"
                readOnly
                value={publicPortalUrl}
                className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700"
              />
              <button
                type="button"
                onClick={() => copyText(publicPortalUrl, 'portal_url')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {copiedKey === 'portal_url' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                Copy Link
              </button>
            </div>
          </div>

          {/* Public New Connection Booking & Coverage Check Link */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Public New Connection &amp; Coverage Link
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Share on Facebook Page or WhatsApp auto-replies. Leads create Sales Lead tickets &amp; alert Telegram automatically.
                </p>
              </div>
              <a
                href={publicBookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Page
              </a>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <input
                type="text"
                readOnly
                value={publicBookingUrl}
                className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] text-slate-700"
              />
              <button
                type="button"
                onClick={() => copyText(publicBookingUrl, 'booking_url')}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {copiedKey === 'booking_url' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                Copy Link
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Field Technician Cable / ONU Stock Inventory */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-2">
            <Package className="h-4 w-4 text-slate-700" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Field Technician Material &amp; ONU Stock Inventory ({inventory.length})
              </h3>
              <p className="text-xs text-slate-500">
                Track fiber drop cable, ONU devices, patch cords &amp; splitters. Quantities auto-deduct when technicians record materials used on their mobile job page.
              </p>
            </div>
          </div>
        </div>

        {!isReseller && (
          <form
            onSubmit={handleSaveInventoryItem}
            className="border-b border-slate-100 bg-slate-50/50 px-5 py-3 flex flex-wrap items-end gap-2.5"
          >
            <div className="flex-1 min-w-[180px]">
              <label className="block text-[11px] font-medium text-slate-600">
                Item Name
              </label>
              <input
                type="text"
                value={invName}
                onChange={(e) => setInvName(e.target.value)}
                placeholder="e.g. Drop Fiber Cable (2-Core)"
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600">
                Unit
              </label>
              <input
                type="text"
                value={invUnit}
                onChange={(e) => setInvUnit(e.target.value)}
                placeholder="meters / pcs"
                className="mt-1 w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600">
                Stock Qty
              </label>
              <input
                type="number"
                min={0}
                value={invQty}
                onChange={(e) => setInvQty(e.target.value)}
                className="mt-1 w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600">
                Low Alert
              </label>
              <input
                type="number"
                min={0}
                value={invMin}
                onChange={(e) => setInvMin(e.target.value)}
                className="mt-1 w-20 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={busyInvId === 'create' || !invName.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {busyInvId === 'create' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Add Stock Item
            </button>
          </form>
        )}

        {inventory.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs text-slate-500">
            No stock items tracked yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="px-5 py-2.5">Material / Device</th>
                  <th className="px-3 py-2.5 text-right">Available</th>
                  <th className="px-3 py-2.5 text-right">Low Alert</th>
                  <th className="px-5 py-2.5 text-right">Quick Stock Adjust</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {inventory.map((item) => {
                  const isLow = item.quantity <= item.minAlert;
                  const busy = busyInvId === item.id;
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/50">
                      <td className="px-5 py-2.5 font-medium text-slate-900">
                        <div className="flex items-center gap-2">
                          <span>{item.name}</span>
                          {isLow && (
                            <span className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">
                              Low Stock
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-mono tabular-nums font-semibold ${
                          isLow ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {item.quantity} {item.unit}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-500">
                        {item.minAlert} {item.unit}
                      </td>
                      <td className="px-5 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {(item.unit.toLowerCase().includes('meter')
                            ? [-50, -10, 50, 100]
                            : [-5, -1, 1, 5]
                          ).map((delta) => (
                            <button
                              key={delta}
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleAdjustInventory(item.id, delta)
                              }
                              className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                            >
                              {delta > 0 ? `+${delta}` : delta}
                            </button>
                          ))}
                          {!isReseller && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleDeleteInventoryItem(item.id)
                              }
                              title="Remove item"
                              className="ml-1 rounded border border-slate-200 p-1 text-red-600 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function KpiCell({
  label,
  value,
  tone = 'text-slate-900',
}: {
  label: string;
  value: string | number;
  tone?: string;
}) {
  return (
    <div className="p-4">
      <div className="text-[11px] font-medium text-slate-500">{label}</div>
      <div className={`mt-1 font-mono text-lg font-semibold tabular-nums ${tone}`}>
        {value}
      </div>
    </div>
  );
}
