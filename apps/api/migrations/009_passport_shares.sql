-- 009: sharing a parcel's Digital Field Passport with people outside the organization
-- (agronomists, advisers, buyers). A share names a person by email and lists the passport
-- sections they may see. It never makes them a member and never allows changes.
--
-- The passport itself is not stored: it is assembled from the live records on every view,
-- so a shared passport can never drift from the source data.

CREATE TABLE passport_shares (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  parcel_id      uuid NOT NULL REFERENCES parcels(id),
  grantee_email  text NOT NULL CHECK (grantee_email = lower(grantee_email) AND char_length(grantee_email) <= 320),
  sections       text[] NOT NULL CHECK (
                   cardinality(sections) > 0
                   AND sections <@ ARRAY['location', 'cadastre', 'notes', 'crops', 'trees', 'tree_positions', 'timeline']
                 ),
  message        text CHECK (char_length(message) <= 1000),
  expires_at     timestamptz,
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_by     uuid REFERENCES users(id),
  view_count     integer NOT NULL DEFAULT 0,
  last_viewed_at timestamptz,
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
-- One live share per parcel and person; change it instead of adding another.
CREATE UNIQUE INDEX passport_shares_live_uq ON passport_shares (parcel_id, grantee_email) WHERE revoked_at IS NULL;
CREATE INDEX passport_shares_grantee_idx ON passport_shares (grantee_email) WHERE revoked_at IS NULL;
CREATE INDEX passport_shares_org_idx ON passport_shares (org_id, parcel_id);
CREATE TRIGGER passport_shares_updated_at BEFORE UPDATE ON passport_shares FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The parcel must belong to the share's organization.
CREATE OR REPLACE FUNCTION passport_shares_same_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM parcels p WHERE p.id = NEW.parcel_id AND p.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER passport_shares_same_org BEFORE INSERT OR UPDATE OF org_id, parcel_id ON passport_shares
  FOR EACH ROW EXECUTE FUNCTION passport_shares_same_org();

-- Members of the organization manage its shares. No DELETE: revoking keeps the record.
GRANT SELECT, INSERT, UPDATE ON passport_shares TO agroos_app;
ALTER TABLE passport_shares ENABLE ROW LEVEL SECURITY;
CREATE POLICY passport_shares_org ON passport_shares FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- The recipient is not a member, so they reach their shares only through these two
-- functions. Both identify the recipient from app.user_id (set by the API from the verified
-- sign-in token), never from a parameter, so nobody can ask for someone else's shares.

-- Live shares addressed to the signed-in user.
CREATE OR REPLACE FUNCTION app_my_shares()
RETURNS TABLE (
  id uuid, org_name text, parcel_id uuid, parcel_name text, parcel_code text, farm_name text,
  shared_by text, sections text[], message text, expires_at timestamptz, created_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, o.name, p.id, p.name, p.code, f.name, coalesce(nullif(u.full_name, ''), u.email),
         s.sections, s.message, s.expires_at, s.created_at
  FROM users me
  JOIN passport_shares s ON s.grantee_email = me.email AND s.revoked_at IS NULL
                         AND (s.expires_at IS NULL OR s.expires_at > now())
  JOIN organizations o ON o.id = s.org_id AND o.status = 'active'
  JOIN parcels p ON p.id = s.parcel_id AND p.status = 'active'
  JOIN farms f ON f.id = p.farm_id
  LEFT JOIN users u ON u.id = s.created_by
  WHERE me.id = app_user_id()
  ORDER BY s.created_at DESC
$$;

-- Opens one share for viewing: returns its scope and counts the view, or nothing if the
-- share does not exist, is not addressed to the caller, was revoked or has expired.
CREATE OR REPLACE FUNCTION app_open_share(p_share_id uuid)
RETURNS TABLE (org_id uuid, parcel_id uuid, sections text[], expires_at timestamptz, shared_by text, message text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY
  UPDATE passport_shares s
     SET view_count = s.view_count + 1, last_viewed_at = now()
    FROM users me, organizations o, parcels p, users u
   WHERE s.id = p_share_id
     AND me.id = app_user_id() AND s.grantee_email = me.email
     AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
     AND o.id = s.org_id AND o.status = 'active'
     AND p.id = s.parcel_id AND p.status = 'active'
     AND u.id = s.created_by
  RETURNING s.org_id, s.parcel_id, s.sections, s.expires_at, coalesce(nullif(u.full_name, ''), u.email), s.message;
END $$;

REVOKE ALL ON FUNCTION app_my_shares() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_open_share(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_my_shares() TO agroos_app;
GRANT EXECUTE ON FUNCTION app_open_share(uuid) TO agroos_app;

-- Passport timeline: plant history is read per parcel.
CREATE INDEX plant_events_org_day_idx ON plant_events (org_id, recorded_on DESC);
