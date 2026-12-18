'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, Button, Input } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { siteUrl, useNext } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { getSupabase } from '@/lib/supabase';

function LoginForm() {
  const { t } = useI18n();
  const router = useRouter();
  const next = useNext();
  const { session, loading } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loading && session) router.replace(next);
  }, [loading, session, next, router]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const supabase = getSupabase();
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) {
      setBusy(false);
      setError(error.code === 'email_not_confirmed' ? t('login.unconfirmed') : t('login.invalid'));
      return;
    }
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2') {
      router.replace(`/login/mfa?next=${encodeURIComponent(next)}`);
    } else {
      router.replace(next);
    }
  }

  async function google() {
    setError(null);
    const { error } = await getSupabase().auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: siteUrl(`/auth/callback?next=${encodeURIComponent(next)}`) },
    });
    if (error) setError(t('common.error'));
  }

  const nextQuery = next !== '/' ? `?next=${encodeURIComponent(next)}` : '';

  return (
    <AuthShell title={t('login.title')}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {error && <Alert>{error}</Alert>}
        <Input label={t('common.email')} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Input label={t('common.password')} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <div className="flex justify-end">
          <Link href="/forgot-password" className="text-sm font-medium text-brand-700 hover:underline">
            {t('login.forgot')}
          </Link>
        </div>
        <Button type="submit" className="w-full" loading={busy} disabled={!email || !password}>
          {t('login.submit')}
        </Button>
      </form>
      <div className="my-6 flex items-center gap-3 text-xs uppercase text-stone-400">
        <span className="h-px flex-1 bg-stone-200" />
        {t('common.or')}
        <span className="h-px flex-1 bg-stone-200" />
      </div>
      <Button variant="secondary" className="w-full" onClick={google}>
        <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden>
          <path fill="#4285F4" d="M22.6 12.2c0-.8-.1-1.5-.2-2.2H12v4.2h6a5 5 0 0 1-2.2 3.3v2.7h3.6c2-1.9 3.2-4.7 3.2-8Z" />
          <path fill="#34A853" d="M12 23c3 0 5.5-1 7.4-2.7l-3.6-2.8c-1 .7-2.3 1.1-3.8 1.1-2.9 0-5.4-2-6.3-4.6H2v2.9A11 11 0 0 0 12 23Z" />
          <path fill="#FBBC05" d="M5.7 14c-.2-.7-.4-1.4-.4-2s.1-1.4.4-2V7.1H2a11 11 0 0 0 0 9.8L5.7 14Z" />
          <path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 0 0 2 7.1L5.7 10C6.6 7.4 9.1 5.4 12 5.4Z" />
        </svg>
        {t('login.google')}
      </Button>
      <p className="mt-8 text-center text-sm text-stone-600">
        {t('login.noAccount')}{' '}
        <Link href={`/signup${nextQuery}`} className="font-medium text-brand-700 hover:underline">
          {t('login.signup')}
        </Link>
      </p>
    </AuthShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
