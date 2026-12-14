import { useCallback, useEffect, useRef, useState } from 'react';

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

interface BrowserTestCallOptions {
  languageMode?: 'bilingual' | 'bn' | 'en';
  enableSpeechRecognition?: boolean;
  allowMiclessFallback?: boolean;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function useBrowserTestCall(
  sendWs: (payload: unknown) => void,
  options?: BrowserTestCallOptions
) {
  const [isTesting, setIsTesting] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [micNotice, setMicNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const isTestingRef = useRef(false);
  const sendWsRef = useRef(sendWs);
  sendWsRef.current = sendWs;

  const enableSpeechRecognition = Boolean(options?.enableSpeechRecognition);
  const allowMiclessFallback = Boolean(
    options?.allowMiclessFallback ?? options?.enableSpeechRecognition
  );
  const speechLang = options?.languageMode === 'en' ? 'en-US' : 'bn-BD';

  // Run browser Web Speech API transcription when Direct Server Mode is active and mic is permitted
  useEffect(() => {
    if (!isTesting || !enableSpeechRecognition || !micActive) return;
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) return;

    let stopped = false;
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    const recognition = new SpeechRec();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = speechLang;

    recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (!res?.isFinal) continue;
        const transcript = res[0]?.transcript?.trim();
        if (transcript && isTestingRef.current) {
          sendWsRef.current({ type: 'test:text', text: transcript });
        }
      }
    };

    recognition.onerror = () => {
      // Ignore transient no-speech / network recognition errors
    };

    recognition.onend = () => {
      if (!stopped && isTestingRef.current) {
        restartTimer = setTimeout(() => {
          if (stopped || !isTestingRef.current) return;
          try {
            recognition.start();
          } catch {
            // ignore already-started errors
          }
        }, 300);
      }
    };

    try {
      recognition.start();
    } catch {
      // ignore if unsupported or blocked
    }

    return () => {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    };
  }, [isTesting, enableSpeechRecognition, micActive, speechLang]);

  const requestWakeLock = useCallback(async () => {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (nav.wakeLock && !wakeLockRef.current) {
        wakeLockRef.current = await nav.wakeLock.request('screen');
      }
    } catch {
      // Ignore unsupported or denied wake lock
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    if (wakeLockRef.current) {
      wakeLockRef.current.release().catch(() => {});
      wakeLockRef.current = null;
    }
  }, []);

  // Keep AudioContexts awake when returning from background tab / screen lock
  useEffect(() => {
    const onVisibilityChange = () => {
      if (!isTestingRef.current) return;
      if (inputCtxRef.current?.state === 'suspended') {
        inputCtxRef.current.resume().catch(() => {});
      }
      if (outputCtxRef.current?.state === 'suspended') {
        outputCtxRef.current.resume().catch(() => {});
      }
      if (document.visibilityState === 'visible') {
        void requestWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [requestWakeLock]);

  const stopTestCall = useCallback(
    (notifyServer = true) => {
      isTestingRef.current = false;
      setIsTesting(false);
      setMicActive(false);
      setMicNotice(null);
      releaseWakeLock();

      if (notifyServer) {
        sendWs({ type: 'test:stop' });
      }

      if (processorRef.current) {
        try {
          processorRef.current.disconnect();
        } catch {
          // ignore
        }
        processorRef.current = null;
      }

      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }

      if (inputCtxRef.current) {
        inputCtxRef.current.close().catch(() => {});
        inputCtxRef.current = null;
      }

      for (const src of activeSourcesRef.current) {
        try {
          src.stop();
        } catch {
          // ignore
        }
      }
      activeSourcesRef.current.clear();

      if (outputCtxRef.current) {
        outputCtxRef.current.close().catch(() => {});
        outputCtxRef.current = null;
      }
      nextStartTimeRef.current = 0;
    },
    [releaseWakeLock, sendWs]
  );

  const startTestCall = useCallback(async (contactId?: string) => {
    setError(null);
    setMicNotice(null);
    try {
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      if (outputCtx.state === 'suspended') await outputCtx.resume();
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      let stream: MediaStream | null = null;
      let micErrorMsg: string | null = null;

      if (!navigator.mediaDevices?.getUserMedia) {
        micErrorMsg = 'Browser microphone API is unavailable in this view.';
      } else {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              sampleRate: 16000,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (micErr) {
          micErrorMsg =
            micErr instanceof Error
              ? micErr.message
              : 'Microphone permission denied';
        }
      }

      if (!stream) {
        if (allowMiclessFallback) {
          setMicActive(false);
          setMicNotice(
            `Mic blocked (${micErrorMsg || 'Permission denied'}) — Test Call started in Speaker + Keypad/Text mode. You can type caller messages or press DTMF buttons below, or allow Microphone in Chrome site settings.`
          );
          isTestingRef.current = true;
          setIsTesting(true);
          void requestWakeLock();
          sendWs(
            contactId
              ? { type: 'test:start', contactId }
              : { type: 'test:start' }
          );
          return;
        }
        throw new Error(
          `Microphone access blocked (${micErrorMsg || 'Permission denied'}). Allow Microphone permission in browser site settings, or switch AI Engine to Direct Server Mode to test without a microphone.`
        );
      }

      streamRef.current = stream;
      const inputCtx = new AudioContext({ sampleRate: 16000 });
      if (inputCtx.state === 'suspended') await inputCtx.resume();
      inputCtxRef.current = inputCtx;

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;

      setMicActive(true);
      isTestingRef.current = true;
      setIsTesting(true);
      void requestWakeLock();
      sendWs(
        contactId
          ? { type: 'test:start', contactId }
          : { type: 'test:start' }
      );

      processor.onaudioprocess = (event) => {
        if (!isTestingRef.current) return;
        const floatData = event.inputBuffer.getChannelData(0);
        const pcm16 = float32ToPcm16(floatData);
        const b64 = arrayBufferToBase64(pcm16.buffer);
        sendWs({ type: 'test:audio', audio: b64 });
      };

      source.connect(processor);
      processor.connect(inputCtx.destination);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Microphone access failed';
      setError(msg);
      stopTestCall(false);
    }
  }, [allowMiclessFallback, requestWakeLock, sendWs, stopTestCall]);

  const playPcm24kBase64 = useCallback((b64: string) => {
    const ctx = outputCtxRef.current;
    if (!ctx || !isTestingRef.current) return;

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    // Resync if background tab throttling caused queued timestamps to drift too far ahead
    if (nextStartTimeRef.current - ctx.currentTime > 2.2) {
      for (const oldSrc of activeSourcesRef.current) {
        try {
          oldSrc.stop();
        } catch {
          // ignore
        }
      }
      activeSourcesRef.current.clear();
      nextStartTimeRef.current = ctx.currentTime + 0.04;
    }

    const bytes = base64ToUint8Array(b64);
    const sampleCount = Math.floor(bytes.byteLength / 2);
    if (sampleCount === 0) return;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const floatBuf = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      floatBuf[i] = view.getInt16(i * 2, true) / 32768;
    }

    const audioBuffer = ctx.createBuffer(1, sampleCount, 24000);
    audioBuffer.copyToChannel(floatBuf, 0);

    const src = ctx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.02, nextStartTimeRef.current);
    src.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;

    activeSourcesRef.current.add(src);
    src.onended = () => {
      activeSourcesRef.current.delete(src);
    };
  }, []);

  const handleInterrupted = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    }
  }, []);

  return {
    isTesting,
    micActive,
    micNotice,
    testError: error,
    setTestError: setError,
    startTestCall,
    stopTestCall,
    playPcm24kBase64,
    handleInterrupted,
  };
}

function float32ToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const clamped = Math.max(-1, Math.min(1, input[i]));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

function arrayBufferToBase64(buffer: ArrayBufferLike): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
