'use client';

import { geodesicArea, lineLength } from '@agroos/shared/geo';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bbox, MapMode, ParcelMap, Polygon } from '@/components/map/ParcelMap';
import { Alert, Badge, Button, ButtonLink, Input, Select } from '@/components/ui';
import { useRouter } from 'next/navigation';
import { api, Farm, Parcel, ParcelFeatureCollection, PlantFeatureCollection } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { useArea } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { formatLength, unionBbox } from '@/lib/map';
import { useOrg } from '@/lib/org';

const EMPTY: ParcelFeatureCollection = { type: 'FeatureCollection', features: [] };
/** Individual trees appear from this zoom level; below it the map would show tens of thousands of dots. */
const TREES_MIN_ZOOM = 15;

function Panel({ children, onClose }: { children: React.ReactNode; onClose?(): void }) {
  return (
    <div className="absolute inset-x-3 bottom-3 z-20 max-h-[70%] overflow-auto rounded-xl bg-white p-5 shadow-xl ring-1 ring-stone-200 sm:inset-x-auto sm:right-3 sm:top-3 sm:bottom-auto sm:w-96 sm:max-h-[calc(100%-1.5rem)]">
      {onClose && (
        <button onClick={onClose} aria-label="Close" className="absolute right-3 top-3 rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      )}
      {children}
    </div>
  );
}

export default function MapPage() {
  const { org, can } = useOrg();
  const { t, locale } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}`;
  const canWrite = can('parcel:write');

  const [parcels, setParcels] = useState<ParcelFeatureCollection>(EMPTY);
  const [farms, setFarms] = useState<Farm[]>([]);
  const [fit, setFit] = useState<{ bbox: Bbox; key: string } | null>(null);
  const [empty, setEmpty] = useState(false);
  const [mode, setMode] = useState<MapMode>('view');
  const [selected, setSelected] = useState<Parcel | null>(null);
  const [drawn, setDrawn] = useState<Polygon | null>(null);
  const [liveGeom, setLiveGeom] = useState<Polygon | null>(null);
  const [measure, setMeasure] = useState<number[][] | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
  const viewport = useRef<string | null>(null);
  const router = useRouter();
  const [plants, setPlants] = useState<PlantFeatureCollection | null>(null);

  // Form for a newly drawn parcel.
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [farmId, setFarmId] = useState('');
  const [saving, setSaving] = useState(false);

  const withLabels = useCallback(
    (fc: ParcelFeatureCollection): ParcelFeatureCollection => ({
      ...fc,
      features: fc.features.map((f) => ({ ...f, properties: { ...f.properties, label: `${f.properties.name}\n${area.format(f.properties.areaM2)}` } })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [area.unit, locale],
  );

  const loadViewport = useCallback(
    async (bbox: string, zoom?: number) => {
      viewport.current = bbox;
      try {
        const fc = await api<ParcelFeatureCollection>(`${base}/parcels/geojson?bbox=${bbox}&limit=1000`);
        if (viewport.current === bbox) setParcels(withLabels(fc));
        if (zoom !== undefined && can('plant:read')) {
          if (zoom >= TREES_MIN_ZOOM) {
            const pts = await api<PlantFeatureCollection>(`${base}/plants/geojson?bbox=${bbox}`);
            if (viewport.current === bbox) setPlants(pts);
          } else setPlants(null);
        }
      } catch {
        /* keep the last good layer */
      }
    },
    [base, withLabels, can],
  );

  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const onViewportChange = useCallback(
    (bbox: string, zoom: number) => {
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => loadViewport(bbox, zoom), 250);
    },
    [loadViewport],
  );

  // Initial view: all parcels, or Greece when there are none.
  useEffect(() => {
    api<{ items: Parcel[]; total: number }>(`${base}/parcels?limit=1000`).then((r) => {
      const box = unionBbox(r.items.map((p) => p.bbox));
      setEmpty(r.total === 0);
      if (box) setFit({ bbox: box, key: 'initial' });
    });
    api<Farm[]>(`${base}/farms`).then((f) => {
      setFarms(f);
      if (f[0]) setFarmId(f[0].id);
    });
  }, [base]);

  async function select(id: string | null) {
    if (!id) return setSelected(null);
    try {
      setSelected(await api<Parcel>(`${base}/parcels/${id}`));
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    }
  }

  function startDraw() {
    setSelected(null);
    setNotice(null);
    setDrawn(null);
    setLiveGeom(null);
    setName('');
    setCode('');
    setMode('draw');
  }

  function cancel() {
    setMode('view');
    setDrawn(null);
    setLiveGeom(null);
    setMeasure(null);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!drawn) return;
    setSaving(true);
    try {
      const p = await api<Parcel>(`${base}/parcels`, {
        method: 'POST',
        body: { farmId, name: name.trim(), ...(code.trim() ? { code: code.trim() } : {}), geometry: drawn, source: 'drawn' },
      });
      setMode('view');
      setDrawn(null);
      setLiveGeom(null);
      setEmpty(false);
      setSelected(p);
      setNotice(
        p.overlaps && p.overlaps.length > 0
          ? { tone: 'info', text: t('parcel.overlapWarning', { names: p.overlaps.map((o) => o.name).join(', ') }) }
          : { tone: 'success', text: t('parcel.created') },
      );
      if (viewport.current) await loadViewport(viewport.current);
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    } finally {
      setSaving(false);
    }
  }

  const estimate = useMemo(() => (liveGeom ? geodesicArea(liveGeom) : drawn ? geodesicArea(drawn) : 0), [liveGeom, drawn]);

  return (
    <div className="absolute inset-0">
      <ParcelMap
        className="h-full w-full"
        parcels={parcels}
        selectedId={selected?.id ?? null}
        onSelect={select}
        onViewportChange={onViewportChange}
        fit={fit}
        mode={mode}
        onGeometryChange={setLiveGeom}
        onDrawFinish={(g) => {
          setDrawn(g);
          setLiveGeom(g);
        }}
        onMeasure={setMeasure}
        points={plants}
        onPointSelect={(id) => router.push(`/o/${org.id}/plants/${id}`)}
      />

      {/* Tools */}
      <div className="absolute bottom-10 left-3 z-10 flex flex-col gap-2 sm:bottom-auto sm:top-16">
        {mode === 'view' ? (
          <>
            {canWrite && (
              <Button onClick={startDraw} disabled={farms.length === 0} className="shadow-md">
                + {t('map.draw')}
              </Button>
            )}
            <Button variant="secondary" onClick={() => (setSelected(null), setMode('measure'))} className="shadow-md">
              {t('map.measure')}
            </Button>
          </>
        ) : (
          !drawn && (
            <Button variant="secondary" onClick={cancel} className="shadow-md">
              {t('common.cancel')}
            </Button>
          )
        )}
      </div>

      {canWrite && farms.length === 0 && mode === 'view' && (
        <div className="absolute left-1/2 top-3 z-10 w-[min(28rem,calc(100%-1.5rem))] -translate-x-1/2 sm:top-16">
          <Alert tone="info">
            {t('map.noFarm')}{' '}
            <a className="font-medium underline" href={`/o/${org.id}/parcels`}>
              {t('nav.parcels')}
            </a>
          </Alert>
        </div>
      )}
      {empty && farms.length > 0 && mode === 'view' && !selected && (
        <div className="absolute left-1/2 top-16 z-10 w-[min(28rem,calc(100%-1.5rem))] -translate-x-1/2">
          <Alert tone="info">{t('map.empty')}</Alert>
        </div>
      )}

      {mode === 'draw' && !drawn && (
        <Panel>
          <p className="pr-6 text-sm text-stone-700">{t('map.drawHint')}</p>
          {estimate > 0 && (
            <p className="mt-3 text-lg font-semibold">
              ≈ {area.format(estimate)} <span className="text-xs font-normal text-stone-500">({t('parcel.estimated')})</span>
            </p>
          )}
        </Panel>
      )}

      {mode === 'draw' && drawn && (
        <Panel onClose={cancel}>
          <h2 className="pr-6 text-base font-semibold">{t('map.draw')}</h2>
          <p className="mt-1 text-sm text-stone-600">
            ≈ {area.all(estimate).join(' · ')}
          </p>
          <form onSubmit={save} className="mt-4 space-y-3">
            {notice?.tone === 'error' && <Alert>{notice.text}</Alert>}
            <Input label={t('parcel.name')} required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            <Input label={t('parcel.code')} value={code} onChange={(e) => setCode(e.target.value)} />
            <Select label={t('parcel.farm')} value={farmId} onChange={(e) => setFarmId(e.target.value)}>
              {farms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
            <div className="flex gap-2 pt-1">
              <Button type="submit" loading={saving} disabled={!name.trim() || !farmId}>
                {t('parcel.create')}
              </Button>
              <Button type="button" variant="ghost" onClick={cancel}>
                {t('common.cancel')}
              </Button>
            </div>
          </form>
        </Panel>
      )}

      {mode === 'measure' && (
        <Panel onClose={cancel}>
          <p className="pr-6 text-sm text-stone-700">{t('map.measureHint')}</p>
          <p className="mt-3 text-lg font-semibold">
            {t('map.distance')}: {formatLength(measure ? lineLength(measure) : 0, locale)}
          </p>
        </Panel>
      )}

      {mode === 'view' && selected && (
        <Panel onClose={() => setSelected(null)}>
          <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{selected.farmName}</p>
          <h2 className="mt-1 pr-6 text-lg font-semibold text-stone-900">
            {selected.name} {selected.code && <span className="text-sm font-normal text-stone-500">· {selected.code}</span>}
          </h2>
          {notice && <div className="mt-3"><Alert tone={notice.tone}>{notice.text}</Alert></div>}
          <dl className="mt-4 space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-stone-500">{t('parcel.area')}</dt>
              <dd className="text-right font-semibold">{area.format(selected.areaM2)}</dd>
            </div>
            <div className="flex justify-between text-xs text-stone-500">
              <span />
              <span>{area.all(selected.areaM2).slice(1).join(' · ')}</span>
            </div>
            <div className="flex justify-between">
              <dt className="text-stone-500">{t('parcel.perimeter')}</dt>
              <dd>{formatLength(selected.perimeterM, locale)}</dd>
            </div>
          </dl>
          {selected.boundary.verificationStatus === 'unverified' && (
            <div className="mt-3">
              <Badge tone="amber">{t('parcel.unverified')}</Badge>
            </div>
          )}
          <ButtonLink href={`/o/${org.id}/parcels/${selected.id}`} className="mt-4 w-full">
            {t('map.openParcel')}
          </ButtonLink>
          {can('passport:read') && (
            <ButtonLink href={`/o/${org.id}/parcels/${selected.id}/passport`} variant="secondary" className="mt-2 w-full">
              {t('passport.title')}
            </ButtonLink>
          )}
        </Panel>
      )}
    </div>
  );
}
