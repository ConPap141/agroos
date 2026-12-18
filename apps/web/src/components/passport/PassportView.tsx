'use client';

import { AreaUnit, formatArea } from '@agroos/shared/units';
import { ReactNode, useMemo } from 'react';
import { ParcelMap } from '@/components/map/ParcelMap';
import { Badge } from '@/components/ui';
import { download } from '@/lib/api';
import type { HealthStatus, Passport, PassportCrop, PassportTimelineItem, ParcelFeatureCollection } from '@/lib/api';
import { MessageKey, useI18n } from '@/lib/i18n';
import { formatLength } from '@/lib/map';
import { HEALTH_COLORS } from '@/lib/plants';
import { BoundarySketch } from './BoundarySketch';
import Link from 'next/link';
import { AuthImage } from '@/components/activities/AuthImage';
import { ACTIVITY_COLORS, formatMoney, formatNumber, treesLabel } from '@/lib/activities';

const HEALTH_ORDER: HealthStatus[] = ['healthy', 'attention', 'sick', 'dead', 'unknown'];

/** A titled block of the passport. Kept on one printed page where possible. */
function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-xl border border-stone-200 bg-white shadow-xs print:rounded-none print:border-0 print:border-t print:shadow-none">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 px-5 py-3 print:px-0">
        <h2 className="text-base font-semibold text-stone-900">{title}</h2>
        {aside}
      </header>
      <div className="p-5 print:px-0">{children}</div>
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-stone-500">{label}</dt>
      <dd className="mt-0.5 font-medium text-stone-900">{value}</dd>
    </div>
  );
}

/**
 * Renders a Digital Field Passport for members and for share recipients alike. Only the
 * sections present in the data are shown; the API decides what is included.
 */
