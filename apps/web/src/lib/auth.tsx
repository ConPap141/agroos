'use client';

import type { Session } from '@supabase/supabase-js';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, ReactNode, useContext, useEffect, useState } from 'react';
import { getSupabase } from './supabase';

interface AuthValue {
  session: Session | null;
  loading: boolean;
}

const AuthContext = createContext<AuthValue>({ session: null, loading: true });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthValue>({ session: null, loading: true });

  useEffect(() => {
    const supabase = getSupabase();
    supabase.auth.getSession().then(({ data }) => setState({ session: data.session, loading: false }));
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setState({ session, loading: false }));
    return () => data.subscription.unsubscribe();
  }, []);

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}

function currentLocation(): string {
  return window.location.pathname + window.location.search + window.location.hash;
}

/**
 * Pages behind sign-in. Redirects to /login when signed out, and to the
 * two-step verification screen when the account has MFA but this session
 * has not passed it yet. Returns true once the page may render.
 */
export function useRequireAuth(): boolean {
  const { session, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (!session) {
      router.replace(`/login?next=${encodeURIComponent(currentLocation())}`);
      return;
    }
    let cancelled = false;
    getSupabase()
      .auth.mfa.getAuthenticatorAssuranceLevel()
      .then(({ data }) => {
        if (cancelled) return;
        if (data && data.nextLevel === 'aal2' && data.currentLevel !== 'aal2') {
          router.replace(`/login/mfa?next=${encodeURIComponent(currentLocation())}`);
        } else {
          setReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loading, session, router, pathname]);

  return ready;
}

export async function signOut() {
  await getSupabase().auth.signOut();
  window.location.assign('/login');
}
