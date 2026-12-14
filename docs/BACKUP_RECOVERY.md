# LOVEVERSE Backup & Recovery (Beta, Neon Free)

## 1. The honest limits of Neon Free

- **No point-in-time recovery (PITR) and no long backup retention** on
  the free plan. Whatever restore/branch window the Neon console shows
  for this project is short — verify it in the console and do not design
  around it. If the database is deleted, corrupted, or a bad migration /
  accidental `DELETE` lands, Neon free will not rewind it for you.
- Free compute suspends when idle and free storage/compute quotas are
  small; hitting them looks like an outage, not data loss, but plan cap
  raises against them.
- Therefore: **manual `pg_dump` backups are the backup strategy** for the
  beta. No dump = no recovery. Treat dump discipline as a launch gate
  (see BETA_LAUNCH_CHECKLIST.md).

Current shape: one Neon Postgres project (Singapore) holding all app data
(users, profiles, swipes, matches, conversations, messages, reports,
feedback, referrals, sessions). The Render service itself is stateless —
code comes from Git, config from Render env — so database + env inventory
is everything that needs backing up. Payments are disabled in beta, so
there is no payment data to protect; Google OAuth / SMTP are optional
integrations whose credentials, if configured, live in Render env only.

## 2. Taking a backup (manual pg_dump)

Run from a trusted machine with Postgres client tools (`pg_dump` major
version ≥ the Neon server version). Get the **direct** (non-pooler)
connection string from the Neon console; keep it in your shell env only —
never commit it, paste it in chat, or put it in a script in git.

```bash
# Paste the connection string from the Neon console into your shell only:
export LOVEVERSE_DB_URL='postgresql://<user>:<password>@<host>/<db>?sslmode=require'

# Custom-format dump (compressed, selective restore possible):
pg_dump "$LOVEVERSE_DB_URL" \
  --format=custom --no-owner --no-privileges \
  --file="loveverse-$(date +%Y%m%d-%H%M).dump"

# Sanity: file exists and is non-trivially sized; list its contents:
ls -lh loveverse-*.dump
pg_restore --list loveverse-YYYYMMDD-HHMM.dump | head
```

Cadence and storage:

- **When:** before launch, before every schema migration / risky deploy,
  at least **weekly** during beta, and after any big registration day.
- **Where:** encrypted storage outside Neon and outside this repo (e.g. an
  encrypted drive / password-manager attachment / private cloud folder).
  A dump contains personal data (emails, profiles, messages) — encrypt
  at rest, limit access, never share publicly or commit to git.
- **Keep:** last 4 weekly dumps + the pre-launch dump + pre-migration
  dumps until the migration is proven in production.
- Also keep an **env inventory** (names only, no values in the same place
  as dumps): `DATABASE_URL`, `JWT_SECRET`, `BOT_TOKEN`,
  `TELEGRAM_WEBHOOK_SECRET`, `ADMIN_TELEGRAM_IDS`, `WEBAPP_URL`, and —
  only if configured — `GOOGLE_CLIENT_ID` / SMTP vars. Values are
  re-entered from their original sources (BotFather, Neon, Google) if
  Render env is ever lost; a rotated `JWT_SECRET` simply logs everyone
  out, and a rotated bot token must be re-registered via redeploy.

## 3. Recovery procedure

Scenario: data loss/corruption, bad migration, or Neon project gone.
Goal: restore the latest good dump into a **fresh** database, verify,
then point the app at it. Never restore over the only copy of current
data without first dumping whatever is still there.

1. **Stop the bleeding.** Pause new registrations (admin dashboard beta
   settings: `inviteOnly` on, or `maxUsers` = current total). If writes
   are actively corrupting data, suspend the Render service.
2. **Preserve the present.** If the current DB is reachable, take a
   `pg_dump` of it first (`loveverse-incident-....dump`) — even a damaged
   dump can recover rows newer than the last good backup.
3. **Create the target.** New Neon project (or branch) in Singapore;
   copy its direct connection string into your shell env as
   `LOVEVERSE_RESTORE_URL`. Do not reuse the damaged database as the
   first restore target.
4. **Restore:**

   ```bash
   pg_restore --dbname="$LOVEVERSE_RESTORE_URL" \
     --no-owner --no-privileges --single-transaction \
     loveverse-YYYYMMDD-HHMM.dump
   ```

   `--single-transaction` makes the restore all-or-nothing. If it fails
   on extension/role noise, re-run without it and read the errors —
   missing `pgcrypto`-style extensions must be created in the target
   first (`CREATE EXTENSION IF NOT EXISTS ...` per the error).

5. **Verify before cutover** (psql against the restore target):

   ```sql
   SELECT count(*) FROM "User";
   SELECT count(*) FROM "Profile";
   SELECT count(*) FROM "Match";
   SELECT count(*) FROM "Message";
   SELECT max("createdAt") FROM "User";  -- newest data in the dump
   ```

   Counts should match expectations for the dump date. Also confirm the
   Prisma migrations table (`_prisma_migrations`) is present so the next
   `prisma migrate deploy` doesn't try to recreate the schema.

6. **Cut over.** In Render env, set `DATABASE_URL` to the new database's
   **pooled** connection string (from the Neon console). Redeploy —
   the container runs `prisma migrate deploy` (should be a no-op or
   apply only newer migrations) and starts the API + bot webhook.
7. **Smoke test:** `GET /health` ok; bot `/start` + `/profile`; Mini App
   login as admin, Discover loads, dashboard numbers look right; website
   login works; a test message sends. Existing sessions may need
   re-login if secrets changed — that's acceptable, say so honestly.
8. **Reopen** registrations (restore beta settings) and post a short,
   honest status update: what happened, what data (if any) was lost and
   up to when, what changed to prevent a repeat.

Expected recovery point (RPO) = age of the newest dump; recovery time
(RTO) = restore + redeploy, realistically under an hour at beta data
sizes if dumps exist and this procedure has been rehearsed.

## 4. Rehearse it

- Before scaling past the first cap raise, do one full test restore of
  the latest dump into a scratch Neon branch/project and run the verify
  queries. An untested backup is a hope, not a backup.
- Repeat the rehearsal quarterly or after major schema changes.
- If beta grows beyond what weekly dumps can protect (real revenue,
  thousands of daily users), upgrade Neon for PITR/retention and
  automate dumps — that is a deliberate post-beta decision, not a
  launch blocker.

## 5. What not to do

- Never run `prisma migrate reset`, `db push --force-reset`, or manual
  `DELETE`/`DROP` against the live database to "fix" a problem.
- Never store dumps or connection strings in git, chat, or the Telegram
  channel; never restore a dump containing real user data into a
  publicly reachable database for debugging.
- Never delete the old Neon project until the restored service has run
  cleanly for several days.
