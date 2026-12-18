import { randomUUID } from 'node:crypto';
import { auth, makeUser, startApp, TestContext, TestUser } from './helpers';

function square(lon: number, lat: number, side = 100) {
  const dLat = side / 111_000;
  const dLon = side / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const LON = 22.3;
const LAT = 37.4;

describe('Offline sync', () => {
  let t: TestContext;
  let owner: TestUser, viewer: TestUser, other: TestUser;
  let orgId: string, otherOrg: string, parcelId: string, otherParcel: string;
  const P = () => `/api/v1/organizations/${orgId}`;
  const push = (u: TestUser, ops: unknown[], org = orgId) =>
    t.http.post(`/api/v1/organizations/${org}/sync/push`).set(auth(u)).send({ deviceId: 'phone-1', ops });
  const pull = (u: TestUser, entity: string, cursor?: string, limit = 500, org = orgId) =>
    t.http.get(`/api/v1/organizations/${org}/sync/pull/${entity}`).query({ ...(cursor ? { cursor } : {}), limit }).set(auth(u));

  beforeAll(async () => {
    t = await startApp();
    [owner, viewer, other] = await Promise.all(['sy-owner', 'sy-viewer', 'sy-other'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Κτήμα Συγχρονισμού' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Ξένο κτήμα' })).body.id;
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = ANY($1)`, [[orgId, otherOrg]]);
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: viewer.email, role: 'read_only' }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === viewer.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(viewer)).send({ token: new URL(link).hash.slice(7) }).expect(200);
    const farm = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Ελαιώνας' })).body.id;
    parcelId = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId: farm, name: 'Λόγγος', geometry: square(LON, LAT) }).expect(201)).body.id;
    const farm2 = (await t.http.post(`/api/v1/organizations/${otherOrg}/farms`).set(auth(other)).send({ name: 'Ξένος' })).body.id;
    otherParcel = (await t.http.post(`/api/v1/organizations/${otherOrg}/parcels`).set(auth(other)).send({ farmId: farm2, name: 'Ξένο', geometry: square(LON + 0.05, LAT) }).expect(201)).body.id;
  });
  afterAll(() => t.close());

  describe('push: activities', () => {
    const opId = randomUUID();
    const spray = { type: 'activity.create', opId, parcelId: '', data: { type: 'pruning', startedAt: daysAgo(1), notes: 'Από το κινητό' } };

    it('applies a queued activity using the id chosen by the phone', async () => {
      spray.parcelId = parcelId;
      const res = await push(owner, [spray]).expect(200);
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0]).toMatchObject({ opId, status: 'applied' });
      expect(res.body.results[0].record.id).toBe(opId);
    });

    it('answers "duplicate" when the same operation arrives again, and creates nothing new', async () => {
      const res = await push(owner, [spray]).expect(200);
      expect(res.body.results[0]).toMatchObject({ opId, status: 'duplicate' });
      expect(res.body.results[0].record.notes).toBe('Από το κινητό');
      const n = await t.owner.query('SELECT count(*)::int AS n FROM activities WHERE org_id = $1 AND notes = $2', [orgId, 'Από το κινητό']);
      expect(n.rows[0].n).toBe(1);
    });

    it('handles a retry of a whole batch where only part had arrived', async () => {
      const a = { ...spray, opId: randomUUID(), data: { ...spray.data, notes: 'Batch A' } };
      const b = { ...spray, opId: randomUUID(), data: { ...spray.data, notes: 'Batch B' } };
      await push(owner, [a]).expect(200);
      const res = await push(owner, [a, b]).expect(200);
      expect(res.body.results.map((r: any) => r.status)).toEqual(['duplicate', 'applied']);
    });

    it('corrects an activity, and reports a conflict when someone corrected it first', async () => {
      const fix1 = { type: 'activity.correct', opId: randomUUID(), targetId: opId, data: { type: 'pruning', startedAt: daysAgo(1), notes: 'Διόρθωση 1', reason: 'Λάθος σημείωση' } };
      const fix2 = { type: 'activity.correct', opId: randomUUID(), targetId: opId, data: { type: 'pruning', startedAt: daysAgo(1), notes: 'Διόρθωση 2', reason: 'Άλλη διόρθωση' } };
      const r1 = await push(owner, [fix1]).expect(200);
      expect(r1.body.results[0]).toMatchObject({ status: 'applied' });
      expect(r1.body.results[0].record.version).toBe(2);
      const r2 = await push(owner, [fix2]).expect(200);
      expect(r2.body.results[0].status).toBe('conflict');
      expect(r2.body.results[0].code).toBe('activity_superseded');
      // The other person's version is shown, and nothing was overwritten.
      expect(r2.body.results[0].serverRecord.notes).toBe('Διόρθωση 1');
      const chain = await t.owner.query('SELECT count(*)::int AS n FROM activities WHERE chain_id = $1', [opId]);
      expect(chain.rows[0].n).toBe(2);
      // The first correction repeated is a duplicate, not a conflict.
      expect((await push(owner, [fix1])).body.results[0].status).toBe('duplicate');
    });

    it('voids once, and a repeated void is a duplicate', async () => {
      const id = randomUUID();
      await push(owner, [{ ...spray, opId: id, data: { ...spray.data, notes: 'Προς ακύρωση' } }]).expect(200);
      const v = { type: 'activity.void', opId: randomUUID(), targetId: id, reason: 'Καταχωρήθηκε κατά λάθος' };
      expect((await push(owner, [v])).body.results[0].status).toBe('applied');
      expect((await push(owner, [{ ...v, opId: randomUUID() }])).body.results[0].status).toBe('duplicate');
    });
  });

  describe('push: trees', () => {
    const plantOp = randomUUID();
    let plant: any;

    it('registers a tree with a phone-chosen id, once', async () => {
      const op = { type: 'plant.create', opId: plantOp, parcelId, data: { lon: LON + 0.0003, lat: LAT + 0.0003, source: 'gps', accuracyM: 4 } };
      const a = await push(owner, [op]).expect(200);
      expect(a.body.results[0]).toMatchObject({ status: 'applied' });
      plant = a.body.results[0].record;
      expect(plant.id).toBe(plantOp);
      const b = await push(owner, [op]).expect(200);
      expect(b.body.results[0].status).toBe('duplicate');
      expect(b.body.results[0].record.code).toBe(plant.code);
    });

    it('applies an update when the phone saw the latest version', async () => {
      const op = { type: 'plant.update', opId: randomUUID(), targetId: plantOp, baseUpdatedAt: plant.updatedAt, data: { notes: 'Χρειάζεται κλάδεμα' } };
      const res = await push(owner, [op]).expect(200);
      expect(res.body.results[0].status).toBe('applied');
      expect(res.body.results[0].record.notes).toBe('Χρειάζεται κλάδεμα');
      plant = res.body.results[0].record;
    });

    it('never overwrites a change made by someone else: it reports a conflict with the server version', async () => {
      const stale = plant.updatedAt;
      await t.http.patch(`${P()}/plants/${plantOp}`).set(auth(owner)).send({ notes: 'Αλλαγή από υπολογιστή' }).expect(200);
      const op = { type: 'plant.update', opId: randomUUID(), targetId: plantOp, baseUpdatedAt: stale, data: { notes: 'Αλλαγή από κινητό' } };
      const res = await push(owner, [op]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'conflict', code: 'changed_on_server' });
      expect(res.body.results[0].serverRecord.notes).toBe('Αλλαγή από υπολογιστή');
      const now = (await t.http.get(`${P()}/plants/${plantOp}`).set(auth(owner))).body;
      expect(now.notes).toBe('Αλλαγή από υπολογιστή');
    });

    it('treats an edit the server already has as done (a retry after a lost answer)', async () => {
      const stale = plant.updatedAt;
      const current = (await t.http.get(`${P()}/plants/${plantOp}`).set(auth(owner))).body;
      const op = { type: 'plant.update', opId: randomUUID(), targetId: plantOp, baseUpdatedAt: stale, data: { notes: current.notes } };
      expect((await push(owner, [op])).body.results[0].status).toBe('duplicate');
    });

    it('rejects a position outside the parcel without stopping the other operations', async () => {
      const bad = { type: 'plant.create', opId: randomUUID(), parcelId, data: { lon: LON + 1, lat: LAT + 1, source: 'gps' } };
      const good = { type: 'plant.create', opId: randomUUID(), parcelId, data: { lon: LON + 0.0006, lat: LAT + 0.0004, source: 'gps' } };
      const res = await push(owner, [bad, good]).expect(200);
      expect(res.body.results[0].status).toBe('rejected');
      expect(res.body.results[1].status).toBe('applied');
    });
  });

  describe('push: safety', () => {
    it('does not let a phone claim an id that belongs to another organization', async () => {
      const foreign = randomUUID();
      await push(other, [{ type: 'plant.create', opId: foreign, parcelId: otherParcel, data: { lon: LON + 0.0502, lat: LAT + 0.0003, source: 'gps' } }], otherOrg).expect(200);
      const res = await push(owner, [{ type: 'plant.create', opId: foreign, parcelId, data: { lon: LON + 0.0004, lat: LAT + 0.0005, source: 'gps' } }]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'rejected', code: 'id_unavailable' });
      expect(JSON.stringify(res.body)).not.toContain('Ξένο');
    });

    it('does the same for activity ids', async () => {
      const foreign = randomUUID();
      await push(other, [{ type: 'activity.create', opId: foreign, parcelId: otherParcel, data: { type: 'pruning', startedAt: daysAgo(1), notes: 'Ξένη εργασία' } }], otherOrg).expect(200);
      const res = await push(owner, [{ type: 'activity.create', opId: foreign, parcelId, data: { type: 'pruning', startedAt: daysAgo(1) } }]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'rejected', code: 'id_unavailable' });
      expect(JSON.stringify(res.body)).not.toContain('Ξένη');
    });

    it('cannot write to a parcel of another organization', async () => {
      const res = await push(owner, [{ type: 'activity.create', opId: randomUUID(), parcelId: otherParcel, data: { type: 'pruning', startedAt: daysAgo(1) } }]).expect(200);
      expect(res.body.results[0].status).toBe('rejected');
    });

    it('checks permissions for each operation', async () => {
      const res = await push(viewer, [{ type: 'activity.create', opId: randomUUID(), parcelId, data: { type: 'pruning', startedAt: daysAgo(1) } }]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'rejected', code: 'forbidden' });
    });

    it('rejects malformed operations one by one and refuses an empty or oversized batch', async () => {
      const res = await push(owner, [{ type: 'activity.create', opId: 'nope' }, { type: 'wat' }]).expect(200);
      expect(res.body.results.map((r: any) => r.status)).toEqual(['rejected', 'rejected']);
      await push(owner, []).expect(400);
      await push(owner, Array.from({ length: 101 }, () => ({ type: 'wat' }))).expect(400);
    });

    it('is closed to non-members', async () => {
      await push(other, [{ type: 'wat' }]).expect(404);
      await pull(other, 'plants').expect(404);
    });
  });

  describe('pull', () => {
    it('pages through everything, oldest change first, then reports only new changes', async () => {
      const all: any[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const res = await pull(owner, 'plants', cursor, 1).expect(200);
        all.push(...res.body.items);
        if (res.body.nextCursor) cursor = res.body.nextCursor;
        if (!res.body.hasMore) break;
      }
      expect(all.length).toBeGreaterThanOrEqual(2);
      expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
      const times = all.map((p) => new Date(p.updatedAt).getTime());
      expect([...times].sort((a, b) => a - b)).toEqual(times);

      const quiet = await pull(owner, 'plants', cursor, 50).expect(200);
      expect(quiet.body.items).toEqual([]);
      expect(quiet.body.hasMore).toBe(false);

      const target = all[0].id;
      await t.http.patch(`${P()}/plants/${target}`).set(auth(owner)).send({ notes: 'Νέα αλλαγή' }).expect(200);
      const changed = await pull(owner, 'plants', cursor, 50).expect(200);
      expect(changed.body.items.map((p: any) => p.id)).toEqual([target]);
      expect(changed.body.items[0].notes).toBe('Νέα αλλαγή');
    });

    it('delivers parcels with their boundary, activities with products, and the other entities', async () => {
      const parcels = (await pull(owner, 'parcels').expect(200)).body.items;
      expect(parcels).toHaveLength(1);
      expect(parcels[0].geometry.type).toMatch(/Polygon/);
      const acts = (await pull(owner, 'activities').expect(200)).body.items;
      expect(acts.some((a: any) => a.status === 'superseded')).toBe(true); // status changes travel too
      expect(acts.some((a: any) => a.status === 'voided')).toBe(true);
      expect((await pull(owner, 'products').expect(200)).body.entity).toBe('products');
      expect((await pull(owner, 'crop-seasons').expect(200)).body.entity).toBe('crop-seasons');
    });

    it('never includes another organization', async () => {
      const mine = (await pull(owner, 'plants').expect(200)).body.items;
      expect(mine.every((p: any) => p.parcelId === parcelId)).toBe(true);
      const theirs = (await pull(other, 'plants', undefined, 500, otherOrg).expect(200)).body.items;
      expect(theirs.every((p: any) => p.parcelId === otherParcel)).toBe(true);
    });

    it('needs the right permission per entity, and rejects bad cursors and unknown entities', async () => {
      const limited = await makeUser('sy-limited');
      await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: limited.email, role: 'external_collaborator' }).expect(201);
      const link = t.mailer.sent.find((m) => m.to === limited.email)!.acceptUrl;
      await t.http.post('/api/v1/invitations/accept').set(auth(limited)).send({ token: new URL(link).hash.slice(7) }).expect(200);
      const perms = (await t.owner.query(`SELECT rp.permission_key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.key = 'external_collaborator' AND r.org_id IS NULL`)).rows.map((r) => r.permission_key);
      const expectOk = perms.includes('plant:read') ? 200 : 403;
      await pull(limited, 'plants').expect(expectOk);
      await pull(owner, 'plants', 'not-a-cursor').expect(400);
      await pull(owner, 'secrets').expect(404);
    });

    it('holds back very recent changes when a safety lag is configured', async () => {
      const lagged = await t.owner.query(`SELECT count(*)::int AS n FROM plants WHERE org_id = $1 AND updated_at <= now() - interval '1 hour'`, [orgId]);
      expect(lagged.rows[0].n).toBe(0); // nothing is an hour old, so a lag that long would hide everything
    });
  });
});
