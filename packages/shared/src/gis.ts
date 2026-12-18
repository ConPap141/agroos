import { z } from 'zod';

/** GeoJSON geometry input, WGS84 longitude/latitude. Validated again by PostGIS. */
const Position = z
  .tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])
  .rest(z.number()); // tolerate an altitude value, which is ignored
const Ring = z
  .array(Position)
  .min(4, 'A ring needs at least 4 positions (closed)')
  .refine((r) => r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1], 'Each ring must be closed (first position = last)');
const PolygonCoords = z.array(Ring).min(1).max(100);

export const MAX_VERTICES = 20_000;

function countVertices(coords: unknown): number {
  if (Array.isArray(coords) && typeof coords[0] === 'number') return 1;
  return Array.isArray(coords) ? coords.reduce((n: number, c) => n + countVertices(c), 0) : 0;
}

export const PolygonGeometrySchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('Polygon'), coordinates: PolygonCoords }),
    z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(PolygonCoords).min(1).max(100) }),
  ])
  .refine((g) => countVertices(g.coordinates) <= MAX_VERTICES, `At most ${MAX_VERTICES} vertices`);
export type PolygonGeometry = z.infer<typeof PolygonGeometrySchema>;

export const BOUNDARY_SOURCES = ['drawn', 'imported_geojson', 'imported_kml', 'gps_survey', 'other'] as const;

export const CreateFarmSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    region: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(5000).optional(),
  })
  .strict();
export type CreateFarmInput = z.infer<typeof CreateFarmSchema>;

export const UpdateFarmSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    region: z.string().trim().max(200).nullable().optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateFarmInput = z.infer<typeof UpdateFarmSchema>;

export const CreateParcelSchema = z
  .object({
    farmId: z.uuid(),
    name: z.string().trim().min(1).max(200),
    code: z.string().trim().min(1).max(50).optional(),
    notes: z.string().trim().max(5000).optional(),
    geometry: PolygonGeometrySchema,
    source: z.enum(BOUNDARY_SOURCES).default('drawn'),
    accuracyM: z.number().min(0).max(10_000).optional(),
  })
  .strict();
export type CreateParcelInput = z.infer<typeof CreateParcelSchema>;

export const UpdateParcelSchema = z
  .object({
    farmId: z.uuid().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    code: z.string().trim().min(1).max(50).nullable().optional(),
    notes: z.string().trim().max(5000).nullable().optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');
export type UpdateParcelInput = z.infer<typeof UpdateParcelSchema>;

export const CreateBoundaryVersionSchema = z
  .object({
    geometry: PolygonGeometrySchema,
    source: z.enum(BOUNDARY_SOURCES).default('drawn'),
    accuracyM: z.number().min(0).max(10_000).optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();
export type CreateBoundaryVersionInput = z.infer<typeof CreateBoundaryVersionSchema>;

export const ParcelQuerySchema = z.object({
  farmId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'archived']).default('active'),
  /** minLon,minLat,maxLon,maxLat */
  bbox: z
    .string()
    .regex(/^-?\d+(\.\d+)?(,-?\d+(\.\d+)?){3}$/, 'bbox must be minLon,minLat,maxLon,maxLat')
    .optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

export const ImportParcelsSchema = z
  .object({
    format: z.enum(['geojson', 'kml']),
    content: z.string().min(1).max(5_000_000),
    farmId: z.uuid(),
    /** Validate and report without saving. */
    dryRun: z.boolean().default(false),
  })
  .strict();
export type ImportParcelsInput = z.infer<typeof ImportParcelsSchema>;

export const AddCadastralReferenceSchema = z
  .object({
    nationalRef: z
      .string()
      .trim()
      .transform((s) => s.replace(/[\s-]/g, '').toUpperCase())
      .pipe(z.string().regex(/^[0-9A-Z]{12}$/, 'KAEK must be 12 characters')),
    municipality: z.string().trim().max(200).optional(),
    description: z.string().trim().max(1000).optional(),
    source: z.enum(['user_provided', 'user_document']).default('user_provided'),
  })
  .strict();
export type AddCadastralReferenceInput = z.infer<typeof AddCadastralReferenceSchema>;
