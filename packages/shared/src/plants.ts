import { z } from 'zod';

export const HEALTH_STATUSES = ['healthy', 'attention', 'sick', 'dead', 'unknown'] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

/** Largest number of plants one bulk operation may create. */
export const MAX_BULK_PLANTS = 20_000;

const lon = z.number().min(-180).max(180);
const lat = z.number().min(-90).max(90);
const isoDate = z.iso.date();

const plantDetails = {
  cropSeasonId: z.uuid().optional(),
  varietyId: z.uuid().optional(),
  plantingDate: isoDate.optional(),
  estimatedAgeYears: z.number().int().min(0).max(3000).optional(),
  healthStatus: z.enum(HEALTH_STATUSES).default('unknown'),
};

export const CreatePlantSchema = z
  .object({
    lon,
    lat,
    source: z.enum(['gps', 'map']).default('map'),
    accuracyM: z.number().min(0).max(10_000).optional(),
    notes: z.string().trim().max(5000).optional(),
    ...plantDetails,
  })
  .strict();
export type CreatePlantInput = z.infer<typeof CreatePlantSchema>;

export const BulkPlantsSchema = z.discriminatedUnion('mode', [
  z
    .object({
      mode: z.literal('grid'),
      rowSpacingM: z.number().min(0.3).max(100),
      plantSpacingM: z.number().min(0.3).max(100),
      /** Direction of the rows, degrees clockwise from north. */
      angleDeg: z.number().min(-360).max(360).default(0),
      /** Keep this distance from the boundary. */
      marginM: z.number().min(0).max(100).default(1),
      dryRun: z.boolean().default(false),
      ...plantDetails,
    })
    .strict(),
  z
    .object({
      mode: z.literal('points'),
      points: z
        .array(z.object({ lon, lat, code: z.string().trim().min(1).max(40).optional() }).strict())
        .min(1)
        .max(MAX_BULK_PLANTS),
      dryRun: z.boolean().default(false),
      ...plantDetails,
    })
    .strict(),
]);
export type BulkPlantsInput = z.infer<typeof BulkPlantsSchema>;

export const UpdatePlantSchema = z
  .object({
    lon: lon.optional(),
    lat: lat.optional(),
    source: z.enum(['gps', 'map']).optional(),
    accuracyM: z.number().min(0).max(10_000).nullable().optional(),
    cropSeasonId: z.uuid().nullable().optional(),
    varietyId: z.uuid().nullable().optional(),
    plantingDate: isoDate.nullable().optional(),
    estimatedAgeYears: z.number().int().min(0).max(3000).nullable().optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
    /** A locked tree cannot be moved until it is unlocked. */
    locationLocked: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required')
  .refine((v) => (v.lon === undefined) === (v.lat === undefined), 'lon and lat go together');
export type UpdatePlantInput = z.infer<typeof UpdatePlantSchema>;

/** Lock or unlock the position of every active tree on a parcel. */
export const LockPlantsSchema = z.object({ locked: z.boolean() }).strict();
export type LockPlantsInput = z.infer<typeof LockPlantsSchema>;

export const HealthCheckSchema = z
  .object({
    healthStatus: z.enum(HEALTH_STATUSES),
    note: z.string().trim().max(2000).optional(),
    recordedOn: isoDate.optional(),
  })
  .strict();
export type HealthCheckInput = z.infer<typeof HealthCheckSchema>;

export const RemovePlantSchema = z
  .object({
    removedOn: isoDate,
    reason: z.string().trim().max(500).optional(),
    dead: z.boolean().default(false),
  })
  .strict();
export type RemovePlantInput = z.infer<typeof RemovePlantSchema>;

export const PlantQuerySchema = z.object({
  parcelId: z.uuid().optional(),
  groupId: z.uuid().optional(),
  health: z.enum(HEALTH_STATUSES).optional(),
  status: z.enum(['active', 'removed']).default('active'),
  q: z.string().trim().max(40).optional(),
  bbox: z
    .string()
    .regex(/^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}$/, 'bbox must be minLon,minLat,maxLon,maxLat')
    .optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export const CreatePlantGroupSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    parcelId: z.uuid().optional(),
    plantIds: z.array(z.uuid()).max(MAX_BULK_PLANTS).default([]),
  })
  .strict();
export type CreatePlantGroupInput = z.infer<typeof CreatePlantGroupSchema>;

export const GroupMembersSchema = z
  .object({ add: z.array(z.uuid()).max(MAX_BULK_PLANTS).default([]), remove: z.array(z.uuid()).max(MAX_BULK_PLANTS).default([]) })
  .strict();
