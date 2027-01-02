'use strict';
/**
 * Vercel serverless entry (staging migration; Render Docker still runs
 * `node services/api/dist/main.js` unchanged).
 *
 * Lazily bootstraps the Nest app ONCE per cold start (cached promise),
 * then serves every request through its Express instance. Static
 * website (apps/web/out) and Mini App (apps/miniapp/dist) paths are
 * resolved inside dist/main.js relative to its own location, and
 * vercel.json includeFiles bundles them preserving the repo layout.
 *
 * Bot webhook/menu setup runs fire-and-forget from
 * BotService.onModuleInit during app.init() and is deliberately NOT
 * awaited here: it is 6+ sequential Telegram API calls and awaiting
 * it made every cold request (even static HTML) wait seconds.
 * The webhook is already registered; setup re-asserts in the
 * background while the instance is warm and on later cold starts,
 * and handleUpdate itself awaits bot.init() before processing.
 * Cold-start fix 2027-01-02 (was 8.68s, once 94s).
 */
const { createApp } = require('../services/api/dist/main');

let handlerPromise = null;

function ensureHandler() {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      const app = await createApp();
      await app.init();
      // Bot setup already kicked off fire-and-forget in
      // BotService.onModuleInit; never block the first response on it.
      return app.getHttpAdapter().getInstance();
    })();
    // Allow the next request to retry if bootstrap failed.
    handlerPromise.catch(() => {
      handlerPromise = null;
    });
  }
  return handlerPromise;
}

module.exports = async (req, res) => {
  let handler;
  try {
    handler = await ensureHandler();
  } catch (err) {
    console.error('loveverse bootstrap failed', err && err.message);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'server init failed' }));
    }
    return;
  }
  return handler(req, res);
};
