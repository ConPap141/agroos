'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Select } from '@/components/ui';
import { api, PassportSection, PassportShare } from '@/lib/api';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';

const SECTIONS: PassportSection[] = ['location', 'cadastre', 'notes', 'crops', 'trees', 'tree_positions', 'timeline', 'activities', 'production', 'costs', 'documents'];
const DEFAULT_SECTIONS: PassportSection[] = ['location', 'crops', 'trees', 'timeline', 'activities'];
type Expiry = '30' | '90' | '365' | 'none';

/** End of the chosen period, at the end of that local day. */
function expiryIso(e: Expiry): string | null {
  if (e === 'none') return null;
  const d = new Date();
  d.setDate(d.getDate() + Number(e));
  d.setHours(23, 59, 59, 0);
  return d.toISOString();
}

/** Keeps the section rules of the API: tree positions need trees and the map. */
function toggle(list: PassportSection[], s: PassportSection): PassportSection[] {
  if (list.includes(s)) {
    let next = list.filter((x) => x !== s);
    if (s === 'trees' || s === 'location') next = next.filter((x) => x !== 'tree_positions');
    return next;
  }
  const next = [...list, s];
  if (s === 'tree_positions') for (const need of ['trees', 'location'] as const) if (!next.includes(need)) next.push(need);
  return SECTIONS.filter((x) => next.includes(x));
}

