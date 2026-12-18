import { z } from 'zod';

/** What a document is. The first three are sensitive: only people with `document:sensitive` see them. */
export const DOCUMENT_CATEGORIES = ['ownership', 'cadastral', 'invoice', 'soil_analysis', 'certification', 'report', 'map', 'other'] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

/** Ownership, cadastral and financial documents. Never shared through a passport. */
export const SENSITIVE_DOCUMENT_CATEGORIES: readonly DocumentCategory[] = ['ownership', 'cadastral', 'invoice'];
export const isSensitiveCategory = (c: string) => (SENSITIVE_DOCUMENT_CATEGORIES as readonly string[]).includes(c);

const text = (max: number) => z.string().trim().max(max);

/** Tags: lower-case, no commas, up to 10. From a form they arrive as one comma-separated string. */
const tagList = z
  .array(z.string().trim().toLowerCase().min(1).max(30).regex(/^[^,;\n]+$/))
  .max(10)
  .transform((t) => [...new Set(t)]);
const tags = z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v), tagList);

/** Multipart form fields of an upload. `documentId` adds a new version of an existing document. */
export const UploadDocumentSchema = z
  .object({
    category: z.enum(DOCUMENT_CATEGORIES).optional(),
    title: text(200).min(1).optional(),
    description: text(1000).optional(),
    tags: tags.optional(),
    parcelId: z.uuid().optional(),
    plantId: z.uuid().optional(),
    /** For a new version: what changed. */
    note: text(500).optional(),
  })
  .strict();
export type UploadDocumentInput = z.infer<typeof UploadDocumentSchema>;

export const UpdateDocumentSchema = z
  .object({
    category: z.enum(DOCUMENT_CATEGORIES).optional(),
    title: text(200).min(1).optional(),
    description: text(1000).nullable().optional(),
    tags: tagList.optional(),
    parcelId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });
export type UpdateDocumentInput = z.infer<typeof UpdateDocumentSchema>;

export const DocumentQuerySchema = z
  .object({
    q: text(100).optional(),
    category: z.enum(DOCUMENT_CATEGORIES).optional(),
    tag: z.string().trim().toLowerCase().max(30).optional(),
    parcelId: z.uuid().optional(),
    plantId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();
export type DocumentQuery = z.infer<typeof DocumentQuerySchema>;
