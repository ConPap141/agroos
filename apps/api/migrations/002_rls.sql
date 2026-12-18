-- 002: row-level security and least-privilege grants for the API role.
--
-- The API sets two transaction-local settings on every request:
--   app.user_id : the caller's users.id
--   app.org_id  : the organization in the URL (after membership is verified)
-- Policies below make it impossible for the API role to read or write another
-- tenant's rows, even if application code has a bug.

CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_org_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.org_id', true), '')::uuid
$$;

GRANT USAGE ON SCHEMA public TO agroos_app;

-- Global reference data: read-only for the API.
GRANT SELECT ON subscription_plans, permissions, role_permissions TO agroos_app;

-- Tenant data: no DELETE anywhere. Removal is a status change, so history survives.
GRANT SELECT, UPDATE ON users TO agroos_app;
GRANT SELECT, INSERT, UPDATE ON organizations, org_subscriptions, roles, memberships, invitations TO agroos_app;
GRANT SELECT, INSERT ON audit_events TO agroos_app;

ALTER TABLE users             ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations     ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles             ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships       ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations       ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events      ENABLE ROW LEVEL SECURITY;

-- memberships: a user sees their own memberships (to list their orgs) and all
-- memberships of the organization currently in scope.
CREATE POLICY memberships_select ON memberships FOR SELECT TO agroos_app
  USING (org_id = app_org_id() OR user_id = app_user_id());
CREATE POLICY memberships_insert ON memberships FOR INSERT TO agroos_app
  WITH CHECK (org_id = app_org_id());
CREATE POLICY memberships_update ON memberships FOR UPDATE TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- users: yourself, plus members of the organization in scope.
CREATE POLICY users_select ON users FOR SELECT TO agroos_app
  USING (
    id = app_user_id()
    OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.org_id = app_org_id())
  );
CREATE POLICY users_update ON users FOR UPDATE TO agroos_app
  USING (id = app_user_id()) WITH CHECK (id = app_user_id());

-- organizations: the one in scope, or any you are an active member of (read only).
CREATE POLICY organizations_select ON organizations FOR SELECT TO agroos_app
  USING (
    id = app_org_id()
    OR EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.org_id = organizations.id AND m.user_id = app_user_id() AND m.status = 'active'
    )
  );
CREATE POLICY organizations_insert ON organizations FOR INSERT TO agroos_app
  WITH CHECK (id = app_org_id() AND created_by = app_user_id());
CREATE POLICY organizations_update ON organizations FOR UPDATE TO agroos_app
  USING (id = app_org_id()) WITH CHECK (id = app_org_id());

CREATE POLICY org_subscriptions_all ON org_subscriptions FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

CREATE POLICY roles_select ON roles FOR SELECT TO agroos_app
  USING (org_id IS NULL OR org_id = app_org_id());
CREATE POLICY roles_insert ON roles FOR INSERT TO agroos_app
  WITH CHECK (org_id = app_org_id());
CREATE POLICY roles_update ON roles FOR UPDATE TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

CREATE POLICY invitations_all ON invitations FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

CREATE POLICY audit_select ON audit_events FOR SELECT TO agroos_app
  USING (org_id = app_org_id());
CREATE POLICY audit_insert ON audit_events FOR INSERT TO agroos_app
  WITH CHECK (org_id = app_org_id() OR (org_id IS NULL AND actor_user_id = app_user_id()));

-- Narrow SECURITY DEFINER entry points for the two lookups that cannot be
-- tenant-scoped in advance. They return the minimum needed and nothing more.

-- Map a verified identity-provider subject to a users row (create on first login).
CREATE OR REPLACE FUNCTION app_resolve_user(p_auth_user_id text, p_email text)
RETURNS users
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  result users;
BEGIN
  INSERT INTO users (auth_user_id, email)
  VALUES (p_auth_user_id, lower(p_email))
  ON CONFLICT (auth_user_id) DO UPDATE
    SET email = EXCLUDED.email
    WHERE users.email IS DISTINCT FROM EXCLUDED.email
  RETURNING * INTO result;

  IF result.id IS NULL THEN
    SELECT * INTO result FROM users WHERE auth_user_id = p_auth_user_id;
  END IF;
  RETURN result;
END $$;

-- Find an invitation by token hash so the invitee (not yet a member) can accept it.
CREATE OR REPLACE FUNCTION app_find_invitation(p_token_hash bytea)
RETURNS TABLE (id uuid, org_id uuid, email text, role_id uuid,
               expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.id, i.org_id, i.email, i.role_id, i.expires_at, i.accepted_at, i.revoked_at
  FROM invitations i
  WHERE i.token_hash = p_token_hash
$$;

REVOKE ALL ON FUNCTION app_resolve_user(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_find_invitation(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_resolve_user(text, text) TO agroos_app;
GRANT EXECUTE ON FUNCTION app_find_invitation(bytea) TO agroos_app;
