'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, PageLoading } from '@/components/ui';
import { api, Me, Organization } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';
import { getSupabase } from '@/lib/supabase';

const LAST_ORG_KEY = 'agroos.lastOrg';

/** Entry point: signs in, syncs the profile, then opens the right organization. */
export default function Home() {
  const ready = useRequireAuth();
  const router = useRouter();
  const { t, setLocale } = useI18n();
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!ready) return;
    (async () => {
      let me = await api<Me>('/me');
      // Carry the name given at sign-up into the AgroOS profile once.
      const { data } = await getSupabase().auth.getUser();
      const metaName = typeof data.user?.user_metadata?.full_name === 'string' ? data.user.user_metadata.full_name.trim() : '';
      if (!me.fullName && metaName) me = await api<Me>('/me', { method: 'PATCH', body: { fullName: metaName } });
      setLocale(me.locale);

      const orgs = await api<Organization[]>('/organizations');
      if (orgs.length === 0) {
        // People who only receive shared passports (e.g. an agronomist) need no organization.
        const shared = await api<unknown[]>('/shared').catch(() => []);
        return router.replace(shared.length > 0 ? '/shared' : '/onboarding');
      }
      let last: string | null = null;
      try {
        last = localStorage.getItem(LAST_ORG_KEY);
      } catch {
        /* ignore */
      }
      const target = orgs.find((o) => o.id === last) ?? orgs[0];
      router.replace(`/o/${target.id}`);
    })().catch(() => setError(true));
  }, [ready, router, setLocale]);

  if (error)
    return (
      <div className="mx-auto max-w-md p-12">
        <Alert>{t('common.error')}</Alert>
      </div>
    );
  return <PageLoading />;
}
