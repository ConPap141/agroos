'use client';

import { useEffect, useState } from 'react';
import { ButtonLink, Card } from '@/components/ui';
import { ActivityList, api } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';
import { ActivityRow } from './ActivityRow';

/** Latest activities of one parcel, with a shortcut to record a new one. */
export function ParcelActivities({ parcelId }: { parcelId: string }) {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const [data, setData] = useState<ActivityList | null>(null);

  useEffect(() => {
    api<ActivityList>(`/organizations/${org.id}/activities?parcelId=${parcelId}&limit=8`).then(setData).catch(() => setData(null));
  }, [org.id, parcelId]);

  return (
    <Card
      title={t('activities.recent')}
      className="overflow-hidden"
      actions={
        <div className="flex gap-2">
          {data && data.total > 8 && (
            <ButtonLink href={`/o/${org.id}/activities?parcelId=${parcelId}`} variant="ghost">
              {t('activities.all')} ({data.total})
            </ButtonLink>
          )}
          {can('activity:write') && (
            <ButtonLink href={`/o/${org.id}/activities/new?parcelId=${parcelId}`} variant="secondary">
              + {t('activities.new')}
            </ButtonLink>
          )}
        </div>
      }
    >
      {!data || data.items.length === 0 ? (
        <p className="text-sm text-stone-500">{t('activities.none')}</p>
      ) : (
        <ul className="-m-5 divide-y divide-stone-100">
          {data.items.map((a) => (
            <ActivityRow key={a.id} a={a} showParcel={false} />
          ))}
        </ul>
      )}
    </Card>
  );
}
