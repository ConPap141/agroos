# Going live: checklist

Nothing here is done for you: each item needs an account or a decision from you.

## 1. Accounts you need
| What | Why | Typical choice |
|---|---|---|
| Database and sign-in | PostgreSQL with PostGIS, Supabase Auth | Supabase (EU region) |
| Hosting for the API | Runs `apps/api` | Any host that runs Node 22 (Railway, Render, Fly.io, a VPS) |
| Hosting for the web app | Runs `apps/web` | Vercel or the same host |
| Email sending | Invitations and passport shares | Resend, with your own domain verified (SPF + DKIM) |
| File storage | Photos and documents | Cloudflare R2 or Supabase Storage (S3 compatible) |
| Map tiles | Licensed satellite and street maps | See the map note in the README |

## 2. API settings (environment variables)
Production start **refuses** to run unless these hold:

- `NODE_ENV=production`
- `MAILER_DRIVER=resend`, `RESEND_API_KEY`, `MAIL_FROM` (for example `AgroOS <no-reply@yourdomain.gr>`)
- `STORAGE_DRIVER=s3`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`; for R2 or Supabase
  also `S3_ENDPOINT`; `S3_REGION` is `auto` for R2
- `AUTH_JWKS_URL` (not a shared secret), `AUTH_ISSUER`, `AUTH_AUDIENCE`
- `APP_BASE_URL` and `CORS_ORIGINS` as `https://` addresses
- `DATABASE_URL` (role `agroos_app`) and `DATABASE_OWNER_URL` (role `agroos_owner`, used only for migrations)

`TRUST_PROXY` is the number of proxies in front of the API, so rate limits see the visitor's address.
It defaults to `1` in production, which is right for Render, Railway and Fly. Set `0` if the API is
reached directly, and never more than the real number of proxies (visitors could then fake their
address). Also set `RATE_LIMIT_PER_MIN` if the default of 120 per visitor is not right. The interactive API
documentation is switched off in production.

## 3. Web settings
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_API_URL`, and the licensed map
variables (`NEXT_PUBLIC_MAP_*`). These are read **when the web app is built**, because the security
policy (`Content-Security-Policy`) is generated from them: change one, rebuild.

## 4. Before the first customer
1. Run the migrations with the owner role (`pnpm --filter @agroos/api migrate`).
2. Create the first plans and prices (prices are empty on purpose).
3. Have a lawyer finish the Terms and Privacy pages and fill the placeholders.
4. Turn on automatic database backups and test one restore. Back up the file bucket too.
5. Decide whether two-step verification must be mandatory for owners and admins (it is optional now).
6. Send a test invitation and a test passport share to a real mailbox.
7. Confirm the licensed map provider's terms allow tracing parcel boundaries.

## 5. What the automated checks guarantee
- Every route under an organization declares the permission it needs (a forgotten one fails the tests).
- Every table with customer data has row-level security, the application role owns nothing, cannot
  bypass the policies and can delete from only one table (tree group membership).
- Every SECURITY DEFINER database function pins its search path.
- Invitation and QR lookups are rate-limited more strictly than the rest.
- Uploaded files are served with a sandbox policy and `nosniff`.

## Files the API needs next to its build

The API reads fonts for the passport PDF from `apps/api/assets/fonts` (two paths up from `dist/passport`). Deploy the
`assets` folder together with `dist`, or PDF export fails with a missing-font error.
