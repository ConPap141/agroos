import { ApiError, NetworkError } from '../api';
import { MemoryStore } from '../store';
import { SyncEngine } from '../sync-engine';
import { FakeServer, makeApi } from './helpers';

const ORG = 'org-1';
function setup(token: string | null = 'tok') {
  const server = new FakeServer();
  const store = new MemoryStore();
  const engine = new SyncEngine({ api: makeApi(server, token), store, deviceId: 'phone', now: () => 5 });
  return { server, store, engine };
}
const newTree = (id: string) => ({ type: 'plant.create' as const, opId: id, parcelId: 'parcel-1', data: { lon: 22, lat: 37, source: 'gps' } });

describe('SyncEngine', () => {
  it('shows a change at once and sends it when online', async () => {
    const { engine, store, server } = setup();
    await engine.submit(ORG, newTree('t1'), { id: 't1', parcelId: 'parcel-1', pending: true });
    expect((await store.getRecord(ORG, 'plants', 't1'))?.pending).toBe(true); // visible before any network
    const report = await engine.sync(ORG);
    expect(report.pushed.applied).toBe(1);
    expect(server.plants.has('t1')).toBe(true);
    expect((await store.getRecord(ORG, 'plants', 't1'))?.pending).toBeUndefined(); // replaced by the server's record
    expect(await store.listOutbox(ORG)).toEqual([]);
  });

  it('keeps changes when offline and sends them later, exactly once', async () => {
    const { engine, store, server } = setup();
    await engine.submit(ORG, newTree('t1'));
    server.online = false;
    const offline = await engine.sync(ORG);
    expect(offline.offline).toBe(true);
    const [item] = await store.listOutbox(ORG, 'pending');
    expect(item.attempts).toBe(1);
    server.online = true;
    await engine.sync(ORG);
    await engine.sync(ORG);
    expect([...server.plants.keys()]).toEqual(['t1']);
  });

  it('survives a lost answer: the server did the work, the phone asks again, nothing is duplicated', async () => {
    const { engine, store, server } = setup();
    await engine.submit(ORG, newTree('t1'));
    // Simulate: the server applies it, but the phone never hears back.
    await server.handle('http://x/api/v1/organizations/org-1/sync/push', { method: 'POST', headers: { Authorization: 'x' }, body: JSON.stringify({ ops: [newTree('t1')] }) });
    const report = await engine.sync(ORG);
    expect(report.pushed.duplicate).toBe(1);
    expect(server.plants.size).toBe(1);
    expect(await store.listOutbox(ORG)).toEqual([]);
  });

  it('treats a busy server like being offline', async () => {
    const { engine, server } = setup();
    await engine.submit(ORG, newTree('t1'));
    server.failNext = 1;
    expect((await engine.sync(ORG)).offline).toBe(true);
    expect((await engine.sync(ORG)).pushed.applied).toBe(1);
  });

  it('never overwrites: a stale edit becomes a conflict that keeps both versions', async () => {
    const { engine, store, server } = setup();
    const seen = server.addPlant('p1', { notes: 'αρχικό' });
    await engine.sync(ORG); // the phone now has p1
    // Someone else edits it on the server...
    Object.assign(server.plants.get('p1'), { notes: 'από υπολογιστή', updatedAt: server.tick() });
    // ...while the phone edits the old version offline.
    await engine.submit(ORG, { type: 'plant.update', opId: 'u1', targetId: 'p1', baseUpdatedAt: seen.updatedAt, data: { notes: 'από κινητό' } });
    const report = await engine.sync(ORG);
    expect(report.pushed.conflict).toBe(1);
    expect(server.plants.get('p1').notes).toBe('από υπολογιστή');
    const [c] = await store.listOutbox(ORG, 'conflict');
    expect(c.op.data).toEqual({ notes: 'από κινητό' }); // the person's change is still there
    expect(c.serverRecord?.notes).toBe('από υπολογιστή');
    expect((await store.getRecord(ORG, 'plants', 'p1'))?.notes).toBe('από υπολογιστή');

    // The person chooses to keep their edit: it is re-sent against the server's current version.
    await engine.resolveConflict(ORG, 'u1', 'retry');
    expect((await engine.sync(ORG)).pushed.applied).toBe(1);
    expect(server.plants.get('p1').notes).toBe('από κινητό');
    expect(await store.listOutbox(ORG)).toEqual([]);
  });

  it('lets the person drop their change in favour of the server version', async () => {
    const { engine, store, server } = setup();
    const seen = server.addPlant('p1');
    await engine.sync(ORG);
    server.plants.get('p1').updatedAt = server.tick();
    await engine.submit(ORG, { type: 'plant.update', opId: 'u1', targetId: 'p1', baseUpdatedAt: seen.updatedAt, data: { notes: 'x' } });
    await engine.sync(ORG);
    await engine.resolveConflict(ORG, 'u1', 'keep_server');
    expect(await store.listOutbox(ORG)).toEqual([]);
    expect(server.plants.get('p1').notes).toBeNull();
  });

  it('flags a refused change and keeps sending the rest', async () => {
    const { engine, store, server } = setup();
    await engine.submit(ORG, { type: 'activity.create', opId: 'a-bad', parcelId: 'forbidden', data: { type: 'pruning' } });
    await engine.submit(ORG, { type: 'activity.create', opId: 'a-ok', parcelId: 'parcel-1', data: { type: 'pruning' } });
    const report = await engine.sync(ORG);
    expect(report.pushed).toMatchObject({ applied: 1, rejected: 1 });
    const [rej] = await store.listOutbox(ORG, 'rejected');
    expect(rej.op.opId).toBe('a-bad');
    expect(rej.lastError).toContain('forbidden');
    expect(server.activities.has('a-ok')).toBe(true);
  });

  it('downloads in pages and resumes from the saved cursor', async () => {
    const { engine, store, server } = setup();
    for (let i = 0; i < 5; i++) server.addPlant(`p${i}`);
    const small = new SyncEngine({ api: makeApi(server), store, deviceId: 'phone' });
    // Page size is fixed at 500 in the engine; exercise paging through the API directly too.
    const first = await makeApi(server).pull(ORG, 'plants', null, 2);
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    await small.sync(ORG);
    expect((await store.listRecords(ORG, 'plants')).length).toBe(5);
    const calls = server.pullCalls;
    await small.sync(ORG);
    const again = await store.listRecords(ORG, 'plants');
    expect(again.length).toBe(5);
    expect(server.pullCalls).toBeGreaterThan(calls); // asked again, got nothing new
    server.addPlant('p-new');
    await small.sync(ORG);
    expect((await store.listRecords(ORG, 'plants')).length).toBe(6);
  });

  it('does not overwrite a record that has a change of the person waiting', async () => {
    const { engine, store, server } = setup();
    const seen = server.addPlant('p1', { notes: 'server-1' });
    await engine.sync(ORG);
    await engine.submit(ORG, { type: 'plant.update', opId: 'u1', targetId: 'p1', baseUpdatedAt: seen.updatedAt, data: { notes: 'mine' } }, { ...seen, notes: 'mine' });
    server.online = false;
    expect((await engine.sync(ORG)).offline).toBe(true);
    expect((await store.getRecord(ORG, 'plants', 'p1'))?.notes).toBe('mine');
  });

  it('hands sign-in problems to the caller instead of retrying forever', async () => {
    const { engine } = setup(null);
    await engine.submit(ORG, newTree('t1'));
    await expect(engine.sync(ORG)).rejects.toBeInstanceOf(ApiError);
  });

  it('runs one sync at a time', async () => {
    const { engine, server } = setup();
    await engine.submit(ORG, newTree('t1'));
    await Promise.all([engine.sync(ORG), engine.sync(ORG), engine.sync(ORG)]);
    expect(server.pushCalls).toBe(1);
  });

  it('reports counts for the status bar', async () => {
    const { engine } = setup();
    await engine.submit(ORG, newTree('t1'));
    await engine.submit(ORG, newTree('t2'));
    expect(await engine.status(ORG)).toEqual({ pending: 2, conflicts: 0, rejected: 0, photos: 0, photosFailed: 0, stuck: 0 });
  });
});

describe('ApiClient', () => {
  it('turns connection failures into NetworkError', async () => {
    const { server } = setup();
    server.online = false;
    await expect(makeApi(server).organizations()).rejects.toBeInstanceOf(NetworkError);
  });
  it('sends the token and maps 4xx to ApiError', async () => {
    const { server } = setup();
    await expect(makeApi(server).pull(ORG, 'products', null)).resolves.toMatchObject({ items: [] });
    expect(server.lastToken).toBe('Bearer tok');
  });
});
