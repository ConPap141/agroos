'use client';

import { fromSquareMetres, toSquareMetres } from '@agroos/shared/units';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Card, Input, Select } from '@/components/ui';
import { api, ApiError, CropCategory, CropSeason, ParcelCrops as ParcelCropsData } from '@/lib/api';
import { categoryColor, cropName, todayIso } from '@/lib/crops';
import { useErrorText } from '@/lib/errors';
import { useArea } from '@/lib/format';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

const IRRIGATION = ['none', 'drip', 'micro_sprinkler', 'sprinkler', 'surface', 'subsurface', 'other'] as const;
const DENSITY_UNITS = ['plants_per_stremma', 'plants_per_ha', 'kg_seed_per_stremma', 'kg_seed_per_ha'] as const;
const TEXTURES = ['sandy', 'loamy', 'clay', 'silty', 'stony', 'other'] as const;

function round(n: number, d = 2) {
  const f = 10 ** d;
  return Math.floor(n * f) / f;
}

function AddCropForm({
  parcelId,
  catalog,
  availableM2,
  onSaved,
  onCancel,
  reloadCatalog,
}: {
  parcelId: string;
  catalog: CropCategory[];
  availableM2: number;
  onSaved(): void;
  onCancel(): void;
  reloadCatalog(): Promise<CropCategory[]>;
}) {
  const { org } = useOrg();
  const { t, locale } = useI18n();
  const area = useArea();
  const errorText = useErrorText();

  const [categoryId, setCategoryId] = useState(catalog[0]?.id ?? '');
  const category = catalog.find((c) => c.id === categoryId);
  const [varietyId, setVarietyId] = useState('');
  const [newVariety, setNewVariety] = useState(false);
  const [species, setSpecies] = useState('');
  const [varietyName, setVarietyName] = useState('');
  const [startDate, setStartDate] = useState(todayIso());
  const [areaValue, setAreaValue] = useState(String(round(fromSquareMetres(availableM2, area.unit))));
  const [season, setSeason] = useState('');
  const [density, setDensity] = useState('');
  const [densityUnit, setDensityUnit] = useState<string>('plants_per_stremma');
  const [rowSpacing, setRowSpacing] = useState('');
  const [plantSpacing, setPlantSpacing] = useState('');
  const [irrigation, setIrrigation] = useState<string>('none');
  const [texture, setTexture] = useState('');
  const [ph, setPh] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Sensible density unit per recording method.
  useEffect(() => {
    setVarietyId('');
    setNewVariety(false);
    setDensityUnit(category?.cultivationModel === 'area' ? 'kg_seed_per_stremma' : 'plants_per_stremma');
  }, [categoryId, category?.cultivationModel]);

  async function addVariety() {
    if (!category || !species.trim()) return;
    setError(null);
    // If it already exists (system or ours), just use it.
    const same = (cats: CropCategory[]) =>
      cats
        .find((c) => c.id === category.id)
        ?.varieties.find(
          (v) =>
            [v.speciesEl, v.speciesEn].some((n) => n.toLowerCase() === species.trim().toLowerCase()) &&
            (v.varietyName ?? '').toLowerCase() === varietyName.trim().toLowerCase(),
        );
    const pick = (id: string) => {
      setVarietyId(id);
      setNewVariety(false);
      setSpecies('');
      setVarietyName('');
    };
    const existing = same(catalog);
    if (existing) return pick(existing.id);
    try {
      const v = await api<{ id: string }>(`/organizations/${org.id}/crop-varieties`, {
        method: 'POST',
        body: {
          categoryId: category.id,
          speciesEl: species.trim(),
          speciesEn: species.trim(),
          ...(varietyName.trim() ? { varietyName: varietyName.trim() } : {}),
        },
      });
      await reloadCatalog();
      pick(v.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'variety_exists') {
        const match = same(await reloadCatalog());
        if (match) return pick(match.id);
      }
      setError(errorText(e));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const num = (s: string) => (s.trim() ? Number(s.replace(',', '.')) : undefined);
    try {
      await api(`/organizations/${org.id}/parcels/${parcelId}/crop-seasons`, {
        method: 'POST',
        body: {
          varietyId,
          startDate,
          cultivatedAreaM2: Math.round(toSquareMetres(num(areaValue) ?? 0, area.unit) * 100) / 100,
          ...(season.trim() ? { productionSeason: season.trim() } : {}),
          ...(num(density) !== undefined ? { plantingDensity: num(density), densityUnit } : {}),
          ...(num(rowSpacing) !== undefined ? { rowSpacingM: num(rowSpacing) } : {}),
          ...(num(plantSpacing) !== undefined ? { plantSpacingM: num(plantSpacing) } : {}),
          irrigationMethod: irrigation,
          soil: { ...(texture ? { texture } : {}), ...(num(ph) !== undefined ? { ph: num(ph) } : {}) },
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
      });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'area_exceeds_parcel' && typeof err.body.availableM2 === 'number') {
        setError(`${t('err.area_exceeds_parcel')} ${t('crops.areaHint', { free: area.format(err.body.availableM2) })}`);
      } else setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const model = category?.cultivationModel;
  const label = (k: string) => t(k as MessageKey);

  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg border border-stone-200 bg-stone-50 p-4">
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={t('crops.category')} value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          {catalog.map((c) => (
            <option key={c.id} value={c.id}>
              {locale === 'el' ? c.nameEl : c.nameEn}
            </option>
          ))}
        </Select>
        <Select
          label={t('crops.variety')}
          value={newVariety ? '__new' : varietyId}
          onChange={(e) => (e.target.value === '__new' ? setNewVariety(true) : (setNewVariety(false), setVarietyId(e.target.value)))}
        >
          <option value="">{t('crops.chooseVariety')}</option>
          {category?.varieties.map((v) => (
            <option key={v.id} value={v.id}>
              {cropName({ variety: v }, locale)}
            </option>
          ))}
          <option value="__new">{t('crops.newVariety')}</option>
        </Select>
      </div>
      {category && <p className="-mt-2 text-xs text-stone-500">{t('crops.model')}: {label(`crops.model.${category.cultivationModel}`)}</p>}

      {newVariety && (
        <div className="grid gap-3 rounded-lg bg-white p-3 ring-1 ring-stone-200 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <Input label={t('crops.newSpecies')} value={species} onChange={(e) => setSpecies(e.target.value)} />
          <Input label={t('crops.newVarietyName')} value={varietyName} onChange={(e) => setVarietyName(e.target.value)} />
          <Button type="button" variant="secondary" onClick={addVariety} disabled={!species.trim()}>
            {t('crops.addVariety')}
          </Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Input label={t('crops.startDate')} type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        <Input
          label={t('crops.area', { unit: area.format(0, area.unit).replace(/^[\d.,\s]+/, '') })}
          inputMode="decimal"
          required
          value={areaValue}
          onChange={(e) => setAreaValue(e.target.value)}
          hint={t('crops.areaHint', { free: area.format(availableM2) })}
        />
        <Input label={t('crops.season')} hint={t('crops.seasonHint')} value={season} onChange={(e) => setSeason(e.target.value)} />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Input label={t('crops.density')} inputMode="decimal" value={density} onChange={(e) => setDensity(e.target.value)} />
        <Select label={t('crops.densityUnit')} value={densityUnit} onChange={(e) => setDensityUnit(e.target.value)}>
          {DENSITY_UNITS.map((u) => (
            <option key={u} value={u}>
              {label(`crops.unit.${u}`)}
            </option>
          ))}
        </Select>
        <Select label={t('crops.irrigation')} value={irrigation} onChange={(e) => setIrrigation(e.target.value)}>
          {IRRIGATION.map((m) => (
            <option key={m} value={m}>
              {label(`crops.irrigation.${m}`)}
            </option>
          ))}
        </Select>
      </div>

      {(model === 'row' || model === 'individual') && (
        <div className="grid gap-3 sm:grid-cols-3">
          {model === 'row' && <Input label={t('crops.rowSpacing')} inputMode="decimal" value={rowSpacing} onChange={(e) => setRowSpacing(e.target.value)} />}
          <Input label={t('crops.plantSpacing')} inputMode="decimal" value={plantSpacing} onChange={(e) => setPlantSpacing(e.target.value)} />
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Select label={t('crops.soil.texture')} value={texture} onChange={(e) => setTexture(e.target.value)}>
          <option value="">–</option>
          {TEXTURES.map((x) => (
            <option key={x} value={x}>
              {label(`crops.soil.${x}`)}
            </option>
          ))}
        </Select>
        <Input label={t('crops.soil.ph')} inputMode="decimal" value={ph} onChange={(e) => setPh(e.target.value)} />
        <Input label={t('parcel.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      <div className="flex gap-2">
        <Button type="submit" loading={busy} disabled={!varietyId || newVariety || !areaValue.trim()}>
          {t('crops.save')}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function EditForm({ season, freeM2, onDone, onCancel }: { season: CropSeason; freeM2: number; onDone(): void; onCancel(): void }) {
  const { org } = useOrg();
  const { t } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const maxM2 = freeM2 + season.cultivatedAreaM2;
  const [areaValue, setAreaValue] = useState(String(round(fromSquareMetres(season.cultivatedAreaM2, area.unit))));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const v = Number(areaValue.replace(',', '.'));
    if (!Number.isFinite(v) || v <= 0) return setError(t('crops.areaInvalid'));
    setBusy(true);
    setError(null);
    try {
      await api(`/organizations/${org.id}/crop-seasons/${season.id}`, {
        method: 'PATCH',
        body: { cultivatedAreaM2: Math.round(toSquareMetres(v, area.unit) * 100) / 100 },
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-lg bg-stone-50 p-3">
      {error && <Alert>{error}</Alert>}
      <Input
        label={t('crops.area', { unit: area.format(0, area.unit).replace(/^[\d.,\s]+/, '') })}
        inputMode="decimal"
        required
        value={areaValue}
        onChange={(e) => setAreaValue(e.target.value)}
        hint={t('crops.areaMax', { max: area.format(maxM2) })}
      />
      <div className="flex gap-2">
        <Button type="submit" loading={busy}>
          {t('common.save')}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function EndForm({ season, onDone, onCancel }: { season: CropSeason; onDone(): void; onCancel(): void }) {
  const { org } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const [endDate, setEndDate] = useState(todayIso());
  const [reason, setReason] = useState('');
  const [cancelEntry, setCancelEntry] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/organizations/${org.id}/crop-seasons/${season.id}/end`, {
        method: 'POST',
        body: { endDate, outcome: cancelEntry ? 'cancelled' : 'ended', ...(reason.trim() ? { reason: reason.trim() } : {}) },
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-lg bg-stone-50 p-3">
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        {!cancelEntry && <Input label={t('crops.endDate')} type="date" required value={endDate} onChange={(e) => setEndDate(e.target.value)} />}
        <Input label={t('crops.endReason')} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={cancelEntry} onChange={(e) => setCancelEntry(e.target.checked)} className="mt-0.5" />
        <span>
          {t('crops.cancelEntry')}
          <span className="block text-xs text-stone-500">{t('crops.cancelHint')}</span>
        </span>
      </label>
      <div className="flex gap-2">
        <Button type="submit" variant={cancelEntry ? 'danger' : 'primary'} loading={busy}>
          {cancelEntry ? t('crops.cancelEntry') : t('crops.endConfirm')}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function SeasonRow({ s, actions }: { s: CropSeason; actions?: React.ReactNode }) {
  const { t, locale, formatDate } = useI18n();
  const area = useArea();
  const details = [
    t(`crops.model.${s.cultivationModel}` as MessageKey),
    s.plantingDensity && s.densityUnit ? `${s.plantingDensity} ${t(`crops.unit.${s.densityUnit}` as MessageKey)}` : null,
    s.rowSpacingM ? `${s.rowSpacingM} × ${s.plantSpacingM ?? '–'} m` : s.plantSpacingM ? `${s.plantSpacingM} m` : null,
    t(`crops.irrigation.${s.irrigationMethod}` as MessageKey),
    s.productionSeason,
  ].filter(Boolean);
  return (
    <div className="flex items-start gap-3">
      <span className="mt-1.5 h-3 w-3 shrink-0 rounded-full" style={{ background: categoryColor(s.category.key) }} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="text-sm font-medium text-stone-900">{cropName(s, locale)}</p>
          <p className="text-sm font-semibold tabular-nums">{area.format(s.cultivatedAreaM2)}</p>
        </div>
        <p className="text-xs text-stone-500">
          {locale === 'el' ? s.category.nameEl : s.category.nameEn} ·{' '}
          {s.endDate ? t('crops.period', { from: formatDate(s.startDate), to: formatDate(s.endDate) }) : t('crops.since', { date: formatDate(s.startDate) })}
        </p>
        <p className="text-xs text-stone-500">{details.join(' · ')}</p>
        {s.endReason && <p className="text-xs italic text-stone-500">{s.endReason}</p>}
        {actions}
      </div>
    </div>
  );
}

/** Current crops, free area and rotation history of one parcel. */
export function ParcelCrops({ parcelId, refreshKey, onChanged }: { parcelId: string; refreshKey?: string | number; onChanged?(): void }) {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const canWrite = can('crop:write');
  const [data, setData] = useState<ParcelCropsData | null>(null);
  const [catalog, setCatalog] = useState<CropCategory[]>([]);
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api<ParcelCropsData>(`/organizations/${org.id}/parcels/${parcelId}/crop-seasons`)
        .then(setData)
        .catch((e) => setError(errorText(e))),
    [org.id, parcelId, errorText],
  );
  const loadCatalog = useCallback(async () => {
    const c = await api<CropCategory[]>(`/organizations/${org.id}/crop-catalog`);
    setCatalog(c);
    return c;
  }, [org.id]);

  useEffect(() => {
    load();
  }, [load, refreshKey]);
  useEffect(() => {
    loadCatalog().catch(() => undefined);
  }, [loadCatalog]);

  const pct = useMemo(() => (data && data.parcelAreaM2 > 0 ? Math.min(100, (data.cultivatedNowM2 / data.parcelAreaM2) * 100) : 0), [data]);

  return (
    <Card
      title={t('crops.current')}
      actions={
        canWrite && !adding && catalog.length > 0 ? (
          <Button variant="secondary" onClick={() => setAdding(true)}>
            + {t('crops.add')}
          </Button>
        ) : undefined
      }
    >
      {error && <Alert>{error}</Alert>}
      {data && (
        <div className="space-y-5">
          <div>
            <div className="h-2.5 overflow-hidden rounded-full bg-stone-100">
              <div className="flex h-full">
                {data.current.map((s) => (
                  <div key={s.id} style={{ width: `${(s.cultivatedAreaM2 / data.parcelAreaM2) * 100}%`, background: categoryColor(s.category.key) }} />
                ))}
              </div>
            </div>
            <p className="mt-1.5 text-xs text-stone-500">
              {t('crops.cultivated', { used: area.format(data.cultivatedNowM2), total: area.format(data.parcelAreaM2) })} ({Math.round(pct)}%)
            </p>
          </div>

          {adding && (
            <AddCropForm
              parcelId={parcelId}
              catalog={catalog}
              availableM2={data.availableNowM2}
              reloadCatalog={loadCatalog}
              onCancel={() => setAdding(false)}
              onSaved={() => {
                setAdding(false);
                load();
                onChanged?.();
              }}
            />
          )}

          {data.current.length === 0 ? (
            !adding && <p className="text-sm text-stone-500">{t('crops.none')}</p>
          ) : (
            <ul className="space-y-4">
              {data.current.map((s) => (
                <li key={s.id}>
                  <SeasonRow
                    s={s}
                    actions={
                      canWrite &&
                      (ending === s.id ? (
                        <EndForm season={s} onCancel={() => setEnding(null)} onDone={() => (setEnding(null), load(), onChanged?.())} />
                      ) : editing === s.id ? (
                        <EditForm season={s} freeM2={data.availableNowM2} onCancel={() => setEditing(null)} onDone={() => (setEditing(null), load(), onChanged?.())} />
                      ) : (
                        <span className="mt-1 flex gap-4">
                          <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setEditing(s.id)}>
                            {t('crops.edit')}
                          </button>
                          <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setEnding(s.id)}>
                            {t('crops.end')}
                          </button>
                        </span>
                      ))
                    }
                  />
                </li>
              ))}
            </ul>
          )}

          <div className="border-t border-stone-100 pt-4">
            <h3 className="mb-3 text-sm font-semibold text-stone-700">{t('crops.history')}</h3>
            {data.history.length === 0 ? (
              <p className="text-sm text-stone-500">{t('crops.noHistory')}</p>
            ) : (
              <ul className="space-y-3 opacity-90">
                {data.history.map((s) => (
                  <li key={s.id}>
                    <SeasonRow s={s} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {!data && !error && <p className="text-sm text-stone-500">{t('common.loading')}</p>}
    </Card>
  );
}
