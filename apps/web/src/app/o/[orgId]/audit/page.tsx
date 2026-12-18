'use client';

import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Button, Card, PageLoading, Select } from '@/components/ui';
import { api, AuditEvent } from '@/lib/api';
import { formatDateTime } from '@/lib/activities';
import { useErrorText } from '@/lib/errors';
import { useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

const TYPES = ['activity', 'product', 'attachment', 'parcel', 'parcel_boundary', 'farm', 'crop_season', 'plant', 'passport_share', 'membership', 'invitation', 'organization'];

/** Read-only, append-only log of every change in the organization. */
export default function AuditPage() {
  const { org, can } = useOrg();
  const { t, tx, locale } = useI18n();
  const errorText = useErrorText();
  const [type, setType] = useState('');
  const [items, setItems] = useState<AuditEvent[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(
    async (after?: string) => {
      const q = new URLSearchParams({ limit: '50' });
      if (type) q.set('entityType', type);
      if (after) q.set('cursor', after);
      try {
        const r = await api<{ items: AuditEvent[]; nextCursor: string | null }>(`/organizations/${org.id}/audit-events?${q}`);
        setItems((prev) => (after && prev ? [...prev, ...r.items] : r.items));
        setCursor(r.nextCursor);
      } catch (e) {
        setError(errorText(e));
      }
    },
    [org.id, type, errorText],
  );

  useEffect(() => {
    setItems(null);
    load();
  }, [load]);

  if (!can('audit:read')) return <Alert>{t('common.forbidden')}</Alert>;
  return (
    <>
      <PageHeader title={t('audit.title')} />
      <div className="space-y-6">
        <p className="-mt-4 max-w-3xl text-sm text-stone-600">{t('audit.help')}</p>
        <div className="max-w-xs">
          <Select label={t('audit.filter')} value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">{t('activities.filters.all')}</option>
            {TYPES.map((x) => (
              <option key={x} value={x}>
                {tx(`audit.entity.${x}`, 'activities.filters.all')}
              </option>
            ))}
          </Select>
        </div>
        {error && <Alert>{error}</Alert>}
        {!items ? (
          <PageLoading />
        ) : items.length === 0 ? (
          <p className="text-sm text-stone-500">{t('audit.none')}</p>
        ) : (
          <Card className="overflow-hidden">
            <ul className="-m-5 divide-y divide-stone-100 text-sm">
              {items.map((e) => (
                <li key={e.id} className="px-5 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <p>
                      <span className="font-medium text-stone-900">{e.actorName ?? (e.entityType === 'passport_share' && e.action === 'viewed' ? t('audit.recipient') : t('audit.someone'))}</span>
                      <span className="text-stone-600">
                        {' · '}
                        {tx(`audit.entity.${e.entityType}`, 'audit.details')}: {tx(`audit.action.${e.action}`, 'audit.details')}
                      </span>
                    </p>
                    <p className="text-xs text-stone-500">{formatDateTime(e.at, locale)}</p>
                  </div>
                  {(e.before != null || e.after != null) && (
                    <button type="button" onClick={() => setOpen(open === e.id ? null : e.id)} className="mt-1 text-xs text-brand-800 hover:underline">
                      {t('audit.details')}
                    </button>
                  )}
                  {open === e.id && (
                    <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-stone-50 p-3 text-xs text-stone-700">
                      {JSON.stringify({ before: e.before ?? undefined, after: e.after ?? undefined }, null, 2)}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
        {cursor && (
          <Button variant="secondary" onClick={() => load(cursor)}>
            {t('audit.more')}
          </Button>
        )}
      </div>
    </>
  );
}
