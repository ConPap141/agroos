import { z } from 'zod';

export const CULTIVATION_MODELS = ['individual', 'area', 'row', 'custom'] as const;
export type CultivationModel = (typeof CULTIVATION_MODELS)[number];

export const IRRIGATION_METHODS = ['none', 'drip', 'micro_sprinkler', 'sprinkler', 'surface', 'subsurface', 'other'] as const;
export const DENSITY_UNITS = ['plants_per_stremma', 'plants_per_ha', 'kg_seed_per_stremma', 'kg_seed_per_ha'] as const;

const isoDate = z.iso.date();

export const SoilSchema = z
  .object({
    texture: z.enum(['sandy', 'loamy', 'clay', 'silty', 'stony', 'other']).optional(),
    ph: z.number().min(0).max(14).optional(),
    organicMatterPct: z.number().min(0).max(100).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict();

export const CreateCropCategorySchema = z
  .object({
    nameEl: z.string().trim().min(1).max(100),
    nameEn: z.string().trim().min(1).max(100),
    cultivationModel: z.enum(CULTIVATION_MODELS),
    isPerennial: z.boolean().default(false),
  })
  .strict();
export type CreateCropCategoryInput = z.infer<typeof CreateCropCategorySchema>;

export const CreateCropVarietySchema = z
  .object({
    categoryId: z.uuid(),
    speciesEl: z.string().trim().min(1).max(100),
    speciesEn: z.string().trim().min(1).max(100),
    scientificName: z.string().trim().max(150).optional(),
    varietyName: z.string().trim().max(100).optional(),
  })
  .strict();
export type CreateCropVarietyInput = z.infer<typeof CreateCropVarietySchema>;

const seasonFields = {
  cultivationModel: z.enum(CULTIVATION_MODELS).optional(),
  productionSeason: z.string().regex(/^\d{4}(-\d{4})?$/, 'e.g. 2026 or 2026-2027').optional(),
  cultivatedAreaM2: z.number().positive().max(50_000_000),
  plantingDensity: z.number().positive().max(1_000_000).optional(),
  densityUnit: z.enum(DENSITY_UNITS).optional(),
  rowSpacingM: z.number().positive().max(100).optional(),
  plantSpacingM: z.number().positive().max(100).optional(),
  irrigationMethod: z.enum(IRRIGATION_METHODS).default('none'),
  soil: SoilSchema.default({}),
  notes: z.string().trim().max(5000).optional(),
};

const densityPair = (v: { plantingDensity?: number; densityUnit?: string }) =>
  (v.plantingDensity === undefined) === (v.densityUnit === undefined);

export const CreateCropSeasonSchema = z
  .object({ varietyId: z.uuid(), startDate: isoDate, ...seasonFields })
  .strict()
  .refine(densityPair, { message: 'plantingDensity and densityUnit go together', path: ['densityUnit'] });
export type CreateCropSeasonInput = z.infer<typeof CreateCropSeasonSchema>;

export const UpdateCropSeasonSchema = z
  .object({
    startDate: isoDate.optional(),
    productionSeason: seasonFields.productionSeason.nullable(),
    cultivatedAreaM2: seasonFields.cultivatedAreaM2.optional(),
    plantingDensity: z.number().positive().max(1_000_000).nullable().optional(),
    densityUnit: z.enum(DENSITY_UNITS).nullable().optional(),
    rowSpacingM: z.number().positive().max(100).nullable().optional(),
    plantSpacingM: z.number().positive().max(100).nullable().optional(),
    irrigationMethod: z.enum(IRRIGATION_METHODS).optional(),
    soil: SoilSchema.optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateCropSeasonInput = z.infer<typeof UpdateCropSeasonSchema>;

export const EndCropSeasonSchema = z
  .object({
    endDate: isoDate,
    reason: z.string().trim().max(500).optional(),
    /** "cancelled": entered by mistake; kept for the audit trail, hidden from history. */
    outcome: z.enum(['ended', 'cancelled']).default('ended'),
  })
  .strict();
export type EndCropSeasonInput = z.infer<typeof EndCropSeasonSchema>;
