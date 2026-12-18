/**
 * Area units. All areas are stored in square metres; conversion happens only
 * at the display edge. 1 Greek stremma = 1,000 m², 1 hectare = 10,000 m².
 */
export const AREA_UNITS = ['m2', 'ha', 'stremma'] as const;
export type AreaUnit = (typeof AREA_UNITS)[number];

const M2_PER_UNIT: Record<AreaUnit, number> = {
  m2: 1,
  ha: 10_000,
  stremma: 1_000,
};

export function fromSquareMetres(m2: number, unit: AreaUnit): number {
  if (!Number.isFinite(m2) || m2 < 0) throw new RangeError('Area must be a non-negative number');
  return m2 / M2_PER_UNIT[unit];
}

export function toSquareMetres(value: number, unit: AreaUnit): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError('Area must be a non-negative number');
  return value * M2_PER_UNIT[unit];
}

const UNIT_LABELS: Record<AreaUnit, { el: string; en: string }> = {
  m2: { el: 'τ.μ.', en: 'm²' },
  ha: { el: 'εκτ.', en: 'ha' },
  stremma: { el: 'στρ.', en: 'stremma' },
};

export function formatArea(m2: number, unit: AreaUnit, locale: 'el' | 'en' = 'el'): string {
  const value = fromSquareMetres(m2, unit);
  const digits = unit === 'm2' ? 0 : 2;
  const formatted = new Intl.NumberFormat(locale === 'el' ? 'el-GR' : 'en-GB', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
  return `${formatted} ${UNIT_LABELS[unit][locale]}`;
}
