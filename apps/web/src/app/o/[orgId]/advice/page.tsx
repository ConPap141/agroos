'use client';

import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, Card, Input, PageLoading, Select } from '@/components/ui';
import { Advice, AdviceMessage, AdviceStatus, api, Parcel } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

const PRIORITIES = ['info', 'important', 'urgent'] as const;
const day = (d: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const today = () => new Date().toISOString().slice(0, 10);
const textarea = 'block w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm shadow-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export default function AdvicePage() {
  const { org, can } = useOrg();
  const { t, formatDate } = useI18n();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}`;
  const canAdvise = can('advice:write');
  const canAct = can('activity:write');

  const [tab, setTab] = useState<'true' | 'false'>('true');
  const [parcelId, setParcelId] = useState('');
  const [items, setItems] = useState<Advice[] | null>(null);
  const [parcels, setParcels] = useState<Parcel[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [messages, setMessages] = useState<AdviceMessage[]>([]);
  const [comment, setComment] = useState('');
  const [note, setNote] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ parcelId: '', title: '', body: '', priority: 'info', dueDate: '' });
  const setF = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api<{ items: Parcel[] }>(`${base}/parcels?limit=1000`).then((r) => setParcels(r.items)).catch(() => undefined);
  }, [base]);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ active: tab, limit: '100' });
    if (parcelId) q.set('parcelId', parcelId);
    try {
      setItems((await api<{ items: Advice[] }>(`${base}/advice?${q}`)).items);
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, tab, parcelId, errorText]);
  useEffect(() => void load(), [load]);

  async function openAdvice(a: Advice) {
    if (open === a.id) return setOpen(null);
    setOpen(a.id);
    setComment('');
    setNote('');
    setTaskDue(a.dueDate ?? '');
    try {
      setMessages((await api<{ messages: AdviceMessage[] }>(`${base}/advice/${a.id}`)).messages);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await api(`${base}/advice`, {
        method: 'POST',
        body: { parcelId: form.parcelId, title: form.title.trim(), body: form.body.trim(), priority: form.priority, ...(form.dueDate ? { dueDate: form.dueDate } : {}) },
      });
      setNotice(t('advice.saved'));
      setForm({ parcelId: form.parcelId, title: '', body: '', priority: 'info', dueDate: '' });
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function send(a: Advice) {
    if (!comment.trim()) return;
    try {
      setMessages((await api<{ messages: AdviceMessage[] }>(`${base}/advice/${a.id}/messages`, { method: 'POST', body: { body: comment.trim() } })).messages);
      setComment('');
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function setStatus(a: Advice, status: 'acknowledged' | 'done' | 'declined' | 'withdrawn') {
    try {
      const r = await api<{ messages: AdviceMessage[] }>(`${base}/advice/${a.id}/status`, { method: 'POST', body: { status, ...(note.trim() ? { note: note.trim() } : {}) } });
      setMessages(r.messages);
      setNote('');
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function makeTask(a: Advice) {
    setError(null);
    if (!taskDue && !a.dueDate) return setError(t('advice.needsDate'));
    try {
      await api(`${base}/advice/${a.id}/task`, { method: 'POST', body: taskDue ? { dueDate: taskDue } : {} });
      setNotice(t('advice.taskMade'));
      await load();
      setMessages((await api<{ messages: AdviceMessage[] }>(`${base}/advice/${a.id}`)).messages);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const tone = (p: string) => (p === 'urgent' ? 'amber' : p === 'important' ? 'green' : 'neutral') as 'amber' | 'green' | 'neutral';

  return (
    <>
      <PageHeader title={t('advice.title')} />
      <p className="-mt-6 mb-6 text-sm text-stone-600">{t('advice.intro')}</p>
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        {canAdvise && (
          <Card title={t('advice.new')}>
            <form onSubmit={create} className="grid gap-4 sm:grid-cols-2">
              <Select label={t('advice.parcel')} required value={form.parcelId} onChange={(e) => setF('parcelId', e.target.value)}>
                <option value="">–</option>
                {parcels.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Input label={t('advice.adviceTitle')} required maxLength={200} value={form.title} onChange={(e) => setF('title', e.target.value)} />
              <div className="space-y-1.5 sm:col-span-2">
                <label htmlFor="advice-body" className="block text-sm font-medium text-stone-700">{t('advice.body')}</label>
                <textarea id="advice-body" required rows={4} maxLength={4000} className={textarea} value={form.body} onChange={(e) => setF('body', e.target.value)} />
              </div>
              <Select label={t('advice.priority')} value={form.priority} onChange={(e) => setF('priority', e.target.value)}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{t(`advice.priority.${p}` as MessageKey)}</option>)}
              </Select>
              <Input label={t('advice.due')} type="date" min={today()} value={form.dueDate} onChange={(e) => setF('dueDate', e.target.value)} />
              <div className="sm:col-span-2">
                <Button type="submit" loading={saving} disabled={!form.parcelId || !form.title.trim() || !form.body.trim()}>{t('advice.save')}</Button>
              </div>
            </form>
          </Card>
        )}

        <Card>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div className="flex gap-2" role="tablist">
              {(['true', 'false'] as const).map((v) => (
                <Button key={v} variant={tab === v ? 'primary' : 'secondary'} onClick={() => setTab(v)}>{v === 'true' ? t('advice.active') : t('advice.closed')}</Button>
              ))}
            </div>
            <div className="w-64">
              <Select value={parcelId} onChange={(e) => setParcelId(e.target.value)} aria-label={t('advice.parcel')}>
                <option value="">{t('advice.allParcels')}</option>
                {parcels.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </div>
          </div>
          {!items ? (
            <PageLoading />
          ) : items.length === 0 ? (
            <p className="text-sm text-stone-500">{t('advice.empty')}</p>
          ) : (
            <ul className="divide-y divide-stone-200">
              {items.map((a) => {
                const isOpen = open === a.id;
                const live = a.status === 'open' || a.status === 'acknowledged';
                return (
                  <li key={a.id} className="py-3">
                    <button type="button" className="flex w-full flex-wrap items-start justify-between gap-3 text-left" onClick={() => openAdvice(a)} aria-expanded={isOpen}>
                      <span className="min-w-0 space-y-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-stone-900">{a.title}</span>
                          <Badge tone={tone(a.priority)}>{t(`advice.priority.${a.priority}` as MessageKey)}</Badge>
                          <Badge>{t(`advice.status.${a.status}` as MessageKey)}</Badge>
                        </span>
                        <span className="block text-xs text-stone-500">
                          {a.parcelName} · {t('advice.by', { name: a.authorName ?? '–', date: formatDate(a.createdAt) })}
                          {a.dueDate ? ` · ${t('advice.due')}: ${day(a.dueDate)}` : ''}
                          {a.comments ? ` · ${t('advice.comments', { n: String(a.comments) })}` : ''}
                        </span>
                      </span>
                    </button>
                    {isOpen && (
                      <div className="mt-3 space-y-4 rounded-lg bg-stone-50 p-4 text-sm">
                        <p className="whitespace-pre-line text-stone-800">{a.body}</p>
                        <ul className="space-y-2">
                          {messages.map((m) => (
                            <li key={m.id} className={m.kind === 'status' ? 'text-xs text-stone-500' : 'rounded-lg bg-white p-3 shadow-xs'}>
                              {m.kind === 'status' ? (
                                <>{t('advice.logStatus', { name: m.authorName ?? '–', status: t(`advice.status.${m.status}` as MessageKey) })}{m.body ? ` – ${m.body}` : ''} · {formatDate(m.createdAt)}</>
                              ) : (
                                <>
                                  <span className="block text-xs text-stone-500">{m.authorName} · {formatDate(m.createdAt)}</span>
                                  <span className="whitespace-pre-line">{m.body}</span>
                                </>
                              )}
                            </li>
                          ))}
                        </ul>
                        {a.status !== 'withdrawn' && canAct && (
                          <div className="flex flex-wrap items-end gap-2">
                            <div className="min-w-60 flex-1">
                              <Input label={t('advice.writeComment')} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
                            </div>
                            <Button variant="secondary" onClick={() => send(a)} disabled={!comment.trim()}>{t('advice.send')}</Button>
                          </div>
                        )}
                        {live && canAct && (
                          <div className="space-y-3 border-t border-stone-200 pt-3">
                            {!a.taskId && (
                              <div className="flex flex-wrap items-end gap-2">
                                <Input label={t('advice.taskDue')} type="date" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} />
                                <Button onClick={() => makeTask(a)}>{t('advice.makeTask')}</Button>
                              </div>
                            )}
                            {a.taskId && <Link className="text-brand-700 underline" href={`/o/${org.id}/tasks`}>{t('advice.openTasks')}</Link>}
                            <div className="flex flex-wrap items-end gap-2">
                              <div className="min-w-60 flex-1">
                                <Input label={t('advice.statusNote')} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
                              </div>
                              {a.status === 'open' && <Button variant="secondary" onClick={() => setStatus(a, 'acknowledged')}>{t('advice.ack')}</Button>}
                              <Button variant="secondary" onClick={() => setStatus(a, 'done')}>{t('advice.done')}</Button>
                              <Button variant="secondary" onClick={() => setStatus(a, 'declined')}>{t('advice.declined')}</Button>
                              {canAdvise && <Button variant="secondary" onClick={() => setStatus(a, 'withdrawn')}>{t('advice.withdraw')}</Button>}
                            </div>
                          </div>
                        )}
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
