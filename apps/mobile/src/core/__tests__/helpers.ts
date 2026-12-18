import { ApiClient } from '../api';
import type { Op } from '../types';

/**
 * A tiny stand-in for the AgroOS server that follows the same rules as docs/SYNC.md:
 * ids chosen by the phone, "duplicate" on repeats, "conflict" on stale edits, pull by cursor.
 */
export class FakeServer {
  plants = new Map<string, any>();
  activities = new Map<string, any>();
  parcels: any[] = [];
  tasks = new Map<string, any>();
  clock = 1_000;
  online = true;
  failNext = 0;
  pushCalls = 0;
  pullCalls = 0;
  lastToken: string | null = null;
  attachments = new Map<string, { activityId: string; caption: string | null }>();
  uploadCalls = 0;
  /** Status the attachment route answers with instead of success (e.g. 409 for a voided activity). */
  attachmentFail: { status: number; code: string; activityId?: string } | null = null;

  tick() {
    return new Date(++this.clock * 1000).toISOString();
  }
  addPlant(id: string, extra: Record<string, any> = {}) {
    const p = { id, parcelId: 'parcel-1', status: 'active', notes: null, updatedAt: this.tick(), ...extra };
    this.plants.set(id, p);
    return { ...p }; // a copy: the phone's view must not change when the server's record does
  }

  handle = async (url: string, init: any): Promise<Response> => {
    this.lastToken = init.headers.Authorization;
    if (!this.online) throw new TypeError('Network request failed');
    if (this.failNext > 0) {
      this.failNext--;
      return json(503, { message: 'busy' });
    }
    const u = new URL(url);
    if (u.pathname.endsWith('/organizations') && init.method === 'GET') return json(200, [{ id: 'org-1', name: 'Κτήμα' }]);
    if (u.pathname.endsWith('/sync/push')) {
      this.pushCalls++;
      const { ops } = JSON.parse(init.body) as { ops: Op[] };
      return json(200, { results: ops.map((op) => this.apply(op)) });
    }
    const att = u.pathname.match(/\/activities\/([^/]+)\/attachments$/);
    if (att && init.method === 'POST') {
      this.uploadCalls++;
      if (this.attachmentFail && (!this.attachmentFail.activityId || this.attachmentFail.activityId === att[1])) return json(this.attachmentFail.status, { code: this.attachmentFail.code, message: 'no' });
      const form = init.body as FormData;
      const id = String(form.get('id'));
      if (!this.attachments.has(id)) this.attachments.set(id, { activityId: att[1], caption: (form.get('caption') as string) ?? null });
      return json(201, { id });
    }
    const m = u.pathname.match(/\/sync\/pull\/([a-z-]+)$/);
    if (m) {
      this.pullCalls++;
      return json(200, this.pull(m[1], u.searchParams.get('cursor'), Number(u.searchParams.get('limit'))));
    }
    return json(404, { message: 'no route' });
  };

  private apply(op: Op) {
    const base = { opId: op.opId, type: op.type };
    if (op.type === 'plant.create') {
      if (this.plants.has(op.opId)) return { ...base, status: 'duplicate', record: this.plants.get(op.opId) };
      const rec = { id: op.opId, parcelId: op.parcelId, status: 'active', updatedAt: this.tick(), ...(op.data as object) };
      this.plants.set(op.opId, rec);
      return { ...base, status: 'applied', record: rec };
    }
    if (op.type === 'plant.update') {
      const cur = this.plants.get(String(op.targetId));
      if (!cur) return { ...base, status: 'rejected', code: 'plant_not_found' };
      if (cur.updatedAt !== op.baseUpdatedAt) return { ...base, status: 'conflict', code: 'changed_on_server', serverRecord: cur };
      Object.assign(cur, op.data, { updatedAt: this.tick() });
      return { ...base, status: 'applied', record: cur };
    }
    if (op.type === 'activity.create') {
      if (this.activities.has(op.opId)) return { ...base, status: 'duplicate', record: this.activities.get(op.opId) };
      if (op.parcelId === 'forbidden') return { ...base, status: 'rejected', code: 'forbidden', message: 'Missing permission' };
      const rec = { id: op.opId, parcel: { id: op.parcelId }, status: 'recorded', updatedAt: this.tick(), ...(op.data as object) };
      this.activities.set(op.opId, rec);
      return { ...base, status: 'applied', record: rec };
    }
    if (op.type === 'task.create') {
      if (this.tasks.has(op.opId)) return { ...base, status: 'duplicate', record: this.tasks.get(op.opId) };
      const rec = { id: op.opId, status: 'open', updatedAt: this.tick(), ...(op.data as object) };
      this.tasks.set(op.opId, rec);
      return { ...base, status: 'applied', record: rec };
    }
    if (op.type === 'task.complete' || op.type === 'task.cancel') {
      const cur = this.tasks.get(String(op.targetId));
      if (!cur) return { ...base, status: 'rejected', code: 'task_not_found' };
      const want = op.type === 'task.complete' ? 'done' : 'cancelled';
      if (cur.status !== 'open') return cur.status === want ? { ...base, status: 'duplicate', record: cur } : { ...base, status: 'conflict', code: 'task_closed', serverRecord: cur };
      Object.assign(cur, { status: want, updatedAt: this.tick() });
      return { ...base, status: 'applied', record: cur };
    }
    return { ...base, status: 'rejected', code: 'unsupported' };
  }

  private pull(entity: string, cursor: string | null, limit: number) {
    const source: any[] = entity === 'plants' ? [...this.plants.values()] : entity === 'tasks' ? [...this.tasks.values()] : entity === 'activities' ? [...this.activities.values()] : entity === 'parcels' ? this.parcels : [];
    const after = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) : 0;
    const sorted = source.filter((r) => Date.parse(r.updatedAt ?? '1970') / 1000 > after).sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const items = sorted.slice(0, limit || 500);
    const last = items[items.length - 1];
    return {
      entity,
      items,
      nextCursor: last ? Buffer.from(String(Date.parse(last.updatedAt) / 1000)).toString('base64url') : null,
      hasMore: items.length < sorted.length,
      serverTime: new Date().toISOString(),
    };
  }
}

function json(status: number, body: unknown): Response {
  return { status, ok: status < 400, text: async () => JSON.stringify(body) } as unknown as Response;
}

export function makeApi(server: FakeServer, token: string | null = 'tok') {
  return new ApiClient({ baseUrl: 'http://x/api/v1', getToken: async () => token, fetchFn: server.handle as any });
}
