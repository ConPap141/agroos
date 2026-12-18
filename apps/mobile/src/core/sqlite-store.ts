import type { Upload } from './builders';
import type { LocalStore } from './store';
import type { Entity, OutboxItem, OutboxStatus } from './types';

/** The small part of expo-sqlite's database API the store needs (so tests can supply another SQLite). */
export interface SqlDb {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: any[]): Promise<unknown>;
  getAllAsync<T>(sql: string, ...params: any[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, ...params: any[]): Promise<T | null>;
}

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cursors (
  org_id TEXT NOT NULL, entity TEXT NOT NULL, cursor TEXT NOT NULL,
  PRIMARY KEY (org_id, entity)
);
CREATE TABLE IF NOT EXISTS records (
  org_id TEXT NOT NULL, entity TEXT NOT NULL, id TEXT NOT NULL, parent_id TEXT, json TEXT NOT NULL,
  PRIMARY KEY (org_id, entity, id)
);
CREATE INDEX IF NOT EXISTS records_parent ON records (org_id, entity, parent_id);
CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id TEXT NOT NULL UNIQUE, org_id TEXT NOT NULL, op TEXT NOT NULL,
  status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
  server_record TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS outbox_org ON outbox (org_id, status, seq);
CREATE TABLE IF NOT EXISTS uploads (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE, org_id TEXT NOT NULL, activity_id TEXT NOT NULL,
  file_uri TEXT NOT NULL, file_name TEXT NOT NULL, content_type TEXT NOT NULL, caption TEXT,
  status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS uploads_org ON uploads (org_id, seq);
`;

/** Parcel id of a record, so lists by parcel are quick without reading every record. */
function parentOf(entity: Entity, r: Record<string, any>): string | null {
  if (entity === 'plants') return r.parcelId ?? null;
  if (entity === 'activities') return r.parcel?.id ?? null;
  if (entity === 'crop-seasons') return r.parcelId ?? null;
  if (entity === 'tasks') return r.parcelId ?? null;
  return null;
}

export class SqliteStore implements LocalStore {
  private constructor(private readonly db: SqlDb) {}

  static async open(db: SqlDb): Promise<SqliteStore> {
    await db.execAsync(SCHEMA);
    await db.runAsync('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)', 'schema_version', String(SCHEMA_VERSION));
    return new SqliteStore(db);
  }

  async getKv(key: string) {
    return (await this.db.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key))?.value ?? null;
  }
  async setKv(key: string, value: string) {
    await this.db.runAsync('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }
  async getCursor(orgId: string, entity: Entity) {
    return (await this.db.getFirstAsync<{ cursor: string }>('SELECT cursor FROM cursors WHERE org_id = ? AND entity = ?', orgId, entity))?.cursor ?? null;
  }
  async setCursor(orgId: string, entity: Entity, cursor: string) {
    await this.db.runAsync(
      'INSERT INTO cursors (org_id, entity, cursor) VALUES (?, ?, ?) ON CONFLICT(org_id, entity) DO UPDATE SET cursor = excluded.cursor',
      orgId, entity, cursor,
    );
  }

  async upsertRecords(orgId: string, entity: Entity, records: Record<string, any>[]) {
    // One transaction per page: a page is stored completely or not at all.
    await this.db.execAsync('BEGIN');
    try {
      for (const r of records) {
        await this.db.runAsync(
          `INSERT INTO records (org_id, entity, id, parent_id, json) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(org_id, entity, id) DO UPDATE SET parent_id = excluded.parent_id, json = excluded.json`,
          orgId, entity, r.id, parentOf(entity, r), JSON.stringify(r),
        );
      }
      await this.db.execAsync('COMMIT');
    } catch (e) {
      await this.db.execAsync('ROLLBACK');
      throw e;
    }
  }
  async getRecord(orgId: string, entity: Entity, id: string) {
    const row = await this.db.getFirstAsync<{ json: string }>('SELECT json FROM records WHERE org_id = ? AND entity = ? AND id = ?', orgId, entity, id);
    return row ? JSON.parse(row.json) : null;
  }
  async removeRecord(orgId: string, entity: Entity, id: string) {
    await this.db.runAsync('DELETE FROM records WHERE org_id = ? AND entity = ? AND id = ?', orgId, entity, id);
  }
  async listRecords(orgId: string, entity: Entity) {
    const rows = await this.db.getAllAsync<{ json: string }>('SELECT json FROM records WHERE org_id = ? AND entity = ?', orgId, entity);
    return rows.map((r) => JSON.parse(r.json));
  }
  /** Records of one parcel (trees, activities, crops). */
  async listByParcel(orgId: string, entity: Entity, parcelId: string) {
    const rows = await this.db.getAllAsync<{ json: string }>(
      'SELECT json FROM records WHERE org_id = ? AND entity = ? AND parent_id = ?', orgId, entity, parcelId,
    );
    return rows.map((r) => JSON.parse(r.json));
  }
  async countByEntity(orgId: string, entity: Entity, parcelId?: string) {
    const row = parcelId
      ? await this.db.getFirstAsync<{ n: number }>('SELECT count(*) AS n FROM records WHERE org_id = ? AND entity = ? AND parent_id = ?', orgId, entity, parcelId)
      : await this.db.getFirstAsync<{ n: number }>('SELECT count(*) AS n FROM records WHERE org_id = ? AND entity = ?', orgId, entity);
    return Number(row?.n ?? 0);
  }

  async addOutbox(orgId: string, item: OutboxItem) {
    await this.db.runAsync(
      `INSERT OR IGNORE INTO outbox (op_id, org_id, op, status, attempts, last_error, server_record, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      item.op.opId, orgId, JSON.stringify(item.op), item.status, item.attempts, item.lastError,
      item.serverRecord ? JSON.stringify(item.serverRecord) : null, item.createdAt,
    );
  }
  private rowToItem(r: any): OutboxItem {
    return {
      op: JSON.parse(r.op), status: r.status, attempts: r.attempts, lastError: r.last_error,
      serverRecord: r.server_record ? JSON.parse(r.server_record) : null, createdAt: r.created_at,
    };
  }
  async listOutbox(orgId: string, status?: OutboxStatus) {
    const rows = status
      ? await this.db.getAllAsync<any>('SELECT * FROM outbox WHERE org_id = ? AND status = ? ORDER BY seq', orgId, status)
      : await this.db.getAllAsync<any>('SELECT * FROM outbox WHERE org_id = ? ORDER BY seq', orgId);
    return rows.map((r) => this.rowToItem(r));
  }
  async updateOutbox(orgId: string, opId: string, patch: Partial<OutboxItem>) {
    const sets: string[] = [];
    const params: any[] = [];
    const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); params.push(v); };
    if (patch.status !== undefined) set('status', patch.status);
    if (patch.attempts !== undefined) set('attempts', patch.attempts);
    if (patch.lastError !== undefined) set('last_error', patch.lastError);
    if (patch.serverRecord !== undefined) set('server_record', patch.serverRecord ? JSON.stringify(patch.serverRecord) : null);
    if (patch.op !== undefined) set('op', JSON.stringify(patch.op));
    if (!sets.length) return;
    await this.db.runAsync(`UPDATE outbox SET ${sets.join(', ')} WHERE org_id = ? AND op_id = ?`, ...params, orgId, opId);
  }
  async removeOutbox(orgId: string, opId: string) {
    await this.db.runAsync('DELETE FROM outbox WHERE org_id = ? AND op_id = ?', orgId, opId);
  }
  async findPlantByQr(orgId: string, token: string) {
    const row = await this.db.getFirstAsync<{ json: string }>(
      `SELECT json FROM records WHERE org_id = ? AND entity = 'plants' AND json_extract(json, '$.qrToken') = ? LIMIT 1`, orgId, token,
    );
    return row ? JSON.parse(row.json) : null;
  }

  async addUpload(orgId: string, u: Upload) {
    await this.db.runAsync(
      `INSERT OR IGNORE INTO uploads (id, org_id, activity_id, file_uri, file_name, content_type, caption, status, attempts, last_error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      u.id, orgId, u.activityId, u.fileUri, u.fileName, u.contentType, u.caption, u.status, u.attempts, u.lastError, u.createdAt,
    );
  }
  async listUploads(orgId: string): Promise<Upload[]> {
    const rows = await this.db.getAllAsync<any>('SELECT * FROM uploads WHERE org_id = ? ORDER BY seq', orgId);
    return rows.map((r) => ({
      id: r.id, activityId: r.activity_id, fileUri: r.file_uri, fileName: r.file_name, contentType: r.content_type, caption: r.caption,
      status: r.status, attempts: r.attempts, lastError: r.last_error, createdAt: r.created_at,
    }));
  }
  async updateUpload(orgId: string, id: string, patch: Partial<Upload>) {
    const sets: string[] = [];
    const params: any[] = [];
    if (patch.status !== undefined) { sets.push('status = ?'); params.push(patch.status); }
    if (patch.attempts !== undefined) { sets.push('attempts = ?'); params.push(patch.attempts); }
    if (patch.lastError !== undefined) { sets.push('last_error = ?'); params.push(patch.lastError); }
    if (!sets.length) return;
    await this.db.runAsync(`UPDATE uploads SET ${sets.join(', ')} WHERE org_id = ? AND id = ?`, ...params, orgId, id);
  }
  async removeUpload(orgId: string, id: string) {
    await this.db.runAsync('DELETE FROM uploads WHERE org_id = ? AND id = ?', orgId, id);
  }

  async clearOrg(orgId: string) {
    for (const t of ['records', 'cursors', 'outbox', 'uploads']) await this.db.runAsync(`DELETE FROM ${t} WHERE org_id = ?`, orgId);
  }
}
