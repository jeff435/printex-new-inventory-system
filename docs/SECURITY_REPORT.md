# Security review and hardening report

Scope reviewed in full: `backend-node` (server, auth, CORS, config, uploads, payments, errors), the
Next.js config and shell, and the repository's Git history. The other `backend-node` routes (analytics,
products, proforma, payroll, purchases, AI) were checked only for SQL string-building and unsafe
output, not line by line. The legacy Python API in `backend/` got one fix (below), nothing more.

**Not run:** this PC has no Node and no Git on its PATH, so the test suite, `npm audit`, the build and
the push could not be run here. Every JavaScript edit was re-read by hand but has not been executed.

## Fixed in code

| # | Problem | Fix |
|---|---|---|
| 1 | **Password reset: the 6-digit code was matched against everyone's codes, not the named account.** A guessed code could reset another person's password. | Node and Python: the account is looked up first, then only its own latest code is compared (constant time). `backend-node/src/routes/auth.js`, `backend/app/auth/router.py` |
| 2 | No rate limiting anywhere. | New `src/security.js`: 1500 requests/min per address overall; sign-in 20 per address and 8 per account per 15 min; one-time codes 5 per account; password reset 5; forgot-password 3 per account (SMS cost); change-password 5. 429 with `Retry-After`. |
| 3 | Sign-in timing revealed whether an account exists. | A dummy bcrypt check runs when the account is unknown. |
| 4 | One-time codes compared with `!==`. | Constant-time comparison. `verify-otp` now accepts only the two verification purposes (it could be pointed at reset or login codes). |
| 5 | No security headers. | nosniff, frame deny, no-referrer, permissions policy, CSP, HSTS (production) on the API; HSTS, nosniff, frame deny, referrer, permissions, base-uri/object-src/frame-ancestors/form-action CSP on the website (`next.config.ts`). |
| 6 | HTTPS not enforced by the app. | Plain-HTTP requests (seen via `X-Forwarded-Proto`) are redirected, or refused for non-GET, in production. |
| 7 | CORS accepted `*` and every `*.vercel.app`; reflected any request header. | `*` ignored in production; previews only with `ALLOW_VERCEL_PREVIEWS=true`; fixed header list. |
| 8 | `trust proxy: true` let a visitor choose the address used for limits and logs. | `TRUST_PROXY` (default 1). |
| 9 | `DEBUG` defaulted to on (prints one-time codes to the log). | Off by default; forced off when `APP_ENV=production`. |
| 10 | Weak or `none` JWT algorithm possible through settings; short secrets accepted. | HMAC family only; the app refuses to start in production with a `JWT_SECRET` under 32 characters. |
| 11 | Payments: M-Pesa callback did not check the amount; settled payments could be changed again; Flutterwave webhook compared the secret with `!==`, no amount/currency check; `redirect_url` accepted any site. | Amount checked, settled payments ignored, constant-time secret check, redirect limited to allowed origins, unknown/forged callbacks logged. |
| 12 | Uploads: 25 MB buffered before the 5 MB check. | Limit set to 5 MB at the parser, plus field/part caps. (Type, pixel limit and re-encoding were already good.) |
| 13 | Profile fields unchecked (`avatar_url` could be a `javascript:` link, unlimited names); contact email compared case-sensitively. | Length limits, https or `/media/` only, case-insensitive email check and format check. Passwords capped at 128 characters. |
| 14 | `</script>` inside a product name could break out of the JSON-LD tag (XSS). | `<` escaped in `app/products/[slug]/layout.tsx`. |
| 15 | `/health/ai` let anyone trigger a Google call. | Administrators only. |
| 16 | Download file names built from user text went into a header. | Sanitised in `http.js`. |
| 17 | Suspicious activity was not logged. | JSON lines (failed sign-ins, failed codes, rate limits, blocked origins, forbidden requests, bad payment callbacks) to the console and `DATA_DIR/security.log` (rotated at 5 MB, git-ignored). Review it in cPanel File Manager. |