function SectionPicker({ value, onChange }: { value: PassportSection[]; onChange(v: PassportSection[]): void }) {
  const { t } = useI18n();
  return (
    <fieldset>
      <legend className="text-sm font-medium text-stone-700">{t('share.sections')}</legend>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {SECTIONS.map((s) => (
          <label key={s} className="flex cursor-pointer gap-3 rounded-lg border border-stone-200 p-3 has-[:checked]:border-brand-300 has-[:checked]:bg-brand-50/50">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-700" checked={value.includes(s)} onChange={() => onChange(toggle(value, s))} />
            <span>
              <span className="block text-sm font-medium text-stone-900">{t(`passport.section.${s}` as MessageKey)}</span>
              <span className="block text-xs text-stone-500">{t(`passport.sectionHelp.${s}` as MessageKey)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Who can see this parcel's passport from outside the organization, and what they see. */
export function ShareManager({ orgId, parcelId }: { orgId: string; parcelId: string }) {
  const { t, formatDate } = useI18n();
  const errorText = useErrorText();
  const [shares, setShares] = useState<PassportShare[] | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [sections, setSections] = useState<PassportSection[]>(DEFAULT_SECTIONS);
  const [expiry, setExpiry] = useState<Expiry>('90');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editSections, setEditSections] = useState<PassportSection[]>([]);
  const [editExpiry, setEditExpiry] = useState<Expiry | 'keep'>('keep');
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setShares(await api<PassportShare[]>(`/organizations/${orgId}/shares?parcelId=${parcelId}`));
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) });
    }
  }, [orgId, parcelId, errorText]);

  useEffect(() => {
    load();
  }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const exp = expiryIso(expiry);
      const s = await api<PassportShare>(`/organizations/${orgId}/parcels/${parcelId}/shares`, {
        method: 'POST',
        body: { email: email.trim(), sections, ...(exp ? { expiresAt: exp } : {}), ...(message.trim() ? { message: message.trim() } : {}) },
      });
      setNotice({ tone: 'success', text: t('share.created', { email: s.email }) });
      setEmail('');
      setMessage('');
      setSections(DEFAULT_SECTIONS);
      setFormOpen(false);
      await load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(id: string) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/organizations/${orgId}/shares/${id}`, {
        method: 'PATCH',
        body: { sections: editSections, ...(editExpiry !== 'keep' ? { expiresAt: expiryIso(editExpiry) } : {}) },
      });
      setEditing(null);
      setNotice({ tone: 'success', text: t('share.updated') });
      await load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function revoke(s: PassportShare) {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/organizations/${orgId}/shares/${s.id}/revoke`, { method: 'POST' });
      setConfirmRevoke(null);
      setNotice({ tone: 'success', text: t('share.revoked', { email: s.email }) });
      await load();
    } catch (err) {
      setNotice({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  const active = (shares ?? []).filter((s) => s.status === 'active');
  const past = (shares ?? []).filter((s) => s.status !== 'active');

  return (
    <Card
      title={t('share.title')}
      className="print:hidden"
      actions={
        !formOpen && (
          <Button variant="secondary" onClick={() => setFormOpen(true)}>
            + {t('share.new')}
          </Button>
        )
      }
    >
      <div className="space-y-5">
        <p className="text-sm text-stone-600">{t('share.help')}</p>
        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

        {formOpen && (
          <form onSubmit={create} className="space-y-4 rounded-xl border border-stone-200 bg-stone-50/60 p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Input label={t('share.email')} type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
              <Select label={t('share.expiry')} value={expiry} onChange={(e) => setExpiry(e.target.value as Expiry)}>
                {(['30', '90', '365', 'none'] as const).map((x) => (
                  <option key={x} value={x}>
                    {t(`share.expiry.${x}` as MessageKey)}
                  </option>
                ))}
              </Select>
            </div>
            <SectionPicker value={sections} onChange={setSections} />
            <Input label={t('share.message')} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
            <div className="flex gap-2">
              <Button type="submit" loading={busy} disabled={!email.trim() || sections.length === 0}>
                {t('share.submit')}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setFormOpen(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </form>
        )}

        {shares && active.length === 0 && !formOpen && <p className="text-sm text-stone-500">{t('share.none')}</p>}

        {active.length > 0 && (
          <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200">
            {active.map((s) => (
              <li key={s.id} className="space-y-3 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-stone-900">{s.email}</p>
                    <p className="text-xs text-stone-500">
                      {s.expiresAt ? t('share.until', { date: formatDate(s.expiresAt) }) : t('share.noEnd')}
                      {' · '}
                      {s.lastViewedAt
                        ? t(s.viewCount === 1 ? 'share.viewsOne' : 'share.views', { n: String(s.viewCount), date: formatDate(s.lastViewedAt) })
                        : t('share.neverViewed')}
                    </p>
                  </div>
                  {editing !== s.id && (
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setEditing(s.id);
                          setEditSections(s.sections);
                          setEditExpiry('keep');
                          setConfirmRevoke(null);
                        }}
                      >
                        {t('share.edit')}
                      </Button>
                      {confirmRevoke === s.id ? (
                        <Button variant="danger" loading={busy} onClick={() => revoke(s)}>
                          {t('share.revokeConfirm')}
                        </Button>
                      ) : (
                        <Button variant="secondary" onClick={() => setConfirmRevoke(s.id)}>
                          {t('share.revoke')}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {editing === s.id ? (
                  <div className="space-y-4 rounded-xl border border-stone-200 bg-stone-50/60 p-4">
                    <SectionPicker value={editSections} onChange={setEditSections} />
                    <Select label={t('share.expiry')} value={editExpiry} onChange={(e) => setEditExpiry(e.target.value as Expiry | 'keep')}>
                      {(['keep', '30', '90', '365', 'none'] as const).map((x) => (
                        <option key={x} value={x}>
                          {t(`share.expiry.${x}` as MessageKey)}
                        </option>
                      ))}
                    </Select>
                    <div className="flex gap-2">
                      <Button loading={busy} disabled={editSections.length === 0} onClick={() => saveEdit(s.id)}>
                        {t('common.save')}
                      </Button>
                      <Button variant="secondary" onClick={() => setEditing(null)}>
                        {t('common.cancel')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {s.sections.map((x) => (
                      <Badge key={x}>{t(`passport.section.${x}` as MessageKey)}</Badge>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {past.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-stone-600">
              {t('share.past')} ({past.length})
            </summary>
            <ul className="mt-2 space-y-1.5">
              {past.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-2 text-stone-600">
                  <span className="text-stone-900">{s.email}</span>
                  <Badge tone={s.status === 'expired' ? 'amber' : 'neutral'}>{t(`share.status.${s.status}` as MessageKey)}</Badge>
                  <span className="text-xs">{formatDate(s.revokedAt ?? s.expiresAt ?? s.createdAt)}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}
