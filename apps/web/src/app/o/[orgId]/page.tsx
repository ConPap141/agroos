'use client';

import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, ButtonLink, Card } from '@/components/ui';
import { CropDistribution } from '@/components/crops/CropDistribution';
import { api, CropSummary, Entitlements, Farm, Member } from '@/lib/api';
import { useArea } from '@/lib/format';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <p className="text-sm text-stone-500">{label}</p>
      <p className="mt-1 text-xl font-semibold text-stone-900">{value}</p>
    </Card>
  );
}

export default function DashboardPage() {
  const { org, me, can } = useOrg();
  const { t, locale } = useI18n();
  const [members, setMembers] = useState<number | null>(null);
  const [plan, setPlan] = useState<string | null>(null);
  const [farms, setFarms] = useState<Farm[] | null>(null);
  const [crops, setCrops] = useState<CropSummary | null>(null);
  const [trees, setTrees] = useState<number | null>(null);
  const area = useArea();

  useEffect(() => {
    if (can('members:read')) api<Member[]>(`/organizations/${org.id}/members`).then((m) => setMembers(m.length)).catch(() => undefined);
    api<Entitlements>(`/organizations/${org.id}/entitlements`).then((e) => setPlan(e.plan)).catch(() => undefined);
    if (can('farm:read')) api<Farm[]>(`/organizations/${org.id}/farms`).then(setFarms).catch(() => undefined);
    if (can('plant:read')) api<{ total: number }>(`/organizations/${org.id}/plants?limit=1`).then((r) => setTrees(r.total)).catch(() => undefined);
    if (can('crop:read')) api<CropSummary>(`/organizations/${org.id}/crops/summary`).then(setCrops).catch(() => undefined);
  }, [org.id, can]);

  return (
    <>
      <PageHeader
        title={`${t('dashboard.welcome')}${me.fullName ? `, ${me.fullName.split(' ')[0]}` : ''}`}
        actions={can('parcel:read') ? <ButtonLink href={`/o/${org.id}/map`}>{t('dashboard.openMap')}</ButtonLink> : undefined}
      />
      {farms && (
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <Stat label={t('dashboard.area')} value={area.format(farms.reduce((s, f) => s + f.totalAreaM2, 0))} />
          <Stat label={t('dashboard.parcels')} value={String(farms.reduce((s, f) => s + f.parcelCount, 0))} />
          {trees !== null && <Stat label={t('dashboard.trees')} value={trees.toLocaleString(locale === 'el' ? 'el-GR' : 'en-GB')} />}
        </div>
      )}
      {crops && crops.totalParcelAreaM2 > 0 && (
        <Card title={t('crops.distribution')} className="mb-4">
          <CropDistribution summary={crops} limit={6} />
        </Card>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label={t('dashboard.role')} value={t(`role.${org.myRole}` as MessageKey)} />
        <Stat label={t('dashboard.plan')} value={plan ? plan[0].toUpperCase() + plan.slice(1) : '–'} />
        {members !== null && <Stat label={t('dashboard.members')} value={String(members)} />}
      </div>
      <div className="mt-8">
        <Alert tone="info">{t('dashboard.next')}</Alert>
      </div>
    </>
  );
}
