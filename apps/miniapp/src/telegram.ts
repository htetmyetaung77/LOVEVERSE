/** Minimal Telegram Web Apps SDK typing + safe initialization. */
export interface TelegramWebApp {
  initData: string;
  initDataUnsafe?: { user?: { language_code?: string; first_name?: string }; start_param?: string };
  colorScheme?: 'light' | 'dark';
  themeParams?: Record<string, string>;
  viewportHeight?: number;
  viewportStableHeight?: number;
  safeAreaInset?: { top: number; bottom: number; left: number; right: number };
  contentSafeAreaInset?: { top: number; bottom: number; left: number; right: number };
  openTelegramLink?(url: string): void;
  ready(): void;
  expand(): void;
  onEvent(event: string, handler: () => void): void;
  offEvent(event: string, handler: () => void): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

export function getWebApp(win: Window = window): TelegramWebApp | null {
  return win.Telegram?.WebApp ?? null;
}

/**
 * Initialize the Mini App: ready + expand, apply safe-area CSS vars.
 * Returns initData (to be verified server-side; never trusted here).
 */
export function initTelegram(win: Window = window): {
  webApp: TelegramWebApp | null;
  initData: string;
} {
  const webApp = getWebApp(win);
  if (!webApp) return { webApp: null, initData: '' };
  try {
    webApp.ready();
    webApp.expand();
  } catch {
    /* older clients */
  }
  const applyInsets = () => {
    const root = win.document.documentElement;
    const safe = webApp.contentSafeAreaInset ?? webApp.safeAreaInset;
    root.style.setProperty('--safe-top', `${safe?.top ?? 0}px`);
    root.style.setProperty('--safe-bottom', `${safe?.bottom ?? 0}px`);
    root.style.setProperty('--safe-left', `${safe?.left ?? 0}px`);
    root.style.setProperty('--safe-right', `${safe?.right ?? 0}px`);
    if (webApp.viewportStableHeight) {
      root.style.setProperty('--tg-viewport-height', `${webApp.viewportStableHeight}px`);
    }
  };
  applyInsets();
  webApp.onEvent('viewportChanged', applyInsets);
  webApp.onEvent('safeAreaChanged', applyInsets);
  return { webApp, initData: webApp.initData ?? '' };
}

export function telegramLanguage(webApp: TelegramWebApp | null): 'my' | 'en' | null {
  const code = webApp?.initDataUnsafe?.user?.language_code;
  if (!code) return null;
  return code.startsWith('my') ? 'my' : 'en';
}

/** Raw `startapp` payload Telegram passed when the Mini App was opened. */
export function telegramStartParam(webApp: TelegramWebApp | null): string | null {
  const param = webApp?.initDataUnsafe?.start_param;
  return typeof param === 'string' && param.trim() ? param.trim() : null;
}

/**
 * Extract a referral code (`ref_CODE`) from a start_param. Returns the
 * full `ref_CODE` form the API accepts, or null for anything else so
 * unrelated start params are never sent as referral codes.
 */
export function referralCodeFromStartParam(param: string | null): string | null {
  if (!param) return null;
  return /^ref_[A-Za-z0-9_-]{1,60}$/.test(param) ? param : null;
}

/** Open a t.me link inside Telegram when possible; false = caller falls back. */
export function openTelegramLink(url: string, win: Window = window): boolean {
  const webApp = getWebApp(win);
  if (!webApp?.openTelegramLink) return false;
  try {
    webApp.openTelegramLink(url);
    return true;
  } catch {
    return false;
  }
}
