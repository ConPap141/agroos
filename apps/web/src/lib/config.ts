// NEXT_PUBLIC_* values must be referenced literally so Next.js can inline them.
export const publicConfig = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? '',
  supabaseAnonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
  apiUrl: (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, ''),
};

export function missingConfig(): string[] {
  const missing: string[] = [];
  if (!publicConfig.supabaseUrl) missing.push('NEXT_PUBLIC_SUPABASE_URL');
  if (!publicConfig.supabaseAnonKey) missing.push('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  if (!publicConfig.apiUrl) missing.push('NEXT_PUBLIC_API_URL');
  return missing;
}

/** Only same-site relative paths are allowed as post-login destinations (no open redirects). */
export function safeNext(next: string | null | undefined, fallback = '/'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return fallback;
  return next;
}
