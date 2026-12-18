-- 006: individual tree and plant registry (spec Part 7).
--
-- plants             : one row per tree/plant, a GPS point, a human code and a QR token.
-- plant_events       : the plant's own history (health checks, moves, removal). Append-only.
-- plant_groups(+members): user-defined groups (e.g. "Row 3", "Young trees").
-- org_plant_counters : allocates readable codes (T-000001) without gaps or collisions.

CREATE TABLE org_plant_counters (
  org_id     uuid PRIMARY KEY REFERENCES organizations(id),
  next_value bigint NOT NULL DEFAULT 1
);

CREATE TABLE plants (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  parcel_id           uuid NOT NULL REFERENCES parcels(id),
  crop_season_id      uuid REFERENCES crop_seasons(id),
  variety_id          uuid REFERENCES crop_varieties(id),
  code                text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 40),
  qr_token            text NOT NULL UNIQUE CHECK (qr_token ~ '^[A-Za-z0-9_-]{16,64}$'),
  location            geometry(Point, 4326) NOT NULL,
  location_source     text NOT NULL CHECK (location_source IN ('gps', 'map', 'imported', 'generated', 'detected')),
  location_accuracy_m numeric(8, 2) CHECK (location_accuracy_m IS NULL OR location_accuracy_m >= 0),
  -- Future AI detection: detected trees wait for a person to confirm them.
  review_status       text NOT NULL DEFAULT 'confirmed' CHECK (review_status IN ('confirmed', 'pending_review', 'rejected')),
  planting_date       date,
  estimated_age_years integer CHECK (estimated_age_years IS NULL OR estimated_age_years BETWEEN 0 AND 3000),
  health_status       text NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('healthy', 'attention', 'sick', 'dead', 'unknown')),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  removed_on          date,
  removed_reason      text CHECK (char_length(removed_reason) <= 500),
  notes               text CHECK (char_length(notes) <= 5000),
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, code),
  CHECK ((status = 'removed') = (removed_on IS NOT NULL))
);
CREATE INDEX plants_location_idx ON plants USING gist (location);
CREATE INDEX plants_parcel_idx ON plants (org_id, parcel_id) WHERE status = 'active';
CREATE INDEX plants_health_idx ON plants (parcel_id, health_status) WHERE status = 'active';
CREATE TRIGGER plants_updated_at BEFORE UPDATE ON plants FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE plant_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  plant_id      uuid NOT NULL REFERENCES plants(id),
  type          text NOT NULL CHECK (type IN ('registered', 'health_check', 'moved', 'updated', 'removed', 'note')),
  health_status text CHECK (health_status IN ('healthy', 'attention', 'sick', 'dead', 'unknown')),
  note          text CHECK (char_length(note) <= 2000),
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_on   date NOT NULL DEFAULT current_date,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX plant_events_plant_idx ON plant_events (plant_id, recorded_on DESC, created_at DESC);

CREATE TABLE plant_groups (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  parcel_id  uuid REFERENCES parcels(id),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX plant_groups_name_uq ON plant_groups (org_id, coalesce(parcel_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));

CREATE TABLE plant_group_members (
  group_id uuid NOT NULL REFERENCES plant_groups(id),
  plant_id uuid NOT NULL REFERENCES plants(id),
  org_id   uuid NOT NULL REFERENCES organizations(id),
  PRIMARY KEY (group_id, plant_id)
);
CREATE INDEX plant_group_members_plant_idx ON plant_group_members (plant_id);

-- Every child row must belong to the same organization as what it points at.
CREATE OR REPLACE FUNCTION plants_same_org() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'plants' THEN
    PERFORM 1 FROM parcels WHERE id = NEW.parcel_id AND org_id = NEW.org_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501'; END IF;
    IF NEW.crop_season_id IS NOT NULL THEN
      PERFORM 1 FROM crop_seasons WHERE id = NEW.crop_season_id AND org_id = NEW.org_id AND parcel_id = NEW.parcel_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'crop season belongs to another parcel' USING ERRCODE = '42501'; END IF;
    END IF;
    IF NEW.variety_id IS NOT NULL THEN
      PERFORM 1 FROM crop_varieties WHERE id = NEW.variety_id AND (org_id IS NULL OR org_id = NEW.org_id);
      IF NOT FOUND THEN RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501'; END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'plant_events' THEN
    PERFORM 1 FROM plants WHERE id = NEW.plant_id AND org_id = NEW.org_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501'; END IF;
  ELSIF TG_TABLE_NAME = 'plant_group_members' THEN
    PERFORM 1 FROM plants p JOIN plant_groups g ON g.id = NEW.group_id AND g.org_id = NEW.org_id
    WHERE p.id = NEW.plant_id AND p.org_id = NEW.org_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501'; END IF;
  ELSIF TG_TABLE_NAME = 'plant_groups' AND NEW.parcel_id IS NOT NULL THEN
    PERFORM 1 FROM parcels WHERE id = NEW.parcel_id AND org_id = NEW.org_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER plants_same_org BEFORE INSERT OR UPDATE OF parcel_id, crop_season_id, variety_id, org_id ON plants
  FOR EACH ROW EXECUTE FUNCTION plants_same_org();
CREATE TRIGGER plant_events_same_org BEFORE INSERT ON plant_events FOR EACH ROW EXECUTE FUNCTION plants_same_org();
CREATE TRIGGER plant_group_members_same_org BEFORE INSERT ON plant_group_members FOR EACH ROW EXECUTE FUNCTION plants_same_org();
CREATE TRIGGER plant_groups_same_org BEFORE INSERT ON plant_groups FOR EACH ROW EXECUTE FUNCTION plants_same_org();

-- Security: no DELETE except group membership (removing a tree from a group is not history).
GRANT SELECT, INSERT, UPDATE ON plants, org_plant_counters, plant_groups TO agroos_app;
GRANT SELECT, INSERT ON plant_events TO agroos_app;
GRANT SELECT, INSERT, DELETE ON plant_group_members TO agroos_app;

ALTER TABLE plants ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE plant_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_plant_counters ENABLE ROW LEVEL SECURITY;

CREATE POLICY plants_tenant ON plants FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY plant_events_tenant ON plant_events FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY plant_groups_tenant ON plant_groups FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY plant_group_members_tenant ON plant_group_members FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY org_plant_counters_tenant ON org_plant_counters FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- A QR label is scanned before we know which organization it belongs to. This returns
-- only the ids, and only when the caller is an active member of that organization.
CREATE OR REPLACE FUNCTION app_resolve_plant_qr(p_token text, p_user_id uuid)
RETURNS TABLE (org_id uuid, plant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.org_id, p.id
  FROM plants p
  JOIN memberships m ON m.org_id = p.org_id AND m.user_id = p_user_id AND m.status = 'active'
  JOIN organizations o ON o.id = p.org_id AND o.status = 'active'
  WHERE p.qr_token = p_token
$$;
REVOKE ALL ON FUNCTION app_resolve_plant_qr(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_resolve_plant_qr(text, uuid) TO agroos_app;
