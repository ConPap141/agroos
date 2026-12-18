'use client';

import { AREA_UNITS, AreaUnit, formatArea } from '@agroos/shared/units';
import { useI18n } from './i18n';
import { useOrg } from './org';

/** Area formatting in the user's preferred unit (stremma by default). */
export function useArea() {
  const { me } = useOrg();
  const { locale } = useI18n();
  return {
    unit: me.areaUnit as AreaUnit,
    format: (m2: number, unit: AreaUnit = me.areaUnit) => formatArea(m2, unit, locale),
    /** All three units, preferred one first. */
    all: (m2: number) => [me.areaUnit, ...AREA_UNITS.filter((u) => u !== me.areaUnit)].map((u) => formatArea(m2, u, locale)),
  };
}
