import { activityCreateOp, optimisticActivity, parseQrToken, plantCreateOp, plantNotesOp, Upload } from '../builders';
import { MemoryStore } from '../store';
import { SyncEngine } from '../sync-engine';
import { FakeServer, makeApi } from './helpers';

const ORG = 'org-1';
function setup() {
  const server = new FakeServer();
  const store = new MemoryStore();
  const removed: string[] = [];
  const engine = new SyncEngine({
    api: makeApi(server), store, deviceId: 'phone', now: () => 5,
    files: { part: (u) => new Blob([u.fileUri], { type: u.contentType }), remove: async (uri) => void removed.push(uri) },
  });
  return { server, store, engine, removed };
}
const photo = (id: string, activityId: string, extra: Partial<Upload> = {}): Upload => ({
  id, activityId, fileUri: `file:///${id}.jpg`, fileName: `${id}.jpg`, contentType: 'image/jpeg', caption: null,
  status: 'pending', attempts: 0, lastError: null, createdAt: 1, ...extra,
});

describe('building changes made in the field', () => {
  it('records an activity for the whole parcel and shows it at once', () => {
    const op = activityCreateOp('a1', 'p1', { type: 'spraying', startedAt: '2026-05-01T07:00:00.000Z', notes: '  ψεκασμός  ', products: [] });
    expect(op).toMatchObject({ type: 'activity.create', opId: 'a1', parcelId: 'p1', data: { type: 'spraying', target: 'whole_parcel', notes: 'ψεκασμός', products: [] } });
    expect(optimisticActivity(op, { id: 'p1', name: 'Λιβάδι' })).toMatchObject({ id: 'a1', status: 'recorded', parcel: { id: 'p1' }, localOnly: true });
  });
  it('leaves empty notes out', () => {
    const op = activityCreateOp('a1', 'p1', { type: 'pruning', startedAt: '2026-05-01T07:00:00.000Z', notes: '   ' });
    expect((op.data as any).notes).toBeUndefined();
  });
  it('registers a tree from GPS with rounded accuracy', () => {
    const op = plantCreateOp('t1', 'p1', { lon: 22.1, lat: 37.2, accuracyM: 4.456, notes: '' });
    expect(op.data).toEqual({ lon: 22.1, lat: 37.2, source: 'gps', healthStatus: 'unknown', accuracyM: 4.5 });
  });
  it('edits notes against the version the person saw', () => {
    const op = plantNotesOp('o1', { id: 't1', updatedAt: '2026-05-01T00:00:00.000Z' }, ' νέο ');
    expect(op).toMatchObject({ type: 'plant.update', targetId: 't1', baseUpdatedAt: '2026-05-01T00:00:00.000Z', data: { notes: 'νέο' } });
    expect(plantNotesOp('o2', { id: 't1', updatedAt: 'x' }, '  ').data).toEqual({ notes: null });
  });
});

describe('QR codes', () => {
  const token = 'abcDEF1234567890_-xyzQ';
  it('reads the token from the tree link or the bare token', () => {
    expect(parseQrToken(`https://app.agroos.gr/t/${token}`)).toBe(token);
    expect(parseQrToken(`https://app.agroos.gr/t/${token}/`)).toBe(token);
    expect(parseQrToken(`http://192.168.1.5:3000/t/${token}?x=1`)).toBe(token);
    expect(parseQrToken(`  ${token} `)).toBe(token);
  });
  it('ignores other codes', () => {
    expect(parseQrToken('https://example.com/menu')).toBeNull();
    expect(parseQrToken('hello')).toBeNull();
    expect(parseQrToken('')).toBeNull();
    expect(parseQrToken('x'.repeat(600))).toBeNull();
  });
  it('finds a tree by its token on the phone', async () => {
    const store = new MemoryStore();
    await store.upsertRecords(ORG, 'plants', [{ id: 't1', qrToken: 'TOKEN-ONE-1234567' }, { id: 't2', qrToken: 'TOKEN-TWO-1234567' }]);
    expect((await store.findPlantByQr(ORG, 'TOKEN-TWO-1234567'))?.id).toBe('t2');
    expect(await store.findPlantByQr(ORG, 'nope')).toBeNull();
    expect(await store.findPlantByQr('other-org', 'TOKEN-TWO-1234567')).toBeNull();
  });
});

