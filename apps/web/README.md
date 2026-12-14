# web

LOVEVERSE public website (Next.js static export), served by the single
NestJS staging service at `/`. The Telegram Mini App lives at `/app`;
API routes (`/auth`, `/health`, `/telegram/webhook`, ...) are unchanged.

Pages: Landing, About, Features, Safety & Privacy, FAQ,
Contact/Feedback, Login, Register. Myanmar (default) + English via
`@loveverse/i18n`. Email login/register uses the existing NestJS auth
APIs — same accounts and database as the Mini App. 18+ only.
