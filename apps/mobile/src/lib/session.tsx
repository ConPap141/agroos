import type { Session } from '@supabase/supabase-js';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { supabase } from './supabase';

interface SessionValue {
  session: Session | null;
  loading: boolean;
  signIn(email: string, password: string): Promise<'ok' | 'invalid' | 'offline' | 'mfa'>;
  signOut(): Promise<void>;
  /** For the API client: always a fresh token (the library renews it when needed). */
  getToken(): Promise<string | null>;
}

const Ctx = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    // Token renewal only runs while the app is in front.
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') supabase.auth.startAutoRefresh();
      else supabase.auth.stopAutoRefresh();
    });
    supabase.auth.startAutoRefresh();
    return () => {
      sub.subscription.unsubscribe();
      app.remove();
      supabase.auth.stopAutoRefresh();
    };
  }, []);

  const signIn = useCallback<SessionValue['signIn']>(async (email, password) => {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        if (/network|fetch/i.test(error.message)) return 'offline';
        return 'invalid';
      }
      // Accounts with two-step verification need a second step this app does not have yet.
      const aal = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal.data && aal.data.nextLevel === 'aal2' && aal.data.currentLevel !== 'aal2') {
        await supabase.auth.signOut();
        return 'mfa';
      }
      setSession(data.session);
      return 'ok';
    } catch {
      return 'offline';
    }
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const getToken = useCallback(async () => (await supabase.auth.getSession()).data.session?.access_token ?? null, []);

  const value = useMemo(() => ({ session, loading, signIn, signOut, getToken }), [session, loading, signIn, signOut, getToken]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
