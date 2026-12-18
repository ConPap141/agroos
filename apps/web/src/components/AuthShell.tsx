'use client';

import Link from 'next/link';
import { ReactNode } from 'react';
import { useI18n } from '@/lib/i18n';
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

/** Centered layout for sign-in, sign-up and other account screens. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <aside className="relative hidden overflow-hidden bg-brand-800 lg:block">
        <svg className="absolute inset-0 h-full w-full opacity-25" aria-hidden preserveAspectRatio="none" viewBox="0 0 400 400">
          {Array.from({ length: 14 }).map((_, i) => (
            <path key={i} d={`M-20 ${40 + i * 28} C 120 ${10 + i * 28}, 260 ${70 + i * 28}, 420 ${30 + i * 28}`} className="stroke-brand-300" strokeWidth="1.2" fill="none" />
          ))}
        </svg>
        <div className="relative flex h-full flex-col justify-end p-12 text-brand-50">
          <p className="max-w-sm text-2xl font-semibold leading-snug">{t('app.tagline')}</p>
        </div>
      </aside>
      <main className="flex flex-col px-6 py-8 sm:px-12">
        <div className="flex items-center justify-between">
          <Logo />
          <LanguageToggle />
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
