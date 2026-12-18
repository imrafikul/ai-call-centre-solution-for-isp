import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BookOpen,
  Clock,
  GraduationCap,
  Headphones,
  History,
  KeyRound,
  Loader2,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOff,
  PhoneOutgoing,
  Plug,
  Radio,
  Receipt,
  RefreshCw,
  Send,
  Settings,
  Shield,
  Sparkles,
  Square,
  User as UserIcon,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  formatBstTime,
  getBstHeaderClock,
} from './shared/dateTime.ts';
import { buildCustomerQuickLinks } from './shared/messagingLinks.ts';
import type {
  ActiveCallState,
  AgentStatusSnapshot,
  AiTrainerProfile,
  AiTrainingItem,
  BroadcastState,
  CallHistoryRecord,
  CampaignState,
  ComplaintRecord,
  CustomerMessageChannel,
  CustomerMessageLog,
  InventoryItem,
  IspPackageItem,
  LogEntry,
  OutageNoticeConfig,
  PaymentSmsInboxRecord,
  PaymentTransactionRecord,
  PersonalApiServerStatus,
  PublicAgentConfig,
  ServerWsEvent,
  SipRegistrationState,
  SmartIspSyncSummary,
  TranscriptEntry,
  UserAccount,
  WhatsAppChatThread,
  WhatsAppSessionSnapshot,
} from './shared/types.ts';
import {
  fetchCurrentSession,
  logoutSession,
  updateMyProfile,
  type AuthSessionResponse,
} from './client/services/authService.ts';
import { useBrowserTestCall } from './client/hooks/useBrowserTestCall.ts';
import { useBrowserLiveMonitor } from './client/hooks/useBrowserLiveMonitor.ts';
import { AuthGate } from './client/components/AuthGate.tsx';
import { ConfigForm, type ConfigSavePayload } from './client/components/ConfigForm.tsx';
import { CallHistoryView } from './client/components/CallHistoryView.tsx';
import { AccountBillingView } from './client/components/AccountBillingView.tsx';
import { AdminPanelView } from './client/components/AdminPanelView.tsx';
import { OutboundCampaignView } from './client/components/OutboundCampaignView.tsx';
import { DeploymentGuide } from './client/components/DeploymentGuide.tsx';
import { AiTrainerView } from './client/components/AiTrainerView.tsx';
import { InsightsTicketsView } from './client/components/InsightsTicketsView.tsx';
import { ProfileModal } from './client/components/ProfileModal.tsx';
import { PublicBookingPage } from './client/components/PublicBookingPage.tsx';
import { PublicWebChatPage } from './client/components/PublicWebChatPage.tsx';
import { PublicCustomerPortalPage } from './client/components/PublicCustomerPortalPage.tsx';
import { PublicTechJobPage } from './client/components/PublicTechJobPage.tsx';
import { PublicCollectorPortalPage } from './client/components/PublicCollectorPortalPage.tsx';
import { ConfigAssistantChat } from './client/components/ConfigAssistantChat.tsx';
import { IspBillingSuiteView } from './client/components/IspBillingSuiteView.tsx';
import { QuickConnectModal } from './client/components/QuickConnectModal.tsx';

type NavTab =
  | 'monitor'
  | 'billing'
  | 'trainer'
  | 'campaign'
  | 'analytics'
  | 'config'
  | 'history'
  | 'account'
  | 'admin'
  | 'deploy';

