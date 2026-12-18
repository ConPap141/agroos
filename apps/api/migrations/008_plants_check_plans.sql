-- 008: keep the same-organization checks of 007 fast regardless of table statistics.
-- Run as the table owner, the checks see rows without the per-organization row filter, so each
-- reference is looked up by its primary key. Under the app role the filter made the planner
-- misjudge the row count and compare every new row with every tree (minutes for 20,000 trees).
-- The checks only read and compare ids; they return nothing to the caller.

ALTER FUNCTION plants_same_org_stmt() SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION plant_events_same_org_stmt() SECURITY DEFINER SET search_path = public, pg_temp;
