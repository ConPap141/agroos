import { z } from 'zod';
import { CorrectActivitySchema, CreateActivitySchema } from './activities';
import { CreatePlantSchema, UpdatePlantSchema } from './plants';
import { CancelTaskSchema, CompleteTaskSchema, CreateTaskSchema } from './tasks';

/**
 * Offline sync contract between the mobile app and the API.
 *
 * Every operation carries an `opId` made by the phone. For creations the opId IS the id of the
 * new record, so sending the same operation twice can never create two records.
 */
export const SYNC_ENTITIES = ['parcels', 'plants', 'activities', 'products', 'crop-seasons', 'tasks', 'stock'] as const;
export type SyncEntity = (typeof SYNC_ENTITIES)[number];

export const MAX_SYNC_OPS = 100;

const opId = z.uuid();

export const SyncOpSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('activity.create'), opId, parcelId: z.uuid(), data: CreateActivitySchema }).strict(),
  /** targetId: the activity version the person was looking at. opId: id of the new version. */
  z.object({ type: z.literal('activity.correct'), opId, targetId: z.uuid(), data: CorrectActivitySchema }).strict(),
  z
    .object({ type: z.literal('activity.void'), opId, targetId: z.uuid(), reason: z.string().trim().min(3).max(1000) })
    .strict(),
  z.object({ type: z.literal('plant.create'), opId, parcelId: z.uuid(), data: CreatePlantSchema }).strict(),
  /** baseUpdatedAt: the plant's updatedAt as the phone last saw it. A different value means a conflict. */
  z
    .object({ type: z.literal('plant.update'), opId, targetId: z.uuid(), baseUpdatedAt: z.iso.datetime(), data: UpdatePlantSchema })
    .strict(),
  /** A planned job made on the phone. opId is the task's id. */
  z.object({ type: z.literal('task.create'), opId, data: CreateTaskSchema }).strict(),
  /** Done already (by anyone) means nothing happens twice: the answer is "duplicate". */
  z.object({ type: z.literal('task.complete'), opId, targetId: z.uuid(), data: CompleteTaskSchema }).strict(),
  z.object({ type: z.literal('task.cancel'), opId, targetId: z.uuid(), data: CancelTaskSchema }).strict(),
]);
export type SyncOp = z.infer<typeof SyncOpSchema>;

export const SyncPushSchema = z
  .object({
    deviceId: z.string().trim().min(1).max(100),
    /** Validated one by one, so one bad operation does not block the others. */
    ops: z.array(z.record(z.string(), z.unknown())).min(1).max(MAX_SYNC_OPS),
  })
  .strict();
export type SyncPushInput = z.infer<typeof SyncPushSchema>;

export const SYNC_STATUSES = ['applied', 'duplicate', 'conflict', 'rejected'] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export const SyncPullQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type SyncPullQuery = z.infer<typeof SyncPullQuerySchema>;
