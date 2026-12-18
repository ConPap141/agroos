import { Pool } from 'pg';
import { TEST_OWNER_URL } from './helpers';

/** Structural guarantees of the database that must never regress. */
const REFERENCE_TABLES = ['permissions', 'role_permissions', 'schema_migrations', 'spatial_ref_sys', 'subscription_plans'];

describe('database audit', () => {
  const pool = new Pool({ connectionString: TEST_OWNER_URL });
  afterAll(() => pool.end());

  it('every table holding customer data has row level security', async () => {
    const { rows } = await pool.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`,
    );
    const unprotected = rows.map((r) => r.relname).filter((t) => !REFERENCE_TABLES.includes(t));
    expect(unprotected).toEqual([]);
  });

  it('the application role cannot change reference tables', async () => {
    const { rows } = await pool.query(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
       WHERE grantee = 'agroos_app' AND table_schema = 'public' AND table_name = ANY($1)
         AND privilege_type <> 'SELECT'`,
      [REFERENCE_TABLES],
    );
    expect(rows).toEqual([]);
  });

  it('the application role can delete from no table except group membership', async () => {
    const { rows } = await pool.query(
      `SELECT table_name FROM information_schema.role_table_grants
       WHERE grantee = 'agroos_app' AND table_schema = 'public' AND privilege_type IN ('DELETE','TRUNCATE')`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(['plant_group_members']);
  });

  it('the application role does not own tables or bypass row level security', async () => {
    const role = await pool.query(`SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = 'agroos_app'`);
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
    const owned = await pool.query(
      `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = 'agroos_app'`,
    );
    expect(owned.rows[0].n).toBe(0);
  });

  it('SECURITY DEFINER functions pin their search_path', async () => {
    const { rows } = await pool.query(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prosecdef
         AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')`,
    );
    expect(rows.map((r) => r.proname)).toEqual([]);
  });
});
