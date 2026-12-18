'use client';

import Link from 'next/link';
import { FormEvent, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, Button, Input } from '@/components/ui';
import { siteUrl } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { getSupabase } from '@/lib/supabase';

export default function ForgotPasswordPage() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    // The result is not shown, so the form never reveals whether an account exists.
    await getSupabase().auth.resetPasswordForEmail(email.trim(), { redirectTo: siteUrl('/reset-password') });
    setBusy(false);
    setSent(true);
  }

  return (
    <AuthShell title={t('forgot.title')} subtitle={t('forgot.body')}>
      {sent ? (
        <Alert tone="success">{t('forgot.sent')}</Alert>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <Input label={t('common.email')} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button type="submit" className="w-full" loading={busy} disabled={!email}>
            {t('forgot.submit')}
          </Button>
        </form>
      )}
      <p className="mt-8 text-center text-sm">
        <Link href="/login" className="font-medium text-brand-700 hover:underline">
          {t('common.back')}
        </Link>
      </p>
    </AuthShell>
  );
}
