-- 012: planned work (tasks) with optional repetition and reminders.
--
-- A task is a job with a due date. Completing a repeating task closes it and creates the next
-- occurrence (the series_id ties them together), so history is never rewritten and the list of
-- open tasks stays short. Tasks are never deleted: they are done or cancelled.

CREATE TABLE tasks (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                uuid NOT NULL REFERENCES organizations(id),
  parcel_id             uuid REFERENCES parcels(id),
  title                 text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  activity_type         text CHECK (activity_type IN (
                          'spraying', 'fertilization', 'irrigation', 'pruning', 'harvesting', 'planting',
                          'weed_control', 'pest_management', 'disease_management', 'soil_preparation',
                          'machinery', 'other')),
  due_date              date NOT NULL,
  notes                 text CHECK (char_length(notes) <= 2000),
  assigned_to           uuid REFERENCES users(id),
  remind_days_before    integer NOT NULL DEFAULT 1 CHECK (remind_days_before BETWEEN 0 AND 30),
  -- {"every": 3, "unit": "week", "until": "2027-06-30"}; validated by the API.
  recurrence            jsonb CHECK (recurrence IS NULL OR jsonb_typeof(recurrence) = 'object'),
  series_id             uuid NOT NULL,
  status                text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  completed_on          date,
  completed_at          timestamptz,
  completed_by          uuid REFERENCES users(id),
  completed_activity_id uuid REFERENCES activities(id),
  next_task_id          uuid REFERENCES tasks(id),
  cancelled_reason      text CHECK (char_length(cancelled_reason) <= 500),
  created_by            uuid NOT NULL REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'done') = (completed_at IS NOT NULL))
);
CREATE INDEX tasks_open_idx ON tasks (org_id, due_date) WHERE status = 'open';
CREATE INDEX tasks_parcel_idx ON tasks (org_id, parcel_id, due_date);
CREATE INDEX tasks_series_idx ON tasks (series_id);
CREATE INDEX tasks_sync_idx ON tasks (org_id, updated_at, id);
CREATE TRIGGER tasks_updated_at BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- A task can only point at things of its own organization (checked as the owner, so it sees every row).
CREATE OR REPLACE FUNCTION tasks_same_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.parcel_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM parcels p WHERE p.id = NEW.parcel_id AND p.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  IF NEW.assigned_to IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM memberships m WHERE m.user_id = NEW.assigned_to AND m.org_id = NEW.org_id AND m.status = 'active') THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  IF NEW.completed_activity_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM activities a WHERE a.id = NEW.completed_activity_id AND a.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tasks_same_org_check BEFORE INSERT OR UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_same_org();

GRANT SELECT, INSERT, UPDATE ON tasks TO agroos_app;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
CREATE POLICY tasks_org ON tasks FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
