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
 * Bot webhook/menu setup already runs fire-and-forget from
 * BotService.onModuleInit during app.init(); here we additionally
 * await it once per cold start with a bounded wait so the function
 * is not frozen before setWebhook lands on the new Vercel URL
 * (WEBAPP_URL env). Failures are non-fatal and retried next cold start.
 */
const { createApp } = require('../services/api/dist/main');
const { BotService } = require('../services/api/dist/bot/bot.service');

let handlerPromise = null;

function ensureHandler() {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      const app = await createApp();
      await app.init();
      try {
        const bot = app.get(BotService, { strict: false });
        if (bot && bot.isConfigured && bot.mode === 'webhook') {
          await Promise.race([
            bot
              .ensureInitialized()
              .then(() => bot.configureWebhook())
              .catch(() => {}),
            new Promise((resolve) => {
              const t = setTimeout(resolve, 10000);
              if (t.unref) t.unref();
            }),
          ]);
        }
      } catch {
        // Bot setup must never block serving HTTP.
      }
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
