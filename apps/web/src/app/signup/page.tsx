'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, Suspense, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, Button, Input } from '@/components/ui';
import { MIN_PASSWORD, siteUrl, useNext } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { getSupabase } from '@/lib/supabase';

function SignupForm() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const next = useNext();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) return setError(t('password.tooShort'));
    if (password !== confirm) return setError(t('password.mismatch'));
    setBusy(true);
    setError(null);
    const { data, error } = await getSupabase().auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: siteUrl(`/auth/callback?next=${encodeURIComponent(next)}`),
        data: { full_name: fullName.trim(), locale },
      },
    });
    setBusy(false);
    if (error) return setError(error.message || t('common.error'));
    // If the project does not require email confirmation, a session exists already.
    if (data.session) router.replace(next);
    else setSent(true);
  }

  const nextQuery = next !== '/' ? `?next=${encodeURIComponent(next)}` : '';

  return (
    <AuthShell title={t('signup.title')}>
      {sent ? (
        <Alert tone="success">{t('signup.checkEmail')}</Alert>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {error && <Alert>{error}</Alert>}
          <Input label={t('signup.fullName')} autoComplete="name" required value={fullName} onChange={(e) => setFullName(e.target.value)} />
          <Input label={t('common.email')} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input
            label={t('common.password')}
            type="password"
            autoComplete="new-password"
            hint={t('signup.passwordHint')}
            minLength={MIN_PASSWORD}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Input label={t('password.confirm')} type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <Button type="submit" className="w-full" loading={busy} disabled={!email || !password || !fullName}>
            {t('signup.submit')}
          </Button>
          <p className="text-xs text-stone-500">{t('signup.terms')}</p>
        </form>
      )}
      <p className="mt-8 text-center text-sm text-stone-600">
        {t('signup.haveAccount')}{' '}
        <Link href={`/login${nextQuery}`} className="font-medium text-brand-700 hover:underline">
          {t('login.submit')}
        </Link>
      </p>
    </AuthShell>
  );
}

export default function SignupPage() {
  return (
    <Suspense>
      <SignupForm />
    </Suspense>
  );
}
