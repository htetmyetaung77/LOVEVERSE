# LOVEVERSE — Project Progress

Updated: 2026-12-13

## Phases

- [x] **Phase 1 — Architecture + final product decisions COMPLETE**
  - [x] Monorepo folder structure skeleton (apps/web, mobile, miniapp, bot, admin; services/api; packages/shared, ui, i18n; docs; infra)
  - [x] PROJECT_ARCHITECTURE.md (architecture, ERD, auth, platforms, admin, i18n, security/18+ moderation, roadmap, risks)
  - [x] Root README, .gitignore, .env.example (no secrets)
  - [x] Final product decisions recorded (below)
- [ ] Phase 2 — Backend Foundation — **in progress, Milestone 1 Conditional Approval — awaiting final review**
  - Blockers recorded 2026-12-13: (1) Prisma engine download ECONNRESET — resolve before M2; (2) No Git repository yet — git init + baseline commit before M2.
  - [x] M1: pnpm workspaces + Turborepo + TypeScript; shared/i18n packages build
  - [x] M1: NestJS API in services/api, GET /health JSON, Swagger /docs
  - [x] M1: safe env loading + validation (.env.example placeholders, no real secrets)
  - [x] M1: verified 2026-12-13 — pnpm install (see blocker), turbo build/typecheck/test 7/7 tasks, lint (Prettier) pass, API boot + GET /health 200 {status:ok}, 2/2 tests pass
  - [x] M2 Milestone 2: Database Foundation (see section below; awaiting review)
  - [x] M3 Milestone 1: Authentication Foundation (see section below; awaiting review)
- [ ] Phase 3 — Existing Telegram Bot + Telegram Mini App — **Milestone 1 done (awaiting review)**
- [ ] Phase 4 — Website
- [ ] Phase 5 — Matching + real-time chat
- [ ] Phase 6 — Monetization (free beta first; payments after legal/provider/platform review)
- [ ] Phase 7 — Admin Dashboard + moderation
- [ ] Phase 8 — Android/iOS
- [ ] Phase 9 — Security, testing, performance
- [ ] Phase 10 — Production release

## Confirmed decisions (2026-12-13)

1. Build order: Backend Foundation → Existing Telegram Bot + Mini App → Website → Matching/Realtime Chat → Monetization → Admin → Android/iOS → Security/Testing/Production.
2. Global audience incl. Myanmar diaspora; Myanmar + English, extensible; country/timezone/locale/currency separate settings.
3. Pricing: Free; Premium 10,000 MMK/mo, VIP 20,000 MMK/mo reference; free beta first; DB-configurable/regional pricing; payments not activated before legal/provider/platform review.
4. Reuse existing Telegram bot (no new bot); token env-only, never chat/logs/docs/code.
5. Acquisition: Facebook, TikTok, Telegram communities, referral, paid ads, influencers; referral attribution + campaign analytics; no cash referral rewards by default.
6. Modular monolith (NestJS), TypeScript monorepo; 18+; gambling/cash-out excluded; gambling ads blocked by default; anti-spam/fake-account measures.

## Remaining technical prerequisites (before Phase 2 coding)

- Readiness review sign-off.
- Hosting/DB/Redis provisioning decision (e.g. Render + Neon + Upstash free tiers).
- Object storage account (Cloudflare R2/S3) for photos.
- Google OAuth project + SMTP provider (if email/Google auth in Phase 2 scope).
- Existing bot token placed in env by user (never chat) when bot phase starts.
- Brand assets (logo/colors) or Muse-designed identity.
- Daily moderation owner.
- Legal review per country before payments/ads activation; store accounts before Phase 8.

## Known issues / blockers

- Prisma engine binary download failed twice in this environment (ECONNRESET from Prisma CDN); `pnpm install --ignore-scripts` used for M1. Prisma schema draft preserved; engine/migrations are M2 and need a successful `prisma generate` (retry network or set PRISMA_ENGINES_MIRROR).

