# LOVEVERSE Staging Deployment Runbook

Single Render free web service (Singapore, Docker): NestJS API + grammY bot
webhook + Mini App static build, one origin. DB: external Neon Postgres
(free, Singapore) so data survives restarts. NOT production.

## Prerequisites (user approval / accounts)
1. Permission to commit + push this repo to GitHub (Render deploys from Git).
2. Render account connected to that GitHub repo (Blueprint from `render.yaml`).
3. Neon project `loveverse-staging` (AWS ap-southeast-1) — pooled
   connection string copied into Render env only.
4. Existing bot token + a webhook secret entered **in Render env only —
   never in chat, git, or logs**. JWT secret: long random value, Render only.

## Steps
1. Commit + push (after approval).
2. Neon: create project, copy pooled `DATABASE_URL` (sslmode=require).
3. Render: New → Blueprint → select repo (`render.yaml` auto-detected).
   Fill sync:false env vars: `DATABASE_URL`, `JWT_SECRET`, `BOT_TOKEN`
   (existing bot), `TELEGRAM_WEBHOOK_SECRET` (invented random string),
   `GOOGLE_CLIENT_ID` (optional; blank = Google login disabled),
   `WEBAPP_URL` (leave blank on first deploy if URL unknown).
4. Deploy. Container runs `prisma migrate deploy` then starts the API.
   Verify `GET https://<service>.onrender.com/health` → `{"status":"ok",...}`.
5. Set `WEBAPP_URL=https://<service>.onrender.com` in Render, redeploy.
   On startup the API auto-runs `setWebhook` (secret), `setChatMenuButton`
   (Mini App), and `setMyCommands` (/start /help /profile) — no BotFather
   step needed. Check logs for "bot webhook + menu button + commands
   configured" (no secrets are logged).
6. Live test in Telegram: /start, /help, /profile; open Mini App from menu
   button; Myanmar/English switch; 18+ DOB gate on new account; session
   persists; invalid/expired auth shows error + retry.
7. Rollback: Render → Deploys → rollback previous deploy. DB migrations are
   forward-only; never run destructive resets against staging/prod data.

## Notes / limits
- Render free tier sleeps when idle: first request/webhook may take ~30–50s.
- `PRISMA_ENGINES_MIRROR` preset works around Prisma CDN ECONNRESET.
- CORS: same-origin Mini App needs none; `CORS_ORIGINS` only for split hosting.
- Swagger at `/docs` is exposed on staging; consider disabling in production.
