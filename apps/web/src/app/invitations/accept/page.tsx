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
 *
 * If the visitor still has to sign in or sign up, the token is kept in this
 * browser's storage and taken out of the address bar. The login and sign-up
 * links only carry "/invitations/accept", so the token never lands in a ?next=
 * parameter, in Supabase's redirect URL or in the confirmation email.
 */
const PENDING_KEY = 'agroos.pendingInvitation';
const PENDING_MAX_AGE_MS = 24 * 3600_000;
const ACCEPT_PATH = '/invitations/accept';

function savePending(token: string) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ token, savedAt: Date.now() }));
  } catch {
    // Storage blocked (private mode): the invitation link still works if opened again after signing in.
  }
}

function loadPending(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as { token?: string; savedAt?: number } | null;
    if (saved?.token && typeof saved.savedAt === 'number' && Date.now() - saved.savedAt < PENDING_MAX_AGE_MS) {
      return saved.token;
    }
  } catch {
    // ignore unreadable storage
  }
  clearPending();
  return null;
}

function clearPending() {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // ignore
  }
}

export default function AcceptInvitationPage() {
  const { t, tx } = useI18n();
  const router = useRouter();
  const { session, loading } = useAuth();
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    const match = /token=([A-Za-z0-9_-]{20,200})/.exec(window.location.hash);
    if (match) {
      savePending(match[1]);
      // Drop the token from the address bar and the browser history.
      window.history.replaceState(null, '', ACCEPT_PATH);
      setToken(match[1]);
    } else {
      setToken(loadPending());
    }
  }, []);

  useEffect(() => {
    if (loading || !session || !token || started.current) return;
    started.current = true;
    api<{ organizationId: string }>('/invitations/accept', { method: 'POST', body: { token } })
      .then((r) => {
        clearPending();
        router.replace(`/o/${r.organizationId}`);
      })
      .catch((e) => {
        // Unknown, used, expired or cancelled: the token is finished. Keep it for anything else, such as
        // a wrong account (the visitor can sign out and sign in with the invited email) or a network error.
        if (e instanceof ApiError && [404, 409, 410].includes(e.status)) clearPending();
        setError(e instanceof ApiError ? tx(`invite.${e.code}`, 'common.error') : t('common.error'));
      });
  }, [loading, session, token, router, t, tx]);

  if (token === undefined || loading) return <PageLoading />;

  const next = encodeURIComponent(ACCEPT_PATH);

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
