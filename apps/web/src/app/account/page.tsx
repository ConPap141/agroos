'use client';

import { QRCodeSVG } from 'qrcode.react';
import { FormEvent, Suspense, useCallback, useEffect, useState } from 'react';
import { LanguageToggle } from '@/components/AuthShell';
import { Alert, Badge, Button, ButtonLink, Card, Input, Logo, PageLoading, Select } from '@/components/ui';
import { api, Me } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { MIN_PASSWORD } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { getSupabase } from '@/lib/supabase';
import { safeNext } from '@/lib/config';
import { useSearchParams } from 'next/navigation';

function Profile({ me, onSaved }: { me: Me; onSaved(m: Me): void }) {
  const { t, setLocale } = useI18n();
  const [fullName, setFullName] = useState(me.fullName ?? '');
  const [locale, setLoc] = useState(me.locale);
  const [areaUnit, setAreaUnit] = useState(me.areaUnit);
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'error'>('idle');

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setState('busy');
    try {
      const updated = await api<Me>('/me', { method: 'PATCH', body: { fullName: fullName.trim() || undefined, locale, areaUnit } });
      setLocale(updated.locale);
      onSaved(updated);
      setState('saved');
    } catch {
      setState('error');
    }
  }

  return (
    <Card title={t('account.profile')}>
      <form onSubmit={onSubmit} className="space-y-4">
        {state === 'saved' && <Alert tone="success">{t('common.saved')}</Alert>}
        {state === 'error' && <Alert>{t('common.error')}</Alert>}
        <Input label={t('common.email')} value={me.email} disabled readOnly />
        <Input label={t('signup.fullName')} value={fullName} onChange={(e) => setFullName(e.target.value)} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label={t('common.language')} value={locale} onChange={(e) => setLoc(e.target.value as Me['locale'])}>
            <option value="el">Ελληνικά</option>
            <option value="en">English</option>
          </Select>
          <Select label={t('account.areaUnit')} value={areaUnit} onChange={(e) => setAreaUnit(e.target.value as Me['areaUnit'])}>
            <option value="stremma">{t('unit.stremma')}</option>
            <option value="ha">{t('unit.ha')}</option>
            <option value="m2">{t('unit.m2')}</option>
          </Select>
        </div>
        <Button type="submit" loading={state === 'busy'}>
          {t('common.save')}
        </Button>
      </form>
    </Card>
  );
}

function ChangePassword() {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) return setMsg({ tone: 'error', text: t('password.tooShort') });
    if (password !== confirm) return setMsg({ tone: 'error', text: t('password.mismatch') });
    setBusy(true);
    const { error } = await getSupabase().auth.updateUser({ password });
    setBusy(false);
    if (error) return setMsg({ tone: 'error', text: error.message || t('common.error') });
    setPassword('');
    setConfirm('');
    setMsg({ tone: 'success', text: t('reset.done') });
  }

  return (
    <Card title={t('account.password')}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Input label={t('common.password')} type="password" autoComplete="new-password" hint={t('signup.passwordHint')} value={password} onChange={(e) => setPassword(e.target.value)} />
        <Input label={t('password.confirm')} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <Button type="submit" loading={busy} disabled={!password}>
          {t('reset.submit')}
        </Button>
      </form>
    </Card>
  );
}

