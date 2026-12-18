# AgroOS architecture (Phase 0, approved 2026-12-18)

## Decisions

| Decision | Choice |
|---|---|
| Stack | Next.js + React + TypeScript + Tailwind (web), NestJS (API), PostgreSQL 16 + PostGIS 3.4, Expo (mobile, Phase 2) |
| Identity | Supabase Auth (email/password, Google OAuth, TOTP MFA) behind a verifier; authorization is ours |
| Shape | Modular monolith, pnpm monorepo, shared types and schemas |
| Tenancy | `org_id` on every tenant table, enforced by API guards AND PostgreSQL row-level security |
| Data access | Plain SQL via `pg` (explicit, PostGIS-friendly), migrations as numbered SQL files |
| Storage CRS | EPSG:4326 for stored geometry |
| Area & length | Computed on the WGS84 ellipsoid (PostGIS geography): exact in Greece and abroad, no projection choice needed (replaces the EPSG:2100 plan) |
| Units | Areas stored in m²; displayed as m², ha or stremma (1 stremma = 1,000 m²) |
| Money | Integer minor units + explicit currency on every amount |
| History | No hard deletes; corrections supersede, never overwrite; append-only audit log |
| Cadastre | Only via licensed/authorized access. Until then, user-provided or drawn geometry, labelled unverified |
| Out of scope now | IoT, Marketplace, AI assistant, drones, traceability QR pages |

## Request pipeline

```
Request → rate limit → AuthGuard (verify token, resolve user)
        → TenantGuard (:orgId → active membership, else 404)
        → PermissionGuard (@RequirePermission, default deny)
        → service → DbService.tx(scope) sets app.user_id / app.org_id → RLS
```

## Data model by phase

Phase 1 step 1 (built): users, organizations, subscription_plans, org_subscriptions,
permissions, roles, role_permissions, memberships, invitations, audit_events.

Phase 1 next (designed):
- farms; parcels; parcel_boundary_versions (MultiPolygon 4326, area_m2, source, accuracy_m,
  verification_status, supersedes_id); cadastral_references; parcel_cadastral_links;
  property_interests (ownership kept separate from geometry and use); parcel_groups
- crop_categories (cultivation_model: individual | area | row | custom), crop_varieties, crop_seasons
- plants (Point 4326, GiST index, qr_token), plant_groups
- activities (supersedes_id, status), activity_plants, activity_products
- documents, document_links, media; passport_shares; parcel_grants (per-parcel access with expiry)

Digital Field Passport: a read model assembled from the tables above. No passport
table, so nothing is duplicated and nothing can drift.

Activities (built in step 7): `activities` rows are immutable (a trigger allows only the status to
move from recorded to superseded or voided). A correction inserts a new version with
`supersedes_id`, `version + 1` and a required reason; all versions share `chain_id`, and a unique
index allows one current version per chain. `activity_products` snapshot the product (name,
authorization number, active ingredient, pre-harvest interval) so catalogue edits never rewrite
history. `activity_plants` lists selected trees; `area_geom` holds a drawn area clipped to the
parcel. Pre-harvest intervals count in Greek calendar days. `attachments` belong to the chain
(photos survive corrections), are identified by content (magic bytes), stored by a `FileStorage`
driver (local folder now, S3-compatible later) under random keys with a SHA-256 checked on read,
and are never public. Money is integer cents with a currency.

Passport sharing (built in step 6): `passport_shares` names a recipient by email, the parcel,
the sections they may see (location, cadastre, notes, crops, trees, tree_positions, timeline)
and an optional expiry. Withheld sections are never queried. Recipients are not members:
`app_my_shares()` and `app_open_share(id)` (SECURITY DEFINER) take the recipient from
`app.user_id`, never from a parameter, and return only live shares addressed to them. After
`app_open_share` confirms the share, the API reads that one parcel with the owner organization
in scope; this narrowing is in the application code (the passport builder takes the parcel id
and section list), with RLS still limiting reads to that organization. Members see the
sections their role's permissions allow. Every recipient view is counted and audited.

## Phase 1 plan (solo developer with Claude, small reviewable steps)

| Step | Scope | Status |
|---|---|---|
| 1 | Monorepo, migrations, auth verification, organizations, members, invitations, roles, RLS, audit, tests | Done |
| 2 | Web app: sign-up, login, password reset, MFA, organization switcher, team screens | Done |
| 3 | Farms + parcels: map, draw/edit boundaries, boundary versions, area in m²/ha/stremma, GeoJSON/KML import/export | Done |
| 4 | Crops: taxonomy, varieties, seasons, cultivation models, area validation | Done |
| 5 | Tree registry: single/bulk/GPS registration, viewport loading, clustering, QR tokens | Done |
| 6 | Digital Field Passport v1 + sharing grants | Done |
| 7 | Activities with corrections, notes, photos, audit UI | Done |
| 8 | Hardening: performance with large tree datasets, security review, production preparation | Done |
| 9 | Phase 2: sync API for the phone (idempotent push, conflict detection, pull by cursor) | Done |
| 10 | Phase 2: Expo app skeleton: sign-in, parcels, outline sketch, GPS, local storage, sync | Done |
| 11 | Phase 2: field work offline: activities, photos, notes, tree registration, QR | Done |
| 12 | Phase 2: planned and recurring tasks, reminders | Done |
| 13 | Phase 2: inventory with automatic deduction | Done |
| 14 | Phase 2: documents, agronomist advice, passport PDF | Done |

## Documents, advice and PDF (step 14)

**Documents** (`documents`, `document_versions`): a document has a category, tags, an optional parcel or tree and a
list of versions. Versions are append-only (a trigger refuses UPDATE and DELETE), files live in file storage under
random keys and are checked against their SHA-256 on every download. Ownership, cadastral and invoice documents are
*sensitive*: they need the `document:sensitive` permission (owner, farm manager, farmer), are invisible (404) to
everyone else and are never part of a shared passport. Removing a document hides it; the record stays.

**Advice** (`advice`, `advice_messages`): an agronomist (a member with the Agronomist role; permission `advice:write`)
writes a recommendation for a parcel. The team answers in a conversation, acknowledges, completes or declines it, or
turns it into a planned task. Status changes are recorded in the conversation, which is append-only. Writing advice is a
Business-plan feature (`collaboration`); reading stays open after a downgrade. People outside the organization are
given a read-only passport share instead (section `documents` adds non-sensitive documents).

**PDF**: `GET .../parcels/:id/passport.pdf?lang=el|en` and `GET /shared/:shareId/passport.pdf` render the same passport
data the screen shows, so a PDF never contains a section its reader may not see. Fonts (DejaVu Sans, free licence)
are bundled in `apps/api/assets/fonts`; pdfkit is pinned to 0.17 because later versions need an ES-module-only
dependency that the CommonJS API cannot load.

## Greek cadastre licensing (open action for the owner)

Apply to the Hellenic Cadastre (inspire@ktimatologio.gr) for commercial SaaS terms:
fees, whether parcel geometry can be shown to paying customers, whether owner data
is permitted at all. Owner names are personal data (GDPR). Until a licence is signed,
AgroOS stores user-entered references and drawn geometry marked "unverified".
