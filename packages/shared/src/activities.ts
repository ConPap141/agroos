import { z } from 'zod';
import { PolygonGeometrySchema } from './gis';

export const ACTIVITY_TYPES = [
  'spraying',
  'fertilization',
  'irrigation',
  'pruning',
  'harvesting',
  'planting',
  'weed_control',
  'pest_management',
  'disease_management',
  'soil_preparation',
  'machinery',
  'other',
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

/** Activity types that normally use plant protection products (pre-harvest interval applies). */
export const PROTECTION_TYPES: readonly ActivityType[] = ['spraying', 'weed_control', 'pest_management', 'disease_management'];

export const PRODUCT_KINDS = ['crop_protection', 'fertilizer', 'seed', 'water', 'fuel', 'other'] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const QUANTITY_UNITS = ['kg', 'g', 'l', 'ml', 't', 'm3', 'pcs', 'h'] as const;
export type QuantityUnit = (typeof QUANTITY_UNITS)[number];

export const RATE_UNITS = [
  'kg_per_stremma',
  'l_per_stremma',
  'kg_per_ha',
  'l_per_ha',
  'g_per_100l',
  'ml_per_100l',
  'kg_per_tree',
  'l_per_tree',
  'm3_per_stremma',
] as const;
export type RateUnit = (typeof RATE_UNITS)[number];

export const HARVEST_UNITS = ['kg', 't', 'l', 'pcs', 'crates'] as const;
export type HarvestUnit = (typeof HARVEST_UNITS)[number];

export const ACTIVITY_TARGETS = ['whole_parcel', 'area', 'trees'] as const;

/** Most trees one activity can name. */
export const MAX_ACTIVITY_PLANTS = 20_000;

const text = (max: number) => z.string().trim().max(max);
/** Money is entered in euros with cents and stored as integer cents. */
const money = z.number().min(0).max(100_000_000).multipleOf(0.01);

export const CreateProductSchema = z
  .object({
    name: text(200).min(1),
    kind: z.enum(PRODUCT_KINDS),
    activeIngredient: text(300).optional(),
    authorizationNumber: text(100).optional(),
    manufacturer: text(200).optional(),
    defaultUnit: z.enum(QUANTITY_UNITS),
    phiDays: z.number().int().min(0).max(365).optional(),
    reentryHours: z.number().int().min(0).max(720).optional(),
    notes: text(2000).optional(),
  })
  .strict();
export type CreateProductInput = z.infer<typeof CreateProductSchema>;

export const UpdateProductSchema = z
  .object({
    name: text(200).min(1).optional(),
    activeIngredient: text(300).nullable().optional(),
    authorizationNumber: text(100).nullable().optional(),
    manufacturer: text(200).nullable().optional(),
    defaultUnit: z.enum(QUANTITY_UNITS).optional(),
    phiDays: z.number().int().min(0).max(365).nullable().optional(),
    reentryHours: z.number().int().min(0).max(720).nullable().optional(),
    notes: text(2000).nullable().optional(),
    status: z.enum(['active', 'archived']).optional(),
    /** Warn when stock falls to this amount (in the product's own unit). */
    lowStockThreshold: z.number().min(0).max(1e9).nullable().optional(),
  })
  .strict();
export type UpdateProductInput = z.infer<typeof UpdateProductSchema>;

const ProductLineSchema = z
  .object({
    productId: z.uuid(),
    quantity: z.number().min(0).max(1e9),
    unit: z.enum(QUANTITY_UNITS),
    rate: z.number().min(0).max(1e9).optional(),
    rateUnit: z.enum(RATE_UNITS).optional(),
    cost: money.optional(),
  })
  .strict()
  .refine((l) => (l.rate === undefined) === (l.rateUnit === undefined), { message: 'Give the rate together with its unit' });

const WeatherSchema = z
  .object({
    temperatureC: z.number().min(-40).max(60).optional(),
    windKmh: z.number().min(0).max(250).optional(),
    humidityPct: z.number().min(0).max(100).optional(),
    conditions: z.enum(['clear', 'partly_cloudy', 'cloudy', 'rain', 'fog', 'snow']).optional(),
  })
  .strict();

const activityBody = z
  .object({
    type: z.enum(ACTIVITY_TYPES),
    customType: text(100).optional(),
    cropSeasonId: z.uuid().optional(),
    startedAt: z.iso.datetime({ offset: true }),
    endedAt: z.iso.datetime({ offset: true }).optional(),
    target: z.enum(ACTIVITY_TARGETS).default('whole_parcel'),
    /** Part of the parcel (target = area). Clipped to the parcel boundary. */
    area: PolygonGeometrySchema.optional(),
    /** Selected trees (target = trees). */
    plantIds: z.array(z.uuid()).max(MAX_ACTIVITY_PLANTS).optional(),
    responsibleUserId: z.uuid().optional(),
    performedBy: text(200).optional(),
    cost: money.optional(),
    weather: WeatherSchema.optional(),
    products: z.array(ProductLineSchema).max(30).default([]),
    harvestQuantity: z.number().min(0).max(1e12).optional(),
    harvestUnit: z.enum(HARVEST_UNITS).optional(),
    harvestQuality: text(500).optional(),
    notes: text(5000).optional(),
  })
  .strict();

function checkActivity(a: z.infer<typeof activityBody>, ctx: z.RefinementCtx) {
  if (a.type === 'other' && !a.customType) ctx.addIssue({ code: 'custom', path: ['customType'], message: 'Describe the activity' });
  if (a.target === 'area' && !a.area) ctx.addIssue({ code: 'custom', path: ['area'], message: 'Draw the treated area' });
  if (a.target !== 'area' && a.area) ctx.addIssue({ code: 'custom', path: ['area'], message: 'Area is only for target "area"' });
  if (a.target === 'trees' && !a.plantIds?.length) ctx.addIssue({ code: 'custom', path: ['plantIds'], message: 'Select at least one tree' });
  if (a.target !== 'trees' && a.plantIds?.length) ctx.addIssue({ code: 'custom', path: ['plantIds'], message: 'Trees are only for target "trees"' });
  if (a.endedAt && Date.parse(a.endedAt) < Date.parse(a.startedAt)) {
    ctx.addIssue({ code: 'custom', path: ['endedAt'], message: 'Ends before it starts' });
  }
  if (Date.parse(a.startedAt) > Date.now() + 86_400_000) {
    ctx.addIssue({ code: 'custom', path: ['startedAt'], message: 'Activities record work that was done, not future plans' });
  }
  const harvest = a.harvestQuantity !== undefined || a.harvestUnit !== undefined || a.harvestQuality !== undefined;
  if (harvest && a.type !== 'harvesting') ctx.addIssue({ code: 'custom', path: ['harvestQuantity'], message: 'Only for harvesting' });
  if ((a.harvestQuantity === undefined) !== (a.harvestUnit === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['harvestUnit'], message: 'Give the quantity together with its unit' });
  }
}

export const CreateActivitySchema = activityBody.superRefine(checkActivity);
export type CreateActivityInput = z.infer<typeof CreateActivitySchema>;

/** A correction replaces the whole activity with a new version and says why. */
export const CorrectActivitySchema = activityBody
  .extend({ reason: text(1000).min(3) })
  .superRefine((a, ctx) => checkActivity(a, ctx));
export type CorrectActivityInput = z.infer<typeof CorrectActivitySchema>;

export const VoidActivitySchema = z.object({ reason: text(1000).min(3) }).strict();
export type VoidActivityInput = z.infer<typeof VoidActivitySchema>;

export const ActivityQuerySchema = z
  .object({
    parcelId: z.uuid().optional(),
    type: z.enum(ACTIVITY_TYPES).optional(),
    cropSeasonId: z.uuid().optional(),
    plantId: z.uuid().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    includeVoided: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();
export type ActivityQuery = z.infer<typeof ActivityQuerySchema>;

/** `id`: chosen by the phone, so sending the same photo again (after a dropped connection) adds nothing new. */
export const UploadAttachmentSchema = z.object({ caption: text(500).optional(), id: z.uuid().optional() }).strict();
