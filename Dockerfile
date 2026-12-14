# LOVEVERSE staging: single service — NestJS API + Bot webhook +
# Next.js website static export at / + Mini App static at /app.
FROM node:24-alpine
RUN apk add --no-cache openssl libc6-compat && corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app
ENV PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY services ./services
COPY apps/miniapp ./apps/miniapp
COPY apps/web ./apps/web
# Build order: shared/i18n -> api -> miniapp -> web. Remove any copied
# local web build output first so the image only ships a fresh export.
RUN pnpm install --frozen-lockfile --ignore-scripts \
 && cd services/api && DATABASE_URL=postgresql://build:build@localhost:5432/build npx prisma generate && cd /app \
 && pnpm --filter @loveverse/shared --filter @loveverse/i18n build \
 && pnpm --filter @loveverse/api build \
 && pnpm --filter @loveverse/miniapp build \
 && rm -rf apps/web/out apps/web/.next \
 && pnpm --filter @loveverse/web build
ENV NODE_ENV=production
EXPOSE 3000
# Apply migrations to the staging DB, then start API+bot+website+Mini App.
CMD ["sh", "-c", "cd services/api && npx prisma migrate deploy && node dist/main.js"]
