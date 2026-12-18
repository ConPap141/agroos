'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, Card, Input, PageLoading, Select } from '@/components/ui';
import { ACTIVITY_TYPES } from '@/lib/activities';
import { api, Parcel } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

interface Task {
  id: string;
  title: string;
  parcelId: string | null;
  parcelName: string | null;
  activityType: string | null;
  dueDate: string;
  notes: string | null;
  assigneeName: string | null;
  assignedTo: string | null;
  remindDaysBefore: number;
  recurrence: { every: number; unit: string; until?: string } | null;
  status: 'open' | 'done' | 'cancelled';
  completedOn: string | null;
}

const UNITS = ['day', 'week', 'month', 'year'] as const;
const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const showDate = (d: string) => d.split('-').reverse().join('/');

export default function TasksPage() {
  const { org, can } = useOrg();
  const { t } = useI18n();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}`;
  const [status, setStatus] = useState<'open' | 'done' | 'cancelled'>('open');
  const [mine, setMine] = useState(false);
  const [data, setData] = useState<{ items: Task[]; total: number } | null>(null);
  const [parcels, setParcels] = useState<Parcel[]>([]);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ title: '', parcelId: '', type: '', dueDate: today(), assignedTo: '', remind: '1', repeat: false, every: '3', unit: 'week', until: '', notes: '' });
  const set = (k: keyof typeof form, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api<{ items: Parcel[] }>(`${base}/parcels?limit=1000`).then((r) => setParcels(r.items)).catch(() => undefined);
    if (can('activity:write')) api<{ id: string; name: string }[]>(`${base}/activity-people`).then(setPeople).catch(() => undefined);
  }, [base, can]);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ status, limit: '200' });
    if (mine) q.set('assignedTo', 'me');
    try {
      setData(await api(`${base}/tasks?${q}`));
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, status, mine, errorText]);
  useEffect(() => void load(), [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await api(`${base}/tasks`, {
        method: 'POST',
        body: {
          title: form.title,
          dueDate: form.dueDate,
          remindDaysBefore: Number(form.remind),
          ...(form.parcelId ? { parcelId: form.parcelId } : {}),
          ...(form.type ? { activityType: form.type } : {}),
          ...(form.assignedTo ? { assignedTo: form.assignedTo } : {}),
          ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
          ...(form.repeat ? { recurrence: { every: Number(form.every), unit: form.unit, ...(form.until ? { until: form.until } : {}) } } : {}),
        },
      });
      setForm((f) => ({ ...f, title: '', notes: '' }));
      setNotice(t('tasks.created'));
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function complete(task: Task) {
    setError(null);
    try {
      const r = await api<{ next: Task | null }>(`${base}/tasks/${task.id}/complete`, { method: 'POST', body: { completedOn: today() } });
      setNotice(r.next ? `${t('tasks.completedNext')} ${showDate(r.next.dueDate)}.` : t('tasks.completed'));
      await load();
    } catch (err) {
      setError(errorText(err));
      await load();
    }
  }

  async function cancel(task: Task) {
    if (!window.confirm(t('tasks.cancelAsk'))) return;
    try {
      await api(`${base}/tasks/${task.id}/cancel`, { method: 'POST', body: {} });
      await load();
    } catch (err) {
      setError(errorText(err));
      await load();
    }
  }

  return (
    <>
      <PageHeader title={t('tasks.title')} />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        {can('activity:write') && (
          <Card title={t('tasks.new')}>
            <form onSubmit={create} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="sm:col-span-2 lg:col-span-3">
                <Input label={t('tasks.field.title')} required maxLength={200} value={form.title} onChange={(e) => set('title', e.target.value)} />
              </div>
              <Select label={t('tasks.field.parcel')} value={form.parcelId} onChange={(e) => set('parcelId', e.target.value)}>
                <option value="">–</option>
                {parcels.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Select label={t('tasks.field.type')} value={form.type} onChange={(e) => set('type', e.target.value)}>
                <option value="">–</option>
                {ACTIVITY_TYPES.map((x) => <option key={x} value={x}>{t(`activity.type.${x}` as MessageKey)}</option>)}
              </Select>
              <Input type="date" label={t('tasks.field.due')} required value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
              <Select label={t('tasks.field.assignee')} value={form.assignedTo} onChange={(e) => set('assignedTo', e.target.value)}>
                <option value="">–</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Input type="number" min={0} max={30} label={t('tasks.field.remind')} value={form.remind} onChange={(e) => set('remind', e.target.value)} />
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input type="checkbox" checked={form.repeat} onChange={(e) => set('repeat', e.target.checked)} />
                {t('tasks.field.repeat')}
              </label>
              {form.repeat && (
                <>
                  <Input type="number" min={1} max={365} label={t('tasks.field.every')} value={form.every} onChange={(e) => set('every', e.target.value)} />
                  <Select label=" " value={form.unit} onChange={(e) => set('unit', e.target.value)}>
                    {UNITS.map((u) => <option key={u} value={u}>{t(`tasks.unit.${u}` as MessageKey)}</option>)}
                  </Select>
                  <Input type="date" label={t('tasks.field.until')} value={form.until} onChange={(e) => set('until', e.target.value)} />
                </>
              )}
              <div className="sm:col-span-2 lg:col-span-3">
                <Input label={t('tasks.field.notes')} maxLength={2000} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
              </div>
              <div className="sm:col-span-2 lg:col-span-3 flex items-center gap-4">
                <Button type="submit" loading={saving}>{t('common.save')}</Button>
                <span className="text-sm text-stone-500">{t('tasks.remindersNote')}</span>
              </div>
            </form>
          </Card>
        )}

        <Card>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            {(['open', 'done', 'cancelled'] as const).map((s) => (
              <Button key={s} variant={status === s ? 'primary' : 'secondary'} onClick={() => setStatus(s)}>{t(`tasks.status.${s}` as MessageKey)}</Button>
            ))}
            <label className="ml-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
              {t('tasks.mine')}
            </label>
          </div>
          {!data ? (
            <PageLoading />
          ) : data.items.length === 0 ? (
            <p className="text-sm text-stone-500">{t('tasks.empty')}</p>
          ) : (
            <ul className="divide-y divide-stone-200">
              {data.items.map((x) => {
                const overdue = x.status === 'open' && x.dueDate < today();
                return (
                  <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="font-medium text-stone-900">{x.title}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-stone-600">
                        <span>{showDate(x.status === 'done' && x.completedOn ? x.completedOn : x.dueDate)}</span>
                        {overdue && <Badge tone="amber">{t('tasks.overdue')}</Badge>}
                        {x.parcelName && <span>· {x.parcelName}</span>}
                        {x.activityType && <span>· {t(`activity.type.${x.activityType}` as MessageKey)}</span>}
                        {x.assigneeName && <span>· {x.assigneeName}</span>}
                        {x.recurrence && <Badge>{t('tasks.repeats')}: {x.recurrence.every} {t(`tasks.unit.${x.recurrence.unit}` as MessageKey)}</Badge>}
                      </div>
                    </div>
                    {x.status === 'open' && can('activity:write') && (
                      <div className="flex flex-wrap gap-2">
                        {x.parcelId && (
                          <Link className="inline-flex items-center rounded-lg border border-stone-300 px-3 py-2 text-sm font-medium text-stone-700 hover:bg-stone-50"
                            href={`/o/${org.id}/activities/new?parcelId=${x.parcelId}`}>{t('tasks.addActivity')}</Link>
                        )}
                        <Button onClick={() => complete(x)}>{t('tasks.complete')}</Button>
                        <Button variant="secondary" onClick={() => cancel(x)}>{t('tasks.cancel')}</Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
