/**
 * URL layout for the single Render service:
 *   WEBAPP_URL (env) = service origin, e.g. https://loveverse-staging.onrender.com
 *   Website          = <origin>/            (Next.js static export)
 *   Mini App         = <origin>/app         (Telegram web_app / menu button)
 *   Bot webhook      = <origin>/telegram/webhook
 *
 * WEBAPP_URL may be configured as the bare origin or as origin + /app
 * (older deployments pointed it at the Mini App); both normalize to the
 * same URLs, so no env change is required when the website ships.
 */
export interface BotUrls {
  /** Service origin (no trailing slash, no /app suffix). */
  baseUrl: string;
  /** Mini App URL for the menu button and inline web_app keyboard. */
  miniAppUrl: string;
  /** Telegram webhook URL (never under /app). */
  webhookUrl: string;
}

/** Normalize WEBAPP_URL; returns undefined when unset/blank. */
export function normalizeBotUrls(webAppUrl?: string | null): BotUrls | undefined {
  const trimmed = webAppUrl?.trim();
  if (!trimmed) return undefined;
  let baseUrl = trimmed.replace(/\/+$/, '');
  if (baseUrl.endsWith('/app')) baseUrl = baseUrl.slice(0, -'/app'.length);
  baseUrl = baseUrl.replace(/\/+$/, '');
  if (!baseUrl) return undefined;
  return {
    baseUrl,
    miniAppUrl: `${baseUrl}/app`,
    webhookUrl: `${baseUrl}/telegram/webhook`,
  };
}
