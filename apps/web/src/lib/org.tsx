'use client';

import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { api, ApiError, Me, Organization, RoleInfo } from './api';

interface OrgValue {
  org: Organization;
  orgs: Organization[];
  me: Me;
  /** System role keys, in display order. */
  roleKeys: string[];
  /**
   * Hides controls the user cannot use. The API enforces every permission
   * independently; this is only for a cleaner interface.
   */
  can(permission: string): boolean;
  reload(): Promise<void>;
}

const OrgContext = createContext<OrgValue | null>(null);

type State = { status: 'loading' } | { status: 'not_found' } | { status: 'error' } | { status: 'ready'; value: Omit<OrgValue, 'reload'> };

export function OrgProvider({ orgId, children, fallback }: { orgId: string; children: ReactNode; fallback(status: 'loading' | 'not_found' | 'error'): ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });

  const load = useCallback(async () => {
    try {
      const [org, orgs, me, roles] = await Promise.all([
        api<Organization>(`/organizations/${orgId}`),
        api<Organization[]>('/organizations'),
        api<Me>('/me'),
        api<RoleInfo[]>('/roles'),
      ]);
      const perms = new Set(roles.find((r) => r.key === org.myRole)?.permissions ?? []);
      setState({ status: 'ready', value: { org, orgs, me, roleKeys: roles.map((r) => r.key), can: (p) => perms.has(p) } });
      try {
        localStorage.setItem('agroos.lastOrg', orgId);
      } catch {
        /* ignore */
      }
    } catch (e) {
      setState({ status: e instanceof ApiError && e.status === 404 ? 'not_found' : 'error' });
    }
  }, [orgId]);

  useEffect(() => {
    load();
  }, [load]);

  if (state.status !== 'ready') return <>{fallback(state.status)}</>;
  return <OrgContext.Provider value={{ ...state.value, reload: load }}>{children}</OrgContext.Provider>;
}

export function useOrg(): OrgValue {
  const ctx = useContext(OrgContext);
  if (!ctx) throw new Error('useOrg must be used inside OrgProvider');
  return ctx;
}
