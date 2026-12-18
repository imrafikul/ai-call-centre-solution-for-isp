import { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  Clock,
  Download,
  FileSpreadsheet,
  Link2,
  Loader2,
  MessageSquare,
  Mic,
  Pause,
  PhoneCall,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Send,
  Square,
  Star,
  Trash2,
  Upload,
  UserMinus,
  X,
} from 'lucide-react';
import type {
  CallOutcomeTag,
  CampaignContactStatus,
  CampaignMode,
  CampaignSchedule,
  CampaignState,
  PublicAgentConfig,
  SipRegistrationState,
  SmartIspSyncSummary,
} from '../../shared/types.ts';
import { RecordingPlayer } from './RecordingPlayer.tsx';
import { IspBillingConnectCard } from './IspBillingConnectCard.tsx';
import { formatBstDateTime, formatBstTime } from '../../shared/dateTime.ts';
import { buildCustomerQuickLinks } from '../../shared/messagingLinks.ts';

interface OutboundCampaignViewProps {
  campaign: CampaignState;
  config: PublicAgentConfig | null;
  smartIspSync: SmartIspSyncSummary | null;
  sipState: SipRegistrationState;
  accountExpired: boolean;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onCampaignUpdated: (next: CampaignState) => void;
  onConfigUpdated: (next: PublicAgentConfig) => void;
  onPreviewContact: (contactId: string) => void;
}

const DEFAULT_SCHEDULE: CampaignSchedule = {
  enabled: false,
  startTime: '16:00',
  endTime: '20:00',
  timezone: 'Asia/Dhaka',
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  autoStartOnUpload: false,
  holidays: [],
};

const CAMPAIGN_MODE_OPTIONS: Array<{
  id: CampaignMode;
  label: string;
  defaultTemplate: string;
}> = [
  {
    id: 'billing_reminder',
    label: 'Billing Reminder',
    defaultTemplate:
      'Politely inform the customer that their monthly internet bill is due or expired, mention their username and due date, and ask when they will pay.',
  },
  {
    id: 'package_upgrade',
    label: 'Package Upgrade Offer',
    defaultTemplate:
      'Offer the customer a high-speed fiber package upgrade with special loyal-customer pricing and ask if our sales team can activate it.',
  },
  {
    id: 'winback',
    label: 'Win-Back Disconnected',
    defaultTemplate:
      'Politely ask why the customer stopped using our internet service and offer a special reconnection discount with free line check.',
  },
  {
    id: 'feedback_survey',
    label: 'Service Feedback Survey',
    defaultTemplate:
      'Ask the customer briefly how their internet speed and support experience has been this month and note any issue for our team.',
  },
  {
    id: 'left_exit_review',
    label: 'Left Customer Exit Review & Telegram',
    defaultTemplate:
      'Politely ask the former customer why they discontinued our internet service, request an honest 1-to-5 review/feedback and reconnect interest, then log the outcome (automatically sent to Telegram).',
  },
];

const DAY_LABELS = [
  { id: 0, short: 'Sun' },
  { id: 1, short: 'Mon' },
  { id: 2, short: 'Tue' },
  { id: 3, short: 'Wed' },
  { id: 4, short: 'Thu' },
  { id: 5, short: 'Fri' },
  { id: 6, short: 'Sat' },
];

const TIMEZONE_OPTIONS = [
  { value: 'Asia/Dhaka', label: 'Bangladesh (Asia/Dhaka, GMT+6)' },
  { value: 'Asia/Kolkata', label: 'India (Asia/Kolkata, GMT+5:30)' },
  { value: 'Asia/Dubai', label: 'UAE (Asia/Dubai, GMT+4)' },
  { value: 'Asia/Riyadh', label: 'Saudi Arabia (Asia/Riyadh, GMT+3)' },
  { value: 'Europe/London', label: 'UK (Europe/London)' },
  { value: 'America/New_York', label: 'US Eastern (America/New_York)' },
  { value: 'UTC', label: 'UTC (GMT+0)' },
];

const SCHEDULE_PRESETS = [
  { label: '4:00 PM – 8:00 PM', startTime: '16:00', endTime: '20:00' },
  { label: '10:00 AM – 6:00 PM', startTime: '10:00', endTime: '18:00' },
  { label: '9:00 AM – 9:00 PM', startTime: '09:00', endTime: '21:00' },
];

