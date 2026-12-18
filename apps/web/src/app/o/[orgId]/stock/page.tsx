'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, Card, Input, PageLoading, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { QUANTITY_UNITS } from '@/lib/activities';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

interface Balance { productId: string; name: string; unit: string; balance: number; lowStockThreshold: number | null; low: boolean; negative: boolean; status: string }
interface Product { id: string; name: string; defaultUnit: string; status: string }
interface Movement { id: string; kind: string; quantity: number; unit: string; occurredOn: string; note: string | null; activityType: string | null; parcelName: string | null; createdBy: string | null }

const fmt = (n: number) => new Intl.NumberFormat('el-GR', { maximumFractionDigits: 3 }).format(n);
const MASS = ['g', 'kg', 't'], VOLUME = ['ml', 'l', 'm3'];
const unitsLike = (u: string) => (MASS.includes(u) ? MASS : VOLUME.includes(u) ? VOLUME : [u]);

export default function StockPage() {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}`;
  const [items, setItems] = useState<Balance[] | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<Movement[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ productId: '', kind: 'receipt', quantity: '', unit: 'kg', note: '', cost: '' });
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: Balance[] }>(`${base}/stock`)).items);
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, errorText]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    api<Product[]>(`${base}/products`).then(setProducts).catch(() => undefined);
  }, [base]);

  async function toggle(id: string) {
    if (open === id) return setOpen(null);
    setOpen(id);
    setHistory((await api<{ movements: Movement[] }>(`${base}/products/${id}/stock`)).movements);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const body = {
        kind: form.kind,
        quantity: Number(form.quantity.replace(',', '.')),
        unit: form.unit,
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
        ...(form.kind === 'receipt' && form.cost ? { costMinor: Math.round(Number(form.cost.replace(',', '.')) * 100) } : {}),
      };
      const r = await api<{ changed: boolean }>(`${base}/products/${form.productId}/stock-movements`, { method: 'POST', body });
      setNotice(r.changed ? t('stock.saved') : t('stock.unchanged'));
      setForm((f) => ({ ...f, quantity: '', note: '', cost: '' }));
      await load();
      if (open === form.productId) setHistory((await api<{ movements: Movement[] }>(`${base}/products/${form.productId}/stock`)).movements);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const chosen = products.find((p) => p.id === form.productId);
  return (
    <>
      <PageHeader title={t('stock.title')} />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        {can('activity:write') && (
          <Card title={t('stock.add')}>
            <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Select
                label={t('stock.product')}
                required
                value={form.productId}
                onChange={(e) => {
                  const p = products.find((x) => x.id === e.target.value);
                  setForm((f) => ({ ...f, productId: e.target.value, unit: p?.defaultUnit ?? f.unit }));
                }}
              >
                <option value="">–</option>
                {products.filter((p) => p.status === 'active').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Select label={t('stock.kind')} value={form.kind} onChange={(e) => set('kind', e.target.value)}>
                <option value="receipt">{t('stock.kind.receipt')}</option>
                <option value="count">{t('stock.kind.count')}</option>
              </Select>
              <Input label={t('stock.quantity')} required inputMode="decimal" value={form.quantity} onChange={(e) => set('quantity', e.target.value)} />
              <Select label={t('stock.unit')} value={form.unit} onChange={(e) => set('unit', e.target.value)}>
                {(chosen ? unitsLike(chosen.defaultUnit) : [...QUANTITY_UNITS]).map((u) => <option key={u} value={u}>{u}</option>)}
              </Select>
              <div className="sm:col-span-2">
                <Input label={t('stock.note')} maxLength={500} value={form.note} onChange={(e) => set('note', e.target.value)} />
              </div>
              {form.kind === 'receipt' && <Input label={t('stock.cost')} inputMode="decimal" value={form.cost} onChange={(e) => set('cost', e.target.value)} />}
              <div className="sm:col-span-2 lg:col-span-4 flex items-center gap-4">
                <Button type="submit" loading={saving} disabled={!form.productId}>{t('common.save')}</Button>
                <span className="text-sm text-stone-500">{t('stock.autoNote')}</span>
              </div>
            </form>
          </Card>
        )}
        <Card>
          {!items ? (
            <PageLoading />
          ) : items.length === 0 ? (
            <p className="text-sm text-stone-500">{t('stock.empty')}</p>
          ) : (
            <ul className="divide-y divide-stone-200">
              {items.map((x) => (
                <li key={x.productId} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-medium text-stone-900">{x.name}</div>
                      {x.lowStockThreshold !== null && <div className="text-sm text-stone-500">{t('stock.threshold')}: {fmt(x.lowStockThreshold)} {x.unit}</div>}
                    </div>
                    <div className="flex items-center gap-3">
                      {x.negative ? <Badge tone="amber">{t('stock.negative')}</Badge> : x.low ? <Badge tone="amber">{t('stock.low')}</Badge> : null}
                      <span className={`text-lg font-semibold ${x.negative ? 'text-red-700' : 'text-stone-900'}`}>{fmt(x.balance)} {x.unit}</span>
                      <Button variant="secondary" onClick={() => toggle(x.productId)}>{open === x.productId ? t('stock.hide') : t('stock.history')}</Button>
                    </div>
                  </div>
                  {open === x.productId && (
                    <ul className="mt-3 space-y-1 rounded-lg bg-stone-50 p-3 text-sm">
                      {history.map((m) => (
                        <li key={m.id} className="flex flex-wrap justify-between gap-2">
                          <span>
                            {m.occurredOn.split('-').reverse().join('/')} · {t(`stock.mv.${m.kind}` as MessageKey)}
                            {m.activityType ? ` · ${t(`activity.type.${m.activityType}` as MessageKey)}` : ''}
                            {m.parcelName ? ` · ${m.parcelName}` : ''}
                            {m.note ? ` · ${m.note}` : ''}
                          </span>
                          <span className={m.quantity < 0 ? 'text-red-700' : 'text-green-700'}>{m.quantity > 0 ? '+' : ''}{fmt(m.quantity)} {m.unit}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