function TwoStep() {
  const { t } = useI18n();
  const [factorId, setFactorId] = useState<string | null | undefined>(undefined);
  const [enrolling, setEnrolling] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const { data } = await getSupabase().auth.mfa.listFactors();
    setFactorId(data?.totp.find((f) => f.status === 'verified')?.id ?? null);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function start() {
    setError(null);
    setBusy(true);
    const supabase = getSupabase();
    // Clear abandoned, unverified attempts first.
    const { data: existing } = await supabase.auth.mfa.listFactors();
    for (const f of existing?.all ?? []) if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `AgroOS ${Date.now()}` });
    setBusy(false);
    if (error || !data) return setError(error?.message ?? t('common.error'));
    setEnrolling({ id: data.id, qr: data.totp.uri, secret: data.totp.secret });
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!enrolling) return;
    setBusy(true);
    const { error } = await getSupabase().auth.mfa.challengeAndVerify({ factorId: enrolling.id, code: code.trim() });
    if (error) {
      setBusy(false);
      return setError(t('mfa.invalid'));
    }
    // The session is now two-step: ask the API to refuse password-only sign-ins from now on.
    const saved = await api('/me/mfa', { method: 'POST' }).then(() => true, () => false);
    setBusy(false);
    if (!saved) return setError(t('common.error'));
    setEnrolling(null);
    setCode('');
    setError(null);
    refresh();
  }

  async function disable() {
    if (!factorId) return;
    setBusy(true);
    // First the API stops requiring two-step sign-ins (needs this two-step session), then the
    // authenticator is removed. Otherwise the next sign-in would be locked out of the API.
    const off = await api('/me/mfa', { method: 'DELETE' }).then(() => true, () => false);
    if (!off) {
      setBusy(false);
      return setError(t('common.error'));
    }
    const { error } = await getSupabase().auth.mfa.unenroll({ factorId });
    if (error) await api('/me/mfa', { method: 'POST' }).catch(() => undefined);
    setBusy(false);
    if (error) return setError(error.message || t('common.error'));
    refresh();
  }

  return (
    <Card
      title={t('account.mfa')}
      actions={factorId !== undefined && <Badge tone={factorId ? 'green' : 'neutral'}>{factorId ? 'ON' : 'OFF'}</Badge>}
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {factorId === undefined ? (
          <p className="text-sm text-stone-500">{t('common.loading')}</p>
        ) : enrolling ? (
          <form onSubmit={verify} className="space-y-4">
            <p className="text-sm text-stone-600">{t('account.mfa.scan')}</p>
            <div className="inline-block rounded-lg border border-stone-200 bg-white p-3">
              <QRCodeSVG value={enrolling.qr} size={168} />
            </div>
            <p className="text-xs text-stone-500">
              {t('account.mfa.secret')} <code className="break-all font-mono text-stone-800">{enrolling.secret}</code>
            </p>
            <Input
              label={t('mfa.code')}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              className="font-mono tracking-[0.4em]"
            />
            <div className="flex gap-2">
              <Button type="submit" loading={busy} disabled={code.length !== 6}>
                {t('mfa.verify')}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setEnrolling(null)}>
                {t('common.cancel')}
              </Button>
            </div>
          </form>
        ) : (
          <>
            <p className="text-sm text-stone-600">{factorId ? t('account.mfa.on') : t('account.mfa.off')}</p>
            {factorId ? (
              <Button variant="danger" loading={busy} onClick={disable}>
                {t('account.mfa.disable')}
              </Button>
            ) : (
              <Button loading={busy} onClick={start}>
                {t('account.mfa.enable')}
              </Button>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function Account() {
  const ready = useRequireAuth();
  const { t } = useI18n();
  const back = safeNext(useSearchParams().get('from'), '/');
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (ready) api<Me>('/me').then(setMe).catch(() => setFailed(true));
  }, [ready]);

  if (failed) return <div className="mx-auto max-w-md p-12"><Alert>{t('common.error')}</Alert></div>;
  if (!ready || !me) return <PageLoading />;

  return (
    <div className="min-h-screen">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <Logo />
          <div className="flex items-center gap-3">
            <LanguageToggle />
            <ButtonLink href={back} variant="secondary">
              {t('common.back')}
            </ButtonLink>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">{t('account.title')}</h1>
        <Profile me={me} onSaved={setMe} />
        <ChangePassword />
        <TwoStep />
      </main>
    </div>
  );
}

export default function AccountPage() {
  return (
    <Suspense>
      <Account />
    </Suspense>
  );
}
