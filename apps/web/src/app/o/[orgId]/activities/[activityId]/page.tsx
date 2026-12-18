'use client';

import { formatArea } from '@agroos/shared/units';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, use, useCallback, useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { activityTitle } from '@/components/activities/ActivityRow';
import { Attachments } from '@/components/activities/Attachments';
import { ParcelMap } from '@/components/map/ParcelMap';
import { Alert, Badge, Button, ButtonLink, Card, Input, PageLoading } from '@/components/ui';
import { ActivityDetail, ActivityWarning, api, ParcelDetail, ParcelFeatureCollection, PlantFeatureCollection } from '@/lib/api';
import { ACTIVITY_COLORS, formatDateTime, formatMoney, formatNumber, treesLabel } from '@/lib/activities';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-stone-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-stone-900">{children}</dd>
    </div>
  );
}

function ActivityPageInner({ activityId }: { activityId: string }) {
  const { org, me, can } = useOrg();
  const { t, locale, formatDate } = useI18n();
  const errorText = useErrorText();
  const uploadFailed = useSearchParams().get('uploadFailed');
  const base = `/organizations/${org.id}`;
  const [a, setA] = useState<ActivityDetail | null>(null);
  const [parcel, setParcel] = useState<ParcelDetail | null>(null);
  const [plants, setPlants] = useState<PlantFeatureCollection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidOpen, setVoidOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const x = await api<ActivityDetail>(`${base}/activities/${activityId}`);
      setA(x);
      return x;
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, activityId, errorText]);

  useEffect(() => {
    load().then((x) => {
      if (!x) return;
      api<ParcelDetail>(`${base}/parcels/${x.parcel.id}`).then(setParcel).catch(() => undefined);
      if (x.target === 'trees') api<PlantFeatureCollection>(`${base}/plants/geojson?parcelId=${x.parcel.id}&limit=5000`).then(setPlants).catch(() => undefined);
    });
  }, [load, base]);

  const fc = useMemo<ParcelFeatureCollection | null>(
    () =>
      parcel && {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: parcel.id,
            properties: { id: parcel.id, name: parcel.name, code: parcel.code, farmId: parcel.farmId, farmName: parcel.farmName, areaM2: parcel.areaM2 },
            geometry: parcel.geometry,
          },
        ],
      },
    [parcel],
  );
  // Only the trees this activity reached.
  const shownPlants = useMemo<PlantFeatureCollection | null>(() => {
    if (!plants || !a) return null;
    const ids = new Set(a.plantIds);
    return { ...plants, features: plants.features.filter((f) => ids.has(f.properties.id)) };
  }, [plants, a]);

  async function doVoid() {
    setBusy(true);
    try {
      await api(`${base}/activities/${activityId}/void`, { method: 'POST', body: { reason: voidReason.trim() } });
      setVoidOpen(false);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const warningText = (w: ActivityWarning) =>
    t(`activity.warn.${w.code}` as MessageKey, {
      product: w.productName ?? '',
      applied: w.appliedOn ? formatDate(w.appliedOn) : '',
      until: w.until ? formatDate(w.until) : '',
    });

  if (error && !a) return <Alert>{error}</Alert>;
  if (!a) return <PageLoading />;
  const current = a.status === 'recorded';
  const canWrite = can('activity:write') && current;

  return (
    <>
      <PageHeader
        title={activityTitle(a, t)}
        actions={
          <div className="flex flex-wrap gap-2">
            {canWrite && <ButtonLink href={`/o/${org.id}/activities/${a.id}/correct`}>{t('activity.correct')}</ButtonLink>}
            <ButtonLink href={`/o/${org.id}/activities`} variant="secondary">
              {t('common.back')}
            </ButtonLink>
          </div>
        }
      />
      <p className="-mt-6 mb-6 flex flex-wrap items-center gap-2 text-sm text-stone-500">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: ACTIVITY_COLORS[a.type] }} />
        <Link href={`/o/${org.id}/parcels/${a.parcel.id}`} className="text-brand-800 hover:underline">
          {a.parcel.name}
        </Link>
        · {formatDateTime(a.startedAt, locale)}
        {a.endedAt && ` – ${formatDateTime(a.endedAt, locale)}`}
        {a.version > 1 && <Badge>{t('activity.version', { v: String(a.version) })}</Badge>}
      </p>

      <div className="space-y-6">
        {uploadFailed && <Alert>{t('activity.someUploadsFailed', { n: uploadFailed })}</Alert>}
        {error && <Alert>{error}</Alert>}
        {a.status === 'superseded' && (
          <Alert tone="info">
            {t('activity.superseded')}{' '}
            {a.currentVersionId && (
              <Link href={`/o/${org.id}/activities/${a.currentVersionId}`} className="font-medium underline">
                {t('activity.openCurrent')}
              </Link>
            )}
          </Alert>
        )}
        {a.voided && <Alert>{t('activity.voided', { reason: a.voided.reason })}</Alert>}
        {a.warnings.map((w, i) => (
          <div key={i} role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            ⚠ {warningText(w)}
          </div>
        ))}

        <div className="grid items-start gap-6 lg:grid-cols-[1fr_22rem]">
          <Card>
            <dl className="grid gap-4 sm:grid-cols-2">
              <Fact label={t('activity.crop')}>
                {a.crop ? `${locale === 'el' ? a.crop.speciesEl : a.crop.speciesEn}${a.crop.varietyName ? ` · ${a.crop.varietyName}` : ''}` : '–'}
              </Fact>
              <Fact label={t('activity.target')}>
                {t(`activity.target.${a.target}` as MessageKey)}
                {' · '}
                {a.target === 'trees' ? treesLabel(a.plantCount, t) : formatArea(a.areaM2, me.areaUnit, locale)}
              </Fact>
              <Fact label={t('activity.responsible')}>{a.responsible?.name ?? '–'}</Fact>
              <Fact label={t('activity.performedBy')}>{a.performedBy ?? '–'}</Fact>
              <Fact label={t('activity.totalCost')}>
                {formatMoney(a.totalCostMinor, locale, a.currency)}
                {a.costMinor !== null && a.products.some((l) => l.costMinor !== null) && (
                  <span className="text-xs text-stone-500">
                    {' '}
                    ({t('passport.work')} {formatMoney(a.costMinor, locale, a.currency)})
                  </span>
                )}
              </Fact>
              <Fact label={t('activity.weather')}>
                {a.weather
                  ? [
                      a.weather.conditions && t(`activity.conditions.${a.weather.conditions}` as MessageKey),
                      a.weather.temperatureC !== undefined && `${a.weather.temperatureC} °C`,
                      a.weather.windKmh !== undefined && `${a.weather.windKmh} km/h`,
                      a.weather.humidityPct !== undefined && `${a.weather.humidityPct}%`,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : '–'}
              </Fact>
              {a.harvest && (
                <Fact label={t('activity.harvest')}>
                  <span className="font-medium">
                    {formatNumber(a.harvest.quantity, locale)} {t(`unit.${a.harvest.unit}` as MessageKey)}
                  </span>
                  {a.harvest.quality && <span className="text-stone-600"> · {a.harvest.quality}</span>}
                </Fact>
              )}
            </dl>

            {a.products.length > 0 && (
              <div className="mt-6 border-t border-stone-100 pt-4">
                <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{t('activity.productsUsed')}</p>
                <ul className="mt-2 divide-y divide-stone-100">
                  {a.products.map((l, i) => (
                    <li key={i} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
                      <div>
                        <p className="font-medium text-stone-900">{l.productName}</p>
                        <p className="text-xs text-stone-500">
                          {t(`product.kind.${l.productKind}` as MessageKey)}
                          {l.activeIngredient && ` · ${l.activeIngredient}`}
                          {l.productKind === 'crop_protection' && ` · ${l.authorizationNumber ? t('activity.authNo', { n: l.authorizationNumber }) : t('activity.noAuth')}`}
                          {l.phiDays ? ` · ${t('activity.phiShort', { n: String(l.phiDays) })}` : ''}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="tabular-nums">
                          {formatNumber(l.quantity, locale)} {t(`unit.${l.unit}` as MessageKey)}
                          {l.rate !== null && l.rateUnit && (
                            <span className="text-stone-500">
                              {' '}
                              · {formatNumber(l.rate, locale)} {t(`rate.${l.rateUnit}` as MessageKey)}
                            </span>
                          )}
                        </p>
                        {l.costMinor !== null && <p className="text-xs text-stone-500">{formatMoney(l.costMinor, locale, a.currency)}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
                {a.phiUntil && (
                  <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <p className="font-medium">{t('activity.phiUntil', { date: formatDate(a.phiUntil) })}</p>
                    <p className="text-xs">{t('activity.phiUntilHelp')}</p>
                  </div>
                )}
              </div>
            )}
            {a.notes && (
              <div className="mt-6 border-t border-stone-100 pt-4">
                <p className="text-xs text-stone-500">{t('activity.notes')}</p>
                <p className="mt-1 whitespace-pre-line text-sm text-stone-800">{a.notes}</p>
              </div>
            )}
            <p className="mt-6 text-xs text-stone-500">{t('activity.recordedBy', { name: a.createdBy, date: formatDateTime(a.createdAt, locale) })}</p>
          </Card>

          <Card className="overflow-hidden">
            <div className="-m-5">
              {fc && parcel ? (
                <ParcelMap
                  className="h-80 w-full"
                  parcels={fc}
                  mode="view"
                  ghost={a.area}
                  points={shownPlants}
                  fit={{ bbox: parcel.bbox, key: a.id }}
                />
              ) : (
                <div className="h-80 animate-pulse bg-stone-100" />
              )}
            </div>
          </Card>
        </div>

        <Card title={t('activity.photos')}>
          <Attachments orgId={org.id} activityId={a.id} items={a.attachments} canWrite={canWrite} onChange={load} />
          {a.attachments.length === 0 && !canWrite && <p className="text-sm text-stone-500">–</p>}
        </Card>

        <Card title={t('activity.versions')}>
          <ol className="space-y-3 text-sm">
            {a.versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <Link href={`/o/${org.id}/activities/${v.id}`} className={`font-medium ${v.id === a.id ? 'text-stone-900' : 'text-brand-800 hover:underline'}`}>
                  {t('activity.version', { v: String(v.version) })}
                </Link>
                <Badge tone={v.status === 'recorded' ? 'green' : v.status === 'voided' ? 'amber' : 'neutral'}>{t(`activity.status.${v.status}` as MessageKey)}</Badge>
                <span className="text-stone-600">
                  {v.correctionReason
                    ? t('activity.versionCorrected', { name: v.createdBy, reason: v.correctionReason })
                    : t('activity.versionCreated', { name: v.createdBy })}
                  , {formatDateTime(v.createdAt, locale)}
                </span>
                {v.voided && (
                  <span className="w-full text-xs text-stone-500">
                    {t('activity.versionVoided', { name: v.voided.by, reason: v.voided.reason })}, {formatDateTime(v.voided.at, locale)}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </Card>

        {canWrite && (
          <Card>
            {!voidOpen ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-stone-600">{t('activity.voidHelp')}</p>
                <Button variant="danger" onClick={() => setVoidOpen(true)}>
                  {t('activity.void')}
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-stone-600">{t('activity.voidHelp')}</p>
                <Input label={t('activity.voidReason')} minLength={3} maxLength={1000} value={voidReason} onChange={(e) => setVoidReason(e.target.value)} autoFocus />
                <div className="flex gap-2">
                  <Button variant="danger" loading={busy} disabled={voidReason.trim().length < 3} onClick={doVoid}>
                    {t('activity.voidConfirm')}
                  </Button>
                  <Button variant="secondary" onClick={() => setVoidOpen(false)}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

export default function ActivityPage({ params }: { params: Promise<{ activityId: string }> }) {
  const { activityId } = use(params);
  return (
    <Suspense fallback={<PageLoading />}>
      <ActivityPageInner activityId={activityId} />
    </Suspense>
  );
}
