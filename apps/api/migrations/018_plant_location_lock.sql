-- 018: lock a tree's position.
--
-- Once a tree is planted its position should not change by accident (a stray drag on the map,
-- a wrong tap on the phone). A locked tree can still be edited in every other way, but the API
-- refuses to move it until someone unlocks it. Locking and unlocking are recorded in the tree's
-- history and in the audit log like any other change.

ALTER TABLE plants ADD COLUMN location_locked boolean NOT NULL DEFAULT false;
