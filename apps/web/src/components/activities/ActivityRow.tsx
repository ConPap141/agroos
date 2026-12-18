'use client';

import Link from 'next/link';
import { formatArea } from '@agroos/shared/units';
import { Badge } from '@/components/ui';
import type { Activity } from '@/lib/api';
import { ACTIVITY_COLORS, formatDateTime, formatMoney, formatNumber, treesLabel } from '@/lib/activities';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

export function activityTitle(a: Pick<Activity, 'type' | 'customType'>, t: (k: MessageKey, vars?: Record<string, string>) => string): string {
  return a.type === 'other' && a.customType ? a.customType : t(`activity.type.${a.type}` as MessageKey);
}

/** One activity in a list: what, when, where, with which products. */
export function ActivityRow({ a, showParcel = true }: { a: Activity; showParcel?: boolean }) {
  const { org, me } = useOrg();
  const { t, locale, formatDate } = useI18n();
  return (
    <li>
      <Link href={`/o/${org.id}/activities/${a.id}`} className="flex gap-4 px-5 py-3.5 hover:bg-stone-50">
        <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: ACTIVITY_COLORS[a.type] }} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="font-medium text-stone-900">
              {activityTitle(a, t)}
              {a.status === 'voided' && (
                <span className="ml-2">
                  <Badge>{t('activity.status.voided')}</Badge>
                </span>
              )}
            </p>
            <p className="text-xs text-stone-500">{formatDateTime(a.startedAt, locale)}</p>
          </div>
          <p className="text-sm text-stone-600">
            {showParcel && `${a.parcel.name} · `}
            {a.target === 'trees' ? treesLabel(a.plantCount, t) : formatArea(a.areaM2, me.areaUnit, locale)}
            {a.products.length > 0 && ` · ${a.products.map((p) => `${p.productName} ${formatNumber(p.quantity, locale)} ${t(`unit.${p.unit}` as MessageKey)}`).join(', ')}`}
            {a.harvest && ` · ${formatNumber(a.harvest.quantity, locale)} ${t(`unit.${a.harvest.unit}` as MessageKey)}`}
          </p>
          <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-stone-500">
            {a.totalCostMinor !== null && <span>{formatMoney(a.totalCostMinor, locale, a.currency)}</span>}
            {a.phiUntil && <span className="text-amber-700">{t('activity.phiUntil', { date: formatDate(a.phiUntil) })}</span>}
            {a.photoCount + a.documentCount > 0 && <span>📎 {a.photoCount + a.documentCount}</span>}
            {a.version > 1 && <span>{t('activity.version', { v: String(a.version) })}</span>}
          </p>
        </div>
      </Link>
    </li>
  );
}
