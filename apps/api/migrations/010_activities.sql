-- 010: agricultural activities (spraying, fertilizing, irrigation, harvest...), the product
-- catalogue they use, and attached photos and documents.
--
-- History rules:
--   * An activity is never edited in place. A correction inserts a new version that points to
--     the one it replaces (supersedes_id); the old version stays, marked "superseded".
--     All versions of one activity share a chain_id. Exactly one version per chain is current.
--   * A mistaken activity is voided (with a reason), not deleted.
--   * Product lines keep a snapshot of the product as it was used (name, authorization number,
--     active ingredient, pre-harvest interval), so later catalogue edits never rewrite history.
--   * Attachments belong to the chain, so photos survive corrections.

CREATE TABLE products (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL REFERENCES organizations(id),
  name                 text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  kind                 text NOT NULL CHECK (kind IN ('crop_protection', 'fertilizer', 'seed', 'water', 'fuel', 'other')),
  active_ingredient    text CHECK (char_length(active_ingredient) <= 300),
  -- Greek plant protection products carry an authorization number from the Ministry (ΥΠΑΑΤ).
  authorization_number text CHECK (char_length(authorization_number) <= 100),
  manufacturer         text CHECK (char_length(manufacturer) <= 200),
  default_unit         text NOT NULL CHECK (default_unit IN ('kg', 'g', 'l', 'ml', 't', 'm3', 'pcs', 'h')),
  -- Pre-harvest interval (days between application and harvest) and re-entry interval (hours).
  phi_days             integer CHECK (phi_days IS NULL OR phi_days BETWEEN 0 AND 365),
  reentry_hours        integer CHECK (reentry_hours IS NULL OR reentry_hours BETWEEN 0 AND 720),
  notes                text CHECK (char_length(notes) <= 2000),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by           uuid NOT NULL REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX products_name_uq ON products (org_id, lower(name));
CREATE TRIGGER products_updated_at BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE activities (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id           uuid NOT NULL,
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  supersedes_id      uuid REFERENCES activities(id),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  parcel_id          uuid NOT NULL REFERENCES parcels(id),
  crop_season_id     uuid REFERENCES crop_seasons(id),
  type               text NOT NULL CHECK (type IN (
                       'spraying', 'fertilization', 'irrigation', 'pruning', 'harvesting', 'planting',
                       'weed_control', 'pest_management', 'disease_management', 'soil_preparation',
                       'machinery', 'other')),
  custom_type        text CHECK (char_length(custom_type) <= 100),
  started_at         timestamptz NOT NULL,
  ended_at           timestamptz,
  -- What was treated: the whole parcel, part of it (geometry, clipped to the parcel), or trees.
  target             text NOT NULL DEFAULT 'whole_parcel' CHECK (target IN ('whole_parcel', 'area', 'trees')),
  area_geom          geometry(MultiPolygon, 4326),
  area_m2            numeric(14, 2) NOT NULL CHECK (area_m2 >= 0),
  plant_count        integer NOT NULL DEFAULT 0 CHECK (plant_count >= 0),
  responsible_user_id uuid REFERENCES users(id),
  performed_by       text CHECK (char_length(performed_by) <= 200),
  -- Labour, machinery or contractor cost (product costs are on the product lines).
  cost_minor         bigint CHECK (cost_minor IS NULL OR cost_minor >= 0),
  currency           char(3) NOT NULL DEFAULT 'EUR',
  -- Weather at the time, as observed: {temperatureC, windKmh, humidityPct, conditions}.
  weather            jsonb,
  weather_source     text CHECK (weather_source IN ('manual')),
  -- Harvest output.
  harvest_quantity   numeric(14, 3) CHECK (harvest_quantity IS NULL OR harvest_quantity >= 0),
  harvest_unit       text CHECK (harvest_unit IN ('kg', 't', 'l', 'pcs', 'crates')),
  harvest_quality    text CHECK (char_length(harvest_quality) <= 500),
  notes              text CHECK (char_length(notes) <= 5000),
  status             text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'superseded', 'voided')),
  correction_reason  text CHECK (char_length(correction_reason) <= 1000),
  voided_reason      text CHECK (char_length(voided_reason) <= 1000),
  voided_by          uuid REFERENCES users(id),
  voided_at          timestamptz,
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  CHECK ((target = 'area') = (area_geom IS NOT NULL)),
  CHECK (type = 'harvesting' OR (harvest_quantity IS NULL AND harvest_unit IS NULL)),
  CHECK ((harvest_quantity IS NULL) = (harvest_unit IS NULL)),
  CHECK ((version = 1) = (supersedes_id IS NULL)),
  CHECK (version = 1 OR correction_reason IS NOT NULL),
  CHECK ((status = 'voided') = (voided_at IS NOT NULL AND voided_by IS NOT NULL AND voided_reason IS NOT NULL))
);
-- One current (recorded or voided) version per chain; superseded versions are history.
CREATE UNIQUE INDEX activities_chain_current_uq ON activities (chain_id) WHERE status <> 'superseded';
CREATE UNIQUE INDEX activities_chain_version_uq ON activities (chain_id, version);
CREATE INDEX activities_parcel_idx ON activities (org_id, parcel_id, started_at DESC) WHERE status = 'recorded';
CREATE INDEX activities_org_idx ON activities (org_id, started_at DESC) WHERE status = 'recorded';
CREATE INDEX activities_area_idx ON activities USING gist (area_geom);

