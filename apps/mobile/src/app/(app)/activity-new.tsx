import * as Crypto from 'expo-crypto';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { activityCreateOp, localDate, optimisticActivity, optimisticTaskDone, taskCompleteOp } from '../../core/builders';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { removePhotoFile, takePhoto, TakenPhoto } from '../../lib/photos';
import { useSession } from '../../lib/session';
import { ACTIVITY_EL, Button, Chip, Input, Label, Notice } from '../../ui/form';
import { colors } from '../../ui/theme';

const TYPES = Object.keys(ACTIVITY_EL);
interface Line { productId: string; name: string; unit: string; quantity: string }

/** Records work that was done. Works without any connection: it is saved on the phone and sent later. */
export default function NewActivity() {
  const { parcelId, type: presetType, taskId } = useLocalSearchParams<{ parcelId: string; type?: string; taskId?: string }>();
  const { store, org, engine, refresh, syncNow } = useData();
  const { session } = useSession();
  const router = useRouter();
  const [parcel, setParcel] = useState<any>(null);
  const [season, setSeason] = useState<string | undefined>();
  const [products, setProducts] = useState<any[]>([]);
  const [stock, setStock] = useState<Record<string, any>>({});
  const [type, setType] = useState<string | null>(presetType && presetType in ACTIVITY_EL ? presetType : null);
  const [custom, setCustom] = useState('');
  const [yesterday, setYesterday] = useState(false);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [photos, setPhotos] = useState<TakenPhoto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!store || !org || !parcelId) return;
    (async () => {
      setParcel(await store.getRecord(org.id, 'parcels', parcelId));
      const open = (await store.listByParcel(org.id, 'crop-seasons', parcelId)).filter((s) => !s.endDate);
      setSeason(open.length === 1 ? open[0].id : undefined); // with several crops the server leaves it unset
      setStock(Object.fromEntries((await store.listRecords(org.id, 'stock')).map((s) => [s.productId, s])));
      setProducts((await store.listRecords(org.id, 'products')).filter((p) => p.status !== 'archived').sort((a, b) => String(a.name).localeCompare(String(b.name), 'el')));
    })();
  }, [store, org, parcelId]);

  async function addPhoto() {
    try {
      const p = await takePhoto();
      if (p) setPhotos((x) => [...x, p]);
    } catch {
      Alert.alert(t('field.cameraDenied'));
    }
  }

  async function save() {
    if (!store || !org || !engine || !parcel) return;
    setError(null);
    if (!type) return setError(t('field.needsType'));
    if (type === 'other' && !custom.trim()) return setError(t('field.needsCustom'));
    const productLines = [];
    for (const l of lines) {
      const q = Number(l.quantity.replace(',', '.'));
      if (!l.quantity.trim() || !Number.isFinite(q) || q < 0) return setError(t('field.badQuantity'));
      productLines.push({ productId: l.productId, quantity: q, unit: l.unit });
    }
    setSaving(true);
    try {
      const when = new Date();
      if (yesterday) when.setDate(when.getDate() - 1);
      const id = Crypto.randomUUID();
      const op = activityCreateOp(id, parcel.id, {
        type, customType: type === 'other' ? custom.trim() : undefined, cropSeasonId: season,
        startedAt: when.toISOString(), notes, products: productLines,
      });
      await engine.submit(org.id, op, optimisticActivity(op, parcel, session?.user.id));
      if (taskId) {
        // Finishing a planned job: the activity goes first, so the task can point at it.
        const task = await store.getRecord(org.id, 'tasks', taskId);
        if (task) await engine.submit(org.id, taskCompleteOp(Crypto.randomUUID(), taskId, localDate(when), id), optimisticTaskDone(task, localDate(when)));
      }
      for (const p of photos) {
        await store.addUpload(org.id, {
          id: Crypto.randomUUID(), activityId: id, fileUri: p.uri, fileName: p.fileName, contentType: 'image/jpeg',
          caption: null, status: 'pending', attempts: 0, lastError: null, createdAt: Date.now(),
        });
      }
      refresh();
      void syncNow(); // sends at once when there is a connection; otherwise it waits
      Alert.alert(t('field.saved'));
      router.back();
    } catch {
      setError(t('common.error'));
      setSaving(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: t('field.newActivity') }} />
      {parcel ? <Text style={styles.parcel}>{parcel.name}</Text> : null}

      <Label>{t('field.type')}</Label>
      <View style={styles.wrap}>
        {TYPES.map((k) => <Chip key={k} title={ACTIVITY_EL[k]} selected={type === k} onPress={() => setType(k)} />)}
      </View>
      {type === 'other' ? <Input value={custom} onChangeText={setCustom} placeholder={t('field.customType')} maxLength={100} /> : null}

      <Label>{t('field.when')}</Label>
      <View style={styles.wrap}>
        <Chip title={t('field.today')} selected={!yesterday} onPress={() => setYesterday(false)} />
        <Chip title={t('field.yesterday')} selected={yesterday} onPress={() => setYesterday(true)} />
      </View>

      <Label>{t('field.products')}</Label>
      {lines.map((l, i) => (
        <View key={l.productId} style={styles.line}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.text }}>{l.name}</Text>
            {stock[l.productId] ? <Text style={{ color: stock[l.productId].low ? colors.warn : colors.muted, fontSize: 12 }}>{t('stock.left')}: {stock[l.productId].balance} {stock[l.productId].unit}</Text> : null}
          </View>
          <Input value={l.quantity} onChangeText={(v) => setLines((x) => x.map((y, j) => (j === i ? { ...y, quantity: v } : y)))}
            keyboardType="decimal-pad" placeholder={t('field.quantity')} style={{ width: 90 }} />
          <Text style={{ color: colors.muted, width: 30 }}>{l.unit}</Text>
          <Button title="×" tone="light" onPress={() => setLines((x) => x.filter((_, j) => j !== i))} />
        </View>
      ))}
      {products.length === 0 ? (
        <Text style={styles.muted}>{t('field.noProducts')}</Text>
      ) : (
        <View style={styles.wrap}>
          {products.filter((p) => !lines.some((l) => l.productId === p.id)).slice(0, 30).map((p) => (
            <Chip key={p.id} title={`+ ${p.name}${stock[p.id] ? ` (${stock[p.id].balance} ${stock[p.id].unit})` : ''}`} onPress={() => setLines((x) => [...x, { productId: p.id, name: p.name, unit: p.defaultUnit ?? 'kg', quantity: '' }])} />
          ))}
        </View>
      )}

      <Label>{t('field.notes')}</Label>
      <Input value={notes} onChangeText={setNotes} multiline maxLength={5000} />

      <Label>{t('field.photos')}</Label>
      <View style={styles.wrap}>
        {photos.map((p) => (
          <View key={p.uri} style={{ alignItems: 'center', gap: 4 }}>
            <Image source={{ uri: p.uri }} style={styles.thumb} />
            <Text style={{ color: colors.danger }} onPress={() => { removePhotoFile(p.uri); setPhotos((x) => x.filter((y) => y.uri !== p.uri)); }}>{t('field.remove')}</Text>
          </View>
        ))}
      </View>
      <Button title={t('field.addPhoto')} tone="light" onPress={addPhoto} />

      {error ? <Notice text={error} tone="danger" /> : null}
      <Button title={t('field.save')} onPress={save} disabled={saving || !parcel} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 10 },
  parcel: { fontSize: 18, fontWeight: '700', color: colors.text },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  muted: { color: colors.muted },
  thumb: { width: 84, height: 84, borderRadius: 8, backgroundColor: colors.border },
});
