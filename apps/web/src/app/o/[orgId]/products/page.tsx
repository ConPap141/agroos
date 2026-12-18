'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, ButtonLink, Card, Input, PageLoading, Select } from '@/components/ui';
import { api, Product } from '@/lib/api';
import { PRODUCT_KINDS, QUANTITY_UNITS } from '@/lib/activities';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

interface FormState {
  name: string;
  kind: Product['kind'];
  defaultUnit: string;
  activeIngredient: string;
  authorizationNumber: string;
  manufacturer: string;
  phiDays: string;
  reentryHours: string;
}
const EMPTY: FormState = { name: '', kind: 'crop_protection', defaultUnit: 'kg', activeIngredient: '', authorizationNumber: '', manufacturer: '', phiDays: '', reentryHours: '' };

function fromProduct(p: Product): FormState {
  return {
    name: p.name,
    kind: p.kind,
    defaultUnit: p.defaultUnit,
    activeIngredient: p.activeIngredient ?? '',
    authorizationNumber: p.authorizationNumber ?? '',
    manufacturer: p.manufacturer ?? '',
    phiDays: p.phiDays?.toString() ?? '',
    reentryHours: p.reentryHours?.toString() ?? '',
  };
}

function ProductFields({ f, set, editing }: { f: FormState; set(p: Partial<FormState>): void; editing: boolean }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Input label={t('products.name')} required maxLength={200} value={f.name} onChange={(e) => set({ name: e.target.value })} />
      <Select label={t('products.kind')} value={f.kind} disabled={editing} onChange={(e) => set({ kind: e.target.value as Product['kind'] })}>
        {PRODUCT_KINDS.map((k) => (
          <option key={k} value={k}>
            {t(`product.kind.${k}` as MessageKey)}
          </option>
        ))}
      </Select>
      <Select label={t('products.defaultUnit')} value={f.defaultUnit} onChange={(e) => set({ defaultUnit: e.target.value })}>
        {QUANTITY_UNITS.map((u) => (
          <option key={u} value={u}>
            {t(`unit.${u}` as MessageKey)}
          </option>
        ))}
      </Select>
      <Input label={t('products.activeIngredient')} maxLength={300} value={f.activeIngredient} onChange={(e) => set({ activeIngredient: e.target.value })} />
      <Input label={t('products.manufacturer')} maxLength={200} value={f.manufacturer} onChange={(e) => set({ manufacturer: e.target.value })} />
      {f.kind === 'crop_protection' && (
        <>
          <Input label={t('products.authorizationNumber')} hint={t('products.authorizationHelp')} maxLength={100} value={f.authorizationNumber} onChange={(e) => set({ authorizationNumber: e.target.value })} />
          <Input label={t('products.phi')} type="number" min={0} max={365} value={f.phiDays} onChange={(e) => set({ phiDays: e.target.value })} />
          <Input label={t('products.reentry')} type="number" min={0} max={720} value={f.reentryHours} onChange={(e) => set({ reentryHours: e.target.value })} />
        </>
      )}
    </div>
  );
}

export default function ProductsPage() {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}/products`;
  const canWrite = can('activity:write');
  const [items, setItems] = useState<Product[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<Product[]>(`${base}?includeArchived=${archived}`)
      .then(setItems)
      .catch((e) => setNotice({ tone: 'error', text: errorText(e) }));
  }, [base, archived, errorText]);
  useEffect(load, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setNotice(null);
    const int = (v: string) => (v.trim() === '' ? null : Number(v));
    const str = (v: string) => (v.trim() === '' ? null : v.trim());
    try {
      if (editing) {
        await api(`${base}/${editing}`, {
          method: 'PATCH',
          body: {
            name: form.name.trim(),
            defaultUnit: form.defaultUnit,
            activeIngredient: str(form.activeIngredient),
            manufacturer: str(form.manufacturer),
            authorizationNumber: str(form.authorizationNumber),
            phiDays: int(form.phiDays),
            reentryHours: int(form.reentryHours),
          },
        });
      } else {
        const body: Record<string, unknown> = { name: form.name.trim(), kind: form.kind, defaultUnit: form.defaultUnit };
        if (str(form.activeIngredient)) body.activeIngredient = str(form.activeIngredient);
        if (str(form.manufacturer)) body.manufacturer = str(form.manufacturer);
        if (form.kind === 'crop_protection') {
          if (str(form.authorizationNumber)) body.authorizationNumber = str(form.authorizationNumber);
          if (int(form.phiDays) !== null) body.phiDays = int(form.phiDays);
          if (int(form.reentryHours) !== null) body.reentryHours = int(form.reentryHours);
        }
        await api(base, { method: 'POST', body });
      }
      setForm(null);
      setEditing(null);
      setNotice({ tone: 'success', text: t('common.saved') });
      load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(p: Product, status: 'active' | 'archived') {
    try {
      await api(`${base}/${p.id}`, { method: 'PATCH', body: { status } });
      load();
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    }
  }

  return (
    <>
      <PageHeader
        title={t('products.title')}
        actions={
          <div className="flex flex-wrap gap-2">
            {canWrite && !form && (
              <Button onClick={() => (setForm(EMPTY), setEditing(null))}>{t('products.new')}</Button>
            )}
            <ButtonLink href={`/o/${org.id}/activities`} variant="secondary">
              {t('nav.activities')}
            </ButtonLink>
          </div>
        }
      />
      <div className="space-y-6">
        <p className="-mt-4 max-w-3xl text-sm text-stone-600">{t('products.help')}</p>
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
        {form && (
          <Card title={editing ? t('products.edit') : t('products.new')}>
            <form onSubmit={save} className="space-y-4">
              <ProductFields f={form} set={(p) => setForm({ ...form, ...p })} editing={!!editing} />
              <div className="flex gap-2">
                <Button type="submit" loading={busy} disabled={!form.name.trim()}>
                  {t('common.save')}
                </Button>
                <Button type="button" variant="secondary" onClick={() => (setForm(null), setEditing(null))}>
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          </Card>
        )}
        <label className="flex items-center gap-2 text-sm text-stone-600">
          <input type="checkbox" className="accent-brand-700" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          {t('products.showArchived')}
        </label>
        {!items ? (
          <PageLoading />
        ) : items.length === 0 ? (
          <p className="text-sm text-stone-500">{t('products.none')}</p>
        ) : (
          <Card className="overflow-hidden">
            <ul className="-m-5 divide-y divide-stone-100">
              {items.map((p) => (
                <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <p className="font-medium text-stone-900">
                      {p.name} {p.status === 'archived' && <Badge>{t('products.archived')}</Badge>}
                    </p>
                    <p className="text-xs text-stone-500">
                      {t(`product.kind.${p.kind}` as MessageKey)}
                      {p.activeIngredient && ` · ${p.activeIngredient}`}
                      {p.kind === 'crop_protection' && ` · ${p.authorizationNumber ? t('activity.authNo', { n: p.authorizationNumber }) : t('activity.noAuth')}`}
                      {p.phiDays !== null && ` · ${t('activity.phiShort', { n: String(p.phiDays) })}`}
                    </p>
                    <p className="text-xs text-stone-500">{t('products.used', { n: String(p.usedCount ?? 0) })}</p>
                  </div>
                  {canWrite && (
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={() => (setForm(fromProduct(p)), setEditing(p.id), window.scrollTo({ top: 0, behavior: 'smooth' }))}>
                        {t('products.edit')}
                      </Button>
                      <Button variant="ghost" onClick={() => setStatus(p, p.status === 'active' ? 'archived' : 'active')}>
                        {p.status === 'active' ? t('products.archive') : t('products.restore')}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
