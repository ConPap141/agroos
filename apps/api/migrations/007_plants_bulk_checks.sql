-- 007: the same-organization checks of 006, done once per statement instead of once per row.
-- A 20,000-tree planting grid is a single INSERT; per-row triggers made it ~20x slower.
-- The guarantee is unchanged: any row pointing at another organization aborts the statement.

DROP TRIGGER plants_same_org ON plants;
DROP TRIGGER plant_events_same_org ON plant_events;

CREATE OR REPLACE FUNCTION plants_same_org_stmt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM new_rows n
    LEFT JOIN parcels p ON p.id = n.parcel_id AND p.org_id = n.org_id
    LEFT JOIN crop_seasons s ON s.id = n.crop_season_id AND s.org_id = n.org_id AND s.parcel_id = n.parcel_id
    LEFT JOIN crop_varieties v ON v.id = n.variety_id AND (v.org_id IS NULL OR v.org_id = n.org_id)
    WHERE p.id IS NULL
       OR (n.crop_season_id IS NOT NULL AND s.id IS NULL)
       OR (n.variety_id IS NOT NULL AND v.id IS NULL)
  ) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION plant_events_same_org_stmt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM new_rows n LEFT JOIN plants p ON p.id = n.plant_id AND p.org_id = n.org_id WHERE p.id IS NULL
  ) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER plants_same_org_ins AFTER INSERT ON plants
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION plants_same_org_stmt();
CREATE TRIGGER plants_same_org_upd AFTER UPDATE ON plants
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION plants_same_org_stmt();
CREATE TRIGGER plant_events_same_org_ins AFTER INSERT ON plant_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION plant_events_same_org_stmt();
