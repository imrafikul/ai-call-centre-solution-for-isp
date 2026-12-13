import { useEffect, useState } from 'react';
import { Download, Loader2, Volume2, X } from 'lucide-react';

interface RecordingPlayerProps {
  recordingId: string;
  label?: string;
  compact?: boolean;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
}

export function RecordingPlayer({
  recordingId,
  label,
  compact = false,
  authFetch,
}: RecordingPlayerProps) {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  const loadRecording = async () => {
    if (audioUrl) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(
        `/api/recordings/${encodeURIComponent(recordingId)}`
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Recording unavailable.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setAudioUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed loading audio.');
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = async () => {
    setDownloading(true);
    setError(null);
    try {
      let urlToUse = audioUrl;
      let shouldRevoke = false;
      if (!urlToUse) {
        const res = await authFetch(
          `/api/recordings/${encodeURIComponent(recordingId)}?download=1`
        );
        if (!res.ok) {
          throw new Error('Recording unavailable.');
        }
        const blob = await res.blob();
        urlToUse = URL.createObjectURL(blob);
        shouldRevoke = true;
      }
      const a = document.createElement('a');
      a.href = urlToUse;
      const safeLabel = (label || recordingId)
        .replace(/[^a-zA-Z0-9_\-]+/g, '_')
        .slice(0, 48);
      a.download = `call-${safeLabel}.wav`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (shouldRevoke) {
        setTimeout(() => URL.revokeObjectURL(urlToUse!), 10_000);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  };

  const handleClosePlayer = () => {
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
    }
  };

  if (audioUrl) {
    return (
      <div className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
        <audio
          src={audioUrl}
          controls
          autoPlay
          className="h-7 w-48 sm:w-56"
        />
        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading}
          title="Download WAV recording"
          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
        >
          {downloading ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <Download className="h-3 w-3" />
          )}
          WAV
        </button>
        {compact && (
          <button
            type="button"
            onClick={handleClosePlayer}
            title="Close player"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={loadRecording}
        disabled={loading}
        title="Play call recording"
        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
      >
        {loading ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Volume2 className="h-3 w-3 text-emerald-700" />
        )}
        {compact ? 'Listen' : 'Play Recording'}
      </button>
      <button
        type="button"
        onClick={handleDownload}
        disabled={downloading}
        title="Download WAV recording"
        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
      >
        {downloading ? (
          <Loader2 className="h-3 w-3 animate-spin" />
        ) : (
          <Download className="h-3 w-3" />
        )}
        {!compact && 'Download'}
      </button>
      {error && <span className="text-[11px] text-red-600">{error}</span>}
    </div>
  );
}