## Pre-M2 Preparation (2026-12-13, verified)

- Git: repository initialized (branch `main`, local config only); `.gitignore` verified to cover `.env`/`.env.*` (except `.env.example`), `node_modules/`, `dist/`, `build/`, `.next/`, `.expo/`, `coverage/`, `.turbo/`, logs. Staged set checked: no `.env`, secrets, `node_modules`, or `dist` files. Baseline commit created (hash in git log).
- Prisma: `prisma`/`@prisma/client` 6.19.3 installed. Default engine download still fails with `ECONNRESET` (proxy env present; curl via proxy to binaries.prisma.sh works, Prisma downloader resets). With `PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma`, engines downloaded successfully — `prisma -v` shows Query Engine + Schema Engine present (debian-openssl-3.0.x).
- `prisma generate` (with mirror) now reaches schema validation but fails P1012: schema draft uses invalid one-line block syntax (e.g. `generator client { provider = "prisma-client-js" }`, semicolons in datasource, one-line enums). Schema formatting fix is required before generate/migrations — M2 scope, not done in preparation.
- No migration/Auth/Postgres/Redis/MiniApp/Website work done in preparation.
- No local Postgres/Redis/Docker in this environment; M2 test DB strategy TBD (embedded Postgres or hosted Neon).
- Cold-start/seed users and moderation burden are key product risks (see architecture §12).

## M2 Readiness Gate / Schema Validation (2026-12-13, verified)

- Git baseline commit `7f4845f` recorded; Prisma engine download via mirror successful (Query + Schema Engine present, prisma/@prisma/client 6.19.3).
- M2 full implementation NOT started. Schema file NOT edited; no migration/Postgres/Redis/Auth work.
- `prisma validate` (mirror env) fails P1012, **41 errors** (not 28 as earlier estimated): root cause is one-line block syntax on lines 1–6 — Prisma PSL requires one definition per line, so the `generator client { ... }` block never closes on line 1 and lines 2–30 are swallowed as invalid generator content (27 errors), which cascades into unknown-type errors for `User`/`Gender`/`AuthProviderType` (12), a false `@@unique` scalar error (1), and missing generator `provider` (1).
- Correction plan (pending user approval): expand lines 1–6 to multi-line blocks only; no model/field/relation changes. Verified on a throwaway copy in /tmp: corrected schema passes `prisma validate` ("The schema is valid"). Original schema untouched.
- Prisma mirror usage documented in `.env.example` comment: `export PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma` before generate/migrate in this environment.
- Test DB strategy recommendation: embedded Postgres for automated tests (already a devDependency; real Postgres, isolated, no account/secrets), hosted Neon for shared dev/staging later; Docker unavailable in this environment.
- Next: user approval to apply schema correction, then M2 (generate + first migration).

## Schema Correction (2026-12-13, approved + verified)

- Applied approved correction: `services/api/prisma/schema.prisma` lines 1–6 expanded to multi-line blocks only (generator, datasource, UserRole/AuthProviderType/Gender enums). No models/fields/relations/enums/indexes changed.
- `prisma validate` (mirror env + placeholder DATABASE_URL): **"The schema is valid 🚀"** (exit 0). Without DATABASE_URL it fails P1012 env-not-found only.
- `prisma generate` (mirror env): **success** — Generated Prisma Client v6.19.3 (140ms).
- Build/typecheck/test re-run: `turbo run build typecheck test --force` → **7/7 tasks successful**, tests 2/2 pass.
- No migration/Postgres/Redis/Auth/M2 full implementation started. Changes left uncommitted for review.
- Remaining blockers: test DB strategy decision (embedded Postgres recommended); default Prisma CDN ECONNRESET (use mirror env); DATABASE_URL/Redis/hosting provisioning for M2.
- Next recommendation: approve M2 Milestone 2 — embedded Postgres test DB + first Prisma migration (core user/profile/auth/session models) + PrismaService wiring, verified by integration tests.

