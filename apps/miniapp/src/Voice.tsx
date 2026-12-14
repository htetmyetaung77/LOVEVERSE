import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import {
  VOICE_FILE_ACCEPT,
  VOICE_MAX_BYTES,
  VOICE_MAX_DURATION_SEC,
  formatVoiceTime,
  isSupportedVoiceFile,
  pickRecordingMimeType,
  validateVoiceDuration,
  voicePlaybackPath,
  type ApiClient,
  type MyVoiceIntro,
  type VoiceIntro,
} from './api';

const REPORT_REASONS = ['spam', 'harassment', 'fake', 'inappropriate', 'other'] as const;

/**
 * Shared audio player UI: play/pause, seekable progress, current/duration.
 * Remote audio is fetched lazily on first play (auth blob via loadSrc) so
 * cards do not download voice intros nobody listens to; localSrc is a
 * preview object URL owned by the caller.
 */
function AudioPlayer({
  locale,
  durationSec,
  localSrc,
  loadSrc,
}: {
  locale: Locale;
  durationSec: number | null;
  localSrc?: string;
  loadSrc?: () => Promise<string>;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fetchedUrlRef = useRef<string | null>(null);
  const loadPromiseRef = useRef<Promise<boolean> | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [tapHint, setTapHint] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(durationSec ?? 0);

  useEffect(() => {
    if (durationSec && durationSec > 0) setDuration(durationSec);
  }, [durationSec]);

  // Pause and release the fetched object URL on unmount.
  useEffect(
    () => () => {
      audioRef.current?.pause();
      if (fetchedUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(fetchedUrlRef.current);
      }
      fetchedUrlRef.current = null;
    },
    [],
  );

  const ensureSrc = useCallback((): Promise<boolean> => {
    const audio = audioRef.current;
    if (!audio) return Promise.resolve(false);
    if (localSrc) {
      if (audio.src !== localSrc) audio.src = localSrc;
      return Promise.resolve(true);
    }
    if (fetchedUrlRef.current) {
      if (audio.src !== fetchedUrlRef.current) audio.src = fetchedUrlRef.current;
      return Promise.resolve(true);
    }
    if (!loadSrc) return Promise.resolve(false);
    if (!loadPromiseRef.current) {
      setLoading(true);
      loadPromiseRef.current = loadSrc()
        .then((url) => {
          fetchedUrlRef.current = url;
          if (audioRef.current) audioRef.current.src = url;
          return true;
        })
        .catch(() => {
          setError(true);
          return false;
        })
        .finally(() => {
          setLoading(false);
          loadPromiseRef.current = null;
        });
    }
    return loadPromiseRef.current;
  }, [localSrc, loadSrc]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || loading) return;
    if (playing) {
      audio.pause();
      return;
    }
    setError(false);
    setTapHint(false);
    const wasLoaded = Boolean(localSrc || fetchedUrlRef.current);
    if (duration > 0 && current >= duration - 0.05) {
      audio.currentTime = 0;
      setCurrent(0);
    }
    if (!(await ensureSrc())) return;
    try {
      await audio.play();
    } catch {
      setPlaying(false);
      // Some webviews only allow play() inside the tap handler itself: the
      // audio is loaded now, so the next tap plays synchronously.
      if (wasLoaded) setError(true);
      else setTapHint(true);
    }
  };

  const seek = (value: number) => {
    setCurrent(value);
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.src) {
      audio.currentTime = value;
    } else {
      void ensureSrc().then((ok) => {
        if (ok && audioRef.current) audioRef.current.currentTime = value;
      });
    }
  };

  const retry = () => {
    setError(false);
    if (fetchedUrlRef.current?.startsWith('blob:')) {
      URL.revokeObjectURL(fetchedUrlRef.current);
    }
    fetchedUrlRef.current = null;
    if (audioRef.current) audioRef.current.removeAttribute('src');
    void togglePlay();
  };

  const effectiveDuration = duration > 0 ? duration : VOICE_MAX_DURATION_SEC;
  return (
    <div className="voice-player">
      <audio
        ref={audioRef}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onEnded={() => {
          setPlaying(false);
          setCurrent(duration);
        }}
        onError={() => {
          if (audioRef.current?.src) {
            setPlaying(false);
            setError(true);
          }
        }}
      />
      <button
        type="button"
        className="voice-play-btn"
        aria-label={playing ? tr('voice.pause') : tr('voice.play')}
        aria-busy={loading}
        onPointerDown={() => {
          // Start the auth fetch on pointer-down so playback can begin
          // inside the click that follows.
          if (!playing && !localSrc && !fetchedUrlRef.current) void ensureSrc();
        }}
        onClick={() => void togglePlay()}
      >
        {loading ? '…' : playing ? '⏸' : '▶'}
      </button>
      <span className="voice-time" aria-hidden="true">
        {formatVoiceTime(current)} / {formatVoiceTime(duration)}
      </span>
      <input
        type="range"
        className="voice-progress"
        aria-label={tr('voice.seek')}
        min={0}
        max={effectiveDuration}
        step={0.1}
        value={Math.min(current, effectiveDuration)}
        onChange={(e) => seek(Number(e.target.value))}
      />
      {loading && <span className="voice-status">{tr('voice.loading')}</span>}
      {tapHint && !error && <span className="voice-status">{tr('voice.tapToPlay')}</span>}
      {error && (
        <span className="voice-status voice-status-error" role="alert">
          {tr('voice.playbackError')}{' '}
          <button type="button" className="voice-retry" onClick={retry}>
            {tr('voice.retry')}
          </button>
        </span>
      )}
    </div>
  );
}

