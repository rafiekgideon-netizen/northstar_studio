# Private planner service

The server accepts only one explicitly approved owner. Vercel Authentication protects pre-release builds. The approved production domain may load publicly. Supabase Auth identifies the planner user. Private Postgres and Storage policies check the bound account, environment and active session independently. Linked mode is off by default. Cloud-disabled use requires no API keys.

## Set up the test environment

1. Confirm the approved project references, access policy and free allowances. Use a stable, verified Preview origin and an isolated Supabase project for synthetic testing. Prefer disposable local services first. Never connect a test preview to private production data.
2. Read [Supabase setup](../supabase/README.md). Confirm admin access, RLS, Auth delivery, one owner binding, a private bucket and a checked runtime login. Hosted SQL and account writes require separate approval. A local CLI template is in `supabase/config.toml`. Check the installed CLI’s config validation and local port availability. A fresh standalone local stack is distinct from the PostgreSQL test harness.
3. Set the app variables below, starting with cloud disabled. Configure Auth’s Site URL as the exact approved HTTPS app origin with no trailing slash. Use the invitation and recovery HTML templates in `supabase/templates`. Review them in a local test inbox before approving any email. They deliberately use a fragment and a user-confirmed password step. Disable email click tracking. Test that site protection never forwards a one-time link to another origin or logs it. For protected testing use a browser already signed in to the site. Public production requires only planner sign-in. If the provider cannot guarantee the intended flow, leave hosted access closed.
4. Rehearse on a disposable environment. Separately approve and verify the dedicated production binding before activating cloud and rebuilding that scope. Verify the expected owner, a denied second identity, session rotation, expiry and revocation, simultaneous tabs, offline lock, image uploads and restore. Do not use personal records for the first test.

| Variable | Server setting |
| --- | --- |
| `NORTHSTAR_CLOUD_ENABLED` | Only the literal `true` enables the cloud service. |
| `NEXT_PUBLIC_NORTHSTAR_DEVICE_ONLY` | Build-time boolean string. Set `true` for a disconnected build. Use `false` for the two-mode app. This is the only app switch exposed to the browser. |
| `NORTHSTAR_ENV` | `local` for loopback outside Vercel, `preview` for isolated Preview. Production requires `production`. Matches Vercel system environment values. |
| `NORTHSTAR_SPACE` | A unique `test-` label of lowercase letters, digits and hyphens, matching SQL. The reserved `production` label is limited to approved production. |
| `NORTHSTAR_ORIGIN` | Exact HTTPS origin without slash for a hosted test. Local example is `http://localhost:3200`. Open the local app at that same localhost address. Next.js can normalise the numeric loopback address to localhost and reject an otherwise valid POST. Do not relax origin checks. No wildcard or automatic custom alias. |
| `NORTHSTAR_MEDIA_BUCKET` | `planner-media`. Private bucket only. |
| `NORTHSTAR_OWNER_ID` and `NORTHSTAR_OWNER_EMAIL` | Explicit UUID and confirmed email of the dedicated owner in the correct project. Register the same owner in SQL. No automatic first account. |
| `SUPABASE_URL` | Project HTTPS URL without trailing slash. Local CLI default `http://127.0.0.1:54321`. |
| `SUPABASE_PUBLISHABLE_KEY` | Matching publishable key. No secret or service role. Legacy anon is permitted only with a loopback stack. |
| `NORTHSTAR_DB_POOL_URL` | Secret transaction pool URL. Use the dashboard’s verified pooler host on port 6543 and user `ns27_app.<project-ref>` for database `postgres`. Percent-encode the password. Do not append query parameters. Locally use the restricted login `ns27_app` and explicit local database port on loopback. |
| `NORTHSTAR_DB_CA_PEM` | Optional verified CA for pool TLS. Never disable certificate checks. |

Leave Vercel system variables enabled on Vercel. Use scoped settings in the chosen project. Keep local values outside the archive. The test suite does not need real credentials. Keep credentials out of logs, chat, example files and URLs in the browser.

## Runtime boundaries

- `POST /api/auth` handles login, refresh, logout, recovery request and a one-use invite or recovery confirmation. The same-origin route uses the Supabase Auth REST API. The server validates the returned profile, issuer, audience, role, expiry, owner and live SQL session. Hosted sessions use host-only Secure, HttpOnly cookies. Do not rely on a decoded token alone. The password reset path requires a fresh sign-in. Sign-out cannot clear Vercel Authentication or delete earlier backups.
- `/auth/callback` is a dynamic route outside the worker inventory. The client removes single-use fragments from browser history before showing a password form. It rejects unexpected token shapes and query credentials. Verify actual email, auth redirects, expiry and replay behaviour independently.
- `GET /api/planner?action=ready` is a generic process response, with no owner or config fields. `GET /api/planner?action=account` checks identity and active policy. `POST /api/planner` carries versioned pushes and pulls, private transfer commands and receipts. Same-origin requests use `X-Northstar: 1` and write requests require the expected Origin and JSON. The application sends no raw statement PDFs.
- The SQL adapter validates the dedicated database role and RLS policies. It binds owner, space and session to one transaction and checks revocation again before commit. Policy rendering can differ between PostgreSQL versions. A mismatch must stop cloud writes. Use the isolated provider tests before changing any policy predicate.
- A 3 MiB request limit, 4 MiB response limit and 512 KiB binary segments bound ordinary transfers. Segment bytes are separately base64-encoded for the planner request. Supabase Storage receives binary chunks. Unverified, incomplete or mismatched data must remain unavailable. Test maximum supported sizes, transaction duration, bandwidth, retry and expiry on the actual host.
- Throttles in memory protect individual instances only. Confirm platform and Auth quotas, production-wide rate controls, absence of sensitive logs and working backups separately. An outage must preserve the local queue. No automatic paid upgrade is included.

[Supabase Auth](https://supabase.com/docs/guides/auth) · [Session handling](https://supabase.com/docs/guides/auth/sessions) · [Email templates](https://supabase.com/docs/guides/auth/auth-email-templates) · [Server connections](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Private Storage](https://supabase.com/docs/guides/storage/security/access-control)