export function PassportView({
  passport: pp,
  areaUnit,
  onTreeSelect,
  showComingNext,
  photoPath,
  activityHref,
  documentPath,
}: {
  passport: Passport;
  areaUnit: AreaUnit;
  onTreeSelect?(id: string): void;
  showComingNext?: boolean;
  /** API path of a photo (members and share recipients use different routes). */
  photoPath?(id: string): string;
  /** Link to an activity (members only). */
  activityHref?(id: string): string;
  /** API path of a document's file; without it the documents are listed but not downloadable. */
  documentPath?(id: string): string;
}) {
  const { t, locale, formatDate } = useI18n();
  const area = (m2: number) => formatArea(m2, areaUnit, locale);
  const nf = useMemo(() => new Intl.NumberFormat(locale === 'el' ? 'el-GR' : 'en-GB'), [locale]);
  const species = (x: { speciesEl: string | null; speciesEn: string | null; varietyName: string | null }) => {
    const s = (locale === 'el' ? x.speciesEl : x.speciesEn) ?? x.speciesEl ?? '';
    return x.varietyName ? `${s} · ${x.varietyName}` : s || t('passport.unknownVariety');
  };

  const fc = useMemo<ParcelFeatureCollection | null>(
    () =>
      pp.location
        ? {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                id: pp.parcel.id,
                properties: { id: pp.parcel.id, name: pp.parcel.name, code: pp.parcel.code, farmId: '', farmName: pp.parcel.farmName, areaM2: pp.parcel.areaM2 },
                geometry: pp.location.geometry,
              },
            ],
          }
        : null,
    [pp],
  );

  return (
    <div className="space-y-6 print:space-y-4">
      {/* Identity and key figures */}
      <section className="rounded-xl border border-stone-200 bg-white p-5 shadow-xs print:rounded-none print:border-0 print:p-0 print:shadow-none">
        <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">{t('passport.title')}</p>
        <h2 className="mt-1 text-2xl font-semibold tracking-tight text-stone-900">{pp.parcel.name}</h2>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 text-sm sm:grid-cols-4">
          <Fact label={t('passport.organization')} value={pp.organization.name} />
          <Fact label={t('passport.farm')} value={pp.parcel.farmName} />
          <Fact label={t('passport.code')} value={pp.parcel.code || '–'} />
          <Fact label={t('passport.registered')} value={formatDate(pp.parcel.createdAt)} />
          <Fact label={t('parcel.area')} value={<span className="tabular-nums">{area(pp.parcel.areaM2)}</span>} />
          <Fact label={t('parcel.perimeter')} value={formatLength(pp.parcel.perimeterM, locale)} />
          {pp.crops && <Fact label={t('passport.cultivatedNow')} value={<span className="tabular-nums">{area(pp.crops.cultivatedNowM2)}</span>} />}
          {pp.trees && <Fact label={t('passport.trees')} value={<span className="tabular-nums">{nf.format(pp.trees.total)}</span>} />}
        </dl>
      </section>

      {pp.location && fc && (
        <Section title={t('passport.section.location')}>
          <div className="-m-5 overflow-hidden rounded-b-xl print:hidden">
            <ParcelMap
              className="h-[24rem] w-full"
              parcels={fc}
              mode="view"
              points={pp.treePositions ?? null}
              onPointSelect={onTreeSelect}
              fit={{ bbox: pp.location.bbox, key: pp.parcel.id }}
            />
          </div>
          <div className="hidden print:block">
            <BoundarySketch geometry={pp.location.geometry} points={pp.treePositions?.features} />
          </div>
          {pp.treePositions?.truncated && <p className="mt-6 text-xs text-stone-500 print:mt-2">{t('passport.positionsTruncated')}</p>}
        </Section>
      )}

      {pp.cadastre && (
        <Section title={t('passport.section.cadastre')}>
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <Fact label={t('passport.boundaryVersion', { v: String(pp.cadastre.boundary.version), n: String(pp.cadastre.boundary.versionCount) })} value={formatDate(pp.cadastre.boundary.updatedAt)} />
            <Fact
              label={t('passport.source')}
              value={
                <>
                  {t(`parcel.source.${pp.cadastre.boundary.source}` as MessageKey)}
                  {pp.cadastre.boundary.accuracyM !== null && (
                    <span className="font-normal text-stone-500"> · {t('passport.accuracy', { m: String(pp.cadastre.boundary.accuracyM) })}</span>
                  )}
                </>
              }
            />
            <Fact
              label={t('passport.verificationLabel')}
              value={
                <Badge tone={pp.cadastre.boundary.verificationStatus === 'unverified' ? 'amber' : 'green'}>
                  {t(`passport.verification.${pp.cadastre.boundary.verificationStatus}` as MessageKey)}
                </Badge>
              }
            />
          </dl>
          <div className="mt-5 border-t border-stone-100 pt-4">
            <p className="text-xs text-stone-500">{t('parcel.cadastre')}</p>
            {pp.cadastre.references.length === 0 ? (
              <p className="mt-1 text-sm text-stone-600">{t('passport.noCadastre')}</p>
            ) : (
              <ul className="mt-2 space-y-2 text-sm">
                {pp.cadastre.references.map((r) => (
                  <li key={r.nationalRef} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-mono font-medium">{r.nationalRef}</span>
                    {r.municipality && <span className="text-stone-600">{r.municipality}</span>}
                    {r.verificationStatus !== 'verified_official' && <Badge tone="amber">{t('passport.kaekUnverified')}</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Section>
      )}

      {pp.crops && (
        <Section title={t('passport.section.crops')}>
          {pp.crops.current.length === 0 && pp.crops.history.length === 0 ? (
            <p className="text-sm text-stone-600">{t('passport.noCrops')}</p>
          ) : (
            <div className="space-y-5">
              {pp.crops.current.length > 0 && <CropList title={t('crops.current')} crops={pp.crops.current} species={species} area={area} />}
              {pp.crops.history.length > 0 && <CropList title={t('crops.history')} crops={pp.crops.history} species={species} area={area} />}
            </div>
          )}
        </Section>
      )}

      {pp.trees && (
        <Section title={t('passport.section.trees')}>
          {pp.trees.total === 0 ? (
            <p className="text-sm text-stone-600">{t('passport.noTrees')}</p>
          ) : (
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <p className="text-xs text-stone-500">{t('passport.health')}</p>
                <div className="mt-2 flex h-3 overflow-hidden rounded-full bg-stone-100 print:border print:border-stone-300">
                  {HEALTH_ORDER.filter((h) => pp.trees!.health[h] > 0).map((h) => (
                    <div key={h} style={{ width: `${(pp.trees!.health[h] / pp.trees!.total) * 100}%`, background: HEALTH_COLORS[h] }} />
                  ))}
                </div>
                <ul className="mt-3 space-y-1 text-sm">
                  {HEALTH_ORDER.filter((h) => pp.trees!.health[h] > 0).map((h) => (
                    <li key={h} className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-2">
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: HEALTH_COLORS[h] }} />
                        {t(`plants.health.${h}` as MessageKey)}
                      </span>
                      <span className="tabular-nums text-stone-700">{nf.format(pp.trees!.health[h])}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-stone-500">
                  {t('passport.lastCheck')}: {pp.trees.lastHealthCheck ? formatDate(pp.trees.lastHealthCheck) : '–'}
                </p>
              </div>
              <div className="space-y-4 text-sm">
                <div>
                  <p className="text-xs text-stone-500">{t('passport.varieties')}</p>
                  <ul className="mt-2 space-y-1">
                    {pp.trees.varieties.map((v, i) => (
                      <li key={i} className="flex justify-between gap-3">
                        <span>{species(v)}</span>
                        <span className="tabular-nums text-stone-700">{nf.format(v.count)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="text-xs text-stone-500">{t('passport.plantingDates')}</p>
                  <p className="mt-1">
                    {pp.trees.plantingDates.first && pp.trees.plantingDates.last
                      ? t('passport.plantingRange', {
                          first: formatDate(pp.trees.plantingDates.first),
                          last: formatDate(pp.trees.plantingDates.last),
                          n: nf.format(pp.trees.plantingDates.recorded),
                        })
                      : t('passport.noPlantingDates')}
                  </p>
                </div>
                {pp.trees.removed > 0 && <p className="text-xs text-stone-500">{t('passport.treesRemoved', { n: nf.format(pp.trees.removed) })}</p>}
              </div>
            </div>
          )}
        </Section>
      )}

      {pp.activities && (
        <Section title={t('passport.section.activities')} aside={<span className="text-xs text-stone-500">{t('passport.activitiesTotal', { n: nf.format(pp.activities.total) })}</span>}>
          {pp.activities.total === 0 ? (
            <p className="text-sm text-stone-600">{t('passport.noActivities')}</p>
          ) : (
            <div className="space-y-5">
              {pp.activities.phiActive.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <p className="font-medium">{t('passport.phiActive')}</p>
                  <ul className="mt-1 space-y-0.5">
                    {pp.activities.phiActive.map((x, i) => (
                      <li key={i}>
                        {t('passport.phiActiveItem', { product: x.productName, applied: formatDate(x.appliedOn), until: formatDate(x.until) })}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {pp.activities.byType.map((x) => (
                  <span key={x.type} className="inline-flex items-center gap-1.5 rounded-full bg-stone-100 px-2.5 py-1 text-xs text-stone-700">
                    <span className="h-2 w-2 rounded-full" style={{ background: ACTIVITY_COLORS[x.type] }} />
                    {t(`activity.type.${x.type}` as MessageKey)} · {x.count}
                  </span>
                ))}
              </div>
              <ul className="divide-y divide-stone-100">
                {pp.activities.recent.map((a) => {
                  const title = a.type === 'other' && a.customType ? a.customType : t(`activity.type.${a.type}` as MessageKey);
                  return (
                    <li key={a.id} className="flex gap-3 py-2.5 text-sm break-inside-avoid">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: ACTIVITY_COLORS[a.type] }} />
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap justify-between gap-x-3">
                          {activityHref ? (
                            <Link href={activityHref(a.id)} className="font-medium text-brand-800 hover:underline">
                              {title}
                            </Link>
                          ) : (
                            <span className="font-medium text-stone-900">{title}</span>
                          )}
                          <span className="text-xs text-stone-500">{formatDate(a.startedAt)}</span>
                        </p>
                        <p className="text-xs text-stone-600">
                          {a.target === 'trees' ? treesLabel(a.plantCount, t, (n) => nf.format(n)) : area(a.areaM2)}
                          {a.products.map((l) => ` · ${l.productName} ${formatNumber(l.quantity, locale)} ${t(`unit.${l.unit}` as MessageKey)}${l.authorizationNumber ? ` (${t('activity.authNo', { n: l.authorizationNumber })})` : ''}`).join('')}
                          {a.harvest && ` · ${formatNumber(a.harvest.quantity, locale)} ${t(`unit.${a.harvest.unit}` as MessageKey)}`}
                          {a.photoCount > 0 && ` · 📷 ${a.photoCount}`}
                        </p>
                        {a.notes && <p className="text-xs text-stone-500">{a.notes}</p>}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {photoPath && pp.activities.photos.length > 0 && (
                <div>
                  <p className="text-xs text-stone-500">{t('passport.photos')}</p>
                  <ul className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                    {pp.activities.photos.map((ph) => (
                      <li key={ph.id} className="break-inside-avoid">
                        <AuthImage path={photoPath(ph.id)} alt={ph.caption ?? ph.fileName} className="aspect-square w-full rounded-lg object-cover" />
                        <p className="mt-0.5 truncate text-[11px] text-stone-500">
                          {formatDate(ph.takenOn)} · {t(`activity.type.${ph.activityType}` as MessageKey)}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </Section>
      )}

      {pp.production && (
        <Section title={t('passport.section.production')}>
          {pp.production.byYear.length === 0 ? (
            <p className="text-sm text-stone-600">{t('passport.noProduction')}</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-stone-500">
                <tr>
                  <th className="py-1.5 font-medium">{t('passport.year')}</th>
                  <th className="py-1.5 font-medium">{t('activity.crop')}</th>
                  <th className="py-1.5 text-right font-medium">{t('passport.quantity')}</th>
                  <th className="py-1.5 text-right font-medium">{t('passport.perTree')}</th>
                  <th className="py-1.5 text-right font-medium">{t('passport.harvests')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {pp.production.byYear.map((y, i) => (
                  <tr key={i}>
                    <td className="py-2 tabular-nums">{y.year}</td>
                    <td className="py-2">{y.speciesEl ? species(y) : '–'}</td>
                    <td className="py-2 text-right font-medium tabular-nums">
                      {formatNumber(y.quantity, locale)} {t(`unit.${y.unit}` as MessageKey)}
                    </td>
                    <td className="py-2 text-right tabular-nums">{y.perTree !== null ? `${formatNumber(y.perTree, locale)} kg` : '–'}</td>
                    <td className="py-2 text-right tabular-nums">{y.harvests}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}

      {pp.costs && (
        <Section title={t('passport.section.costs')}>
          {pp.costs.byYear.length === 0 ? (
            <p className="text-sm text-stone-600">{t('passport.noCosts')}</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-stone-500">
                <tr>
                  <th className="py-1.5 font-medium">{t('passport.year')}</th>
                  <th className="py-1.5 text-right font-medium">{t('passport.work')}</th>
                  <th className="py-1.5 text-right font-medium">{t('passport.productsCost')}</th>
                  <th className="py-1.5 text-right font-medium">{t('passport.total')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {pp.costs.byYear.map((y) => (
                  <tr key={`${y.year}-${y.currency}`}>
                    <td className="py-2 align-top tabular-nums">{y.year}</td>
                    <td className="py-2 text-right align-top tabular-nums">{formatMoney(y.workMinor, locale, y.currency)}</td>
                    <td className="py-2 text-right align-top tabular-nums">{formatMoney(y.productsMinor, locale, y.currency)}</td>
                    <td className="py-2 text-right align-top">
                      <p className="font-medium tabular-nums">{formatMoney(y.totalMinor, locale, y.currency)}</p>
                      <p className="text-xs text-stone-500">
                        {y.byType.map((b) => `${t(`activity.type.${b.type}` as MessageKey)} ${formatMoney(b.totalMinor, locale, y.currency)}`).join(' · ')}
                      </p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}

      {pp.documents && (
        <Section title={t('passport.section.documents')}>
          {pp.documents.length === 0 ? (
            <p className="text-sm text-stone-500">{t('passport.documentsEmpty')}</p>
          ) : (
            <ul className="divide-y divide-stone-200 text-sm">
              {pp.documents.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    <span className="font-medium text-stone-900">{d.title}</span>
                    <span className="ml-2 text-xs text-stone-500">
                      {t(`doc.cat.${d.category}` as MessageKey)} · {d.fileName} · {t('documents.version', { n: String(d.version) })}
                    </span>
                  </span>
                  {d.sensitive && <Badge tone="amber">{t('documents.sensitive')}</Badge>}
                  {documentPath && (
                    <button type="button" className="text-brand-700 underline print:hidden" onClick={() => void download(documentPath(d.id))}>
                      {t('documents.download')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {pp.notes !== undefined && pp.notes && (
        <Section title={t('passport.section.notes')}>
          <p className="whitespace-pre-line text-sm text-stone-700">{pp.notes}</p>
        </Section>
      )}

      {pp.timeline && (
        <Section title={t('passport.section.timeline')}>
          <Timeline items={pp.timeline.items} area={area} species={species} />
          {pp.timeline.truncated && <p className="mt-4 text-xs text-stone-500">{t('passport.timelineTruncated')}</p>}
        </Section>
      )}

      {showComingNext && <p className="text-sm text-stone-500 print:hidden">{t('passport.comingNext')}</p>}

      <footer className="border-t border-stone-200 pt-4 text-xs text-stone-500">
        <p>{t('passport.generated', {
            date: new Intl.DateTimeFormat(locale === 'el' ? 'el-GR' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(pp.generatedAt)),
          })} · AgroOS</p>
        <p className="mt-1">{t('passport.disclaimer')}</p>
      </footer>
    </div>
  );
}

function CropList({
  title,
  crops,
  species,
  area,
}: {
  title: string;
  crops: PassportCrop[];
  species(x: PassportCrop): string;
  area(m2: number): string;
}) {
  const { t, formatDate } = useI18n();
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{title}</p>
      <ul className="mt-2 divide-y divide-stone-100">
        {crops.map((c) => (
          <li key={c.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-stone-900">{species(c)}</p>
              <p className="text-xs text-stone-500">
                {c.endDate ? `${formatDate(c.startDate)} – ${formatDate(c.endDate)}` : `${formatDate(c.startDate)} –`}
                {' · '}
                {t(`crops.model.${c.cultivationModel}` as MessageKey)}
                {' · '}
                {t(`crops.irrigation.${c.irrigationMethod}` as MessageKey)}
                {c.rowSpacingM && c.plantSpacingM ? ` · ${c.rowSpacingM} × ${c.plantSpacingM} m` : ''}
              </p>
              {c.endReason && <p className="text-xs italic text-stone-500">{c.endReason}</p>}
              {c.notes && <p className="text-xs text-stone-600">{c.notes}</p>}
            </div>
            <span className="tabular-nums font-medium">{area(c.cultivatedAreaM2)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Timeline({
  items,
  area,
  species,
}: {
  items: PassportTimelineItem[];
  area(m2: number): string;
  species(x: { speciesEl: string | null; speciesEn: string | null; varietyName: string | null }): string;
}) {
  const { t, locale, formatDate } = useI18n();
  const nf = new Intl.NumberFormat(locale === 'el' ? 'el-GR' : 'en-GB');
  const text = (i: PassportTimelineItem): string => {
    const d = i.data;
    const key = `passport.timeline.${i.type}` as MessageKey;
    switch (i.type) {
      case 'parcel_created':
        return t(key, { name: d.name });
      case 'boundary_created':
      case 'boundary_changed':
        return t(key, { version: String(d.version), area: area(d.areaM2), source: t(`parcel.source.${d.source}` as MessageKey) });
      case 'cadastre_linked':
      case 'cadastre_ended':
        return t(key, { ref: d.nationalRef });
      case 'crop_started':
        return t(key, { crop: species(d as any), area: area(d.areaM2) });
      case 'crop_ended':
        return t(key, { crop: species(d as any) });
      case 'activity': {
        const title = d.activityType === 'other' && d.customType ? d.customType : t(`activity.type.${d.activityType}` as MessageKey);
        const extra = [
          ...(d.products as string[]),
          ...(d.harvest ? [`${nf.format(d.harvest.quantity)} ${t(`unit.${d.harvest.unit}` as MessageKey)}`] : []),
        ];
        return extra.length ? `${title}: ${extra.join(', ')}` : title;
      }
      default:
        return t((d.count === 1 ? `${key}_one` : key) as MessageKey, { n: nf.format(d.count ?? 0) });
    }
  };
  const dot = (i: PassportTimelineItem) => {
    if (i.type === 'activity') return '';
    if (i.type.startsWith('crop_')) return 'bg-brand-600';
    if (i.type.startsWith('trees_')) return 'bg-emerald-500';
    if (i.type.startsWith('boundary') || i.type.startsWith('cadastre')) return 'bg-amber-500';
    return 'bg-stone-400';
  };
  return (
    <ol className="relative ml-1.5 space-y-4 border-l border-stone-200 pl-5">
      {items.map((i, n) => (
        <li key={n} className="relative break-inside-avoid">
          <span
            className={`absolute -left-[1.6rem] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white ${dot(i)}`}
            style={i.type === 'activity' ? { background: ACTIVITY_COLORS[i.data.activityType as keyof typeof ACTIVITY_COLORS] } : undefined}
          />
          <p className="text-xs text-stone-500">{formatDate(i.day)}</p>
          <p className="text-sm text-stone-900">{text(i)}</p>
          {i.type === 'trees_health_check' && i.data.health && (
            <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-stone-600">
              {HEALTH_ORDER.filter((h) => i.data.health[h]).map((h) => (
                <span key={h} className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full" style={{ background: HEALTH_COLORS[h] }} />
                  {t(`plants.health.${h}` as MessageKey)} {nf.format(i.data.health[h])}
                </span>
              ))}
            </p>
          )}
          {i.type === 'crop_ended' && i.data.reason && <p className="text-xs italic text-stone-500">{i.data.reason}</p>}
        </li>
      ))}
    </ol>
  );
}
