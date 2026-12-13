# LOVEVERSE 💘

All-in-One Dating & Social Super App — Website, Android/iOS, Telegram Mini App + Bot, Admin Dashboard. Myanmar + English. 18+ only.

One central backend, one database, one user identity across all platforms.

- Architecture & Phase 1 plan: [PROJECT_ARCHITECTURE.md](PROJECT_ARCHITECTURE.md)
- Progress tracker: [PROJECT_PROGRESS.md](PROJECT_PROGRESS.md)

## Structure

```
apps/       web · mobile · miniapp · bot · admin
services/   api (modular monolith)
packages/   shared · ui · i18n
docs/       documentation
infra/      Docker / CI / deployment (no secrets)
```

## Rules

- No real-money gambling, betting, cash prizes, or cash-out.
- Illegal gambling advertisements are blocked by default; all ads are reviewed before publication.
- Secrets live only in environment variables — never commit them. See `.env.example`.
- Build phase by phase; test every major feature; never claim success without verification.

## Development (Phase 2 Milestone 1)

Requirements: Node.js 20+, pnpm 9 (`npx pnpm@9 ...` if pnpm is not installed globally).

```bash
npx pnpm@9 install --ignore-scripts   # --ignore-scripts: Prisma engine download is not needed for M1
npx pnpm@9 --filter @loveverse/shared --filter @loveverse/i18n --filter @loveverse/api build
npx pnpm@9 --filter @loveverse/api test
PORT=3000 node services/api/dist/main.js
curl http://localhost:3000/health
# Swagger UI: http://localhost:3000/docs
```

Copy `.env.example` to `.env` for local config. Never commit real secrets;
bot token / JWT secret / DB URL live only in environment variables.
