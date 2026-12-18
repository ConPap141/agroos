-- Sync for the mobile app: every table the phone downloads can be read "changed since".

-- Activities get a change time. Their content stays immutable; only status changes move it.
ALTER TABLE activities ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

CREATE OR REPLACE FUNCTION activities_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'recorded' THEN
    RAISE EXCEPTION 'activity history cannot be changed' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'voided_reason', 'voided_by', 'voided_at', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'voided_reason', 'voided_by', 'voided_at', 'updated_at']) THEN
    RAISE EXCEPTION 'activities are corrected by adding a new version, not edited' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER activities_updated_at BEFORE UPDATE ON activities FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Keyset paging by (updated_at, id) inside one organization.
CREATE INDEX parcels_sync_idx ON parcels (org_id, updated_at, id);
CREATE INDEX plants_sync_idx ON plants (org_id, updated_at, id);
CREATE INDEX activities_sync_idx ON activities (org_id, updated_at, id);
CREATE INDEX products_sync_idx ON products (org_id, updated_at, id);
CREATE INDEX crop_seasons_sync_idx ON crop_seasons (org_id, updated_at, id);