export function OutboundCampaignView({
  campaign,
  config,
  smartIspSync,
  sipState,
  accountExpired,
  authFetch,
  onCampaignUpdated,
  onConfigUpdated,
  onPreviewContact,
}: OutboundCampaignViewProps) {
  const effectiveSchedule = campaign.schedule || DEFAULT_SCHEDULE;

  const [replaceExisting, setReplaceExisting] = useState(true);
  const [maxDaysFilter, setMaxDaysFilter] = useState<string>('all');
  const [uploading, setUploading] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [confirmRemoveSheet, setConfirmRemoveSheet] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [campaignMode, setCampaignMode] = useState<CampaignMode>(
    campaign.campaignMode || 'billing_reminder'
  );
  const [maxRetries, setMaxRetries] = useState(
    String(campaign.maxRetries ?? 2)
  );
  const [retryDelayMin, setRetryDelayMin] = useState(
    String(campaign.retryDelayMin ?? 30)
  );
  const [delaySec, setDelaySec] = useState(String(campaign.delayBetweenCallsSec));
  const [ringTimeoutSec, setRingTimeoutSec] = useState(String(campaign.ringTimeoutSec));
  const [reminderTemplate, setReminderTemplate] = useState(campaign.reminderTemplate);
  const [scheduleEnabled, setScheduleEnabled] = useState(effectiveSchedule.enabled);
  const [startTime, setStartTime] = useState(effectiveSchedule.startTime);
  const [endTime, setEndTime] = useState(effectiveSchedule.endTime);
  const [timezone, setTimezone] = useState(effectiveSchedule.timezone);
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>(effectiveSchedule.daysOfWeek);
  const [holidays, setHolidays] = useState<string[]>(effectiveSchedule.holidays || []);
  const [holidayInput, setHolidayInput] = useState('');
  const [autoStartOnUpload, setAutoStartOnUpload] = useState(
    effectiveSchedule.autoStartOnUpload
  );
  const [googleSheetUrl, setGoogleSheetUrl] = useState(
    campaign.googleSheetUrl || ''
  );
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savedSettings, setSavedSettings] = useState(false);

  const [manualName, setManualName] = useState('');
  const [manualUsername, setManualUsername] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualExpiredDate, setManualExpiredDate] = useState('');
  const [manualAmount, setManualAmount] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'pending' | 'completed' | 'retryable'
  >('all');

  const [callingNowId, setCallingNowId] = useState<string | null>(null);
  const [showLeftPastePanel, setShowLeftPastePanel] = useState(false);
  const [leftPasteText, setLeftPasteText] = useState('');
  const [loadingLeftCustomers, setLoadingLeftCustomers] = useState(false);
  const [sendingReviewId, setSendingReviewId] = useState<string | null>(null);
  const [sendingAllReviews, setSendingAllReviews] = useState(false);
  const [showCallbackForm, setShowCallbackForm] = useState(false);
  const [cbName, setCbName] = useState('');
  const [cbPhone, setCbPhone] = useState('');
  const [cbDelayMin, setCbDelayMin] = useState('15');
  const [cbNote, setCbNote] = useState('');
  const [schedulingCallback, setSchedulingCallback] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setCampaignMode(campaign.campaignMode || 'billing_reminder');
    setMaxRetries(String(campaign.maxRetries ?? 2));
    setRetryDelayMin(String(campaign.retryDelayMin ?? 30));
    setDelaySec(String(campaign.delayBetweenCallsSec));
    setRingTimeoutSec(String(campaign.ringTimeoutSec));
    setReminderTemplate(campaign.reminderTemplate);
    if (campaign.googleSheetUrl) {
      setGoogleSheetUrl(campaign.googleSheetUrl);
    }
  }, [
    campaign.campaignMode,
    campaign.maxRetries,
    campaign.retryDelayMin,
    campaign.delayBetweenCallsSec,
    campaign.ringTimeoutSec,
    campaign.reminderTemplate,
    campaign.googleSheetUrl,
  ]);

  useEffect(() => {
    const s = campaign.schedule || DEFAULT_SCHEDULE;
    setScheduleEnabled(s.enabled);
    setStartTime(s.startTime);
    setEndTime(s.endTime);
    setTimezone(s.timezone);
    setDaysOfWeek(s.daysOfWeek);
    setHolidays(s.holidays || []);
    setAutoStartOnUpload(s.autoStartOnUpload);
  }, [
    campaign.schedule?.enabled,
    campaign.schedule?.startTime,
    campaign.schedule?.endTime,
    campaign.schedule?.timezone,
    campaign.schedule?.autoStartOnUpload,
    JSON.stringify(campaign.schedule?.daysOfWeek || []),
    JSON.stringify(campaign.schedule?.holidays || []),
  ]);

  const toggleDay = (dayId: number) => {
    setDaysOfWeek((prev) => {
      if (prev.includes(dayId)) {
        if (prev.length === 1) return prev; // Keep at least 1 day selected
        return prev.filter((d) => d !== dayId);
      }
      return [...prev, dayId].sort((a, b) => a - b);
    });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    setConfirmRemoveSheet(false);

    try {
      const base64 = await readFileAsBase64(file);
      const res = await authFetch('/api/campaign/import', {
        method: 'POST',
        body: JSON.stringify({
          fileName: file.name,
          fileBase64: base64,
          replaceExisting,
          maxRemainingDays:
            maxDaysFilter === 'all' ? null : Number(maxDaysFilter),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to import spreadsheet.');
      }
      onCampaignUpdated(data.campaign as CampaignState);
      const details: string[] = [];
      if (data.skippedRows > 0) {
        details.push(`${data.skippedRows} invalid/placeholder rows skipped`);
      }
      if (data.filteredOutRows > 0) {
        details.push(`${data.filteredOutRows} excluded by R.Days filter`);
      }
      setNoticeMsg(
        `Imported ${data.importedCount} contacts from ${file.name}${
          details.length > 0 ? ` (${details.join(', ')})` : ''
        }.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed importing spreadsheet.'
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadSample = () => {
    const csv = [
      'Name,Username,Phone Number,Expired Date,Bill Amount',
      'Rahim Uddin,rahim102,01711000001,2026-12-05,800 BDT',
      'Karim Hasan,karim_net,01811000002,2026-12-08,1200 BDT',
      'Nusrat Jahan,nusrat24,01911000003,2026-12-10,1000 BDT',
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'billing_reminder_sample.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleAddHoliday = () => {
    const clean = holidayInput.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return;
    if (!holidays.includes(clean)) {
      setHolidays((prev) => [...prev, clean].sort());
    }
    setHolidayInput('');
  };

  const handleRemoveHoliday = (dateStr: string) => {
    setHolidays((prev) => prev.filter((d) => d !== dateStr));
  };

  const handleSyncGoogleSheet = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = googleSheetUrl.trim();
    if (!url) return;
    setSyncingSheet(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    setConfirmRemoveSheet(false);
    try {
      const res = await authFetch('/api/campaign/import-google-sheet', {
        method: 'POST',
        body: JSON.stringify({
          sheetUrl: url,
          replaceExisting,
          maxRemainingDays:
            maxDaysFilter === 'all' ? null : Number(maxDaysFilter),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed syncing Google Sheet.');
      }
      onCampaignUpdated(data.campaign as CampaignState);
      setNoticeMsg(
        `Synced ${data.importedCount} contacts from Google Sheet${
          data.skippedRows > 0 ? ` (${data.skippedRows} skipped)` : ''
        }.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed syncing Google Sheet.'
      );
    } finally {
      setSyncingSheet(false);
    }
  };

  const handleExportCsv = async () => {
    setExportingCsv(true);
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/campaign/export');
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed exporting campaign CSV.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `campaign-results-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed exporting campaign CSV.'
      );
    } finally {
      setExportingCsv(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setErrorMsg(null);
    setSavedSettings(false);
    try {
      const res = await authFetch('/api/campaign/settings', {
        method: 'POST',
        body: JSON.stringify({
          campaignMode,
          maxRetries: Math.max(0, Math.min(5, Number(maxRetries) || 0)),
          retryDelayMin: Math.max(5, Math.min(240, Number(retryDelayMin) || 30)),
          delayBetweenCallsSec: Number(delaySec) || 5,
          ringTimeoutSec: Number(ringTimeoutSec) || 28,
          reminderTemplate,
          schedule: {
            enabled: scheduleEnabled,
            startTime,
            endTime,
            timezone,
            daysOfWeek,
            autoStartOnUpload,
            holidays,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed saving settings.');
      onCampaignUpdated(data as CampaignState);
      setSavedSettings(true);
      setTimeout(() => setSavedSettings(false), 3000);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed saving settings.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const res = await authFetch('/api/campaign/contact', {
        method: 'POST',
        body: JSON.stringify({
          name: manualName,
          username: manualUsername,
          phoneNumber: manualPhone,
          expiredDate: manualExpiredDate,
          billAmount: manualAmount,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed adding contact.');
      onCampaignUpdated(data as CampaignState);
      setManualName('');
      setManualUsername('');
      setManualPhone('');
      setManualExpiredDate('');
      setManualAmount('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed adding contact.');
    }
  };

  const handleCampaignControl = async (
    action: 'start' | 'pause' | 'stop' | 'reset' | 'clear'
  ) => {
    setBusyAction(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const endpoint =
        action === 'clear'
          ? '/api/campaign/contacts'
          : `/api/campaign/${action}`;
      const res = await authFetch(endpoint, {
        method: action === 'clear' ? 'DELETE' : 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Failed to ${action} campaign.`);
      onCampaignUpdated(data as CampaignState);
      if (action === 'clear') {
        setConfirmRemoveSheet(false);
        setNoticeMsg('Uploaded sheet and contact queue removed.');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : `Failed to ${action} campaign.`
      );
    } finally {
      setBusyAction(false);
    }
  };

  const handleDeleteContact = async (id: string) => {
    setErrorMsg(null);
    try {
      const res = await authFetch(
        `/api/campaign/contact/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed deleting contact.');
      onCampaignUpdated(data as CampaignState);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed deleting contact.'
      );
    }
  };

  const handleCallNow = async (contactId: string) => {
    setCallingNowId(contactId);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await authFetch(
        `/api/campaign/contact/${encodeURIComponent(contactId)}/call-now`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed dialing contact.');
      setNoticeMsg(data.message || 'Outbound call initiated.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed dialing contact.'
      );
    } finally {
      setCallingNowId(null);
    }
  };

  const handleScheduleCallback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cbPhone.trim()) return;
    setSchedulingCallback(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await authFetch('/api/callback/schedule', {
        method: 'POST',
        body: JSON.stringify({
          name: cbName.trim() || undefined,
          phoneNumber: cbPhone.trim(),
          delayMinutes: Math.max(1, Number(cbDelayMin) || 15),
          note: cbNote.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed scheduling callback.');
      }
      onCampaignUpdated(data as CampaignState);
      setNoticeMsg(
        `Scheduled auto-callback for ${cbPhone.trim()} in ${Math.max(1, Number(cbDelayMin) || 15)} min.`
      );
      setCbName('');
      setCbPhone('');
      setCbNote('');
      setShowCallbackForm(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed scheduling callback.'
      );
    } finally {
      setSchedulingCallback(false);
    }
  };

  const handleLoadLeftFromBilling = async () => {
    setLoadingLeftCustomers(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await authFetch('/api/campaign/import-left-customers', {
        method: 'POST',
        body: JSON.stringify({
          source: 'billing',
          replaceExisting,
          switchToReviewMode: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed loading left customers from Billing.');
      }
      onCampaignUpdated(data.campaign as CampaignState);
      setNoticeMsg(
        `Loaded ${data.importedCount} left customer(s) from ISP Billing in Exit Review & Telegram mode${data.dndSkipped > 0 ? ` (${data.dndSkipped} DND skipped)` : ''}.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed loading left customers from Billing.'
      );
    } finally {
      setLoadingLeftCustomers(false);
    }
  };

  const handleLoadLeftFromPaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leftPasteText.trim()) return;
    setLoadingLeftCustomers(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await authFetch('/api/campaign/import-left-customers', {
        method: 'POST',
        body: JSON.stringify({
          source: 'paste',
          rawList: leftPasteText,
          replaceExisting,
          switchToReviewMode: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed loading pasted left customer list.');
      }
      onCampaignUpdated(data.campaign as CampaignState);
      setNoticeMsg(
        `Loaded ${data.importedCount} left customer(s) for Exit Review calls + Telegram alerts${data.skippedRows > 0 ? ` (${data.skippedRows} invalid lines skipped)` : ''}.`
      );
      setLeftPasteText('');
      setShowLeftPastePanel(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed loading pasted left customer list.'
      );
    } finally {
      setLoadingLeftCustomers(false);
    }
  };

  const handleSendContactReviewTelegram = async (contactId: string) => {
    setSendingReviewId(contactId);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await authFetch(
        `/api/campaign/contact/${encodeURIComponent(contactId)}/send-telegram-review`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed sending review to Telegram.');
      }
      setNoticeMsg('Left customer review sent to Telegram.');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed sending review to Telegram.'
      );
    } finally {
      setSendingReviewId(null);
    }
  };

  const handleSendAllReviewsTelegram = async () => {
    setSendingAllReviews(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await authFetch('/api/campaign/send-reviews-telegram', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed sending reviews to Telegram.');
      }
      setNoticeMsg(
        data.totalEligible === 0
          ? 'All captured exit reviews have already been sent to Telegram.'
          : `Sent ${data.sentCount} review(s) to Telegram${data.failedCount > 0 ? ` (${data.failedCount} failed)` : ''}.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed sending reviews to Telegram.'
      );
    } finally {
      setSendingAllReviews(false);
    }
  };

  const totalCount = campaign.contacts.length;
  const pendingCount = campaign.contacts.filter(
    (c) => c.status === 'pending'
  ).length;
  const completedCount = campaign.contacts.filter(
    (c) => c.status === 'completed'
  ).length;
  const attentionCount = campaign.contacts.filter(
    (c) =>
      c.status === 'no_answer' ||
      c.status === 'busy' ||
      c.status === 'failed'
  ).length;

  const q = searchQuery.trim().toLowerCase();
  const filteredContacts = campaign.contacts.filter((c) => {
    const matchesSearch =
      !q ||
      c.name.toLowerCase().includes(q) ||
      c.username.toLowerCase().includes(q) ||
      c.phoneNumber.toLowerCase().includes(q) ||
      c.expiredDate.toLowerCase().includes(q);
    if (!matchesSearch) return false;
    if (statusFilter === 'pending') {
      return (
        c.status === 'pending' ||
        c.status === 'dialing' ||
        c.status === 'ringing' ||
        c.status === 'answered'
      );
    }
    if (statusFilter === 'completed') return c.status === 'completed';
    if (statusFilter === 'retryable') {
      return (
        c.status === 'no_answer' ||
        c.status === 'busy' ||
        c.status === 'failed'
      );
    }
    return true;
  });

  const isRunningOrHeld =
    campaign.status === 'running' || campaign.status === 'scheduled_hold';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Outbound Billing Campaign
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Upload a billing sheet, set daily calling hours (e.g. 4:00 PM – 8:00 PM), auto-hold unfinished calls for the next day, and play back every call recording.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleDownloadSample}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Sample CSV
          </button>

          {totalCount > 0 && (
            <button
              type="button"
              disabled={exportingCsv}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              {exportingCsv ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Export Results CSV
            </button>
          )}

          {isRunningOrHeld ? (
            <>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => handleCampaignControl('pause')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Pause className="h-3.5 w-3.5" />
                {campaign.status === 'scheduled_hold' ? 'Pause Schedule' : 'Pause Dialer'}
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => handleCampaignControl('stop')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busyAction || accountExpired || pendingCount === 0}
              onClick={() => handleCampaignControl('start')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              {busyAction ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : effectiveSchedule.enabled ? (
                <CalendarClock className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {effectiveSchedule.enabled
                ? campaign.status === 'paused'
                  ? 'Resume Schedule'
                  : 'Start Scheduled Dialer'
                : campaign.status === 'paused'
                  ? 'Resume Calling'
                  : 'Start Calling'}
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {errorMsg}
        </div>
      )}

      {noticeMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {noticeMsg}
        </div>
      )}

      {/* Scheduled Hold Banner */}
      {campaign.status === 'scheduled_hold' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/80 px-5 py-3.5">
          <div className="flex items-start gap-3">
            <Clock className="h-4 w-4 text-amber-700 mt-0.5 shrink-0" />
            <div>
              <div className="text-xs font-semibold text-amber-900">
                Campaign On Hold — Waiting for Scheduled Calling Window
              </div>
              <p className="mt-0.5 text-xs text-amber-800">
                {campaign.holdReason ||
                  `Holding remaining ${pendingCount} contacts until the next scheduled window (${format12h(effectiveSchedule.startTime)} – ${format12h(effectiveSchedule.endTime)} ${effectiveSchedule.timezone}).`}
              </p>
            </div>
          </div>
          <span className="font-mono text-xs font-medium text-amber-900 tabular-nums">
            {pendingCount} pending · Auto-resumes automatically
          </span>
        </div>
      )}

      {/* 4-Column Summary Strip */}
      <div className="grid grid-cols-1 divide-y sm:divide-y-0 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Campaign Status
          </div>
          <div className="mt-1.5 text-sm font-semibold text-slate-900">
            {campaign.status === 'scheduled_hold'
              ? 'On Hold (Scheduled)'
              : campaign.status.charAt(0).toUpperCase() + campaign.status.slice(1)}
          </div>
          <p className="mt-1 text-xs text-slate-500 truncate">
            {effectiveSchedule.enabled
              ? `Window: ${format12h(effectiveSchedule.startTime)} – ${format12h(effectiveSchedule.endTime)}`
              : sipState === 'registered'
                ? 'SIP trunk ready for outbound INVITE'
                : 'Register SIP trunk to dial real phones'}
          </p>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Completed Calls
          </div>
          <div className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-emerald-700">
            {completedCount} / {totalCount}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Answered, delivered &amp; recorded
          </p>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Pending Queue
          </div>
          <div className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
            {pendingCount}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {campaign.delayBetweenCallsSec}s gap · {campaign.ringTimeoutSec}s ring limit
          </p>
        </div>

        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">
            Unanswered / Failed
          </div>
          <div className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-amber-700">
            {attentionCount}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            No answer, busy, or SIP error
          </p>
        </div>
      </div>

      {/* 2-Column Upload/Remove Sheet + Schedule & Script */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Upload, Active Sheet Info & Manual Add */}
        <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="border-b border-slate-100 pb-4 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Upload &amp; Manage Billing Sheet
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Supports <span className="font-mono text-slate-700">.xlsx</span>, <span className="font-mono text-slate-700">.csv</span> &amp; <span className="font-mono text-slate-700">.pdf</span> (SmartISP exports &amp; scanned PDFs).
              </p>
            </div>
            <FileSpreadsheet className="h-5 w-5 text-slate-400 shrink-0" />
          </div>

          {/* Active Uploaded Sheet Card with Remove Sheet Control */}
          {(campaign.uploadedSheetName || totalCount > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">
                  {campaign.uploadedSheetName || 'Loaded Customer Sheet'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {totalCount} contact{totalCount === 1 ? '' : 's'} loaded
                  {campaign.uploadedAt
                    ? ` · Uploaded ${formatBstDateTime(campaign.uploadedAt)} BST`
                    : ''}
                </div>
              </div>

              {confirmRemoveSheet ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => handleCampaignControl('clear')}
                    className="inline-flex items-center gap-1 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    Confirm Remove
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemoveSheet(false)}
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => setConfirmRemoveSheet(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove Sheet
                </button>
              )}
            </div>
          )}

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={replaceExisting}
                    onChange={(e) => setReplaceExisting(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  Replace existing list
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <span className="text-slate-500">R.Days filter:</span>
                  <select
                    value={maxDaysFilter}
                    onChange={(e) => setMaxDaysFilter(e.target.value)}
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="all">All rows</option>
                    <option value="0">Expired only (≤ 0 days)</option>
                    <option value="3">Expiring soon (≤ 3 days)</option>
                    <option value="7">Due within 7 days</option>
                    <option value="10">Due within 10 days</option>
                  </select>
                </label>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.csv,.tsv,.txt,.pdf"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploading || campaign.status === 'running'}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                Upload Excel / CSV / PDF
              </button>
            </div>

            {/* Google Sheets Live Sync */}
            <form
              onSubmit={handleSyncGoogleSheet}
              className="border-t border-slate-100 pt-3 space-y-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-800 inline-flex items-center gap-1.5">
                  <Link2 className="h-3.5 w-3.5 text-slate-500" />
                  Google Sheets Live Sync
                </span>
                {campaign.lastSheetSyncAt && (
                  <span className="text-[11px] text-slate-500">
                    Last synced {formatBstTime(campaign.lastSheetSyncAt)} BST
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={googleSheetUrl}
                  onChange={(e) => setGoogleSheetUrl(e.target.value)}
                  placeholder="https://docs.google.com/spreadsheets/d/..."
                  className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={
                    syncingSheet ||
                    campaign.status === 'running' ||
                    !googleSheetUrl.trim()
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {syncingSheet ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3.5 w-3.5" />
                  )}
                  Sync Sheet
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Share sheet as &ldquo;Anyone with the link can view&rdquo; to pull live customer rows directly.
              </p>
            </form>

            {/* Left Customer Exit Review + Telegram Loader */}
            <div className="border-t border-slate-100 pt-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-indigo-950 inline-flex items-center gap-1.5">
                    <UserMinus className="h-3.5 w-3.5 text-indigo-600" />
                    Left Customer Exit Review &amp; Telegram
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Load left customers so AI calls each one, asks why they left + 1–5 review, and sends the feedback directly to Telegram.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={loadingLeftCustomers || campaign.status === 'running'}
                    onClick={() => void handleLoadLeftFromBilling()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {loadingLeftCustomers ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <UserMinus className="h-3.5 w-3.5" />
                    )}
                    Load Left from Billing
                  </button>
                  <button
                    type="button"
                    disabled={loadingLeftCustomers || campaign.status === 'running'}
                    onClick={() => setShowLeftPastePanel((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {showLeftPastePanel ? 'Hide Paste Box' : 'Paste Left List'}
                  </button>
                </div>
              </div>

              {showLeftPastePanel && (
                <form
                  onSubmit={handleLoadLeftFromPaste}
                  className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-2.5"
                >
                  <label className="block text-[11px] font-medium text-slate-700">
                    Paste Left Customers (one per line: <span className="font-mono">Name, Phone, Username, Zone</span> or just Phone numbers)
                  </label>
                  <textarea
                    rows={4}
                    value={leftPasteText}
                    onChange={(e) => setLeftPasteText(e.target.value)}
                    placeholder={`Rahim Uddin, 01711000001, rahim102, Mirpur\nKarim Hasan, 01811000002, karim_net, Badda\n01911000003`}
                    className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">
                      Automatically switches campaign to Exit Review mode &amp; posts reviews to Telegram.
                    </span>
                    <button
                      type="submit"
                      disabled={loadingLeftCustomers || !leftPasteText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-indigo-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-800 disabled:opacity-50 cursor-pointer"
                    >
                      {loadingLeftCustomers ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Send className="h-3.5 w-3.5" />
                      )}
                      Load Left List
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>

          <form
            onSubmit={handleAddManual}
            className="border-t border-slate-100 pt-4 space-y-3"
          >
            <div className="text-xs font-semibold text-slate-800">
              Add Customer Manually
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                type="text"
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                placeholder="Customer Name"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                value={manualUsername}
                onChange={(e) => setManualUsername(e.target.value)}
                placeholder="Username (e.g. rahim102)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                required
                value={manualPhone}
                onChange={(e) => setManualPhone(e.target.value)}
                placeholder="Phone Number (e.g. 01711000001)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                value={manualExpiredDate}
                onChange={(e) => setManualExpiredDate(e.target.value)}
                placeholder="Expired Date (e.g. 2026-12-05)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                value={manualAmount}
                onChange={(e) => setManualAmount(e.target.value)}
                placeholder="Bill Amount (optional, e.g. 800 BDT)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Customer
              </button>
            </div>
          </form>
        </section>

        {/* Daily Calling Schedule, Reminder Script & Pacing */}
        <section className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6">
          <form onSubmit={handleSaveSettings} className="space-y-4 h-full flex flex-col">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Daily Calling Schedule &amp; Script
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Mark exact calling hours — remaining calls auto-hold at end time &amp; resume the next day.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {savedSettings && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                    <Check className="h-3.5 w-3.5" />
                    Saved
                  </span>
                )}
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  {savingSettings ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save Schedule
                </button>
              </div>
            </div>

            {/* Schedule Block */}
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3.5">
              <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>
                  <span className="font-medium text-slate-900">
                    Enable Daily Calling Window (Auto-Hold &amp; Next-Day Resume)
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-500">
                    Calls only run inside your marked hours. If the sheet isn&apos;t finished when the window closes, it holds and resumes automatically tomorrow.
                  </span>
                </span>
              </label>

              {scheduleEnabled && (
                <div className="space-y-3 border-t border-slate-200/80 pt-3">
                  {/* Quick Time Presets */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-slate-500 mr-1">
                      Quick set:
                    </span>
                    {SCHEDULE_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => {
                          setStartTime(p.startTime);
                          setEndTime(p.endTime);
                        }}
                        className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                          startTime === p.startTime && endTime === p.endTime
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Start Time
                      </label>
                      <input
                        type="time"
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        End Time
                      </label>
                      <input
                        type="time"
                        value={endTime}
                        onChange={(e) => setEndTime(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700">
                        Timezone
                      </label>
                      <select
                        value={timezone}
                        onChange={(e) => setTimezone(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      >
                        {TIMEZONE_OPTIONS.map((tz) => (
                          <option key={tz.value} value={tz.value}>
                            {tz.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-medium text-slate-700 mb-1.5">
                      Calling Days
                    </div>
                    <div className="grid grid-cols-7 gap-1">
                      {DAY_LABELS.map((day) => {
                        const active = daysOfWeek.includes(day.id);
                        return (
                          <button
                            key={day.id}
                            type="button"
                            onClick={() => toggleDay(day.id)}
                            className={`rounded-md border py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                              active
                                ? 'border-slate-900 bg-slate-900 text-white'
                                : 'border-slate-200 bg-white text-slate-500 hover:text-slate-900'
                            }`}
                          >
                            {day.short}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Holiday / Off-Day Calendar */}
                  <div className="border-t border-slate-200/80 pt-3 space-y-2">
                    <div className="text-xs font-medium text-slate-700">
                      Holiday / Off-Day Dates (Auto-Hold)
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="date"
                        value={holidayInput}
                        onChange={(e) => setHolidayInput(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleAddHoliday}
                        disabled={!holidayInput}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        Add Off-Day
                      </button>
                    </div>
                    {holidays.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {holidays.map((dateStr) => (
                          <span
                            key={dateStr}
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700"
                          >
                            {dateStr}
                            <button
                              type="button"
                              onClick={() => handleRemoveHoliday(dateStr)}
                              className="text-slate-400 hover:text-red-600 cursor-pointer"
                              title="Remove holiday"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-0.5">
                    <input
                      type="checkbox"
                      checked={autoStartOnUpload}
                      onChange={(e) => setAutoStartOnUpload(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                    />
                    Auto-arm schedule right after uploading a new sheet
                  </label>
                </div>
              )}
            </div>

            {/* Campaign Mode Template */}
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Campaign Mode Template
              </label>
              <select
                value={campaignMode}
                onChange={(e) => {
                  const nextMode = e.target.value as CampaignMode;
                  setCampaignMode(nextMode);
                  const found = CAMPAIGN_MODE_OPTIONS.find(
                    (m) => m.id === nextMode
                  );
                  if (found && !reminderTemplate.trim()) {
                    setReminderTemplate(found.defaultTemplate);
                  }
                }}
                className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                {CAMPAIGN_MODE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Delay (sec)
                </label>
                <input
                  type="number"
                  min={2}
                  max={120}
                  value={delaySec}
                  onChange={(e) => setDelaySec(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Ring Limit (s)
                </label>
                <input
                  type="number"
                  min={10}
                  max={60}
                  value={ringTimeoutSec}
                  onChange={(e) => setRingTimeoutSec(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Auto-Retries
                </label>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Retry Gap (m)
                </label>
                <input
                  type="number"
                  min={5}
                  max={240}
                  value={retryDelayMin}
                  onChange={(e) => setRetryDelayMin(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex-1 flex flex-col">
              <label className="block text-xs font-medium text-slate-700">
                Campaign Guidance Script
              </label>
              <textarea
                rows={3}
                value={reminderTemplate}
                onChange={(e) => setReminderTemplate(e.target.value)}
                placeholder="Instructions for how the AI should ask the customer to pay their bill..."
                className="mt-1.5 w-full flex-1 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </form>
        </section>
      </div>

      {/* Universal ISP Billing Panel Live Connect (SmartISP / RadiusManager / Any Panel) */}
      <IspBillingConnectCard
        config={config}
        syncSummary={smartIspSync}
        authFetch={authFetch}
        onConfigUpdated={onConfigUpdated}
        onCampaignUpdated={onCampaignUpdated}
      />

      {/* Scheduled Callbacks & Payment Promises Queue */}
      {(() => {
        const scheduledCallbacks = campaign.contacts.filter(
          (c) =>
            c.outcomeTag === 'callback_requested' &&
            c.status === 'pending' &&
            c.nextRetryAt
        );
        const paymentPromises = campaign.contacts.filter(
          (c) => c.outcomeTag === 'will_pay' && c.promiseDate
        );
        return (
          <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <CalendarClock className="h-4 w-4 text-amber-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Scheduled Callbacks ({scheduledCallbacks.length}) &amp; Payment Promises ({paymentPromises.length})
                  </h3>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  Callbacks dial automatically when due{config?.autoCallbackEnabled === false ? ' (Auto-callback OFF in Configuration)' : ' (even when campaign is idle)'}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCallbackForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                {showCallbackForm ? 'Close' : 'Schedule Callback'}
              </button>
            </div>

            {showCallbackForm && (
              <form
                onSubmit={handleScheduleCallback}
                className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-12 items-end"
              >
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-medium text-slate-600">
                    Customer Name
                  </label>
                  <input
                    type="text"
                    value={cbName}
                    onChange={(e) => setCbName(e.target.value)}
                    placeholder="Optional"
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-medium text-slate-600">
                    Phone Number
                  </label>
                  <input
                    type="text"
                    required
                    value={cbPhone}
                    onChange={(e) => setCbPhone(e.target.value)}
                    placeholder="017XXXXXXXX"
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-slate-600">
                    Delay (mins)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={cbDelayMin}
                    onChange={(e) => setCbDelayMin(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-slate-600">
                    Note
                  </label>
                  <input
                    type="text"
                    value={cbNote}
                    onChange={(e) => setCbNote(e.target.value)}
                    placeholder="Reason"
                    className="mt-1 w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={schedulingCallback || !cbPhone.trim()}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                  >
                    {schedulingCallback ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CalendarClock className="h-3.5 w-3.5" />
                    )}
                    Schedule
                  </button>
                </div>
              </form>
            )}

            {(scheduledCallbacks.length > 0 || paymentPromises.length > 0) && (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {scheduledCallbacks.length > 0 && (
                  <div className="rounded-lg border border-amber-200/80 bg-amber-50/40 divide-y divide-amber-100">
                    <div className="px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-amber-900">
                      Pending Auto-Callbacks
                    </div>
                    {scheduledCallbacks.slice(0, 10).map((c) => {
                      const links = buildCustomerQuickLinks({
                        phoneNumber: c.phoneNumber,
                        customerName: c.name,
                        username: c.username,
                        billAmount: c.billAmount,
                        expiredDate: c.expiredDate,
                        messaging: config?.messaging,
                        kind: 'payment',
                      });
                      return (
                        <div
                          key={c.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900 truncate">
                              {c.name}{' '}
                              <span className="font-mono text-slate-600">
                                {c.phoneNumber}
                              </span>
                            </div>
                            <div className="text-[11px] text-amber-800 font-mono">
                              Due: {c.nextRetryAt ? `${formatBstDateTime(c.nextRetryAt)} BST` : 'Soon'}
                              {c.lastResult ? ` · ${c.lastResult}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {links.waUrl && (
                              <a
                                href={links.waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="rounded border border-emerald-200 bg-white px-2 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-50"
                              >
                                WA
                              </a>
                            )}
                            <button
                              type="button"
                              disabled={
                                accountExpired ||
                                sipState !== 'registered' ||
                                callingNowId === c.id
                              }
                              onClick={() => void handleCallNow(c.id)}
                              className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                            >
                              {callingNowId === c.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <PhoneCall className="h-3 w-3" />
                              )}
                              Call Now
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {paymentPromises.length > 0 && (
                  <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/40 divide-y divide-emerald-100">
                    <div className="px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-emerald-900">
                      Customer Payment Promises
                    </div>
                    {paymentPromises.slice(0, 10).map((c) => {
                      const links = buildCustomerQuickLinks({
                        phoneNumber: c.phoneNumber,
                        customerName: c.name,
                        username: c.username,
                        billAmount: c.billAmount,
                        expiredDate: c.expiredDate,
                        messaging: config?.messaging,
                        kind: 'payment',
                      });
                      return (
                        <div
                          key={c.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-medium text-slate-900 truncate">
                              {c.name}{' '}
                              <span className="font-mono text-slate-600">
                                ({c.username})
                              </span>
                            </div>
                            <div className="text-[11px] text-emerald-800 font-mono">
                              Promise: {c.promiseDate}
                              {c.billAmount ? ` · ${c.billAmount}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {links.waUrl && (
                              <a
                                href={links.waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="rounded border border-emerald-200 bg-white px-2 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-50"
                              >
                                WA Bill
                              </a>
                            )}
                            {links.smsUrl && (
                              <a
                                href={links.smsUrl}
                                className="rounded border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                SMS
                              </a>
                            )}
                            <button
                              type="button"
                              disabled={
                                accountExpired ||
                                sipState !== 'registered' ||
                                callingNowId === c.id
                              }
                              onClick={() => void handleCallNow(c.id)}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                            >
                              <PhoneCall className="h-3 w-3" />
                              Call Now
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })()}

      {/* Left Customer Exit Review Analytics Strip */}
      {(() => {
        const reviewed = campaign.contacts.filter(
          (c) =>
            c.leftReason ||
            c.reviewScore !== undefined ||
            c.reconnectInterest ||
            c.outcomeTag === 'left_review'
        );
        if (reviewed.length === 0) return null;
        const scores = reviewed
          .map((c) => c.reviewScore)
          .filter((s): s is number => typeof s === 'number' && s >= 1 && s <= 5);
        const avgScore =
          scores.length > 0
            ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)
            : null;
        const interestedCount = reviewed.filter(
          (c) => c.reconnectInterest === 'yes' || c.reconnectInterest === 'maybe'
        ).length;
        const buckets = new Map<string, number>();
        for (const c of reviewed) {
          const reason = (c.leftReason || 'Other').trim() || 'Other';
          buckets.set(reason, (buckets.get(reason) || 0) + 1);
        }
        const topReasons = Array.from(buckets.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5);

        return (
          <section className="rounded-xl border border-indigo-200 bg-indigo-50/40 px-5 py-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="font-semibold text-indigo-950">
                Left Customer Exit Review Summary ({reviewed.length} reviewed)
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-indigo-900">
                {avgScore && <span>Avg Rating: {avgScore}/5</span>}
                <span>Reconnect Interest: {interestedCount}</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {topReasons.map(([reason, count]) => (
                <div
                  key={reason}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] text-slate-700"
                >
                  <span className="font-medium text-slate-900">{reason}</span>
                  <span className="font-mono font-semibold text-indigo-700">
                    {count} ({Math.round((count / reviewed.length) * 100)}%)
                  </span>
                </div>
              ))}
            </div>
          </section>
        );
      })()}

      {/* Contact Queue Table */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, username, phone..."
                className="rounded-lg border border-slate-200 bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none w-56"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              {[
                { id: 'all', label: `All (${totalCount})` },
                { id: 'pending', label: `Pending (${pendingCount})` },
                { id: 'completed', label: `Done (${completedCount})` },
                { id: 'retryable', label: `Retry (${attentionCount})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() =>
                    setStatusFilter(
                      tab.id as 'all' | 'pending' | 'completed' | 'retryable'
                    )
                  }
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {campaign.contacts.some(
              (c) =>
                !c.telegramReviewSent &&
                (c.outcomeTag === 'left_review' ||
                  Boolean(c.reviewFeedback) ||
                  Boolean(c.leftReason) ||
                  (c.status === 'completed' &&
                    campaign.campaignMode === 'left_exit_review'))
            ) && (
              <button
                type="button"
                disabled={sendingAllReviews}
                onClick={() => void handleSendAllReviewsTelegram()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {sendingAllReviews ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Send Reviews to Telegram
              </button>
            )}
            {attentionCount > 0 && campaign.status !== 'running' && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => handleCampaignControl('reset')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry Unanswered
              </button>
            )}
            {totalCount > 0 && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => setConfirmRemoveSheet(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove Sheet
              </button>
            )}
          </div>
        </div>

        {filteredContacts.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-slate-900">
              {totalCount === 0
                ? 'No customers loaded yet'
                : 'No matching customers found'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {totalCount === 0
                ? 'Upload an Excel (.xlsx), CSV, or PDF sheet above, or download the Sample CSV to get started.'
                : 'Try clearing the search box or switching status filter.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">Customer &amp; Username</th>
                  <th className="px-4 py-3">Phone Number</th>
                  <th className="px-4 py-3">Expired Date</th>
                  <th className="px-4 py-3">Bill</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Outcome &amp; Recording</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredContacts.map((contact) => (
                  <tr key={contact.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="text-xs font-medium text-slate-900">
                        {contact.name}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {contact.username}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-800">
                      {contact.phoneNumber}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700">
                      <div>{contact.expiredDate}</div>
                      {typeof contact.remainingDays === 'number' && (
                        <div
                          className={`text-[11px] font-medium ${
                            contact.remainingDays <= 0
                              ? 'text-red-600'
                              : contact.remainingDays <= 3
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {contact.remainingDays > 0
                            ? `${contact.remainingDays}d left`
                            : contact.remainingDays === 0
                              ? 'Expires today'
                              : `${Math.abs(contact.remainingDays)}d overdue`}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {contact.billAmount || '-'}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <ContactStatusText status={contact.status} />
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {contact.outcomeTag && (
                          <OutcomeTagLabel tag={contact.outcomeTag} />
                        )}
                        {typeof contact.reviewScore === 'number' && (
                          <span className="inline-flex items-center gap-0.5 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-800">
                            <Star className="h-2.5 w-2.5 fill-amber-500 text-amber-500" />
                            {contact.reviewScore}/5
                          </span>
                        )}
                        {contact.reconnectInterest && (
                          <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                            Reconnect: {contact.reconnectInterest}
                          </span>
                        )}
                        {contact.telegramReviewSent && (
                          <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                            TG Sent
                          </span>
                        )}
                        {contact.promiseDate && (
                          <span className="font-mono text-[11px] text-emerald-700">
                            Pay: {contact.promiseDate}
                          </span>
                        )}
                        {contact.nextRetryAt && contact.status === 'pending' && (
                          <span className="font-mono text-[11px] text-amber-700">
                            Retry {formatBstTime(contact.nextRetryAt)} BST
                          </span>
                        )}
                      </div>
                      {contact.leftReason && (
                        <div className="text-[11px] font-medium text-indigo-800 max-w-xs truncate">
                          Reason: {contact.leftReason}
                        </div>
                      )}
                      <div className="max-w-xs truncate">
                        {contact.reviewFeedback ||
                          contact.lastResult ||
                          (contact.attempts > 0
                            ? `${contact.attempts} attempt(s)`
                            : 'Waiting in queue')}
                      </div>
                      {contact.hasRecording && contact.lastCallId && (
                        <RecordingPlayer
                          recordingId={contact.lastCallId}
                          label={`${contact.username}-${contact.phoneNumber}`}
                          compact
                          authFetch={authFetch}
                        />
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {(() => {
                          const links = buildCustomerQuickLinks({
                            phoneNumber: contact.phoneNumber,
                            customerName: contact.name,
                            username: contact.username,
                            billAmount: contact.billAmount,
                            expiredDate: contact.expiredDate,
                            messaging: config?.messaging,
                            kind: 'payment',
                          });
                          return (
                            <>
                              {links.waUrl && (
                                <a
                                  href={links.waUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="Send bKash/Nagad payment link on WhatsApp (No API)"
                                  className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 whitespace-nowrap"
                                >
                                  <MessageSquare className="h-3 w-3" />
                                  WA
                                </a>
                              )}
                              {links.smsUrl && (
                                <a
                                  href={links.smsUrl}
                                  title="Send SMS from phone"
                                  className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  SMS
                                </a>
                              )}
                            </>
                          );
                        })()}
                        <button
                          type="button"
                          disabled={
                            accountExpired ||
                            sipState !== 'registered' ||
                            callingNowId === contact.id ||
                            contact.status === 'dialing' ||
                            contact.status === 'answered'
                          }
                          onClick={() => void handleCallNow(contact.id)}
                          title={
                            sipState !== 'registered'
                              ? 'Register SIP trunk first'
                              : 'Dial this customer immediately via SIP'
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-slate-900 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                        >
                          {callingNowId === contact.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <PhoneCall className="h-3 w-3" />
                          )}
                          Call Now
                        </button>
                        <button
                          type="button"
                          disabled={accountExpired}
                          onClick={() => onPreviewContact(contact.id)}
                          title="Test this customer's billing call in your browser microphone"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <Mic className="h-3 w-3" />
                          Mic Preview
                        </button>
                        {(contact.outcomeTag === 'left_review' ||
                          Boolean(contact.reviewFeedback) ||
                          Boolean(contact.leftReason) ||
                          (contact.status === 'completed' &&
                            campaign.campaignMode === 'left_exit_review')) && (
                          <button
                            type="button"
                            disabled={sendingReviewId === contact.id}
                            onClick={() =>
                              void handleSendContactReviewTelegram(contact.id)
                            }
                            title={
                              contact.telegramReviewSent
                                ? 'Re-send customer exit review to Telegram'
                                : 'Send customer exit review to Telegram'
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            {sendingReviewId === contact.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Send className="h-3 w-3" />
                            )}
                            {contact.telegramReviewSent ? 'Resend TG' : 'Send TG'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={
                            campaign.status === 'running' &&
                            campaign.currentContactId === contact.id
                          }
                          onClick={() => handleDeleteContact(contact.id)}
                          title="Remove contact"
                          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-600 disabled:opacity-40 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function OutcomeTagLabel({ tag }: { tag: CallOutcomeTag }) {
  const styles: Record<CallOutcomeTag, { text: string; cls: string }> = {
    will_pay: { text: 'Will Pay', cls: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
    already_paid: { text: 'Already Paid', cls: 'text-sky-700 bg-sky-50 border-sky-200' },
    callback_requested: { text: 'Callback', cls: 'text-amber-800 bg-amber-50 border-amber-200' },
    billing_dispute: { text: 'Dispute', cls: 'text-amber-900 bg-amber-50 border-amber-200' },
    wrong_number: { text: 'Wrong Number', cls: 'text-slate-600 bg-slate-100 border-slate-200' },
    dnd: { text: 'DND', cls: 'text-red-700 bg-red-50 border-red-200' },
    voicemail_cut: { text: 'Voicemail Cut', cls: 'text-slate-600 bg-slate-100 border-slate-200' },
    new_lead: { text: 'New Lead', cls: 'text-emerald-800 bg-emerald-50 border-emerald-200' },
    complaint: { text: 'Complaint', cls: 'text-red-700 bg-red-50 border-red-200' },
    resolved: { text: 'Resolved', cls: 'text-slate-700 bg-slate-100 border-slate-200' },
    left_review: { text: 'Exit Review', cls: 'text-indigo-700 bg-indigo-50 border-indigo-200' },
    other: { text: 'Note', cls: 'text-slate-600 bg-slate-100 border-slate-200' },
  };
  const cfg = styles[tag];
  if (!cfg) return null;
  return (
    <span
      className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${cfg.cls}`}
    >
      {cfg.text}
    </span>
  );
}

function ContactStatusText({ status }: { status: CampaignContactStatus }) {
  switch (status) {
    case 'completed':
      return <span className="font-medium text-emerald-700">Completed</span>;
    case 'answered':
      return <span className="font-medium text-emerald-700">Speaking</span>;
    case 'dialing':
      return <span className="font-medium text-amber-700">Dialing...</span>;
    case 'ringing':
      return <span className="font-medium text-amber-700">Ringing...</span>;
    case 'no_answer':
      return <span className="font-medium text-amber-700">No Answer</span>;
    case 'busy':
      return <span className="font-medium text-red-700">Busy</span>;
    case 'failed':
      return <span className="font-medium text-red-700">Failed</span>;
    case 'skipped':
      return <span className="font-medium text-slate-500">Skipped</span>;
    default:
      return <span className="font-medium text-slate-600">Pending</span>;
  }
}

function format12h(hhmm: string): string {
  const [rawH, rawM] = (hhmm || '16:00').split(':').map(Number);
  const h = Number.isFinite(rawH) ? rawH : 16;
  const m = Number.isFinite(rawM) ? rawM : 0;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read file contents.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed reading file.'));
    reader.readAsDataURL(file);
  });
}
