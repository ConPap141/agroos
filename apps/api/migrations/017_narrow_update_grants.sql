-- 017: the app role may change only the columns the API actually writes.
--
-- Before this, agroos_app could UPDATE every column of users (including is_platform_admin and
-- auth_user_id) and of org_subscriptions (plan and limits). Row-Level Security limited it to the
-- caller's own row, but a bug in a query could still have let a user raise their own privileges
-- or change their plan. Now:
--   users             : full_name, locale, area_unit (PATCH /me), plus mfa_enabled if it exists.
--                       Email sync on sign-in runs inside app_resolve_user (SECURITY DEFINER).
--   org_subscriptions : no UPDATE. Plan changes go through the owner connection (db:set-plan),
--                       and later through billing.
-- updated_at is still set by the triggers; triggers do not need a column grant.

REVOKE UPDATE ON users FROM agroos_app;
GRANT UPDATE (full_name, locale, area_unit) ON users TO agroos_app;

-- mfa_enabled comes from the two-step verification change (016_mfa_required.sql). Grant it here
-- when that migration ran first; that migration must also grant it if it runs after this one.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'mfa_enabled'
  ) THEN
    GRANT UPDATE (mfa_enabled) ON users TO agroos_app;
  END IF;
END $$;

REVOKE UPDATE ON org_subscriptions FROM agroos_app;
