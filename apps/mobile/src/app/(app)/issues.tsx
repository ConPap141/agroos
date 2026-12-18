import { Stack } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Upload } from '../../core/builders';
import type { OutboxItem } from '../../core/types';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { removePhotoFile } from '../../lib/photos';
import { ACTIVITY_EL, Button } from '../../ui/form';
import { colors, radius } from '../../ui/theme';

function describe(op: OutboxItem['op']): string {
  const d = (op.data ?? {}) as Record<string, any>;
  switch (op.type) {
    case 'activity.create': return `${d.customType || ACTIVITY_EL[d.type] || d.type} · ${String(d.startedAt).slice(0, 10)}`;
    case 'plant.create': return t('field.newTree');
    case 'task.create': return `${t('tasks.new')}: ${d.title}`;
    case 'task.complete': return t('tasks.done');
    case 'task.cancel': return t('tasks.cancel');
    case 'plant.update': return `${t('tree.notesEdit')}: ${d.notes ?? '—'}`;
    default: return op.type;
  }
}

/** Where the person decides what happens to changes that could not be applied. Nothing here is lost silently. */
export default function Issues() {
  const { store, org, engine, version, refresh, syncNow } = useData();
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [photos, setPhotos] = useState<Upload[]>([]);

  const load = useCallback(async () => {
    if (!store || !org) return;
    setItems((await store.listOutbox(org.id)).filter((i) => i.status !== 'pending'));
    setPhotos((await store.listUploads(org.id)).filter((u) => u.status === 'failed'));
  }, [store, org]);
  useEffect(() => void load(), [load, version]);

  const act = async (fn: () => Promise<void>) => {
    await fn();
    refresh();
    await load();
  };

  const nothing = items.length === 0 && photos.length === 0;
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Stack.Screen options={{ title: t('issues.title') }} />
      {nothing ? <Text style={styles.muted}>{t('issues.none')}</Text> : null}
      {items.map((i) => (
        <View key={i.op.opId} style={styles.card}>
          <Text style={[styles.title, { color: colors.danger }]}>{i.status === 'conflict' ? t('issues.conflict') : t('issues.rejected')}</Text>
          <Text style={styles.label}>{t('issues.mine')}</Text>
          <Text style={styles.row}>{describe(i.op)}</Text>
          {i.status === 'conflict' && i.serverRecord ? (
            <>
              <Text style={styles.label}>{t('issues.server')}</Text>
              <Text style={styles.row}>{i.serverRecord.notes ?? '—'}</Text>
            </>
          ) : null}
          {i.status === 'rejected' && i.lastError ? <Text style={styles.label}>{i.lastError}</Text> : null}
          {i.status === 'conflict' ? (
            <>
              <Button title={t('issues.keepServer')} tone="light" onPress={() => act(() => engine!.resolveConflict(org!.id, i.op.opId, 'keep_server'))} />
              <Button title={t('issues.retry')} onPress={() => act(async () => { await engine!.resolveConflict(org!.id, i.op.opId, 'retry'); void syncNow(); })} />
            </>
          ) : (
            <Button title={t('issues.discard')} tone="danger" onPress={() => act(() => engine!.discard(org!.id, i.op.opId))} />
          )}
          {i.status === 'conflict' ? <Button title={t('issues.discard')} tone="danger" onPress={() => act(() => engine!.discard(org!.id, i.op.opId))} /> : null}
        </View>
      ))}
      {photos.map((u) => (
        <View key={u.id} style={styles.card}>
          <Text style={[styles.title, { color: colors.danger }]}>{t('issues.photoFailed')}</Text>
          {u.lastError ? <Text style={styles.label}>{u.lastError}</Text> : null}
          <Button title={t('issues.photoDiscard')} tone="danger" onPress={() => act(async () => { await store!.removeUpload(org!.id, u.id); removePhotoFile(u.fileUri); })} />
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  card: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 8 },
  title: { fontWeight: '700' },
  row: { fontSize: 15, color: colors.text },
  label: { color: colors.muted, fontSize: 13 },
  muted: { color: colors.muted, textAlign: 'center', marginTop: 12 },
});
