'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { HEALTH_COLORS } from '@/lib/plants';
import { Alert, Button, Card, Input, Select } from '@/components/ui';
import { api, ApiError, CropSeason, HealthStatus, ParcelCrops, Plant, PlantList } from '@/lib/api';
import { cropName } from '@/lib/crops';
import { parsePointsCsv } from '@/lib/csv';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

const HEALTH: HealthStatus[] = ['healthy', 'attention', 'sick', 'dead', 'unknown'];

export function HealthDot({ status, className = '' }: { status: string; className?: string }) {
  return <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${className}`} style={{ background: HEALTH_COLORS[status] ?? '#a8a29e' }} />;
}

type BulkMode = 'grid' | 'csv';

function BulkForm({
  parcelId,
  seasonId,
  onPreview,
  onDone,
  onCancel,
}: {
  parcelId: string;
  seasonId: string | null;
  onPreview(points: number[][] | null): void;
  onDone(count: number): void;
  onCancel(): void;
}) {
  const { org } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const [mode, setMode] = useState<BulkMode>('grid');
  const [row, setRow] = useState('7');
  const [plant, setPlant] = useState('7');
  const [angle, setAngle] = useState('0');
  const [margin, setMargin] = useState('2');
  const [plantingDate, setPlantingDate] = useState('');
  const [health, setHealth] = useState<HealthStatus>('unknown');
  const [csvPoints, setCsvPoints] = useState<{ lon: number; lat: number; code?: string }[] | null>(null);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const num = (s: string) => Number(s.replace(',', '.'));

  // Any change invalidates the preview.
  useEffect(() => {
    setPreviewCount(null);
    onPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, row, plant, angle, margin, csvPoints]);

  function body(dryRun: boolean) {
    const common = { dryRun, healthStatus: health, ...(plantingDate ? { plantingDate } : {}), ...(seasonId ? { cropSeasonId: seasonId } : {}) };
    return mode === 'grid'
      ? { mode: 'grid', rowSpacingM: num(row), plantSpacingM: num(plant), angleDeg: num(angle) || 0, marginM: num(margin) || 0, ...common }
      : { mode: 'points', points: csvPoints ?? [], ...common };
  }

  async function run(dryRun: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ dryRun: boolean; count: number; points?: number[][] }>(`/organizations/${org.id}/parcels/${parcelId}/plants/bulk`, {
        method: 'POST',
        body: body(dryRun),
      });
      if (dryRun) {
        setPreviewCount(r.count);
        onPreview(r.points ?? null);
      } else {
        onPreview(null);
        onDone(r.count);
      }
    } catch (e) {
      setError(errorText(e));
      if (e instanceof ApiError && e.code === 'plant_outside_parcel' && csvPoints) {
        onPreview(csvPoints.map((p) => [p.lon, p.lat]));
      }
    } finally {
      setBusy(false);
    }
  }

  async function readCsv(file: File | undefined) {
    setError(null);
    if (!file) return setCsvPoints(null);
    const pts = parsePointsCsv(await file.text());
    if (!pts || pts.length === 0) {
      setCsvPoints(null);
      setError(t('plants.csvBad'));
      return;
    }
    setCsvPoints(pts);
  }

  return (
    <div className="space-y-4 rounded-lg border border-stone-200 bg-stone-50 p-4">
      <div className="flex gap-1 rounded-lg bg-stone-200/60 p-1 text-sm font-medium">
        {(['grid', 'csv'] as BulkMode[]).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            aria-pressed={mode === m}
            className={`flex-1 rounded-md px-3 py-1.5 ${mode === m ? 'bg-white shadow-xs' : 'text-stone-600'}`}
          >
            {m === 'grid' ? t('plants.bulkGrid') : t('plants.bulkCsv')}
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
      {mode === 'grid' ? (
        <div className="grid gap-3 sm:grid-cols-4">
          <Input label={t('plants.rowSpacing')} inputMode="decimal" value={row} onChange={(e) => setRow(e.target.value)} />
          <Input label={t('plants.plantSpacing')} inputMode="decimal" value={plant} onChange={(e) => setPlant(e.target.value)} />
          <Input label={t('plants.angle')} inputMode="decimal" value={angle} onChange={(e) => setAngle(e.target.value)} />
          <Input label={t('plants.margin')} inputMode="decimal" value={margin} onChange={(e) => setMargin(e.target.value)} />
        </div>
      ) : (
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium text-stone-700">{t('import.file')}</span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => readCsv(e.target.files?.[0])}
            className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-brand-800"
          />
          <span className="block text-xs text-stone-500">{t('plants.csvHelp')}</span>
        </label>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label={t('plants.plantingDate')} type="date" value={plantingDate} onChange={(e) => setPlantingDate(e.target.value)} />
        <Select label={t('plants.initialHealth')} value={health} onChange={(e) => setHealth(e.target.value as HealthStatus)}>
          {HEALTH.map((h) => (
            <option key={h} value={h}>
              {t(`plants.health1.${h}` as MessageKey)}
            </option>
          ))}
        </Select>
      </div>
      {previewCount !== null && <Alert tone="info">{t('plants.previewCount', { count: previewCount.toLocaleString() })}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" onClick={() => run(true)} loading={busy && previewCount === null} disabled={mode === 'csv' && !csvPoints}>
          {t('plants.preview')}
        </Button>
        {previewCount !== null && previewCount > 0 && (
          <Button type="button" onClick={() => run(false)} loading={busy}>
            {t('plants.create', { count: previewCount.toLocaleString() })}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={() => (onPreview(null), onCancel())}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
}

/**
 * Tree registry for one parcel: counts by health, ways to register trees
 * (map click, GPS, planting grid, CSV) and a paged list.
 */
export function ParcelPlants({
  parcelId,
  refreshKey,
  cropsKey = 0,
  picking,
  onStartPick,
  onCancelPick,
  onPreview,
  onChanged,
  onSeasonChange,
}: {
  parcelId: string;
  refreshKey: number;
  /** Changes whenever the parcel's crops change. */
  cropsKey?: number;
  picking: boolean;
  onStartPick(): void;
  onCancelPick(): void;
  onPreview(points: number[][] | null): void;
  onChanged(): void;
  /** The crop new trees belong to (null: the server picks the parcel's only tree crop). */
  onSeasonChange?(seasonId: string | null): void;
}) {
  const { org, can } = useOrg();
  const { t, formatDate, locale } = useI18n();
  const errorText = useErrorText();
  const canWrite = can('plant:write');
  const [health, setHealth] = useState<HealthStatus | ''>('');
  const [limit, setLimit] = useState(50);
  const [data, setData] = useState<PlantList | null>(null);
  const [bulk, setBulk] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [locating, setLocating] = useState(false);
  const [treeCrops, setTreeCrops] = useState<CropSeason[]>([]);
  const [seasonId, setSeasonId] = useState('');

  const load = useCallback(() => {
    const q = new URLSearchParams({ parcelId, limit: String(limit) });
    if (health) q.set('health', health);
    return api<PlantList>(`/organizations/${org.id}/plants?${q}`)
      .then(setData)
      .catch((e) => setNotice({ tone: 'error', text: errorText(e) }));
  }, [org.id, parcelId, health, limit, errorText]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  // With several tree crops on one parcel the user must say which one new trees belong to.
  useEffect(() => {
    if (!can('crop:read')) return;
    api<ParcelCrops>(`/organizations/${org.id}/parcels/${parcelId}/crop-seasons`)
      .then((r) => setTreeCrops(r.current.filter((c) => c.cultivationModel === 'individual' || c.cultivationModel === 'row')))
      .catch(() => undefined);
  }, [org.id, parcelId, refreshKey, cropsKey, can]);

  const mustChoose = treeCrops.length > 1;
  const chosen = mustChoose && treeCrops.some((c) => c.id === seasonId) ? seasonId : '';
  useEffect(() => {
    onSeasonChange?.(chosen || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen]);
  const needsChoice = mustChoose && !chosen;

  function addAtMyLocation() {
    setNotice(null);
    if (!navigator.geolocation) return setNotice({ tone: 'error', text: t('plants.gpsFailed') });
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const p = await api<Plant>(`/organizations/${org.id}/parcels/${parcelId}/plants`, {
            method: 'POST',
            body: { lon: pos.coords.longitude, lat: pos.coords.latitude, source: 'gps', accuracyM: Math.round(pos.coords.accuracy * 10) / 10, ...(chosen ? { cropSeasonId: chosen } : {}) },
          });
          setNotice({ tone: 'success', text: `${t('plants.added', { code: p.code })} ${t('plants.gpsAccuracy', { m: String(Math.round(pos.coords.accuracy)) })}` });
          onChanged();
        } catch (e) {
          setNotice({ tone: 'error', text: errorText(e) });
        } finally {
          setLocating(false);
        }
      },
      () => {
        setLocating(false);
        setNotice({ tone: 'error', text: t('plants.gpsFailed') });
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  }

  const total = data ? Object.values(data.healthCounts).reduce((a, b) => a + (b ?? 0), 0) : 0;
  const planBlocked = notice?.tone === 'error' && notice.text === t('err.plan_feature');

  return (
    <Card title={t('plants.title')} actions={data ? <span className="text-sm text-stone-500">{t('plants.count', { count: total.toLocaleString() })}</span> : undefined}>
      <div className="space-y-4">
        {notice && <Alert tone={notice.tone}>{planBlocked ? t('plants.planFeature') : notice.text}</Alert>}

        {canWrite && mustChoose && (
          <Select label={t('plants.whichCrop')} value={chosen} onChange={(e) => setSeasonId(e.target.value)}>
            <option value="">{t('plants.chooseCrop')}</option>
            {treeCrops.map((c) => (
              <option key={c.id} value={c.id}>
                {cropName(c, locale)}
              </option>
            ))}
          </Select>
        )}

        {canWrite && !bulk && (
          <div className="flex flex-wrap gap-2">
            {picking ? (
              <>
                <Alert tone="info">{t('plants.pickHint')}</Alert>
                <Button variant="ghost" onClick={onCancelPick}>
                  {t('common.cancel')}
                </Button>
              </>
            ) : (
              <>
                <Button variant="secondary" disabled={needsChoice} onClick={() => (setNotice(null), onStartPick())}>
                  + {t('plants.addOnMap')}
                </Button>
                <Button variant="secondary" onClick={addAtMyLocation} loading={locating} disabled={needsChoice}>
                  {t('plants.addHere')}
                </Button>
                <Button variant="secondary" disabled={needsChoice} onClick={() => (setNotice(null), setBulk(true))}>
                  {t('plants.bulk')}
                </Button>
              </>
            )}
          </div>
        )}

        {bulk && (
          <BulkForm
            parcelId={parcelId}
            seasonId={chosen || null}
            onPreview={onPreview}
            onCancel={() => setBulk(false)}
            onDone={(n) => {
              setBulk(false);
              setNotice({ tone: 'success', text: t('plants.created', { count: n.toLocaleString() }) });
              onChanged();
            }}
          />
        )}

        {data && (
          <>
            <div className="flex flex-wrap gap-2" role="group" aria-label={t('plants.status')}>
              <button
                onClick={() => setHealth('')}
                aria-pressed={health === ''}
                className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ${health === '' ? 'bg-stone-800 text-stone-50 ring-stone-800' : 'bg-white text-stone-700 ring-stone-300'}`}
              >
                {t('plants.all')} · {total.toLocaleString()}
              </button>
              {HEALTH.filter((h) => data.healthCounts[h]).map((h) => (
                <button
                  key={h}
                  onClick={() => setHealth(h)}
                  aria-pressed={health === h}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 ${
                    health === h ? 'bg-stone-800 text-stone-50 ring-stone-800' : 'bg-white text-stone-700 ring-stone-300'
                  }`}
                >
                  <HealthDot status={h} />
                  {t(`plants.health.${h}` as MessageKey)} · {(data.healthCounts[h] ?? 0).toLocaleString()}
                </button>
              ))}
            </div>

            {data.items.length === 0 ? (
              <p className="text-sm text-stone-500">{t('plants.none')}</p>
            ) : (
              <div className="-mx-5 overflow-x-auto">
                <table className="w-full min-w-[34rem] text-left text-sm">
                  <thead className="border-y border-stone-100 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
                    <tr>
                      <th className="px-5 py-2 font-medium">{t('plants.code')}</th>
                      <th className="px-3 py-2 font-medium">{t('plants.status')}</th>
                      <th className="px-3 py-2 font-medium">{t('plants.variety')}</th>
                      <th className="px-5 py-2 font-medium">{t('plants.plantingDate')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {data.items.map((p) => (
                      <tr key={p.id} className="hover:bg-stone-50">
                        <td className="px-5 py-2">
                          <Link href={`/o/${org.id}/plants/${p.id}`} className="font-mono font-medium text-brand-800 hover:underline">
                            {p.code}
                          </Link>
                        </td>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-2">
                            <HealthDot status={p.healthStatus} />
                            {t(`plants.health1.${p.healthStatus}` as MessageKey)}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-stone-600">
                          {p.variety ? `${locale === 'el' ? p.variety.speciesEl : p.variety.speciesEn}${p.variety.varietyName ? ` · ${p.variety.varietyName}` : ''}` : '–'}
                        </td>
                        <td className="px-5 py-2 text-stone-600">{p.plantingDate ? formatDate(p.plantingDate) : '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.items.length < data.total && (
              <Button variant="ghost" onClick={() => setLimit((l) => l + 100)}>
                {t('plants.more')} ({data.items.length.toLocaleString()} / {data.total.toLocaleString()})
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

