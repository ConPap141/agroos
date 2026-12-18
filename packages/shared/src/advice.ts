import { z } from 'zod';

/** Agronomist advice on a parcel: a recommendation with a conversation, which the farm can turn into planned work. */
export const ADVICE_PRIORITIES = ['info', 'important', 'urgent'] as const;
export type AdvicePriority = (typeof ADVICE_PRIORITIES)[number];

export const ADVICE_STATUSES = ['open', 'acknowledged', 'done', 'declined', 'withdrawn'] as const;
export type AdviceStatus = (typeof ADVICE_STATUSES)[number];

const text = (max: number) => z.string().trim().max(max);

export const CreateAdviceSchema = z
  .object({
    parcelId: z.uuid(),
    title: text(200).min(1),
    body: text(4000).min(1),
    priority: z.enum(ADVICE_PRIORITIES).default('info'),
    /** When the work should be done by, if the advice is time-bound. */
    dueDate: z.iso.date().optional(),
  })
  .strict();
export type CreateAdviceInput = z.infer<typeof CreateAdviceSchema>;

/** The author edits their advice while it is still open or acknowledged. */
export const UpdateAdviceSchema = z
  .object({
    title: text(200).min(1).optional(),
    body: text(4000).min(1).optional(),
    priority: z.enum(ADVICE_PRIORITIES).optional(),
    dueDate: z.iso.date().nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });
export type UpdateAdviceInput = z.infer<typeof UpdateAdviceSchema>;

/** The farm acknowledges, completes or declines; the agronomist can withdraw. A note is kept in the conversation. */
export const AdviceStatusSchema = z
  .object({
    status: z.enum(['acknowledged', 'done', 'declined', 'withdrawn']),
    note: text(1000).optional(),
  })
  .strict();
export type AdviceStatusInput = z.infer<typeof AdviceStatusSchema>;

export const AdviceMessageSchema = z.object({ body: text(2000).min(1) }).strict();
export type AdviceMessageInput = z.infer<typeof AdviceMessageSchema>;

/** Turn advice into planned work. Defaults come from the advice itself. */
export const AdviceToTaskSchema = z
  .object({
    dueDate: z.iso.date().optional(),
    assignedTo: z.uuid().optional(),
    remindDaysBefore: z.number().int().min(0).max(30).default(1),
  })
  .strict();
export type AdviceToTaskInput = z.infer<typeof AdviceToTaskSchema>;

export const AdviceQuerySchema = z
  .object({
    parcelId: z.uuid().optional(),
    status: z.enum(ADVICE_STATUSES).optional(),
    /** true = only advice still needing the farm's attention (open or acknowledged). */
    active: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type AdviceQuery = z.infer<typeof AdviceQuerySchema>;