describe('photos', () => {
  it('wait for their activity, then are sent once and the local file is removed', async () => {
    const { engine, store, server, removed } = setup();
    const op = activityCreateOp('a1', 'p1', { type: 'spraying', startedAt: '2026-05-01T07:00:00.000Z' });
    await engine.submit(ORG, op);
    await store.addUpload(ORG, photo('ph1', 'a1', { caption: 'φύλλα' }));
    server.online = false;
    expect((await engine.sync(ORG)).offline).toBe(true);
    expect(server.uploadCalls).toBe(0);
    server.online = true;
    const r = await engine.sync(ORG);
    expect(r.photosSent).toBe(1);
    expect(server.attachments.get('ph1')).toEqual({ activityId: 'a1', caption: 'φύλλα' });
    expect(await store.listUploads(ORG)).toEqual([]);
    expect(removed).toEqual(['file:///ph1.jpg']);
  });

  it('are not sent while their activity is still waiting', async () => {
    const { engine, store, server } = setup();
    await engine.submit(ORG, activityCreateOp('a1', 'forbidden', { type: 'spraying', startedAt: '2026-05-01T07:00:00.000Z' })); // will be rejected
    await store.addUpload(ORG, photo('ph1', 'a1'));
    await engine.sync(ORG);
    expect(server.uploadCalls).toBe(0);
    expect(await store.listUploads(ORG)).toHaveLength(1);
  });

  it('survive a dropped connection and are not duplicated by a retry', async () => {
    const { engine, store, server } = setup();
    await store.addUpload(ORG, photo('ph1', 'a-on-server'));
    server.failNext = 0;
    server.online = false;
    await engine.sync(ORG);
    expect((await store.listUploads(ORG))[0]).toMatchObject({ status: 'pending', attempts: 1 });
    server.online = true;
    await engine.sync(ORG);
    await store.addUpload(ORG, photo('ph1', 'a-on-server')); // the same photo queued again
    await engine.sync(ORG);
    expect(server.attachments.size).toBe(1);
  });

  it('are marked failed when the server refuses them, without blocking the others', async () => {
    const { engine, store, server } = setup();
    await store.addUpload(ORG, photo('bad', 'a1'));
    await store.addUpload(ORG, photo('good', 'a2'));
    server.attachmentFail = { status: 409, code: 'activity_voided', activityId: 'a1' };
    await engine.sync(ORG);
    expect(server.attachments.has('good')).toBe(true);
    expect(await store.listUploads(ORG)).toEqual([expect.objectContaining({ id: 'bad', status: 'failed', lastError: 'activity_voided' })]);
    const calls = server.uploadCalls;
    await engine.sync(ORG); // failed ones are not retried
    expect(server.uploadCalls).toBe(calls);
  });
});

describe('giving up a refused change', () => {
  it('removes the change, its photos and the unsent record', async () => {
    const { engine, store, removed } = setup();
    await engine.submit(ORG, activityCreateOp('a1', 'forbidden', { type: 'spraying', startedAt: '2026-05-01T07:00:00.000Z' }), { id: 'a1' });
    await store.addUpload(ORG, photo('ph1', 'a1'));
    await engine.sync(ORG);
    expect((await store.listOutbox(ORG))[0].status).toBe('rejected');
    await engine.discard(ORG, 'a1');
    expect(await store.listOutbox(ORG)).toEqual([]);
    expect(await store.listUploads(ORG)).toEqual([]);
    expect(await store.getRecord(ORG, 'activities', 'a1')).toBeNull();
    expect(removed).toEqual(['file:///ph1.jpg']);
  });
  it('never drops a change that is still waiting to be sent', async () => {
    const { engine, store } = setup();
    await engine.submit(ORG, activityCreateOp('a1', 'p1', { type: 'spraying', startedAt: '2026-05-01T07:00:00.000Z' }));
    await engine.discard(ORG, 'a1');
    expect(await store.listOutbox(ORG)).toHaveLength(1);
  });
});
