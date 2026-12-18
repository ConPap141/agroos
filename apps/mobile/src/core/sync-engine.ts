import type { Upload } from './builders';
import { ApiClient, ApiError, NetworkError } from './api';
import type { LocalStore } from './store';
import { ENTITIES, ENTITY_OF_OP, Entity, Op, OutboxItem, PushResult, targetIdOf } from './types';

const BATCH = 100;
/** After this many failed deliveries the item is kept but flagged, never dropped. */
export const MANY_ATTEMPTS = 8;

export interface SyncReport {
  pushed: { applied: number; duplicate: number; conflict: number; rejected: number };
  pulled: number;
  photosSent: number;
  /** Set when the connection or the server was unavailable; everything waits for the next try. */
  offline: boolean;
}

export interface EngineOptions {
  api: ApiClient;
  store: LocalStore;
  deviceId: string;
  now?: () => number;
  /** Builds the file part of an upload and removes the local copy afterwards (the phone's file system). */
  files?: { part(u: Upload): unknown; remove(uri: string): Promise<void> };
}

/**
 * Keeps the phone and the server in step.
 *  - Changes made offline wait in the outbox and are sent in order, with ids chosen on the phone,
 *    so sending twice never duplicates anything.
 *  - A conflict never overwrites anything: the server's version is kept beside the person's change
 *    until they decide.
 *  - Downloads resume where they stopped (the cursor is saved after every page).
 */
export class SyncEngine {
  private running: Promise<SyncReport> | null = null;
  private readonly now: () => number;

  constructor(private readonly o: EngineOptions) {
    this.now = o.now ?? Date.now;
  }

  /** Queue a change and show it at once (optimistic), without waiting for the network. */
  async submit(orgId: string, op: Op, optimistic?: Record<string, any>): Promise<void> {
    await this.o.store.addOutbox(orgId, { op, status: 'pending', attempts: 0, lastError: null, serverRecord: null, createdAt: this.now() });
    if (optimistic) await this.o.store.upsertRecords(orgId, ENTITY_OF_OP[op.type], [optimistic]);
  }

