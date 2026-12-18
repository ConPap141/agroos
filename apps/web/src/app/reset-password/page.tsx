'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, Button, Input, PageLoading } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { MIN_PASSWORD } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { getSupabase } from '@/lib/supabase';

export default function ResetPasswordPage() {
  const { t } = useI18n();
  const router = useRouter();
  const { session, loading } = useAuth();
  const [settled, setSettled] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The recovery link signs the user in; give the code exchange a moment before giving up.
  useEffect(() => {
    if (loading) return;
    if (session) return setSettled(true);
    const timer = setTimeout(() => setSettled(true), 2500);
    return () => clearTimeout(timer);
  }, [loading, session]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) return setError(t('password.tooShort'));
    if (password !== confirm) return setError(t('password.mismatch'));
    setBusy(true);
    setError(null);
    const { error } = await getSupabase().auth.updateUser({ password });
    setBusy(false);
    if (error) return setError(error.message || t('common.error'));
    router.replace('/');
  }

  if (!settled) return <PageLoading />;

  return (
    <AuthShell title={t('reset.title')}>
      {!session ? (
        <>
          <Alert>{t('reset.noSession')}</Alert>
          <p className="mt-6 text-center text-sm">
            <Link href="/forgot-password" className="font-medium text-brand-700 hover:underline">
              {t('forgot.title')}
            </Link>
          </p>
        </>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          {error && <Alert>{error}</Alert>}
          <Input label={t('common.password')} type="password" autoComplete="new-password" hint={t('signup.passwordHint')} value={password} onChange={(e) => setPassword(e.target.value)} />
          <Input label={t('password.confirm')} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <Button type="submit" className="w-full" loading={busy} disabled={!password}>
            {t('reset.submit')}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}