## M2 Milestone 2 — Database Foundation (2026-12-13, verified, awaiting review)

- Embedded PostgreSQL compatibility: `embedded-postgres` 18.0.0-beta.15 (PostgreSQL 18.0 binaries) works in this environment with two workarounds, both encoded in `services/api/test/embedded-pg.ts` + `test/pg-helper.js`: (1) tests run as root and Postgres refuses root, so packages are staged to a temp dir and the helper runs as `nobody` via `su` (normal dev machines run it directly); (2) no `en_US.UTF-8` locale here, so initdb flags override `--lc-messages=C.UTF-8 --locale=C.UTF-8`. Verified startup/connection/shutdown/cleanup (probe: READY → PostgreSQL 18.0 → stopped → temp dir removed, no leftover processes). Test credentials are local-only placeholders for ephemeral clusters.
- PrismaService: `services/api/src/prisma/prisma.service.ts` extends PrismaClient, global `PrismaModule` wired into AppModule, `enableShutdownHooks()` in main. DATABASE_URL from env (schema), no hardcoded credentials, secrets never logged. Without DATABASE_URL it warns and skips connecting (health-only boot); production env validation already requires DATABASE_URL. Explicit URL constructor arg supported for tests.
- Initial migration: `20261213223000_init_core` (10 tables: users, user_auth_providers, user_sessions, user_profiles, user_preferences, user_privacy_settings, telegram_accounts, verification_tokens, referral_codes, referral_attributions + enums/indexes/FKs) generated from the approved schema via `prisma migrate diff`, applied to the embedded test DB with `prisma migrate deploy`; `prisma migrate status` = "Database schema is up to date". Removed the empty M1 placeholder dir `20261213000000_init` (no migration.sql; caused P3015). No destructive reset, no production DB touched.
- Tests: `test/database.spec.ts` 6 new tests (connection, user create/retrieve, unique constraints P2002, User/Profile+Preferences relation + cascade delete, PrismaService lifecycle, unreachable-DB error handling) with isolated data + cleanup; total suite 8/8 pass.
- Verification 2026-12-13: `prisma validate` valid, `prisma generate` success (mirror env), migration deploy+status verified in tests, `turbo run build typecheck test lint --force` → **10/10 tasks successful**, API boot + `GET /health` 200 + `/docs` 200.
- Mirror config documented in root `.env.example` and `services/api/README.md`: `PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma` before generate/migrate in this environment.
- Scope respected: no Auth/Redis/Bot/MiniApp/Website/Matching/Payments/Admin/Mobile/deploy; schema not expanded. Changes uncommitted for review.
- Remaining blockers: shared dev/staging DB provisioning (e.g. Neon) + DATABASE_URL/Redis/hosting decisions before deployment; default Prisma CDN ECONNRESET (mirror workaround in place).
- Next recommendation: M3 Auth foundation (email/Google/Telegram initData, JWT + refresh rotation, RBAC, rate limiting) after review/approval.

## M3 Milestone 1 — Authentication Foundation (2026-12-13, verified)

