'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  AuthError,
  FEEDBACK_CATEGORIES,
  authClient,
  validateFeedback,
  validateLogin,
  validateRegister,
  type FeedbackCategory,
  type ValidationCode,
} from '../lib/auth';
import { MINI_APP_URL, TELEGRAM_URL, useSite } from './providers';

function errorKey(error: unknown): string {
  if (error instanceof AuthError) {
    switch (error.code) {
      case 'invalidCredentials':
        return 'web.auth.error.invalidCredentials';
      case 'emailTaken':
        return 'web.auth.error.emailTaken';
      case 'underage':
        return 'web.auth.error.underage';
      case 'betaFull':
        return 'web.auth.error.betaFull';
      case 'inviteOnly':
        return 'web.auth.error.inviteOnly';
      case 'registrationClosed':
        return 'web.auth.error.registrationClosed';
      case 'disposableEmail':
        return 'web.auth.error.disposableEmail';
      case 'tooMany':
        return 'web.auth.error.tooMany';
      case 'feedbackLimit':
        return 'web.contact.rateLimited';
      case 'network':
        return 'web.auth.error.network';
      default:
        return 'web.auth.error.generic';
    }
  }
  return 'web.auth.error.generic';
}

function validationKey(code: ValidationCode): string {
  return code === 'underage' ? 'web.auth.error.underage' : `web.auth.validation.${code}`;
}

function LoggedInCard() {
  const { t, user, logout } = useSite();
  return (
    <div className="glass-card form-card">
      <h1>{t('web.auth.loggedInTitle')}</h1>
      {user?.email ? (
        <p className="muted">{t('web.common.loggedInAs').replace('{email}', user.email)}</p>
      ) : null}
      <p className="muted">{t('web.auth.loggedInBody')}</p>
      <div className="cta-row">
        <a className="btn btn-primary" href={MINI_APP_URL}>
          {t('web.common.openApp')}
        </a>
        <a className="btn btn-ghost" href={TELEGRAM_URL} target="_blank" rel="noreferrer">
          {t('web.common.telegram')}
        </a>
        <button type="button" className="btn btn-ghost" onClick={() => void logout()}>
          {t('web.common.logout')}
        </button>
      </div>
    </div>
  );
}