CREATE TABLE activity_products (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               uuid NOT NULL REFERENCES organizations(id),
  activity_id          uuid NOT NULL REFERENCES activities(id),
  product_id           uuid NOT NULL REFERENCES products(id),
  position             integer NOT NULL DEFAULT 1,
  quantity             numeric(14, 3) NOT NULL CHECK (quantity >= 0),
  unit                 text NOT NULL CHECK (unit IN ('kg', 'g', 'l', 'ml', 't', 'm3', 'pcs', 'h')),
  rate                 numeric(14, 4) CHECK (rate IS NULL OR rate >= 0),
  rate_unit            text CHECK (rate_unit IN (
                         'kg_per_stremma', 'l_per_stremma', 'kg_per_ha', 'l_per_ha', 'g_per_100l', 'ml_per_100l',
                         'kg_per_tree', 'l_per_tree', 'm3_per_stremma')),
  cost_minor           bigint CHECK (cost_minor IS NULL OR cost_minor >= 0),
  -- Snapshot of the product at the time of use.
  product_name         text NOT NULL,
  product_kind         text NOT NULL,
  active_ingredient    text,
  authorization_number text,
  phi_days             integer,
  reentry_hours        integer,
  CHECK ((rate IS NULL) = (rate_unit IS NULL))
);
CREATE INDEX activity_products_activity_idx ON activity_products (activity_id);
CREATE INDEX activity_products_product_idx ON activity_products (product_id);

CREATE TABLE activity_plants (
  activity_id uuid NOT NULL REFERENCES activities(id),
  plant_id    uuid NOT NULL REFERENCES plants(id),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  PRIMARY KEY (activity_id, plant_id)
);
CREATE INDEX activity_plants_plant_idx ON activity_plants (plant_id);

CREATE TABLE attachments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  -- What it is attached to. For activities this is the chain_id, so it survives corrections.
  entity_type  text NOT NULL CHECK (entity_type IN ('activity')),
  entity_id    uuid NOT NULL,
  parcel_id    uuid REFERENCES parcels(id),
  kind         text NOT NULL CHECK (kind IN ('photo', 'document')),
  file_name    text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes   bigint NOT NULL CHECK (size_bytes > 0),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key  text NOT NULL UNIQUE,
  width        integer,
  height       integer,
  caption      text CHECK (char_length(caption) <= 500),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  removed_by   uuid REFERENCES users(id),
  removed_at   timestamptz,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'removed') = (removed_at IS NOT NULL))
);
CREATE INDEX attachments_entity_idx ON attachments (entity_type, entity_id) WHERE status = 'active';
CREATE INDEX attachments_parcel_idx ON attachments (parcel_id, created_at DESC) WHERE status = 'active';

