# LOVEVERSE — Project Architecture (Phase 1)

## မြန်မာ အကျဉ်းချုပ်

LOVEVERSE သည် Dating + Social Super App ဖြစ်သည် — Website, Android/iOS App, Telegram Mini App, Telegram Bot, Admin Dashboard အားလုံးက **backend တစ်ခုတည်း၊ database တစ်ခုတည်း၊ account တစ်ခုတည်း** ကို မျှသုံးမည်။ ဘာသာ: မြန်မာ + English။ အသက် ၁၈+ သာ။ ငွေရှာနည်း: Premium/VIP subscription, virtual gifts (ငွေထုတ်မရ), ကြော်ငြာ (တရားမဝင် လောင်းကစား ကြော်ငြာ default ပိတ်ထားမည်)။ **Real-money gambling / casino / cash-out လုံးဝ မပါ။**

အဆင့်လိုက် ဆောက်မည် (Final Decision): Backend Foundation → ရှိပြီးသား Telegram Bot + Mini App → Website → Matching/Realtime Chat → Monetization → Admin → Android/iOS → Security/Testing/Production။ Global audience (မြန်မာ + diaspora), Premium 10,000 MMK/mo, VIP 20,000 MMK/mo (reference, DB-configurable), free beta အရင်။

---

## 1. System Architecture

```
┌─────────────┐ ┌─────────────┐ ┌──────────────┐ ┌─────────┐ ┌──────────┐
│  Website    │ │ Android/iOS │ │ TG Mini App  │ │ TG Bot  │ │  Admin   │
│  (Next.js)  │ │ (RN/Expo)   │ │ (React+SDK)  │ │(grammY) │ │Dashboard │
└──────┬──────┘ └──────┬──────┘ └──────┬───────┘ └────┬────┘ └────┬─────┘
       └───────────────┴───────────────┴──────────────┴───────────┘
                                  │ HTTPS REST + WebSocket
                        ┌─────────▼──────────┐
                        │  services/api      │
                        │  Modular Monolith  │
                        │  auth·profiles·    │
                        │  discovery·matches │
                        │  chat·social·      │
                        │  subs·gifts·ads·   │
                        │  moderation·admin  │
                        └──┬──────┬──────┬───┘
                     ┌─────▼─┐ ┌──▼───┐ ┌▼──────────────┐
                     │Postgres│ │Redis │ │S3 object store│
                     │(Prisma)│ │cache │ │photos/media   │
                     └────────┘ │queue │ └───────────────┘
                                │pubsub│
                                └──────┘
        External: Google OAuth · SMTP email · Telegram Bot API ·
                  Myanmar manual payments (KBZPay/WavePay/AYA Pay, admin-verified)
```

**Modular monolith** first: clear domain modules inside one deployable API. Split later only when a module (e.g. chat) proves hot. This keeps cost/complexity low for a solo/small team and free-tier hosting.

### Pragmatic stack evaluation

| Area | Spec stack | Verdict |
|---|---|---|
| Backend | NestJS + Prisma + Postgres + Redis | ✅ Keep. TypeScript end-to-end, guards/DTOs fit auth+RBAC needs. |
| Website | Next.js + Tailwind | ✅ Keep (Phase 3). SEO + dashboard in one. |
| Mini App | React + TS + Telegram SDK | ✅ Keep, build early (Phase 4) — fastest user acquisition in Myanmar. |
| Bot | grammY | ✅ Keep. Webhook, secret-verified (proven pattern from MYANMAR AI HUB). |
| Mobile | React Native + Expo | ✅ Keep but **last** (Phase 6). Store review, push certs, IAP rules add weeks. |
| Realtime | WebSocket (Socket.IO) + Redis adapter | ✅ Chat/typing/presence. WebRTC calls later (Phase 5+ stretch). |
| Media | S3-compatible (Cloudflare R2 / Supabase Storage) | ✅ Photos must NOT live in Postgres at scale. |
| Monorepo | pnpm workspaces + Turborepo | Recommended; shared types/i18n/ui packages. |

