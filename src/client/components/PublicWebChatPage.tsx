import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Loader2,
  MessageSquare,
  Send,
  User,
  Wifi,
} from 'lucide-react';
import type {
  PublicWebChatInfo,
  WhatsAppInboxMessage,
} from '../../shared/types.ts';
import { formatBstTime } from '../../shared/dateTime.ts';

interface PublicWebChatPageProps {
  uid: string;
  embed?: boolean;
}

const QUICK_PROMPTS = [
  'আমার ইন্টারনেট বিল কত বাকি?',
  'নেট চলছে না, আমার লাইন চেক করুন',
  'নতুন কানেকশন ও প্যাকেজ দেখতে চাই',
  'bKash পেমেন্ট TrxID পাঠাবো',
];

export function PublicWebChatPage({ uid, embed = false }: PublicWebChatPageProps) {
  const storageKey = `asva_webchat_${uid}`;
  const [info, setInfo] = useState<PublicWebChatInfo | null>(null);
  const [sessionToken, setSessionToken] = useState<string>('');
  const [messages, setMessages] = useState<WhatsAppInboxMessage[]>([]);
  const [aiPaused, setAiPaused] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [customerName, setCustomerName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [showProfileBar, setShowProfileBar] = useState(false);

  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  useEffect(() => {
    let active = true;
    const initChat = async () => {
      setLoading(true);
      setError(null);
      try {
        const infoRes = await fetch(
          `/api/public/webchat/${encodeURIComponent(uid)}/info`,
          { cache: 'no-store' }
        );
        const infoData = (await infoRes.json().catch(() => ({}))) as PublicWebChatInfo & {
          error?: string;
        };
        if (!infoRes.ok) {
          throw new Error(infoData.error || 'Could not load support chat.');
        }
        if (!active) return;
        setInfo(infoData);
        if (!infoData.enabled) {
          setLoading(false);
          return;
        }

        let storedToken = '';
        try {
          const rawSaved = sessionStorage.getItem(storageKey);
          if (rawSaved) {
            const parsed = JSON.parse(rawSaved) as {
              sessionToken?: string;
              customerName?: string;
              phoneNumber?: string;
            };
            storedToken = parsed.sessionToken || '';
            if (parsed.customerName) setCustomerName(parsed.customerName);
            if (parsed.phoneNumber) setPhoneNumber(parsed.phoneNumber);
          }
        } catch {
          // ignore storage errors
        }

        if (storedToken) {
          const msgRes = await fetch(
            `/api/public/webchat/${encodeURIComponent(uid)}/messages`,
            {
              headers: { 'x-webchat-token': storedToken },
              cache: 'no-store',
            }
          );
          if (msgRes.ok) {
            const msgData = (await msgRes.json()) as {
              messages: WhatsAppInboxMessage[];
              aiPaused?: boolean;
            };
            if (!active) return;
            setSessionToken(storedToken);
            setMessages(msgData.messages || []);
            setAiPaused(Boolean(msgData.aiPaused));
            setLoading(false);
            return;
          }
        }

        const sessRes = await fetch(
          `/api/public/webchat/${encodeURIComponent(uid)}/session`,
          { method: 'POST' }
        );
        const sessData = (await sessRes.json().catch(() => ({}))) as {
          sessionToken?: string;
          messages?: WhatsAppInboxMessage[];
          error?: string;
        };
        if (!sessRes.ok || !sessData.sessionToken) {
          throw new Error(sessData.error || 'Could not initialize chat session.');
        }
        if (!active) return;
        setSessionToken(sessData.sessionToken);
        setMessages(sessData.messages || []);
        try {
          sessionStorage.setItem(
            storageKey,
            JSON.stringify({ sessionToken: sessData.sessionToken })
          );
        } catch {
          // ignore
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof Error ? err.message : 'Could not load live chat.'
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void initChat();
    return () => {
      active = false;
    };
  }, [uid, storageKey]);

  useEffect(() => {
    if (!sessionToken || !info?.enabled) return;
    const timer = setInterval(() => {
      fetch(`/api/public/webchat/${encodeURIComponent(uid)}/messages`, {
        headers: { 'x-webchat-token': sessionToken },
        cache: 'no-store',
      })
        .then((res) => (res.ok ? res.json() : null))
        .then(
          (
            data: {
              messages?: WhatsAppInboxMessage[];
              aiPaused?: boolean;
            } | null
          ) => {
            if (!data) return;
            if (Array.isArray(data.messages)) {
              setMessages(data.messages);
            }
            if (typeof data.aiPaused === 'boolean') {
              setAiPaused(data.aiPaused);
            }
          }
        )
        .catch(() => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [uid, sessionToken, info?.enabled]);

  const sendMessage = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean || !sessionToken || sending) return;
    setSending(true);
    setError(null);
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          sessionToken,
          customerName: customerName.trim(),
          phoneNumber: phoneNumber.trim(),
        })
      );
    } catch {
      // ignore
    }

    const optimistic: WhatsAppInboxMessage = {
      id: `tmp_${Date.now()}`,
      channel: 'webchat',
      direction: 'in',
      sender: 'customer',
      text: clean,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);
    setInputText('');

    try {
      const res = await fetch(
        `/api/public/webchat/${encodeURIComponent(uid)}/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-webchat-token': sessionToken,
          },
          body: JSON.stringify({
            text: clean,
            customerName: customerName.trim() || undefined,
            phoneNumber: phoneNumber.trim() || undefined,
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        messages?: WhatsAppInboxMessage[];
        aiPaused?: boolean;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Failed sending message.');
      }
      if (Array.isArray(data.messages)) {
        setMessages(data.messages);
      }
      if (typeof data.aiPaused === 'boolean') {
        setAiPaused(data.aiPaused);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed sending message.');
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
          Connecting to live support...
        </div>
      </div>
    );
  }

  if (info && !info.enabled) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 text-center">
        <div className="max-w-sm rounded-xl border border-slate-200 bg-white p-6 space-y-2">
          <MessageSquare className="h-6 w-6 text-slate-400 mx-auto" />
          <h1 className="text-sm font-semibold text-slate-900">
            {info.businessName}
          </h1>
          <p className="text-xs text-slate-500">
            Web Live Chat is currently turned off. Please contact support by phone or WhatsApp.
          </p>
        </div>
      </div>
    );
  }

  const containerClass = embed
    ? 'h-screen w-full flex flex-col bg-white'
    : 'min-h-screen bg-slate-100 flex items-center justify-center sm:p-6';

  const cardClass = embed
    ? 'flex-1 flex flex-col min-h-0 bg-white'
    : 'w-full max-w-lg h-screen sm:h-[640px] flex flex-col sm:rounded-2xl sm:border sm:border-slate-200 bg-white sm:shadow-sm overflow-hidden';

  return (
    <div className={containerClass}>
      <div className={cardClass}>
        {/* Header */}
        <header className="flex items-center justify-between gap-3 bg-slate-900 px-4 py-3 text-white shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300 shrink-0">
              <Wifi className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold truncate">
                {info?.title || info?.businessName || 'Live ISP Support'}
              </h1>
              <p className="text-[11px] text-slate-300 truncate">
                {aiPaused
                  ? 'Live Human Support Connected'
                  : 'AI Instant Support · 24/7 Online'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowProfileBar((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 cursor-pointer shrink-0"
          >
            <User className="h-3 w-3" />
            {phoneNumber ? phoneNumber : 'My Info'}
          </button>
        </header>

        {/* Optional Customer Identity Bar for SmartISP / MikroTik Live Check */}
        {showProfileBar && (
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 grid grid-cols-2 gap-2 shrink-0">
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Your Name (আপনার নাম)"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <input
              type="text"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder="Phone / PPPoE ID (017...)"
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>
        )}

        {/* Messages */}
        <div className="flex-1 overflow-y-auto bg-slate-50/70 p-4 space-y-3">
          {info?.welcomeMessage && (
            <div className="flex items-start gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700 shrink-0 mt-0.5">
                <Bot className="h-3.5 w-3.5" />
              </div>
              <div className="max-w-[85%] rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-800 whitespace-pre-wrap">
                {info.welcomeMessage}
              </div>
            </div>
          )}

          {messages.length === 0 && (
            <div className="pt-1 flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void sendMessage(q)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-slate-400 hover:bg-slate-50 cursor-pointer text-left"
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          {messages.map((m) => {
            const isCust = m.sender === 'customer';
            return (
              <div
                key={m.id}
                className={`flex flex-col ${
                  isCust ? 'items-end' : 'items-start'
                }`}
              >
                <div
                  className={`max-w-[84%] rounded-xl px-3.5 py-2 text-xs leading-relaxed space-y-1 ${
                    isCust
                      ? 'bg-slate-900 text-white'
                      : m.sender === 'staff'
                        ? 'border border-sky-200 bg-sky-50 text-slate-900'
                        : 'border border-slate-200 bg-white text-slate-900'
                  }`}
                >
                  <div
                    className={`flex items-center justify-between gap-3 text-[10px] font-semibold ${
                      isCust
                        ? 'text-slate-300'
                        : m.sender === 'staff'
                          ? 'text-sky-700'
                          : 'text-emerald-700'
                    }`}
                  >
                    <span>
                      {isCust
                        ? 'You'
                        : m.sender === 'staff'
                          ? 'Support Agent'
                          : 'AI Assistant'}
                    </span>
                    <span className="font-mono font-normal opacity-80">
                      {formatBstTime(m.timestamp, false)}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap">{m.text}</p>
                </div>
              </div>
            );
          })}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-700" />
              AI is typing...
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(inputText);
          }}
          className="border-t border-slate-200 bg-white p-3 flex items-center gap-2 shrink-0"
        >
          <input
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder="বাংলা বা ইংরেজিতে মেসেজ লিখুন..."
            className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:bg-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !inputText.trim() || !sessionToken}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer shrink-0"
          >
            <Send className="h-3.5 w-3.5" />
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
