'use client';

import { useRouter } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, PageLoading } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { useNext } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';

/** Landing page for email confirmation and Google sign-in. The Supabase client exchanges the code itself. */
function Callback() {
  const { t } = useI18n();
  const router = useRouter();
  const next = useNext();
  const { session, loading } = useAuth();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (session) {
      router.replace(next);
      return;
    }
    const timer = setTimeout(() => setFailed(true), 4000);
    return () => clearTimeout(timer);
  }, [loading, session, next, router]);

  if (!failed) return <PageLoading />;
  return (
    <AuthShell title={t('login.title')}>
      <Alert>{t('reset.noSession')}</Alert>
    </AuthShell>
  );
}

export default function CallbackPage() {
  return (
    <Suspense>
      <Callback />
    </Suspense>
  );
}
