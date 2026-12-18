'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { ActivityRow } from '@/components/activities/ActivityRow';
import { Alert, Button, ButtonLink, Card, Input, PageLoading, Select } from '@/components/ui';
import { ActivityList, api, Parcel } from '@/lib/api';
import { ACTIVITY_TYPES } from '@/lib/activities';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

const PAGE = 50;

function Activities() {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}`;
  const [parcels, setParcels] = useState<Parcel[]>([]);
  const [type, setType] = useState('');
  const [parcelId, setParcelId] = useState(useSearchParams().get('parcelId') ?? '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [voided, setVoided] = useState(false);
  const [data, setData] = useState<ActivityList | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ items: Parcel[] }>(`${base}/parcels?limit=1000`).then((r) => setParcels(r.items)).catch(() => undefined);
  }, [base]);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (type) q.set('type', type);
    if (parcelId) q.set('parcelId', parcelId);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    if (voided) q.set('includeVoided', 'true');
    try {
      setData(await api<ActivityList>(`${base}/activities?${q}`));
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, type, parcelId, from, to, voided, offset, errorText]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <PageHeader
        title={t('activities.title')}
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={`/o/${org.id}/products`} variant="secondary">
              {t('activities.catalogue')}
            </ButtonLink>
            {can('activity:write') && <ButtonLink href={`/o/${org.id}/activities/new`}>{t('activities.new')}</ButtonLink>}
          </div>
        }
      />
      <div className="space-y-6">
        <Card>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Select label={t('activities.filters.type')} value={type} onChange={(e) => (setType(e.target.value), setOffset(0))}>
              <option value="">{t('activities.filters.all')}</option>
              {ACTIVITY_TYPES.map((x) => (
                <option key={x} value={x}>
                  {t(`activity.type.${x}` as MessageKey)}
                </option>
              ))}
            </Select>
            <Select label={t('activities.filters.parcel')} value={parcelId} onChange={(e) => (setParcelId(e.target.value), setOffset(0))}>
              <option value="">{t('activities.filters.all')}</option>
              {parcels.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Input label={t('activities.filters.from')} type="date" value={from} onChange={(e) => (setFrom(e.target.value), setOffset(0))} />
            <Input label={t('activities.filters.to')} type="date" value={to} onChange={(e) => (setTo(e.target.value), setOffset(0))} />
          </div>
          <label className="mt-4 flex items-center gap-2 text-sm text-stone-600">
            <input type="checkbox" className="accent-brand-700" checked={voided} onChange={(e) => (setVoided(e.target.checked), setOffset(0))} />
            {t('activities.filters.voided')}
          </label>
        </Card>
        {error && <Alert>{error}</Alert>}
        {!data && !error && <PageLoading />}
        {data && (
          <Card title={t('activities.count', { n: String(data.total) })} className="overflow-hidden">
            {data.items.length === 0 ? (
              <p className="text-sm text-stone-500">{t('activities.none')}</p>
            ) : (
              <ul className="-m-5 divide-y divide-stone-100">
                {data.items.map((a) => (
                  <ActivityRow key={a.id} a={a} />
                ))}
              </ul>
            )}
          </Card>
        )}
        {data && data.total > PAGE && (
          <div className="flex gap-2">
            <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              ←
            </Button>
            <Button variant="secondary" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>
              →
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

export default function ActivitiesPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <Activities />
    </Suspense>
  );
}
