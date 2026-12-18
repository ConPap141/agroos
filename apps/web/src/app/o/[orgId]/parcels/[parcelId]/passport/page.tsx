'use client';

import { useRouter } from 'next/navigation';
import { use, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { PassportView } from '@/components/passport/PassportView';
import { ShareManager } from '@/components/passport/ShareManager';
import { Alert, Button, ButtonLink, PageLoading } from '@/components/ui';
import { api, download, Passport } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

export default function PassportPage({ params }: { params: Promise<{ parcelId: string }> }) {
  const { parcelId } = use(params);
  const { org, me, can } = useOrg();
  const { t, locale } = useI18n();
  const errorText = useErrorText();
  const router = useRouter();
  const [passport, setPassport] = useState<Passport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Passport>(`/organizations/${org.id}/parcels/${parcelId}/passport`)
      .then(setPassport)
      .catch((e) => setError(errorText(e)));
  }, [org.id, parcelId, errorText]);

  if (error) return <Alert>{error}</Alert>;
  if (!passport) return <PageLoading />;

  return (
    <>
      <div className="print:hidden">
        <PageHeader
          title={t('passport.title')}
          actions={
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => download(`/organizations/${org.id}/parcels/${parcelId}/passport.pdf?lang=${locale}`).catch(() => setError(t('passport.pdfFailed')))}
              >
                {t('passport.pdf')}
              </Button>
              <Button variant="secondary" onClick={() => window.print()} title={t('passport.printHelp')}>
                {t('passport.print')}
              </Button>
              <ButtonLink href={`/o/${org.id}/parcels/${parcelId}`} variant="secondary">
                {t('common.back')}
              </ButtonLink>
            </div>
          }
        />
        <p className="-mt-6 mb-6 text-sm text-stone-500">{t('passport.printHelp')}</p>
      </div>
      <div className="space-y-6">
        <div className="print-area print-doc">
          <PassportView
            passport={passport}
            areaUnit={me.areaUnit}
            showComingNext
            photoPath={(id) => `/organizations/${org.id}/attachments/${id}/content`}
            activityHref={(id) => `/o/${org.id}/activities/${id}`}
            documentPath={(id) => `/organizations/${org.id}/documents/${id}/content`}
            onTreeSelect={can('plant:read') ? (id) => router.push(`/o/${org.id}/plants/${id}`) : undefined}
          />
        </div>
        {can('passport:share') && <ShareManager orgId={org.id} parcelId={parcelId} />}
      </div>
    </>
  );
}
