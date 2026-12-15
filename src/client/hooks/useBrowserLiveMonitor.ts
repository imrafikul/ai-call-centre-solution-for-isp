import { useCallback, useEffect, useRef, useState } from 'react';

export function useBrowserLiveMonitor(
  sendWs: (payload: unknown) => void,
  hasActiveCall: boolean
) {
  const [isListening, setIsListening] = useState(false);
  const [isTakeover, setIsTakeover] = useState(false);
  const [monitorError, setMonitorError] = useState<string | null>(null);

  const outputCtxRef = useRef<AudioContext | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);

  const isListeningRef = useRef(false);
  const isTakeoverRef = useRef(false);
  const sendWsRef = useRef(sendWs);
  sendWsRef.current = sendWs;

  const cleanupMic = useCallback(() => {
    isTakeoverRef.current = false;
    setIsTakeover(false);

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
  }, []);

  const cleanupSpeaker = useCallback(() => {
    isListeningRef.current = false;
    setIsListening(false);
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
  }, []);

  const ensureSpeaker = useCallback(async () => {
    if (!outputCtxRef.current) {
      outputCtxRef.current = new AudioContext({ sampleRate: 16000 });
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    }
    if (outputCtxRef.current.state === 'suspended') {
      await outputCtxRef.current.resume();
    }
  }, []);

  const startListening = useCallback(async () => {
    setMonitorError(null);
    try {
      await ensureSpeaker();
      isListeningRef.current = true;
      setIsListening(true);
      sendWsRef.current({ type: 'monitor:listen_start' });
    } catch (err) {
      setMonitorError(
        err instanceof Error ? err.message : 'Unable to start browser audio playback.'
      );
      cleanupSpeaker();
    }
  }, [cleanupSpeaker, ensureSpeaker]);

  const stopListening = useCallback(
    (notifyServer = true) => {
      const wasTakeover = isTakeoverRef.current;
      cleanupMic();
      cleanupSpeaker();
      if (notifyServer) {
        if (wasTakeover) {
          sendWsRef.current({ type: 'monitor:takeover_stop' });
        }
        sendWsRef.current({ type: 'monitor:listen_stop' });
      }
    },
    [cleanupMic, cleanupSpeaker]
  );

  const startTakeover = useCallback(async () => {
    setMonitorError(null);
    try {
      await ensureSpeaker();
      if (!isListeningRef.current) {
        isListeningRef.current = true;
        setIsListening(true);
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Browser microphone access is unavailable in this view.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      if (inputCtx.state === 'suspended') {
        await inputCtx.resume();
      }
      inputCtxRef.current = inputCtx;

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;

      isTakeoverRef.current = true;
      setIsTakeover(true);
      sendWsRef.current({ type: 'monitor:takeover_start' });

      processor.onaudioprocess = (event) => {
        if (!isTakeoverRef.current) return;
        const floatData = event.inputBuffer.getChannelData(0);
        const pcm16 = float32ToPcm16(floatData);
        const b64 = arrayBufferToBase64(pcm16.buffer);
        sendWsRef.current({ type: 'monitor:audio', audio: b64 });
      };

      source.connect(processor);
      processor.connect(inputCtx.destination);
    } catch (err) {
      cleanupMic();
      setMonitorError(
        err instanceof Error
          ? err.message
          : 'Microphone access denied — allow mic permission to take over call.'
      );
    }
  }, [cleanupMic, ensureSpeaker]);

  const stopTakeover = useCallback(
    (notifyServer = true) => {
      cleanupMic();
      if (notifyServer) {
        sendWsRef.current({ type: 'monitor:takeover_stop' });
      }
    },
    [cleanupMic]
  );

  const playMonitorAudio16k = useCallback(
    (payload: { audio16k: string; source: 'caller' | 'agent' }) => {
      const ctx = outputCtxRef.current;
      if (!ctx || !isListeningRef.current || !payload.audio16k) return;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      if (nextStartTimeRef.current - ctx.currentTime > 1.8) {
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

      const bytes = base64ToUint8Array(payload.audio16k);
      const sampleCount = Math.floor(bytes.byteLength / 2);
      if (sampleCount === 0) return;

      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const floatBuf = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        floatBuf[i] = view.getInt16(i * 2, true) / 32768;
      }

      const audioBuffer = ctx.createBuffer(1, sampleCount, 16000);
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
    },
    []
  );

  useEffect(() => {
    if (!hasActiveCall && (isListeningRef.current || isTakeoverRef.current)) {
      cleanupMic();
      cleanupSpeaker();
    }
  }, [hasActiveCall, cleanupMic, cleanupSpeaker]);

  useEffect(() => {
    return () => {
      cleanupMic();
      cleanupSpeaker();
    };
  }, [cleanupMic, cleanupSpeaker]);

  return {
    isListening,
    isTakeover,
    monitorError,
    setMonitorError,
    startListening,
    stopListening,
    startTakeover,
    stopTakeover,
    playMonitorAudio16k,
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
