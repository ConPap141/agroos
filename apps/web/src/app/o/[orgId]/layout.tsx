'use client';

import { use } from 'react';
import { AppShell } from '@/components/AppShell';
import { Alert, ButtonLink, PageLoading } from '@/components/ui';
import { useRequireAuth } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';
import { OrgProvider } from '@/lib/org';

function Fallback({ status }: { status: 'loading' | 'not_found' | 'error' }) {
  const { t } = useI18n();
  if (status === 'loading') return <PageLoading />;
  return (
    <div className="mx-auto max-w-md space-y-4 p-12">
      <Alert>{status === 'not_found' ? 'Organization not found / Ο οργανισμός δεν βρέθηκε' : t('common.error')}</Alert>
      <ButtonLink href="/" variant="secondary">
        {t('common.back')}
      </ButtonLink>
    </div>
  );
}

export default function OrgLayout({ children, params }: { children: React.ReactNode; params: Promise<{ orgId: string }> }) {
  const { orgId } = use(params);
  const ready = useRequireAuth();
  if (!ready) return <PageLoading />;
  return (
    <OrgProvider key={orgId} orgId={orgId} fallback={(s) => <Fallback status={s} />}>
      <AppShell>{children}</AppShell>
    </OrgProvider>
  );
}
