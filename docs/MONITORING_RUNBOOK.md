# LOVEVERSE Monitoring Runbook (Beta)

One Render free web service (website `/`, Mini App `/app`, API + Telegram
bot webhook, same origin) + Neon Postgres free (Singapore). Everything
below is sized for free tiers and one operator — no paid APM required.

## 1. Signals, in priority order

| Signal       | Where                                                                     | Healthy looks like                                                                                                                   |
| ------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| API health   | `GET https://<service>.onrender.com/health`                               | `{"status":"ok",...}` with a fresh timestamp                                                                                         |
| Admin health | Mini App → Profile → Beta dashboard → System health (`GET /admin/health`) | "Healthy", database/bot checks ok, uptime growing                                                                                    |
| Beta metrics | Same dashboard (`GET /growth/admin/beta-stats`)                           | Registrations today/week, DAU/WAU, swipes/likes, matches, messages moving; profile completion and invite conversion stable or rising |
| Safety queue | Dashboard: open reports; latest feedback                                  | Reports reviewed same day; no growing backlog                                                                                        |
| Service logs | Render dashboard → service → Logs                                         | No repeating stack traces, DB connection errors, or webhook failures                                                                 |
| Database     | Neon console: storage, compute usage, connections                         | Well under free-tier limits; no connection storms                                                                                    |
| Bot          | Send `/start` and `/profile` in Telegram                                  | Replies within seconds (allow ~30–50s after a cold start)                                                                            |
| Keep-alive   | The 10-minute ping job                                                    | Still enabled — it hides most Render free cold starts                                                                                |

Note: admin dashboard tiles for registrations/swipes/likes/matches/
messages, beta settings, and health only appear once the corresponding
backend endpoints are deployed; the UI hides absent metrics and shows a
"not available yet" note for settings/health instead of failing.

## 2. Cadence

- **Daily (~5 min, launch weeks):** `/health`, dashboard numbers
  (registrations, DAU, open reports, new feedback), skim Render logs for
  new errors, check Neon usage. Triage feedback and reports.
- **Weekly:** trend review (WAU, completion %, invite conversion,
  matches/messages per active user), `pg_dump` backup (see
  BACKUP_RECOVERY.md), check Render/Neon free-tier usage against limits,
  review whether the `maxUsers` cap should move.
- **After every deploy:** `/health`, bot `/start`, Mini App open +
  Discover load, website home + login page, dashboard loads. Confirm the
  deploy log ran `prisma migrate deploy` cleanly.

## 3. What the numbers mean (beta interpretation)

- **Registrations vs cap:** approaching `maxUsers` is a decision point,
  not an emergency — new users get a friendly bilingual "beta is full"
  message. Raise the cap in steps; watch health and report volume after
  each raise.
- **Invite-only on:** registrations should mostly arrive via invite
  links; invite conversion (registrations per click) shows whether
  sharing copy works. A conversion near zero usually means the link or
  share flow is broken, not that users don't care.
- **Empty Discover complaints:** expected in a small beta. The empty
  state now guides users to invite friends, complete their profile, and
  broaden preferences. If matches/messages stay flat while registrations
  grow, check profile completion % — incomplete profiles don't show up.
- **DAU/WAU drop with registrations steady:** check cold starts (Render
  sleep), bot webhook errors in logs, and recent deploys before assuming
  a product problem.
- **Feedback rating / themes:** the dashboard average rating is a smoke
  signal only at beta scale; read the actual messages.

## 4. Incident triage

### Site / Mini App won't load

1. `GET /health`. If it times out once, retry — Render free cold start.
2. Render dashboard: service status, latest deploy state, logs for crash
   loops (missing env var, migration failure, port issues).
3. If the last deploy broke it: roll back to the previous deploy
   (Render → Deploys → Rollback). Migrations are forward-only — a
   rollback of code does not undo schema changes.
4. If Render itself is down, post an honest status note to the channel;
   there is no second region on the free plan.

### Bot doesn't reply

1. `/health` first (bot webhook lives in the same service).
2. Logs: look for webhook errors, Telegram API errors, token problems.
   Never paste the bot token into chat/logs/tickets while debugging.
3. On startup the API re-runs `setWebhook` (with secret), menu button,
   and commands — a restart/redeploy usually re-registers them; confirm
   the "bot webhook + menu button + commands configured" log line.
4. Verify `WEBAPP_URL` still matches the real service origin.

### Login / registration failures

1. Distinguish beta gating from breakage: "beta is full" / "invite-only"
   messages mean settings are doing their job — check beta settings in
   the dashboard before debugging auth.
2. Telegram login failing for everyone: check logs for initData
   verification errors (clock skew, wrong bot token) and webhook secret
   mismatches.
3. Email login failing: SMTP is optional — if SMTP env is blank, email
   verification/reset mail simply doesn't send; Telegram login is the
   fallback path. Google login likewise only exists if
   `GOOGLE_CLIENT_ID` is set.
4. Rate limits (429) on auth/feedback are by design; a spike of them may
   mean abuse — check report/feedback queues.

### Database errors / Neon limits

1. Neon console: is the project awake, under storage/compute limits,
   connections healthy? Free compute suspends when idle; first query
   after idle is slow, not broken.
2. Logs: Prisma connection errors usually mean `DATABASE_URL` problems
   (rotated password, wrong pooler host) — fix in Render env only.
3. If data is damaged or a migration went wrong: stop writes (pause
   registrations via beta settings), then follow BACKUP_RECOVERY.md.
   Neon free has no PITR/long retention to fall back on.

### Spam, scams, or safety reports spike

1. Review open reports in the dashboard; block/ban offenders via admin
   tooling. Never expose reporter identities.
2. If it's a wave: turn `inviteOnly` on and/or lower `maxUsers` to the
   current total to stop new signups while cleaning up.
3. Post a short safety reminder (never share passwords/codes/money;
   LOVEVERSE never asks for payment during beta).

## 5. Hygiene rules

- Secrets (`DATABASE_URL`, `JWT_SECRET`, `BOT_TOKEN`,
  `TELEGRAM_WEBHOOK_SECRET`, SMTP/Google credentials) live only in
  Render env / Neon console. Never in chat, git, logs, or screenshots.
  When sharing logs, redact connection strings first.
- Payments are disabled in beta — any "payment" complaint or request is
  a scam signal; respond with the safety note.
- Label status honestly in user-facing updates: what is down, what still
  works, and when the next update comes. Don't invent ETAs.
- Keep a simple incident log (date, symptom, cause, fix) in the project
  notes; it is the cheapest monitoring upgrade there is.
