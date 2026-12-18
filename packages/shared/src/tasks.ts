import { z } from 'zod';
import { ACTIVITY_TYPES } from './activities';

/** Planned work: a job with a due date, optionally repeating, with a reminder before it is due. */
export const RECURRENCE_UNITS = ['day', 'week', 'month', 'year'] as const;
export type RecurrenceUnit = (typeof RECURRENCE_UNITS)[number];

export const RecurrenceSchema = z
  .object({
    /** Every N units: "every 3 weeks" is { every: 3, unit: 'week' }. */
    every: z.number().int().min(1).max(365),
    unit: z.enum(RECURRENCE_UNITS),
    /** No occurrence is created after this date. */
    until: z.iso.date().optional(),
  })
  .strict();
export type Recurrence = z.infer<typeof RecurrenceSchema>;

const text = (max: number) => z.string().trim().max(max);

export const CreateTaskSchema = z
  .object({
    title: text(200).min(1),
    parcelId: z.uuid().optional(),
    activityType: z.enum(ACTIVITY_TYPES).optional(),
    dueDate: z.iso.date(),
    notes: text(2000).optional(),
    assignedTo: z.uuid().optional(),
    /** How many days before the due date the reminder appears (0 = on the day). */
    remindDaysBefore: z.number().int().min(0).max(30).default(1),
    recurrence: RecurrenceSchema.optional(),
  })
  .strict();
export type CreateTaskInput = z.infer<typeof CreateTaskSchema>;

/** Only open tasks can be edited. `null` clears an optional field. */
export const UpdateTaskSchema = z
  .object({
    title: text(200).min(1).optional(),
    parcelId: z.uuid().nullable().optional(),
    activityType: z.enum(ACTIVITY_TYPES).nullable().optional(),
    dueDate: z.iso.date().optional(),
    notes: text(2000).nullable().optional(),
    assignedTo: z.uuid().nullable().optional(),
    remindDaysBefore: z.number().int().min(0).max(30).optional(),
    recurrence: RecurrenceSchema.nullable().optional(),
  })
  .strict();
export type UpdateTaskInput = z.infer<typeof UpdateTaskSchema>;

export const CompleteTaskSchema = z
  .object({
    /** The day the work was done (default: today). The next occurrence is counted from here. */
    completedOn: z.iso.date().optional(),
    /** The activity recorded for this job, if any. */
    activityId: z.uuid().optional(),
  })
  .strict();
export type CompleteTaskInput = z.infer<typeof CompleteTaskSchema>;

export const CancelTaskSchema = z.object({ reason: text(500).optional() }).strict();
export type CancelTaskInput = z.infer<typeof CancelTaskSchema>;

export const TASK_STATUSES = ['open', 'done', 'cancelled'] as const;
export const TaskQuerySchema = z
  .object({
    status: z.enum(TASK_STATUSES).optional(),
    parcelId: z.uuid().optional(),
    assignedTo: z.union([z.uuid(), z.literal('me')]).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();
export type TaskQuery = z.infer<typeof TaskQuerySchema>;

function parse(d: string): Date {
  return new Date(`${d}T00:00:00.000Z`);
}
function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** `base` + n units. Months and years keep the day of month where possible (31 Jan + 1 month = 28/29 Feb). */
export function addInterval(base: string, n: number, unit: RecurrenceUnit): string {
  const d = parse(base);
  if (unit === 'day' || unit === 'week') {
    d.setUTCDate(d.getUTCDate() + n * (unit === 'week' ? 7 : 1));
    return fmt(d);
  }
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n * (unit === 'year' ? 12 : 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fmt(d);
}

/**
 * The due date of the next occurrence: the first one on the schedule that is after both the date this
 * one was due and the day it was done. A job done three weeks late does not leave an already-overdue
 * copy behind. Counted from the original due date each time, so month-end dates do not drift.
 * Returns null when the series has ended.
 */
export function nextDueDate(dueDate: string, rule: Recurrence, completedOn: string): string | null {
  const after = completedOn > dueDate ? completedOn : dueDate;
  let k = 1;
  let next = addInterval(dueDate, rule.every * k, rule.unit);
  while (next <= after && k < 5000) {
    k++;
    next = addInterval(dueDate, rule.every * k, rule.unit);
  }
  if (next <= after) return null;
  if (rule.until && next > rule.until) return null;
  return next;
}
