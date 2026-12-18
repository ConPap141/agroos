-- 004: farms, parcels, boundary versions and cadastral references.
--
-- Spec Part 5 keeps these concepts apart, and so do the tables:
--   * agricultural parcel (parcels)            : the unit the farmer manages
--   * physical boundary (parcel_boundary_versions): geometry, versioned, never overwritten
--   * cadastral reference (cadastral_references): legal register number (KAEK), linked many-to-many
--   * ownership / legal interest               : a later migration (property_interests)
--
-- Geometry is stored in EPSG:4326 (WGS84). Areas and perimeters are computed on
-- the spheroid (geography), which is accurate in Greece and everywhere else.

CREATE TABLE farms (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  region     text CHECK (char_length(region) <= 200),
  notes      text CHECK (char_length(notes) <= 5000),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX farms_org_name_uq ON farms (org_id, lower(name)) WHERE status = 'active';
CREATE TRIGGER farms_updated_at BEFORE UPDATE ON farms FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE parcels (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                      uuid NOT NULL REFERENCES organizations(id),
  farm_id                     uuid NOT NULL REFERENCES farms(id),
  code                        text CHECK (char_length(code) <= 50),
  name                        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  notes                       text CHECK (char_length(notes) <= 5000),
  status                      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  current_boundary_version_id uuid,
  created_by                  uuid NOT NULL REFERENCES users(id),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX parcels_org_code_uq ON parcels (org_id, code) WHERE code IS NOT NULL AND status = 'active';
CREATE INDEX parcels_org_farm_idx ON parcels (org_id, farm_id) WHERE status = 'active';
CREATE INDEX parcels_org_name_idx ON parcels (org_id, lower(name));
CREATE TRIGGER parcels_updated_at BEFORE UPDATE ON parcels FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE parcel_boundary_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  parcel_id           uuid NOT NULL REFERENCES parcels(id),
  version             integer NOT NULL CHECK (version >= 1),
  geom                geometry(MultiPolygon, 4326) NOT NULL,
  area_m2             numeric(14, 2) NOT NULL,
  perimeter_m         numeric(12, 2) NOT NULL,
  source              text NOT NULL CHECK (source IN
                        ('drawn', 'imported_geojson', 'imported_kml', 'gps_survey', 'cadastre_official', 'other')),
  accuracy_m          numeric(8, 2) CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  verification_status text NOT NULL DEFAULT 'unverified'
                        CHECK (verification_status IN ('unverified', 'verified_by_user', 'verified_official')),
  note                text CHECK (char_length(note) <= 1000),
  supersedes_id       uuid REFERENCES parcel_boundary_versions(id),
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (parcel_id, version),
  -- A drawn or imported boundary can never be presented as legally verified.
  CHECK (verification_status <> 'verified_official' OR source = 'cadastre_official')
);
CREATE INDEX parcel_boundary_versions_geom_idx ON parcel_boundary_versions USING gist (geom);
CREATE INDEX parcel_boundary_versions_parcel_idx ON parcel_boundary_versions (parcel_id, version DESC);

ALTER TABLE parcels
  ADD CONSTRAINT parcels_current_boundary_fk
  FOREIGN KEY (current_boundary_version_id) REFERENCES parcel_boundary_versions(id)
  DEFERRABLE INITIALLY DEFERRED;

-- Validate geometry and compute measurements in the database, so no client can
-- store an invalid shape or a wrong area.
CREATE OR REPLACE FUNCTION parcel_boundary_prepare() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  reason text;
BEGIN
  IF ST_IsEmpty(NEW.geom) THEN
    RAISE EXCEPTION 'invalid_geometry: empty geometry' USING ERRCODE = '22023';
  END IF;
  IF NOT ST_IsValid(NEW.geom) THEN
    reason := ST_IsValidReason(NEW.geom);
    RAISE EXCEPTION 'invalid_geometry: %', reason USING ERRCODE = '22023';
  END IF;
  IF ST_XMin(NEW.geom) < -180 OR ST_XMax(NEW.geom) > 180 OR ST_YMin(NEW.geom) < -90 OR ST_YMax(NEW.geom) > 90 THEN
    RAISE EXCEPTION 'invalid_geometry: coordinates outside WGS84 range' USING ERRCODE = '22023';
  END IF;
  NEW.area_m2 := round(ST_Area(NEW.geom::geography)::numeric, 2);
  NEW.perimeter_m := round(ST_Perimeter(NEW.geom::geography)::numeric, 2);
  IF NEW.area_m2 < 1 THEN
    RAISE EXCEPTION 'invalid_geometry: area is smaller than 1 m²' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER parcel_boundary_prepare BEFORE INSERT ON parcel_boundary_versions
  FOR EACH ROW EXECUTE FUNCTION parcel_boundary_prepare();

CREATE TABLE cadastral_references (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  -- Greek KAEK (Κωδικός Αριθμός Εθνικού Κτηματολογίου): 12 characters.
  national_ref        text NOT NULL CHECK (national_ref ~ '^[0-9A-Z]{12}$'),
  municipality        text CHECK (char_length(municipality) <= 200),
  description         text CHECK (char_length(description) <= 1000),
  source              text NOT NULL DEFAULT 'user_provided'
                        CHECK (source IN ('user_provided', 'user_document', 'official_api')),
  verification_status text NOT NULL DEFAULT 'unverified'
                        CHECK (verification_status IN ('unverified', 'verified_official')),
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, national_ref),
  -- Only data obtained through an authorized official channel may be marked verified.
  CHECK (verification_status <> 'verified_official' OR source = 'official_api')
);

