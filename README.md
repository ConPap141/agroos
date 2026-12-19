# AgroOS

Agricultural management platform. Every parcel gets a Digital Field Passport.

**Status: Phases 1 and 2 are built (steps 1-14).** Phase 1: accounts, teams, farms, parcels, map, crops, the
tree registry, the Digital Field Passport with sharing, activities, security review. Phase 2: offline phone app
(`apps/mobile`, sync in `docs/SYNC.md`), planned and recurring tasks with reminders, inventory with automatic
deduction, documents, agronomist advice, and a PDF export of the passport. Not yet tried on real services or
devices: follow `docs/LOCAL_SETUP.el.md` (Greek, step by step with a test checklist). Going live is described in
`docs/DEPLOYMENT.md`.

**Also working since Phase 2:** tasks and reminders (web and phone), stock with automatic deduction (`/stock`),
documents with versions and sensitive categories (`/documents`), agronomist advice with a conversation
(`/advice`), passport PDF (server-rendered, Greek and English).

## What works now

**Web app (Greek and English, desktop and phone)**
- Sign up, sign in, sign out, Google sign-in, forgot/reset password (emails sent by Supabase)
- Two-step verification (authenticator app): turn on/off in "My account", asked at every sign-in when on
- First-run: create your organization. Switch between organizations; create more
- Team: invite by email with a role, cancel invitations, change roles, suspend, remove
- Invitation links: open, sign in or sign up with the invited email, join automatically
- Organization settings and plan limits; profile (name, language, area unit)
- Screens only show actions the user's role allows (the API enforces it regardless)

**Farms, parcels and the map**
- Map with satellite, standard and terrain layers, GPS location, scale, distance measurement
- Draw a parcel on the map with a live area estimate; save it to a farm
- Area and perimeter computed by PostGIS on the ellipsoid; shown in stremmas, hectares or m²
- Edit a boundary by dragging corners; every change is a new version, older ones are kept
  and can be shown as a dashed outline
- Self-intersecting or broken shapes are rejected with a reason; overlaps are flagged as a warning
- Import GeoJSON or KML (e.g. Google Earth): check first, then import all or nothing
- Export all parcels as GeoJSON or KML
- Greek cadastral numbers (KAEK) per parcel, always marked "unverified"; drawn boundaries can
  never be marked as officially verified (enforced in the database)
- Parcel list with search and farm filter; farms with parcel counts and total area

**Crops**
- Catalogue of 13 crop categories and 52 common Greek species and varieties (Koroneiki, Kalamon,
  Agiorgitiko, Xinomavro, durum wheat, cotton…); organizations add their own varieties and categories
- Each category has a recording method: individual plants, by area, by rows, or custom
- Crops per parcel with start date, area, production season, planting density, spacing,
  irrigation method, soil texture and pH, notes
- Crops can never cover more than the parcel at the same time (checked by the API, which shows
  the free area, and enforced again in the database)
- Ending a crop keeps it in the parcel's rotation history; a mistaken entry is cancelled, not deleted
- Crops page and overview chart: crop distribution and uncultivated land
- Shrinking a boundary below the crops' area shows a warning

**Tree and plant registry** (Pro plan and up)
- Register a tree by clicking the map or at your phone's GPS position (accuracy recorded)
- Planting grid: row spacing, spacing in the row, row direction and edge margin; preview the
  trees on the map before saving; up to 20,000 trees per operation