-- Same-organization checks, once per statement (a harvest can list thousands of trees).
-- Run as the owner so the checks look rows up by key regardless of row security.
CREATE OR REPLACE FUNCTION activities_same_org_stmt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM new_rows n
    LEFT JOIN parcels p ON p.id = n.parcel_id AND p.org_id = n.org_id
    LEFT JOIN crop_seasons s ON s.id = n.crop_season_id AND s.org_id = n.org_id AND s.parcel_id = n.parcel_id
    LEFT JOIN activities prev ON prev.id = n.supersedes_id AND prev.org_id = n.org_id AND prev.chain_id = n.chain_id
    WHERE p.id IS NULL
       OR (n.crop_season_id IS NOT NULL AND s.id IS NULL)
       OR (n.supersedes_id IS NOT NULL AND prev.id IS NULL)
       OR (n.supersedes_id IS NULL AND n.chain_id <> n.id)
  ) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION activity_products_same_org_stmt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM new_rows n
    LEFT JOIN activities a ON a.id = n.activity_id AND a.org_id = n.org_id
    LEFT JOIN products pr ON pr.id = n.product_id AND pr.org_id = n.org_id
    WHERE a.id IS NULL OR pr.id IS NULL
  ) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION activity_plants_same_org_stmt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM new_rows n
    LEFT JOIN activities a ON a.id = n.activity_id AND a.org_id = n.org_id
    LEFT JOIN plants pl ON pl.id = n.plant_id AND pl.org_id = n.org_id AND pl.parcel_id = a.parcel_id
    WHERE a.id IS NULL OR pl.id IS NULL
  ) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION attachments_same_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.entity_type = 'activity' AND NOT EXISTS (
    SELECT 1 FROM activities a
    WHERE a.chain_id = NEW.entity_id AND a.org_id = NEW.org_id AND a.parcel_id IS NOT DISTINCT FROM NEW.parcel_id
  ) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER activities_same_org_ins AFTER INSERT ON activities
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION activities_same_org_stmt();
CREATE TRIGGER activity_products_same_org_ins AFTER INSERT ON activity_products
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION activity_products_same_org_stmt();
CREATE TRIGGER activity_plants_same_org_ins AFTER INSERT ON activity_plants
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION activity_plants_same_org_stmt();
CREATE TRIGGER attachments_same_org BEFORE INSERT ON attachments
  FOR EACH ROW EXECUTE FUNCTION attachments_same_org();

-- An activity's content can never change after it is written: only its status can move
-- from recorded to superseded or voided. Corrections are new rows.
CREATE OR REPLACE FUNCTION activities_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'recorded' THEN
    RAISE EXCEPTION 'activity history cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'voided_reason', 'voided_by', 'voided_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'voided_reason', 'voided_by', 'voided_at']) THEN
    RAISE EXCEPTION 'activities are corrected by adding a new version, not edited' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER activities_immutable BEFORE UPDATE ON activities FOR EACH ROW EXECUTE FUNCTION activities_immutable();

-- Security: same model as before. No DELETE; lines, trees and versions are insert-only.
GRANT SELECT, INSERT, UPDATE ON products, attachments TO agroos_app;
GRANT SELECT, INSERT, UPDATE (status, voided_reason, voided_by, voided_at) ON activities TO agroos_app;
GRANT SELECT, INSERT ON activity_products, activity_plants TO agroos_app;

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_plants ENABLE ROW LEVEL SECURITY;
ALTER TABLE attachments ENABLE ROW LEVEL SECURITY;
CREATE POLICY products_org ON products FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY activities_org ON activities FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY activity_products_org ON activity_products FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY activity_plants_org ON activity_plants FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY attachments_org ON attachments FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- Passport: activities, production and costs can now be shown and shared.
ALTER TABLE passport_shares DROP CONSTRAINT passport_shares_sections_check;
ALTER TABLE passport_shares ADD CONSTRAINT passport_shares_sections_check CHECK (
  cardinality(sections) > 0
  AND sections <@ ARRAY['location', 'cadastre', 'notes', 'crops', 'trees', 'tree_positions', 'timeline',
                        'activities', 'production', 'costs']
);

-- Recipients read a shared photo only through this check (no view is counted).
CREATE OR REPLACE FUNCTION app_share_scope(p_share_id uuid)
RETURNS TABLE (org_id uuid, parcel_id uuid, sections text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.org_id, s.parcel_id, s.sections
  FROM passport_shares s
  JOIN users me ON me.id = app_user_id() AND me.email = s.grantee_email
  JOIN organizations o ON o.id = s.org_id AND o.status = 'active'
  JOIN parcels p ON p.id = s.parcel_id AND p.status = 'active'
  WHERE s.id = p_share_id AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
$$;
REVOKE ALL ON FUNCTION app_share_scope(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_share_scope(uuid) TO agroos_app;
