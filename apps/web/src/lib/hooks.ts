'use client';

import { useSearchParams } from 'next/navigation';
import { safeNext } from './config';

/** The validated post-login destination from ?next=. */
export function useNext(fallback = '/'): string {
  return safeNext(useSearchParams().get('next'), fallback);
}

export const MIN_PASSWORD = 10;

/** Absolute URL on this site, for links in emails sent by the identity provider. */
export function siteUrl(path: string): string {
  return new URL(path, window.location.origin).toString();
}
