import { z } from 'zod';
import { QUANTITY_UNITS } from './activities';

/** Stock is kept in one base unit per kind of measure, so kg, g and t (or l, ml and m3) add up exactly. */
export type Dimension = 'mass' | 'volume' | 'count' | 'time';
type Unit = (typeof QUANTITY_UNITS)[number];

const FACTOR: Record<Unit, { dim: Dimension; f: number }> = {
  g: { dim: 'mass', f: 1 },
  kg: { dim: 'mass', f: 1_000 },
  t: { dim: 'mass', f: 1_000_000 },
  ml: { dim: 'volume', f: 1 },
  l: { dim: 'volume', f: 1_000 },
  m3: { dim: 'volume', f: 1_000_000 },
  pcs: { dim: 'count', f: 1 },
  h: { dim: 'time', f: 1 },
};

export const dimensionOf = (u: Unit): Dimension => FACTOR[u].dim;
export const sameDimension = (a: Unit, b: Unit) => FACTOR[a].dim === FACTOR[b].dim;
/** Quantity in the base unit (g, ml, pcs, h), rounded to 3 decimals like the database. */
export const toBase = (q: number, u: Unit) => Math.round(q * FACTOR[u].f * 1000) / 1000;
export const fromBase = (base: number, u: Unit) => Math.round((base / FACTOR[u].f) * 1e6) / 1e6;

export const StockMovementSchema = z.discriminatedUnion('kind', [
  /** Goods received (bought, delivered). */
  z
    .object({
      kind: z.literal('receipt'),
      quantity: z.number().positive().max(1e9),
      unit: z.enum(QUANTITY_UNITS),
      occurredOn: z.iso.date().optional(),
      costMinor: z.number().int().min(0).max(1e12).optional(),
      note: z.string().trim().max(500).optional(),
    })
    .strict(),
  /** A stock count: what is really there. The difference to the book balance is recorded as an adjustment. */
  z
    .object({
      kind: z.literal('count'),
      quantity: z.number().min(0).max(1e9),
      unit: z.enum(QUANTITY_UNITS),
      occurredOn: z.iso.date().optional(),
      note: z.string().trim().max(500).optional(),
    })
    .strict(),
]);
export type StockMovementInput = z.infer<typeof StockMovementSchema>;
