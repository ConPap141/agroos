'use client';

import { ReactNode, useEffect, useState } from 'react';
import { AuthProvider } from '@/lib/auth';
import { missingConfig } from '@/lib/config';
import { I18nProvider, useI18n } from '@/lib/i18n';
import { ThemeProvider } from '@/lib/theme';
import { Logo } from './ui';

function MissingConfig({ missing }: { missing: string[] }) {
  const { t } = useI18n();
  return (
    <main className="mx-auto max-w-lg px-6 py-24">
      <Logo />
      <h1 className="mt-8 text-xl font-semibold">{t('config.missing.title')}</h1>
      <p className="mt-2 text-sm text-stone-600">{t('config.missing.body')}</p>
      <ul className="mt-3 list-disc pl-6 font-mono text-sm">
        {missing.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
    </main>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  // Checked on the client so the build itself never needs secrets.
  const [missing, setMissing] = useState<string[] | null>(null);
  useEffect(() => setMissing(missingConfig()), []);

  return (
    <ThemeProvider>
      <I18nProvider>
        {missing === null ? null : missing.length > 0 ? (
          <MissingConfig missing={missing} />
        ) : (
          <AuthProvider>{children}</AuthProvider>
        )}
      </I18nProvider>
    </ThemeProvider>
  );
}
