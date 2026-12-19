-- 019: permanent deletion of a parcel that was created by mistake.
--
-- The application role has no DELETE privilege anywhere (history is append-only), and that stays
-- true. Instead this one function, owned by the schema owner, removes a parcel together with only
-- its own boundary versions and cadastral links. Anything else recorded on the parcel (trees,
-- crops, activities, tasks, documents, passport shares, advice...) points at it with a foreign key,
-- so the delete fails and nothing is removed: such a parcel can only be archived.
-- It acts only on a parcel of the organization the caller is working in (app.org_id).

CREATE OR REPLACE FUNCTION app_delete_empty_parcel(p_parcel_id uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_org uuid := app_org_id();
BEGIN
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'no organization context' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM parcels WHERE id = p_parcel_id AND org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  DELETE FROM parcel_cadastral_links WHERE parcel_id = p_parcel_id AND org_id = v_org;
  UPDATE parcels SET current_boundary_version_id = NULL WHERE id = p_parcel_id;
  DELETE FROM parcel_boundary_versions WHERE parcel_id = p_parcel_id AND org_id = v_org;
  DELETE FROM parcels WHERE id = p_parcel_id AND org_id = v_org;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION app_delete_empty_parcel(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_delete_empty_parcel(uuid) TO agroos_app;
