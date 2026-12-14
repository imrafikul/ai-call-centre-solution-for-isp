import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  Loader2,
  MessageSquareText,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AssistantChatMessage,
  PublicAgentConfig,
  UserAccount,
} from '../../shared/types.ts';
import { formatBstTime } from '../../shared/dateTime.ts';

interface ConfigAssistantChatProps {
  account: UserAccount;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onConfigApplied: (config: PublicAgentConfig) => void;
}

const QUICK_PROMPTS: Array<{ label: string; prompt: string }> = [
  {
    label: 'বর্তমান সেটিংস',
    prompt: 'আমার বর্তমান সেটিংস দেখাও',
  },
  {
    label: 'নাম ও বিকাশ সেট',
    prompt:
      'আমার কোম্পানির নাম SpeedNet ISP, বিকাশ 01711000000 এবং হোয়াটসঅ্যাপ অটো রিপ্লাই চালু করো',
  },
  {
    label: 'প্যাকেজ যোগ',
    prompt: 'নতুন প্যাকেজ যোগ করো Home 20Mbps 600 টাকা',
  },
  {
    label: 'বাংলা ট্রেনিং লোড',
    prompt: 'বাংলা ট্রেনিং প্যাক লোড করো',
  },
];

export function ConfigAssistantChat({
  account,
  authFetch,
  onConfigApplied,
}: ConfigAssistantChatProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [messages, setMessages] = useState<AssistantChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);

  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const activeAccountUidRef = useRef(account.uid);
  activeAccountUidRef.current = account.uid;

  const scrollChatBoxToBottom = useCallback(() => {
    const el = listContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const loadHistory = useCallback(async () => {
    const requestUid = account.uid;
    setLoadingHistory(true);
    setErrorText(null);
    try {
      const res = await authFetch('/api/assistant/chat');
      const data = (await res.json().catch(() => ({}))) as {
        messages?: AssistantChatMessage[];
        error?: string;
      };
      if (activeAccountUidRef.current !== requestUid) return;
      if (!res.ok) {
        throw new Error(data.error || 'Could not load assistant chat.');
      }
      setMessages(Array.isArray(data.messages) ? data.messages : []);
    } catch (err) {
      if (activeAccountUidRef.current === requestUid) {
        setErrorText(
          err instanceof Error ? err.message : 'Failed to load chat history.'
        );
      }
    } finally {
      if (activeAccountUidRef.current === requestUid) {
        setLoadingHistory(false);
      }
    }
  }, [account.uid, authFetch]);

  useEffect(() => {
    setMessages([]);
    setInputText('');
    setErrorText(null);
    setConfirmClear(false);
    void loadHistory();
  }, [account.uid, loadHistory]);

  useEffect(() => {
    if (isOpen) {
      scrollChatBoxToBottom();
    }
  }, [isOpen, messages.length, scrollChatBoxToBottom]);

  const sendInstruction = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean || sending) return;
    const requestUid = account.uid;

    setSending(true);
    setErrorText(null);
    setConfirmClear(false);

    const optimisticUserMsg: AssistantChatMessage = {
      id: `temp_u_${Date.now()}`,
      role: 'user',
      text: clean,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);
    setInputText('');

    try {
      const res = await authFetch('/api/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({ message: clean }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        messages?: AssistantChatMessage[];
        config?: PublicAgentConfig;
        error?: string;
      };

      if (activeAccountUidRef.current !== requestUid) return;
      if (!res.ok) {
        throw new Error(data.error || 'Failed to apply configuration.');
      }

      if (Array.isArray(data.messages)) {
        setMessages(data.messages);
      }
      if (data.config) {
        onConfigApplied(data.config);
      }
    } catch (err) {
      if (activeAccountUidRef.current === requestUid) {
        setMessages((prev) =>
          prev.filter((item) => item.id !== optimisticUserMsg.id)
        );
        setInputText(clean);
        setErrorText(
          err instanceof Error ? err.message : 'Instruction failed.'
        );
      }
    } finally {
      if (activeAccountUidRef.current === requestUid) {
        setSending(false);
      }
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendInstruction(inputText);
  };

  const handleClearChat = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    const requestUid = account.uid;
    setClearing(true);
    setErrorText(null);
    try {
      const res = await authFetch('/api/assistant/chat', {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as {
        messages?: AssistantChatMessage[];
        error?: string;
      };
      if (activeAccountUidRef.current !== requestUid) return;
      if (!res.ok) {
        throw new Error(data.error || 'Failed to clear chat history.');
      }
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setConfirmClear(false);
    } catch (err) {
      if (activeAccountUidRef.current === requestUid) {
        setErrorText(
          err instanceof Error ? err.message : 'Could not clear history.'
        );
      }
    } finally {
      if (activeAccountUidRef.current === requestUid) {
        setClearing(false);
      }
    }
  };

  const accountLabel = account.displayName?.trim() || account.username;

  if (!isOpen) {
    return (
      <div className="fixed bottom-4 right-4 z-40">
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="group flex items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-left text-white shadow-lg transition-all hover:bg-slate-800 cursor-pointer"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300">
            <Bot className="h-4 w-4" />
          </span>
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <span>AI Setup Chat</span>
              {messages.length > 0 && (
                <span className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                  {messages.length}
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-300">
              {accountLabel} (@{account.username})
            </div>
          </div>
        </button>
      </div>
    );
  }

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[calc(100vw-2rem)] max-w-[430px] rounded-2xl border border-slate-200 bg-white shadow-2xl flex flex-col max-h-[min(620px,calc(100vh-2rem))] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-900 px-4 py-3 text-white">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="text-sm font-semibold truncate">
                AI Config Assistant
              </h3>
            </div>
            <div className="flex items-center gap-1 text-[11px] text-slate-300 truncate">
              <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-400" />
              <span className="truncate">
                Private to {accountLabel} (@{account.username})
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => void handleClearChat()}
              disabled={clearing}
              title={
                confirmClear
                  ? 'Click again to clear your saved chat'
                  : 'Clear saved chat history'
              }
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                confirmClear
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {confirmClear && <span>Confirm</span>}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setConfirmClear(false);
              setIsOpen(false);
            }}
            aria-label="Minimize AI Setup Chat"
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Isolation notice bar */}
      <div className="border-b border-slate-100 bg-slate-50 px-4 py-2 text-[11px] text-slate-600">
        আপনার নিজস্ব একাউন্টে সেটিংস ও চ্যাট সেভ থাকবে। বাংলা, Banglish বা English-এ নির্দেশ দিন — যেমন: কোম্পানির নাম, বিকাশ, প্যাকেজ, এরিয়া, SIP, ট্রেনিং বা Outage।
      </div>

      {/* Messages area — container-only scroll, never touches browser page scroll */}
      <div
        ref={listContainerRef}
        className="flex-1 overflow-y-auto px-4 py-3 space-y-3 bg-white min-h-[240px]"
      >
        {loadingHistory ? (
          <div className="flex h-40 items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>আপনার সেভ করা চ্যাট লোড হচ্ছে...</span>
          </div>
        ) : messages.length === 0 ? (
          <div className="space-y-3 py-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 leading-relaxed">
              <div className="flex items-center gap-1.5 font-semibold text-slate-900 mb-1">
                <MessageSquareText className="h-3.5 w-3.5 text-emerald-600" />
                <span>কিভাবে নির্দেশ দেবেন?</span>
              </div>
              <ul className="space-y-1 text-[11px] text-slate-600">
                <li>
                  • &ldquo;কোম্পানির নাম FastFiber, বিকাশ 017..., নগদ 018... সেট করো&rdquo;
                </li>
                <li>
                  • &ldquo;নতুন প্যাকেজ যোগ করো Gold 30Mbps 800 টাকা&rdquo;
                </li>
                <li>
                  • &ldquo;এরিয়া যোগ করো মিরপুর, উত্তরা, ধানমন্ডি&rdquo;
                </li>
                <li>
                  • &ldquo;ট্রেনিং যোগ করো: প্রশ্ন রাউটার দাম কত? উত্তর ১৫০০ টাকা&rdquo;
                </li>
                <li>
                  • &ldquo;ইনকামিং কল বন্ধ করো&rdquo; বা &ldquo;আউটেজ চালু করো মিরপুরে ফাইবার কাটা&rdquo;
                </li>
              </ul>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={sending}
                  onClick={() => void sendInstruction(item.prompt)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50 cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${
                msg.role === 'user' ? 'items-end' : 'items-start'
              }`}
            >
              <div
                className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                  msg.role === 'user'
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-800'
                }`}
              >
                {msg.text}

                {msg.role === 'assistant' &&
                  msg.appliedActions &&
                  msg.appliedActions.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-slate-200/80 space-y-1">
                      {msg.appliedActions.map((act, idx) => (
                        <div
                          key={`${msg.id}_act_${idx}`}
                          className="flex items-start gap-1.5 text-[11px] font-medium text-emerald-700"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                          <span>{act}</span>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
              <div className="mt-1 flex items-center gap-1.5 px-1 text-[10px] text-slate-400 font-mono">
                <span>{formatBstTime(msg.timestamp, true)}</span>
                {msg.role === 'assistant' && msg.engineUsed && (
                  <span>
                    ·{' '}
                    {msg.engineUsed === 'gemini'
                      ? 'Gemini AI'
                      : 'Direct Server'}
                  </span>
                )}
              </div>
            </div>
          ))
        )}

        {sending && (
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 w-fit">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />
            <span>আপনার একাউন্টের সেটিংস আপডেট হচ্ছে...</span>
          </div>
        )}
      </div>

      {/* Quick prompt strip when messages exist */}
      {messages.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-t border-slate-100 bg-slate-50/70 px-3 py-1.5">
          {QUICK_PROMPTS.map((item) => (
            <button
              key={item.label}
              type="button"
              disabled={sending}
              onClick={() => void sendInstruction(item.prompt)}
              className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 cursor-pointer"
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {errorText && (
        <div className="flex items-center justify-between gap-2 border-t border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700">
          <span className="truncate">{errorText}</span>
          <button
            type="button"
            onClick={() => setErrorText(null)}
            className="shrink-0 text-red-500 hover:text-red-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Input form */}
      <form
        onSubmit={handleSubmit}
        className="flex items-end gap-2 border-t border-slate-200 bg-white p-3"
      >
        <textarea
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void sendInstruction(inputText);
            }
          }}
          rows={2}
          placeholder="এখানে নির্দেশ লিখুন (বাংলা / Banglish / English)..."
          disabled={sending}
          className="flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={sending || !inputText.trim()}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          aria-label="Send instruction"
        >
          {sending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
        </button>
      </form>
    </div>
  );
}
