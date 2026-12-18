'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, Card, Input, PageLoading, Select } from '@/components/ui';
import { api, download, DOCUMENT_CATEGORIES, DocumentItem, DocumentVersion, Parcel, uploadFile } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

const size = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

export default function DocumentsPage() {
  const { org, can } = useOrg();
  const { t, formatDate } = useI18n();
  const errorText = useErrorText();
  const base = `/organizations/${org.id}`;
  const canWrite = can('document:write');
  const canSensitive = can('document:sensitive');

  const [data, setData] = useState<{ items: DocumentItem[]; total: number } | null>(null);
  const [parcels, setParcels] = useState<Parcel[]>([]);
  const [filters, setFilters] = useState({ q: '', category: '', parcelId: '', tag: '' });
  const [open, setOpen] = useState<string | null>(null);
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ category: 'other', title: '', description: '', tags: '', parcelId: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const versionFile = useRef<HTMLInputElement>(null);
  const [versionNote, setVersionNote] = useState('');
  const setF = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api<{ items: Parcel[] }>(`${base}/parcels?limit=1000`).then((r) => setParcels(r.items)).catch(() => undefined);
  }, [base]);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ limit: '100' });
    for (const [k, v] of Object.entries(filters)) if (v.trim()) q.set(k, v.trim());
    try {
      setData(await api(`${base}/documents?${q}`));
    } catch (e) {
      setError(errorText(e));
    }
  }, [base, filters, errorText]);
  // Typing in the search box waits a moment so each key press does not query.
  useEffect(() => {
    const id = setTimeout(() => void load(), 250);
    return () => clearTimeout(id);
  }, [load]);

  const categories = DOCUMENT_CATEGORIES.filter((c) => canSensitive || !['ownership', 'cadastral', 'invoice'].includes(c));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const fields: Record<string, string> = { category: form.category };
      if (form.title.trim()) fields.title = form.title.trim();
      if (form.description.trim()) fields.description = form.description.trim();
      if (form.tags.trim()) fields.tags = form.tags.trim();
      if (form.parcelId) fields.parcelId = form.parcelId;
      await uploadFile(`${base}/documents`, file, file.name, fields);
      setNotice(t('documents.saved'));
      setForm({ category: 'other', title: '', description: '', tags: '', parcelId: '' });
      if (fileRef.current) fileRef.current.value = '';
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(id: string) {
    if (open === id) return setOpen(null);
    setOpen(id);
    setVersionNote('');
    try {
      setVersions((await api<{ versions: DocumentVersion[] }>(`${base}/documents/${id}`)).versions);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function addVersion(id: string) {
    const file = versionFile.current?.files?.[0];
    if (!file) return;
    setError(null);
    try {
      await uploadFile(`${base}/documents/${id}/versions`, file, file.name, versionNote.trim() ? { note: versionNote.trim() } : {});
      if (versionFile.current) versionFile.current.value = '';
      setVersionNote('');
      setNotice(t('documents.saved'));
      await load();
      setVersions((await api<{ versions: DocumentVersion[] }>(`${base}/documents/${id}`)).versions);
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function remove(d: DocumentItem) {
    if (!window.confirm(t('documents.removeConfirm', { title: d.title }))) return;
    try {
      await api(`${base}/documents/${d.id}/remove`, { method: 'POST' });
      setNotice(t('documents.removed'));
      setOpen(null);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const get = (path: string) => download(path).catch((e) => setError(errorText(e)));

  return (
    <>
      <PageHeader title={t('documents.title')} />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        {canWrite && (
          <Card title={t('documents.upload')}>
            <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
                <label className="block text-sm font-medium text-stone-700" htmlFor="doc-file">{t('documents.file')}</label>
                <input id="doc-file" ref={fileRef} type="file" required accept="application/pdf,image/jpeg,image/png,image/webp" className="block w-full text-sm" />
              </div>
              <Select label={t('documents.category')} value={form.category} onChange={(e) => setF('category', e.target.value)}>
                {categories.map((c) => <option key={c} value={c}>{t(`doc.cat.${c}` as MessageKey)}</option>)}
              </Select>
              <Select label={t('documents.parcel')} value={form.parcelId} onChange={(e) => setF('parcelId', e.target.value)}>
                <option value="">{t('documents.noParcel')}</option>
                {parcels.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Input label={t('documents.docTitle')} hint={t('documents.docTitleHint')} maxLength={200} value={form.title} onChange={(e) => setF('title', e.target.value)} />
              <Input label={t('documents.tags')} hint={t('documents.tagsHint')} value={form.tags} onChange={(e) => setF('tags', e.target.value)} />
              <Input label={t('documents.description')} maxLength={1000} value={form.description} onChange={(e) => setF('description', e.target.value)} />
              <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-4">
                <Button type="submit" loading={saving}>{t('documents.upload')}</Button>
                <span className="text-xs text-stone-500">{t('documents.sensitiveHelp')}</span>
              </div>
            </form>
          </Card>
        )}

        <Card>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="lg:col-span-2">
              <Input label={t('documents.search')} value={filters.q} onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))} />
            </div>
            <Select label={t('documents.category')} value={filters.category} onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value }))}>
              <option value="">{t('documents.allCategories')}</option>
              {categories.map((c) => <option key={c} value={c}>{t(`doc.cat.${c}` as MessageKey)}</option>)}
            </Select>
            <Select label={t('documents.parcel')} value={filters.parcelId} onChange={(e) => setFilters((f) => ({ ...f, parcelId: e.target.value }))}>
              <option value="">{t('documents.allParcels')}</option>
              {parcels.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          {filters.tag && (
            <p className="mb-3 text-sm">
              <button type="button" className="rounded-full bg-brand-50 px-3 py-1 text-brand-800" onClick={() => setFilters((f) => ({ ...f, tag: '' }))}>#{filters.tag} ✕</button>
            </p>
          )}
          {!data ? (
            <PageLoading />
          ) : data.items.length === 0 ? (
            <p className="text-sm text-stone-500">{t('documents.empty')}</p>
          ) : (
            <>
              <p className="mb-2 text-xs text-stone-500">{t('documents.count', { n: String(data.total) })}</p>
              <ul className="divide-y divide-stone-200">
                {data.items.map((d) => (
                  <li key={d.id} className="py-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-stone-900">{d.title}</span>
                          <Badge>{t(`doc.cat.${d.category}` as MessageKey)}</Badge>
                          {d.sensitive && <Badge tone="amber">{t('documents.sensitive')}</Badge>}
                        </div>
                        <p className="text-xs text-stone-500">
                          {d.fileName} · {size(d.sizeBytes)} · {t('documents.version', { n: String(d.version) })}
                          {d.parcelName ? ` · ${d.parcelName}` : ''}
                          {d.plantCode ? ` · ${d.plantCode}` : ''}
                        </p>
                        {d.description && <p className="text-sm text-stone-600">{d.description}</p>}
                        {d.tags.length > 0 && (
                          <p className="flex flex-wrap gap-1.5 text-xs">
                            {d.tags.map((tag) => (
                              <button key={tag} type="button" className="rounded-full bg-stone-100 px-2 py-0.5 text-stone-700 hover:bg-stone-200" onClick={() => setFilters((f) => ({ ...f, tag }))}>#{tag}</button>
                            ))}
                          </p>
                        )}
                        <p className="text-xs text-stone-400">{t('documents.uploadedBy', { name: d.uploadedBy ?? '–', date: formatDate(d.uploadedAt) })}</p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" onClick={() => get(`${base}/documents/${d.id}/content`)}>{t('documents.download')}</Button>
                        <Button variant="secondary" onClick={() => toggle(d.id)}>{open === d.id ? t('documents.hide') : t('documents.history')}</Button>
                        {canWrite && <Button variant="secondary" onClick={() => remove(d)}>{t('documents.remove')}</Button>}
                      </div>
                    </div>
                    {open === d.id && (
                      <div className="mt-3 space-y-3 rounded-lg bg-stone-50 p-3 text-sm">
                        <ul className="space-y-1">
                          {versions.map((v) => (
                            <li key={v.version} className="flex flex-wrap items-center justify-between gap-2">
                              <span>
                                <strong>{t('documents.version', { n: String(v.version) })}</strong> · {v.fileName} · {size(v.sizeBytes)} · {formatDate(v.uploadedAt)}
                                {v.uploadedBy ? ` · ${v.uploadedBy}` : ''}
                                {v.note ? ` · ${v.note}` : ''}
                              </span>
                              <button type="button" className="text-brand-700 underline" onClick={() => get(`${base}/documents/${d.id}/content?version=${v.version}`)}>{t('documents.download')}</button>
                            </li>
                          ))}
                        </ul>
                        {canWrite && (
                          <div className="flex flex-wrap items-end gap-3 border-t border-stone-200 pt-3">
                            <input ref={versionFile} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="text-sm" aria-label={t('documents.newVersion')} />
                            <div className="min-w-48 flex-1">
                              <Input label={t('documents.versionNote')} maxLength={500} value={versionNote} onChange={(e) => setVersionNote(e.target.value)} />
                            </div>
                            <Button onClick={() => addVersion(d.id)}>{t('documents.newVersion')}</Button>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
