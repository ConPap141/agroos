-- 001: identity, tenancy, roles, invitations, subscriptions, audit.
-- Conventions: UUID keys, timestamptz everywhere, org_id NOT NULL on tenant tables,
-- no hard deletes on business records (status columns instead).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') THEN
    RAISE EXCEPTION 'PostGIS must be installed (CREATE EXTENSION postgis) by a superuser before migrating';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- Users mirror identities from the external identity provider (Supabase Auth).
CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id      text NOT NULL UNIQUE,
  email             text NOT NULL UNIQUE CHECK (email = lower(email)),
  full_name         text CHECK (char_length(full_name) <= 200),
  locale            text NOT NULL DEFAULT 'el' CHECK (locale IN ('el', 'en')),
  area_unit         text NOT NULL DEFAULT 'stremma' CHECK (area_unit IN ('m2', 'ha', 'stremma')),
  is_platform_admin boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE subscription_plans (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key            text NOT NULL UNIQUE,
  name           text NOT NULL,
  -- Limits: null value = unlimited. Keys: max_members, max_farms, max_parcels.
  limits         jsonb NOT NULL DEFAULT '{}'::jsonb,
  features       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Price in minor units (cents). Null until pricing is decided; never invented.
  price_minor    integer CHECK (price_minor IS NULL OR price_minor >= 0),
  currency       char(3) NOT NULL DEFAULT 'EUR',
  billing_period text NOT NULL DEFAULT 'month' CHECK (billing_period IN ('month', 'year')),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organizations (
  id               uuid PRIMARY KEY,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 200),
  tax_id           text CHECK (char_length(tax_id) <= 50),
  country_code     char(2) NOT NULL DEFAULT 'GR',
  default_currency char(3) NOT NULL DEFAULT 'EUR',
  default_locale   text NOT NULL DEFAULT 'el' CHECK (default_locale IN ('el', 'en')),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER organizations_updated_at BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE org_subscriptions (
  org_id               uuid PRIMARY KEY REFERENCES organizations(id),
  plan_id              uuid NOT NULL REFERENCES subscription_plans(id),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled')),
  current_period_start timestamptz,
  current_period_end   timestamptz,
  custom_limits        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER org_subscriptions_updated_at BEFORE UPDATE ON org_subscriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE permissions (
  key         text PRIMARY KEY,
  description text NOT NULL
);

-- org_id NULL = system role shared by every organization.
CREATE TABLE roles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid REFERENCES organizations(id),
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,49}$'),
  name_el    text NOT NULL,
  name_en    text NOT NULL,
  is_system  boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((org_id IS NULL) = is_system)
);
CREATE UNIQUE INDEX roles_system_key_uq ON roles (key) WHERE org_id IS NULL;
CREATE UNIQUE INDEX roles_org_key_uq ON roles (org_id, key) WHERE org_id IS NOT NULL;

CREATE TABLE role_permissions (
  role_id        uuid NOT NULL REFERENCES roles(id),
  permission_key text NOT NULL REFERENCES permissions(key),
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE memberships (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  role_id    uuid NOT NULL REFERENCES roles(id),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  invited_by uuid REFERENCES users(id),
  joined_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX memberships_user_idx ON memberships (user_id) WHERE status = 'active';
CREATE TRIGGER memberships_updated_at BEFORE UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Invitation tokens are stored only as SHA-256 hashes.
CREATE TABLE invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  email       text NOT NULL CHECK (email = lower(email)),
  role_id     uuid NOT NULL REFERENCES roles(id),
  token_hash  bytea NOT NULL UNIQUE,
  invited_by  uuid NOT NULL REFERENCES users(id),
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES users(id),
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invitations_pending_uq ON invitations (org_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

-- Append-only. The API role gets INSERT and SELECT only (see 002).
CREATE TABLE audit_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid REFERENCES organizations(id),
  actor_user_id uuid REFERENCES users(id),
  entity_type   text NOT NULL,
  entity_id     uuid,
  action        text NOT NULL,
  before        jsonb,
  after         jsonb,
  ip            inet,
  user_agent    text,
  at            timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX audit_events_org_at_idx ON audit_events (org_id, at DESC, id DESC);
CREATE INDEX audit_events_entity_idx ON audit_events (org_id, entity_type, entity_id);
