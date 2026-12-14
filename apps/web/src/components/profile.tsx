'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AuthError,
  PROFILE_PHOTO_ACCEPT,
  authClient,
  validateProfilePhotoFile,
  type Profile,
} from '../lib/auth';
import { usePhotoSrc } from './photo';
import { VoiceIntroSection } from './voice';
import { MINI_APP_URL, useSite } from './providers';

function LoggedOutView() {
  const { t } = useSite();
  return (
    <div className="glass-card wide-card">
      <h2>{t('web.profile.loginTitle')}</h2>
      <p className="muted">{t('web.profile.loginBody')}</p>
      <div className="cta-row">
        <Link className="btn btn-primary btn-large" href="/login/">
          {t('web.profile.loginCta')}
        </Link>
        <Link className="btn btn-ghost btn-large" href="/register/">
          {t('web.profile.registerCta')}
        </Link>
      </div>
      <p className="muted small">{t('web.common.sameAccount')}</p>
    </div>
  );
}

export function ProfileView() {
  const { t, user, authReady } = useSite();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [pendingPhoto, setPendingPhoto] = useState<{ file: File; previewUrl: string } | null>(null);
  const [photoBusy, setPhotoBusy] = useState<'upload' | 'remove' | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const currentPhoto = profile?.photoUrl ?? null;
  const photoSrc = usePhotoSrc(pendingPhoto?.previewUrl ?? currentPhoto);
  const displayName = profile?.displayName?.trim() || null;

  useEffect(() => setBroken(false), [currentPhoto, pendingPhoto]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setProfile(await authClient.getProfile());
    } catch (err) {
      // No profile row yet is not an error: show the empty photo state.
      if (err instanceof AuthError && err.status === 404) setProfile(null);
      else setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authReady && user) void load();
  }, [authReady, user, load]);

  const clearPendingPhoto = useCallback(() => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setPendingPhoto(null);
  }, []);

  // Revoke the preview object URL if the view unmounts mid-preview.
  useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    [],
  );

  const pickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset so picking the same file again still fires onChange.
    e.target.value = '';
    if (!file) return;
    const invalid = validateProfilePhotoFile(file);
    if (invalid) {
      setPhotoError(
        t(invalid === 'tooLarge' ? 'app.profile.photoErrorTooLarge' : 'app.profile.photoErrorType'),
      );
      return;
    }
    setPhotoError(null);
    setNotice(null);
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    const previewUrl = URL.createObjectURL(file);
    previewUrlRef.current = previewUrl;
    setPendingPhoto({ file, previewUrl });
  };

  const uploadPhoto = async () => {
    if (!pendingPhoto || photoBusy) return;
    setPhotoBusy('upload');
    setPhotoError(null);
    setNotice(null);
    try {
      setProfile(await authClient.uploadProfilePhoto(pendingPhoto.file));
      clearPendingPhoto();
      setNotice(t('app.profile.photoUploaded'));
    } catch {
      setPhotoError(t('app.profile.photoErrorFailed'));
    } finally {
      setPhotoBusy(null);
    }
  };

  const removePhoto = async () => {
    if (!currentPhoto || photoBusy) return;
    setPhotoBusy('remove');
    setPhotoError(null);
    setNotice(null);
    try {
      setProfile(await authClient.deleteProfilePhoto());
      setNotice(t('app.profile.photoRemoved'));
    } catch {
      setPhotoError(t('app.profile.photoRemoveFailed'));
    } finally {
      setPhotoBusy(null);
    }
  };

  const place = [profile?.city, profile?.countryCode].filter(Boolean).join(', ');

  return (
    <section className="container section page">
      <h1>👤 {t('web.profile.title')}</h1>
      <p className="lead">{t('web.profile.subtitle')}</p>

      {!authReady ? (
        <p className="muted" aria-busy="true">
          {t('web.common.loading')}
        </p>
      ) : !user ? (
        <LoggedOutView />
      ) : loading ? (
        <p className="muted" aria-busy="true">
          {t('web.common.loading')}
        </p>
      ) : loadError ? (
        <div className="glass-card wide-card">
          <p className="muted">{t('web.profile.loadFailed')}</p>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            ↻ {t('app.retry')}
          </button>
        </div>
      ) : (
        <>
          <div className="glass-card wide-card profile-card">
            <div className="profile-photo-wrap">
              {photoSrc && !broken ? (
                // Authenticated blob object URL or external photo: plain img.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="profile-photo"
                  src={photoSrc}
                  alt={displayName ?? t('app.profile.photo')}
                  onError={() => setBroken(true)}
                />
              ) : (
                <div className="profile-photo profile-photo-placeholder" aria-hidden="true">
                  {displayName ? [...displayName][0]?.toUpperCase() : '💘'}
                </div>
              )}
            </div>
            <div className="profile-summary">
              {displayName && <h2>{displayName}</h2>}
              {place && <p className="muted">📍 {place}</p>}
              {profile?.bio && <p className="muted">{profile.bio}</p>}
              {profile?.completion !== null && profile?.completion !== undefined && (
                <p className="muted small">
                  {t('app.profile.completion')}: <strong>{profile.completion}%</strong>
                </p>
              )}
              <h3>{t('app.profile.photo')}</h3>
              <p className="muted small">
                {pendingPhoto
                  ? t('app.profile.photoPreview')
                  : currentPhoto
                    ? t('app.profile.photoHint')
                    : `${t('app.profile.photoNone')} ${t('app.profile.photoHint')}`}
              </p>
              {photoError && (
                <p className="form-error" role="alert">
                  {photoError}
                </p>
              )}
              {notice && (
                <p className="form-success" role="status">
                  {notice}
                </p>
              )}
              <input
                ref={photoInputRef}
                type="file"
                accept={PROFILE_PHOTO_ACCEPT}
                hidden
                aria-label={t('app.profile.photoUpload')}
                onChange={pickPhoto}
              />
              <div className="cta-row profile-photo-actions">
                {pendingPhoto ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={photoBusy !== null}
                      onClick={() => void uploadPhoto()}
                    >
                      📸{' '}
                      {photoBusy === 'upload'
                        ? t('app.profile.photoUploading')
                        : t('app.profile.photoUpload')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={photoBusy !== null}
                      onClick={() => photoInputRef.current?.click()}
                    >
                      {t('app.profile.photoChange')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={photoBusy !== null}
                      onClick={clearPendingPhoto}
                    >
                      {t('app.common.cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={photoBusy !== null}
                      onClick={() => photoInputRef.current?.click()}
                    >
                      📸{' '}
                      {currentPhoto ? t('app.profile.photoChange') : t('app.profile.photoUpload')}
                    </button>
                    {currentPhoto && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        disabled={photoBusy !== null}
                        onClick={() => void removePhoto()}
                      >
                        {photoBusy === 'remove'
                          ? t('app.profile.photoRemoving')
                          : t('app.profile.photoRemove')}
                      </button>
                    )}
                  </>
                )}
              </div>
              <p className="muted small">
                {t('web.profile.editInApp')} <a href={MINI_APP_URL}>{t('web.common.openApp')}</a>
              </p>
            </div>
          </div>
          <VoiceIntroSection userId={user.id} />
        </>
      )}
    </section>
  );
}