CREATE TABLE parcel_cadastral_links (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  parcel_id        uuid NOT NULL REFERENCES parcels(id),
  cadastral_ref_id uuid NOT NULL REFERENCES cadastral_references(id),
  valid_from       date NOT NULL DEFAULT current_date,
  valid_to         date,
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  ended_by         uuid REFERENCES users(id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX parcel_cadastral_links_active_uq ON parcel_cadastral_links (parcel_id, cadastral_ref_id) WHERE valid_to IS NULL;
CREATE INDEX parcel_cadastral_links_ref_idx ON parcel_cadastral_links (cadastral_ref_id);

-- Security: same model as 002. No DELETE; boundary versions are insert-only.
GRANT SELECT, INSERT, UPDATE ON farms, parcels, cadastral_references, parcel_cadastral_links TO agroos_app;
GRANT SELECT, INSERT ON parcel_boundary_versions TO agroos_app;

ALTER TABLE farms ENABLE ROW LEVEL SECURITY;
ALTER TABLE parcels ENABLE ROW LEVEL SECURITY;
ALTER TABLE parcel_boundary_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE cadastral_references ENABLE ROW LEVEL SECURITY;
ALTER TABLE parcel_cadastral_links ENABLE ROW LEVEL SECURITY;

CREATE POLICY farms_tenant ON farms FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY parcels_tenant ON parcels FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY parcel_boundary_versions_tenant ON parcel_boundary_versions FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY cadastral_references_tenant ON cadastral_references FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY parcel_cadastral_links_tenant ON parcel_cadastral_links FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- A child row must belong to the same organization as its parent.
CREATE OR REPLACE FUNCTION assert_same_org() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'parcels' THEN
    PERFORM 1 FROM farms WHERE id = NEW.farm_id AND org_id = NEW.org_id;
  ELSIF TG_TABLE_NAME = 'parcel_boundary_versions' THEN
    PERFORM 1 FROM parcels WHERE id = NEW.parcel_id AND org_id = NEW.org_id;
  ELSIF TG_TABLE_NAME = 'parcel_cadastral_links' THEN
    PERFORM 1 FROM parcels p JOIN cadastral_references c ON c.id = NEW.cadastral_ref_id AND c.org_id = NEW.org_id
    WHERE p.id = NEW.parcel_id AND p.org_id = NEW.org_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER parcels_same_org BEFORE INSERT OR UPDATE OF farm_id, org_id ON parcels
  FOR EACH ROW EXECUTE FUNCTION assert_same_org();
CREATE TRIGGER parcel_boundary_versions_same_org BEFORE INSERT ON parcel_boundary_versions
  FOR EACH ROW EXECUTE FUNCTION assert_same_org();
CREATE TRIGGER parcel_cadastral_links_same_org BEFORE INSERT ON parcel_cadastral_links
  FOR EACH ROW EXECUTE FUNCTION assert_same_org();
