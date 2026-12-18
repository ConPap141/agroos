'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, Button, ButtonLink, PageLoading } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import { signOut, useAuth } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';

/**
 * The invitation token travels in the URL fragment (#token=...), which browsers
 * never send to servers, so it does not end up in access logs.
 */
export default function AcceptInvitationPage() {
  const { t, tx } = useI18n();
  const router = useRouter();
  const { session, loading } = useAuth();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    const match = /token=([A-Za-z0-9_-]{20,200})/.exec(window.location.hash);
    setToken(match ? match[1] : null);
  }, []);

  useEffect(() => {
    if (loading || !session || !token || started.current) return;
    started.current = true;
    api<{ organizationId: string }>('/invitations/accept', { method: 'POST', body: { token } })
      .then((r) => router.replace(`/o/${r.organizationId}`))
      .catch((e) => setError(e instanceof ApiError ? tx(`invite.${e.code}`, 'common.error') : t('common.error')));
  }, [loading, session, token, router, t, tx]);

  if (token === undefined || loading) return <PageLoading />;

  const here = typeof window !== 'undefined' ? window.location.pathname + window.location.hash : '/';
  const next = encodeURIComponent(here);

  return (
    <AuthShell title={t('invite.title')}>
      {token === null ? (
        <Alert>{t('invite.missing')}</Alert>
      ) : !session ? (
        <div className="space-y-4">
          <Alert tone="info">{t('invite.loginFirst')}</Alert>
          <div className="grid grid-cols-2 gap-3">
            <ButtonLink href={`/login?next=${next}`}>{t('login.submit')}</ButtonLink>
            <ButtonLink href={`/signup?next=${next}`} variant="secondary">
              {t('login.signup')}
            </ButtonLink>
          </div>
        </div>
      ) : error ? (
        <div className="space-y-4">
          <Alert>{error}</Alert>
          <div className="flex gap-3">
            <ButtonLink href="/" variant="secondary">
              {t('common.back')}
            </ButtonLink>
            <Button variant="ghost" onClick={signOut}>
              {t('nav.logout')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-stone-600">{t('invite.accepting')}</p>
      )}
    </AuthShell>
  );
}
