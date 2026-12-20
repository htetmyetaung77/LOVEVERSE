#!/usr/bin/env bash
set -e
DATABASE_URL=postgresql://placeholder:placeholder@localhost:5432/placeholder pnpm --filter @loveverse/api exec prisma generate && pnpm --filter @loveverse/shared --filter @loveverse/i18n build && pnpm --filter @loveverse/api build && pnpm --filter @loveverse/miniapp build && rm -rf apps/web/out apps/web/.next && pnpm --filter @loveverse/web build
