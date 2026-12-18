'use client';

import { FormEvent, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, Card, Input, Select } from '@/components/ui';
import { api, ApiError, Entitlements } from '@/lib/api';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

export default function SettingsPage() {
  const { org, can, reload } = useOrg();
  const { t } = useI18n();
  const editable = can('org:manage');

  const [name, setName] = useState(org.name);
  const [taxId, setTaxId] = useState(org.taxId ?? '');
  const [currency, setCurrency] = useState(org.defaultCurrency);
  const [defaultLocale, setDefaultLocale] = useState(org.defaultLocale);
  const [ent, setEnt] = useState<Entitlements | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Entitlements>(`/organizations/${org.id}/entitlements`).then(setEnt).catch(() => undefined);
  }, [org.id]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api(`/organizations/${org.id}`, {
        method: 'PATCH',
        body: { name: name.trim(), taxId: taxId.trim() || null, defaultCurrency: currency, defaultLocale },
      });
      await reload();
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title={t('settings.title')} />
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <Card>
          <form onSubmit={onSubmit} className="space-y-4">
            {!editable && <Alert tone="info">{t('settings.readonly')}</Alert>}
            {error && <Alert>{error}</Alert>}
            {saved && <Alert tone="success">{t('common.saved')}</Alert>}
            <fieldset disabled={!editable} className="space-y-4">
              <Input label={t('org.name')} required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />
              <Input label={t('org.taxId')} value={taxId} onChange={(e) => setTaxId(e.target.value)} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Select label={t('org.currency')} value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  <option value="EUR">EUR (€)</option>
                  <option value="USD">USD ($)</option>
                  <option value="GBP">GBP (£)</option>
                </Select>
                <Select label={t('org.locale')} value={defaultLocale} onChange={(e) => setDefaultLocale(e.target.value as 'el' | 'en')}>
                  <option value="el">Ελληνικά</option>
                  <option value="en">English</option>
                </Select>
              </div>
            </fieldset>
            {editable && (
              <Button type="submit" loading={busy}>
                {t('common.save')}
              </Button>
            )}
          </form>
        </Card>
        <Card title={t('settings.plan')} className="self-start">
          {ent ? (
            <div className="space-y-4">
              <Badge tone="green">{ent.plan[0].toUpperCase() + ent.plan.slice(1)}</Badge>
              <dl className="space-y-2 text-sm">
                {(['max_members', 'max_farms', 'max_parcels'] as const).map((k) => (
                  <div key={k} className="flex justify-between">
                    <dt className="text-stone-500">{t(`settings.${k}` as MessageKey)}</dt>
                    <dd className="font-medium">{ent.limits[k] ?? t('settings.unlimited')}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : (
            <p className="text-sm text-stone-500">{t('common.loading')}</p>
          )}
        </Card>
      </div>
    </>
  );
}
