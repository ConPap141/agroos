'use client';

import Link from 'next/link';
import { ReactNode } from 'react';
import { useI18n } from '@/lib/i18n';
import { ThemePref, useTheme } from '@/lib/theme';
import { Logo } from './ui';

export function LanguageToggle() {
  const { locale, setLocale } = useI18n();
  return (
    <div className="flex rounded-lg bg-stone-100 p-0.5 text-xs font-medium" role="group" aria-label="Language">
      {(['el', 'en'] as const).map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => setLocale(l)}
          aria-pressed={locale === l}
          className={`rounded-md px-2.5 py-1 ${locale === l ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500 hover:text-stone-800'}`}
        >
          {l === 'el' ? 'ΕΛ' : 'EN'}
        </button>
      ))}
    </div>
  );
}

const THEME_ICONS: Record<ThemePref, string> = {
  light: 'M12 3v2m0 14v2M5.6 5.6 7 7m10 10 1.4 1.4M3 12h2m14 0h2M5.6 18.4 7 17m10-10 1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  dark: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  system: 'M4 5h16v11H4zM9 20h6m-3-4v4',
};

/** Day, night, or follow the device. */
export function ThemeToggle() {
  const { pref, setPref } = useTheme();
  const { t } = useI18n();
  return (
    <div className="flex rounded-lg bg-stone-100 p-0.5" role="group" aria-label={t('theme.label')}>
      {(['light', 'dark', 'system'] as const).map((p) => (
        <button
          key={p}
          type="button"
          onClick={() => setPref(p)}
          aria-pressed={pref === p}
          aria-label={t(`theme.${p}`)}
          title={t(`theme.${p}`)}
          className={`rounded-md px-2 py-1 ${pref === p ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500 hover:text-stone-800'}`}
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d={THEME_ICONS[p]} />
          </svg>
        </button>
      ))}
    </div>
  );
}

/** Centered layout for sign-in, sign-up and other account screens. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <aside className="relative hidden overflow-hidden bg-brand-800 dark:bg-brand-100 lg:block">
        <svg className="absolute inset-0 h-full w-full opacity-25" aria-hidden preserveAspectRatio="none" viewBox="0 0 400 400">
          {Array.from({ length: 14 }).map((_, i) => (
            <path key={i} d={`M-20 ${40 + i * 28} C 120 ${10 + i * 28}, 260 ${70 + i * 28}, 420 ${30 + i * 28}`} className="stroke-brand-300" strokeWidth="1.2" fill="none" />
          ))}
        </svg>
        <div className="relative flex h-full flex-col justify-end p-12 text-brand-50 dark:text-brand-900">
          <p className="max-w-sm text-2xl font-semibold leading-snug">{t('app.tagline')}</p>
        </div>
      </aside>
      <main className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex items-center justify-between">
          <Logo />
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <LanguageToggle />
          </div>
        </div>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12">
          <h1 className="text-2xl font-semibold tracking-tight text-stone-900">{title}</h1>
          {subtitle && <p className="mt-2 text-sm text-stone-600">{subtitle}</p>}
          <div className="mt-8">{children}</div>
        </div>
        <footer className="flex justify-center gap-4 text-xs text-stone-500">
          <Link href="/legal/terms" className="hover:underline">
            {t('legal.terms')}
          </Link>
          <Link href="/legal/privacy" className="hover:underline">
            {t('legal.privacy')}
          </Link>
        </footer>
      </main>
    </div>
  );
}
