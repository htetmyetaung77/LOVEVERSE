# bot

Telegram Bot (grammY) — implemented as a module inside the NestJS API
(`services/api/src/bot/`) for the modular monolith: one process, shared
Prisma/Auth, existing bot reused (BOT_TOKEN env-only).

- Commands: /start, /help, /profile
- BOT_MODE=webhook (default with token; POST /telegram/webhook, secret
  header validated) | polling (dev) | off
- Set webhook: setWebhook(url=https://<api>/telegram/webhook,
  secret_token=<TELEGRAM_WEBHOOK_SECRET>) and WEBAPP_URL to the Mini App.
