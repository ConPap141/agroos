import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import * as SQLite from 'expo-sqlite';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ApiClient, ApiError } from '../core/api';
import { SqliteStore } from '../core/sqlite-store';
import { SyncEngine } from '../core/sync-engine';
import type { Organization } from '../core/types';
import { config } from './config';
import { photoFiles } from './photos';
import { rescheduleReminders } from './reminders';
import { useSession } from './session';

export interface SyncState {
  syncing: boolean;
  offline: boolean;
  lastSyncAt: number | null;
  pending: number;
  conflicts: number;
  rejected: number;
  photos: number;
  photosFailed: number;
}

interface DataValue {
  ready: boolean;
  org: Organization | null;
  noOrg: boolean;
  store: SqliteStore | null;
  engine: SyncEngine | null;
  sync: SyncState;
  /** Increases after every sync or local change, so screens know to read again. */
  version: number;
  syncNow(): Promise<void>;
  refresh(): void;
  /** Forget everything on this phone. */
  wipe(): Promise<void>;
}

const Ctx = createContext<DataValue | null>(null);
const EMPTY: SyncState = { syncing: false, offline: false, lastSyncAt: null, pending: 0, conflicts: 0, rejected: 0, photos: 0, photosFailed: 0 };
const INTERVAL_MS = 60_000;

export function DataProvider({ children }: { children: ReactNode }) {
  const { session, getToken, signOut } = useSession();
  const [store, setStore] = useState<SqliteStore | null>(null);
  const [org, setOrg] = useState<Organization | null>(null);
  const [noOrg, setNoOrg] = useState(false);
  const [sync, setSync] = useState<SyncState>(EMPTY);
  const [version, setVersion] = useState(0);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const userId = session?.user.id ?? null;

  const api = useMemo(() => new ApiClient({ baseUrl: config.apiUrl, getToken }), [getToken]);
  const engine = useMemo(() => (store && deviceId ? new SyncEngine({ api, store, deviceId, files: photoFiles }) : null), [api, store, deviceId]);

  // Open the phone's database when someone is signed in.
  useEffect(() => {
    if (!userId) {
      setStore(null);
      setOrg(null);
      setSync(EMPTY);
      return;
    }
    let cancelled = false;
    (async () => {
      const db = await SQLite.openDatabaseAsync('agroos.db');
      await db.execAsync('PRAGMA journal_mode = WAL');
      const s = await SqliteStore.open(db);
      let id = await s.getKv('device_id');
      if (!id) {
        id = Crypto.randomUUID();
        await s.setKv('device_id', id);
      }
      // A different person on the same phone starts clean: no data of the previous user remains.
      const owner = await s.getKv('owner_user_id');
      const lastOrg = await s.getKv('org_id');
      if (owner && owner !== userId && lastOrg) await s.clearOrg(lastOrg);
      await s.setKv('owner_user_id', userId);
      const cached = await s.getKv('org_json');
      if (cached && owner === userId) setOrg(JSON.parse(cached));
      const last = await s.getKv('last_sync_at');
      if (cancelled) return;
      setDeviceId(id);
      setStore(s);
      setSync((x) => ({ ...x, lastSyncAt: last ? Number(last) : null }));
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const orgRef = useRef(org);
  orgRef.current = org;

  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  const updateCounts = useCallback(async () => {
    if (!engine || !orgRef.current) return;
    const c = await engine.status(orgRef.current.id);
    setSync((x) => ({ ...x, pending: c.pending, conflicts: c.conflicts, rejected: c.rejected, photos: c.photos, photosFailed: c.photosFailed }));
  }, [engine]);

  const syncNow = useCallback(async () => {
    if (!engine || !store) return;
    setSync((x) => ({ ...x, syncing: true }));
    try {
      let current = orgRef.current;
      if (!current) {
        // First time (or organization not known yet): ask which organization this account uses.
        try {
          const orgs = await api.organizations();
          if (orgs.length === 0) {
            setNoOrg(true);
            return;
          }
          const saved = await store.getKv('org_id');
          current = orgs.find((o) => o.id === saved) ?? orgs[0];
          await store.setKv('org_id', current.id);
          await store.setKv('org_json', JSON.stringify(current));
          setNoOrg(false);
          setOrg(current);
          orgRef.current = current;
        } catch (e) {
          if (e instanceof ApiError && e.isAuth) return void (await signOut());
          setSync((x) => ({ ...x, offline: true }));
          return;
        }
      }
      const report = await engine.sync(current.id);
      if (!report.offline) {
        const now = Date.now();
        await store.setKv('last_sync_at', String(now));
        setSync((x) => ({ ...x, offline: false, lastSyncAt: now }));
      } else {
        setSync((x) => ({ ...x, offline: true }));
      }
    } catch (e) {
      if (e instanceof ApiError && e.isAuth) await signOut();
    } finally {
      setSync((x) => ({ ...x, syncing: false }));
      await updateCounts();
      setVersion((v) => v + 1);
    }
  }, [api, engine, store, signOut, updateCounts]);

  // The phone's reminders always follow the tasks it holds (after every sync or local change).
  useEffect(() => {
    if (!store || !org) return;
    void store.listRecords(org.id, 'tasks').then((all) => rescheduleReminders(all, userId)).catch(() => undefined);
  }, [store, org, userId, version]);

  // Sync at start, when the app returns to the front, when the network comes back, and every minute.
  useEffect(() => {
    if (!engine) return;
    void syncNow();
    const timer = setInterval(() => void syncNow(), INTERVAL_MS);
    const app = AppState.addEventListener('change', (s) => s === 'active' && void syncNow());
    let wasOffline = false;
    const net = NetInfo.addEventListener((s) => {
      const online = Boolean(s.isConnected && s.isInternetReachable !== false);
      if (online && wasOffline) void syncNow();
      wasOffline = !online;
    });
    return () => {
      clearInterval(timer);
      app.remove();
      net();
    };
  }, [engine, syncNow]);

  const wipe = useCallback(async () => {
    if (store && orgRef.current) await store.clearOrg(orgRef.current.id);
    if (store) {
      await store.setKv('org_json', '');
      await store.setKv('last_sync_at', '');
    }
    setOrg(null);
    setSync(EMPTY);
  }, [store]);

  const value = useMemo<DataValue>(
    () => ({ ready: Boolean(store), org, noOrg, store, engine, sync, version, syncNow, refresh, wipe }),
    [store, org, noOrg, engine, sync, version, syncNow, refresh, wipe],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useData(): DataValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useData outside DataProvider');
  return v;
}