- Modular NestJS auth in `services/api/src/auth/` (controller, service, token, Google, Telegram, mailer, guards, DTOs), separate from profile/social. No schema change needed — existing User/AuthProvider/Session/VerificationToken/TelegramAccount models used as-is.
- Email: registration (18+ DOB gate, duplicate prevention), bcrypt (12 rounds), verification token flow (hashed, single-use, 24h), login/logout, password reset (hashed, single-use, 1h, revokes all sessions), anti-enumeration on forgot-password/resend + generic login error with dummy-hash compare.
- Google: OIDC ID-token verification structure via google-auth-library, `GOOGLE_CLIENT_ID` env, account linking only on Google-verified email, 503 when unconfigured. **Live OAuth NOT verified** — no real credentials; tests mock the verifier.
- Telegram: server-side Mini App initData HMAC validation (WebAppData secret derivation, timing-safe compare), auth_date replay window (default 24h, env-configurable), existing bot token from env only, never logged. Tests use signed fixtures with a fake test token.
- Tokens: JWT access (env secret, `JWT_ACCESS_TTL_SECONDS` default 900), refresh tokens random + SHA-256 hash stored in Session, rotation on use, reuse of a revoked token revokes all sessions, logout/logout-all revocation, `JWT_REFRESH_TTL_DAYS` default 30.
- RBAC: USER/MODERATOR/ADMIN/SUPER_ADMIN, `JwtAuthGuard` (live user load, ban/delete aware) + `RolesGuard` + `@Roles()`/`@CurrentUser()`; demo `GET /auth/me`, `GET /auth/admin/ping`.
- Security: global ValidationPipe (whitelist), ThrottlerModule global 120/min + stricter auth limits (10/min login/register/google/telegram, 5/min forgot/resend), no passwords/tokens/secrets logged. Mailer is an abstraction — SMTP not configured yet, tokens never logged.
- Verified: `prisma validate` valid, `prisma generate` success (mirror env); `turbo run build typecheck test lint --force` → **10/10 tasks successful**, **20/20 tests pass** (12 new auth integration tests on embedded Postgres + real migration, 6 database, 2 health); API boot smoke: `/health` 200, `/auth/me` 401 unauthenticated, `/docs` 200.
- Not done (scope): Redis, Website, Mini App UI, Bot features, matching/chat, payments, admin dashboard, mobile, deployment. No Git commit (awaiting review).
- Remaining blockers: Google OAuth credentials + SMTP provider for live email/Google verification; shared dev/staging DB + hosting provisioning; Prisma CDN ECONNRESET (mirror workaround); existing bot token to be placed in env by user for live Telegram verification.
- Next recommendation: M3 Milestone 2 / Phase 3 start — Telegram Bot + Mini App shell wired to `/auth/telegram`, after review approval.

## Phase 3 Milestone 1 — Telegram Bot + Mini App Shell (2026-12-13, verified)

- Bot: grammY module inside NestJS API (`services/api/src/bot/`, modular monolith — one process, shared Prisma/Auth; `apps/bot/README.md` documents this). Existing bot reused, no new bot; `BOT_TOKEN` env-only, never logged/printed. Single instance, duplicate `update_id` dropped, graceful shutdown via Nest lifecycle. `BOT_MODE=webhook|polling|off` (default webhook with token, off without); webhook `POST /telegram/webhook` validates `X-Telegram-Bot-Api-Secret-Token` (timing-safe; 503 unconfigured, 401 wrong secret).
- Commands `/start` `/help` `/profile` (Myanmar/English by Telegram language_code, Mini App web_app button when `WEBAPP_URL` is https). `/profile` reads linked TelegramAccount→User/Profile; replies contain no email/DOB/tokens.
- Mini App: React+Vite+TS in `apps/miniapp` with Telegram Web Apps SDK (ready/expand, safe-area + viewport CSS vars), Myanmar/English via `@loveverse/i18n` (bot/app keys added), premium dark mobile-first shell (Home/Discover/Profile/Settings bottom nav), loading/error/retry + open-in-Telegram states, 18+ DOB gate for new accounts, session via M3 `POST /auth/telegram` (access token in memory, refresh in sessionStorage, one rotation retry on 401, logout revokes).
- Tests (mocks only, fake token): bot commands/webhook secret/lifecycle/dedupe 8 new API tests; Mini App API client/refresh/error, Telegram init, i18n switching 5 vitest tests.
- Verified: prisma validate valid; `turbo run build typecheck test lint --force` → **14/14 tasks successful**; API tests **28/28**, Mini App tests **5/5**; API boot smoke `/health` 200, `/docs` 200, webhook unconfigured 503; Mini App production build succeeds.
- **Live Telegram integration NOT verified** — no real BOT_TOKEN/WEBAPP_URL/hosting yet; user must place existing bot token + webhook secret in env (never chat) and setWebhook/menu button at deploy time.
- Scope respected: no Website/matching/chat/payments/gifts/admin/mobile/Redis/deploy; no schema change; no Git commit.
- Next recommendation: deploy API + Mini App (hosting/DB decision), wire live bot webhook + menu button, then Phase 5 matching/discovery after review.

