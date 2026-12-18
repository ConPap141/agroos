'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { SharedShell } from '@/components/passport/SharedShell';
import { Alert, Badge, PageLoading } from '@/components/ui';
import { api, SharedWithMe } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { useErrorText } from '@/lib/errors';
import { MessageKey, useI18n } from '@/lib/i18n';

export default function SharedWithMePage() {
  const ready = useRequireAuth();
  const { t, formatDate } = useI18n();
  const errorText = useErrorText();
  const [items, setItems] = useState<SharedWithMe[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    api<SharedWithMe[]>('/shared')
      .then(setItems)
      .catch((e) => setError(errorText(e)));
  }, [ready, errorText]);

  if (!ready) return <PageLoading />;
  return (
    <SharedShell>
      <h1 className="text-2xl font-semibold tracking-tight text-stone-900">{t('shared.title')}</h1>
      <p className="mt-2 max-w-2xl text-sm text-stone-600">{t('shared.help')}</p>
      <div className="mt-8">
        {error && <Alert>{error}</Alert>}
        {!items && !error && <PageLoading />}
        {items && items.length === 0 && <p className="text-sm text-stone-500">{t('shared.none')}</p>}
        {items && items.length > 0 && (
          <ul className="grid gap-4 sm:grid-cols-2">
            {items.map((s) => (
              <li key={s.id}>
                <Link
                  href={`/shared/${s.id}`}
                  className="block h-full rounded-xl border border-stone-200 bg-white p-5 shadow-xs transition hover:border-brand-300 hover:shadow-sm"
                >
                  <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">{t('passport.title')}</p>
                  <p className="mt-1 text-lg font-semibold text-stone-900">{s.parcelName}</p>
                  <p className="text-sm text-stone-600">
                    {s.farmName}
                    {s.parcelCode ? ` · ${s.parcelCode}` : ''}
                  </p>
                  <p className="mt-3 text-xs text-stone-500">{t('shared.from', { org: s.organizationName, name: s.sharedBy })}</p>
                  <p className="text-xs text-stone-500">{s.expiresAt ? t('share.until', { date: formatDate(s.expiresAt) }) : t('share.noEnd')}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {s.sections.map((x) => (
                      <Badge key={x}>{t(`passport.section.${x}` as MessageKey)}</Badge>
                    ))}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SharedShell>
  );
}