Checked and already fine: passwords hashed with bcrypt (cost 12); every query uses `$n` parameters
(the interpolated bits are fixed text or integers clamped in code); JWT algorithm pinned on verify;
refresh tokens stored hashed and locked against reuse; uploads re-encoded; the Python `debug-auth` route was already left out of the Node port; `.env` files are not tracked.

## Git history scan (all 113 commits, 2,995 objects)
- No live keys, private keys, database passwords or password hashes. The `.env.example` hits are placeholders.
- `frontend/.env.vercel-check` and `frontend/.env.verify` were committed once and held a Vercel OIDC token. It had a 12-hour life and expired on 24 Aug 2026, so there is nothing to revoke. They are no longer tracked; delete the local copies.

## Needs you (I cannot do these from here)
1. **Rotate the secrets that appeared in screenshots earlier in this chat:** Supabase database password (update `DATABASE_URL` and `DATABASE_URL_SYNC` in cPanel and Render), `JWT_SECRET`, `SECRET_KEY`, Gemini API key. I cannot revoke keys in those dashboards.
2. **Dependencies** (found with the public npm advisory list; I did not change `package.json` because the lock files must be regenerated with Node or the builds can fail). In `frontend/`: `npm install next@16.5.2 axios@latest` then `npm audit fix`. Next 16.2.6 has critical advisories (remote code execution in image optimisation / `next/og`; fixed from 16.5). In `backend-node/`: `npm audit fix` (glob, uuid, zod, unzipper are indirect).
3. **HTTPS at the host:** in cPanel, Domains, turn on "Force HTTPS Redirect" for the API domain.
4. **Supabase:** confirm Row Level Security is on for every table and the `service_role` key is nowhere in the website. (The site talks to your own API, not to Supabase directly.)
5. **Sessions:** sign-in tokens live in the browser's local storage (not cookies), so cookie flags and CSRF tokens do not apply, but any XSS would expose them. Moving them to HttpOnly cookies is a larger change I did not make.
6. **Strict script CSP** for the website was not enabled: it needs nonces and a full list of analytics/sign-in domains, and a wrong list would break the site.
7. **Unused packages:** could not be checked without Node (`npx depcheck`).
8. **Legacy Python API on Render:** only the reset-code fix was applied. Retire it once the cPanel API has proven stable.
9. **Rate limits are per app process.** cPanel may run several processes; that still stops guessing, but the limit is looser than the numbers above.

## Behaviour changes to know about
- Other `*.vercel.app` addresses are no longer allowed by CORS unless `ALLOW_VERCEL_PREVIEWS=true`. Your main address stays allowed through `ALLOWED_ORIGINS`.
- The API now refuses to start in production if `JWT_SECRET` is shorter than 32 characters (yours is 64).
- New optional settings: `ALLOW_VERCEL_PREVIEWS`, `TRUST_PROXY` (see `backend-node/.env.example`).

## Glass UI and polish
`frontend/app/glass.css` (generated, eased gradients, one amber hue for all tinted neutrals, tinted shadows) is loaded after the existing styles. It restyles every `.admin-card`, white rounded panel, the sidebar, drawer, header chip and the sign-in card, in light and dark mode, with solid fallbacks (no blur support, reduced transparency, print). Charts get visible gridlines and, in dark mode, lighter ink. Rendered and checked in Chrome against a mock of the admin shell in both modes; it has **not** been checked on the real pages, so preview a Vercel branch deployment before merging.

Also: no sideways scrolling, `svh` heights, an always-visible keyboard focus ring, single-line button labels, no thin weights, highlights that extend past text, hanging quote class (`.hang-quote`), urgency in words on stock badges ("Low · reorder soon", "Out of stock"), reduced-motion support. Meta tags, preview image (`og-image.png`) and noindex for admin and sign-in already existed. FPS cannot be measured from here; the new CSS animates nothing.