## Phase 3 Milestone 2 — Staging Deployment PREPARATION (2026-12-13, verified; NOT deployed)

- Audit: uncommitted M2/M3/P3M1 work preserved; no commit, no deploy, no secrets.
- Artifacts: root `Dockerfile` (single service: API + bot webhook + Mini App static, `prisma migrate deploy` on start), `.dockerignore`, `render.yaml` (free, Singapore, Docker, health `/health`, secrets `sync:false`, BOT_MODE=webhook, Prisma mirror preset), `docs/STAGING_DEPLOYMENT.md` runbook, `.env.example` staging notes.
- Deployment-blocking fixes only: API serves Mini App static build + SPA fallback (API routes excluded), CORS from WEBAPP_URL/CORS_ORIGINS, bot auto `setWebhook`+menu button+commands on startup when WEBAPP_URL https + webhook secret set (fire-and-forget, no secret logging).
- Verified: `turbo run build typecheck test lint --force` → **14/14 tasks successful**, API tests 28/28 (+ Mini App 5/5 in its test task); boot smoke `/` 200 (Mini App), `/health` 200, `/docs` 200, webhook unconfigured 503. Docker build itself NOT verified (no Docker in this environment).
- Needed from user before live staging: commit/push permission + GitHub repo, Render Blueprint creation, Neon staging DB, existing BOT_TOKEN + webhook secret + JWT_SECRET entered in Render env only (never chat), WEBAPP_URL set after first deploy.

## Phase 5 — Core Dating Loop (2026-12-14)
- DB: Profile.photos; Swipe/Match/Conversation/Message/Block/Report models; migration 20261214030000_dating_core.
- Backend: profile/discover/swipes/matches/conversations/messages/blocks/reports + admin stats/users/ban/reports; ADMIN_TELEGRAM_IDS auto-promote.
- MiniApp: Discover swipe cards, Matches, Chat (3s polling), Profile edit + completion, language switch, Premium placeholder (10,000/20,000 MMK, free beta), report/block.
- Tests: API 36/36, MiniApp 13/13; build/typecheck/lint pass all packages. No fake seed users.

## Beta Onboarding & Growth — Backend (2026-12-14)
- Migration 20261214210000_beta_growth (additive): User.onboardingCompletedAt, ReferralCode clicks/shares, Feedback model.
- APIs: /growth/invite (+share/click), /growth/referrals, /growth/onboarding/complete, /growth/feedback, /growth/admin/feedback (+read), /growth/admin/beta-stats; referral attribution on new telegram/email registration (self/duplicate prevented, no cash rewards); bot /start ref_CODE records click.
- Tests: API 41/41 (6 suites, growth 5 new); prisma validate/generate, build, typecheck, lint pass.
- MiniApp growth UI (invite dashboard, onboarding flow, feedback, admin beta view) NOT yet implemented — pending.

