'use client';

import { useRouter } from 'next/navigation';
import { use, useEffect, useState } from 'react';
import { AuthShell } from '@/components/AuthShell';
import { Alert } from '@/components/ui';
import { api } from '@/lib/api';
import { useRequireAuth } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';

/** Target of the QR labels: finds the tree and opens it (members of its organization only). */
export default function QrPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const ready = useRequireAuth();
  const router = useRouter();
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!ready) return;
    api<{ organizationId: string; plantId: string }>(`/qr/${encodeURIComponent(token)}`)
      .then((r) => router.replace(`/o/${r.organizationId}/plants/${r.plantId}`))
      .catch(() => setFailed(true));
  }, [ready, token, router]);

  return (
    <AuthShell title={t('plants.title')}>
      {failed ? <Alert>{t('qr.notFound')}</Alert> : <p className="text-sm text-stone-600">{t('qr.opening')}</p>}
    </AuthShell>
  );
}
