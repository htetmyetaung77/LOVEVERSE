# LOVEVERSE Beta Launch Checklist

Free public beta on a single Render free web service (Singapore, Docker):
public website at `/`, Telegram Mini App at `/app`, NestJS API + bot webhook
on the same origin. Database: Neon Postgres (free, Singapore). This is a
**beta on free tiers** — expect cold starts after idle (~30–50s on Render
free) and plan the launch size accordingly.

Payments are **disabled** during beta (Premium/VIP are preview-only, no
payment is taken). Google OAuth and SMTP email are **optional**: if
`GOOGLE_CLIENT_ID` / SMTP env vars are blank, those flows are off and
email/password + Telegram login still work. Do not block launch on them,
and do not promise them in launch copy unless they are verified live.

Companion docs: [MONITORING_RUNBOOK.md](./MONITORING_RUNBOOK.md),
[BACKUP_RECOVERY.md](./BACKUP_RECOVERY.md),
[STAGING_DEPLOYMENT.md](./STAGING_DEPLOYMENT.md).

## 1. Go / no-go gates (all must be true)

- [ ] Latest `main` is deployed on Render and the deploy log shows
      `prisma migrate deploy` succeeded and the API started.
- [ ] `GET /health` returns `{"status":"ok",...}`.
- [ ] Admin beta dashboard (Mini App → Profile → Beta dashboard, admin
      account) loads: total users, DAU/WAU, feedback; new launch metrics
      (registrations today/week, swipes, likes, matches, messages) appear
      once the extended `GET /growth/admin/beta-stats` is deployed.
- [ ] Beta settings verified end-to-end in the dashboard:
      `GET/PUT /admin/beta-settings` — set the launch `maxUsers`
      cap (start small, e.g. a few hundred) and decide `inviteOnly`
      on/off for launch day. Save, reload the dashboard, confirm the
      values persisted.
- [ ] `GET /admin/health` shows healthy in the dashboard
      (or the "not available yet" note is understood and accepted).
- [ ] A fresh manual `pg_dump` backup was taken today and stored offsite
      (see BACKUP_RECOVERY.md). Neon free has no point-in-time recovery
      safety net — the dump is the backup.
- [ ] At least one admin account is confirmed working
      (`Membership: ADMIN` in the bot `/profile` / Mini App), and the
      admin can open the beta dashboard and mark feedback read.
- [ ] Report/block flow works (test with two accounts): report appears in
      open-reports count, block hides the other user.
- [ ] 18+ gate verified: underage DOB is rejected on website register and
      in the Mini App DOB step.
- [ ] Data export (Profile → Your data → Download my data) downloads a
      JSON file, and account deletion (Profile → Danger zone, type
      `DELETE`) deletes a throwaway test account.
- [ ] Beta gating messages verified with a throwaway setup (temporarily
      set `maxUsers` to the current user count, or `inviteOnly` on):
      a new registration gets the friendly bilingual "beta is full" /
      "invite-only" message in the Mini App and on the website — not a
      generic error. Restore launch settings afterwards.

## 2. Live test matrix (real phone, real Telegram — not just tests)

Automated tests passing is not a launch signal by itself. Run these by
hand and record PASS/FAIL honestly:

- [ ] Bot: `/start`, `/help`, `/profile` reply; menu button opens Mini App.
- [ ] Mini App first open: sign-in, 18+ DOB gate (new account),
      onboarding tour, language switch Myanmar ⇄ English.
- [ ] Profile: create/edit with photo URL, bio, city, interests;
      completion % updates; profile appears in another account's Discover.
- [ ] Discover: like/pass/super-like, swipe gestures, match modal on
      mutual like, empty-Discover guidance (invite friends CTA opens the
      Invite tab, complete-profile CTA, broaden-preferences hint).
- [ ] Matches + Chat: match list, send/receive messages both ways.
- [ ] Invite: copy link, share on Telegram, friend joins via link,
      referral appears in history and counts update.
- [ ] Feedback: submit from Mini App and website; appears in admin
      dashboard; mark-read works; 5/day limit message shows.
- [ ] Website: home/features/safety/FAQ/contact load in both languages;
      register, log in, log out; same account works in the Mini App.
- [ ] Safety: report and block from a Discover card and from chat.
- [ ] Cold start: after 15+ idle minutes, first Mini App open / bot reply
      still succeeds (slow is acceptable, failure is not). The 10-minute
      keep-alive ping should keep this rare — confirm it is still running.

## 3. Launch settings

- [ ] `maxUsers` set to the intended first-wave cap; `inviteOnly` set as
      decided. Announce honestly: free beta, 18+, spots are limited.
- [ ] Launch copy (Telegram channel / Facebook) is natural Burmese,
      states 18+, free beta, no payments, and how to join (bot link /
      website). No invented user counts, no guaranteed-match promises.
- [ ] Invite links ready for the first wave; one person owns replying to
      feedback/reports on launch day.
- [ ] Rollback understood: Render → Deploys → roll back to the previous
      deploy. DB migrations are forward-only; never run destructive resets
      against the live database.

## 4. Launch day

- [ ] Morning: `/health` ok, admin health ok, dashboard numbers sane,
      backup dump taken, keep-alive ping running.
- [ ] Publish announcement; watch registrations today + feedback in the
      dashboard for the first hours.
- [ ] Triage feedback/reports at least twice; reply where possible.
- [ ] If registrations approach the cap: either raise `maxUsers`
      deliberately or let the friendly "beta is full" message do its job —
      do not silently remove the cap.
- [ ] Evening: note registrations, DAU, matches, messages, open reports,
      top feedback themes. Take another `pg_dump` if the day was big.

## 5. First week

- [ ] Daily: health, registrations, DAU/WAU, profile completion %,
      invite conversion, open reports, new feedback (see runbook).
- [ ] Raise the cap in steps only if health, moderation load, and Neon/
      Render free-tier usage stay comfortable.
- [ ] Weekly `pg_dump` backup (minimum) + one restore test into a scratch
      Neon branch/project before scaling further.
- [ ] Decide on Google OAuth / SMTP only if users actually ask; both are
      optional extras, not launch blockers.
- [ ] Payments stay disabled until there is a real payment provider,
      refund/support process, and a deliberate pricing decision.

## 6. Stop / pause conditions

Pause new registrations (`inviteOnly` on, or `maxUsers` = current total)
and communicate honestly if any of these happen:

- Health endpoint down or database errors in Render logs that don't clear.
- A safety issue: spam/scam wave, underage accounts, or reports piling up
  faster than they can be reviewed.
- Data-loss scare or a bad deploy/migration — restore per
  BACKUP_RECOVERY.md before reopening.
- Free-tier limits hit (Render hours/bandwidth, Neon storage/compute).