## Public Website (2026-12-14)
- Next.js static-export website in apps/web served by the single NestJS staging service at / ; Mini App moved to /app (Vite base /app/); API, /health, /docs and /telegram/webhook routes unchanged and shielded from static mounts.
- Pages: Landing, About, Features (Dating/Discover/Match/Chat), Safety & Privacy, FAQ, Contact/Feedback, Login, Register; sitemap.xml + robots.txt. Myanmar (default) + English via packages/i18n web.* keys (163 per locale); mobile-first premium dark branding matching Mini App; SEO metadata + OpenGraph/Twitter; clear 18+ notices; no fake testimonials/stats; no payments.
- Auth: website email login/register against existing NestJS /auth APIs (same accounts/DB as Mini App), access token in memory, refresh in sessionStorage with rotation restore, logout revokes; DOB 18+ validated client + server. Contact feedback posts to existing authenticated /growth/feedback; logged-out users are prompted to log in / use Telegram (no fabricated contact email).
- Bot: WEBAPP_URL stays the service origin (no env change needed); menu button + inline web_app keyboard normalize to <origin>/app, webhook stays <origin>/telegram/webhook.
- Dockerfile builds shared/i18n -> api -> miniapp -> web in the one Render staging service; render.yaml unchanged except comments. No production deploy, no destructive DB commands.

## Public Beta Launch Management (2026-12-15)
- BetaSettings.registrationOpen public-registration toggle (REGISTRATION_CLOSED gate, existing logins unaffected, admin exempt) + disposable-email blocklist; analytics MAU, D1/D7 retention, 30d registrations trend in beta-stats.
- Trust & Safety: moderation queue/dismiss, spam flags, AdminAuditLog recorded on admin actions; rate-limit 429 counters endpoint; announcements (MY/EN, publish/disable) API + MiniApp/Website banners; profile completion reminders MiniApp + bot.
- Migration 20261215120000_trust_safety_announcements (additive). Docs ROLLBACK.md + MONITORING_RUNBOOK updated.
- Tests: API 71/71, MiniApp 36/36, Web 28/28; build/typecheck/lint pass. No commit/deploy (parent).

## Maintenance Mode (2026-12-15)
- BetaSettings.maintenanceMode (default OFF) + maintenanceMessageMy/En with the exact default bilingual notice; migration 20261215190000_maintenance_mode (additive). Admin dashboard toggle + MY/EN message editors in beta settings (audited, message bodies not logged).
- Backend enforcement: global MaintenanceGuard returns 503 {code:MAINTENANCE,messageMy,messageEn} for non-admin API calls (allowlist: /health, /maintenance/status, /telegram/webhook, /admin/*, admin-capable auth); non-admin login/register/refresh/telegram/google blocked in AuthService/TokenService; ADMIN/SUPER_ADMIN role + ADMIN_TELEGRAM_IDS bypass everywhere.
- Bot: middleware replies only the notice (session locale, else Telegram language, else both) with remove_keyboard for all commands/messages/callbacks; match notifications to blocked users suppressed; fail-closed on check errors (env admins still pass).
- MiniApp: maintenance screen from 503/status, 60s poll while open for non-admins; public GET /maintenance/status.
- Tests: API 90/90 (11 suites, maintenance 7 new), MiniApp 44/44, Web 35/35; turbo build/typecheck/lint/test 18/18. Daily Picks uncommitted work preserved. No commit/deploy (parent).

## Compatibility Quiz (2026-12-15, uncommitted - parent to commit/deploy)
- Migration 20261216010000_quiz additive: quiz_questions + user_quiz_submissions; 18 seeded bilingual questions (3/category x6, idempotent startup seed).
- APIs: GET /quiz/questions, GET/PUT-progress/POST-submit/DELETE /quiz/me, GET /quiz/compatibility/:userId (server-side score, summary only, blocked 404, incomplete no score), admin CRUD+stats+audit. Discover/DailyPicks compatibilityScore + ranking signal, non-quiz users not excluded.
- UI: MiniApp Quiz tab + Website /quiz/, progress/save/resume/retake/delete, disclaimer, compatibility badge+breakdown sheet/modal on Discover/Daily Picks, admin question manager+stats. 93 quiz.* i18n keys MY/EN.
- Tests: API 128/128 (14 suites), MiniApp 67/67, Web 57/57; build/typecheck/lint green.
