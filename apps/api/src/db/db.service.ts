import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';

// Return SQL "date" values as plain YYYY-MM-DD strings. The default turns them into
// JavaScript Dates at local midnight, which shifts the day when serialized to JSON.
types.setTypeParser(1082, (v: string) => v);
import { APP_CONFIG, AppConfig } from '../config/config';

export interface DbScope {
  /** users.id of the caller. */
  userId?: string;
  /** Organization in scope. Only set after membership has been verified. */
  orgId?: string;
}

/**
 * All tenant data access goes through `tx`. It opens a transaction and sets the
 * transaction-local settings that row-level security policies read, so a query
 * can never see rows outside the caller's scope.
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({ connectionString: config.DATABASE_URL, max: 10 });
  }

  async tx<T>(scope: DbScope, fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.user_id', $1, true), set_config('app.org_id', $2, true)`,
        [scope.userId ?? '', scope.orgId ?? ''],
      );
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Switch the organization in scope inside an open transaction. */
  async setOrg(client: PoolClient, orgId: string): Promise<void> {
    await client.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
  }

  async ping(): Promise<boolean> {
    const { rows } = await this.pool.query('SELECT 1 AS ok');
    return rows[0]?.ok === 1;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
