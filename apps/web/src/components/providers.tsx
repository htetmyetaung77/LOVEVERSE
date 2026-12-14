'use client';

import { t as translate } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { authClient, type AuthUser, type RegisterInput } from '../lib/auth';
import { AnnouncementBanner } from './announcement';

export const TELEGRAM_URL = 'https://t.me/loveverse_app_bot';
export const MINI_APP_URL = '/app/';

const LOCALE_KEY = 'loveverse.locale';

interface SiteContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string) => string;
  user: AuthUser | null;
  authReady: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (input: RegisterInput) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const SiteContext = createContext<SiteContextValue | null>(null);

export function useSite(): SiteContextValue {
  const ctx = useContext(SiteContext);
  if (!ctx) throw new Error('useSite must be used inside <SiteShell>');
  return ctx;
}

const NAV = [
  { href: '/', key: 'web.nav.home' },
  { href: '/about/', key: 'web.nav.about' },
  { href: '/features/', key: 'web.nav.features' },
  { href: '/daily-picks/', key: 'dailyPicks.nav' },
  { href: '/quiz/', key: 'quiz.nav' },
  { href: '/profile/', key: 'web.nav.profile' },
  { href: '/safety/', key: 'web.nav.safety' },
  { href: '/faq/', key: 'web.nav.faq' },
  { href: '/contact/', key: 'web.nav.contact' },
] as const;

function Header() {
  const { locale, setLocale, t, user, authReady, logout } = useSite();
  const pathname = usePathname();
  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link href="/" className="brand" aria-label="LOVEVERSE">
          <span className="brand-heart" aria-hidden="true">
            ♥
          </span>
          LOVEVERSE
        </Link>
        <nav className="main-nav" aria-label="LOVEVERSE">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={pathname === item.href ? 'page' : undefined}
              className={pathname === item.href ? 'nav-link active' : 'nav-link'}
            >
              {t(item.key)}
            </Link>
          ))}
        </nav>
        <div className="header-actions">
          <div className="lang-toggle" role="group" aria-label={t('web.common.language')}>
            <button
              type="button"
              aria-pressed={locale === 'my'}
              className={locale === 'my' ? 'active' : undefined}
              onClick={() => setLocale('my')}
            >
              မြန်မာ
            </button>
            <button
              type="button"
              aria-pressed={locale === 'en'}
              className={locale === 'en' ? 'active' : undefined}
              onClick={() => setLocale('en')}
            >
              EN
            </button>
          </div>
          {authReady && user ? (
            <>
              <a className="btn btn-primary btn-small" href={MINI_APP_URL}>
                {t('web.common.openApp')}
              </a>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => void logout()}
              >
                {t('web.common.logout')}
              </button>
            </>
          ) : (
            <>
              <Link className="btn btn-ghost btn-small" href="/login/">
                {t('web.nav.login')}
              </Link>
              <Link className="btn btn-primary btn-small" href="/register/">
                {t('web.nav.register')}
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function Footer() {
  const { t } = useSite();
  return (
    <footer className="site-footer">
      <div className="container footer-grid">
        <div>
          <p className="brand">
            <span className="brand-heart" aria-hidden="true">
              ♥
            </span>
            LOVEVERSE
          </p>
          <p className="muted">{t('web.footer.tagline')}</p>
          <p className="age-badge">{t('web.footer.age')}</p>
        </div>
        <nav className="footer-nav" aria-label="LOVEVERSE">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href}>
              {t(item.key)}
            </Link>
          ))}
          <Link href="/login/">{t('web.nav.login')}</Link>
          <Link href="/register/">{t('web.nav.register')}</Link>
        </nav>
        <div className="footer-cta">
          <a className="btn btn-primary" href={MINI_APP_URL}>
            {t('web.common.openApp')}
          </a>
          <a className="btn btn-ghost" href={TELEGRAM_URL} target="_blank" rel="noreferrer">
            {t('web.common.telegram')}
          </a>
          <p className="muted small">{t('web.common.freeBeta')}</p>
        </div>
      </div>
      <div className="container footer-bottom">
        <span>
          © {new Date().getFullYear()} {t('web.footer.rights')}
        </span>
        <span>18+</span>
      </div>
    </footer>
  );
}

export function SiteShell({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('my');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    const saved = window.localStorage.getItem(LOCALE_KEY);
    if (saved === 'my' || saved === 'en') setLocaleState(saved);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    let cancelled = false;
    void authClient.restore().then((restored) => {
      if (cancelled) return;
      setUser(restored);
      setAuthReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    window.localStorage.setItem(LOCALE_KEY, next);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const loggedIn = await authClient.login(email, password);
    setUser(loggedIn);
    setAuthReady(true);
    return loggedIn;
  }, []);

  const register = useCallback(async (input: RegisterInput) => {
    const registered = await authClient.register(input);
    setUser(registered);
    setAuthReady(true);
    return registered;
  }, []);

  const logout = useCallback(async () => {
    await authClient.logout();
    setUser(null);
  }, []);

  const value = useMemo<SiteContextValue>(
    () => ({
      locale,
      setLocale,
      t: (key: string) => translate(locale, key),
      user,
      authReady,
      login,
      register,
      logout,
    }),
    [locale, setLocale, user, authReady, login, register, logout],
  );

  return (
    <SiteContext.Provider value={value}>
      <Header />
      <AnnouncementBanner locale={locale} dismissLabel={value.t('web.announcement.dismiss')} />
      <main>{children}</main>
      <Footer />
    </SiteContext.Provider>
  );
}
