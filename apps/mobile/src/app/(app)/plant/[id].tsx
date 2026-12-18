import { Stack, useLocalSearchParams } from 'expo-router';
import * as Crypto from 'expo-crypto';
import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { optimisticPlantNotes, plantNotesOp } from '../../../core/builders';
import { useData } from '../../../lib/data';
import { t } from '../../../lib/i18n';
import { Button, Input, Label, Notice } from '../../../ui/form';
import { SyncBar } from '../../../ui/SyncBar';
import { colors, radius } from '../../../ui/theme';

const HEALTH_EL: Record<string, string> = { healthy: 'Υγιές', attention: 'Χρειάζεται προσοχή', sick: 'Άρρωστο', dead: 'Νεκρό', unknown: 'Άγνωστη' };

export default function TreeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { store, org, engine, version, refresh, syncNow } = useData();
  const [plant, setPlant] = useState<any>(null);
  const [missing, setMissing] = useState(false);
  const [notes, setNotes] = useState('');
  const [dirty, setDirty] = useState(false);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    if (!store || !org || !id) return;
    (async () => {
      const p = await store.getRecord(org.id, 'plants', id);
      if (!p) return void setMissing(true);
      setPlant(p);
      if (!dirty) setNotes(p.notes ?? '');
      const out = await store.listOutbox(org.id);
      setWaiting(out.some((i) => (i.op.type === 'plant.update' ? i.op.targetId : i.op.opId) === id));
    })();
  }, [store, org, id, version, dirty]);

  async function save() {
    if (!store || !org || !engine || !plant) return;
    const op = plantNotesOp(Crypto.randomUUID(), plant, notes);
    await engine.submit(org.id, op, optimisticPlantNotes(plant, notes));
    setDirty(false);
    refresh();
    void syncNow();
    Alert.alert(t('field.saved'));
  }

  if (missing) return <Notice text={t('tree.notFound')} tone="danger" />;
  if (!plant) return <Text style={styles.muted}>{t('common.loading')}</Text>;
  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: plant.code ?? t('field.newTree') }} />
      <SyncBar />
      <View style={styles.card}>
        <Text style={styles.row}><Text style={styles.label}>{t('tree.code')}: </Text>{plant.code ?? t('tree.codeLater')}</Text>
        {plant.variety ? <Text style={styles.row}>{plant.variety.varietyName ?? plant.variety.speciesEl}</Text> : null}
        <Text style={styles.row}><Text style={styles.label}>{t('tree.health')}: </Text>{HEALTH_EL[plant.healthStatus] ?? plant.healthStatus}</Text>
        {plant.locationAccuracyM != null ? <Text style={styles.label}>GPS ±{Math.round(plant.locationAccuracyM)} m</Text> : null}
        {waiting || plant.localOnly ? <Text style={{ color: colors.warn }}>{t('tree.notSent')}</Text> : null}
      </View>
      <Label>{t('tree.notesEdit')}</Label>
      <Input value={notes} onChangeText={(v) => { setNotes(v); setDirty(true); }} multiline maxLength={5000} />
      <Button title={t('field.save')} onPress={save} disabled={!dirty} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 10 },
  card: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 4 },
  row: { fontSize: 15, color: colors.text },
  label: { color: colors.muted, fontSize: 13 },
  muted: { color: colors.muted, textAlign: 'center', marginTop: 12 },
});
