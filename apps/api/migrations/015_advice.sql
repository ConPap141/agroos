-- 015: agronomist advice. An agronomist (a member with the Agronomist role) writes a recommendation for a parcel;
-- the farm answers in a conversation, acknowledges, completes or declines it, or turns it into planned work.
-- The conversation is append-only: status changes are recorded in it, so the history is complete.

CREATE TABLE advice (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  parcel_id   uuid NOT NULL REFERENCES parcels(id),
  title       text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body        text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  priority    text NOT NULL DEFAULT 'info' CHECK (priority IN ('info', 'important', 'urgent')),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'done', 'declined', 'withdrawn')),
  due_date    date,
  task_id     uuid REFERENCES tasks(id),
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz,
  CHECK ((status IN ('done', 'declined', 'withdrawn')) = (closed_at IS NOT NULL))
);
CREATE INDEX advice_org_idx ON advice (org_id, created_at DESC);
CREATE INDEX advice_parcel_idx ON advice (parcel_id, created_at DESC);
CREATE INDEX advice_active_idx ON advice (org_id, priority, created_at DESC) WHERE status IN ('open', 'acknowledged');
CREATE TRIGGER advice_updated_at BEFORE UPDATE ON advice FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE advice_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  advice_id  uuid NOT NULL REFERENCES advice(id),
  kind       text NOT NULL CHECK (kind IN ('comment', 'status')),
  status     text CHECK (status IN ('acknowledged', 'done', 'declined', 'withdrawn')),
  body       text CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_by uuid NOT NULL REFERENCES users(id),
  -- clock_timestamp, not now(): messages written in one transaction keep their order.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind = 'status') = (status IS NOT NULL)),
  CHECK (kind = 'status' OR body IS NOT NULL)
);
CREATE INDEX advice_messages_idx ON advice_messages (advice_id, created_at);

CREATE OR REPLACE FUNCTION advice_same_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM parcels p WHERE p.id = NEW.parcel_id AND p.org_id = NEW.org_id)
     OR (NEW.task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = NEW.task_id AND t.org_id = NEW.org_id)) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER advice_same_org BEFORE INSERT OR UPDATE OF org_id, parcel_id, task_id ON advice
  FOR EACH ROW EXECUTE FUNCTION advice_same_org();

CREATE OR REPLACE FUNCTION advice_messages_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'advice messages are append-only' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM advice a WHERE a.id = NEW.advice_id AND a.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER advice_messages_guard BEFORE INSERT OR UPDATE OR DELETE ON advice_messages
  FOR EACH ROW EXECUTE FUNCTION advice_messages_guard();

GRANT SELECT, INSERT, UPDATE ON advice TO agroos_app;
GRANT SELECT, INSERT ON advice_messages TO agroos_app;
ALTER TABLE advice ENABLE ROW LEVEL SECURITY;
ALTER TABLE advice_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY advice_org ON advice FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY advice_messages_org ON advice_messages FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
