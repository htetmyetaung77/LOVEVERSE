'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PROFILE_PHOTO_ACCEPT,
  STORY_BG_COLORS,
  STORY_CAPTION_MAX,
  STORY_TEXT_MAX,
  STORY_VIEW_MS,
  authClient,
  storyTimeLabel,
  validateProfilePhotoFile,
  type Story,
  type StoryGroup,
  type StoryViewer,
} from '../lib/auth';
import { usePhotoSrc } from './photo';
import { useSite } from './providers';

type Tr = (key: string) => string;
const REPORT_REASONS = ['spam', 'harassment', 'fake', 'inappropriate', 'other'] as const;

const hueOf = (seed: string) =>
  [...seed].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 360, 320);

function StoryAvatar({
  name,
  photoUrl,
  className = '',
}: {
  name: string | null;
  photoUrl: string | null;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const src = usePhotoSrc(photoUrl);
  useEffect(() => setBroken(false), [photoUrl]);
  const label = name?.trim() || '?';
  if (src && !broken) {
    return (
      <img
        className={`story-avatar ${className}`}
        src={src}
        alt={label}
        onError={() => setBroken(true)}
      />
    );
  }
  const hue = hueOf(label);
  return (
    <span
      className={`story-avatar story-avatar-placeholder ${className}`}
      style={{
        background: `linear-gradient(140deg, hsl(${hue} 85% 55%), hsl(${(hue + 70) % 360} 85% 45%))`,
      }}
      aria-hidden="true"
    >
      {[...label][0]?.toUpperCase()}
    </span>
  );
}

// ---- Add-story composer -----------------------------------------------------

function StoryComposer({
  tr,
  notify,
  onClose,
  onCreated,
}: {
  tr: Tr;
  notify: (msg: string) => void;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [mode, setMode] = useState<'PHOTO' | 'TEXT'>('PHOTO');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [text, setText] = useState('');
  const [bgColor, setBgColor] = useState<string>(STORY_BG_COLORS[0]);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const busy = progress !== null;

  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  const pick = (picked: File | undefined) => {
    if (!picked) return;
    const invalid = validateProfilePhotoFile(picked);
    if (invalid) {
      setError(tr(invalid === 'tooLarge' ? 'stories.photoTooLarge' : 'stories.photoType'));
      return;
    }
    setError(null);
    setFile(picked);
    setPreview(URL.createObjectURL(picked));
  };

  const publish = async () => {
    if (busy) return;
    if (mode === 'PHOTO' && !file) {
      setError(tr('stories.photoRequired'));
      return;
    }
    if (mode === 'TEXT' && !text.trim()) {
      setError(tr('stories.textRequired'));
      return;
    }
    setError(null);
    setProgress(8);
    // Fetch has no upload-progress events; ease towards 90% while posting
    // and complete on success so the bar never claims done early.
    const timer = window.setInterval(
      () => setProgress((p) => (p === null ? p : Math.min(90, p + 9))),
      220,
    );
    try {
      if (mode === 'PHOTO' && file) await authClient.createPhotoStory(file, caption);
      else await authClient.createStory({ type: 'TEXT', text: text.trim(), bgColor });
      setProgress(100);
      notify(tr('stories.published'));
      onCreated();
      onClose();
    } catch {
      setError(tr('stories.createFailed'));
    } finally {
      window.clearInterval(timer);
      setProgress(null);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={tr('stories.addStory')}
    >
      <div className="modal story-composer">
        <div className="sheet-head">
          <h3>✨ {tr('stories.addStory')}</h3>
          <button
            className="icon-btn"
            aria-label={tr('stories.close')}
            onClick={onClose}
            disabled={busy}
          >
            ✕
          </button>
        </div>
        <div className="story-mode-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={mode === 'PHOTO'}
            className={mode === 'PHOTO' ? 'active' : ''}
            onClick={() => setMode('PHOTO')}
            disabled={busy}
          >
            📸 {tr('stories.photo')}
          </button>
          <button
            role="tab"
            aria-selected={mode === 'TEXT'}
            className={mode === 'TEXT' ? 'active' : ''}
            onClick={() => setMode('TEXT')}
            disabled={busy}
          >
            ✏️ {tr('stories.text')}
          </button>
        </div>

        {mode === 'PHOTO' ? (
          <>
            <input
              ref={fileRef}
              type="file"
              accept={PROFILE_PHOTO_ACCEPT}
              hidden
              onChange={(e) => pick(e.target.files?.[0])}
            />
            {preview ? (
              <button
                type="button"
                className="story-preview-btn"
                onClick={() => fileRef.current?.click()}
                disabled={busy}
                aria-label={tr('stories.changePhoto')}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="story-preview-img" src={preview} alt="" />
                <span className="story-preview-change">↻ {tr('stories.changePhoto')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="story-pick-photo"
                onClick={() => fileRef.current?.click()}
                disabled={busy}
              >
                <span aria-hidden="true">📸</span>
                {tr('stories.choosePhoto')}
              </button>
            )}
            <label className="field">
              <input
                value={caption}
                maxLength={STORY_CAPTION_MAX}
                placeholder={tr('stories.captionPlaceholder')}
                onChange={(e) => setCaption(e.target.value)}
                disabled={busy}
              />
            </label>
          </>
        ) : (
          <>
            <div className="story-text-preview" style={{ background: bgColor }}>
              <p>{text.trim() || tr('stories.textPlaceholder')}</p>
            </div>
            <label className="field">
              <textarea
                rows={3}
                value={text}
                maxLength={STORY_TEXT_MAX}
                placeholder={tr('stories.textPlaceholder')}
                onChange={(e) => setText(e.target.value)}
                disabled={busy}
              />
            </label>
            <div className="story-bg-row" role="radiogroup" aria-label={tr('stories.background')}>
              {STORY_BG_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={bgColor === color}
                  aria-label={color}
                  className={`story-bg-swatch${bgColor === color ? ' active' : ''}`}
                  style={{ background: color }}
                  onClick={() => setBgColor(color)}
                  disabled={busy}
                />
              ))}
            </div>
          </>
        )}

        {error && (
          <p className="story-error" role="alert">
            {error}
          </p>
        )}
        {busy && (
          <div
            className="story-progress"
            role="progressbar"
            aria-valuenow={progress ?? 0}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="story-progress-bar" style={{ width: `${progress ?? 0}%` }} />
            <span>{tr('stories.uploading').replace('{percent}', String(progress ?? 0))}</span>
          </div>
        )}
        <p className="muted small">⏳ {tr('stories.expiresNote')}</p>
        <button className="primary wide" disabled={busy} onClick={() => void publish()}>
          {busy
            ? tr('stories.uploading').replace('{percent}', String(progress ?? 0))
            : `✨ ${tr('stories.publish')}`}
        </button>
      </div>
    </div>
  );
}

// ---- Full-screen viewer -----------------------------------------------------

interface ViewerTarget {
  authorId: string;
  storyId: string;
}

function StoryViewer({
  tr,
  groups,
  target,
  notify,
  onNavigate,
  onClose,
  onPatchStory,
  onRemoveStory,
}: {
  tr: Tr;
  groups: StoryGroup[];
  target: ViewerTarget;
  notify: (msg: string) => void;
  onNavigate: (target: ViewerTarget) => void;
  onClose: () => void;
  onPatchStory: (storyId: string, patch: Partial<Story>) => void;
  onRemoveStory: (storyId: string) => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  const [sheet, setSheet] = useState<'menu' | 'report' | 'viewers' | 'delete' | null>(null);
  const [reason, setReason] = useState<string>('spam');
  const [busy, setBusy] = useState(false);
  const [viewers, setViewers] = useState<StoryViewer[] | null>(null);
  const [viewersError, setViewersError] = useState(false);
  const [mediaBroken, setMediaBroken] = useState(false);
  const viewedRef = useRef<Set<string>>(new Set());

  const groupIndex = groups.findIndex((g) => g.author.id === target.authorId);
  const group = groupIndex >= 0 ? groups[groupIndex] : undefined;
  const storyIndex = group ? group.stories.findIndex((s) => s.id === target.storyId) : -1;
  const story = group && storyIndex >= 0 ? group.stories[storyIndex] : undefined;
  const mediaSrc = usePhotoSrc(story?.type === 'PHOTO' ? story.photoUrl : null);

  const step = useCallback(
    (dir: 1 | -1) => {
      if (!group || storyIndex < 0) return;
      const nextStory = group.stories[storyIndex + dir];
      if (nextStory) {
        onNavigate({ authorId: group.author.id, storyId: nextStory.id });
        return;
      }
      const nextGroup = groups[groupIndex + dir];
      const first =
        dir === 1 ? nextGroup?.stories[0] : nextGroup?.stories[nextGroup.stories.length - 1];
      if (nextGroup && first) onNavigate({ authorId: nextGroup.author.id, storyId: first.id });
      else if (dir === 1) onClose();
    },
    [group, storyIndex, groups, groupIndex, onNavigate, onClose],
  );
  const stepRef = useRef(step);
  stepRef.current = step;

  // Reset the progress clock per story; auto-advance after STORY_VIEW_MS,
  // paused while any sheet (menu/report/viewers/delete) is open.
  useEffect(() => {
    setElapsed(0);
    setSheet(null);
    setViewers(null);
    setViewersError(false);
    setMediaBroken(false);
  }, [target.storyId]);
  useEffect(() => {
    if (sheet !== null) return;
    const timer = window.setInterval(() => setElapsed((e) => e + 50), 50);
    return () => window.clearInterval(timer);
  }, [sheet, target.storyId]);
  useEffect(() => {
    if (elapsed >= STORY_VIEW_MS) stepRef.current(1);
  }, [elapsed]);

  // Mark viewed on open (once per story per viewer session; not for own).
  useEffect(() => {
    if (!story || !group || group.isOwn || viewedRef.current.has(story.id)) return;
    viewedRef.current.add(story.id);
    onPatchStory(story.id, { viewedByMe: true });
    void authClient.viewStory(story.id).catch(() => undefined);
  }, [story, group, onPatchStory]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') stepRef.current(1);
      else if (e.key === 'ArrowLeft') stepRef.current(-1);
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  if (!group || !story) return null;
  const authorName = group.author.displayName?.trim() || '—';
  const isOwn = group.isOwn;

  const react = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await authClient.reactStory(story.id);
      onPatchStory(story.id, { reactedByMe: result.reacted, reactionCount: result.reactionCount });
    } catch {
      notify(tr('stories.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const submitReport = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await authClient.reportStory(story.id, reason);
      setSheet(null);
      notify(tr('stories.reported'));
    } catch {
      notify(tr('stories.reportFailed'));
    } finally {
      setBusy(false);
    }
  };

  const deleteStory = async () => {
    if (busy) return;
    setBusy(true);
    // Decide where to land before removing, so the viewer never flashes empty.
    const remaining = group.stories.filter((s) => s.id !== story.id);
    const nextInGroup = remaining[Math.min(storyIndex, remaining.length - 1)];
    const nextGroup = groups[groupIndex + 1];
    const landing: ViewerTarget | null = nextInGroup
      ? { authorId: group.author.id, storyId: nextInGroup.id }
      : nextGroup?.stories[0]
        ? { authorId: nextGroup.author.id, storyId: nextGroup.stories[0].id }
        : null;
    try {
      await authClient.deleteStory(story.id);
      onRemoveStory(story.id);
      notify(tr('stories.deleted'));
      if (landing) onNavigate(landing);
      else onClose();
    } catch {
      notify(tr('stories.deleteFailed'));
      setSheet(null);
    } finally {
      setBusy(false);
    }
  };

  const openViewers = async () => {
    setSheet('viewers');
    setViewers(null);
    setViewersError(false);
    try {
      const result = await authClient.storyViewers(story.id);
      setViewers(result.viewers);
      onPatchStory(story.id, { viewCount: result.viewCount });
    } catch {
      setViewersError(true);
    }
  };

  return (
    <div className="story-viewer" role="dialog" aria-modal="true" aria-label={tr('stories.title')}>
      <div className="story-viewer-card">
        {story.type === 'PHOTO' ? (
          mediaSrc && !mediaBroken ? (
            // Authenticated blob object URL or external photo: plain img.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              className="story-viewer-media"
              src={mediaSrc}
              alt={story.text ?? authorName}
              onError={() => setMediaBroken(true)}
            />
          ) : (
            <div className="story-viewer-media story-viewer-media-empty">
              {mediaBroken ? `⚠️ ${tr('stories.mediaFailed')}` : <div className="spinner" />}
            </div>
          )
        ) : (
          <div
            className="story-viewer-media story-viewer-text"
            style={{ background: story.bgColor ?? STORY_BG_COLORS[1] }}
          >
            <p>{story.text}</p>
          </div>
        )}
        <div className="story-viewer-shade" aria-hidden="true" />

        <div className="story-progress-row" aria-hidden="true">
          {group.stories.map((s, i) => (
            <span key={s.id} className="story-progress-track">
              <span
                className="story-progress-fill"
                style={{
                  width:
                    i < storyIndex
                      ? '100%'
                      : i === storyIndex
                        ? `${Math.min(100, (elapsed / STORY_VIEW_MS) * 100)}%`
                        : '0%',
                }}
              />
            </span>
          ))}
        </div>

        <div className="story-viewer-head">
          {isOwn ? (
            <Link className="story-author-btn" href="/profile/" aria-label={tr('stories.profile')}>
              <StoryAvatar name={authorName} photoUrl={group.author.photoUrl} />
              <span className="story-author-meta">
                <strong>{authorName}</strong>
                <span>{storyTimeLabel(tr, story.createdAt)}</span>
              </span>
            </Link>
          ) : (
            <span className="story-author-btn static">
              <StoryAvatar name={authorName} photoUrl={group.author.photoUrl} />
              <span className="story-author-meta">
                <strong>{authorName}</strong>
                <span>{storyTimeLabel(tr, story.createdAt)}</span>
              </span>
            </span>
          )}
          <span className="story-viewer-head-actions">
            <button
              className="story-icon-btn"
              aria-label={tr('stories.more')}
              onClick={() => setSheet(sheet === 'menu' ? null : 'menu')}
            >
              ⋯
            </button>
            <button className="story-icon-btn" aria-label={tr('stories.close')} onClick={onClose}>
              ✕
            </button>
          </span>
        </div>

        <button
          className="story-tap story-tap-left"
          aria-label={tr('stories.previous')}
          onClick={() => step(-1)}
        />
        <button
          className="story-tap story-tap-right"
          aria-label={tr('stories.next')}
          onClick={() => step(1)}
        />
        <button
          className="story-nav-btn story-nav-prev"
          aria-label={tr('stories.previous')}
          onClick={() => step(-1)}
        >
          ‹
        </button>
        <button
          className="story-nav-btn story-nav-next"
          aria-label={tr('stories.next')}
          onClick={() => step(1)}
        >
          ›
        </button>

        <div className="story-viewer-foot">
          {story.type === 'PHOTO' && story.text && <p className="story-caption">{story.text}</p>}
          <div className="story-viewer-actions">
            {isOwn ? (
              <>
                <button className="story-foot-btn" onClick={() => void openViewers()}>
                  👁 {tr('stories.views').replace('{count}', String(story.viewCount))}
                </button>
                <span className="story-foot-count">
                  ♥ {tr('stories.reactions').replace('{count}', String(story.reactionCount))}
                </span>
              </>
            ) : (
              <button
                className={`story-heart-btn${story.reactedByMe ? ' reacted' : ''}`}
                aria-label={tr('stories.react')}
                aria-pressed={story.reactedByMe}
                disabled={busy}
                onClick={() => void react()}
              >
                {story.reactedByMe ? '❤️' : '🤍'}
                {story.reactionCount > 0 && <span>{story.reactionCount}</span>}
              </button>
            )}
          </div>
        </div>

        {sheet === 'menu' && (
          <div className="story-sheet">
            {isOwn ? (
              <button className="story-sheet-btn danger-outline" onClick={() => setSheet('delete')}>
                🗑 {tr('stories.delete')}
              </button>
            ) : (
              <button className="story-sheet-btn" onClick={() => setSheet('report')}>
                🚩 {tr('stories.report')}
              </button>
            )}
            <button className="story-sheet-btn" onClick={() => setSheet(null)}>
              {tr('stories.close')}
            </button>
          </div>
        )}

        {sheet === 'delete' && (
          <div className="story-sheet">
            <p>{tr('stories.deleteConfirm')}</p>
            <button className="danger wide" disabled={busy} onClick={() => void deleteStory()}>
              🗑 {tr('stories.delete')}
            </button>
            <button className="ghost wide" disabled={busy} onClick={() => setSheet(null)}>
              {tr('app.common.cancel')}
            </button>
          </div>
        )}

        {sheet === 'report' && (
          <div className="story-sheet">
            <h3>🚩 {tr('stories.reportTitle')}</h3>
            {REPORT_REASONS.map((r) => (
              <button
                key={r}
                className={`story-sheet-btn${reason === r ? ' selected' : ''}`}
                aria-pressed={reason === r}
                onClick={() => setReason(r)}
              >
                {reason === r ? '●' : '○'} {tr(`app.safety.reason.${r}`)}
              </button>
            ))}
            <button className="primary wide" disabled={busy} onClick={() => void submitReport()}>
              {tr('stories.reportSubmit')}
            </button>
            <button className="ghost wide" disabled={busy} onClick={() => setSheet(null)}>
              {tr('app.common.cancel')}
            </button>
          </div>
        )}

        {sheet === 'viewers' && (
          <div className="story-sheet story-viewers-sheet">
            <div className="sheet-head">
              <h3>
                👁 {tr('stories.viewers')} ·{' '}
                {tr('stories.views').replace('{count}', String(story.viewCount))}
              </h3>
              <button
                className="icon-btn"
                aria-label={tr('stories.close')}
                onClick={() => setSheet(null)}
              >
                ✕
              </button>
            </div>
            {viewers === null && !viewersError ? (
              <div className="spinner" aria-label={tr('stories.loading')} />
            ) : viewersError ? (
              <>
                <p className="muted">{tr('stories.viewersLoadFailed')}</p>
                <button className="ghost wide" onClick={() => void openViewers()}>
                  ↻ {tr('stories.retry')}
                </button>
              </>
            ) : !viewers || viewers.length === 0 ? (
              <p className="muted">{tr('stories.viewersEmpty')}</p>
            ) : (
              <ul className="story-viewers-list">
                {viewers.map((viewer) => (
                  <li key={viewer.id} className="story-viewer-row">
                    <StoryAvatar name={viewer.displayName} photoUrl={viewer.photoUrl} />
                    <span className="grow left">
                      <strong className="block">{viewer.displayName?.trim() || '—'}</strong>
                      <span className="muted small">{storyTimeLabel(tr, viewer.viewedAt)}</span>
                    </span>
                    {viewer.reacted && (
                      <span className="story-reacted-badge">{tr('stories.reactedBadge')}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Circles row (website home, logged-in area) -----------------------------

export function StoriesRow() {
  const { t: tr, user, authReady } = useSite();
  const [groups, setGroups] = useState<StoryGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [ownProfile, setOwnProfile] = useState<{
    displayName: string | null;
    photoUrl: string | null;
  }>({
    displayName: null,
    photoUrl: null,
  });
  const [composerOpen, setComposerOpen] = useState(false);
  const [viewer, setViewer] = useState<ViewerTarget | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    const [feed, profile] = await Promise.allSettled([
      authClient.storiesFeed(),
      authClient.getProfile(),
    ]);
    if (feed.status === 'fulfilled') setGroups(feed.value.groups);
    else setError(true);
    if (profile.status === 'fulfilled') {
      setOwnProfile({ displayName: profile.value.displayName, photoUrl: profile.value.photoUrl });
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (authReady && user) void load();
  }, [authReady, user, load]);

  const patchStory = useCallback((storyId: string, patch: Partial<Story>) => {
    setGroups((prev) =>
      prev.map((g) => {
        if (!g.stories.some((s) => s.id === storyId)) return g;
        const stories = g.stories.map((s) => (s.id === storyId ? { ...s, ...patch } : s));
        return { ...g, stories, hasUnviewed: !g.isOwn && stories.some((s) => !s.viewedByMe) };
      }),
    );
  }, []);

  const removeStory = useCallback((storyId: string) => {
    setGroups((prev) =>
      prev
        .map((g) => ({ ...g, stories: g.stories.filter((s) => s.id !== storyId) }))
        .filter((g) => g.isOwn || g.stories.length > 0),
    );
  }, []);

  const ownGroup = groups.find((g) => g.isOwn);
  const others = groups
    .filter((g) => !g.isOwn && g.stories.length > 0)
    .slice()
    .sort((a, b) => Number(b.hasUnviewed) - Number(a.hasUnviewed));
  // Viewer navigation follows the same order as the circles row.
  const viewerGroups = [...(ownGroup && ownGroup.stories.length ? [ownGroup] : []), ...others];
  const ownName = ownGroup?.author.displayName ?? ownProfile.displayName;
  const ownPhoto = ownGroup?.author.photoUrl ?? ownProfile.photoUrl;

  const openGroup = (group: StoryGroup) => {
    const first = group.stories.find((s) => !s.viewedByMe) ?? group.stories[0];
    if (first) setViewer({ authorId: group.author.id, storyId: first.id });
  };

  if (!authReady) {
    return (
      <section className="container stories-home" aria-label={tr('stories.title')}>
        <div className="glass-card stories-card">
          <p className="muted" aria-busy="true">
            {tr('stories.loading')}
          </p>
        </div>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="container stories-home" aria-label={tr('stories.title')}>
        <div className="glass-card stories-card stories-teaser">
          <div>
            <h2>✨ {tr('stories.loginTitle')}</h2>
            <p className="muted">{tr('stories.loginBody')}</p>
          </div>
          <Link className="btn btn-primary" href="/login/">
            {tr('stories.loginCta')}
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="container stories-home" aria-label={tr('stories.title')}>
      <div className="glass-card stories-card">
        <div className="stories-head">
          <h3>✨ {tr('stories.title')}</h3>
          <button className="stories-add-btn" onClick={() => setComposerOpen(true)}>
            ＋ {tr('stories.addStory')}
          </button>
        </div>

        {error ? (
          <div className="stories-error">
            <p className="muted small">⚠️ {tr('stories.loadFailed')}</p>
            <button className="ghost stories-retry" onClick={() => void load()}>
              ↻ {tr('stories.retry')}
            </button>
          </div>
        ) : (
          <div className="stories-row">
            <div className="story-circle-wrap">
              <button
                className="story-circle-btn"
                aria-label={
                  ownGroup?.stories.length ? tr('stories.yourStory') : tr('stories.addStory')
                }
                onClick={() =>
                  ownGroup && ownGroup.stories.length ? openGroup(ownGroup) : setComposerOpen(true)
                }
              >
                <span className={`story-ring${ownGroup?.stories.length ? ' own' : ' empty'}`}>
                  <StoryAvatar name={ownName} photoUrl={ownPhoto} />
                </span>
              </button>
              <button
                className="story-add-badge"
                aria-label={tr('stories.addStory')}
                onClick={() => setComposerOpen(true)}
              >
                ＋
              </button>
              <span className="story-circle-name">{tr('stories.yourStory')}</span>
            </div>

            {loading
              ? [0, 1, 2, 3].map((i) => (
                  <div key={i} className="story-circle-wrap" aria-hidden="true">
                    <span className="story-ring skeleton-ring">
                      <span className="story-avatar story-skeleton" />
                    </span>
                    <span className="story-circle-name muted">…</span>
                  </div>
                ))
              : others.map((group) => {
                  const name = group.author.displayName?.trim() || '—';
                  return (
                    <div key={group.author.id} className="story-circle-wrap">
                      <button
                        className="story-circle-btn"
                        aria-label={tr('stories.viewStory').replace('{name}', name)}
                        onClick={() => openGroup(group)}
                      >
                        <span
                          className={`story-ring${group.hasUnviewed ? ' unviewed' : ' viewed'}`}
                        >
                          <StoryAvatar name={name} photoUrl={group.author.photoUrl} />
                        </span>
                        {group.hasUnviewed && <span className="story-new-dot" aria-hidden="true" />}
                      </button>
                      <span className="story-circle-name">{name}</span>
                    </div>
                  );
                })}

            {!loading && others.length === 0 && (
              <p className="stories-empty muted small">
                🌙 {tr('stories.empty')} — {tr('stories.emptyBody')}
              </p>
            )}
          </div>
        )}

        {composerOpen && (
          <StoryComposer
            tr={tr}
            notify={notify}
            onClose={() => setComposerOpen(false)}
            onCreated={() => void load()}
          />
        )}
        {viewer && (
          <StoryViewer
            tr={tr}
            groups={viewerGroups}
            target={viewer}
            notify={notify}
            onNavigate={setViewer}
            onClose={() => setViewer(null)}
            onPatchStory={patchStory}
            onRemoveStory={removeStory}
          />
        )}
        {toast && (
          <div className="pick-toast" role="status">
            {toast}
          </div>
        )}
      </div>
    </section>
  );
}