export function LoginView() {
  const { t, user, authReady, login } = useSite();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!authReady) {
    return (
      <section className="container section page narrow">
        <p className="muted" role="status">
          {t('web.common.loading')}
        </p>
      </section>
    );
  }
  if (user) {
    return (
      <section className="container section page narrow">
        <LoggedInCard />
      </section>
    );
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const errors = validateLogin(email, password);
    if (errors.length > 0) {
      setError(validationKey(errors[0]));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="container section page narrow">
      <div className="glass-card form-card">
        <h1>{t('web.login.title')}</h1>
        <p className="muted">{t('web.login.subtitle')}</p>
        <form onSubmit={onSubmit} noValidate>
          <label className="field">
            <span>{t('web.auth.email')}</span>
            <input
              type="email"
              autoComplete="email"
              placeholder={t('web.auth.emailPh')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>{t('web.auth.password')}</span>
            <input
              type="password"
              autoComplete="current-password"
              placeholder={t('web.auth.passwordPh')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          {error ? (
            <p className="form-error" role="alert">
              {t(error)}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? t('web.auth.submitting') : t('web.login.submit')}
          </button>
        </form>
        <p className="muted small">{t('web.common.sameAccount')}</p>
        <p className="muted">
          {t('web.login.noAccount')} <Link href="/register/">{t('web.login.registerLink')}</Link>
        </p>
        <p className="age-notice" role="note">
          {t('web.common.ageNotice')}
        </p>
      </div>
    </section>
  );
}

export function RegisterView() {
  const { t, user, authReady, register } = useSite();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!authReady) {
    return (
      <section className="container section page narrow">
        <p className="muted" role="status">
          {t('web.common.loading')}
        </p>
      </section>
    );
  }
  if (user) {
    return (
      <section className="container section page narrow">
        <LoggedInCard />
      </section>
    );
  }

  const maxDob = (() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 18);
    return d.toISOString().slice(0, 10);
  })();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const input = { email, password, dateOfBirth, displayName };
    const errors = validateRegister(input);
    if (errors.length > 0) {
      setError(validationKey(errors[0]));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await register(input);
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="container section page narrow">
      <div className="glass-card form-card">
        <h1>{t('web.register.title')}</h1>
        <p className="muted">{t('web.register.subtitle')}</p>
        <p className="age-notice" role="note">
          {t('web.common.ageNotice')}
        </p>
        <form onSubmit={onSubmit} noValidate>
          <label className="field">
            <span>{t('web.auth.displayName')}</span>
            <input
              type="text"
              autoComplete="nickname"
              maxLength={80}
              placeholder={t('web.auth.displayNamePh')}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </label>
          <label className="field">
            <span>{t('web.auth.email')}</span>
            <input
              type="email"
              autoComplete="email"
              placeholder={t('web.auth.emailPh')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>{t('web.auth.password')}</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              placeholder={t('web.auth.passwordPh')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <small className="muted">{t('web.auth.passwordHint')}</small>
          </label>
          <label className="field">
            <span>{t('web.auth.dob')}</span>
            <input
              type="date"
              autoComplete="bday"
              max={maxDob}
              value={dateOfBirth}
              onChange={(e) => setDateOfBirth(e.target.value)}
              required
            />
            <small className="muted">{t('web.auth.dobHint')}</small>
          </label>
          {error ? (
            <p className="form-error" role="alert">
              {t(error)}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? t('web.auth.submitting') : t('web.register.submit')}
          </button>
        </form>
        <p className="muted small">{t('web.common.sameAccount')}</p>
        <p className="muted small">{t('web.common.freeBeta')}</p>
        <p className="muted">
          {t('web.register.haveAccount')} <Link href="/login/">{t('web.register.loginLink')}</Link>
        </p>
      </div>
    </section>
  );
}

export function ContactView() {
  const { t, user, authReady } = useSite();
  const [category, setCategory] = useState<FeedbackCategory>('general');
  const [rating, setRating] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const invalid = validateFeedback(message);
    if (invalid) {
      setError(invalid === 'required' ? 'web.contact.required' : 'web.contact.tooLong');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authClient.submitFeedback({
        category,
        message,
        ...(rating ? { rating: Number(rating) } : {}),
      });
      setSent(true);
      setMessage('');
      setRating('');
    } catch (err) {
      setError(errorKey(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="container section page narrow">
      <div className="glass-card form-card">
        <h1>{t('web.contact.title')}</h1>
        <p className="muted">{t('web.contact.intro')}</p>
        {!authReady ? (
          <p className="muted" role="status">
            {t('web.common.loading')}
          </p>
        ) : !user ? (
          <>
            <p className="muted">{t('web.contact.loginPrompt')}</p>
            <div className="cta-row">
              <Link className="btn btn-primary" href="/login/">
                {t('web.nav.login')}
              </Link>
              <Link className="btn btn-ghost" href="/register/">
                {t('web.nav.register')}
              </Link>
              <a className="btn btn-ghost" href={TELEGRAM_URL} target="_blank" rel="noreferrer">
                {t('web.common.telegram')}
              </a>
            </div>
          </>
        ) : sent ? (
          <>
            <p className="form-success" role="status">
              {t('web.contact.success')}
            </p>
            <button type="button" className="btn btn-ghost" onClick={() => setSent(false)}>
              {t('web.contact.sendAnother')}
            </button>
          </>
        ) : (
          <form onSubmit={onSubmit} noValidate>
            <label className="field">
              <span>{t('web.contact.category')}</span>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as FeedbackCategory)}
              >
                {FEEDBACK_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {t(`web.contact.cat.${cat}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('web.contact.rating')}</span>
              <select value={rating} onChange={(e) => setRating(e.target.value)}>
                <option value="">{t('web.contact.ratingNone')}</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {'★'.repeat(n)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{t('web.contact.message')}</span>
              <textarea
                rows={6}
                maxLength={1000}
                placeholder={t('web.contact.messagePh')}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                required
              />
              <small className="muted">{message.length} / 1000</small>
            </label>
            {error ? (
              <p className="form-error" role="alert">
                {t(error)}
              </p>
            ) : null}
            <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
              {busy ? t('web.contact.sending') : t('web.contact.submit')}
            </button>
            <p className="muted small">{t('web.contact.antiSpam')}</p>
          </form>
        )}
      </div>
    </section>
  );
}
