import { nextDueDate } from '@agroos/shared';
import { randomUUID } from 'node:crypto';
import { auth, makeUser, startApp, TestContext, TestUser } from './helpers';

function square(lon: number, lat: number, side = 100) {
  const dLat = side / 111_000;
  const dLon = side / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}

describe('next occurrence of a repeating task', () => {
  it('counts every N units from the due date', () => {
    expect(nextDueDate('2026-05-01', { every: 3, unit: 'week' }, '2026-05-01')).toBe('2026-05-22');
    expect(nextDueDate('2026-05-01', { every: 1, unit: 'day' }, '2026-05-01')).toBe('2026-05-02');
    expect(nextDueDate('2026-05-01', { every: 1, unit: 'year' }, '2026-05-01')).toBe('2027-05-01');
  });
  it('keeps the day of month, clamped to short months, without drifting', () => {
    expect(nextDueDate('2026-01-31', { every: 1, unit: 'month' }, '2026-01-31')).toBe('2026-02-28');
    expect(nextDueDate('2026-01-31', { every: 2, unit: 'month' }, '2026-03-01')).toBe('2026-03-31'); // from the original date, not from 28 Feb
    expect(nextDueDate('2028-02-29', { every: 1, unit: 'year' }, '2028-02-29')).toBe('2029-02-28');
  });
  it('skips occurrences already passed when the job was done late', () => {
    expect(nextDueDate('2026-05-01', { every: 1, unit: 'week' }, '2026-05-20')).toBe('2026-05-22');
    expect(nextDueDate('2026-05-10', { every: 1, unit: 'week' }, '2026-05-03')).toBe('2026-05-17'); // done early: next after the due date
  });
  it('ends at the "until" date', () => {
    expect(nextDueDate('2026-05-01', { every: 1, unit: 'week', until: '2026-05-08' }, '2026-05-01')).toBe('2026-05-08');
    expect(nextDueDate('2026-05-01', { every: 1, unit: 'week', until: '2026-05-07' }, '2026-05-01')).toBeNull();
  });
});