Simpler-start alternative considered: single Node server + vanilla SPA (as MYANMAR AI HUB). Rejected for LOVEVERSE: 5 platforms sharing types/auth/i18n needs TypeScript monorepo discipline; retrofitting later costs more.

## 2. Authentication Architecture

One `users` row per person; many login methods link to it.

- **Email**: register → verification email (SMTP) → argon2id/bcrypt password hash → login. Forgot/reset via signed, expiring, single-use token. 
- **Google**: OAuth 2.0 / OIDC; backend verifies ID token (audience/issuer/expiry); link by verified email or existing provider row; never auto-merge unverified emails.
- **Telegram Mini App**: backend validates `initData` HMAC-SHA256 with `WebAppData` secret derivation + `auth_date` freshness (proven in MYANMAR AI HUB). Never trust `initDataUnsafe`.
- **Telegram Bot**: `/start` with deep-link token links bot chat to account; webhook secret header verified.
- **Sessions**: short-lived JWT access token + rotating refresh token (hashed in `user_sessions`, revocable). Device list + logout-everywhere.
- **Account linking**: logged-in user can add Google/Telegram/email; uniqueness on `(provider, provider_user_id)` and verified email prevents duplicates/takeover.
- **Age gate**: date-of-birth at registration, 18+ enforced server-side; underage → blocked, data minimized.

## 3. Database ERD (core)

```mermaid
erDiagram
  users ||--o{ user_auth_providers : "logs in via"
  users ||--o{ user_sessions : has
  users ||--|| user_profiles : has
  users ||--o{ user_photos : has
  users ||--|| user_preferences : has
  users ||--o{ user_interests : has
  users ||--o{ user_verifications : has
  users ||--|| user_privacy_settings : has
  users ||--o{ user_blocks : blocks
  users ||--o{ user_reports : reports
  users ||--o{ swipes : swipes
  users ||--o{ matches : "matched in"
  matches ||--|| conversations : opens
  conversations ||--o{ conversation_members : has
  conversations ||--o{ messages : contains
  messages ||--o{ message_attachments : has
  users ||--o{ stories : posts
  users ||--o{ social_posts : posts
  social_posts ||--o{ post_comments : has
  social_posts ||--o{ post_reactions : has
  users ||--o{ subscriptions : buys
  subscription_plans ||--o{ subscriptions : defines
  users ||--o{ payment_transactions : pays
  users ||--o{ gift_transactions : "sends/receives"
  digital_products ||--o{ gift_transactions : "gifted as"
  advertisers ||--o{ advertising_campaigns : runs
  advertising_campaigns ||--o{ advertisements : contains
  advertisements ||--o{ ad_impressions : gets
  advertisements ||--o{ ad_clicks : gets
  users ||--o{ notifications : receives
  users ||--o| telegram_accounts : links
  admin_users }o--|| admin_roles : has
  admin_roles ||--o{ admin_permissions : grants
  admin_users ||--o{ audit_logs : writes
  users ||--o{ referral_codes : owns
  referral_codes ||--o{ referral_attributions : attributes
  users ||--o{ referral_attributions : "referred as"
  acquisition_campaigns ||--o{ referral_attributions : tracks
  acquisition_campaigns ||--o{ campaign_events : measures
  subscription_plans ||--o{ plan_prices : "priced by region/currency"
  subscription_plans ||--o{ plan_entitlements : grants
  countries ||--o{ payment_methods : "supports"
  users ||--o{ user_settings : has
```

Key rules: UUID PKs; `created_at/updated_at`; soft-delete (`deleted_at`) for users/posts/messages; unique constraints: provider identity, verified email, swipe `(swiper_id, target_id)`, match pair (normalized order), block pair; indexes on discovery filters (gender, age, city, last_active), conversation activity, ad campaign status/dates. Exact location never stored/exposed — city-level + optional coarse geohash with consent only.

Full table list per spec §17 (40 tables) plus final-decision tables — `referral_codes, referral_attributions, acquisition_campaigns, campaign_events, plan_prices, plan_entitlements, countries, payment_methods, user_settings` — implemented via Prisma migrations phase by phase, not all in Phase 2. Prices/entitlements/payment methods are DB records, never hardcoded.

