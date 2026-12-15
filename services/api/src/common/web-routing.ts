/**
 * Single-service routing decision: is this request for the Nest API
 * (shield it from static mounts) or for a website static page?
 *
 * Three website pages share their first segment with API controllers:
 *   page /daily-picks/  vs API GET /daily-picks, POST /daily-picks/:id/action
 *   page /profile/      vs API /profile/me, /profile/photo, ...
 *   page /quiz/         vs API /quiz/questions, /quiz/me, ...
 * Website links use the trailing-slash form and API clients never do,
 * so the exact trailing-slash page (plus its Next.js RSC payload files)
 * is static, while everything else under those prefixes stays API.
 * A browser navigation to the slash-less form (Accept: text/html, no
 * Authorization) also gets the page; API fetches keep hitting the API.
 */
export const API_PATH =
  /^\/(health|auth|telegram|docs|profile|discover|swipes|matches|conversations|blocks|reports|daily-picks|stories|quiz|admin|growth|announcements|maintenance)(\/|$)/;

const SHARED_PAGE = /^\/(daily-picks|profile|quiz)(\/)?$/;
const SHARED_PAGE_ASSET =
  /^\/(daily-picks|profile|quiz)\/(index\.html|index\.txt|__next\.[^/]+\.txt)$/;

export function isApiRequest(
  method: string,
  path: string,
  accept?: string,
  hasAuthorization?: boolean,
): boolean {
  if (method === 'GET' || method === 'HEAD') {
    if (SHARED_PAGE_ASSET.test(path)) return false;
    const page = SHARED_PAGE.exec(path);
    if (page) {
      if (page[2] === '/') return false;
      if (!hasAuthorization && accept?.includes('text/html')) return false;
    }
  }
  return API_PATH.test(path);
}
