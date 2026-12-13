/** Minimal Telegram Web Apps SDK typing + safe initialization. */
export interface TelegramWebApp {
  initData: string;
  initDataUnsafe?: { user?: { language_code?: string; first_name?: string } };
  colorScheme?: 'light' | 'dark';
  themeParams?: Record<string, string>;
  viewportHeight?: number;
  viewportStableHeight?: number;
  safeAreaInset?: { top: number; bottom: number; left: number; right: number };
  contentSafeAreaInset?: { top: number; bottom: number; left: number; right: number };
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
