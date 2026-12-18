import * as Crypto from 'expo-crypto';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { addDays, optimisticTask, Recurrence, taskCreateOp, localDate } from '../../core/builders';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { ACTIVITY_EL, Button, Chip, Input, Label, Notice } from '../../ui/form';
import { colors } from '../../ui/theme';

const REPEATS: { key: string; label: () => string; rule?: Recurrence }[] = [
  { key: 'none', label: () => t('tasks.repeatNone') },
  { key: '1w', label: () => t('tasks.repeatWeek'), rule: { every: 1, unit: 'week' } },
  { key: '2w', label: () => t('tasks.repeat2Weeks'), rule: { every: 2, unit: 'week' } },
  { key: '3w', label: () => t('tasks.repeat3Weeks'), rule: { every: 3, unit: 'week' } },
  { key: '1m', label: () => t('tasks.repeatMonth'), rule: { every: 1, unit: 'month' } },
  { key: '1y', label: () => t('tasks.repeatYear'), rule: { every: 1, unit: 'year' } },
];
const REMIND: { days: number; label: () => string }[] = [
  { days: 0, label: () => t('tasks.remindDay') },
  { days: 1, label: () => t('tasks.remind1') },
  { days: 2, label: () => t('tasks.remind2') },
  { days: 7, label: () => t('tasks.remind7') },
];

/** Plans a job for later. Saved on the phone and sent when there is a connection. */
export default function NewTask() {
  const { parcelId } = useLocalSearchParams<{ parcelId?: string }>();
  const { store, org, engine, refresh, syncNow } = useData();
  const router = useRouter();
  const [parcel, setParcel] = useState<any>(null);
  const [title, setTitle] = useState('');
  const [type, setType] = useState<string | null>(null);
  const [dueIn, setDueIn] = useState(0);
  const [repeat, setRepeat] = useState('none');
  const [remind, setRemind] = useState(1);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (store && org && parcelId) void store.getRecord(org.id, 'parcels', parcelId).then(setParcel);
  }, [store, org, parcelId]);

  async function save() {
    if (!store || !org || !engine) return;
    if (!title.trim()) return setError(t('tasks.needsTitle'));
    setSaving(true);
    const op = taskCreateOp(Crypto.randomUUID(), {
      title, dueDate: addDays(localDate(), dueIn), parcelId: parcel?.id, activityType: type ?? undefined, notes,
      remindDaysBefore: remind, recurrence: REPEATS.find((r) => r.key === repeat)?.rule,
    });
    await engine.submit(org.id, op, optimisticTask(op, parcel?.name));
    refresh();
    void syncNow();
    Alert.alert(t('field.saved'));
    router.back();
  }

  return (
    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: t('tasks.new') }} />
      {parcel ? <Text style={styles.parcel}>{parcel.name}</Text> : null}
      <Label>{t('tasks.name')}</Label>
      <Input value={title} onChangeText={setTitle} maxLength={200} />
      <Label>{t('field.type')}</Label>
      <View style={styles.wrap}>
        {Object.keys(ACTIVITY_EL).map((k) => <Chip key={k} title={ACTIVITY_EL[k]} selected={type === k} onPress={() => setType(type === k ? null : k)} />)}
      </View>
      <Label>{t('tasks.due')}</Label>
      <View style={styles.wrap}>
        {[[0, t('field.today')], [1, t('tasks.tomorrow')], [7, t('tasks.inWeek')], [14, t('tasks.inTwoWeeks')]].map(([n, label]) => (
          <Chip key={String(n)} title={label as string} selected={dueIn === n} onPress={() => setDueIn(n as number)} />
        ))}
      </View>
      <Text style={styles.muted}>{addDays(localDate(), dueIn).split('-').reverse().join('/')}</Text>
      <Label>{t('tasks.repeat')}</Label>
      <View style={styles.wrap}>{REPEATS.map((r) => <Chip key={r.key} title={r.label()} selected={repeat === r.key} onPress={() => setRepeat(r.key)} />)}</View>
      <Label>{t('tasks.remind')}</Label>
      <View style={styles.wrap}>{REMIND.map((r) => <Chip key={r.days} title={r.label()} selected={remind === r.days} onPress={() => setRemind(r.days)} />)}</View>
      <Label>{t('field.notes')}</Label>
      <Input value={notes} onChangeText={setNotes} multiline maxLength={2000} />
      {error ? <Notice text={error} tone="danger" /> : null}
      <Button title={t('field.save')} onPress={save} disabled={saving} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 10 },
  parcel: { fontSize: 18, fontWeight: '700', color: colors.text },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  muted: { color: colors.muted },
});
