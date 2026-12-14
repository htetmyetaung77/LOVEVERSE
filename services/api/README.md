# @loveverse/api

NestJS modular-monolith backend.

- Phase 2 Milestone 1: health endpoint, safe env validation, Swagger at `/docs`.
- Phase 2 Milestone 2: Prisma/PostgreSQL database foundation —
  `PrismaService` (global `PrismaModule`, lifecycle connect/disconnect),
  initial migration `20261213223000_init_core`, embedded-PostgreSQL
  integration tests. Auth/Redis are later milestones.

```bash
npx pnpm@9 --filter @loveverse/api build
npx pnpm@9 --filter @loveverse/api test
PORT=3000 node dist/main.js   # GET /health
```

## Database

- Connection string comes from `DATABASE_URL` (see root `.env.example`);
  never hardcode or commit credentials. Without `DATABASE_URL` the API
  still boots (health only) and logs a warning; production requires it.
- Prisma engine download: the default CDN fails with `ECONNRESET` in this
  environment. Before `prisma generate` / `prisma migrate`, set:
  `export PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma`
- Apply migrations to a dev/test database: `pnpm --filter @loveverse/api prisma:migrate`
  (`prisma migrate deploy`). Never run destructive resets or point this at
  a production database without an approved deployment plan.
- Tests use an ephemeral embedded PostgreSQL (`test/embedded-pg.ts`):
  real Postgres 18, temp data dir, migration applied with
  `prisma migrate deploy`, cleaned up after the run. When tests run as
  root, the helper is staged to a temp dir and run as `nobody` because
  Postgres refuses to run as root.

## Beta launch prep (v0.3.0)

- `GET|PUT /admin/beta-settings` (ADMIN): `{maxUsers, inviteOnly,
  currentUsers, spotsRemaining}`; `maxUsers: 0` = unlimited. Seeded
  from `BETA_MAX_USERS` / `BETA_INVITE_ONLY` env on first use, then
  DB-controlled. Enforced on new email/Telegram/Google registrations
  only, with coded 403s: `BETA_FULL`, `INVITE_ONLY`,
  `INVALID_REFERRAL_CODE` (body: `{statusCode, code, message, requestId}`).
- `GET /growth/admin/beta-stats` (ADMIN): registrations today/week,
  DAU/WAU, profile/onboarding completion, swipes/likes/superlikes/
  passes, matches, conversations, messages, blocks, reports by status,
  feedback, invite conversion, beta settings summary.
- `GET /admin/health` (ADMIN): DB ping + latency, uptime, version,
  beta summary (503 when DB is down). All errors go through a
  structured JSON log filter (no secrets/PII/bodies/query strings)
  and carry an `x-request-id` header + `requestId` body field.
- `GET /auth/me/export`: own-data JSON export. `DELETE /auth/me`
  (or `POST /auth/me/delete`): `{password}` for password accounts,
  `{confirmation: "DELETE"}` for passwordless; anonymizes the account,
  revokes sessions, anonymizes sent messages in place.
