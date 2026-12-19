import * as Crypto from 'expo-crypto';
import * as Location from 'expo-location';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { distanceToRingsM, Position, ringsOf } from '../../core/geo';
import { optimisticPlant, plantCreateOp } from '../../core/builders';
import { useData } from '../../lib/data';
import { locale, t } from '../../lib/i18n';
import { Button, Chip, Input, Label, Notice } from '../../ui/form';
import { colors } from '../../ui/theme';

/** Beyond this the position is too rough to place a single tree. */
const WEAK_ACCURACY_M = 15;
/** The server accepts positions this close to the boundary (GPS error); farther ones are refused. */
const TOLERANCE_M = 15;

export default function NewTree() {
  const { parcelId } = useLocalSearchParams<{ parcelId: string }>();
  const { store, org, engine, refresh, syncNow } = useData();
  const router = useRouter();
  const [parcel, setParcel] = useState<any>(null);
  const [season, setSeason] = useState<string | undefined>();
  const [treeCrops, setTreeCrops] = useState<any[]>([]);
  const [fix, setFix] = useState<{ pos: Position; accuracy: number | null } | null>(null);
  const [denied, setDenied] = useState(false);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!store || !org || !parcelId) return;
    (async () => {
      setParcel(await store.getRecord(org.id, 'parcels', parcelId));
      // Only crops recorded tree by tree or by row can own a tree; area crops (corn, wheat) cannot.
      const open = (await store.listByParcel(org.id, 'crop-seasons', parcelId)).filter(
        (s) => !s.endDate && (s.cultivationModel === 'individual' || s.cultivationModel === 'row'),
      );
      setTreeCrops(open);
      // With several tree crops the user chooses; with one it is used automatically.
      setSeason(open.length === 1 ? open[0].id : undefined);
    })();
  }, [store, org, parcelId]);

  useEffect(() => {
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    (async () => {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== 'granted') return void setDenied(true);
      sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 0.5 }, (l) => {
        if (!cancelled) setFix({ pos: [l.coords.longitude, l.coords.latitude], accuracy: l.coords.accuracy });
      });
      if (cancelled) sub.remove();
    })();
    return () => {
      cancelled = true;
      sub?.remove();
    };
  }, []);

  const rings = parcel ? ringsOf(parcel.geometry) : [];
  const dist = fix && rings.length ? distanceToRingsM(fix.pos, rings) : 0;
  const outside = dist > TOLERANCE_M;
  const mustChoose = treeCrops.length > 1 && !season;
  const weak = fix?.accuracy != null && fix.accuracy > WEAK_ACCURACY_M;

  async function save() {
    if (!store || !org || !engine || !parcel || !fix) return;
    setSaving(true);
    const op = plantCreateOp(Crypto.randomUUID(), parcel.id, { lon: fix.pos[0], lat: fix.pos[1], accuracyM: fix.accuracy, cropSeasonId: season, notes });
    await engine.submit(org.id, op, optimisticPlant(op));
    refresh();
    void syncNow();
    Alert.alert(t('field.saved'));
    router.back();
  }

  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: t('field.newTree') }} />
      {parcel ? <Text style={styles.parcel}>{parcel.name}</Text> : null}
      {denied ? <Notice text={t('parcel.gps.denied')} tone="danger" /> : null}
      {!fix && !denied ? <Text style={styles.muted}>{t('tree.waitingGps')}</Text> : null}
      {fix ? (
        <Text style={styles.value}>
          {t('tree.accuracy')}: {fix.accuracy == null ? '–' : `±${Math.round(fix.accuracy)} m`}
        </Text>
      ) : null}
      {weak ? <Notice text={t('tree.weak')} /> : null}
      {outside ? <Notice text={t('tree.outside')} tone="danger" /> : null}
      {treeCrops.length > 1 ? (
        <>
          <Label>{t('tree.whichCrop')}</Label>
          <View style={styles.chips}>
            {treeCrops.map((c) => {
              const v = c.variety ?? {};
              const species = locale === 'en' ? v.speciesEn ?? v.speciesEl : v.speciesEl;
              return <Chip key={c.id} title={v.varietyName ? `${species} · ${v.varietyName}` : String(species ?? '')} selected={season === c.id} onPress={() => setSeason(c.id)} />;
            })}
          </View>
          {mustChoose ? <Notice text={t('tree.chooseCrop')} /> : null}
        </>
      ) : null}
      <Label>{t('tree.notesEdit')}</Label>
      <Input value={notes} onChangeText={setNotes} multiline maxLength={5000} />
      <Button title={t('tree.register')} onPress={save} disabled={!fix || outside || saving || mustChoose} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 10 },
  parcel: { fontSize: 18, fontWeight: '700', color: colors.text },
  muted: { color: colors.muted },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  value: { fontSize: 16, color: colors.text, fontWeight: '600' },
});
