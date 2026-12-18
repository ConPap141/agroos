'use client';

import Link from 'next/link';
import { ReactNode } from 'react';
import { LanguageToggle } from '@/components/AuthShell';
import { Logo } from '@/components/ui';
import { signOut } from '@/lib/auth';
import { useI18n } from '@/lib/i18n';

/** Layout for people viewing passports shared with them; they may belong to no organization. */
export function SharedShell({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="min-h-screen">
      <header className="border-b border-stone-200 bg-white print:hidden">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-8">
          <Link href="/shared">
            <Logo />
          </Link>
          <nav className="flex flex-wrap items-center gap-1 text-sm">
            <Link href="/shared" className="rounded-lg px-3 py-2 font-medium text-stone-700 hover:bg-stone-100">
              {t('shared.all')}
            </Link>
            <Link href="/" className="rounded-lg px-3 py-2 text-stone-600 hover:bg-stone-100">
              {t('shared.myOrgs')}
            </Link>
            <LanguageToggle />
            <button onClick={signOut} className="rounded-lg px-3 py-2 text-stone-600 hover:bg-stone-100">
              {t('nav.logout')}
            </button>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-8 lg:py-10">{children}</main>
    </div>
  );
}
