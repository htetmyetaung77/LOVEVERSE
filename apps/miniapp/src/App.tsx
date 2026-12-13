import { useCallback, useEffect, useState } from 'react';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import { ApiClient, ApiError, apiBaseUrl, type SessionUser } from './api';
import { initTelegram, telegramLanguage } from './telegram';

type View = 'home' | 'discover' | 'profile' | 'settings';
type Phase = 'loading' | 'dob' | 'ready' | 'error' | 'no-telegram';

const api = new ApiClient(apiBaseUrl());

function initialLocale(): Locale {
  const saved = localStorage.getItem('loveverse.locale');
  if (saved === 'my' || saved === 'en') return saved;
  return 'my';
}

export default function App() {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [phase, setPhase] = useState<Phase>('loading');
  const [view, setView] = useState<View>('home');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [errorKey, setErrorKey] = useState('app.error.generic');
  const [dob, setDob] = useState('');
  const [initData, setInitData] = useState('');

  const signIn = useCallback(async (data: string, dateOfBirth?: string) => {
    setPhase('loading');
    try {
      const me = await api.telegramLogin(data, dateOfBirth);
      setUser(me);
      setPhase('ready');
    } catch (err) {
      if (err instanceof ApiError && err.status === 400 && /dateOfBirth|18/.test(err.message)) {
        setPhase('dob');
        return;
      }
      setErrorKey(
        err instanceof ApiError && err.status === 0
          ? 'app.error.network'
          : err instanceof ApiError && err.status === 401
            ? 'app.error.sessionExpired'
            : 'app.error.generic',
      );
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    const { webApp, initData: data } = initTelegram();
    const tgLocale = telegramLanguage(webApp);
    if (tgLocale && !localStorage.getItem('loveverse.locale')) setLocale(tgLocale);
    setInitData(data);
    if (!data) {
      setPhase('no-telegram');
      return;
    }
    void signIn(data);
  }, [signIn]);

  const switchLocale = (next: Locale) => {
    setLocale(next);
    localStorage.setItem('loveverse.locale', next);
  };

  if (phase === 'loading') {
    return (
      <main className="screen center">
        <div className="logo">💘</div>
        <h1>{t(locale, 'app.title')}</h1>
        <p className="muted">{t(locale, 'app.signingIn')}</p>
        <div className="spinner" aria-label={t(locale, 'app.loading')} />
      </main>
    );
  }

  if (phase === 'no-telegram' || phase === 'error') {
    return (
      <main className="screen center">
        <div className="logo">💘</div>
        <h1>{t(locale, 'app.title')}</h1>
        <p className="muted">
          {phase === 'no-telegram' ? t(locale, 'app.openInTelegram') : t(locale, errorKey)}
        </p>
        {phase === 'error' && (
          <button className="primary" onClick={() => void signIn(initData)}>
            {t(locale, 'app.retry')}
          </button>
        )}
      </main>
    );
  }

  if (phase === 'dob') {
    return (
      <main className="screen center">
        <div className="logo">🔞</div>
        <h1>{t(locale, 'app.dob.title')}</h1>
        <label className="field">
          {t(locale, 'app.dob.label')}
          <input type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
        </label>
        <button
          className="primary"
          disabled={!dob}
          onClick={() => void signIn(initData, new Date(dob).toISOString())}
        >
          {t(locale, 'app.dob.submit')}
        </button>
      </main>
    );
  }

  const nav: { key: View; icon: string }[] = [
    { key: 'home', icon: '🏠' },
    { key: 'discover', icon: '🔥' },
    { key: 'profile', icon: '👤' },
    { key: 'settings', icon: '⚙️' },
  ];

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">💘 {t(locale, 'app.title')}</span>
        <span className="muted">{t(locale, 'app.tagline')}</span>
      </header>

      <main className="content">
        {view === 'home' && (
          <section className="card hero">
            <h2>{t(locale, 'app.home.welcome')} 👋</h2>
            <p>{t(locale, 'app.home.comingSoon')}</p>
          </section>
        )}
        {view === 'discover' && (
          <section className="card center">
            <div className="logo">🔥</div>
            <p>{t(locale, 'app.discover.comingSoon')}</p>
          </section>
        )}
        {view === 'profile' && (
          <section className="card">
            <h2>{t(locale, 'app.nav.profile')}</h2>
            <p>
              {t(locale, 'app.profile.role')}: <strong>{user?.role ?? 'USER'}</strong>
            </p>
            <button
              className="ghost"
              onClick={() => {
                void api.logout().then(() => setPhase('no-telegram'));
              }}
            >
              {t(locale, 'app.profile.signOut')}
            </button>
          </section>
        )}
        {view === 'settings' && (
          <section className="card">
            <h2>{t(locale, 'app.nav.settings')}</h2>
            <p>{t(locale, 'app.settings.language')}</p>
            <div className="row">
              <button
                className={locale === 'my' ? 'primary' : 'ghost'}
                onClick={() => switchLocale('my')}
              >
                မြန်မာ
              </button>
              <button
                className={locale === 'en' ? 'primary' : 'ghost'}
                onClick={() => switchLocale('en')}
              >
                English
              </button>
            </div>
          </section>
        )}
      </main>

      <nav className="bottomnav">
        {nav.map((item) => (
          <button
            key={item.key}
            className={view === item.key ? 'active' : ''}
            onClick={() => setView(item.key)}
          >
            <span>{item.icon}</span>
            {t(locale, `app.nav.${item.key}`)}
          </button>
        ))}
      </nav>
    </div>
  );
}
