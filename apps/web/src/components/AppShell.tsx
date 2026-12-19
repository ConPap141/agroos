'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ReactNode, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { signOut } from '@/lib/auth';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';
import { LanguageToggle, ThemeToggle } from './AuthShell';
import { Logo } from './ui';

const icons = {
  map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 0v14m6-12v14',
  parcels: 'M4 5h7v6H4zM13 5h7v9h-7zM4 13h7v6H4zM13 16h7v3h-7z',
  crops: 'M12 21v-8m0 0c0-4 3-7 7-7 0 4-3 7-7 7Zm0 0c0-3-2-6-6-6 0 3 2 6 6 6Z',
  tasks: 'M8 7V3m8 4V3M5 11h14M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm4 10 2 2 4-4',
  documents: 'M9 12h6m-6 4h6m2 5H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5.586a1 1 0 0 1 .707.293l5.414 5.414a1 1 0 0 1 .293.707V19a2 2 0 0 1-2 2Z',
  advice: 'M8 10h8M8 14h5m-9 6 3-3h11a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v14Z',
  stock: 'M20 7 12 3 4 7m16 0-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4',
  activities: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 9 2 2 4-4',
  audit: 'M12 8v4l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  dashboard: 'M3 12 12 4l9 8M5 10v10h5v-6h4v6h5V10',
  team: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm13 9v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.3l2-1.5-2-3.4-2.3.9a7.5 7.5 0 0 0-2.3-1.3L14.4 3h-4l-.4 2.4a7.5 7.5 0 0 0-2.3 1.3l-2.3-.9-2 3.4 2 1.5a7.4 7.4 0 0 0 0 2.6l-2 1.5 2 3.4 2.3-.9c.7.6 1.5 1 2.3 1.3l.4 2.4h4l.4-2.4c.8-.3 1.6-.7 2.3-1.3l2.3.9 2-3.4-2-1.5c.1-.4.1-.9.1-1.3Z',
};

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

/**
 * Only modules that exist are shown. Map, Parcels, Trees, Activities and the
 * other modules appear here as each one is built.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { org, orgs, me, can } = useOrg();
  const { t } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sharedCount, setSharedCount] = useState(0);
  const base = `/o/${org.id}`;

  // Passports other organizations shared with this user (agronomists, advisers).
  useEffect(() => {
    api<unknown[]>('/shared')
      .then((s) => setSharedCount(s.length))
      .catch(() => setSharedCount(0));
  }, []);
  // The map uses the whole screen.
  const fullBleed = pathname === `${base}/map`;

  const nav: { href: string; label: MessageKey; icon: keyof typeof icons; show: boolean }[] = [
    { href: base, label: 'nav.dashboard', icon: 'dashboard', show: true },
    { href: `${base}/map`, label: 'nav.map', icon: 'map', show: can('parcel:read') },
    { href: `${base}/parcels`, label: 'nav.parcels', icon: 'parcels', show: can('parcel:read') },
    { href: `${base}/crops`, label: 'nav.crops', icon: 'crops', show: can('crop:read') },
    { href: `${base}/activities`, label: 'nav.activities', icon: 'activities', show: can('activity:read') },
    { href: `${base}/tasks`, label: 'nav.tasks', icon: 'tasks', show: can('activity:read') },
    { href: `${base}/documents`, label: 'nav.documents', icon: 'documents', show: can('document:read') },
    { href: `${base}/advice`, label: 'nav.advice', icon: 'advice', show: can('activity:read') },
    { href: `${base}/stock`, label: 'nav.stock', icon: 'stock', show: can('activity:read') },
    { href: `${base}/team`, label: 'nav.team', icon: 'team', show: can('members:read') },
    { href: `${base}/audit`, label: 'nav.audit', icon: 'audit', show: can('audit:read') },
    { href: `${base}/settings`, label: 'nav.settings', icon: 'settings', show: can('org:read') },
  ];

  const sidebar = (
    <div className="flex h-full flex-col gap-6 p-4">
      <Link href={base} className="px-2">
        <Logo />
      </Link>
      <label className="block px-2">
        <span className="sr-only">Organization</span>
        <select
          value={org.id}
          onChange={(e) => (e.target.value === '__new' ? router.push('/onboarding') : router.push(`/o/${e.target.value}`))}
          className="w-full truncate rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium"
        >
          {orgs.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
          <option value="__new">+ {t('org.new')}</option>
        </select>
      </label>
      <nav className="flex-1 space-y-1">
        {nav
          .filter((n) => n.show)
          .map((n) => {
            const active = n.href === base ? pathname === base : pathname.startsWith(n.href);
            return (
              <Link
                key={n.href}
                href={n.href}
                onClick={() => setOpen(false)}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium ${
                  active ? 'bg-brand-50 text-brand-800' : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900'
                }`}
              >
                <Icon d={icons[n.icon]} />
                {t(n.label)}
              </Link>
            );
          })}
      </nav>
      <div className="space-y-3 border-t border-stone-200 pt-4">
        {sharedCount > 0 && (
          <Link href="/shared" className="flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900">
            {t('nav.shared')}
            <span className="rounded-full bg-brand-100 px-2 text-xs text-brand-800">{sharedCount}</span>
          </Link>
        )}
        <div className="flex items-center gap-2 px-2">
          <LanguageToggle />
          <ThemeToggle />
        </div>
        <Link href={`/account?from=${encodeURIComponent(base)}`} className="block rounded-lg px-3 py-2 hover:bg-stone-100">
          <span className="block truncate text-sm font-medium text-stone-900">{me.fullName || me.email}</span>
          <span className="block truncate text-xs text-stone-500">{t(`role.${org.myRole}` as MessageKey)}</span>
        </Link>
        <button onClick={signOut} className="w-full rounded-lg px-3 py-2 text-left text-sm text-stone-600 hover:bg-stone-100">
          {t('nav.logout')}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen lg:flex">
      <aside className="hidden w-64 shrink-0 border-r border-stone-200 bg-white lg:block">{sidebar}</aside>
      <div className="flex items-center justify-between border-b border-stone-200 bg-white px-4 py-3 lg:hidden">
        <Logo />
        <button onClick={() => setOpen(true)} aria-label="Menu" className="rounded-lg p-2 hover:bg-stone-100">
          <Icon d="M4 6h16M4 12h16M4 18h16" />
        </button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal>
          <button className="absolute inset-0 bg-black/40" aria-label="Close" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl">{sidebar}</aside>
        </div>
      )}
      {fullBleed ? (
        <main className="relative h-[calc(100dvh-57px)] min-w-0 flex-1 lg:h-dvh">{children}</main>
      ) : (
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 lg:py-10">
          <div className="mx-auto max-w-5xl">{children}</div>
        </main>
      )}
    </div>
  );
}

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
      <h1 className="text-2xl font-semibold tracking-tight text-stone-900">{title}</h1>
      {actions}
    </div>
  );
}
