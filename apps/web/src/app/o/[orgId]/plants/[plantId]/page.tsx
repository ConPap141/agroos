'use client';

import Link from 'next/link';
import { QRCodeSVG } from 'qrcode.react';
import { FormEvent, use, useCallback, useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { MapMode, ParcelMap, PointFeatureCollection } from '@/components/map/ParcelMap';
import { HealthDot } from '@/components/plants/ParcelPlants';
import { Alert, Badge, Button, ButtonLink, Card, Input, PageLoading } from '@/components/ui';
import { api, HealthStatus, ParcelDetail, ParcelFeatureCollection, PlantDetail } from '@/lib/api';
import { todayIso } from '@/lib/crops';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

const HEALTH: HealthStatus[] = ['healthy', 'attention', 'sick', 'dead', 'unknown'];

export default function PlantPage({ params }: { params: Promise<{ plantId: string }> }) {
  const { plantId } = use(params);
  const { org, can } = useOrg();
  const { t, locale, formatDate } = useI18n();
  const errorText = useErrorText();
  const canWrite = can('plant:write');
  const base = `/organizations/${org.id}/plants/${plantId}`;

  const [plant, setPlant] = useState<PlantDetail | null>(null);
  const [parcel, setParcel] = useState<ParcelDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [mode, setMode] = useState<MapMode>('view');
  const [origin, setOrigin] = useState('');

  // Forms
  const [health, setHealth] = useState<HealthStatus>('healthy');
  const [healthNote, setHealthNote] = useState('');
  const [healthDate, setHealthDate] = useState(todayIso());
  const [plantingDate, setPlantingDate] = useState('');
  const [age, setAge] = useState('');
  const [notes, setNotes] = useState('');
  const [removing, setRemoving] = useState(false);
  const [removeDate, setRemoveDate] = useState(todayIso());
  const [removeReason, setRemoveReason] = useState('');
  const [dead, setDead] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const p = await api<PlantDetail>(base);
      setPlant(p);
      setPlantingDate(p.plantingDate ?? '');
      setAge(p.estimatedAgeYears === null ? '' : String(p.estimatedAgeYears));
      setNotes(p.notes ?? '');
      api<ParcelDetail>(`/organizations/${org.id}/parcels/${p.parcelId}`).then(setParcel).catch(() => undefined);
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, org.id, errorText]);

  useEffect(() => {
    load();
    setOrigin(window.location.origin);
  }, [load]);

  const parcelFc = useMemo<ParcelFeatureCollection>(
    () =>
      parcel
        ? {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                id: parcel.id,
                properties: { id: parcel.id, name: parcel.name, code: parcel.code, farmId: parcel.farmId, farmName: parcel.farmName, areaM2: parcel.areaM2 },
                geometry: parcel.geometry,
              },
            ],
          }
        : { type: 'FeatureCollection', features: [] },
    [parcel],
  );
  const pointFc = useMemo<PointFeatureCollection | null>(
    () =>
      plant
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', id: plant.id, properties: { id: plant.id, code: plant.code, health: plant.healthStatus }, geometry: { type: 'Point', coordinates: [plant.lon, plant.lat] } }],
          }
        : null,
    [plant],
  );

  async function act(fn: () => Promise<unknown>, success?: string) {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
      if (success) setNotice({ tone: 'success', text: success });
      await load();
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  function recordHealth(e: FormEvent) {
    e.preventDefault();
    act(
      () => api(`${base}/health-checks`, { method: 'POST', body: { healthStatus: health, recordedOn: healthDate, ...(healthNote.trim() ? { note: healthNote.trim() } : {}) } }),
      t('common.saved'),
    ).then(() => setHealthNote(''));
  }

  function saveDetails(e: FormEvent) {
    e.preventDefault();
    act(
      () =>
        api(base, {
          method: 'PATCH',
          body: { plantingDate: plantingDate || null, estimatedAgeYears: age.trim() ? Number(age) : null, notes: notes.trim() || null },
        }),
      t('common.saved'),
    );
  }

  function moveTo(lon: number, lat: number) {
    setMode('view');
    act(() => api(base, { method: 'PATCH', body: { lon, lat, source: 'map' } }), t('common.saved'));
  }

  function setLocked(locked: boolean) {
    act(() => api(base, { method: 'PATCH', body: { locationLocked: locked } }), t(locked ? 'plant.lockedDone' : 'plant.unlockedDone'));
  }

  function remove(e: FormEvent) {
    e.preventDefault();
    act(() => api(`${base}/remove`, { method: 'POST', body: { removedOn: removeDate, dead, ...(removeReason.trim() ? { reason: removeReason.trim() } : {}) } })).then(() =>
      setRemoving(false),
    );
  }

  if (!plant) return error ? <Alert>{error}</Alert> : <PageLoading />;

  const qrUrl = `${origin}/t/${plant.qrToken}`;
  const active = plant.status === 'active';
  const varietyText = plant.variety
    ? `${locale === 'el' ? plant.variety.speciesEl : plant.variety.speciesEn}${plant.variety.varietyName ? ` · ${plant.variety.varietyName}` : ''}`
    : null;

  return (
    <>
      <PageHeader
        title={t('plant.title', { code: plant.code })}
        actions={
          <ButtonLink href={`/o/${org.id}/parcels/${plant.parcelId}`} variant="secondary">
            {plant.parcelName}
          </ButtonLink>
        }
      />
      <div className="-mt-6 mb-6 flex flex-wrap items-center gap-3 text-sm text-stone-600">
        <span className="inline-flex items-center gap-2">
          <HealthDot status={plant.healthStatus} />
          {t(`plants.health1.${plant.healthStatus}` as MessageKey)}
        </span>
        {varietyText && <span>· {varietyText}</span>}
        {!active && plant.removedOn && <Badge tone="amber">{t('plant.removed', { date: formatDate(plant.removedOn) })}</Badge>}
      </div>

      <div className="space-y-6">
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

        <div className="grid items-start gap-6 lg:grid-cols-[1fr_17rem]">
          <Card className="overflow-hidden">
            <div className="-m-5">
              <ParcelMap
                className="h-80 w-full"
                parcels={parcelFc}
                points={pointFc}
                selectedPointId={plant.id}
                mode={mode}
                onPick={moveTo}
                fit={{ bbox: [plant.lon - 0.0006, plant.lat - 0.0005, plant.lon + 0.0006, plant.lat + 0.0005], key: `${plant.id}-${plant.lon}-${plant.lat}` }}
              />
            </div>
            <div className="mt-8 flex flex-wrap items-center justify-between gap-3 text-sm text-stone-600">
              <span>
                {t('plant.location')}: {plant.lat.toFixed(6)}, {plant.lon.toFixed(6)} · {t(`plant.source.${plant.locationSource}` as MessageKey)}
                {plant.locationAccuracyM !== null && ` (±${plant.locationAccuracyM} m)`}
              </span>
              {canWrite && active &&
                (mode === 'pick' ? (
                  <span className="flex items-center gap-2">
                    <span className="text-brand-800">{t('plant.moveHint')}</span>
                    <Button variant="ghost" onClick={() => setMode('view')}>
                      {t('common.cancel')}
                    </Button>
                  </span>
                ) : (
                  <span className="flex flex-wrap items-center gap-2">
                    {plant.locationLocked && <span className="text-stone-500">🔒 {t('plant.lockedLabel')}</span>}
                    <Button variant="secondary" onClick={() => setMode('pick')} disabled={plant.locationLocked}>
                      {t('plant.move')}
                    </Button>
                    <Button variant="ghost" onClick={() => setLocked(!plant.locationLocked)} disabled={busy}>
                      {plant.locationLocked ? t('plant.unlock') : t('plant.lock')}
                    </Button>
                  </span>
                ))}
            </div>
          </Card>

          <Card title={t('plant.qr')}>
            <div className="print-area flex flex-col items-center gap-2 text-center">
              {origin && <QRCodeSVG value={qrUrl} size={176} level="M" marginSize={1} />}
              <p className="font-mono text-lg font-semibold">{plant.code}</p>
              <p className="text-xs text-stone-500">
                {plant.parcelName}
                {varietyText ? ` · ${varietyText}` : ''}
              </p>
            </div>
            <p className="mt-3 text-xs text-stone-500">{t('plant.qrHelp')}</p>
            <Button variant="secondary" className="mt-3 w-full" onClick={() => window.print()}>
              {t('plant.print')}
            </Button>
          </Card>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          {canWrite && active && (
            <Card title={t('plant.healthCheck')}>
              <form onSubmit={recordHealth} className="space-y-3">
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('plants.status')}>
                  {HEALTH.map((h) => (
                    <button
                      type="button"
                      key={h}
                      role="radio"
                      aria-checked={health === h}
                      onClick={() => setHealth(h)}
                      className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm ring-1 ${
                        health === h ? 'bg-stone-800 text-white ring-stone-800' : 'bg-white text-stone-700 ring-stone-300 hover:bg-stone-50'
                      }`}
                    >
                      <HealthDot status={h} />
                      {t(`plants.health1.${h}` as MessageKey)}
                    </button>
                  ))}
                </div>
                <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                  <Input label={t('plant.healthDate')} type="date" value={healthDate} onChange={(e) => setHealthDate(e.target.value)} />
                  <Input label={t('plant.healthNote')} value={healthNote} onChange={(e) => setHealthNote(e.target.value)} />
                </div>
                <Button type="submit" loading={busy}>
                  {t('plant.record')}
                </Button>
              </form>
            </Card>
          )}

          {plant.activities && plant.activities.length > 0 && (
            <Card title={t('activity.onTree')}>
              <ul className="space-y-3 text-sm">
                {plant.activities.map((a) => (
                  <li key={a.id}>
                    <Link href={`/o/${org.id}/activities/${a.id}`} className="font-medium text-brand-800 hover:underline">
                      {a.type === 'other' && a.customType ? a.customType : t(`activity.type.${a.type}` as MessageKey)}
                    </Link>
                    <span className="text-stone-600">
                      {' · '}
                      {formatDate(a.startedAt)} · {t(`activity.scope.${a.target}` as MessageKey)}
                    </span>
                    {(a.products.length > 0 || a.harvest) && (
                      <p className="text-xs text-stone-500">
                        {a.products.join(', ')}
                        {a.harvest && `${a.products.length ? ' · ' : ''}${a.harvest.quantity} ${t(`unit.${a.harvest.unit}` as MessageKey)}`}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title={t('plant.history')}>
            <ol className="relative space-y-4 border-l border-stone-200 pl-5">
              {plant.events.map((e) => (
                <li key={e.id} className="relative">
                  <span className="absolute -left-[1.6rem] top-1.5 flex h-3 w-3 items-center justify-center rounded-full bg-white ring-2 ring-stone-300">
                    {e.healthStatus && <HealthDot status={e.healthStatus} className="h-2 w-2" />}
                  </span>
                  <p className="text-sm font-medium text-stone-900">
                    {t(`plant.event.${e.type}` as MessageKey)}
                    {e.healthStatus && <span className="font-normal text-stone-600"> · {t(`plants.health1.${e.healthStatus}` as MessageKey)}</span>}
                  </p>
                  <p className="text-xs text-stone-500">
                    {formatDate(e.recordedOn)} · {e.createdBy}
                  </p>
                  {e.note && <p className="mt-0.5 text-sm text-stone-700">{e.note}</p>}
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card title={t('parcel.details')}>
            <form onSubmit={saveDetails} className="space-y-3">
              <fieldset disabled={!canWrite || !active} className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input label={t('plants.plantingDate')} type="date" value={plantingDate} onChange={(e) => setPlantingDate(e.target.value)} />
                  <Input label={t('plant.age')} inputMode="numeric" value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, ''))} />
                </div>
                <Input label={t('parcel.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </fieldset>
              {canWrite && active && (
                <Button type="submit" loading={busy}>
                  {t('common.save')}
                </Button>
              )}
            </form>
            {plant.groups.length > 0 && (
              <div className="mt-5 border-t border-stone-100 pt-4">
                <p className="mb-2 text-sm font-medium text-stone-700">{t('plant.groups')}</p>
                <div className="flex flex-wrap gap-2">
                  {plant.groups.map((g) => (
                    <Badge key={g.id}>{g.name}</Badge>
                  ))}
                </div>
              </div>
            )}
          </Card>

          {canWrite && active && (
            <Card title={t('plant.remove')}>
              {!removing ? (
                <Button variant="danger" onClick={() => setRemoving(true)}>
                  {t('plant.remove')}
                </Button>
              ) : (
                <form onSubmit={remove} className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Input label={t('plant.removeDate')} type="date" required value={removeDate} onChange={(e) => setRemoveDate(e.target.value)} />
                    <Input label={t('plant.removeReason')} value={removeReason} onChange={(e) => setRemoveReason(e.target.value)} />
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={dead} onChange={(e) => setDead(e.target.checked)} />
                    {t('plant.dead')}
                  </label>
                  <div className="flex gap-2">
                    <Button type="submit" variant="danger" loading={busy}>
                      {t('plant.remove')}
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setRemoving(false)}>
                      {t('common.cancel')}
                    </Button>
                  </div>
                </form>
              )}
            </Card>
          )}
        </div>
        <p className="text-sm">
          <Link href={`/o/${org.id}/parcels/${plant.parcelId}`} className="font-medium text-brand-700 hover:underline">
            ← {plant.parcelName}
          </Link>
        </p>
      </div>
    </>
  );
}

