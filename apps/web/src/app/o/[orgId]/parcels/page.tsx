'use client';

import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, ButtonLink, Card, Input, PageLoading, Select } from '@/components/ui';
import { api, ApiError, download, Farm, Parcel } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { useArea } from '@/lib/format';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

interface ImportReport {
  dryRun: boolean;
  imported: number;
  valid: number;
  failed: number;
  results: { index: number; name: string; ok: boolean; areaM2?: number; reason?: string }[];
  skipped: { index: number; name?: string; reason: string }[];
  limitError?: string;
}

function Farms({ farms, reload }: { farms: Farm[]; reload(): void }) {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canWrite = can('farm:write');

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/organizations/${org.id}/farms`, { method: 'POST', body: { name: name.trim(), ...(region.trim() ? { region: region.trim() } : {}) } });
      setName('');
      setRegion('');
      reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function archive(f: Farm) {
    setError(null);
    try {
      await api(`/organizations/${org.id}/farms/${f.id}`, { method: 'PATCH', body: { status: 'archived' } });
      reload();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Card title={t('farms.title')}>
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {farms.length === 0 && <p className="text-sm text-stone-600">{t('farms.hint')}</p>}
        <ul className="divide-y divide-stone-100">
          {farms.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{f.name}</p>
                <p className="text-xs text-stone-500">
                  {[f.region, t('farms.parcels', { count: String(f.parcelCount) }), area.format(f.totalAreaM2)].filter(Boolean).join(' · ')}
                </p>
              </div>
              {canWrite && f.parcelCount === 0 && (
                <Button variant="ghost" onClick={() => archive(f)}>
                  {t('farms.archive')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {canWrite && (
          <form onSubmit={create} className="grid gap-3 border-t border-stone-100 pt-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Input label={t('farms.name')} value={name} onChange={(e) => setName(e.target.value)} />
            <Input label={t('farms.region')} value={region} onChange={(e) => setRegion(e.target.value)} />
            <Button type="submit" variant="secondary" loading={busy} disabled={!name.trim()}>
              + {t('farms.create')}
            </Button>
          </form>
        )}
      </div>
    </Card>
  );
}

function ImportCard({ farms, onDone }: { farms: Farm[]; onDone(): void }) {
  const { org } = useOrg();
  const { t } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const fileRef = useRef<HTMLInputElement>(null);
  const [farmId, setFarmId] = useState(farms[0]?.id ?? '');
  const [file, setFile] = useState<{ name: string; format: 'geojson' | 'kml'; content: string } | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function pick(f: File | undefined) {
    setReport(null);
    setError(null);
    setDone(null);
    if (!f) return setFile(null);
    const lower = f.name.toLowerCase();
    const format = lower.endsWith('.kml') ? 'kml' : 'geojson';
    if (f.size > 5_000_000) return setError(t('err.invalid_file'));
    setFile({ name: f.name, format, content: await f.text() });
  }

  async function run(dryRun: boolean) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<ImportReport>(`/organizations/${org.id}/parcels/import`, {
        method: 'POST',
        body: { format: file.format, content: file.content, farmId, dryRun },
      });
      if (dryRun) setReport(r);
      else {
        setDone(t('import.done', { count: String(r.imported) }));
        setReport(null);
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
        onDone();
      }
    } catch (err) {
      if (err instanceof ApiError && err.body.report) setReport(err.body.report);
      setError(err instanceof ApiError && err.code === 'import_rejected' ? t('import.fixFirst') : errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t('import.title')}>
      <div className="space-y-4">
        <p className="text-sm text-stone-600">{t('import.help')}</p>
        {error && <Alert>{error}</Alert>}
        {done && <Alert tone="success">{done}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="block text-sm font-medium text-stone-700">{t('import.file')}</span>
            <input
              ref={fileRef}
              type="file"
              accept=".geojson,.json,.kml,application/geo+json,application/vnd.google-earth.kml+xml"
              onChange={(e) => pick(e.target.files?.[0])}
              className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-brand-800 hover:file:bg-brand-100"
            />
          </label>
          <Select label={t('parcel.farm')} value={farmId} onChange={(e) => (setFarmId(e.target.value), setReport(null))}>
            {farms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </div>
        {report && (
          <div className="space-y-2 rounded-lg bg-stone-50 p-4 text-sm">
            <div className="flex flex-wrap gap-2">
              <Badge tone="green">{t('import.valid', { count: String(report.valid) })}</Badge>
              {report.failed > 0 && <Badge tone="amber">{t('import.failed', { count: String(report.failed) })}</Badge>}
              {report.skipped.length > 0 && <Badge>{t('import.skipped', { count: String(report.skipped.length) })}</Badge>}
            </div>
            {report.limitError && <p className="text-red-700">{t('err.plan_limit')}</p>}
            <ul className="max-h-48 space-y-1 overflow-auto">
              {report.results.map((r) => (
                <li key={r.index} className={r.ok ? 'text-stone-700' : 'text-red-700'}>
                  {r.ok ? '✓' : '✕'} {r.name} {r.ok && r.areaM2 !== undefined ? `· ${area.format(r.areaM2)}` : `· ${r.reason}`}
                </li>
              ))}
              {report.skipped.map((s) => (
                <li key={`s${s.index}`} className="text-stone-500">
                  – {s.name ?? `#${s.index + 1}`} · {s.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => run(true)} loading={busy && !report} disabled={!file || !farmId}>
            {t('import.check')}
          </Button>
          {report && report.failed === 0 && !report.limitError && report.valid > 0 && (
            <Button onClick={() => run(false)} loading={busy}>
              {t('import.confirm', { count: String(report.valid) })}
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

export default function ParcelsPage() {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const area = useArea();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}`;

  const [farms, setFarms] = useState<Farm[] | null>(null);
  const [parcels, setParcels] = useState<{ items: Parcel[]; total: number } | null>(null);
  const [q, setQ] = useState('');
  const [farmFilter, setFarmFilter] = useState('');
  const [status, setStatus] = useState<'active' | 'archived'>('active');
  const [showImport, setShowImport] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFarms = useCallback(() => api<Farm[]>(`${base}/farms`).then(setFarms).catch((e) => setError(errorText(e))), [base, errorText]);
  const loadParcels = useCallback(() => {
    const params = new URLSearchParams({ limit: '500', status });
    if (q.trim()) params.set('q', q.trim());
    if (farmFilter) params.set('farmId', farmFilter);
    return api<{ items: Parcel[]; total: number }>(`${base}/parcels?${params}`).then(setParcels).catch((e) => setError(errorText(e)));
  }, [base, q, farmFilter, status, errorText]);

  async function restore(p: Parcel) {
    setError(null);
    try {
      await api(`${base}/parcels/${p.id}`, { method: 'PATCH', body: { status: 'active' } });
      await Promise.all([loadParcels(), loadFarms()]);
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => {
    loadFarms();
  }, [loadFarms]);
  useEffect(() => {
    const id = setTimeout(loadParcels, 200);
    return () => clearTimeout(id);
  }, [loadParcels]);

  if (!farms || !parcels) return error ? <Alert>{error}</Alert> : <PageLoading />;

  const totalArea = parcels.items.reduce((s, p) => s + p.areaM2, 0);
  const sourceLabel = (s: string) => t(`parcel.source.${s}` as MessageKey);

  return (
    <>
      <PageHeader
        title={t('parcels.title')}
        actions={
          <div className="flex flex-wrap gap-2">
            {can('parcel:write') && farms.length > 0 && (
              <Button variant="secondary" onClick={() => setShowImport((v) => !v)}>
                {t('parcels.import')}
              </Button>
            )}
            {parcels.total > 0 && (
              <>
                <Button variant="secondary" onClick={() => download(`${base}/parcels/export?format=geojson`).catch(() => setError(t('common.error')))}>
                  {t('parcels.export')} GeoJSON
                </Button>
                <Button variant="secondary" onClick={() => download(`${base}/parcels/export?format=kml`).catch(() => setError(t('common.error')))}>
                  {t('parcels.export')} KML
                </Button>
              </>
            )}
            <ButtonLink href={`/o/${org.id}/map`}>{t('nav.map')}</ButtonLink>
          </div>
        }
      />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {showImport && <ImportCard farms={farms} onDone={() => (loadParcels(), loadFarms())} />}

        <Card>
          <div className="mb-4 flex w-fit gap-1 rounded-lg bg-stone-200/60 p-1 text-sm font-medium" role="group">
            {(['active', 'archived'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatus(s)}
                aria-pressed={status === s}
                className={`rounded-md px-3 py-1.5 ${status === s ? 'bg-white shadow-xs' : 'text-stone-600'}`}
              >
                {s === 'active' ? t('parcels.active') : t('parcels.archived')}
              </button>
            ))}
          </div>
          <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_16rem]">
            <Input label={t('parcels.search')} type="search" value={q} onChange={(e) => setQ(e.target.value)} />
            <Select label={t('parcel.farm')} value={farmFilter} onChange={(e) => setFarmFilter(e.target.value)}>
              <option value="">{t('parcels.allFarms')}</option>
              {farms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          </div>
          <p className="mb-2 text-sm text-stone-500">{t('parcels.total', { count: String(parcels.total), area: area.format(totalArea) })}</p>
          {parcels.items.length === 0 ? (
            <p className="py-6 text-center text-sm text-stone-500">{status === 'archived' ? t('parcels.noneArchived') : t('parcels.none')}</p>
          ) : (
            <div className="-mx-5 overflow-x-auto">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead className="border-y border-stone-100 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
                  <tr>
                    <th className="px-5 py-2 font-medium">{t('parcel.name')}</th>
                    <th className="px-3 py-2 font-medium">{t('parcel.farm')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('parcel.area')}</th>
                    <th className="px-3 py-2 font-medium">{t('parcel.versions')}</th>
                    <th className="px-5 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {parcels.items.map((p) => (
                    <tr key={p.id} className="hover:bg-stone-50">
                      <td className="px-5 py-2.5">
                        <Link href={`/o/${org.id}/parcels/${p.id}`} className="font-medium text-brand-800 hover:underline">
                          {p.name}
                        </Link>
                        {p.code && <span className="ml-2 text-xs text-stone-500">{p.code}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-stone-600">{p.farmName}</td>
                      <td className="px-3 py-2.5 text-right font-medium tabular-nums">{area.format(p.areaM2)}</td>
                      <td className="px-3 py-2.5 text-xs text-stone-500">
                        v{p.boundary.version} · {sourceLabel(p.boundary.source)}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        {status === 'archived' && can('parcel:write') && (
                          <Button variant="secondary" onClick={() => restore(p)}>
                            {t('parcels.restore')}
                          </Button>
                        )}
                        {status === 'active' && can('passport:read') && (
                          <Link href={`/o/${org.id}/parcels/${p.id}/passport`} className="text-xs font-medium text-brand-800 hover:underline">
                            {t('passport.open')}
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Farms farms={farms} reload={() => (loadFarms(), loadParcels())} />
      </div>
    </>
  );
}
