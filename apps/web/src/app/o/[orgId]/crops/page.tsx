'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { CropDistribution } from '@/components/crops/CropDistribution';
import { Alert, Card, PageLoading } from '@/components/ui';
import { api, CropSeason, CropSummary } from '@/lib/api';
import { categoryColor, cropName } from '@/lib/crops';
import { useErrorText } from '@/lib/errors';
import { useArea } from '@/lib/format';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

export default function CropsPage() {
  const { org } = useOrg();
  const { t, locale, formatDate } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const [summary, setSummary] = useState<CropSummary | null>(null);
  const [seasons, setSeasons] = useState<CropSeason[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api<CropSummary>(`/organizations/${org.id}/crops/summary`), api<CropSeason[]>(`/organizations/${org.id}/crop-seasons?status=active`)])
      .then(([s, l]) => (setSummary(s), setSeasons(l)))
      .catch((e) => setError(errorText(e)));
  }, [org.id, errorText]);

  if (!summary || !seasons) return error ? <Alert>{error}</Alert> : <PageLoading />;

  return (
    <>
      <PageHeader title={t('crops.title')} />
      <div className="space-y-6">
        <Card title={t('crops.distribution')}>
          {summary.totalParcelAreaM2 === 0 ? <p className="text-sm text-stone-500">{t('parcels.none')}</p> : <CropDistribution summary={summary} />}
        </Card>

        <Card title={`${t('crops.activeList')} (${seasons.length})`}>
          {seasons.length === 0 ? (
            <p className="text-sm text-stone-500">{t('crops.empty')}</p>
          ) : (
            <div className="-mx-5 overflow-x-auto">
              <table className="w-full min-w-[42rem] text-left text-sm">
                <thead className="border-y border-stone-100 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
                  <tr>
                    <th className="px-5 py-2 font-medium">{t('crops.variety')}</th>
                    <th className="px-3 py-2 font-medium">{t('crops.parcel')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('parcel.area')}</th>
                    <th className="px-3 py-2 font-medium">{t('crops.irrigation')}</th>
                    <th className="px-5 py-2 font-medium">{t('crops.startDate')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {seasons.map((s) => (
                    <tr key={s.id} className="hover:bg-stone-50">
                      <td className="px-5 py-2.5">
                        <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: categoryColor(s.category.key) }} />
                        {cropName(s, locale)}
                      </td>
                      <td className="px-3 py-2.5">
                        <Link href={`/o/${org.id}/parcels/${s.parcelId}`} className="font-medium text-brand-800 hover:underline">
                          {s.parcelName}
                        </Link>
                        <span className="ml-2 text-xs text-stone-500">{s.farmName}</span>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{area.format(s.cultivatedAreaM2)}</td>
                      <td className="px-3 py-2.5 text-stone-600">{t(`crops.irrigation.${s.irrigationMethod}` as MessageKey)}</td>
                      <td className="px-5 py-2.5 text-stone-600">{formatDate(s.startDate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
