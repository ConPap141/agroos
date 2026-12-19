'use client';

import type { CropSummary } from '@/lib/api';
import { categoryColor } from '@/lib/crops';
import { useArea } from '@/lib/format';
import { useI18n } from '@/lib/i18n';

/** Horizontal bars: share of the organization's land per crop category, plus uncultivated land. */
export function CropDistribution({ summary, limit }: { summary: CropSummary; limit?: number }) {
  const { t, locale } = useI18n();
  const area = useArea();
  const total = summary.totalParcelAreaM2 || 1;
  const rows = [
    ...summary.byCategory.map((c) => ({ key: c.key, label: locale === 'el' ? c.nameEl : c.nameEn, areaM2: c.areaM2, color: categoryColor(c.key) })),
    ...(summary.uncultivatedM2 > 0.5 ? [{ key: '_none', label: t('crops.uncultivated'), areaM2: summary.uncultivatedM2, color: 'var(--color-stone-200)' }] : []),
  ].slice(0, limit);

  return (
    <div className="space-y-3">
      <div className="flex h-3 overflow-hidden rounded-full bg-stone-100" aria-hidden>
        {rows.map((r) => (
          <div key={r.key} style={{ width: `${(r.areaM2 / total) * 100}%`, background: r.color }} />
        ))}
      </div>
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-3 text-sm">
            <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: r.color, outline: r.key === '_none' ? '1px solid var(--color-stone-300)' : undefined }} />
            <span className="flex-1 truncate">{r.label}</span>
            <span className="tabular-nums text-stone-500">{Math.round((r.areaM2 / total) * 100)}%</span>
            <span className="w-28 text-right font-medium tabular-nums">{area.format(r.areaM2)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
