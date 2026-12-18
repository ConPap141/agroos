'use client';

import type { AreaUnit } from '@agroos/shared/units';
import { use, useEffect, useState } from 'react';
import { PassportView } from '@/components/passport/PassportView';
import { SharedShell } from '@/components/passport/SharedShell';
import { Alert, Badge, Button, ButtonLink, PageLoading } from '@/components/ui';
import { api, ApiError, download, Me, Passport } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';

/** A passport opened by the person it was shared with: view only, shared sections only. */
export default function SharedPassportPage({ params }: { params: Promise<{ shareId: string }> }) {
  const { shareId } = use(params);
  const ready = useRequireAuth();
  const { t, formatDate, locale } = useI18n();
  const errorText = useErrorText();
  const [me, setMe] = useState<Me | null>(null);
  const [passport, setPassport] = useState<Passport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    (async () => {
      const profile = await api<Me>('/me');
      setMe(profile);
      try {
        setPassport(await api<Passport>(`/shared/${shareId}/passport`));
      } catch (e) {
        setError(e instanceof ApiError && (e.status === 404 || e.status === 400) ? t('shared.notFound', { email: profile.email }) : errorText(e));
      }
    })().catch((e) => setError(errorText(e)));
  }, [ready, shareId, t, errorText]);

  if (!ready) return <PageLoading />;
  return (
    <SharedShell>
      {error && (
        <div className="space-y-4">
          <Alert>{error}</Alert>
          <ButtonLink href="/shared" variant="secondary">
            {t('shared.all')}
          </ButtonLink>
        </div>
      )}
      {!error && (!passport || !me) && <PageLoading />}
      {passport && me && passport.share && (
        <div className="space-y-6">
          <div className="rounded-xl border border-brand-200 bg-brand-50/60 p-5 print:hidden">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1 text-sm">
                <p className="font-medium text-stone-900">{t('passport.sharedBy', { name: passport.share.sharedBy, org: passport.organization.name })}</p>
                <p className="text-stone-600">
                  {passport.share.expiresAt ? t('passport.sharedUntil', { date: formatDate(passport.share.expiresAt) }) : t('passport.sharedNoEnd')}
                </p>
                {passport.share.message && <p className="mt-2 whitespace-pre-line italic text-stone-700">«{passport.share.message}»</p>}
              </div>
              <div className="flex flex-col items-end gap-2">
                <Badge>{t('passport.readOnly')}</Badge>
                <Button variant="secondary" onClick={() => download(`/shared/${shareId}/passport.pdf?lang=${locale}`).catch((e) => setError(errorText(e)))}>
                  {t('passport.pdf')}
                </Button>
                <Button variant="secondary" onClick={() => window.print()} title={t('passport.printHelp')}>
                  {t('passport.print')}
                </Button>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs text-stone-600">
              {t('passport.included')}:
              {passport.sections.map((x) => (
                <Badge key={x}>{t(`passport.section.${x}` as MessageKey)}</Badge>
              ))}
            </div>
          </div>
          <div className="print-area print-doc">
            <PassportView
              passport={passport}
              areaUnit={(me.areaUnit as AreaUnit) ?? 'stremma'}
              photoPath={(id) => `/shared/${shareId}/attachments/${id}/content`}
              documentPath={(id) => `/shared/${shareId}/documents/${id}/content`}
            />
          </div>
        </div>
      )}
    </SharedShell>
  );
}