export default function App() {
  const searchParams = new URLSearchParams(window.location.search);

  const pathBookingMatch = window.location.pathname.match(
    /^\/book\/([a-zA-Z0-9_\-]{1,128})\/?$/
  );
  const queryBookingUid = searchParams.get('book');
  const publicBookingUid =
    pathBookingMatch?.[1] ||
    (queryBookingUid && /^[a-zA-Z0-9_\-]{1,128}$/.test(queryBookingUid.trim())
      ? queryBookingUid.trim()
      : null);

  const pathChatMatch = window.location.pathname.match(
    /^\/chat\/([a-zA-Z0-9_\-]{1,128})\/?$/
  );
  const queryChatUid = searchParams.get('chat');
  const publicChatUid =
    pathChatMatch?.[1] ||
    (queryChatUid && /^[a-zA-Z0-9_\-]{1,128}$/.test(queryChatUid.trim())
      ? queryChatUid.trim()
      : null);
  const publicChatEmbed = searchParams.get('embed') === '1';

  const pathPortalMatch = window.location.pathname.match(
    /^\/portal\/([a-zA-Z0-9_\-]{1,128})\/?$/
  );
  const queryPortalUid = searchParams.get('portal');
  const publicPortalUid =
    pathPortalMatch?.[1] ||
    (queryPortalUid && /^[a-zA-Z0-9_\-]{1,128}$/.test(queryPortalUid.trim())
      ? queryPortalUid.trim()
      : null);

  const pathTechMatch = window.location.pathname.match(
    /^\/tech\/([a-zA-Z0-9_\-]{1,128})\/?$/
  );
  const queryTechUid = searchParams.get('tech');
  const publicTechUid =
    pathTechMatch?.[1] ||
    (queryTechUid && /^[a-zA-Z0-9_\-]{1,128}$/.test(queryTechUid.trim())
      ? queryTechUid.trim()
      : null);
  const publicTechToken = searchParams.get('token') || '';

  const pathCollectMatch = window.location.pathname.match(
    /^\/collect\/([a-zA-Z0-9_\-]{1,128})\/?$/
  );
  const queryCollectUid = searchParams.get('collect');
  const publicCollectUid =
    pathCollectMatch?.[1] ||
    (queryCollectUid && /^[a-zA-Z0-9_\-]{1,128}$/.test(queryCollectUid.trim())
      ? queryCollectUid.trim()
      : null);
  const publicCollectToken = searchParams.get('token') || '';

  const isPublicPage = Boolean(
    publicBookingUid ||
      publicChatUid ||
      publicPortalUid ||
      publicTechUid ||
      publicCollectUid
  );

  const [authReady, setAuthReady] = useState(false);
  const [account, setAccount] = useState<UserAccount | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [personalApiStatus, setPersonalApiStatus] =
    useState<PersonalApiServerStatus>({
      hasPersonalSecret: false,
      webhookUrl: '',
      usePersonalApi: false,
    });

  const [activeTab, setActiveTab] = useState<NavTab>('monitor');
  const [config, setConfig] = useState<PublicAgentConfig | null>(null);
  const [sipState, setSipState] =
    useState<SipRegistrationState>('unconfigured');
  const [sipStatusMessage, setSipStatusMessage] = useState(
    'Connecting to voice gateway...'
  );
  const [natExternalAddress, setNatExternalAddress] = useState<string | null>(
    null
  );
  const [localBindAddress, setLocalBindAddress] = useState<string | null>(null);
  const [lastKeepAliveAt, setLastKeepAliveAt] = useState<string | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [history, setHistory] = useState<CallHistoryRecord[]>([]);
  const [tickets, setTickets] = useState<ComplaintRecord[]>([]);
  const [messages, setMessages] = useState<CustomerMessageLog[]>([]);
  const [whatsappInbox, setWhatsappInbox] = useState<WhatsAppChatThread[]>([]);
  const [payments, setPayments] = useState<PaymentTransactionRecord[]>([]);
  const [paymentSmsInbox, setPaymentSmsInbox] = useState<PaymentSmsInboxRecord[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [billingRefreshNonce, setBillingRefreshNonce] = useState(0);
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  const [dndNumbers, setDndNumbers] = useState<string[]>([]);
  const [smartIspSync, setSmartIspSync] = useState<SmartIspSyncSummary | null>(
    null
  );
  const [outageNotice, setOutageNotice] = useState<OutageNoticeConfig>({
    enabled: false,
    area: '',
    message: '',
    eta: '',
    updatedAt: '',
  });
  const [outageEditorOpen, setOutageEditorOpen] = useState(false);
  const [outageArea, setOutageArea] = useState('');
  const [outageMessage, setOutageMessage] = useState('');
  const [outageEta, setOutageEta] = useState('');
  const [savingOutage, setSavingOutage] = useState(false);
  const [outageWaBusy, setOutageWaBusy] = useState(false);
  const [outageWaNotice, setOutageWaNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [broadcastState, setBroadcastState] = useState<BroadcastState>({
    status: 'idle',
    channel: 'whatsapp',
    audience: 'expiring_soon',
    zone: '',
    template: '',
    delaySec: 6,
    total: 0,
    sent: 0,
    failed: 0,
    startedAt: null,
    finishedAt: null,
  });
  const [campaign, setCampaign] = useState<CampaignState>({
    id: 'default',
    name: 'Bill Payment Reminder Campaign',
    status: 'idle',
    campaignMode: 'billing_reminder',
    delayBetweenCallsSec: 5,
    ringTimeoutSec: 28,
    maxRetries: 2,
    retryDelayMin: 30,
    reminderTemplate: '',
    schedule: {
      enabled: false,
      startTime: '16:00',
      endTime: '20:00',
      timezone: 'Asia/Dhaka',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      autoStartOnUpload: false,
      holidays: [],
    },
    uploadedSheetName: null,
    uploadedAt: null,
    googleSheetUrl: null,
    lastSheetSyncAt: null,
    holdReason: null,
    currentContactId: null,
    contacts: [],
    updatedAt: new Date().toISOString(),
  });
  const [availableVoices, setAvailableVoices] = useState<
    Array<{ id: string; name: string; tone: string }>
  >([]);
  const [logFilter, setLogFilter] = useState<
    'ALL' | 'SIP' | 'NAT' | 'RTP' | 'GEMINI' | 'SYSTEM'
  >('ALL');
  const [wsConnected, setWsConnected] = useState(false);
  const [httpFallbackActive, setHttpFallbackActive] = useState(false);
  const [sipActionBusy, setSipActionBusy] = useState(false);
  const [receiveIncomingCalls, setReceiveIncomingCalls] = useState(true);
  const [incomingToggleBusy, setIncomingToggleBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [bstClockText, setBstClockText] = useState(() => getBstHeaderClock());
  const [whisperInput, setWhisperInput] = useState('');
  const [callerSimInput, setCallerSimInput] = useState('');
  const [sendingWhisper, setSendingWhisper] = useState(false);
  const [whisperNotice, setWhisperNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [sendingLiveMsg, setSendingLiveMsg] = useState(false);
  const [quickDialPhone, setQuickDialPhone] = useState('');
  const [quickDialName, setQuickDialName] = useState('');
  const [quickDialTopic, setQuickDialTopic] = useState('');
  const [quickDialBypassDnd, setQuickDialBypassDnd] = useState(false);
  const [quickDialBusy, setQuickDialBusy] = useState(false);
  const [quickDialNotice, setQuickDialNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [waSession, setWaSession] = useState<WhatsAppSessionSnapshot>({
    state: 'disconnected',
    qrDataUrl: null,
    phoneNumber: null,
    pushName: null,
    lastError: null,
    updatedAt: '',
  });

  useEffect(() => {
    const timer = setInterval(() => {
      setBstClockText(getBstHeaderClock());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const wsRef = useRef<WebSocket | null>(null);
  const transcriptContainerRef = useRef<HTMLDivElement | null>(null);
  const [autoScrollTranscript, setAutoScrollTranscript] = useState(false);
  const authTokenRef = useRef<string | null>(null);
  const activeUidRef = useRef<string | null>(null);

  const resetTenantUiState = useCallback(() => {
    setConfig(null);
    setWsConnected(false);
    setHttpFallbackActive(false);
    setSipState('unconfigured');
    setSipStatusMessage('Connecting to voice gateway...');
    setNatExternalAddress(null);
    setLocalBindAddress(null);
    setLastKeepAliveAt(null);
    setActiveCall(null);
    setTranscript([]);
    setLogs([]);
    setHistory([]);
    setTickets([]);
    setMessages([]);
    setWhatsappInbox([]);
    setPayments([]);
    setPaymentSmsInbox([]);
    setInventory([]);
    setDndNumbers([]);
    setSmartIspSync(null);
    setWhisperInput('');
    setCallerSimInput('');
    setWhisperNotice(null);
    setQuickDialPhone('');
    setQuickDialName('');
    setQuickDialTopic('');
    setQuickDialBypassDnd(false);
    setQuickDialNotice(null);
    setWaSession({
      state: 'disconnected',
      qrDataUrl: null,
      phoneNumber: null,
      pushName: null,
      lastError: null,
      updatedAt: '',
    });
    setOutageNotice({
      enabled: false,
      area: '',
      message: '',
      eta: '',
      updatedAt: '',
    });
    setOutageEditorOpen(false);
    setOutageArea('');
    setOutageMessage('');
    setOutageEta('');
    setAvailableVoices([]);
    setBroadcastState({
      status: 'idle',
      channel: 'whatsapp',
      audience: 'expiring_soon',
      zone: '',
      template: '',
      delaySec: 6,
      total: 0,
      sent: 0,
      failed: 0,
      startedAt: null,
      finishedAt: null,
    });
    setActiveTab('monitor');
    setCampaign({
      id: 'default',
      name: 'Bill Payment Reminder Campaign',
      status: 'idle',
      campaignMode: 'billing_reminder',
      delayBetweenCallsSec: 5,
      ringTimeoutSec: 28,
      maxRetries: 2,
      retryDelayMin: 30,
      reminderTemplate: '',
      schedule: {
        enabled: false,
        startTime: '16:00',
        endTime: '20:00',
        timezone: 'Asia/Dhaka',
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
        autoStartOnUpload: false,
        holidays: [],
      },
      uploadedSheetName: null,
      uploadedAt: null,
      googleSheetUrl: null,
      lastSheetSyncAt: null,
      holdReason: null,
      currentContactId: null,
      contacts: [],
      updatedAt: new Date().toISOString(),
    });
    setWsConnected(false);
    setReceiveIncomingCalls(true);
    setIncomingToggleBusy(false);
    setProfileOpen(false);
    setPersonalApiStatus({
      hasPersonalSecret: false,
      webhookUrl: '',
      usePersonalApi: false,
    });
  }, []);

  const getIdToken = useCallback(async () => {
    return authTokenRef.current;
  }, []);

  const authFetch = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const token = await getIdToken();
      if (!token) throw new Error('Not authenticated.');
      const headers = new Headers(init.headers || {});
      headers.set('Authorization', `Bearer ${token}`);
      headers.set('X-Requested-With', 'XMLHttpRequest');
      if (init.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      return fetch(url, { ...init, credentials: 'include', headers });
    },
    [getIdToken]
  );

  const loadConfigForAuthenticatedUser = useCallback(
    async (token: string, expectedUid: string) => {
      const cfgRes = await fetch('/api/config', {
        credentials: 'include',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      if (activeUidRef.current !== expectedUid) return;
      if (cfgRes.ok) {
        const localCfg = (await cfgRes.json()) as PublicAgentConfig;
        setReceiveIncomingCalls(localCfg.receiveIncomingCalls !== false);
        setConfig(localCfg);
      }
    },
    []
  );

  const applyAuthenticatedSession = useCallback(
    async (session: AuthSessionResponse) => {
      const nextUid = session.account.uid;
      if (activeUidRef.current !== nextUid) {
        activeUidRef.current = nextUid;
        resetTenantUiState();
      }
      authTokenRef.current = session.token;
      setAccount(session.account);
      setPersonalApiStatus(session.personalApi);
      setAuthError(null);
      await loadConfigForAuthenticatedUser(session.token, nextUid);
    },
    [loadConfigForAuthenticatedUser, resetTenantUiState]
  );

  const refreshAccountSession = useCallback(async () => {
    const session = await fetchCurrentSession();
    if (!session) {
      authTokenRef.current = null;
      activeUidRef.current = null;
      setAccount(null);
      resetTenantUiState();
      return;
    }
    await applyAuthenticatedSession(session);
  }, [applyAuthenticatedSession, resetTenantUiState]);

  // Initial session hydration from HttpOnly session cookie
  useEffect(() => {
    if (isPublicPage) return;
    let cancelled = false;
    (async () => {
      try {
        const session = await fetchCurrentSession();
        if (cancelled) return;
        if (!session) {
          authTokenRef.current = null;
          activeUidRef.current = null;
          setAccount(null);
        } else {
          await applyAuthenticatedSession(session);
        }
      } catch (err) {
        if (!cancelled) {
          setAuthError(
            err instanceof Error
              ? err.message
              : 'Failed to load account session.'
          );
        }
      } finally {
        if (!cancelled) {
          setAuthReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyAuthenticatedSession, isPublicPage]);

  const sendWs = useCallback((payload: unknown) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  }, []);

  const directServerModeUi = Boolean(
    config?.aiEngineMode === 'direct_server' ||
      (config?.aiEngineMode !== 'gemini_live' &&
        !config?.geminiApiKeyConfigured) ||
      activeCall?.activeEngine === 'direct_server'
  );

  const {
    isTesting,
    micNotice,
    testError,
    setTestError,
    startTestCall,
    stopTestCall,
    playPcm24kBase64,
    handleInterrupted,
  } = useBrowserTestCall(sendWs, {
    languageMode: config?.languageMode,
    enableSpeechRecognition: directServerModeUi,
    allowMiclessFallback: directServerModeUi,
  });

  const {
    isListening: isMonitorListening,
    isTakeover: isMonitorTakeover,
    monitorError,
    setMonitorError,
    startListening: startMonitorListening,
    stopListening: stopMonitorListening,
    startTakeover: startMonitorTakeover,
    stopTakeover: stopMonitorTakeover,
    playMonitorAudio16k,
  } = useBrowserLiveMonitor(sendWs, Boolean(activeCall));

  const playAudioRef = useRef(playPcm24kBase64);
  const playMonitorAudioRef = useRef(playMonitorAudio16k);
  const interruptedRef = useRef(handleInterrupted);
  const stopTestRef = useRef(stopTestCall);
  playAudioRef.current = playPcm24kBase64;
  playMonitorAudioRef.current = playMonitorAudio16k;
  interruptedRef.current = handleInterrupted;
  stopTestRef.current = stopTestCall;

  const applySnapshot = useCallback((snap: AgentStatusSnapshot) => {
    setSipState(snap.sipState);
    setSipStatusMessage(snap.sipStatusMessage);
    setNatExternalAddress(snap.natExternalAddress);
    setLocalBindAddress(snap.localBindAddress);
    setLastKeepAliveAt(snap.lastKeepAliveAt);
    setActiveCall(snap.activeCall);
    setTranscript(snap.transcript);
    setLogs(snap.recentLogs);
    setHistory(snap.callHistory);
    if (snap.campaign) setCampaign(snap.campaign);
    if (snap.tickets) setTickets(snap.tickets);
    if (snap.messages) setMessages(snap.messages);
    if (snap.whatsappSession) setWaSession(snap.whatsappSession);
    if (snap.whatsappInbox) setWhatsappInbox(snap.whatsappInbox);
    if (snap.payments) setPayments(snap.payments);
    if (snap.paymentSmsInbox) setPaymentSmsInbox(snap.paymentSmsInbox);
    if (snap.inventory) setInventory(snap.inventory);
    if (snap.dndNumbers) setDndNumbers(snap.dndNumbers);
    if (snap.smartIspSync) setSmartIspSync(snap.smartIspSync);
    if (snap.broadcast) setBroadcastState(snap.broadcast);
    if (snap.outageNotice) {
      setOutageNotice(snap.outageNotice);
      setOutageArea(snap.outageNotice.area || '');
      setOutageMessage(snap.outageNotice.message || '');
      setOutageEta(snap.outageNotice.eta || '');
    }
    setAvailableVoices(snap.availableVoices);
    setReceiveIncomingCalls(snap.receiveIncomingCalls !== false);
  }, []);

  const applySnapshotRef = useRef(applySnapshot);
  applySnapshotRef.current = applySnapshot;

  // Live WebSocket connection (authenticated per user UID) with automatic HTTP /api/status fallback
  const currentUid = account?.uid ?? null;
  useEffect(() => {
    if (isPublicPage || !authReady || !currentUid) return;

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let httpPollTimer: ReturnType<typeof setInterval> | null = null;
    let wsHasConnected = false;

    const pollHttpSnapshot = async () => {
      if (cancelled || wsHasConnected) return;
      const token = authTokenRef.current;
      if (!token || activeUidRef.current !== currentUid) return;
      try {
        const res = await fetch('/api/status', {
          credentials: 'include',
          cache: 'no-store',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!res.ok || cancelled || wsHasConnected) return;
        const snap = (await res.json()) as AgentStatusSnapshot;
        if (cancelled || wsHasConnected) return;
        setHttpFallbackActive(true);
        applySnapshotRef.current(snap);
      } catch {
        // ignore transient network errors
      }
    };

    void pollHttpSnapshot();
    httpPollTimer = setInterval(() => {
      void pollHttpSnapshot();
    }, 3000);

    const connect = () => {
      if (cancelled) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = async () => {
        try {
          const token = authTokenRef.current;
          if (!token || activeUidRef.current !== currentUid || cancelled) {
            ws.close();
            return;
          }
          if (ws.readyState !== WebSocket.OPEN) return;
          ws.send(JSON.stringify({ type: 'auth', token }));
        } catch {
          if (!cancelled) {
            try {
              ws.close();
            } catch {
              // ignore
            }
          }
        }
      };

      ws.onclose = () => {
        if (!cancelled) {
          wsHasConnected = false;
          setWsConnected(false);
          reconnectTimer = setTimeout(connect, 2000);
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as ServerWsEvent;
          if (msg.type === 'snapshot') {
            wsHasConnected = true;
            setWsConnected(true);
            setHttpFallbackActive(false);
            applySnapshotRef.current(msg.payload);
          } else if (msg.type === 'sip:status') {
            setSipState(msg.payload.sipState);
            setSipStatusMessage(msg.payload.sipStatusMessage);
            setNatExternalAddress(msg.payload.natExternalAddress);
            setLocalBindAddress(msg.payload.localBindAddress);
            setLastKeepAliveAt(msg.payload.lastKeepAliveAt);
          } else if (msg.type === 'incomingCalls:update') {
            setReceiveIncomingCalls(Boolean(msg.payload));
          } else if (msg.type === 'call:update') {
            setActiveCall(msg.payload);
            if (!msg.payload) {
              stopTestRef.current(false);
            }
          } else if (msg.type === 'transcript:append') {
            setTranscript((prev) => [...prev.slice(-249), msg.payload]);
          } else if (msg.type === 'log:append') {
            setLogs((prev) => [msg.payload, ...prev].slice(0, 120));
          } else if (msg.type === 'history:append') {
            setHistory((prev) => [msg.payload, ...prev].slice(0, 200));
          } else if (msg.type === 'campaign:update') {
            setCampaign(msg.payload);
          } else if (msg.type === 'tickets:update') {
            setTickets(msg.payload);
          } else if (msg.type === 'messages:update') {
            setMessages(msg.payload);
          } else if (msg.type === 'whatsapp:update') {
            setWaSession(msg.payload);
          } else if (msg.type === 'whatsapp_inbox:update') {
            setWhatsappInbox(msg.payload);
          } else if (msg.type === 'payments:update') {
            setPayments(msg.payload);
          } else if (msg.type === 'payment_sms:update') {
            setPaymentSmsInbox(msg.payload);
          } else if (msg.type === 'outage:update') {
            setOutageNotice(msg.payload);
            setOutageArea(msg.payload.area || '');
            setOutageMessage(msg.payload.message || '');
            setOutageEta(msg.payload.eta || '');
          } else if (msg.type === 'dnd:update') {
            setDndNumbers(msg.payload);
          } else if (msg.type === 'smartisp:update') {
            setSmartIspSync(msg.payload);
          } else if (msg.type === 'broadcast:update') {
            setBroadcastState(msg.payload);
          } else if (msg.type === 'inventory:update') {
            setInventory(msg.payload);
          } else if (msg.type === 'billing:update') {
            setBillingRefreshNonce((n) => n + 1);
          } else if (msg.type === 'call:audio') {
            playMonitorAudioRef.current(msg.payload);
          } else if (msg.type === 'test:audio') {
            playAudioRef.current(msg.payload.audio);
          } else if (msg.type === 'test:interrupted') {
            interruptedRef.current();
          } else if (msg.type === 'test:error') {
            setTestError(msg.payload.message);
            stopTestRef.current(false);
          }
        } catch {
          // ignore malformed event
        }
      };
    };

    connect();

    // Unthrottled Web Worker executes keepalive fetch directly on the worker thread (resists background tab throttling)
    let heartbeatWorker: Worker | null = null;
    let heartbeatWorkerUrl: string | null = null;
    try {
      const keepAliveEndpoint = `${window.location.origin}/api/keepalive`;
      const workerCode = `
        const endpoint = ${JSON.stringify(keepAliveEndpoint)};
        const beat = () => {
          fetch(endpoint, { method: 'GET', credentials: 'include', cache: 'no-store' }).catch(() => {});
          postMessage('tick');
        };
        beat();
        setInterval(beat, 12000);
      `;
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      heartbeatWorkerUrl = URL.createObjectURL(blob);
      heartbeatWorker = new Worker(heartbeatWorkerUrl);
      heartbeatWorker.onmessage = () => {
        if (cancelled) return;
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          try {
            wsRef.current.send(JSON.stringify({ type: 'ping' }));
          } catch {
            // ignore
          }
        }
      };
    } catch {
      // Fallback if Worker is unavailable
    }

    const handleResumeConnection = () => {
      if (cancelled) return;
      if (
        document.visibilityState === 'visible' &&
        (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED)
      ) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        connect();
      }
    };

    document.addEventListener('visibilitychange', handleResumeConnection);
    window.addEventListener('online', handleResumeConnection);

    return () => {
      cancelled = true;
      if (heartbeatWorker) heartbeatWorker.terminate();
      if (heartbeatWorkerUrl) URL.revokeObjectURL(heartbeatWorkerUrl);
      document.removeEventListener('visibilitychange', handleResumeConnection);
      window.removeEventListener('online', handleResumeConnection);
      if (httpPollTimer) clearInterval(httpPollTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [authReady, currentUid, isPublicPage, setTestError]);

  useEffect(() => {
    if (!autoScrollTranscript) return;
    const container = transcriptContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [transcript, autoScrollTranscript]);

  const handleSaveConfig = async (payload: ConfigSavePayload) => {
    const res = await authFetch('/api/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || 'Failed to save configuration');
    }
    const updated = (await res.json()) as PublicAgentConfig;
    setConfig(updated);
  };

  const syncTrainerToServer = async (payload: {
    trainerProfile?: AiTrainerProfile;
    trainingItems?: AiTrainingItem[];
    ispPackages?: IspPackageItem[];
    coverageAreas?: string[];
  }) => {
    const res = await authFetch('/api/trainer', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        (errBody as { error?: string }).error ||
          'Failed to save AI Trainer instructions'
      );
    }
    const updated = (await res.json()) as {
      trainerProfile: AiTrainerProfile;
      trainingItems: AiTrainingItem[];
      ispPackages: IspPackageItem[];
      coverageAreas: string[];
    };
    setConfig((prev) =>
      prev
        ? {
            ...prev,
            trainerProfile: updated.trainerProfile,
            trainingItems: updated.trainingItems,
            ispPackages: updated.ispPackages,
            coverageAreas: updated.coverageAreas,
          }
        : prev
    );
    return updated;
  };

  const handleSaveTrainerProfile = async (nextProfile: AiTrainerProfile) => {
    await syncTrainerToServer({ trainerProfile: nextProfile });
  };

  const handleUpsertTrainingItem = async (item: AiTrainingItem) => {
    const currentItems = config?.trainingItems || [];
    const exists = currentItems.some((i) => i.id === item.id);
    const nextItems = exists
      ? currentItems.map((i) => (i.id === item.id ? item : i))
      : [item, ...currentItems];
    await syncTrainerToServer({ trainingItems: nextItems });
  };

  const handleBulkAddTrainingItems = async (newItems: AiTrainingItem[]) => {
    const currentItems = config?.trainingItems || [];
    const nextItems = [...newItems, ...currentItems].slice(0, 100);
    await syncTrainerToServer({ trainingItems: nextItems });
  };

  const handleDeleteTrainingItem = async (itemId: string) => {
    const currentItems = config?.trainingItems || [];
    const nextItems = currentItems.filter((i) => i.id !== itemId);
    await syncTrainerToServer({ trainingItems: nextItems });
  };

  const handleSaveCatalog = async (
    ispPackages: IspPackageItem[],
    coverageAreas: string[]
  ) => {
    await syncTrainerToServer({ ispPackages, coverageAreas });
  };

  const handleTestTelegram = async (payload: {
    telegramBotToken?: string;
    telegramChatId: string;
  }) => {
    const res = await authFetch('/api/telegram/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(
        errBody.error || 'Failed to send Telegram test notification'
      );
    }
  };

  const handleToggleSip = async () => {
    setSipActionBusy(true);
    try {
      if (sipState === 'registered' || sipState === 'registering') {
        await authFetch('/api/sip/stop', { method: 'POST' });
      } else {
        await authFetch('/api/sip/register', { method: 'POST' });
      }
    } finally {
      setSipActionBusy(false);
    }
  };

  const handleToggleIncomingCalls = async () => {
    if (incomingToggleBusy) return;
    const nextEnabled = !receiveIncomingCalls;
    setIncomingToggleBusy(true);
    try {
      const res = await authFetch('/api/incoming-calls', {
        method: 'POST',
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          receiveIncomingCalls?: boolean;
          config?: PublicAgentConfig;
        };
        const nextConfig = data.config ?? (data as unknown as PublicAgentConfig);
        setReceiveIncomingCalls(
          (data.receiveIncomingCalls ?? nextConfig.receiveIncomingCalls) !== false
        );
        if (nextConfig && typeof nextConfig === 'object' && 'sipDomain' in nextConfig) {
          setConfig(nextConfig);
        }
      }
    } finally {
      setIncomingToggleBusy(false);
    }
  };

  const handleSaveProfile = async (updates: {
    displayName: string;
    phoneNumber: string;
    currentPassword?: string;
    newPassword?: string;
  }) => {
    if (!account) {
      throw new Error('Not signed in.');
    }
    const res = await updateMyProfile(authTokenRef.current, updates);
    if (res.token) {
      authTokenRef.current = res.token;
    }
    setAccount(res.account);
  };

  const handleHangup = async () => {
    if (isTesting) {
      stopTestCall(true);
    } else {
      await authFetch('/api/call/hangup', { method: 'POST' });
    }
  };

  const handleTransfer = async (extensionOverride?: string) => {
    const ext =
      (extensionOverride || config?.transferExtension || '101').trim() || '101';
    await authFetch('/api/call/transfer', {
      method: 'POST',
      body: JSON.stringify({ extension: ext }),
    });
  };

  const handleSendWhisper = async (e: React.FormEvent) => {
    e.preventDefault();
    const instruction = whisperInput.trim();
    if (!instruction || !activeCall) return;
    setSendingWhisper(true);
    setWhisperNotice(null);
    try {
      const res = await authFetch('/api/call/whisper', {
        method: 'POST',
        body: JSON.stringify({ instruction }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed sending whisper.');
      setWhisperInput('');
      setWhisperNotice({ ok: true, text: 'Whisper sent silently to AI.' });
      setTimeout(() => setWhisperNotice(null), 2500);
    } catch (err) {
      setWhisperNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Whisper failed.',
      });
    } finally {
      setSendingWhisper(false);
    }
  };

  const handleSendLiveCustomerMessage = async (
    channel: CustomerMessageChannel
  ) => {
    if (!activeCall) return;
    setSendingLiveMsg(true);
    try {
      const res = await authFetch('/api/messages/send', {
        method: 'POST',
        body: JSON.stringify({
          channel,
          phoneNumber: activeCall.callerNumber,
          customerName: activeCall.matchedCustomerName,
          username: activeCall.matchedCustomerUsername,
          templateKind: 'payment',
          templateCtx: {
            due: activeCall.matchedCustomerDue,
          },
          callId: activeCall.callId,
        }),
      });
      if (res.ok) {
        const entry = (await res.json()) as CustomerMessageLog;
        setMessages((prev) => [entry, ...prev.filter((m) => m.id !== entry.id)]);
      }
    } catch {
      // silent fallback
    } finally {
      setSendingLiveMsg(false);
    }
  };

  const handleDialManualNumber = async (params: {
    phoneNumber: string;
    customerName?: string;
    topic?: string;
    bypassDnd?: boolean;
  }) => {
    const res = await authFetch('/api/call/dial', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      matchedCustomer?: string;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || 'Failed dialing number.');
    }
    return data;
  };

  const handleSubmitQuickDial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickDialPhone.trim()) return;
    setQuickDialBusy(true);
    setQuickDialNotice(null);
    try {
      const result = await handleDialManualNumber({
        phoneNumber: quickDialPhone.trim(),
        customerName: quickDialName.trim() || undefined,
        topic: quickDialTopic.trim() || undefined,
        bypassDnd: quickDialBypassDnd,
      });
      setQuickDialNotice({
        ok: true,
        text: result.message || `Dialing ${quickDialPhone.trim()} via SIP...`,
      });
      setQuickDialPhone('');
      setQuickDialName('');
      setQuickDialTopic('');
      setTimeout(() => setQuickDialNotice(null), 5000);
    } catch (err) {
      setQuickDialNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed dialing number.',
      });
    } finally {
      setQuickDialBusy(false);
    }
  };

  const handleSaveOutage = async (nextEnabled: boolean) => {
    setSavingOutage(true);
    try {
      const res = await authFetch('/api/outage', {
        method: 'POST',
        body: JSON.stringify({
          enabled: nextEnabled,
          area: outageArea.trim(),
          message:
            outageMessage.trim() ||
            'Main fiber cable maintenance is ongoing in this area.',
          eta: outageEta.trim(),
        }),
      });
      if (res.ok) {
        const updated = (await res.json()) as OutageNoticeConfig;
        setOutageNotice(updated);
        if (!nextEnabled) setOutageEditorOpen(false);
      }
    } finally {
      setSavingOutage(false);
    }
  };

  const handleBroadcastOutageWhatsApp = async () => {
    setOutageWaBusy(true);
    setOutageWaNotice(null);
    try {
      const res = await authFetch('/api/outage/broadcast-whatsapp', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          data.error || 'Failed to broadcast outage via WhatsApp.'
        );
      }
      setOutageWaNotice({
        ok: true,
        text:
          data.sent > 0
            ? `Sent outage notice to ${data.sent}/${data.targeted} WhatsApp customers${data.area ? ` (${data.area})` : ''}${data.failed ? ` · ${data.failed} failed` : ''}.`
            : `No matching customers messaged (${data.targeted || 0} targeted, ${data.skippedDnd || 0} DND skipped).`,
      });
    } catch (err) {
      setOutageWaNotice({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'Failed to broadcast outage via WhatsApp.',
      });
    } finally {
      setOutageWaBusy(false);
    }
  };

  const handleClearHistory = async () => {
    await authFetch('/api/history', { method: 'DELETE' });
    setHistory([]);
  };

  const handleSignOut = async () => {
    try {
      if (isTesting) stopTestCall(true);
      wsRef.current?.close();
      await logoutSession();
      authTokenRef.current = null;
      activeUidRef.current = null;
      setAccount(null);
      resetTenantUiState();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Failed to sign out.'
      );
    } finally {
      setActiveTab('monitor');
    }
  };

  if (publicBookingUid) {
    return <PublicBookingPage uid={publicBookingUid} />;
  }

  if (publicChatUid) {
    return <PublicWebChatPage uid={publicChatUid} embed={publicChatEmbed} />;
  }

  if (publicPortalUid) {
    return <PublicCustomerPortalPage uid={publicPortalUid} />;
  }

  if (publicTechUid) {
    return <PublicTechJobPage uid={publicTechUid} token={publicTechToken} />;
  }

  if (publicCollectUid) {
    return (
      <PublicCollectorPortalPage
        uid={publicCollectUid}
        token={publicCollectToken}
      />
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin text-slate-900" />
          Loading workspace...
        </div>
      </div>
    );
  }

  if (!account) {
    return (
      <AuthGate
        authError={authError}
        onAuthenticated={applyAuthenticatedSession}
      />
    );
  }

  const filteredLogs = logs.filter((entry) =>
    logFilter === 'ALL' ? true : entry.source === logFilter
  );

  const tabTitles: Record<NavTab, string> = {
    monitor: 'Live Monitor',
    billing: 'ISP Billing Software',
    trainer: 'AI Trainer',
    campaign: 'Billing Campaigns',
    analytics: 'Insights & Tickets',
    config: 'Configuration',
    history: 'Call History',
    account: 'Account & Licenses',
    admin: 'Admin Panel',
    deploy: 'Deployment Guide',
  };

  const isReseller = account.role === 'reseller';
  const effectiveTenantUid =
    isReseller && account.managedByUid ? account.managedByUid : account.uid;

  const openTicketCount = tickets.filter((t) => t.status !== 'resolved').length;
  const unreadWaCount = whatsappInbox.reduce((acc, t) => acc + (t.unreadCount || 0), 0);
  const pendingPaymentsCount = payments.filter((p) => p.status === 'pending').length;
  const analyticsBadge = openTicketCount + unreadWaCount + pendingPaymentsCount;

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof Activity;
    badge?: number;
  }> = [
    { id: 'monitor', label: 'Live Monitor', icon: Activity },
    { id: 'billing', label: 'ISP Billing', icon: Receipt },
    { id: 'trainer', label: 'AI Trainer', icon: GraduationCap },
    { id: 'campaign', label: 'Billing Campaigns', icon: PhoneOutgoing },
    {
      id: 'analytics',
      label: 'Insights & Tickets',
      icon: BarChart3,
      badge: analyticsBadge > 0 ? analyticsBadge : undefined,
    },
    ...(!isReseller
      ? [{ id: 'config' as const, label: 'Configuration', icon: Settings }]
      : []),
    { id: 'history', label: 'Call History', icon: History },
    { id: 'account', label: 'Account & Licenses', icon: KeyRound },
    ...(account.role === 'admin'
      ? [{ id: 'admin' as const, label: 'Admin Panel', icon: Shield }]
      : []),
    ...(!isReseller
      ? [{ id: 'deploy' as const, label: 'Deployment', icon: BookOpen }]
      : []),
  ];

  return (
    <div
      key={account.uid}
      className="min-h-screen bg-white text-slate-900 flex flex-col lg:flex-row"
    >
      {/* Sidebar Navigation */}
      <aside className="w-full lg:w-64 lg:shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/50 flex flex-col justify-between">
        <div className="p-5">
          <div className="pb-5 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
              AI SIP Voice Agent
            </span>
          </div>

          <nav className="mt-5 flex lg:flex-col gap-1 overflow-x-auto">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1 text-left">{item.label}</span>
                  {item.badge !== undefined && (
                    <span
                      className={`font-mono text-[11px] font-semibold tabular-nums ${
                        active ? 'text-amber-300' : 'text-red-600'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="hidden lg:block border-t border-slate-200 p-5 text-xs text-slate-500 space-y-3">
          <div className="space-y-1.5">
            <div className="font-medium text-slate-900 truncate">
              {account.displayName}
            </div>
            <div className="truncate text-slate-500">{account.email}</div>
            {account.phoneNumber && (
              <div className="truncate font-mono text-[11px] text-slate-500">
                {account.phoneNumber}
              </div>
            )}
            {isReseller && (
              <div className="flex items-center justify-between pt-1">
                <span>Role / Zone</span>
                <span className="font-medium text-sky-700 truncate max-w-[130px]">
                  Reseller · {account.assignedZone || 'All'}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between pt-1">
              <span>Plan</span>
              <span className="font-medium text-emerald-700">
                {account.plan === 'licensed' ? 'Free (Licensed)' : 'Free Access'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Control Socket</span>
              <span
                className={
                  wsConnected
                    ? 'font-medium text-emerald-700'
                    : httpFallbackActive
                      ? 'font-medium text-amber-700'
                      : 'font-medium text-amber-700'
                }
                title={
                  !wsConnected && httpFallbackActive
                    ? 'WebSocket /ws is blocked by reverse proxy; syncing dashboard via HTTP polling.'
                    : undefined
                }
              >
                {wsConnected
                  ? 'Connected'
                  : httpFallbackActive
                    ? 'HTTP Sync (WS Blocked)'
                    : 'Reconnecting'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setProfileOpen(true)}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <UserIcon className="h-3.5 w-3.5" />
            My Profile
          </button>

          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-red-50 hover:text-red-700 hover:border-red-200 transition-colors cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            Logout
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-4">
          <div className="min-w-0 flex flex-wrap items-center gap-3">
            <h1 className="text-sm font-semibold text-slate-900 truncate">
              AI SIP Voice Agent{' '}
              <span className="text-slate-400 font-normal">/</span>{' '}
              <span className="text-slate-600 font-medium">
                {tabTitles[activeTab]}
              </span>
            </h1>
            <div
              className="hidden sm:inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-medium tabular-nums text-slate-600"
              title="Bangladesh Standard Time (Asia/Dhaka, UTC+6)"
            >
              <Clock className="h-3 w-3 text-slate-400 shrink-0" />
              <span>{bstClockText}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {!isReseller && (
              <>
                {(() => {
                  const sipOk =
                    sipState === 'registered' ||
                    Boolean(config?.sipDomain && config?.sipUsername && config?.sipPasswordSet);
                  const billingOk = Boolean(
                    config?.smartIsp?.enabled && config?.smartIsp?.panelUrl
                  );
                  const tgOk = Boolean(
                    config?.telegramEnabled &&
                      config?.telegramBotTokenSet &&
                      config?.telegramChatId
                  );
                  const connectedCount = [sipOk, billingOk, tgOk].filter(Boolean).length;
                  return (
                    <button
                      type="button"
                      onClick={() => setQuickConnectOpen(true)}
                      title="Quick Connect: SIP Server, Billing Portal & Telegram Bot (other automations stay auto-enabled)"
                      className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        connectedCount === 3
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                          : 'border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100'
                      }`}
                    >
                      <Plug className="h-3.5 w-3.5" />
                      <span>Quick Setup</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          connectedCount === 3
                            ? 'bg-emerald-600 text-white'
                            : 'bg-indigo-600 text-white'
                        }`}
                      >
                        {connectedCount}/3
                      </span>
                    </button>
                  );
                })()}

                <button
                  type="button"
                  onClick={handleToggleSip}
                  disabled={sipActionBusy}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {sipState === 'registered' || sipState === 'registering' ? (
                    <>
                      <Square className="h-3.5 w-3.5 text-slate-600" />
                      Stop SIP
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 text-slate-600" />
                      Register SIP
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleToggleIncomingCalls}
                  disabled={incomingToggleBusy}
                  title={
                    receiveIncomingCalls
                      ? 'Incoming SIP call auto-answer is ON (click to pause incoming calls)'
                      : 'Incoming SIP call auto-answer is OFF (click to receive incoming calls)'
                  }
                  className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer ${
                    receiveIncomingCalls
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                      : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                  }`}
                >
                  {receiveIncomingCalls ? (
                    <>
                      <PhoneIncoming className="h-3.5 w-3.5 text-emerald-700" />
                      Incoming: ON
                    </>
                  ) : (
                    <>
                      <PhoneOff className="h-3.5 w-3.5 text-amber-700" />
                      Incoming: OFF
                    </>
                  )}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => (isTesting ? stopTestCall(true) : startTestCall())}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                isTesting
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              {isTesting ? (
                <>
                  <MicOff className="h-3.5 w-3.5" />
                  End Mic Test
                </>
              ) : (
                <>
                  <Mic className="h-3.5 w-3.5" />
                  Test Voice Agent
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              title="View & update your profile (Name, Phone, Email)"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UserIcon className="h-3.5 w-3.5" />
              <span>Profile</span>
            </button>

            <button
              type="button"
              onClick={handleSignOut}
              title={`Logout (${account.email})`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-red-50 hover:text-red-700 hover:border-red-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* Viewport Body */}
        <main className="flex-1 p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {testError && (
            <div className="mb-6 flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              <span>{testError}</span>
              <button
                type="button"
                onClick={() => setTestError(null)}
                className="text-xs font-medium underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {micNotice && (
            <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
              {micNotice}
            </div>
          )}

          {activeTab === 'monitor' && (
            <div className="space-y-6">
              {/* 4-Column Live Status Strip */}
              <div className="grid grid-cols-1 divide-y sm:divide-y-0 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white">
                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">
                    SIP Registration
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <SipStatusLabel state={sipState} />
                  </div>
                  <p
                    className="mt-1 text-xs text-slate-500 truncate"
                    title={sipStatusMessage}
                  >
                    {sipStatusMessage}
                  </p>
                </div>

                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">
                    NAT &amp; Signaling
                  </div>
                  <div className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-slate-900 truncate">
                    {natExternalAddress || localBindAddress || 'Not bound'}
                  </div>
                  <p className="mt-1 text-xs text-slate-500 truncate">
                    {natExternalAddress
                      ? `rport external · local ${localBindAddress || '-'}`
                      : 'rport + Symmetric RTP ready'}
                  </p>
                </div>

                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">
                    Active Call Channel
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    {activeCall ? (
                      <>
                        <span className="h-2 w-2 rounded-full bg-emerald-600 animate-pulse shrink-0" />
                        <span className="font-mono text-sm font-semibold text-slate-900 truncate">
                          {activeCall.callerNumber}
                        </span>
                      </>
                    ) : receiveIncomingCalls ? (
                      <span className="text-sm font-semibold text-slate-900">
                        Idle — Ready
                      </span>
                    ) : (
                      <span className="text-sm font-semibold text-amber-700">
                        Incoming Calls OFF
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-500 truncate">
                    {activeCall
                      ? `${activeCall.codec} · ${activeCall.remoteRtpEndpoint}`
                      : receiveIncomingCalls
                        ? 'Waiting for incoming SIP INVITE or mic test'
                        : 'Inbound calls paused (outbound & mic test still work)'}
                  </p>
                </div>

                <div className="p-5">
                  <div className="text-xs font-medium text-slate-500">
                    Keep-Alive &amp; Transfer
                  </div>
                  <div className="mt-1.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    Ext {config?.transferExtension || '101'}
                  </div>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums truncate">
                    {lastKeepAliveAt
                      ? `OPTIONS ${formatBstTime(lastKeepAliveAt, true)} BST`
                      : `Keep-alive every ${config?.keepAliveIntervalSec || 25}s`}
                  </p>
                </div>
              </div>

              {/* Area Outage / Fiber Cut Broadcast Bar */}
              <div
                className={`rounded-xl border px-5 py-3.5 ${
                  outageNotice.enabled
                    ? 'border-red-200 bg-red-50/70'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AlertTriangle
                      className={`h-4 w-4 shrink-0 ${
                        outageNotice.enabled ? 'text-red-600' : 'text-slate-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900">
                        {outageNotice.enabled
                          ? `Area Outage Broadcast ACTIVE${outageNotice.area ? ` — ${outageNotice.area}` : ''}`
                          : 'Area Outage / Fiber Cut Broadcast'}
                      </div>
                      <p className="text-xs text-slate-600 truncate">
                        {outageNotice.enabled
                          ? `${outageNotice.message}${outageNotice.eta ? ` (ETA: ${outageNotice.eta})` : ''}`
                          : 'Turn ON during a fiber cut so the AI immediately informs inbound callers with your ETA.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {outageNotice.enabled && (
                      <>
                        <button
                          type="button"
                          disabled={outageWaBusy}
                          onClick={() => void handleBroadcastOutageWhatsApp()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {outageWaBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          Broadcast WhatsApp
                        </button>
                        <button
                          type="button"
                          disabled={savingOutage}
                          onClick={() => void handleSaveOutage(false)}
                          className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Turn OFF
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setOutageEditorOpen((v) => !v)}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      {outageEditorOpen
                        ? 'Close'
                        : outageNotice.enabled
                          ? 'Edit Notice'
                          : 'Set Outage Notice'}
                    </button>
                  </div>
                </div>

                {outageWaNotice && (
                  <p
                    className={`mt-2 text-xs font-medium ${
                      outageWaNotice.ok ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {outageWaNotice.text}
                  </p>
                )}

                {outageEditorOpen && (
                  <div className="mt-3 pt-3 border-t border-slate-200/80 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                    <input
                      type="text"
                      value={outageArea}
                      onChange={(e) => setOutageArea(e.target.value)}
                      placeholder="Area (e.g. Mirpur 10, Uttara)"
                      className="sm:col-span-3 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={outageMessage}
                      onChange={(e) => setOutageMessage(e.target.value)}
                      placeholder="Reason (e.g. Main fiber cable cut, splicing in progress)"
                      className="sm:col-span-5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={outageEta}
                      onChange={(e) => setOutageEta(e.target.value)}
                      placeholder="ETA (e.g. 6:30 PM)"
                      className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={savingOutage}
                      onClick={() => void handleSaveOutage(true)}
                      className="sm:col-span-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {savingOutage ? 'Saving...' : 'Broadcast ON'}
                    </button>
                  </div>
                )}
              </div>

              {/* Quick Outbound Dialer */}
              <form
                onSubmit={handleSubmitQuickDial}
                className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <PhoneOutgoing className="h-4 w-4 text-slate-600 shrink-0" />
                    <span className="text-xs font-semibold text-slate-900">
                      Quick Outbound Call
                    </span>
                    <span className="text-xs text-slate-500 hidden sm:inline">
                      Auto-matches SmartISP/billing profile when dialing
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={quickDialBypassDnd}
                      onChange={(e) => setQuickDialBypassDnd(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-0"
                    />
                    Override DND
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <input
                    type="text"
                    value={quickDialPhone}
                    onChange={(e) => setQuickDialPhone(e.target.value)}
                    placeholder="Phone / Ext (e.g. 01711000001)"
                    className="sm:col-span-3 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={quickDialName}
                    onChange={(e) => setQuickDialName(e.target.value)}
                    placeholder="Customer Name (optional)"
                    className="sm:col-span-3 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={quickDialTopic}
                    onChange={(e) => setQuickDialTopic(e.target.value)}
                    placeholder="Call purpose / topic (optional, e.g. Confirm renewal)"
                    className="sm:col-span-4 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={
                      quickDialBusy ||
                      !quickDialPhone.trim() ||
                      sipState !== 'registered' ||
                      Boolean(activeCall)
                    }
                    title={
                      sipState !== 'registered'
                        ? 'Register SIP trunk first'
                        : activeCall
                          ? 'Wait until the active call ends'
                          : 'Place AI outbound call now'
                    }
                    className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {quickDialBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <PhoneOutgoing className="h-3.5 w-3.5" />
                    )}
                    Call Now
                  </button>
                </div>

                {quickDialNotice && (
                  <p
                    className={`text-xs ${
                      quickDialNotice.ok ? 'text-emerald-700' : 'text-red-600'
                    }`}
                  >
                    {quickDialNotice.text}
                  </p>
                )}
              </form>

              {/* Caller ID Auto-Recognition, ONU/Online Status & 1-Click WA/SMS Strip */}
              {activeCall &&
                (activeCall.matchedCustomerName ||
                  (activeCall.matchedCustomerOnlineStatus &&
                    activeCall.matchedCustomerOnlineStatus !== 'unknown') ||
                  (activeCall.matchedCustomerOnuStatus &&
                    activeCall.matchedCustomerOnuStatus !== 'unknown') ||
                  Boolean(activeCall.matchedCustomerOnuPower)) && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-5 py-3 text-xs text-emerald-950">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <div>
                        <span className="font-semibold">Customer:</span>{' '}
                        {activeCall.matchedCustomerName || activeCall.callerNumber}
                        {activeCall.matchedCustomerUsername && (
                          <span className="font-mono text-emerald-800">
                            {' '}
                            ({activeCall.matchedCustomerUsername})
                          </span>
                        )}
                      </div>
                      {activeCall.matchedCustomerDue && (
                        <span className="font-mono font-semibold">
                          Due: {activeCall.matchedCustomerDue}
                        </span>
                      )}
                      {activeCall.matchedCustomerOnlineStatus &&
                        activeCall.matchedCustomerOnlineStatus !== 'unknown' && (
                          <span
                            className={`font-mono font-semibold uppercase ${
                              activeCall.matchedCustomerOnlineStatus === 'online'
                                ? 'text-emerald-700'
                                : 'text-red-700'
                            }`}
                          >
                            User: {activeCall.matchedCustomerOnlineStatus}
                          </span>
                        )}
                      {((activeCall.matchedCustomerOnuStatus &&
                        activeCall.matchedCustomerOnuStatus !== 'unknown') ||
                        Boolean(activeCall.matchedCustomerOnuPower)) && (
                        <span
                          className={`font-mono font-semibold uppercase ${
                            activeCall.matchedCustomerOnuStatus === 'online'
                              ? 'text-emerald-700'
                              : activeCall.matchedCustomerOnuStatus &&
                                  activeCall.matchedCustomerOnuStatus !== 'unknown'
                                ? 'text-red-700'
                                : 'text-slate-700'
                          }`}
                        >
                          ONU: {activeCall.matchedCustomerOnuStatus || 'info'}
                          {activeCall.matchedCustomerOnuPower
                            ? ` (${activeCall.matchedCustomerOnuPower})`
                            : ''}
                        </span>
                      )}
                      {activeCall.matchedCustomerPonPort && (
                        <span className="font-mono text-[11px] text-emerald-900">
                          PON: {activeCall.matchedCustomerPonPort}
                        </span>
                      )}
                      {activeCall.matchedCustomerOnuDistance && (
                        <span className="font-mono text-[11px] text-emerald-900">
                          Dist: {activeCall.matchedCustomerOnuDistance}
                        </span>
                      )}
                      {activeCall.matchedCustomerOltName && (
                        <span className="font-mono text-[11px] text-emerald-900">
                          OLT: {activeCall.matchedCustomerOltName}
                        </span>
                      )}
                      {activeCall.matchedCustomerOnuMac && (
                        <span className="font-mono text-[11px] text-emerald-900">
                          ONU MAC: {activeCall.matchedCustomerOnuMac}
                        </span>
                      )}
                    </div>

                    {(() => {
                      const links = buildCustomerQuickLinks({
                        phoneNumber: activeCall.callerNumber,
                        customerName: activeCall.matchedCustomerName,
                        username: activeCall.matchedCustomerUsername,
                        dueAmount: activeCall.matchedCustomerDue,
                        messaging: config?.messaging,
                        kind: 'payment',
                      });
                      if (!links.waUrl && !links.smsUrl) return null;
                      return (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {links.waUrl && (
                            <a
                              href={links.waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              <MessageSquare className="h-3 w-3" />
                              WhatsApp Pay Link
                            </a>
                          )}
                          {links.smsUrl && (
                            <a
                              href={links.smsUrl}
                              className="inline-flex items-center rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                            >
                              SMS Pay Link
                            </a>
                          )}
                          {(waSession.state === 'connected' ||
                            config?.messaging?.whatsappWebhookUrl ||
                            config?.messaging?.smsGatewayUrl) && (
                            <button
                              type="button"
                              disabled={sendingLiveMsg}
                              onClick={() =>
                                void handleSendLiveCustomerMessage(
                                  waSession.state === 'connected' ||
                                    config?.messaging?.whatsappWebhookUrl
                                    ? 'whatsapp'
                                    : 'sms'
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                            >
                              <Send className="h-3 w-3" />
                              Auto-Send Now
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}

              {/* Main 2-Column Split: Real-Time Transcript + Live SIP/Audio Log */}
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
                <section className="lg:col-span-7 rounded-xl border border-slate-200 bg-white flex flex-col h-[540px]">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900">
                        Real-Time Speech Transcript
                      </h2>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span>
                          {activeCall
                            ? activeCall.status === 'bridged'
                              ? `Bridged live with Ext ${activeCall.transferredTo || config?.transferExtension || '101'}`
                              : activeCall.status === 'transferring'
                                ? `Connecting Ext ${activeCall.transferredTo || config?.transferExtension || '101'}...`
                                : activeCall.humanTakeover
                                  ? 'Human Browser Takeover Active — AI Muted'
                                  : activeCall.aiSpeaking
                                    ? 'Agent speaking'
                                    : activeCall.callerSpeaking
                                      ? 'Caller speaking'
                                      : 'Listening'
                            : 'No active call'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {activeCall
                            ? `${activeCall.bargeInCount} barge-ins · ${
                                activeCall.activeEngine === 'direct_server'
                                  ? 'Direct Server (Zero-API)'
                                  : 'Gemini Live'
                              }`
                            : directServerModeUi
                              ? 'Direct Server Mode (Zero-API)'
                              : personalApiStatus.usePersonalApi &&
                                  account.allowPersonalApi
                                ? 'Personal API mode'
                                : '16kHz / 24kHz Gemini Live'}
                        </span>
                        {activeCall?.lastDtmfDigit && (
                          <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-800">
                            DTMF #{activeCall.lastDtmfDigit}
                          </span>
                        )}
                        {activeCall && (activeCall.humanMonitorCount || 0) > 0 && (
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                            <Headphones className="h-2.5 w-2.5" />
                            {activeCall.humanMonitorCount} listening
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAutoScrollTranscript((prev) => !prev)}
                        title="Keep transcript pinned or manually scrolled without jumping the page"
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          autoScrollTranscript
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Auto-scroll: {autoScrollTranscript ? 'ON' : 'OFF'}
                      </button>

                      {activeCall && (
                        <>
                          {activeCall.mode === 'sip' &&
                            activeCall.status !== 'bridged' &&
                            activeCall.status !== 'transferring' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    isMonitorListening
                                      ? stopMonitorListening(true)
                                      : void startMonitorListening()
                                  }
                                  title="Stream live call audio silently to your browser speakers"
                                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                    isMonitorListening
                                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                  }`}
                                >
                                  {isMonitorListening ? (
                                    <Volume2 className="h-3.5 w-3.5 text-emerald-700" />
                                  ) : (
                                    <VolumeX className="h-3.5 w-3.5" />
                                  )}
                                  {isMonitorListening ? 'Listening Live' : 'Listen Live'}
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    isMonitorTakeover
                                      ? stopMonitorTakeover(true)
                                      : void startMonitorTakeover()
                                  }
                                  title="Speak from your browser mic directly to the caller (mutes AI until handed back)"
                                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                    isMonitorTakeover
                                      ? 'bg-amber-600 text-white hover:bg-amber-700'
                                      : 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                                  }`}
                                >
                                  {isMonitorTakeover ? (
                                    <>
                                      <MicOff className="h-3.5 w-3.5" />
                                      Hand Back to AI
                                    </>
                                  ) : (
                                    <>
                                      <Mic className="h-3.5 w-3.5" />
                                      Take Over (Browser)
                                    </>
                                  )}
                                </button>
                              </>
                            )}
                          <button
                            type="button"
                            onClick={() => void handleTransfer()}
                            disabled={
                              activeCall.status === 'transferring' ||
                              activeCall.status === 'bridged'
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            <PhoneForwarded className="h-3.5 w-3.5" />
                            {activeCall.status === 'bridged'
                              ? `Bridged (${activeCall.transferredTo || config?.transferExtension || '101'})`
                              : activeCall.status === 'transferring'
                                ? `Connecting (${activeCall.transferredTo || config?.transferExtension || '101'})...`
                                : `SIP Ext (${config?.transferExtension || '101'})`}
                          </button>
                          {activeCall.status !== 'bridged' &&
                            activeCall.status !== 'transferring' && (
                              <>
                                {config?.departmentExtensions?.sales && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleTransfer(
                                        config.departmentExtensions.sales
                                      )
                                    }
                                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                                  >
                                    Sales ({config.departmentExtensions.sales})
                                  </button>
                                )}
                                {config?.departmentExtensions?.technical && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleTransfer(
                                        config.departmentExtensions.technical
                                      )
                                    }
                                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                                  >
                                    Tech ({config.departmentExtensions.technical})
                                  </button>
                                )}
                                {config?.departmentExtensions?.billing && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleTransfer(
                                        config.departmentExtensions.billing
                                      )
                                    }
                                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                                  >
                                    Billing ({config.departmentExtensions.billing})
                                  </button>
                                )}
                              </>
                            )}
                          <button
                            type="button"
                            onClick={handleHangup}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 cursor-pointer whitespace-nowrap"
                          >
                            <PhoneOff className="h-3.5 w-3.5" />
                            Hang Up
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {monitorError && (
                    <div className="flex items-center justify-between border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-700">
                      <span>{monitorError}</span>
                      <button
                        type="button"
                        onClick={() => setMonitorError(null)}
                        className="font-medium underline cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  <div
                    ref={transcriptContainerRef}
                    className="flex-1 overflow-y-auto px-5 py-4 space-y-3"
                  >
                    {transcript.length === 0 ? (
                      <div className="h-full flex flex-col items-center justify-center text-center px-6">
                        <Radio className="h-6 w-6 text-slate-300 mb-3" />
                        <p className="text-sm font-medium text-slate-900">
                          Ready for live Bengali &amp; English calls
                        </p>
                        <p className="mt-1 max-w-md text-xs text-slate-500 leading-relaxed">
                          Configure your SIP PBX in Configuration to accept real phone calls, or click Test Voice Agent above to speak directly from your browser microphone.
                        </p>
                      </div>
                    ) : (
                      transcript.map((item) => (
                        <div
                          key={item.id}
                          className={`rounded-lg px-3.5 py-2.5 text-sm ${
                            item.speaker === 'agent'
                              ? 'bg-slate-50 border border-slate-200/80'
                              : item.speaker === 'caller'
                                ? 'bg-white border border-slate-200'
                                : 'bg-transparent text-xs text-slate-500 px-1 py-1'
                          }`}
                        >
                          {item.speaker === 'system' ? (
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                                {formatBstTime(item.timestamp, true)}
                              </span>
                              <span>{item.text}</span>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span
                                  className={`font-semibold ${
                                    item.speaker === 'agent'
                                      ? 'text-emerald-700'
                                      : 'text-slate-900'
                                  }`}
                                >
                                  {item.speaker === 'agent'
                                    ? `AI Agent (${config?.voiceName || 'Kore'})`
                                    : 'Caller'}
                                </span>
                                <span className="font-mono text-[11px] tabular-nums text-slate-400">
                                  {formatBstTime(item.timestamp, true)}
                                </span>
                              </div>
                              <p className="mt-1 text-slate-800 leading-relaxed">
                                {item.text}
                              </p>
                            </>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {activeCall &&
                    activeCall.status !== 'bridged' &&
                    activeCall.mode === 'browser-test' &&
                    activeCall.activeEngine === 'direct_server' && (
                      <div className="border-t border-slate-200 bg-emerald-50/50 px-4 py-2 space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-emerald-900 mr-1">
                            Caller DTMF / Speech Test:
                          </span>
                          {[
                            { d: '1', label: '1 Bill' },
                            { d: '2', label: '2 Support' },
                            { d: '3', label: '3 Packages' },
                            { d: '4', label: '4 Pay' },
                            { d: '0', label: '0 Agent' },
                          ].map((btn) => (
                            <button
                              key={btn.d}
                              type="button"
                              onClick={() =>
                                sendWs({ type: 'test:dtmf', digit: btn.d })
                              }
                              className="rounded border border-emerald-200 bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-900 hover:bg-emerald-100 cursor-pointer"
                            >
                              {btn.label}
                            </button>
                          ))}
                        </div>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const text = callerSimInput.trim();
                            if (!text) return;
                            sendWs({ type: 'test:text', text });
                            setCallerSimInput('');
                          }}
                          className="flex items-center gap-2"
                        >
                          <input
                            type="text"
                            value={callerSimInput}
                            onChange={(e) => setCallerSimInput(e.target.value)}
                            placeholder="Speak into mic OR type what caller asks (Bangla / Banglish / English)..."
                            className="flex-1 min-w-0 rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-700 focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={!callerSimInput.trim()}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            <Send className="h-3.5 w-3.5" />
                            Send as Caller
                          </button>
                        </form>
                      </div>
                    )}

                  {activeCall && activeCall.status !== 'bridged' && (
                    <form
                      onSubmit={handleSendWhisper}
                      className="border-t border-slate-200 bg-slate-50/70 px-4 py-2.5 space-y-1.5"
                    >
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                        <input
                          type="text"
                          value={whisperInput}
                          onChange={(e) => setWhisperInput(e.target.value)}
                          placeholder={
                            activeCall.activeEngine === 'direct_server'
                              ? 'Direct Server Voice: type a message to speak directly to the caller...'
                              : "Silent AI Whisper: e.g. 'Tell him 50% discount available if paid today'..."
                          }
                          className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={sendingWhisper || !whisperInput.trim()}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          {sendingWhisper ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          {activeCall.activeEngine === 'direct_server'
                            ? 'Speak Live'
                            : 'Whisper AI'}
                        </button>
                      </div>
                      {whisperNotice && (
                        <div
                          className={`text-[11px] font-medium ${
                            whisperNotice.ok ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {whisperNotice.text}
                        </div>
                      )}
                    </form>
                  )}
                </section>

                <section className="lg:col-span-5 rounded-xl border border-slate-200 bg-white flex flex-col h-[540px]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Signaling &amp; Media Log
                    </h2>
                    <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5">
                      {(
                        ['ALL', 'SIP', 'NAT', 'RTP', 'GEMINI', 'SYSTEM'] as const
                      ).map((src) => (
                        <button
                          key={src}
                          type="button"
                          onClick={() => setLogFilter(src)}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                            logFilter === src
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-500 hover:text-slate-900'
                          }`}
                        >
                          {src}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto divide-y divide-slate-100 px-4 py-2 font-mono text-xs">
                    {filteredLogs.length === 0 ? (
                      <div className="h-full flex items-center justify-center text-slate-400 font-sans">
                        No log events recorded yet
                      </div>
                    ) : (
                      filteredLogs.map((log) => (
                        <div key={log.id} className="py-2 flex items-start gap-2.5">
                          <span className="tabular-nums text-slate-400 shrink-0">
                            {formatBstTime(log.timestamp, true)}
                          </span>
                          <span
                            className={`w-12 shrink-0 font-semibold ${
                              log.level === 'error'
                                ? 'text-red-600'
                                : log.level === 'warn'
                                  ? 'text-amber-600'
                                  : 'text-slate-600'
                            }`}
                          >
                            {log.source}
                          </span>
                          <span className="text-slate-700 break-words min-w-0">
                            {log.message}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}

          {activeTab === 'billing' && (
            <IspBillingSuiteView
              tenantUid={account.managedByUid || account.uid}
              isReseller={isReseller}
              resellerZone={account.assignedZone}
              mikrotikEnabled={Boolean(config?.mikrotik?.enabled)}
              billingRefreshNonce={billingRefreshNonce}
              authFetch={authFetch}
            />
          )}

          {activeTab === 'trainer' && config && (
            <AiTrainerView
              profile={config.trainerProfile}
              items={config.trainingItems || []}
              ispPackages={config.ispPackages || []}
              coverageAreas={config.coverageAreas || []}
              isTesting={isTesting}
              accountExpired={false}
              aiEngineMode={config.aiEngineMode}
              geminiApiKeyConfigured={config.geminiApiKeyConfigured}
              authFetch={authFetch}
              onSaveProfile={handleSaveTrainerProfile}
              onUpsertItem={handleUpsertTrainingItem}
              onDeleteItem={handleDeleteTrainingItem}
              onBulkAddItems={handleBulkAddTrainingItems}
              onSaveCatalog={handleSaveCatalog}
              onToggleTestVoice={() => {
                if (isTesting) {
                  stopTestCall(true);
                } else {
                  setActiveTab('monitor');
                  void startTestCall();
                }
              }}
            />
          )}

          {activeTab === 'campaign' && (
            <OutboundCampaignView
              campaign={campaign}
              config={config}
              smartIspSync={smartIspSync}
              sipState={sipState}
              accountExpired={false}
              authFetch={authFetch}
              onCampaignUpdated={(next) => setCampaign(next)}
              onConfigUpdated={(next) => setConfig(next)}
              onPreviewContact={(contactId) => {
                setActiveTab('monitor');
                void startTestCall(contactId);
              }}
            />
          )}

          {activeTab === 'analytics' && (
            <InsightsTicketsView
              uid={effectiveTenantUid}
              isReseller={isReseller}
              history={history}
              campaign={campaign}
              tickets={tickets}
              messages={messages}
              dndNumbers={dndNumbers}
              whatsappInbox={whatsappInbox}
              payments={payments}
              paymentSmsInbox={paymentSmsInbox}
              broadcast={broadcastState}
              config={config}
              sipState={sipState}
              authFetch={authFetch}
              onTicketsUpdated={(next) => setTickets(next)}
              onMessagesUpdated={(next) => setMessages(next)}
              onDndUpdated={(next) => setDndNumbers(next)}
              onWhatsappInboxUpdated={(next) => setWhatsappInbox(next)}
              onPaymentsUpdated={(nextPayments, nextSms) => {
                setPayments(nextPayments);
                if (nextSms) setPaymentSmsInbox(nextSms);
              }}
              onBroadcastUpdated={(next) => setBroadcastState(next)}
              onConfigUpdated={(next) => setConfig(next)}
              onCampaignUpdated={(next) => setCampaign(next)}
              onDialManual={handleDialManualNumber}
              waSession={waSession}
              inventory={inventory}
              onInventoryUpdated={(next) => setInventory(next)}
            />
          )}

          {activeTab === 'config' && config && !isReseller && (
            <ConfigForm
              uid={effectiveTenantUid}
              config={config}
              availableVoices={
                availableVoices.length > 0
                  ? availableVoices
                  : [{ id: 'Kore', name: 'Kore', tone: 'Warm, clear female voice' }]
              }
              authFetch={authFetch}
              waSession={waSession}
              onWaSessionChange={(next) => setWaSession(next)}
              onSave={handleSaveConfig}
              onTestTelegram={handleTestTelegram}
            />
          )}

          {activeTab === 'history' && (
            <CallHistoryView
              history={history}
              config={config}
              authFetch={authFetch}
              onClear={handleClearHistory}
            />
          )}

          {activeTab === 'account' && (
            <AccountBillingView
              account={account}
              personalApiStatus={personalApiStatus}
              getIdToken={getIdToken}
              onAccountUpdated={refreshAccountSession}
              onPersonalApiChanged={(status) => setPersonalApiStatus(status)}
              onSignOut={handleSignOut}
            />
          )}

          {activeTab === 'admin' && account.role === 'admin' && (
            <AdminPanelView
              currentAdmin={account}
              getIdToken={getIdToken}
            />
          )}

          {activeTab === 'deploy' && !isReseller && <DeploymentGuide />}
        </main>
      </div>

      <ProfileModal
        open={profileOpen}
        account={account}
        onClose={() => setProfileOpen(false)}
        onSaveProfile={handleSaveProfile}
      />

      {!isReseller && (
        <QuickConnectModal
          open={quickConnectOpen}
          config={config}
          sipState={sipState}
          authFetch={authFetch}
          onClose={() => setQuickConnectOpen(false)}
          onApplied={(updatedConfig, smartSummary) => {
            setConfig(updatedConfig);
            setReceiveIncomingCalls(updatedConfig.receiveIncomingCalls !== false);
            if (smartSummary) setSmartIspSync(smartSummary);
          }}
        />
      )}

      {!isReseller && (
        <ConfigAssistantChat
          key={account.uid}
          account={account}
          authFetch={authFetch}
          onConfigApplied={(updatedConfig) => {
            setConfig(updatedConfig);
            setReceiveIncomingCalls(updatedConfig.receiveIncomingCalls !== false);
          }}
        />
      )}
    </div>
  );
}

function SipStatusLabel({ state }: { state: SipRegistrationState }) {
  switch (state) {
    case 'registered':
      return (
        <span className="text-sm font-semibold text-emerald-700">
          Registered
        </span>
      );
    case 'registering':
      return (
        <span className="text-sm font-semibold text-amber-700">
          Registering
        </span>
      );
    case 'failed':
      return (
        <span className="text-sm font-semibold text-red-700">Failed</span>
      );
    case 'stopped':
      return (
        <span className="text-sm font-semibold text-slate-600">Stopped</span>
      );
    default:
      return (
        <span className="text-sm font-semibold text-slate-600">
          Unconfigured
        </span>
      );
  }
}
