'use client';

import { useRouter } from 'next/navigation';
import { use, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { ActivityForm } from '@/components/activities/ActivityForm';
import { Alert, PageLoading } from '@/components/ui';
import { Activity, ActivityDetail, api } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

export default function CorrectActivityPage({ params }: { params: Promise<{ activityId: string }> }) {
  const { activityId } = use(params);
  const { org } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const router = useRouter();
  const [a, setA] = useState<ActivityDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<ActivityDetail>(`/organizations/${org.id}/activities/${activityId}`)
      .then((x) => (x.status === 'recorded' ? setA(x) : setError(t(x.status === 'voided' ? 'err.activity_voided' : 'err.activity_superseded'))))
      .catch((e) => setError(errorText(e)));
  }, [org.id, activityId, errorText, t]);

  if (error) return <Alert>{error}</Alert>;
  if (!a) return <PageLoading />;
  return (
    <>
      <PageHeader title={t('activity.correctTitle')} />
      <ActivityForm
        initial={a}
        onSubmit={async (_pid, body) => {
          const v = await api<Activity>(`/organizations/${org.id}/activities/${a.id}/corrections`, { method: 'POST', body });
          router.push(`/o/${org.id}/activities/${v.id}`);
        }}
      />
    </>
  );
}
