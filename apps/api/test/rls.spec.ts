import { Pool, PoolClient } from 'pg';
import { PERMISSIONS, ROLE_PERMISSIONS, SYSTEM_ROLES, formatArea, fromSquareMetres, toSquareMetres } from '@agroos/shared';
import { TEST_APP_URL, TEST_OWNER_URL } from './helpers';

/**
 * Database-level guarantees, tested directly against the restricted API role
 * (agroos_app) with no application code in between.
 */
describe('Row-level security (database layer)', () => {
  const owner = new Pool({ connectionString: TEST_OWNER_URL });
  const app = new Pool({ connectionString: TEST_APP_URL });
  let u1: string, u2: string, org1: string, org2: string;

  async function asApp<T>(scope: { userId?: string; orgId?: string }, fn: (c: PoolClient) => Promise<T>) {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true)`, [
        scope.userId ?? '',
        scope.orgId ?? '',
      ]);
      return await fn(c);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }

  beforeAll(async () => {
    u1 = (await owner.query(`INSERT INTO users (auth_user_id, email) VALUES ('rls-1', 'rls1@example.test') RETURNING id`)).rows[0].id;
    u2 = (await owner.query(`INSERT INTO users (auth_user_id, email) VALUES ('rls-2', 'rls2@example.test') RETURNING id`)).rows[0].id;
    org1 = (await owner.query(`INSERT INTO organizations (id, name, created_by) VALUES (gen_random_uuid(), 'RLS One', $1) RETURNING id`, [u1])).rows[0].id;
    org2 = (await owner.query(`INSERT INTO organizations (id, name, created_by) VALUES (gen_random_uuid(), 'RLS Two', $1) RETURNING id`, [u2])).rows[0].id;
    const ownerRole = (await owner.query(`SELECT id FROM roles WHERE key = 'owner' AND org_id IS NULL`)).rows[0].id;
    await owner.query(`INSERT INTO memberships (org_id, user_id, role_id) VALUES ($1, $2, $3), ($4, $5, $3)`, [org1, u1, ownerRole, org2, u2]);
  });

  afterAll(async () => {
    await owner.end();
    await app.end();
  });

  it('sees no tenant rows when no scope is set', async () => {
    await asApp({}, async (c) => {
      expect((await c.query('SELECT * FROM organizations')).rowCount).toBe(0);
      expect((await c.query('SELECT * FROM memberships')).rowCount).toBe(0);
      expect((await c.query('SELECT * FROM users')).rowCount).toBe(0);
    });
  });

  it('sees only the organization in scope', async () => {
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      const ids = (await c.query('SELECT id FROM organizations')).rows.map((r) => r.id);
      expect(ids).toEqual([org1]);
      const members = (await c.query('SELECT org_id FROM memberships')).rows.map((r) => r.org_id);
      expect(new Set(members)).toEqual(new Set([org1]));
    });
  });

  it("cannot read another tenant's rows by asking for them explicitly", async () => {
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      expect((await c.query('SELECT * FROM organizations WHERE id = $1', [org2])).rowCount).toBe(0);
      expect((await c.query('SELECT * FROM users WHERE id = $1', [u2])).rowCount).toBe(0);
    });
  });

  it("cannot write into another tenant's organization", async () => {
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      const role = (await c.query(`SELECT id FROM roles WHERE key = 'farmer' AND org_id IS NULL`)).rows[0].id;
      await expect(
        c.query('INSERT INTO memberships (org_id, user_id, role_id) VALUES ($1, $2, $3)', [org2, u1, role]),
      ).rejects.toThrow(/row-level security/);
    });
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      const res = await c.query(`UPDATE organizations SET name = 'Hijacked' WHERE id = $1`, [org2]);
      expect(res.rowCount).toBe(0);
    });
  });

  it('has no DELETE privilege and cannot alter the audit log', async () => {
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      await expect(c.query('DELETE FROM memberships')).rejects.toThrow(/permission denied/);
    });
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      await expect(c.query(`UPDATE audit_events SET action = 'x'`)).rejects.toThrow(/permission denied/);
    });
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      await expect(c.query('DELETE FROM audit_events')).rejects.toThrow(/permission denied/);
    });
  });

  it('can change only profile columns of users and nothing in subscriptions', async () => {
    await asApp({ userId: u1 }, async (c) => {
      const r = await c.query(`UPDATE users SET full_name = 'Ρένα', locale = 'en', area_unit = 'ha' WHERE id = $1`, [u1]);
      expect(r.rowCount).toBe(1);
    });
    for (const sql of [
      `UPDATE users SET is_platform_admin = true WHERE id = $1`,
      `UPDATE users SET auth_user_id = 'someone-else' WHERE id = $1`,
      `UPDATE users SET email = 'x@example.test' WHERE id = $1`,
    ]) {
      await asApp({ userId: u1 }, async (c) => {
        await expect(c.query(sql, [u1])).rejects.toThrow(/permission denied/);
      });
    }
    await asApp({ userId: u1, orgId: org1 }, async (c) => {
      await expect(c.query(`UPDATE org_subscriptions SET custom_limits = '{}' WHERE org_id = $1`, [org1])).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('keeps the database permission matrix identical to the shared one', async () => {
    const { rows } = await owner.query(
      `SELECT r.key AS role, rp.permission_key AS perm
       FROM roles r JOIN role_permissions rp ON rp.role_id = r.id WHERE r.org_id IS NULL`,
    );
    const db: Record<string, string[]> = {};
    for (const r of rows) (db[r.role] ??= []).push(r.perm);
    for (const role of SYSTEM_ROLES) {
      expect([...(db[role] ?? [])].sort()).toEqual([...ROLE_PERMISSIONS[role]].sort());
    }
    const dbPerms = (await owner.query('SELECT key FROM permissions')).rows.map((r) => r.key).sort();
    expect(dbPerms).toEqual([...PERMISSIONS].sort());
  });
});

describe('Area units (shared)', () => {
  it('converts between m², hectares and Greek stremmas', () => {
    expect(fromSquareMetres(12_500, 'stremma')).toBe(12.5);
    expect(fromSquareMetres(12_500, 'ha')).toBe(1.25);
    expect(toSquareMetres(3, 'stremma')).toBe(3_000);
    expect(toSquareMetres(1, 'ha')).toBe(10_000);
    expect(() => fromSquareMetres(-1, 'm2')).toThrow(RangeError);
  });

  it('formats for Greek and English', () => {
    expect(formatArea(12_500, 'stremma', 'el')).toBe('12,50 στρ.');
    expect(formatArea(12_500, 'ha', 'en')).toBe('1.25 ha');
  });
});
