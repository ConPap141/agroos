'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, Suspense, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, Button, Input } from '@/components/ui';
import { api } from '@/lib/api';
import { signOut } from '@/lib/auth';
import { useNext } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { getSupabase } from '@/lib/supabase';

function MfaForm() {
  const { t } = useI18n();
  const router = useRouter();
  const next = useNext();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const supabase = getSupabase();
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const totp = factors?.totp.find((f) => f.status === 'verified');
    if (!totp) {
      setBusy(false);
      setError(t('common.error'));
      return;
    }
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: totp.id, code: code.trim() });
    if (error) {
      setBusy(false);
      setError(t('mfa.invalid'));
      return;
    }
    // Tell the API to refuse password-only sign-ins for this account from now on (covers
    // authenticators set up before the API enforced it). Repeating it is harmless.
    await api('/me/mfa', { method: 'POST' }).catch(() => undefined);
    router.replace(next);
  }

  return (
    <AuthShell title={t('mfa.title')} subtitle={t('mfa.body')}>
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <Input
          label={t('mfa.code')}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          className="text-center font-mono text-lg tracking-[0.5em]"
        />
        <Button type="submit" className="w-full" loading={busy} disabled={code.length !== 6}>
          {t('mfa.verify')}
        </Button>
        <Button type="button" variant="ghost" className="w-full" onClick={signOut}>
          {t('nav.logout')}
        </Button>
      </form>
    </AuthShell>
  );
}

export default function MfaPage() {
  return (
    <Suspense>
      <MfaForm />
    </Suspense>
  );
}