## 4. API Structure

Versioned REST `/api/v1/...` + OpenAPI/Swagger; WebSocket namespace for chat/presence/notifications.

Modules: `auth, users, profiles, discovery, swipes, matches, conversations, messages, media, social, stories, subscriptions, payments, gifts, advertisers, advertisements, notifications, telegram, admin`.
Standard error envelope `{error:{code,message}}`, DTO validation, auth guard + RBAC guard, cursor pagination, rate limits per route class (auth strict, discovery/chat moderate).

## 5. Platform Integration

- **Website**: marketing/SEO (Home, About, Membership, Advertise, Safety, Help, Privacy, Terms) + logged-in dashboard/discover/chat. Same API/session.
- **Android/iOS (Expo)**: same API; push (Expo/FCM/APNs); deep links; store IAP rules for digital goods where required.
- **Mini App**: full dating UX (welcome→discover/swipe→matches→chat→profile→premium/gifts), Telegram theme, deep links (`?view=`), shared account.
- **Bot (existing bot reused — do NOT create another)**: secure configuration process, token only in env vars, never in chat/logs/docs/code. Commands /start /register /profile /discover /matches /messages /premium /settings /help; match/message/subscription notifications; admin alerts. Bot never exposes private content in notifications.
- **Admin**: separate app, separate admin accounts + RBAC roles (Super Admin, Administrator, Moderator, Finance, Advertising, Support); audit log on every sensitive action; private chat content NOT browsable — moderation via reports with controlled access.

## 6. Localization (Myanmar + English)

`packages/i18n` central catalogs (`my`, `en` initially; architecture extensible to more languages); persisted per-user preference; localized UI, notifications, emails, validation/errors; Myanmar Unicode typography, date/number formatting; no hardcoded UI strings (lint rule later). **Global audience** incl. Myanmar diaspora: `country`, `timezone`, `locale`, `currency` are separate user settings (`user_settings`); no single payment provider or legal rule assumed worldwide; payment methods configurable per supported country.

## 7. UI/UX Design Plan

