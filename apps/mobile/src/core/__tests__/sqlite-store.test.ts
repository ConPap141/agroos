import { SqliteStore, SqlDb } from '../sqlite-store';
import { MemoryStore } from '../store';
import { SyncEngine } from '../sync-engine';
import { FakeServer, makeApi } from './helpers';

// Real SQLite (built into Node) behind the same small interface the phone's database provides.
const { DatabaseSync } = (process as any).getBuiltinModule('node:sqlite');
function nodeDb(): SqlDb {
  const db = new DatabaseSync(':memory:');
  return {
    execAsync: async (sql) => void db.exec(sql),
    runAsync: async (sql, ...p) => db.prepare(sql).run(...p),
    getAllAsync: async (sql, ...p) => db.prepare(sql).all(...p) as any[],
    getFirstAsync: async (sql, ...p) => (db.prepare(sql).get(...p) as any) ?? null,
  };
}

describe('SqliteStore', () => {
  it('keeps records, cursors and the outbox, per organization', async () => {
    const s = await SqliteStore.open(nodeDb());
    await s.upsertRecords('o1', 'plants', [{ id: 'a', parcelId: 'P', n: 1 }, { id: 'b', parcelId: 'P2' }]);
    await s.upsertRecords('o1', 'plants', [{ id: 'a', parcelId: 'P', n: 2 }]);
    await s.upsertRecords('o2', 'plants', [{ id: 'a', parcelId: 'Z' }]);
    expect((await s.getRecord('o1', 'plants', 'a'))?.n).toBe(2);
    expect((await s.listRecords('o1', 'plants')).length).toBe(2);
    expect((await s.listByParcel('o1', 'plants', 'P')).map((r) => r.id)).toEqual(['a']);
    expect(await s.countByEntity('o1', 'plants')).toBe(2);
    expect(await s.countByEntity('o1', 'plants', 'P2')).toBe(1);

    await s.setCursor('o1', 'plants', 'c1');
    await s.setCursor('o1', 'plants', 'c2');
    expect(await s.getCursor('o1', 'plants')).toBe('c2');
    expect(await s.getCursor('o2', 'plants')).toBeNull();

    const op = { type: 'plant.create' as const, opId: 'x1', parcelId: 'P' };
    await s.addOutbox('o1', { op, status: 'pending', attempts: 0, lastError: null, serverRecord: null, createdAt: 1 });
    await s.addOutbox('o1', { op, status: 'pending', attempts: 0, lastError: null, serverRecord: null, createdAt: 2 }); // same op again: ignored
    expect((await s.listOutbox('o1')).length).toBe(1);
    await s.updateOutbox('o1', 'x1', { status: 'conflict', serverRecord: { id: 'x1' }, lastError: 'c' });
    const [c] = await s.listOutbox('o1', 'conflict');
    expect(c.serverRecord).toEqual({ id: 'x1' });
    expect(await s.listOutbox('o2')).toEqual([]);

    await s.clearOrg('o1');
    expect(await s.listRecords('o1', 'plants')).toEqual([]);
    expect((await s.listRecords('o2', 'plants')).length).toBe(1);
  });

  it('keeps the outbox order and survives reopening the same database', async () => {
    const db = nodeDb();
    const s1 = await SqliteStore.open(db);
    for (const id of ['a', 'b', 'c']) await s1.addOutbox('o', { op: { type: 'plant.create', opId: id }, status: 'pending', attempts: 0, lastError: null, serverRecord: null, createdAt: 0 });
    const s2 = await SqliteStore.open(db); // as after restarting the app
    expect((await s2.listOutbox('o')).map((i) => i.op.opId)).toEqual(['a', 'b', 'c']);
  });

  it('works under the sync engine exactly like the in-memory store', async () => {
    const server = new FakeServer();
    server.addPlant('p1');
    const run = async (store: any) => {
      const engine = new SyncEngine({ api: makeApi(server), store, deviceId: 'd' });
      await engine.submit('org', { type: 'plant.create', opId: `new-${store.constructor.name}`, parcelId: 'parcel-1', data: { lon: 1, lat: 2, source: 'gps' } });
      await engine.sync('org');
      return (await store.listRecords('org', 'plants')).map((r: any) => r.id).sort();
    };
    const sql = await run(await SqliteStore.open(nodeDb()));
    const mem = await run(new MemoryStore());
    expect(sql).toEqual(['new-SqliteStore', 'p1']);
    expect(mem).toEqual(['new-MemoryStore', 'new-SqliteStore', 'p1']); // the same server data reaches both stores
  });
});

describe('SqliteStore: field work', () => {
  it('finds a tree by QR token, only in its own organization', async () => {
    const s = await SqliteStore.open(nodeDb());
    await s.upsertRecords('o1', 'plants', [{ id: 'a', parcelId: 'P', qrToken: 'tok-A_1234567890' }, { id: 'b', parcelId: 'P', qrToken: null }]);
    expect((await s.findPlantByQr('o1', 'tok-A_1234567890'))?.id).toBe('a');
    expect(await s.findPlantByQr('o2', 'tok-A_1234567890')).toBeNull();
    expect(await s.findPlantByQr('o1', 'missing')).toBeNull();
  });
  it('keeps the photo queue in order, ignores a repeated id, and forgets it with the organization', async () => {
    const s = await SqliteStore.open(nodeDb());
    const u = (id: string) => ({ id, activityId: 'a1', fileUri: `file:///${id}`, fileName: `${id}.jpg`, contentType: 'image/jpeg', caption: null, status: 'pending' as const, attempts: 0, lastError: null, createdAt: 1 });
    await s.addUpload('o1', u('x'));
    await s.addUpload('o1', u('y'));
    await s.addUpload('o1', u('x'));
    expect((await s.listUploads('o1')).map((p) => p.id)).toEqual(['x', 'y']);
    await s.updateUpload('o1', 'x', { status: 'failed', attempts: 2, lastError: 'activity_voided' });
    expect((await s.listUploads('o1'))[0]).toMatchObject({ status: 'failed', attempts: 2, lastError: 'activity_voided' });
    await s.removeUpload('o1', 'y');
    expect((await s.listUploads('o1')).length).toBe(1);
    await s.clearOrg('o1');
    expect(await s.listUploads('o1')).toEqual([]);
  });
  it('removes one record', async () => {
    const s = await SqliteStore.open(nodeDb());
    await s.upsertRecords('o1', 'activities', [{ id: 'a', parcel: { id: 'P' } }]);
    await s.removeRecord('o1', 'activities', 'a');
    expect(await s.getRecord('o1', 'activities', 'a')).toBeNull();
  });
});
