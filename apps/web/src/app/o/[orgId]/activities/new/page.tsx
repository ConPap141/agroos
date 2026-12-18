'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { PageHeader } from '@/components/AppShell';
import { ActivityForm } from '@/components/activities/ActivityForm';
import { uploadAll } from '@/components/activities/Attachments';
import { Alert, PageLoading } from '@/components/ui';
import { Activity, api } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

function NewActivity() {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const router = useRouter();
  const parcelId = useSearchParams().get('parcelId');

  if (!can('activity:write')) return <Alert>{t('common.forbidden')}</Alert>;
  return (
    <>
      <PageHeader title={t('activities.new')} />
      <ActivityForm
        parcelId={parcelId}
        queueFiles
        onSubmit={async (pid, body, files) => {
          const a = await api<Activity>(`/organizations/${org.id}/parcels/${pid}/activities`, { method: 'POST', body });
          const failed = files.length ? await uploadAll(org.id, a.id, files, errorText) : [];
          const q = failed.length ? `?uploadFailed=${failed.length}` : '';
          router.push(`/o/${org.id}/activities/${a.id}${q}`);
        }}
      />
    </>
  );
}

export default function NewActivityPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <NewActivity />
    </Suspense>
  );
}