Premium mobile-first (user's standing preference: top-tier UI/UX). Dark romantic gradient theme (deep plum/rose + violet), glassmorphism cards, swipe deck with smooth gestures, bottom nav (Discover, Matches, Chat, Feed, Profile), skeleton/empty/error states everywhere, 44px tap targets, 16px inputs (no iOS zoom), safe-area handling in Telegram WebView. Design tokens in `packages/ui`.

## 8. Security, Privacy, 18+ Moderation, Compliance

- Password hashing, JWT+refresh rotation, rate limiting, input validation, SQLi/XSS/CSRF protections, secure uploads (type/size/magic-bytes, re-encode images, strip EXIF), audit logs, backups, secrets only in env.
- Privacy: data export + account deletion, visibility controls, block/mute, no exact address, consent-based location.
- Anti-spam/fake-account/abuse: rate limits, device/IP signals (privacy-preserving), photo verification prompts, new-account limits, report-driven bans, referral fraud checks (self/duplicate/device), captcha on auth where needed.
- 18+: DOB gate + age assurance, profile/photo moderation queue, report flows (harassment/scam/impersonation/spam), block/mute, suspension + appeals, community guidelines, safety center.
- Ads compliance: advertiser verification, pre-publication review, "Sponsored" labels, complaint process, **illegal gambling/betting/casino ads blocked by default** (category blocklist + manual review).
- Payments: no card storage; **free beta first, payments NOT activated until legal/provider/platform review**. Reference pricing Premium 10,000 MMK/month, VIP 20,000 MMK/month stored in `plan_prices` (regional pricing/currencies future), entitlements in `plan_entitlements`. Myanmar manual payment (KBZPay/WavePay/AYA Pay + screenshot + admin approve) is a candidate method for MM; methods configurable by country; store IAP where platform rules require; entitlements server-side only.
- No real-money gambling, wagering, cash prizes, or cash-out anywhere. Virtual gifts are non-redeemable.

## 9. User Journeys

1. **Join**: open bot/Mini App → Telegram auth → 18+ DOB → profile (photos, bio, interests, preferences) → discover.
2. **Match**: swipe → mutual like → match notification (bot + in-app) → chat (text/photo/voice) → report/block if needed.
3. **Premium**: paywall (see who liked you, filters, boosts) → manual payment + screenshot → admin approve → entitlement active.
4. **Social**: feed/stories → reactions/comments → follow → communities/events.
5. **Advertiser**: register → verification → campaign → admin review → live with impression/click analytics.
6. **Moderation**: report → queue → moderator action → audit log → appeal.

## 10. Deployment Plan

- Start free/low-cost (user experience: Render free + Neon Postgres; keep-alive ping; data in external Postgres survives restarts). API+Mini App+Bot can share one service initially; web/admin static or same host.
- Known free-tier limits: cold starts, DB/storage quotas, no Redis on some free tiers (use Upstash free), photo storage needs R2/Supabase free tier, email sending needs SMTP provider (Resend/Brevo free), Google OAuth needs Google Cloud project, mobile store accounts cost money (Apple $99/yr, Google $25 once).
- Environments: dev → staging → production; Docker; CI (lint/typecheck/test/build); migrations in deploy pipeline; backups + rollback notes; monitoring/error tracking (Sentry free) later.
- User is on a phone: Muse does technical steps; user only approves/authorizes and enters secrets in provider dashboards when unavoidable (never in chat).

## 11. Roadmap / Milestones

| Phase | Deliverable |
|---|---|
| 1 | Architecture + final product decisions ✅ (this doc) |
| 2 | Backend Foundation (NestJS, Postgres/Prisma, Redis, auth) — after readiness review |
| 3 | Existing Telegram Bot + Telegram Mini App |
| 4 | Website |
| 5 | Matching engine + real-time chat |
| 6 | Monetization (plans/entitlements, gifts, ads; payments only after legal/provider/platform review; free beta first) |
| 7 | Admin Dashboard + moderation |
| 8 | Android/iOS |
| 9 | Security, testing, performance |
| 10 | Production release, monitoring, docs |

## 12. Missing Requirements, Risks, Essential Questions

**Risks:** cold-start (dating needs seed users, esp. gender balance); moderation burden (fake/scam profiles); photo storage/moderation cost; WebRTC complexity; Myanmar payment friction (manual approval); app-store dating-app review + IAP; spam/bots; privacy/safety incidents.

**Resolved by final decisions (2026-12-13):** build order; global audience; pricing reference + free beta; existing bot reuse; acquisition channels.

**Remaining unresolved / prerequisites:** brand assets; payment account details per country (only when payments reviewed/activated); Google OAuth + SMTP credentials setup; object storage (R2/S3) account; hosting/DB/Redis provisioning; daily moderation owner; store accounts (Apple/Google) for Phase 8; legal review per operating country before payments/ads launch.

## 13. Final Product Decisions (2026-12-13)

1. **Build order:** Backend Foundation → Existing Telegram Bot + Mini App → Website → Matching/Realtime Chat → Monetization → Admin → Android/iOS → Security/Testing/Production.
2. **Audience:** global incl. Myanmar diaspora; languages Myanmar + English, extensible; country/timezone/locale/currency separate settings.
3. **Pricing:** Free; Premium 10,000 MMK/mo, VIP 20,000 MMK/mo reference; free beta before charging; DB-configurable prices, regional pricing future; no payment activation before legal/provider/platform review.
4. **Bot:** reuse existing Telegram bot, no new bot; secure config; token env-only, never chat/logs/docs/code.
5. **Acquisition:** Facebook, TikTok, Telegram communities, referral program, paid ads, influencer partnerships; referral attribution + campaign analytics; **no cash referral rewards by default** (non-cash perks only if added later).
6. **Exclusions:** all gambling/betting/casino/wagering/cash-prize/cash-out excluded; prohibited gambling ads blocked by default; 18+ age assurance + privacy controls.