- Import coordinates from a CSV (lat, lon, optional code) from a GPS app or spreadsheet
- Each tree: readable code (T-000123), QR label to print, variety (taken from the parcel's crop),
  planting date, age, notes; trees must be inside the parcel (15 m GPS tolerance)
- Health checks with history (healthy, needs attention, sick, dead); a back-dated check never
  replaces a newer one; moving or removing a tree keeps the record
- Map: trees appear from street level zoom, coloured by health, grouped into numbered clusters
  when zoomed out; tested with ~19,000 trees on one parcel (map query ~15 ms)
- Scanning a tree's QR label opens it, for members of the organization only
- Groups of trees (API; screens come later)

**Agricultural activities**
- Spraying, fertilizing, irrigation, pruning, harvest, planting, weed/pest/disease control, soil
  preparation, machinery work, or a custom activity
- Date and time, parcel, crop (picked automatically when the parcel had one crop that day)
- Where: the whole parcel, a part of it drawn on the map (clipped to the boundary, area computed),
  or selected trees (click them on the map, or pick all that need attention)
- Products with quantity, rate (kg/stremma, ml/100 l, per tree…) and cost; labour or contractor
  cost; responsible member; who did the work; weather as observed; notes; photos and PDF documents
- Product catalogue: plant protection products with authorization number, active ingredient,
  pre-harvest interval and re-entry time; fertilizers, seed, water, fuel. Each activity keeps the
  product as it was on the day (later edits don't rewrite history)
- Safety: every spraying shows "no harvest before …"; a harvest recorded inside a pre-harvest
  interval gets a warning; products without an authorization number are flagged
- Corrections never overwrite: a correction is a new version with a reason, the original stays
  and is shown in the change history; mistaken entries are voided with a reason, never deleted
  (also enforced in the database: activity rows cannot be edited)
- Photos are shrunk in the browser before upload (location data stripped); files are checked by
  content, stored privately with a checksum, and served only to members (or share recipients of
  the "activities" section)
- Activities list with filters; recent activities on each parcel; work that reached each tree on
  the tree's page
- Activity log page: every change in the organization, who did it and when

**Digital Field Passport**
- One page per parcel, opened from the parcel, the parcel list or the map: identity and area,
  map with trees, cadastre and boundary origin, current and past crops, tree count, varieties and
  health, activities with active pre-harvest intervals and photos, production per year (and per
  tree), costs per year, and a dated history of all of it
- Assembled from the live records on every view: nothing is copied, so it can never disagree
  with the rest of the app
- Print or save as PDF from the browser; the printout has a drawn outline with north arrow and
  scale, since map tiles don't print reliably
- Members see the sections their role allows (e.g. an external collaborator sees no crops or trees)

**Sharing the passport** (Business plan and up, "collaboration" feature)
- Share with any email (agronomist, adviser, buyer) without making them a member
- Choose what they see: map, cadastre, notes, crops, trees, tree positions, history, activities
  (with photos), production, costs
- Access for 30 days, 90 days, 1 year or until revoked; change or revoke at any time
- The recipient signs in with that email and sees "Shared with me"; no organization needed
- Each view is counted and written to the audit log; revoked and expired shares stay on record

**API and database**
- Supabase token verification; profile created on first sign-in
- 7 roles, 20 permissions, checked on every route (default deny)
- Tenant isolation in the API (non-members get 404) and in PostgreSQL row-level security
- Plan limits enforced on the server; prices left blank until decided
- Append-only audit log; no hard deletes
- Responses compressed (a 1,600-tree passport: 453 KB → 63 KB)
- OpenAPI docs at `/api/docs`; 205 automated API tests, 49 phone-app tests

## Not done yet

- **Invitation and passport-sharing emails** are sent through Resend when `MAILER_DRIVER=resend`
  (needs an account and a verified sender domain, see `docs/DEPLOYMENT.md`). Without it the link is
  printed in the API window (development only). The Resend sender has been tested with a stand-in
  server, not with a live account.
- **Terms of use and Privacy policy exist as drafts** (`/legal/terms`, `/legal/privacy`) with
  placeholders for company details. A lawyer must review them before launch. Greek only for now.
- MFA is available to every user but not yet mandatory for any role.
- **Map tiles and label fonts are development-only.** The label fonts come from a MapLibre demo
  server (set `NEXT_PUBLIC_MAP_GLYPHS` to your own). The default satellite, street and terrain tiles come from
  public servers whose terms don't cover a commercial product. Set a licensed provider
  (e.g. MapTiler, roughly from €25/month) in `apps/web/.env.local` before launch.
- Boundaries with several separate parts can be imported but not edited on the map yet.
- The map shows up to 1,000 parcels and 5,000 trees in the visible area at once.
- Tree production comparison needs harvest records (step 7); AI tree detection is prepared in the
  database (trees awaiting review) but not built.
- The passport does not yet show satellite history (NDVI), soil analyses, revenue or sales.
  The PDF export is rendered by the server (`passport.pdf`); the browser print view still exists.
- **Uploaded photos and documents are stored in a local folder in development**
  (`apps/api/.data/files`). For production set `STORAGE_DRIVER=s3` (Cloudflare R2, Supabase Storage,
  AWS S3). The S3 driver is tested against a stand-in client, not a live bucket.
- Weather is typed in by hand; automatic weather comes later. Task reminders are notifications
  scheduled on the phone; the server sends no email or push reminders yet.
- iPhone HEIC photos: Safari converts them to JPEG when uploading; other browsers may not,
  and the upload is then refused with a clear message.
- Documents and advice are on the website only (not in the phone app).

## Set up on Windows

Install: [Node.js 22 LTS](https://nodejs.org), [Docker Desktop](https://www.docker.com/products/docker-desktop/), then `npm install -g pnpm`.

### 1. Supabase (free tier is fine for development)
1. Create a project at supabase.com.
2. **Authentication → Sign In / Providers → Email**: keep "Confirm email" on.
3. **Authentication → Policies (or Passwords)**: minimum password length **10**.
4. **Authentication → URL Configuration**: Site URL `http://localhost:3000`; add redirect URLs
   `http://localhost:3000/auth/callback` and `http://localhost:3000/reset-password`.
5. **Authentication → Multi-Factor**: enable TOTP (authenticator app).
6. Optional Google sign-in: **Authentication → Providers → Google** (needs a Google Cloud OAuth client).
7. Copy from **Project Settings → API**: Project URL, publishable/anon key, and the JWKS URL
   (`https://<ref>.supabase.co/auth/v1/.well-known/jwks.json`).

### 2. Configure
```powershell
cd D:\AgroOs
copy apps\api\.env.example apps\api\.env          # set AUTH_JWKS_URL, AUTH_ISSUER and AUTH_API_KEY
copy apps\web\.env.example apps\web\.env.local    # set Supabase URL, key and API URL
```

### 3. Run
```powershell
pnpm install
pnpm db:up          # PostgreSQL + PostGIS and Redis in Docker
pnpm migrate        # create tables
pnpm test           # the API tests against the agroos_test database
pnpm dev:api        # terminal 1: http://localhost:4000/api/v1   (docs: /api/docs)
pnpm dev:web        # terminal 2: http://localhost:3000
```

Open http://localhost:3000, sign up, confirm your email, create your organization.
New organizations start on the Starter plan, which has no tree registry. For testing, switch yours:
`pnpm --filter @agroos/api set-plan "<organization name>" business`
To test an invitation, invite a second email address, copy the link printed in terminal 1,
and open it in a private browser window. Sharing a passport needs the Business plan (same command).

## Layout

```
apps/api            NestJS API (modular monolith)
  migrations/       SQL migrations, applied in order, never edited after release
  src/auth          token verification, tenant and permission guards
  src/tenancy       organizations, members, invitations
apps/web            Next.js web app
  src/app           pages: login, signup, reset, invitations, onboarding, o/[orgId]/...
  src/lib           Supabase client, API client, Greek/English text, auth and org context
packages/shared     permissions, roles, validation schemas, area units (m², ha, stremma)
infra/              Docker Compose for local PostgreSQL/PostGIS and Redis
docs/               architecture and decisions
```

## Security model in one paragraph

The API connects as `agroos_app`, a database role that does not own any table, so
PostgreSQL row-level security always applies to it. For each request the API sets
`app.user_id` and, after confirming an active membership, `app.org_id`. Policies
only expose rows of that organization. The role has no DELETE privilege, and can
only INSERT/SELECT the audit log. The web app holds no secrets: it signs in with
Supabase and sends the access token to the API, which re-checks everything.
Invitation tokens travel in the URL fragment, so they never reach server logs.
Share recipients are not members: they reach a shared passport only through two database
functions that identify them from the verified sign-in, check that the share is theirs, live and
unexpired, and return just that parcel and the chosen sections.
