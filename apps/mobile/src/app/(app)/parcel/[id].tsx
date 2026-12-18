import { Link, Stack, useLocalSearchParams } from 'expo-router';
import * as Location from 'expo-location';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { distanceToRingsM, Position, ringsOf } from '../../../core/geo';
import { useData } from '../../../lib/data';
import { t } from '../../../lib/i18n';
import { ParcelSketch } from '../../../ui/ParcelSketch';
import { ACTIVITY_EL } from '../../../ui/form';
import { SyncBar } from '../../../ui/SyncBar';
import { colors, radius } from '../../../ui/theme';


type Gps = { state: 'off' } | { state: 'looking' } | { state: 'denied' } | { state: 'on'; pos: Position; accuracy: number | null };

export default function ParcelScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { store, org, version } = useData();
  const { width } = useWindowDimensions();
  const [parcel, setParcel] = useState<any>(null);
  const [trees, setTrees] = useState<Position[]>([]);
  const [activities, setActivities] = useState<any[]>([]);
  const [crops, setCrops] = useState<any[]>([]);
  const [gps, setGps] = useState<Gps>({ state: 'off' });

  useEffect(() => {
    if (!store || !org || !id) return;
    let alive = true;
    (async () => {
      const p = await store.getRecord(org.id, 'parcels', id);
      const plants = (await store.listByParcel(org.id, 'plants', id)).filter((x) => x.status === 'active');
      const acts = (await store.listByParcel(org.id, 'activities', id))
        .filter((a) => a.status === 'recorded')
        .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
        .slice(0, 5);
      const seasons = (await store.listByParcel(org.id, 'crop-seasons', id)).filter((s) => !s.endDate);
      if (!alive) return;
      setParcel(p);
      setTrees(plants.map((x) => [Number(x.lon), Number(x.lat)] as Position));
      setActivities(acts);
      setCrops(seasons);
    })();
    return () => {
      alive = false;
    };
  }, [store, org, id, version]);

  // Position is only read while this switch is on, and stops when leaving the screen.
  const watching = gps.state === 'looking' || gps.state === 'on';
  useEffect(() => {
    if (!watching) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    (async () => {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') return void setGps({ state: 'denied' });
      sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, distanceInterval: 2 }, (l) => {
        if (!cancelled) setGps({ state: 'on', pos: [l.coords.longitude, l.coords.latitude], accuracy: l.coords.accuracy });
      });
      if (cancelled) sub.remove();
    })();
    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, [watching]);

  if (!parcel) return <Text style={styles.empty}>{t('common.loading')}</Text>;
  const rings = ringsOf(parcel.geometry);
  const me = gps.state === 'on' ? gps.pos : null;
  const dist = me && rings.length ? distanceToRingsM(me, rings) : null;

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Stack.Screen options={{ title: parcel.name }} />
      <SyncBar />
      {rings.length ? <ParcelSketch geometry={parcel.geometry} trees={trees} me={me} width={width - 32} /> : <Text style={styles.empty}>{t('parcel.noBoundary')}</Text>}

      <View style={styles.card}>
        <Text style={styles.row}>
          <Text style={styles.label}>{t('parcel.area')}: </Text>
          {(Number(parcel.areaM2) / 1000).toFixed(2)} {t('parcels.stremma')}
        </Text>
        <Text style={styles.row}>
          <Text style={styles.label}>{t('parcel.trees')}: </Text>
          {trees.length}
        </Text>
        {crops.length ? (
          <Text style={styles.row}>
            <Text style={styles.label}>{t('parcel.crops')}: </Text>
            {crops.map((c) => c.variety?.varietyName ?? c.variety?.speciesEl).filter(Boolean).join(', ')}
          </Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        <Link href={{ pathname: '/activity-new', params: { parcelId: id } }} asChild>
          <Pressable style={styles.action} accessibilityRole="button"><Text style={styles.actionText}>{t('field.newActivity')}</Text></Pressable>
        </Link>
        <Link href={{ pathname: '/task-new', params: { parcelId: id } }} asChild>
          <Pressable style={[styles.action, { backgroundColor: colors.brandDark }]} accessibilityRole="button"><Text style={styles.actionText}>{t('tasks.new')}</Text></Pressable>
        </Link>
        <Link href={{ pathname: '/plant-new', params: { parcelId: id } }} asChild>
          <Pressable style={styles.action} accessibilityRole="button"><Text style={styles.actionText}>{t('field.newTree')}</Text></Pressable>
        </Link>
      </View>

      <View style={styles.card}>
        {gps.state === 'off' ? (
          <Pressable onPress={() => setGps({ state: 'looking' })} style={styles.gpsButton} accessibilityRole="button">
            <Text style={styles.gpsButtonText}>{t('parcel.gps.enable')}</Text>
          </Pressable>
        ) : gps.state === 'looking' ? (
          <Text style={styles.row}>{t('parcel.gps.looking')}</Text>
        ) : gps.state === 'denied' ? (
          <Text style={[styles.row, { color: colors.danger }]}>{t('parcel.gps.denied')}</Text>
        ) : (
          <>
            <Text style={[styles.row, { fontWeight: '600' }]}>
              {dist === 0 ? t('parcel.gps.inside') : `${t('parcel.gps.outside')}: ${dist === null ? '–' : Math.round(dist) + ' m'}`}
            </Text>
            {gps.accuracy !== null ? <Text style={styles.label}>{t('parcel.gps.accuracy')} ±{Math.round(gps.accuracy)} m</Text> : null}
            <Pressable onPress={() => setGps({ state: 'off' })} style={{ marginTop: 8 }}>
              <Text style={{ color: colors.muted }}>×</Text>
            </Pressable>
          </>
        )}
      </View>

      <Text style={styles.section}>{t('parcel.activities')}</Text>
      {activities.length === 0 ? (
        <Text style={styles.empty}>{t('parcel.noActivities')}</Text>
      ) : (
        activities.map((a) => (
          <View key={a.id} style={styles.card}>
            <Text style={styles.row}>{a.customType || ACTIVITY_EL[a.type] || a.type}</Text>
            <Text style={styles.label}>{new Date(a.startedAt).toLocaleDateString('el-GR')}{a.localOnly ? ` · ${t('tree.notSent')}` : ''}</Text>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  card: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4 },
  row: { fontSize: 15, color: colors.text },
  label: { color: colors.muted, fontSize: 13 },
  section: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: 6 },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  action: { flexGrow: 1, flexBasis: '45%', backgroundColor: colors.brand, borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
  actionText: { color: '#fff', fontWeight: '700' },
  gpsButton: { backgroundColor: colors.brandLight, borderRadius: 8, paddingVertical: 10, alignItems: 'center' },
  gpsButtonText: { color: colors.brand, fontWeight: '700' },
});
