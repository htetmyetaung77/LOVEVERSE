# LOVEVERSE Rollback Guide (Beta)

One Render free web service (website `/`, Mini App `/app`, API + Telegram
bot webhook, same origin) + Neon Postgres free (Singapore). Read this
before a risky deploy, not during one. Companion docs:
[MONITORING_RUNBOOK.md](MONITORING_RUNBOOK.md) (triage),
[BACKUP_RECOVERY.md](BACKUP_RECOVERY.md) (database restore).

## 1. First: stop the bleeding without rolling back

Most beta incidents do not need a rollback:

- **Bad registrations / abuse wave:** Mini App → Profile → Beta
  dashboard → beta settings: turn `registrationOpen` off (new
  email/Telegram/Google sign-ups get `403 REGISTRATION_CLOSED`;
  existing users keep signing in), or turn `inviteOnly` on, or lower
  `maxUsers` to the current total. This is instant, no deploy.
- **Bad announcement:** unpublish or delete it in the dashboard
  (`PUT/DELETE /admin/announcements/:id`); the public banner clears
  immediately.
- **One bad actor:** ban via admin tooling (audited in
  `GET /admin/audit-logs`).

Only roll back when the deployed code itself is broken (crash loop,
every request 500s, login broken for existing users, bot webhook dead).

## 2. Render rollback (code)

1. Render dashboard → the LOVEVERSE service → **Deploys**.
2. Find the last known-good deploy → **Rollback** (or redeploy that
   commit). Render rebuilds/restarts that version; on the free plan
   expect a cold start afterwards (~30–50s first request).
3. Verify: `GET /health`, bot `/start` + `/profile`, Mini App open +
   Discover, website home + login, admin dashboard loads
   (`GET /admin/health`, `GET /growth/admin/beta-stats`).
4. Note the incident (date, symptom, cause, fix) in the project notes,
   and check `GET /admin/rate-limits` / audit logs if abuse was
   involved.

Caveats:

- Rollback changes **code and env as of that deploy only**. It does
  not undo database writes, sent messages, bans, beta-setting changes,
  or announcements made since.
- Env vars edited in the Render dashboard after that deploy are not
  part of the deploy snapshot in the way you might expect — after a
  rollback, re-check `DATABASE_URL`, `JWT_SECRET`, `BOT_TOKEN`,
  `TELEGRAM_WEBHOOK_SECRET`, `ADMIN_TELEGRAM_IDS`, `WEBAPP_URL`
  (names only; values live in Render env, never in chat/git/logs).
- The bot re-registers its webhook/menu/commands on startup, so a
  rollback restart usually fixes webhook drift by itself; confirm the
  "bot webhook + menu button + commands configured" log line.

## 3. Migration safety (why rollback usually still works)

- Migrations are **forward-only**: `prisma migrate deploy` runs at
  deploy time and there is no automatic down-migration. Rolling back
  code does **not** roll back schema.
- Therefore every migration must be **additive/backward-compatible**:
  new tables, new columns with defaults, new enum values. Old code
  must keep working against the new schema, so a code rollback never
  needs a schema rollback. Example:
  `20261215120000_trust_safety_announcements` only adds
  `beta_settings.registrationOpen` (default `true`), `admin_audit_logs`
  and `announcements` — pre-existing code ignores all three.
- Never in one deploy: drop/rename a column or table, tighten a
  constraint on existing data, or make a column `NOT NULL` without a
  default. If a destructive change is ever unavoidable, split it:
  (1) additive deploy that dual-writes, (2) backfill, (3) a later
  cleanup deploy — with a `pg_dump` before each step
  (see BACKUP_RECOVERY.md).
- If a migration itself fails mid-deploy: the service may be down with
  a partially-applied schema. Do not hand-edit `_prisma_migrations`
  unless you know exactly which statements ran. Prefer fixing forward
  with a new corrective migration; restore from dump only as a last
  resort (next section).

## 4. Database restore limits (Neon free)

- **Neon free has no point-in-time recovery and no long backup
  retention.** Whatever restore/branch window the Neon console shows
  for this project is short — verify it there and do not design
  around it. A bad migration, accidental `DELETE`, or a deleted
  project cannot be rewound by Neon.
- The real backup is the manual `pg_dump` discipline in
  BACKUP_RECOVERY.md: before launch, before every migration/risky
  deploy, at least weekly during beta, encrypted storage outside Neon
  and outside this repo. **No dump = no recovery.**
- Restore shape (full procedure in BACKUP_RECOVERY.md): pause
  registrations (`registrationOpen` off) or suspend the service,
  dump whatever is still reachable first, restore into a **fresh**
  Neon project/branch, verify row counts + `/health` against it, then
  point `DATABASE_URL` in Render env at the restored database and
  redeploy. Expect data loss back to the dump time — say so honestly
  in any user-facing update.
- A restore also rewinds beta settings, bans, audit logs and
  announcements to dump time; re-apply any safety actions taken since
  (check the incident notes) before reopening registration.

## 5. Decision checklist

| Situation                                    | Action                                              |
| -------------------------------------------- | --------------------------------------------------- |
| Abuse/spam wave, code fine                   | `registrationOpen` off / invite-only / cap; ban     |
| Wrong announcement live                      | Unpublish/delete announcement                       |
| New deploy crash-loops or breaks login       | Render rollback to last good deploy, then verify    |
| Migration failed mid-deploy                  | Fix forward with corrective migration; dump first   |
| Data corrupted/deleted                       | BACKUP_RECOVERY.md restore into fresh DB            |
| Render/Neon platform outage                  | Wait + honest status note; no second region (free)  |