describe('Tasks', () => {
  let t: TestContext;
  let owner: TestUser, worker: TestUser, viewer: TestUser, other: TestUser;
  let orgId: string, otherOrg: string, parcelId: string, otherParcel: string, workerId: string, otherId: string;
  const P = () => `/api/v1/organizations/${orgId}`;
  const push = (u: TestUser, ops: unknown[]) => t.http.post(`${P()}/sync/push`).set(auth(u)).send({ deviceId: 'phone-1', ops });
  const invite = async (u: TestUser, role: string) => {
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: u.email, role }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === u.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(u)).send({ token: new URL(link).hash.slice(7) }).expect(200);
  };

  beforeAll(async () => {
    t = await startApp();
    [owner, worker, viewer, other] = await Promise.all(['tk-owner', 'tk-worker', 'tk-viewer', 'tk-other'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Κτήμα Εργασιών' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Ξένο' })).body.id;
    const idOf = async (u: TestUser) => (await t.http.get('/api/v1/me').set(auth(u)), await t.owner.query('SELECT id FROM users WHERE email = $1', [u.email])).rows[0].id as string;
    workerId = await idOf(worker);
    otherId = await idOf(other);
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = ANY($1)`, [[orgId, otherOrg]]);
    await invite(worker, 'employee');
    await invite(viewer, 'read_only');
    const farm = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Ελαιώνας' })).body.id;
    parcelId = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId: farm, name: 'Λόγγος', geometry: square(22.3, 37.4) }).expect(201)).body.id;
    const farm2 = (await t.http.post(`/api/v1/organizations/${otherOrg}/farms`).set(auth(other)).send({ name: 'Ξένος' })).body.id;
    otherParcel = (await t.http.post(`/api/v1/organizations/${otherOrg}/parcels`).set(auth(other)).send({ farmId: farm2, name: 'Ξένο', geometry: square(22.6, 37.4) }).expect(201)).body.id;
  });
  afterAll(() => t.close());

  describe('REST', () => {
    let weekly: any;

    it('creates a repeating task and lists it with parcel and assignee names', async () => {
      const res = await t.http.post(`${P()}/tasks`).set(auth(worker))
        .send({ title: 'Ψεκασμός χαλκού', parcelId, activityType: 'spraying', dueDate: '2026-05-01', remindDaysBefore: 2, assignedTo: workerId, recurrence: { every: 3, unit: 'week' } })
        .expect(201);
      weekly = res.body;
      expect(weekly).toMatchObject({ title: 'Ψεκασμός χαλκού', status: 'open', dueDate: '2026-05-01', parcelName: 'Λόγγος', remindDaysBefore: 2, seriesId: weekly.id });
      const list = await t.http.get(`${P()}/tasks`).query({ status: 'open', assignedTo: 'me' }).set(auth(worker)).expect(200);
      expect(list.body.items.map((x: any) => x.id)).toContain(weekly.id);
      const mine = await t.http.get(`${P()}/tasks`).query({ assignedTo: 'me' }).set(auth(owner)).expect(200);
      expect(mine.body.items.map((x: any) => x.id)).not.toContain(weekly.id);
    });

    it('filters by date range', async () => {
      const inRange = await t.http.get(`${P()}/tasks`).query({ from: '2026-04-30', to: '2026-05-02' }).set(auth(owner)).expect(200);
      expect(inRange.body.items.map((x: any) => x.id)).toContain(weekly.id);
      const out = await t.http.get(`${P()}/tasks`).query({ from: '2026-06-01' }).set(auth(owner)).expect(200);
      expect(out.body.items.map((x: any) => x.id)).not.toContain(weekly.id);
    });

    it('edits an open task', async () => {
      const res = await t.http.patch(`${P()}/tasks/${weekly.id}`).set(auth(owner)).send({ notes: 'Με νερό 500 l', remindDaysBefore: 0 }).expect(200);
      expect(res.body).toMatchObject({ notes: 'Με νερό 500 l', remindDaysBefore: 0 });
    });

    it('completing closes it and creates the next occurrence, counted from the day it was done', async () => {
      const res = await t.http.post(`${P()}/tasks/${weekly.id}/complete`).set(auth(worker)).send({ completedOn: '2026-05-04' }).expect(200);
      expect(res.body.task).toMatchObject({ status: 'done', completedOn: '2026-05-04' });
      expect(res.body.next).toMatchObject({ status: 'open', dueDate: '2026-05-22', title: 'Ψεκασμός χαλκού', seriesId: weekly.id, notes: 'Με νερό 500 l' });
      expect(res.body.task.nextTaskId).toBe(res.body.next.id);
      weekly.next = res.body.next;
    });

    it('does not complete twice, and a closed task cannot be edited', async () => {
      const again = await t.http.post(`${P()}/tasks/${weekly.id}/complete`).set(auth(owner)).send({}).expect(409);
      expect(again.body.code).toBe('task_not_open');
      await t.http.patch(`${P()}/tasks/${weekly.id}`).set(auth(owner)).send({ title: 'x' }).expect(409);
      const n = await t.owner.query('SELECT count(*)::int AS n FROM tasks WHERE series_id = $1', [weekly.id]);
      expect(n.rows[0].n).toBe(2);
    });

    it('two phones completing at the same moment create one next occurrence', async () => {
      const id = (await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'Race', dueDate: '2026-06-01', recurrence: { every: 1, unit: 'week' } })).body.id;
      const results = await Promise.all([1, 2, 3].map(() => t.http.post(`${P()}/tasks/${id}/complete`).set(auth(owner)).send({ completedOn: '2026-06-01' })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      const n = await t.owner.query('SELECT count(*)::int AS n FROM tasks WHERE series_id = $1', [id]);
      expect(n.rows[0].n).toBe(2);
    });

    it('a task without repetition ends the series; "until" stops it', async () => {
      const once = (await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'Μία φορά', dueDate: '2026-06-01' })).body.id;
      const r1 = await t.http.post(`${P()}/tasks/${once}/complete`).set(auth(owner)).send({ completedOn: '2026-06-01' }).expect(200);
      expect(r1.body.next).toBeNull();
      const lim = (await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'Ως 10/6', dueDate: '2026-06-01', recurrence: { every: 1, unit: 'week', until: '2026-06-10' } })).body.id;
      const a = await t.http.post(`${P()}/tasks/${lim}/complete`).set(auth(owner)).send({ completedOn: '2026-06-01' }).expect(200);
      expect(a.body.next.dueDate).toBe('2026-06-08');
      const b = await t.http.post(`${P()}/tasks/${a.body.next.id}/complete`).set(auth(owner)).send({ completedOn: '2026-06-08' }).expect(200);
      expect(b.body.next).toBeNull();
    });

    it('cancels with a reason, and links a recorded activity to a completed task', async () => {
      const c = (await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'Ακύρωση', dueDate: '2026-06-01', recurrence: { every: 1, unit: 'week' } })).body.id;
      const res = await t.http.post(`${P()}/tasks/${c}/cancel`).set(auth(owner)).send({ reason: 'Βροχή' }).expect(200);
      expect(res.body).toMatchObject({ status: 'cancelled', cancelledReason: 'Βροχή' });
      const n = await t.owner.query('SELECT count(*)::int AS n FROM tasks WHERE series_id = $1', [c]);
      expect(n.rows[0].n).toBe(1); // cancelling does not create a next one
      const act = (await t.http.post(`${P()}/parcels/${parcelId}/activities`).set(auth(owner)).send({ type: 'pruning', startedAt: new Date().toISOString() }).expect(201)).body.id;
      const d = (await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'Κλάδεμα', dueDate: '2026-06-01' })).body.id;
      const done = await t.http.post(`${P()}/tasks/${d}/complete`).set(auth(owner)).send({ activityId: act }).expect(200);
      expect(done.body.task.completedActivityId).toBe(act);
    });

    it('validates input', async () => {
      await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: '', dueDate: '2026-05-01' }).expect(400);
      await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'x', dueDate: 'tomorrow' }).expect(400);
      await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'x', dueDate: '2026-05-01', recurrence: { every: 0, unit: 'week' } }).expect(400);
      await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'x', dueDate: '2026-05-01', extra: 1 }).expect(400);
    });

    it('keeps people to their own organization and permissions', async () => {
      await t.http.post(`${P()}/tasks`).set(auth(viewer)).send({ title: 'x', dueDate: '2026-05-01' }).expect(403);
      await t.http.get(`${P()}/tasks`).set(auth(viewer)).expect(200);
      await t.http.get(`${P()}/tasks`).set(auth(other)).expect(404);
      await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'x', dueDate: '2026-05-01', parcelId: otherParcel }).expect(404); // another organization's parcel
      await t.http.post(`${P()}/tasks`).set(auth(owner)).send({ title: 'x', dueDate: '2026-05-01', assignedTo: otherId }).expect(404); // not a member
      const foreign = (await t.http.post(`/api/v1/organizations/${otherOrg}/tasks`).set(auth(other)).send({ title: 'Ξένη', dueDate: '2026-05-01' }).expect(201)).body.id;
      await t.http.get(`${P()}/tasks/${foreign}`).set(auth(owner)).expect(404);
      await t.http.post(`${P()}/tasks/${foreign}/complete`).set(auth(owner)).send({}).expect(404);
    });
  });

  describe('sync', () => {
    const pull = (u: TestUser, cursor?: string) => t.http.get(`${P()}/sync/pull/tasks`).query(cursor ? { cursor } : {}).set(auth(u));

    it('creates a task from the phone once, however many times it is sent', async () => {
      const id = randomUUID();
      const op = { type: 'task.create', opId: id, data: { title: 'Από το κινητό', dueDate: '2026-07-01', parcelId, remindDaysBefore: 1 } };
      const a = await push(worker, [op]).expect(200);
      expect(a.body.results[0]).toMatchObject({ status: 'applied', record: { id, title: 'Από το κινητό' } });
      const b = await push(worker, [op]).expect(200);
      expect(b.body.results[0].status).toBe('duplicate');
      const n = await t.owner.query('SELECT count(*)::int AS n FROM tasks WHERE id = $1', [id]);
      expect(n.rows[0].n).toBe(1);
    });

    it('refuses an id that belongs to another organization without revealing it', async () => {
      const foreign = (await t.http.post(`/api/v1/organizations/${otherOrg}/tasks`).set(auth(other)).send({ title: 'Ξένη', dueDate: '2026-05-01' })).body.id;
      const res = await push(owner, [{ type: 'task.create', opId: foreign, data: { title: 'Κλοπή', dueDate: '2026-05-01' } }]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'rejected', code: 'id_unavailable' });
    });

    it('completes a task: once applied, repeats are duplicates, and the next occurrence is pulled', async () => {
      const id = randomUUID();
      await push(owner, [{ type: 'task.create', opId: id, data: { title: 'Ποτισμός', dueDate: '2026-07-01', recurrence: { every: 2, unit: 'week' } } }]);
      const act = randomUUID();
      const ops = [
        { type: 'activity.create', opId: act, parcelId, data: { type: 'irrigation', startedAt: new Date().toISOString() } },
        { type: 'task.complete', opId: randomUUID(), targetId: id, data: { completedOn: '2026-07-01', activityId: act } },
      ];
      const first = await push(owner, ops).expect(200);
      expect(first.body.results.map((r: any) => r.status)).toEqual(['applied', 'applied']);
      expect(first.body.results[1].record).toMatchObject({ status: 'done', completedActivityId: act });
      const second = await push(owner, [{ ...ops[1], opId: randomUUID() }]).expect(200);
      expect(second.body.results[0].status).toBe('duplicate');
      const pulled = await pull(owner).expect(200);
      const series = pulled.body.items.filter((x: any) => x.seriesId === id);
      expect(series.map((x: any) => `${x.status}:${x.dueDate}`).sort()).toEqual(['done:2026-07-01', 'open:2026-07-15']);
    });

    it('completes without the link when the activity never arrived', async () => {
      const id = randomUUID();
      await push(owner, [{ type: 'task.create', opId: id, data: { title: 'Χωρίς σύνδεσμο', dueDate: '2026-07-01' } }]);
      const res = await push(owner, [{ type: 'task.complete', opId: randomUUID(), targetId: id, data: { activityId: randomUUID() } }]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'applied', record: { status: 'done', completedActivityId: null } });
    });

    it('reports a conflict when the task was closed the other way, and rejects unknown tasks', async () => {
      const id = randomUUID();
      await push(owner, [{ type: 'task.create', opId: id, data: { title: 'Ακυρώθηκε', dueDate: '2026-07-01' } }]);
      await t.http.post(`${P()}/tasks/${id}/cancel`).set(auth(owner)).send({}).expect(200);
      const res = await push(worker, [
        { type: 'task.complete', opId: randomUUID(), targetId: id, data: {} },
        { type: 'task.cancel', opId: randomUUID(), targetId: id, data: {} },
        { type: 'task.cancel', opId: randomUUID(), targetId: randomUUID(), data: {} },
      ]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'conflict', code: 'task_closed', serverRecord: { status: 'cancelled' } });
      expect(res.body.results[1].status).toBe('duplicate');
      expect(res.body.results[2]).toMatchObject({ status: 'rejected', code: 'task_not_found' });
    });

    it('a viewer cannot change tasks but can download them; another organization sees nothing', async () => {
      const res = await push(viewer, [{ type: 'task.create', opId: randomUUID(), data: { title: 'x', dueDate: '2026-07-01' } }]).expect(200);
      expect(res.body.results[0]).toMatchObject({ status: 'rejected', code: 'forbidden' });
      await pull(viewer).expect(200);
      await t.http.get(`/api/v1/organizations/${orgId}/sync/pull/tasks`).set(auth(other)).expect(404);
    });

    it('pages through tasks with a cursor without repeats', async () => {
      const seen = new Set<string>();
      let cursor: string | undefined;
      for (let i = 0; i < 100; i++) {
        const res = await t.http.get(`${P()}/sync/pull/tasks`).query({ ...(cursor ? { cursor } : {}), limit: 3 }).set(auth(owner)).expect(200);
        for (const it of res.body.items) {
          expect(seen.has(it.id)).toBe(false);
          seen.add(it.id);
        }
        if (res.body.nextCursor) cursor = res.body.nextCursor;
        if (!res.body.hasMore) break;
      }
      const all = await t.owner.query('SELECT count(*)::int AS n FROM tasks WHERE org_id = $1', [orgId]);
      expect(seen.size).toBe(all.rows[0].n);
    });
  });
});