/**
 * Voice-intro player for profile / Discover / Daily Picks cards.
 * Playback bytes are fetched with auth (api.fetchVoiceIntroObjectUrl).
 * With `reportable`, a report button posts to
 * POST /profile/voice-intro/:userId/report.
 */
export function VoicePlayer({
  api,
  locale,
  userId,
  voiceIntro,
  reportable = false,
  notify,
}: {
  api: ApiClient;
  locale: Locale;
  userId?: string | null;
  voiceIntro: VoiceIntro | null;
  reportable?: boolean;
  notify?: (msg: string) => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [reportOpen, setReportOpen] = useState(false);
  const [reason, setReason] = useState<string>('inappropriate');
  const [reportBusy, setReportBusy] = useState(false);
  const [reportState, setReportState] = useState<'sent' | 'failed' | null>(null);
  const playbackPath = voicePlaybackPath(userId, voiceIntro?.playbackPath);

  const loadSrc = useCallback(() => {
    if (!playbackPath) return Promise.reject(new Error('no-playback-path'));
    return api.fetchVoiceIntroObjectUrl(playbackPath);
  }, [api, playbackPath]);

  if (!playbackPath) return null;

  const submitReport = async () => {
    if (!userId || reportBusy) return;
    setReportBusy(true);
    try {
      await api.reportVoiceIntro(userId, reason);
      setReportState('sent');
      setReportOpen(false);
      notify?.(tr('voice.reported'));
    } catch {
      setReportState('failed');
      notify?.(tr('voice.reportFailed'));
    } finally {
      setReportBusy(false);
    }
  };

  return (
    <div
      className="voice-wrap"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="voice-row">
        <span className="voice-label">🎙️ {tr('voice.title')}</span>
        <AudioPlayer
          locale={locale}
          durationSec={voiceIntro?.durationSec ?? null}
          loadSrc={loadSrc}
        />
      </div>
      {reportable && userId && reportState !== 'sent' && !reportOpen && (
        <button
          type="button"
          className="voice-report-btn"
          onClick={() => {
            setReportState(null);
            setReportOpen(true);
          }}
        >
          🚩 {tr('voice.report')}
        </button>
      )}
      {reportOpen && (
        <div className="voice-report">
          <label className="field">
            {tr('voice.reportTitle')}
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              {REPORT_REASONS.map((r) => (
                <option key={r} value={r}>
                  {tr(`app.safety.reason.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <div className="photo-actions">
            <button
              type="button"
              className="primary grow"
              disabled={reportBusy}
              onClick={() => void submitReport()}
            >
              {tr('app.safety.submitReport')}
            </button>
            <button
              type="button"
              className="ghost"
              disabled={reportBusy}
              onClick={() => setReportOpen(false)}
            >
              {tr('app.common.cancel')}
            </button>
          </div>
        </div>
      )}
      {reportState === 'sent' && (
        <p className="voice-status" role="status">
          {tr('voice.reported')}
        </p>
      )}
      {reportState === 'failed' && !reportOpen && (
        <p className="voice-status voice-status-error" role="alert">
          {tr('voice.reportFailed')}
        </p>
      )}
    </div>
  );
}

/**
 * Admin moderation player: same AudioPlayer, but bytes come from
 * GET /admin/voice-intros/:userId/audio (auth blob, bypasses block/ban
 * visibility) instead of the user playback route.
 */
export function AdminVoicePlayer({
  api,
  locale,
  userId,
  durationSec,
}: {
  api: ApiClient;
  locale: Locale;
  userId: string;
  durationSec: number | null;
}) {
  const loadSrc = useCallback(() => api.adminVoiceIntroAudioObjectUrl(userId), [api, userId]);
  return <AudioPlayer locale={locale} durationSec={durationSec} loadSrc={loadSrc} />;
}

/** Recording mime type this browser can produce, or null when unsupported. */
function recordingMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  return pickRecordingMimeType((mime) => MediaRecorder.isTypeSupported(mime));
}

/** Duration of a picked audio file from its metadata, or null when unreadable. */
function readAudioDuration(objectUrl: string): Promise<number | null> {
  return new Promise((resolve) => {
    const audio = document.createElement('audio');
    const timer = window.setTimeout(() => resolve(null), 10000);
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      resolve(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };
    audio.src = objectUrl;
  });
}

interface PendingVoice {
  blob: Blob;
  url: string;
  durationSec: number;
  source: 'record' | 'file';
}

/**
 * Profile voice-intro recorder: record up to 30s (auto-stop), preview,
 * re-record, upload/replace, delete, plus an M4A/MP3/AAC/OGG file-upload
 * fallback for browsers that can only record WebM.
 */
export function VoiceIntroSection({
  api,
  locale,
  userId,
  notify,
}: {
  api: ApiClient;
  locale: Locale;
  userId?: string | null;
  notify: (msg: string) => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [existing, setExisting] = useState<MyVoiceIntro | null>(null);
  const [existingKey, setExistingKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState<PendingVoice | null>(null);
  const [busy, setBusy] = useState<'upload' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef<string | null>(null);
  const startedAtRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  const discardRef = useRef(false);
  const pendingUrlRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setExisting(await api.getMyVoiceIntro());
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setUnsupported(
      recordingMimeType() === null ||
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia,
    );
  }, []);

  const clearPending = useCallback(() => {
    if (pendingUrlRef.current) URL.revokeObjectURL(pendingUrlRef.current);
    pendingUrlRef.current = null;
    setPending(null);
  }, []);

  const stopTracks = useCallback(() => {
    window.clearInterval(timerRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recorderRef.current = null;
    setRecording(false);
  }, []);

  // Release mic / timers / preview URL if the view unmounts mid-recording.
  useEffect(
    () => () => {
      window.clearInterval(timerRef.current);
      discardRef.current = true;
      try {
        if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
      } catch {
        // Already stopped.
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      if (pendingUrlRef.current) URL.revokeObjectURL(pendingUrlRef.current);
    },
    [],
  );

  const stopRecording = useCallback((discard = false) => {
    discardRef.current = discard;
    const recorder = recorderRef.current;
    if (recorder && recorder.state === 'recording') recorder.stop();
  }, []);

  const startRecording = async () => {
    if (recording || busy) return;
    setError(null);
    const mimeType = recordingMimeType();
    if (!mimeType || !navigator.mediaDevices?.getUserMedia) {
      setUnsupported(true);
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      setError(
        tr(
          name === 'NotAllowedError' || name === 'SecurityError'
            ? 'voice.micDenied'
            : 'voice.micUnavailable',
        ),
      );
      return;
    }
    clearPending();
    setDeleteConfirm(false);
    streamRef.current = stream;
    mimeRef.current = mimeType;
    chunksRef.current = [];
    discardRef.current = false;
    const recorder = new MediaRecorder(stream, { mimeType });
    recorderRef.current = recorder;
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onerror = () => {
      stopTracks();
      setError(tr('voice.emptyRecording'));
    };
    recorder.onstop = () => {
      const durationSec = Math.min(
        VOICE_MAX_DURATION_SEC,
        (Date.now() - startedAtRef.current) / 1000,
      );
      const blob = new Blob(chunksRef.current, {
        type: recorder.mimeType || mimeRef.current || '',
      });
      stopTracks();
      if (discardRef.current) return;
      if (!blob.size || durationSec <= 0) {
        setError(tr('voice.emptyRecording'));
        return;
      }
      if (!isSupportedVoiceFile({ type: blob.type })) {
        setUnsupported(true);
        setError(tr('voice.unsupported'));
        return;
      }
      const url = URL.createObjectURL(blob);
      pendingUrlRef.current = url;
      setPending({ blob, url, durationSec, source: 'record' });
    };
    startedAtRef.current = Date.now();
    setElapsed(0);
    setRecording(true);
    recorder.start();
    timerRef.current = window.setInterval(() => {
      const seconds = (Date.now() - startedAtRef.current) / 1000;
      setElapsed(Math.min(seconds, VOICE_MAX_DURATION_SEC));
      if (seconds >= VOICE_MAX_DURATION_SEC) stopRecording();
    }, 100);
  };

  const pickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    if (!isSupportedVoiceFile(file)) {
      setError(tr('voice.fileTypeError'));
      return;
    }
    if (file.size > VOICE_MAX_BYTES) {
      setError(tr('voice.fileTooLarge'));
      return;
    }
    const url = URL.createObjectURL(file);
    const durationSec = await readAudioDuration(url);
    if (durationSec === null) {
      URL.revokeObjectURL(url);
      setError(tr('voice.fileDurationError'));
      return;
    }
    const invalid = validateVoiceDuration(durationSec);
    if (invalid) {
      URL.revokeObjectURL(url);
      setError(tr(invalid === 'tooLong' ? 'voice.tooLong' : 'voice.fileDurationError'));
      return;
    }
    clearPending();
    pendingUrlRef.current = url;
    setPending({ blob: file, url, durationSec, source: 'file' });
  };

  const uploadPending = async () => {
    if (!pending || busy) return;
    setBusy('upload');
    setError(null);
    try {
      const uploaded = await api.uploadVoiceIntro(pending.blob, pending.durationSec);
      let mine: MyVoiceIntro = {
        ...uploaded,
        playbackPath: uploaded.playbackPath ?? voicePlaybackPath(userId),
      };
      try {
        const fresh = await api.getMyVoiceIntro();
        if (fresh.hasVoiceIntro) mine = fresh;
      } catch {
        // Keep the upload response; the intro is saved either way.
      }
      setExisting(mine);
      setExistingKey((k) => k + 1);
      clearPending();
      notify(tr('voice.uploaded'));
    } catch {
      setError(tr('voice.uploadFailed'));
    } finally {
      setBusy(null);
    }
  };

  const deleteExisting = async () => {
    if (busy) return;
    setBusy('delete');
    setError(null);
    try {
      setExisting(await api.deleteVoiceIntro());
      setExistingKey((k) => k + 1);
      setDeleteConfirm(false);
      notify(tr('voice.deleted'));
    } catch {
      setError(tr('voice.deleteFailed'));
    } finally {
      setBusy(null);
    }
  };

  const hasExisting = Boolean(existing?.hasVoiceIntro);

  return (
    <section className="card stack voice-section">
      <h3>🎙️ {tr('voice.title')}</h3>
      <p className="muted small">{tr('voice.subtitle')}</p>

      {loading ? (
        <p className="muted small" aria-busy="true">
          {tr('voice.loading')}
        </p>
      ) : loadError ? (
        <div className="photo-actions">
          <p className="photo-error" role="alert">
            {tr('voice.loadFailed')}
          </p>
          <button type="button" className="ghost" onClick={() => void load()}>
            ↻ {tr('voice.retry')}
          </button>
        </div>
      ) : hasExisting && existing ? (
        <VoicePlayer
          key={`${existingKey}-${existing.playbackPath ?? 'me'}`}
          api={api}
          locale={locale}
          userId={userId}
          voiceIntro={{ durationSec: existing.durationSec, playbackPath: existing.playbackPath }}
        />
      ) : (
        <p className="muted small">{tr('voice.none')}</p>
      )}

      {unsupported && !recording && (
        <p className="voice-warning" role="note">
          {tr('voice.unsupported')}
        </p>
      )}
      {error && (
        <p className="photo-error" role="alert">
          {error}
        </p>
      )}

      {recording ? (
        <div className="stack">
          <p className="voice-recording" role="timer">
            <span className="voice-rec-dot" aria-hidden="true" />{' '}
            {tr('voice.recording').replace('{time}', formatVoiceTime(elapsed))}
          </p>
          <div
            className="voice-rec-bar"
            role="progressbar"
            aria-valuenow={Math.floor(elapsed)}
            aria-valuemin={0}
            aria-valuemax={VOICE_MAX_DURATION_SEC}
          >
            <div
              className="voice-rec-fill"
              style={{ width: `${(elapsed / VOICE_MAX_DURATION_SEC) * 100}%` }}
            />
          </div>
          <div className="photo-actions">
            <button type="button" className="primary grow" onClick={() => stopRecording()}>
              ⏹ {tr('voice.stop')}
            </button>
            <button type="button" className="ghost" onClick={() => stopRecording(true)}>
              {tr('voice.cancelRecording')}
            </button>
          </div>
        </div>
      ) : pending ? (
        <div className="stack">
          <p className="muted small">{tr('voice.preview')}</p>
          <AudioPlayer
            key={pending.url}
            locale={locale}
            durationSec={pending.durationSec}
            localSrc={pending.url}
          />
          <div className="photo-actions">
            <button
              type="button"
              className="primary grow"
              disabled={busy !== null}
              onClick={() => void uploadPending()}
            >
              🎙️{' '}
              {busy === 'upload'
                ? tr('voice.uploading')
                : hasExisting
                  ? tr('voice.replace')
                  : tr('voice.upload')}
            </button>
            {!unsupported && (
              <button
                type="button"
                className="ghost"
                disabled={busy !== null}
                onClick={() => void startRecording()}
              >
                {tr('voice.rerecord')}
              </button>
            )}
            <button type="button" className="ghost" disabled={busy !== null} onClick={clearPending}>
              {tr('voice.discard')}
            </button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <input
            ref={fileInputRef}
            type="file"
            accept={VOICE_FILE_ACCEPT}
            hidden
            aria-label={tr('voice.uploadFile')}
            onChange={(e) => void pickFile(e)}
          />
          <div className="photo-actions">
            {!unsupported && (
              <button
                type="button"
                className="primary grow"
                disabled={busy !== null}
                onClick={() => void startRecording()}
              >
                🎙️ {hasExisting ? tr('voice.replace') : tr('voice.record')}
              </button>
            )}
            <button
              type="button"
              className={unsupported ? 'primary grow' : 'ghost grow'}
              disabled={busy !== null}
              onClick={() => fileInputRef.current?.click()}
            >
              📁 {tr('voice.uploadFile')}
            </button>
            {hasExisting && !deleteConfirm && (
              <button
                type="button"
                className="ghost danger-outline"
                disabled={busy !== null}
                onClick={() => setDeleteConfirm(true)}
              >
                {tr('voice.delete')}
              </button>
            )}
          </div>
          <p className="muted small">{tr('voice.fileHint')}</p>
          {deleteConfirm && (
            <div className="stack">
              <p className="muted small">{tr('voice.deleteConfirm')}</p>
              <div className="photo-actions">
                <button
                  type="button"
                  className="danger grow"
                  disabled={busy !== null}
                  onClick={() => void deleteExisting()}
                >
                  {busy === 'delete' ? tr('voice.deleting') : tr('voice.delete')}
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={busy !== null}
                  onClick={() => setDeleteConfirm(false)}
                >
                  {tr('app.common.cancel')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