  /** One full round: send what is waiting, then fetch what changed. Overlapping calls share one run. */
  sync(orgId: string): Promise<SyncReport> {
    if (this.running) return this.running;
    this.running = this.run(orgId).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(orgId: string): Promise<SyncReport> {
    const report: SyncReport = { pushed: { applied: 0, duplicate: 0, conflict: 0, rejected: 0 }, pulled: 0, photosSent: 0, offline: false };
    try {
      await this.push(orgId, report);
      await this.sendPhotos(orgId, report);
      await this.pull(orgId, report);
    } catch (e) {
      if (e instanceof NetworkError) report.offline = true;
      else throw e; // sign-in expired or an unexpected error: the caller decides
    }
    return report;
  }

  async push(orgId: string, report?: SyncReport): Promise<void> {
    const { store, api, deviceId } = this.o;
    for (;;) {
      const pending = (await store.listOutbox(orgId, 'pending')).slice(0, BATCH);
      if (pending.length === 0) return;
      let results: PushResult[];
      try {
        results = (await api.push(orgId, deviceId, pending.map((p) => p.op))).results;
      } catch (e) {
        if (e instanceof NetworkError) {
          for (const p of pending) await store.updateOutbox(orgId, p.op.opId, { attempts: p.attempts + 1, lastError: e.message });
        }
        throw e;
      }
      const byId = new Map(results.map((r) => [r.opId, r]));
      let progressed = false;
      for (const item of pending) {
        const r = byId.get(item.op.opId);
        if (!r) {
          // The server did not answer for this one: keep it and try again next round.
          await store.updateOutbox(orgId, item.op.opId, { attempts: item.attempts + 1, lastError: 'no answer' });
          continue;
        }
        progressed = true;
        await this.settle(orgId, item, r, report);
      }
      if (!progressed) return;
    }
  }

  /**
   * Photos go after the activity they belong to has reached the server, one at a time.
   * A connection problem stops the round (retried next time); a refusal marks only that photo as failed.
   */
  async sendPhotos(orgId: string, report?: SyncReport): Promise<void> {
    const { store, api, files } = this.o;
    const uploads = await store.listUploads(orgId);
    if (uploads.length === 0) return;
    const waiting = new Set((await store.listOutbox(orgId)).map((i) => i.op.opId));
    for (const u of uploads) {
      if (u.status !== 'pending') continue;
      if (waiting.has(u.activityId)) continue; // the activity itself has not been delivered yet
      try {
        await api.uploadAttachment(orgId, u.activityId, u.id, files ? files.part(u) : { uri: u.fileUri, name: u.fileName, type: u.contentType }, u.caption);
      } catch (e) {
        if (e instanceof NetworkError) {
          await store.updateUpload(orgId, u.id, { attempts: u.attempts + 1, lastError: e.message });
          throw e;
        }
        if (e instanceof ApiError && !e.isAuth) {
          // 404 / 409 / 413 / 415: retrying cannot help. Kept for the person to see.
          const code = e.body?.code ?? e.status;
          await store.updateUpload(orgId, u.id, { status: 'failed', attempts: u.attempts + 1, lastError: String(code) });
          continue;
        }
        throw e;
      }
      await store.removeUpload(orgId, u.id);
      if (files) await files.remove(u.fileUri).catch(() => undefined);
      if (report) report.photosSent++;
    }
  }

  private async settle(orgId: string, item: OutboxItem, r: PushResult, report?: SyncReport) {
    const { store } = this.o;
    const entity = ENTITY_OF_OP[item.op.type];
    if (report) report.pushed[r.status]++;
    switch (r.status) {
      case 'applied':
      case 'duplicate':
        if (r.record) await store.upsertRecords(orgId, entity, [r.record]);
        await store.removeOutbox(orgId, item.op.opId);
        return;
      case 'conflict':
        // The server's version becomes the phone's version; the person's change waits for their decision.
        if (r.serverRecord) await store.upsertRecords(orgId, entity, [r.serverRecord]);
        await store.updateOutbox(orgId, item.op.opId, { status: 'conflict', serverRecord: r.serverRecord ?? null, lastError: r.code ?? 'conflict' });
        return;
      case 'rejected':
        await store.updateOutbox(orgId, item.op.opId, { status: 'rejected', lastError: [r.code, r.message].filter(Boolean).join(': ') });
        return;
    }
  }

  async pull(orgId: string, report?: SyncReport): Promise<void> {
    const { store, api } = this.o;
    for (const entity of ENTITIES) {
      for (;;) {
        const cursor = await store.getCursor(orgId, entity);
        const page = await api.pull(orgId, entity, cursor);
        if (page.items.length) {
          // A record with a change of the person's own still waiting must not be overwritten.
          const protectedIds = await this.waitingTargets(orgId, entity);
          const fresh = page.items.filter((r) => !protectedIds.has(r.id));
          if (fresh.length) await store.upsertRecords(orgId, entity, fresh);
          if (report) report.pulled += fresh.length;
        }
        if (page.nextCursor) await store.setCursor(orgId, entity, page.nextCursor);
        if (!page.hasMore) break;
      }
    }
  }

  private async waitingTargets(orgId: string, entity: Entity): Promise<Set<string>> {
    const items = await this.o.store.listOutbox(orgId);
    return new Set(items.filter((i) => i.status !== 'rejected' && ENTITY_OF_OP[i.op.type] === entity).map((i) => targetIdOf(i.op)));
  }

  /**
   * The person looked at a conflict and decided.
   *  keep_server: drop their change.  retry: send it again against the server's current version.
   */
  async resolveConflict(orgId: string, opId: string, choice: 'keep_server' | 'retry'): Promise<void> {
    const { store } = this.o;
    const item = (await store.listOutbox(orgId, 'conflict')).find((i) => i.op.opId === opId);
    if (!item) return;
    if (choice === 'keep_server') return store.removeOutbox(orgId, opId);
    const server = item.serverRecord;
    const op = { ...item.op };
    if (op.type === 'plant.update' && server) op.baseUpdatedAt = server.updatedAt;
    else if (op.type === 'activity.correct' && server) op.targetId = server.id; // correct the newest version
    else if (op.type === 'activity.void' && server) op.targetId = server.id;
    await store.updateOutbox(orgId, opId, { status: 'pending', op, lastError: null, serverRecord: null });
  }

  /**
   * The person gives up a change that was refused or is in conflict. Photos waiting for that activity go with it,
   * and a record that only ever existed on the phone is removed from the lists.
   */
  async discard(orgId: string, opId: string): Promise<void> {
    const { store, files } = this.o;
    const item = (await store.listOutbox(orgId)).find((i) => i.op.opId === opId);
    if (!item || item.status === 'pending') return; // waiting changes are never dropped silently
    await store.removeOutbox(orgId, opId);
    for (const u of await store.listUploads(orgId)) {
      if (u.activityId !== opId) continue;
      await store.removeUpload(orgId, u.id);
      if (files) await files.remove(u.fileUri).catch(() => undefined);
    }
    if (item.op.type === 'activity.create' || item.op.type === 'plant.create' || item.op.type === 'task.create') {
      await store.removeRecord(orgId, ENTITY_OF_OP[item.op.type], opId);
    }
  }

  /** Counts for the status bar. */
  async status(orgId: string) {
    const all = await this.o.store.listOutbox(orgId);
    const count = (s: OutboxItem['status']) => all.filter((i) => i.status === s).length;
    const ups = await this.o.store.listUploads(orgId);
    const photos = ups.length;
    const photosFailed = ups.filter((u) => u.status === 'failed').length;
    return { pending: count('pending'), conflicts: count('conflict'), rejected: count('rejected'), photos, photosFailed, stuck: all.filter((i) => i.status === 'pending' && i.attempts >= MANY_ATTEMPTS).length };
  }
}

export { ApiError, NetworkError };
