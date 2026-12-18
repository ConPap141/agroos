/**
 * Shapes shared with the API sync contract (see docs/SYNC.md in the repository root).
 * Kept here by hand because the phone app is built separately from the server packages.
 */
export const ENTITIES = ['parcels', 'plants', 'activities', 'products', 'crop-seasons', 'tasks', 'stock'] as const;
export type Entity = (typeof ENTITIES)[number];

export type OpType = 'activity.create' | 'activity.correct' | 'activity.void' | 'plant.create' | 'plant.update' | 'task.create' | 'task.complete' | 'task.cancel';

/** One queued change, in the exact shape the server's push route accepts. */
export interface Op {
  type: OpType;
  opId: string;
  [key: string]: unknown;
}

export type PushStatus = 'applied' | 'duplicate' | 'conflict' | 'rejected';

export interface PushResult {
  opId: string;
  type: string;
  status: PushStatus;
  record?: Record<string, any>;
  serverRecord?: Record<string, any>;
  code?: string;
  message?: string;
}

export interface PullPage {
  entity: Entity;
  items: Record<string, any>[];
  nextCursor: string | null;
  hasMore: boolean;
  serverTime: string;
}

export interface Organization {
  id: string;
  name: string;
  role?: string;
}

/** Waiting to be sent; needs a decision (conflict); or refused by the server (rejected). */
export type OutboxStatus = 'pending' | 'conflict' | 'rejected';

export interface OutboxItem {
  op: Op;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  /** On conflict: the server's version, for the person to compare. */
  serverRecord: Record<string, any> | null;
  createdAt: number;
}

/** Which table a result record belongs to. */
export const ENTITY_OF_OP: Record<OpType, Entity> = {
  'activity.create': 'activities',
  'activity.correct': 'activities',
  'activity.void': 'activities',
  'plant.create': 'plants',
  'plant.update': 'plants',
  'task.create': 'tasks',
  'task.complete': 'tasks',
  'task.cancel': 'tasks',
};

/** The record an operation is about: the new record for a creation, the existing one otherwise. */
export function targetIdOf(op: Op): string {
  return op.type === 'activity.create' || op.type === 'plant.create' || op.type === 'task.create' ? op.opId : String(op.targetId);
}
