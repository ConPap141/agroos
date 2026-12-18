-- Runs once when the local Docker database is first created.
-- Two roles:
--   agroos_owner : owns the schema, runs migrations. Never used by the API at runtime.
--   agroos_app   : used by the API. Not the table owner, so row-level security applies to it.
-- Development passwords only. Use strong secrets in every other environment.

CREATE ROLE agroos_owner LOGIN PASSWORD 'devowner';
CREATE ROLE agroos_app LOGIN PASSWORD 'devapp';

CREATE DATABASE agroos OWNER agroos_owner;
CREATE DATABASE agroos_test OWNER agroos_owner;

\c agroos
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
GRANT CONNECT ON DATABASE agroos TO agroos_app;

\c agroos_test
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
GRANT CONNECT ON DATABASE agroos_test TO agroos_app;
