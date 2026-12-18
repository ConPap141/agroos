import { z } from 'zod';

/**
 * Parts of a Digital Field Passport that can be shown or withheld (field-level privacy).
 * The overview (parcel name, code, farm, area, perimeter, organization) is always included.
 *
 * - location: boundary and position on the map
 * - cadastre: cadastral references (KAEK) and how the boundary was obtained and verified
 * - notes: the parcel's free-text notes (may hold private remarks, off by default)
 * - crops: current and past crop seasons
 * - trees: tree counts, varieties, health and planting dates
 * - tree_positions: every tree's code and GPS position (needs location and trees)
 * - timeline: chronological history of the parcel
 * - activities: recorded work (spraying, fertilizing...), products used, pre-harvest intervals, photos
 * - production: harvests per year and crop
 * - costs: activity and product costs per year (off by default)
 * - documents: titles and files of the parcel's documents, never ownership, cadastral or invoice documents
 */
export const PASSPORT_SECTIONS = [
  'location',
  'cadastre',
  'notes',
  'crops',
  'trees',
  'tree_positions',
  'timeline',
  'activities',
  'production',
  'costs',
  'documents',
] as const;
export type PassportSection = (typeof PASSPORT_SECTIONS)[number];

/** Sections pre-selected when sharing. */
export const DEFAULT_SHARE_SECTIONS: PassportSection[] = ['location', 'crops', 'trees', 'timeline', 'activities'];

/** Longest a share can last. */
export const MAX_SHARE_DAYS = 730;

const sections = z
  .array(z.enum(PASSPORT_SECTIONS))
  .min(1)
  .max(PASSPORT_SECTIONS.length)
  .transform((s) => [...new Set(s)])
  .refine((s) => !s.includes('tree_positions') || (s.includes('trees') && s.includes('location')), {
    message: 'Tree positions need the trees and location sections',
  });

const expiresAt = z.iso
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) > Date.now(), { message: 'Expiry must be in the future' })
  .refine((v) => Date.parse(v) <= Date.now() + MAX_SHARE_DAYS * 86_400_000, {
    message: `At most ${MAX_SHARE_DAYS} days`,
  });

export const CreateShareSchema = z
  .object({
    email: z
      .email()
      .max(320)
      .transform((e) => e.toLowerCase()),
    sections,
    /** End of access; omitted = until revoked. */
    expiresAt: expiresAt.optional(),
    message: z.string().trim().max(1000).optional(),
  })
  .strict();
export type CreateShareInput = z.infer<typeof CreateShareSchema>;

export const UpdateShareSchema = z
  .object({
    sections: sections.optional(),
    /** null removes the expiry. */
    expiresAt: expiresAt.nullable().optional(),
  })
  .strict()
  .refine((v) => v.sections !== undefined || v.expiresAt !== undefined, { message: 'Nothing to change' });
export type UpdateShareInput = z.infer<typeof UpdateShareSchema>;
