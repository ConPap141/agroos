'use client';

import { geodesicArea } from '@agroos/shared/geo';
import { useRouter } from 'next/navigation';
import { FormEvent, use, useCallback, useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { ParcelCrops } from '@/components/crops/ParcelCrops';
import { ParcelPlants } from '@/components/plants/ParcelPlants';
import { ParcelActivities } from '@/components/activities/ParcelActivities';
import { MapMode, ParcelMap, Polygon } from '@/components/map/ParcelMap';
import { Alert, Badge, Button, ButtonLink, Card, Input, PageLoading, Select } from '@/components/ui';
import { api, BoundaryVersion, Farm, Parcel, ParcelDetail, ParcelFeatureCollection, Plant, PlantFeatureCollection } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { useArea } from '@/lib/format';
import { MessageKey, useI18n } from '@/lib/i18n';
import { formatLength } from '@/lib/map';
import { useOrg } from '@/lib/org';

export default function ParcelPage({ params }: { params: Promise<{ parcelId: string }> }) {
  const { parcelId } = use(params);
  const { org, can } = useOrg();
  const { t, locale, formatDate } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const router = useRouter();
  const base = `/organizations/${org.id}/parcels/${parcelId}`;
  const canWrite = can('parcel:write');

  const [parcel, setParcel] = useState<ParcelDetail | null>(null);
  const [versions, setVersions] = useState<BoundaryVersion[]>([]);
  const [farms, setFarms] = useState<Farm[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [mode, setMode] = useState<MapMode>('view');
  const [edited, setEdited] = useState<Polygon | null>(null);
  const [versionNote, setVersionNote] = useState('');
  const [ghostId, setGhostId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [plants, setPlants] = useState<PlantFeatureCollection | null>(null);
  const [plantsKey, setPlantsKey] = useState(0);
  const [treeSeasonId, setTreeSeasonId] = useState<string | null>(null);
  const [cropsKey, setCropsKey] = useState(0);
  const [preview, setPreview] = useState<number[][] | null>(null);
  /** Tree moves made in this visit, newest last, so they can be undone one by one. */
  const [moves, setMoves] = useState<{ id: string; code: string; from: Pick<Plant, 'lon' | 'lat' | 'locationSource' | 'locationAccuracyM'> }[]>([]);
  const [moving, setMoving] = useState(false);

  // Permanent delete: step 1 opens the warning, step 2 asks for the parcel's name.
  const [deleting, setDeleting] = useState(false);
  const [deleteName, setDeleteName] = useState('');

  // Details form
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [farmId, setFarmId] = useState('');
  const [notes, setNotes] = useState('');

  // Cadastre form
  const [kaek, setKaek] = useState('');
  const [municipality, setMunicipality] = useState('');

  const load = useCallback(async () => {
    try {
      const [p, v] = await Promise.all([api<ParcelDetail>(base), api<BoundaryVersion[]>(`${base}/boundary-versions`)]);
      setParcel(p);
      setVersions(v);
      setName(p.name);
      setCode(p.code ?? '');
      setFarmId(p.farmId);
      setNotes(p.notes ?? '');
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, errorText]);

  useEffect(() => {
    load();
    api<Farm[]>(`/organizations/${org.id}/farms`).then(setFarms).catch(() => undefined);
  }, [load, org.id]);

  useEffect(() => {
    if (!can('plant:read')) return;
    api<PlantFeatureCollection>(`/organizations/${org.id}/plants/geojson?parcelId=${parcelId}`).then(setPlants).catch(() => undefined);
  }, [org.id, parcelId, plantsKey, can]);

  async function addPlantAt(lon: number, lat: number) {
    try {
      const p = await api<Plant>(`/organizations/${org.id}/parcels/${parcelId}/plants`, { method: 'POST', body: { lon, lat, source: 'map', ...(treeSeasonId ? { cropSeasonId: treeSeasonId } : {}) } });
      setNotice({ tone: 'success', text: t('plants.added', { code: p.code }) });
      setPlantsKey((k) => k + 1);
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    }
  }

  // A move is saved like any other change of position: the tree's history gets a "moved"
  // entry and the audit log a record. Undo is a second move back, recorded the same way.
  async function movePlant(id: string, lon: number, lat: number) {
    setMoving(true);
    try {
      const plantUrl = `/organizations/${org.id}/plants/${id}`;
      const before = await api<Plant>(plantUrl);
      const p = await api<Plant>(plantUrl, { method: 'PATCH', body: { lon, lat, source: 'map' } });
      setMoves((m) => [...m, { id, code: p.code, from: before }]);
      setNotice({ tone: 'success', text: t('plants.moved', { code: p.code }) });
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    } finally {
      setMoving(false);
      setPlantsKey((k) => k + 1);
    }
  }

  async function undoMove() {
    const last = moves[moves.length - 1];
    if (!last) return;
    setMoving(true);
    try {
      const { lon, lat, locationSource, locationAccuracyM } = last.from;
      // Only GPS and map positions can be set by hand; an imported or grid position comes back as a map position.
      const gps = locationSource === 'gps';
      await api(`/organizations/${org.id}/plants/${last.id}`, {
        method: 'PATCH',
        body: { lon, lat, source: gps ? 'gps' : 'map', ...(gps && locationAccuracyM !== null ? { accuracyM: locationAccuracyM } : {}) },
      });
      setMoves((m) => m.slice(0, -1));
      setNotice({ tone: 'success', text: t('plants.moveUndone', { code: last.code }) });
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    } finally {
      setMoving(false);
      setPlantsKey((k) => k + 1);
    }
  }

  async function lockAll(locked: boolean) {
    setMoving(true);
    try {
      const r = await api<{ count: number }>(`${base}/plants/lock`, { method: 'POST', body: { locked } });
      if (locked) setMoves([]); // locked trees cannot be moved back
      setNotice({ tone: 'success', text: t(locked ? 'plants.lockedAll' : 'plants.unlockedAll', { count: r.count.toLocaleString() }) });
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    } finally {
      setMoving(false);
      setPlantsKey((k) => k + 1);
    }
  }

  const fc = useMemo<ParcelFeatureCollection>(
    () =>
      parcel
        ? {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                id: parcel.id,
                properties: { id: parcel.id, name: parcel.name, code: parcel.code, farmId: parcel.farmId, farmName: parcel.farmName, areaM2: parcel.areaM2, label: `${parcel.name}\n${area.format(parcel.areaM2)}` },
                geometry: parcel.geometry,
              },
            ],
          }
        : { type: 'FeatureCollection', features: [] },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [parcel, area.unit, locale],
  );

  // Only single-polygon boundaries can be edited on the map; multi-part ones are replaced by import.
  const editable = parcel && parcel.geometry.coordinates.length === 1;
  const editGeometry = useMemo<Polygon | null>(
    () => (parcel && editable ? { type: 'Polygon', coordinates: parcel.geometry.coordinates[0] } : null),
    [parcel, editable],
  );

  const changed = !!edited && !!editGeometry && JSON.stringify(edited.coordinates) !== JSON.stringify(editGeometry.coordinates);

  async function saveBoundary() {
    if (!edited) return;
    setBusy(true);
    try {
      const p = await api<Parcel & { cropAreaExcessM2?: number }>(`${base}/boundary-versions`, {
        method: 'POST',
        body: { geometry: edited, source: 'drawn', ...(versionNote.trim() ? { note: versionNote.trim() } : {}) },
      });
      setMode('view');
      setEdited(null);
      setVersionNote('');
      setNotice(
        p.cropAreaExcessM2
          ? { tone: 'error', text: t('parcel.cropWarning', { area: area.format(p.cropAreaExcessM2) }) }
          : p.overlaps && p.overlaps.length
            ? { tone: 'info', text: t('parcel.overlapWarning', { names: p.overlaps.map((o) => o.name).join(', ') }) }
            : { tone: 'success', text: t('common.saved') },
      );
      await load();
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function saveDetails(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(base, { method: 'PATCH', body: { name: name.trim(), code: code.trim() || null, farmId, notes: notes.trim() || null } });
      setNotice({ tone: 'success', text: t('common.saved') });
      await load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function addKaek(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`${base}/cadastral-references`, {
        method: 'POST',
        body: { nationalRef: kaek, ...(municipality.trim() ? { municipality: municipality.trim() } : {}) },
      });
      setKaek('');
      setMunicipality('');
      await load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    }
  }

  async function removeKaek(linkId: string) {
    try {
      await api(`${base}/cadastral-references/${linkId}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    }
  }

  async function restore() {
    try {
      await api(base, { method: 'PATCH', body: { status: 'active' } });
      setNotice({ tone: 'success', text: t('parcel.restored') });
      await load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    }
  }

  async function deleteForever() {
    if (!parcel || deleteName.trim() !== parcel.name.trim()) return;
    setBusy(true);
    try {
      await api(base, { method: 'DELETE' });
      router.replace(`/o/${org.id}/parcels`);
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
      setDeleting(false);
      setDeleteName('');
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (!window.confirm(t('parcel.archiveConfirm'))) return;
    try {
      await api(base, { method: 'PATCH', body: { status: 'archived' } });
      router.replace(`/o/${org.id}/parcels`);
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    }
  }

  if (!parcel) return error ? <Alert>{error}</Alert> : <PageLoading />;

  const ghost = versions.find((v) => v.id === ghostId)?.geometry ?? null;
  const estimate = edited ? geodesicArea(edited) : null;

  return (
    <>
      <PageHeader
        title={parcel.name}
        actions={
          <div className="flex flex-wrap gap-2">
            {can('passport:read') && <ButtonLink href={`/o/${org.id}/parcels/${parcelId}/passport`}>{t('passport.title')}</ButtonLink>}
            <ButtonLink href={`/o/${org.id}/parcels`} variant="secondary">
              {t('common.back')}
            </ButtonLink>
          </div>
        }
      />
      <p className="-mt-6 mb-6 text-sm text-stone-500">
        {parcel.farmName}
        {parcel.code ? ` · ${parcel.code}` : ''}
      </p>
      {parcel.status === 'archived' && (
        <div className="mb-6">
          <Alert tone="info">
            <span className="flex flex-wrap items-center justify-between gap-3">
              {t('parcel.isArchived')}
              {canWrite && (
                <Button variant="secondary" onClick={restore}>
                  {t('parcels.restore')}
                </Button>
              )}
            </span>
          </Alert>
        </div>
      )}

      <div className="space-y-6">
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
        {plants?.truncated && <Alert tone="info">{t('plants.mapTruncated', { count: plants.features.length.toLocaleString() })}</Alert>}

        <div className="grid items-start gap-6 lg:grid-cols-[1fr_18rem]">
          <Card className="overflow-hidden">
            <div className="-m-5">
              <ParcelMap
                className="h-[26rem] w-full"
                parcels={fc}
                mode={mode}
                editGeometry={editGeometry}
                onGeometryChange={setEdited}
                points={plants}
                previewPoints={preview}
                onPick={addPlantAt}
                onPointMove={movePlant}
                onLockedPoint={(id) => {
                  const code = plants?.features.find((f) => f.id === id)?.properties.code ?? '';
                  setNotice({ tone: 'info', text: t('plants.lockedHint', { code }) });
                }}
                onPointSelect={(id) => router.push(`/o/${org.id}/plants/${id}`)}
                ghost={ghost}
                fit={{ bbox: parcel.bbox, key: `${parcel.id}-${parcel.boundary.version}` }}
              />
            </div>
          </Card>
          <div className="space-y-4">
            <Card>
              <p className="text-sm text-stone-500">{t('parcel.area')}</p>
              <p className="text-2xl font-semibold tabular-nums">{area.format(parcel.areaM2)}</p>
              <p className="mt-1 text-xs text-stone-500">{area.all(parcel.areaM2).slice(1).join(' · ')}</p>
              <p className="mt-3 text-sm text-stone-500">{t('parcel.perimeter')}</p>
              <p className="font-medium">{formatLength(parcel.perimeterM, locale)}</p>
              {parcel.boundary.verificationStatus === 'unverified' && (
                <div className="mt-4 space-y-1">
                  <Badge tone="amber">{t('parcel.unverified')}</Badge>
                  <p className="text-xs text-stone-500">{t('parcel.unverifiedHelp')}</p>
                </div>
              )}
            </Card>
            {canWrite && editable && (
              <Card>
                {mode !== 'edit' ? (
                  <Button variant="secondary" className="w-full" disabled={mode === 'pick' || mode === 'move'} onClick={() => (setNotice(null), setGhostId(null), setMode('edit'))}>
                    {t('parcel.editBoundary')}
                  </Button>
                ) : (
                  <div className="space-y-3">
                    <p className="text-sm text-stone-600">{t('parcel.editHint')}</p>
                    {estimate !== null && (
                      <p className="text-sm font-medium">
                        ≈ {area.format(estimate)} <span className="text-xs font-normal text-stone-500">({t('parcel.estimated')})</span>
                      </p>
                    )}
                    <Input label={t('parcel.versionNote')} value={versionNote} onChange={(e) => setVersionNote(e.target.value)} />
                    <div className="flex gap-2">
                      <Button onClick={saveBoundary} loading={busy} disabled={!changed}>
                        {t('parcel.saveBoundary')}
                      </Button>
                      <Button variant="ghost" onClick={() => (setMode('view'), setEdited(null))}>
                        {t('common.cancel')}
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            )}
            {can('plant:write') && (plants?.features.length ?? 0) > 0 && (
              <Card>
                {mode !== 'move' ? (
                  <Button variant="secondary" className="w-full" disabled={mode !== 'view'} onClick={() => (setNotice(null), setMoves([]), setMode('move'))}>
                    {t('plants.moveOnMap')}
                  </Button>
                ) : (
                  <div className="space-y-3">
                    <p className="text-sm text-stone-600">{t('plants.moveHint')}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={undoMove} disabled={moves.length === 0} loading={moving && moves.length > 0}>
                        {t('plants.undoMove')}
                      </Button>
                      <Button onClick={() => (setMode('view'), setMoves([]))} disabled={moving}>
                        {t('plants.moveDone')}
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-3">
                      <Button variant="ghost" onClick={() => lockAll(true)} disabled={moving || !!plants?.features.every((f) => f.properties.locked)}>
                        🔒 {t('plants.lockAll')}
                      </Button>
                      <Button variant="ghost" onClick={() => lockAll(false)} disabled={moving || !plants?.features.some((f) => f.properties.locked)}>
                        {t('plants.unlockAll')}
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            )}
          </div>
        </div>

        {can('crop:read') && <ParcelCrops parcelId={parcel.id} refreshKey={parcel.boundary.version} onChanged={() => setCropsKey((k) => k + 1)} />}

        {can('activity:read') && <ParcelActivities parcelId={parcel.id} />}

        {can('plant:read') && (
          <ParcelPlants
            parcelId={parcel.id}
            refreshKey={plantsKey}
            cropsKey={cropsKey}
            picking={mode === 'pick'}
            onStartPick={() => (setNotice(null), setMode('pick'), window.scrollTo({ top: 0, behavior: 'smooth' }))}
            onCancelPick={() => setMode('view')}
            onPreview={(pts) => (setPreview(pts), pts && window.scrollTo({ top: 0, behavior: 'smooth' }))}
            onChanged={() => setPlantsKey((k) => k + 1)}
            onSeasonChange={setTreeSeasonId}
          />
        )}

        <Card title={t('parcel.versions')}>
          <ul className="-my-2 divide-y divide-stone-100">
            {versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
                <span className="w-24 font-medium">{t('parcel.version', { n: String(v.version) })}</span>
                {v.isCurrent && <Badge tone="green">{t('parcel.current')}</Badge>}
                <span className="tabular-nums">{area.format(v.areaM2)}</span>
                <span className="text-stone-500">{t(`parcel.source.${v.source}` as MessageKey)}</span>
                <span className="text-stone-500">
                  {formatDate(v.createdAt)} · {v.createdBy}
                </span>
                {v.note && <span className="basis-full text-xs text-stone-500">“{v.note}”</span>}
                {!v.isCurrent && (
                  <Button variant="ghost" className="ml-auto" onClick={() => setGhostId(ghostId === v.id ? null : v.id)}>
                    {ghostId === v.id ? t('parcel.hide') : t('parcel.show')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card title={t('parcel.details')}>
            <form onSubmit={saveDetails} className="space-y-3">
              <fieldset disabled={!canWrite} className="space-y-3">
                <Input label={t('parcel.name')} required value={name} onChange={(e) => setName(e.target.value)} />
                <Input label={t('parcel.code')} value={code} onChange={(e) => setCode(e.target.value)} />
                <Select label={t('parcel.farm')} value={farmId} onChange={(e) => setFarmId(e.target.value)}>
                  {farms.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
                <label className="block space-y-1.5">
                  <span className="block text-sm font-medium text-stone-700">{t('parcel.notes')}</span>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    rows={3}
                    maxLength={5000}
                    className="block w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100 disabled:bg-stone-50"
                  />
                </label>
              </fieldset>
              {canWrite && (
                <div className="flex flex-wrap justify-between gap-2 pt-1">
                  <Button type="submit" loading={busy}>
                    {t('common.save')}
                  </Button>
                  {parcel.status === 'active' && (
                    <Button type="button" variant="danger" onClick={archive}>
                      {t('parcel.archive')}
                    </Button>
                  )}
                </div>
              )}
            </form>
            {canWrite && (
              <div className="mt-5 border-t border-stone-100 pt-4">
                {!deleting ? (
                  <Button type="button" variant="ghost" className="text-red-700" onClick={() => (setDeleting(true), setDeleteName(''))}>
                    {t('parcel.delete')}
                  </Button>
                ) : (
                  <div className="space-y-3 rounded-lg border border-red-200 bg-red-50 p-4">
                    <p className="text-sm font-medium text-red-800">{t('parcel.deleteWarning')}</p>
                    <p className="text-sm text-red-800">{t('parcel.deleteOnlyEmpty')}</p>
                    <Input
                      label={t('parcel.deleteTypeName', { name: parcel.name })}
                      value={deleteName}
                      onChange={(e) => setDeleteName(e.target.value)}
                      autoComplete="off"
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="danger" onClick={deleteForever} loading={busy} disabled={deleteName.trim() !== parcel.name.trim()}>
                        {t('parcel.deleteForever')}
                      </Button>
                      <Button type="button" variant="ghost" onClick={() => (setDeleting(false), setDeleteName(''))}>
                        {t('common.cancel')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>

          <Card title={t('parcel.cadastre')}>
            <div className="space-y-4">
              <p className="text-xs text-stone-500">{t('parcel.cadastreHelp')}</p>
              {parcel.cadastralReferences.length === 0 ? (
                <p className="text-sm text-stone-500">{t('parcel.noKaek')}</p>
              ) : (
                <ul className="divide-y divide-stone-100">
                  {parcel.cadastralReferences.map((r) => (
                    <li key={r.linkId} className="flex items-center gap-3 py-2 text-sm">
                      <span className="font-mono font-medium">{r.nationalRef}</span>
                      {r.municipality && <span className="text-stone-500">{r.municipality}</span>}
                      <Badge tone="amber">{t('parcel.unverified')}</Badge>
                      {canWrite && (
                        <Button variant="ghost" className="ml-auto" onClick={() => removeKaek(r.linkId)}>
                          {t('parcel.removeKaek')}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canWrite && (
                <form onSubmit={addKaek} className="grid gap-3 border-t border-stone-100 pt-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                  <Input label={t('parcel.kaek')} value={kaek} onChange={(e) => setKaek(e.target.value)} className="font-mono" />
                  <Input label={t('parcel.municipality')} value={municipality} onChange={(e) => setMunicipality(e.target.value)} />
                  <Button type="submit" variant="secondary" disabled={kaek.replace(/[\s-]/g, '').length !== 12}>
                    {t('parcel.addKaek')}
                  </Button>
                </form>
              )}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
