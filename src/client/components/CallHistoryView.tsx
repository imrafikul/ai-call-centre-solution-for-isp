import { useState } from 'react';
import { ChevronDown, ChevronUp, MessageSquare, Search, Star, Trash2 } from 'lucide-react';
import type { CallHistoryRecord, PublicAgentConfig } from '../../shared/types.ts';
import { formatBstDateTime, formatBstTime } from '../../shared/dateTime.ts';
import { buildCustomerQuickLinks } from '../../shared/messagingLinks.ts';
import { RecordingPlayer } from './RecordingPlayer.tsx';

interface CallHistoryViewProps {
  history: CallHistoryRecord[];
  config?: PublicAgentConfig | null;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onClear: () => Promise<void>;
}

const OUTCOME_LABELS: Record<string, string> = {
  will_pay: 'Will Pay',
  already_paid: 'Already Paid',
  dnd: 'DND',
  callback_requested: 'Callback',
  billing_dispute: 'Dispute',
  wrong_number: 'Wrong No.',
  voicemail_cut: 'Voicemail Cut',
  new_lead: 'Sales Lead',
  complaint: 'Complaint',
  resolved: 'Resolved',
  left_review: 'Exit Review',
  other: 'Completed',
};

export function CallHistoryView({
  history,
  config,
  authFetch,
  onClear,
}: CallHistoryViewProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'sip' | 'browser-test'>('all');
  const [tagFilter, setTagFilter] = useState<
    'all' | 'angry' | 'alerts' | 'will_pay' | 'already_paid' | 'voicemail_cut'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');

  const q = searchQuery.trim().toLowerCase();
  const filtered = history.filter((item) => {
    if (filter !== 'all' && item.mode !== filter) return false;
    if (tagFilter === 'angry' && item.sentiment !== 'angry') return false;
    if (
      tagFilter === 'alerts' &&
      (!item.complaints || item.complaints.length === 0)
    ) {
      return false;
    }
    if (
      (tagFilter === 'will_pay' ||
        tagFilter === 'already_paid' ||
        tagFilter === 'voicemail_cut') &&
      item.outcomeTag !== tagFilter
    ) {
      return false;
    }
    if (q) {
      const inCaller = item.callerNumber.toLowerCase().includes(q);
      const inTranscript = item.transcript.some((t) =>
        t.text.toLowerCase().includes(q)
      );
      const inAlerts = (item.complaints || []).some(
        (c) =>
          c.summary.toLowerCase().includes(q) ||
          c.category.toLowerCase().includes(q) ||
          (c.customerName || '').toLowerCase().includes(q)
      );
      if (!inCaller && !inTranscript && !inAlerts) return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            Call History &amp; Recordings
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Search full call transcripts (e.g. “red light”, “bKash”, phone number), filter by sentiment or outcome tag, and play or download every WAV recording.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {[
              { id: 'all', label: 'All Calls' },
              { id: 'sip', label: 'SIP Trunk' },
              { id: 'browser-test', label: 'Mic Tests' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() =>
                  setFilter(tab.id as 'all' | 'sip' | 'browser-test')
                }
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  filter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {history.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear History
            </button>
          )}
        </div>
      </div>

      {/* Transcript Search + Outcome/Sentiment Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder='Search transcripts, numbers, "red light", "bKash"...'
            className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: 'All Outcomes' },
              { id: 'angry', label: 'Angry / Urgent' },
              { id: 'alerts', label: 'Leads & Alerts' },
              { id: 'will_pay', label: 'Promised to Pay' },
              { id: 'already_paid', label: 'Already Paid' },
              { id: 'voicemail_cut', label: 'Voicemail Cut' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setTagFilter(f.id)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                tagFilter === f.id
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-6 py-14 text-center">
          <p className="text-sm font-medium text-slate-900">
            {history.length === 0
              ? 'No call records yet'
              : 'No calls match your search/filter'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {history.length === 0
              ? 'Completed SIP calls and browser microphone tests will appear here automatically with playable audio recordings.'
              : 'Try clearing the keyword search or switching the outcome filter.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Caller</th>
                <th className="px-4 py-3">Channel</th>
                <th className="px-4 py-3">Outcome &amp; Tag</th>
                <th className="px-4 py-3">Recording</th>
                <th className="px-4 py-3 text-right">Duration</th>
                <th className="px-4 py-3 text-right">Started</th>
                <th className="px-4 py-3 text-right">Transcript</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((record) => {
                const isOpen = expandedId === record.id;
                const recordingId = record.hasRecording
                  ? record.recordingId || record.callId
                  : null;
                return (
                  <tr key={record.id} className="group">
                    <td colSpan={7} className="p-0">
                      <div className="grid grid-cols-7 items-center px-4 py-3 hover:bg-slate-50/70 gap-2">
                        <div className="min-w-0 pr-2">
                          <div className="font-mono text-xs font-medium text-slate-900 truncate">
                            {record.callerNumber}
                          </div>
                          {record.sentiment === 'angry' && (
                            <span className="text-[10px] font-semibold uppercase text-red-700">
                              Angry / Urgent tone
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-600">
                          {record.mode === 'sip'
                            ? record.direction === 'outbound'
                              ? 'SIP Out'
                              : 'SIP In'
                            : 'Browser'}{' '}
                          · <span className="font-mono">{record.codec}</span>
                        </div>
                        <div className="text-xs space-y-0.5">
                          <div>
                            <span
                              className={
                                record.status === 'transferred'
                                  ? 'font-medium text-amber-700'
                                  : record.status === 'failed'
                                    ? 'font-medium text-red-700'
                                    : 'font-medium text-emerald-700'
                              }
                            >
                              {record.status === 'transferred'
                                ? `Transferred (${record.transferredTo || 'human'})`
                                : record.status === 'failed'
                                  ? 'Failed'
                                  : record.outcomeTag
                                    ? OUTCOME_LABELS[record.outcomeTag] ||
                                      record.outcomeTag
                                    : 'Completed'}
                            </span>
                          </div>
                          {record.complaints && record.complaints.length > 0 && (
                            <div className="text-[11px] text-red-700 font-medium">
                              {record.complaints.length}{' '}
                              {record.complaints.length === 1
                                ? 'alert'
                                : 'alerts'}
                            </div>
                          )}
                          {typeof record.csatScore === 'number' && (
                            <div
                              className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                              title={record.csatComment || `Customer rated ${record.csatScore}/5`}
                            >
                              <Star className="h-2.5 w-2.5 fill-amber-500 text-amber-500" />
                              CSAT {record.csatScore}/5
                            </div>
                          )}
                        </div>
                        <div>
                          {recordingId ? (
                            <RecordingPlayer
                              recordingId={recordingId}
                              label={record.callerNumber}
                              compact
                              authFetch={authFetch}
                            />
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              No audio
                            </span>
                          )}
                        </div>
                        <div className="text-right font-mono text-xs tabular-nums text-slate-700">
                          {formatDuration(record.durationSec)}
                        </div>
                        <div className="text-right font-mono text-xs tabular-nums text-slate-500">
                          {formatBstDateTime(record.startedAt)} BST
                        </div>
                        <div className="text-right flex items-center justify-end gap-2">
                          {(() => {
                            const quick = buildCustomerQuickLinks({
                              phoneNumber: record.callerNumber,
                              messaging: config?.messaging,
                              kind: 'payment',
                            });
                            if (!quick.waUrl && !quick.smsUrl) return null;
                            return (
                              <span className="inline-flex items-center gap-1">
                                {quick.waUrl && (
                                  <a
                                    href={quick.waUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Send WhatsApp message (no API required)"
                                    className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100"
                                  >
                                    <MessageSquare className="h-2.5 w-2.5" />
                                    WA
                                  </a>
                                )}
                                {quick.smsUrl && (
                                  <a
                                    href={quick.smsUrl}
                                    title="Send SMS from phone"
                                    className="inline-flex items-center rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                                  >
                                    SMS
                                  </a>
                                )}
                              </span>
                            );
                          })()}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedId(isOpen ? null : record.id)
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            {record.transcript.length} lines
                            {isOpen ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="border-t border-slate-100 bg-slate-50/70 px-5 py-4 space-y-3">
                          {recordingId && (
                            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                              <div>
                                <div className="text-xs font-semibold text-slate-900">
                                  Call Audio Recording
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  Full two-way audio (caller + AI/agent) saved as 8kHz WAV.
                                </div>
                              </div>
                              <RecordingPlayer
                                recordingId={recordingId}
                                label={record.callerNumber}
                                authFetch={authFetch}
                              />
                            </div>
                          )}

                          {typeof record.csatScore === 'number' && (
                            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
                              <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500 shrink-0" />
                              <span className="font-semibold">
                                Post-Call WhatsApp CSAT: {record.csatScore}/5
                              </span>
                              {record.csatComment && (
                                <span className="text-amber-800">
                                  — &ldquo;{record.csatComment}&rdquo;
                                </span>
                              )}
                            </div>
                          )}

                          {record.complaints && record.complaints.length > 0 && (
                            <div className="border-b border-slate-200 pb-3 space-y-2">
                              <div className="text-xs font-semibold text-slate-900">
                                Logged Alerts &amp; Complaints
                              </div>
                              {record.complaints.map((c) => (
                                <div
                                  key={c.id}
                                  className="text-xs text-slate-700 leading-relaxed"
                                >
                                  <span className="font-semibold text-red-700 uppercase">
                                    {c.severity}
                                  </span>{' '}
                                  <span className="text-slate-400">·</span>{' '}
                                  <span className="font-medium text-slate-900">
                                    {c.category}
                                  </span>
                                  {c.customerName && (
                                    <>
                                      {' '}
                                      <span className="text-slate-400">·</span>{' '}
                                      <span>{c.customerName}</span>
                                    </>
                                  )}
                                  {c.phoneNumber && (
                                    <>
                                      {' '}
                                      <span className="text-slate-400">·</span>{' '}
                                      <span className="font-mono">
                                        {c.phoneNumber}
                                      </span>
                                    </>
                                  )}
                                  <span className="text-slate-400"> · </span>
                                  <span
                                    className={
                                      c.telegramSent
                                        ? 'text-emerald-700 font-medium'
                                        : 'text-slate-500'
                                    }
                                  >
                                    {c.telegramSent
                                      ? 'Telegram alert sent'
                                      : c.telegramError
                                        ? `Telegram failed: ${c.telegramError}`
                                        : 'Telegram alert inactive'}
                                  </span>
                                  {(() => {
                                    const target = c.phoneNumber || record.callerNumber;
                                    const qLinks = buildCustomerQuickLinks({
                                      phoneNumber: target,
                                      customerName: c.customerName,
                                      ticketId: c.id.slice(-6).toUpperCase(),
                                      messaging: config?.messaging,
                                      kind: 'ticket',
                                    });
                                    if (!qLinks.waUrl && !qLinks.smsUrl) return null;
                                    return (
                                      <span className="ml-2 inline-flex items-center gap-1">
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
                                  <p className="mt-0.5 text-slate-700">
                                    {c.summary}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}

                          {record.transcript.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              No speech transcript captured for this call.
                            </p>
                          ) : (
                            record.transcript.map((line) => (
                              <div
                                key={line.id}
                                className="flex items-baseline gap-3 text-xs leading-relaxed"
                              >
                                <span className="font-mono tabular-nums text-slate-400 shrink-0">
                                  {formatBstTime(line.timestamp, true)}
                                </span>
                                <span
                                  className={`w-14 shrink-0 font-medium ${
                                    line.speaker === 'caller'
                                      ? 'text-slate-900'
                                      : line.speaker === 'agent'
                                        ? 'text-emerald-700'
                                        : 'text-slate-500'
                                  }`}
                                >
                                  {line.speaker === 'caller'
                                    ? 'Caller'
                                    : line.speaker === 'agent'
                                      ? 'Agent'
                                      : 'Event'}
                                </span>
                                <span className="text-slate-700">
                                  {line.text}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
