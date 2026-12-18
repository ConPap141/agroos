import type { Op } from './types';

/** A photo waiting on the phone to be sent for an activity. */
export interface Upload {
  /** Chosen on the phone and sent with the file, so a repeated upload never duplicates. */
  id: string;
  /** The activity's id (the opId of its creation). */
  activityId: string;
  fileUri: string;
  fileName: string;
  contentType: string;
  caption: string | null;
  status: 'pending' | 'failed';
  attempts: number;
  lastError: string | null;
  createdAt: number;
}

export interface ActivityInput {
  type: string;
  customType?: string;
  cropSeasonId?: string;
  startedAt: string;
  notes?: string;
  products?: { productId: string; quantity: number; unit: string }[];
}

/** An activity for the whole parcel, as the phone records it in the field. */
export function activityCreateOp(id: string, parcelId: string, input: ActivityInput): Op {
  const data: Record<string, unknown> = {
    type: input.type,
    startedAt: input.startedAt,
    target: 'whole_parcel',
    products: input.products ?? [],
  };
  if (input.customType) data.customType = input.customType;
  if (input.cropSeasonId) data.cropSeasonId = input.cropSeasonId;
  if (input.notes?.trim()) data.notes = input.notes.trim();
  return { type: 'activity.create', opId: id, parcelId, data };
}

/** What the activity looks like in lists until the server confirms it. */
export function optimisticActivity(op: Op, parcel: { id: string; name?: string }, userId?: string): Record<string, any> {
  const d = op.data as Record<string, any>;
  return {
    id: op.opId,
    status: 'recorded',
    parcel: { id: parcel.id, name: parcel.name ?? '' },
    type: d.type,
    customType: d.customType ?? null,
    startedAt: d.startedAt,
    target: d.target,
    notes: d.notes ?? null,
    products: d.products ?? [],
    createdBy: userId ?? null,
    updatedAt: new Date().toISOString(),
    /** Not yet on the server. */
    localOnly: true,
  };
}

export interface PlantInput {
  lon: number;
  lat: number;
  accuracyM?: number | null;
  cropSeasonId?: string;
  notes?: string;
}

/** A tree registered with the phone's GPS. */
export function plantCreateOp(id: string, parcelId: string, input: PlantInput): Op {
  const data: Record<string, unknown> = { lon: input.lon, lat: input.lat, source: 'gps', healthStatus: 'unknown' };
  if (input.accuracyM != null) data.accuracyM = Math.round(input.accuracyM * 10) / 10;
  if (input.cropSeasonId) data.cropSeasonId = input.cropSeasonId;
  if (input.notes?.trim()) data.notes = input.notes.trim();
  return { type: 'plant.create', opId: id, parcelId, data };
}

export function optimisticPlant(op: Op): Record<string, any> {
  const d = op.data as Record<string, any>;
  return {
    id: op.opId,
    code: null,
    qrToken: null,
    parcelId: op.parcelId,
    cropSeasonId: d.cropSeasonId ?? null,
    variety: null,
    lon: d.lon,
    lat: d.lat,
    locationSource: 'gps',
    locationAccuracyM: d.accuracyM ?? null,
    healthStatus: d.healthStatus ?? 'unknown',
    status: 'active',
    notes: d.notes ?? null,
    updatedAt: new Date().toISOString(),
    localOnly: true,
  };
}

/**
 * Change a tree's notes. `baseUpdatedAt` is the version the person was looking at; if the tree changed on the
 * server meanwhile, the server answers "conflict" and nothing is overwritten.
 */
export function plantNotesOp(opId: string, plant: Record<string, any>, notes: string): Op {
  return { type: 'plant.update', opId, targetId: plant.id, baseUpdatedAt: plant.updatedAt, data: { notes: notes.trim() ? notes.trim() : null } };
}

/** The same record as the phone shows it right after the change. */
export function optimisticPlantNotes(plant: Record<string, any>, notes: string): Record<string, any> {
  return { ...plant, notes: notes.trim() ? notes.trim() : null };
}

/** Reads the tree's token from what a QR code holds: the full link (…/t/<token>) or the bare token. */
export function parseQrToken(text: string): string | null {
  const s = text.trim();
  if (!s || s.length > 500) return null;
  const m = s.match(/\/t\/([A-Za-z0-9_-]{8,64})\/?(?:[?#].*)?$/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{16,64}$/.test(s) ? s : null;
}

// ---------- planned work (tasks) ----------

export interface Recurrence {
  every: number;
  unit: 'day' | 'week' | 'month' | 'year';
  until?: string;
}

export interface TaskInput {
  title: string;
  dueDate: string; // YYYY-MM-DD
  parcelId?: string;
  activityType?: string;
  notes?: string;
  assignedTo?: string;
  remindDaysBefore?: number;
  recurrence?: Recurrence;
}

export function taskCreateOp(id: string, input: TaskInput): Op {
  const data: Record<string, unknown> = { title: input.title.trim(), dueDate: input.dueDate, remindDaysBefore: input.remindDaysBefore ?? 1 };
  if (input.parcelId) data.parcelId = input.parcelId;
  if (input.activityType) data.activityType = input.activityType;
  if (input.notes?.trim()) data.notes = input.notes.trim();
  if (input.assignedTo) data.assignedTo = input.assignedTo;
  if (input.recurrence) data.recurrence = input.recurrence;
  return { type: 'task.create', opId: id, data };
}

export function optimisticTask(op: Op, parcelName?: string | null): Record<string, any> {
  const d = op.data as Record<string, any>;
  return {
    id: op.opId,
    seriesId: op.opId,
    title: d.title,
    parcelId: d.parcelId ?? null,
    parcelName: parcelName ?? null,
    activityType: d.activityType ?? null,
    dueDate: d.dueDate,
    notes: d.notes ?? null,
    assignedTo: d.assignedTo ?? null,
    remindDaysBefore: d.remindDaysBefore ?? 1,
    recurrence: d.recurrence ?? null,
    status: 'open',
    completedOn: null,
    updatedAt: new Date().toISOString(),
    localOnly: true,
  };
}

/** `completedOn`: the day the work was done, in the phone's own calendar. */
export function taskCompleteOp(opId: string, taskId: string, completedOn: string, activityId?: string): Op {
  return { type: 'task.complete', opId, targetId: taskId, data: activityId ? { completedOn, activityId } : { completedOn } };
}
export function taskCancelOp(opId: string, taskId: string, reason?: string): Op {
  return { type: 'task.cancel', opId, targetId: taskId, data: reason?.trim() ? { reason: reason.trim() } : {} };
}
export const optimisticTaskDone = (task: Record<string, any>, completedOn: string) => ({ ...task, status: 'done', completedOn });
export const optimisticTaskCancelled = (task: Record<string, any>) => ({ ...task, status: 'cancelled' });

/** Today in the phone's calendar as YYYY-MM-DD (not UTC, so a job done at 23:30 counts for that day). */
export function localDate(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + n));
}
