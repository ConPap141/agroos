'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert, Button, Input, PageLoading, Select } from '@/components/ui';
import { api, ApiError, Organization } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';

export default function OnboardingPage() {
  const ready = useRequireAuth();
  const { t, locale } = useI18n();
  const router = useRouter();
  const [name, setName] = useState('');
  const [taxId, setTaxId] = useState('');
  const [defaultLocale, setDefaultLocale] = useState<'el' | 'en'>(locale);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hasShared, setHasShared] = useState(false);

  useEffect(() => {
    if (!ready) return;
    api<unknown[]>('/shared')
      .then((s) => setHasShared(s.length > 0))
      .catch(() => undefined);
  }, [ready]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const org = await api<Organization>('/organizations', {
        method: 'POST',
        body: { name: name.trim(), ...(taxId.trim() ? { taxId: taxId.trim() } : {}), defaultLocale },
      });
      router.replace(`/o/${org.id}`);
    } catch (err) {
      setBusy(false);
      setError(err instanceof ApiError && err.status === 400 ? err.message : t('common.error'));
    }
  }

  if (!ready) return <PageLoading />;

  return (
    <AuthShell title={t('onboarding.title')} subtitle={t('onboarding.body')}>
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <Input label={t('org.name')} required minLength={2} maxLength={200} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        <Input label={t('org.taxId')} maxLength={50} value={taxId} onChange={(e) => setTaxId(e.target.value)} />
        <Select label={t('org.locale')} value={defaultLocale} onChange={(e) => setDefaultLocale(e.target.value as 'el' | 'en')}>
          <option value="el">Ελληνικά</option>
          <option value="en">English</option>
        </Select>
        <Button type="submit" className="w-full" loading={busy} disabled={name.trim().length < 2}>
          {t('org.create')}
        </Button>
        <p className="text-xs text-stone-500">{t('onboarding.invited')}</p>
        {hasShared && (
          <p className="text-sm">
            {t('onboarding.shared')}{' '}
            <Link href="/shared" className="font-medium text-brand-800 hover:underline">
              {t('shared.title')}
            </Link>
          </p>
        )}
      </form>
    </AuthShell>
  );
}
