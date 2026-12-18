import type { Upload } from './builders';
import type { Entity, OutboxItem, OutboxStatus } from './types';

/** Everything the phone keeps on its own storage. Implemented over SQLite (and in memory for tests). */
export interface LocalStore {
  getKv(key: string): Promise<string | null>;
  setKv(key: string, value: string): Promise<void>;

  getCursor(orgId: string, entity: Entity): Promise<string | null>;
  setCursor(orgId: string, entity: Entity, cursor: string): Promise<void>;

  upsertRecords(orgId: string, entity: Entity, records: Record<string, any>[]): Promise<void>;
  getRecord(orgId: string, entity: Entity, id: string): Promise<Record<string, any> | null>;
  listRecords(orgId: string, entity: Entity): Promise<Record<string, any>[]>;
  removeRecord(orgId: string, entity: Entity, id: string): Promise<void>;

  addOutbox(orgId: string, item: OutboxItem): Promise<void>;
  listOutbox(orgId: string, status?: OutboxStatus): Promise<OutboxItem[]>;
  updateOutbox(orgId: string, opId: string, patch: Partial<Omit<OutboxItem, 'op' | 'createdAt'>> & { op?: OutboxItem['op'] }): Promise<void>;
  removeOutbox(orgId: string, opId: string): Promise<void>;

  /** A tree by the token printed in its QR code. */
  findPlantByQr(orgId: string, token: string): Promise<Record<string, any> | null>;

  addUpload(orgId: string, u: Upload): Promise<void>;
  listUploads(orgId: string): Promise<Upload[]>;
  updateUpload(orgId: string, id: string, patch: Partial<Pick<Upload, 'status' | 'attempts' | 'lastError'>>): Promise<void>;
  removeUpload(orgId: string, id: string): Promise<void>;

  /** Forget everything of one organization (sign-out on a shared phone). */
  clearOrg(orgId: string): Promise<void>;
}

export class MemoryStore implements LocalStore {
  private kv = new Map<string, string>();
  private cursors = new Map<string, string>();
  private records = new Map<string, Map<string, Record<string, any>>>();
  private outbox = new Map<string, OutboxItem[]>();
  private uploads = new Map<string, Upload[]>();

  async getKv(key: string) {
    return this.kv.get(key) ?? null;
  }
  async setKv(key: string, value: string) {
    this.kv.set(key, value);
  }
  async getCursor(orgId: string, entity: Entity) {
    return this.cursors.get(`${orgId}|${entity}`) ?? null;
  }
  async setCursor(orgId: string, entity: Entity, cursor: string) {
    this.cursors.set(`${orgId}|${entity}`, cursor);
  }
  private table(orgId: string, entity: Entity) {
    const k = `${orgId}|${entity}`;
    if (!this.records.has(k)) this.records.set(k, new Map());
    return this.records.get(k)!;
  }
  async upsertRecords(orgId: string, entity: Entity, records: Record<string, any>[]) {
    const t = this.table(orgId, entity);
    for (const r of records) t.set(r.id, structuredClone(r));
  }
  async getRecord(orgId: string, entity: Entity, id: string) {
    const r = this.table(orgId, entity).get(id);
    return r ? structuredClone(r) : null;
  }
  async removeRecord(orgId: string, entity: Entity, id: string) {
    this.table(orgId, entity).delete(id);
  }
  async listRecords(orgId: string, entity: Entity) {
    return [...this.table(orgId, entity).values()].map((r) => structuredClone(r));
  }
  async addOutbox(orgId: string, item: OutboxItem) {
    const list = this.outbox.get(orgId) ?? [];
    if (list.some((i) => i.op.opId === item.op.opId)) return;
    list.push(structuredClone(item));
    this.outbox.set(orgId, list);
  }
  async listOutbox(orgId: string, status?: OutboxStatus) {
    return (this.outbox.get(orgId) ?? []).filter((i) => !status || i.status === status).map((i) => structuredClone(i));
  }
  async updateOutbox(orgId: string, opId: string, patch: Partial<OutboxItem>) {
    const item = (this.outbox.get(orgId) ?? []).find((i) => i.op.opId === opId);
    if (item) Object.assign(item, structuredClone(patch));
  }
  async removeOutbox(orgId: string, opId: string) {
    this.outbox.set(orgId, (this.outbox.get(orgId) ?? []).filter((i) => i.op.opId !== opId));
  }
  async findPlantByQr(orgId: string, token: string) {
    const hit = [...this.table(orgId, 'plants').values()].find((p) => p.qrToken === token);
    return hit ? structuredClone(hit) : null;
  }
  async addUpload(orgId: string, u: Upload) {
    const list = this.uploads.get(orgId) ?? [];
    if (!list.some((x) => x.id === u.id)) list.push({ ...u });
    this.uploads.set(orgId, list);
  }
  async listUploads(orgId: string) {
    return (this.uploads.get(orgId) ?? []).map((u) => ({ ...u }));
  }
  async updateUpload(orgId: string, id: string, patch: Partial<Upload>) {
    const u = (this.uploads.get(orgId) ?? []).find((x) => x.id === id);
    if (u) Object.assign(u, patch);
  }
  async removeUpload(orgId: string, id: string) {
    this.uploads.set(orgId, (this.uploads.get(orgId) ?? []).filter((u) => u.id !== id));
  }
  async clearOrg(orgId: string) {
    this.uploads.delete(orgId);
    for (const k of [...this.records.keys()]) if (k.startsWith(`${orgId}|`)) this.records.delete(k);
    for (const k of [...this.cursors.keys()]) if (k.startsWith(`${orgId}|`)) this.cursors.delete(k);
    this.outbox.delete(orgId);
  }
}
