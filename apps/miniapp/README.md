# miniapp

LOVEVERSE Telegram Mini App (React + Vite + Telegram Web Apps SDK).

- Auth: initData -> POST /auth/telegram (server-side HMAC verification),
  18+ DOB gate for new accounts, JWT + refresh rotation session.
- Myanmar/English via @loveverse/i18n, safe-area/viewport handling,
  loading/error/retry states, bottom-nav shell (Home/Discover/Profile/Settings).
- Dev: `pnpm --filter @loveverse/miniapp dev` with VITE_API_URL set to the API.
  Outside Telegram it shows the open-in-Telegram state.
