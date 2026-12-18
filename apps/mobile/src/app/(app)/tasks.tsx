import * as Crypto from 'expo-crypto';
import { Stack, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { localDate, optimisticTaskCancelled, optimisticTaskDone, taskCancelOp, taskCompleteOp } from '../../core/builders';
import { dueGroup } from '../../core/reminders';
import { useData } from '../../lib/data';
import { t } from '../../lib/i18n';
import { enableReminders, remindersAllowed, rescheduleReminders } from '../../lib/reminders';
import { useSession } from '../../lib/session';
import { ACTIVITY_EL, Button, Notice } from '../../ui/form';
import { SyncBar } from '../../ui/SyncBar';
import { colors, radius } from '../../ui/theme';

const GROUPS = ['overdue', 'today', 'week', 'later'] as const;

export default function Tasks() {
  const { store, org, engine, version, refresh, syncNow } = useData();
  const { session } = useSession();
  const router = useRouter();
  const me = session?.user.id ?? null;
  const [tasks, setTasks] = useState<any[]>([]);
  const [allowed, setAllowed] = useState(true);
  const [denied, setDenied] = useState(false);

  const load = useCallback(async () => {
    if (!store || !org) return;
    const all = await store.listRecords(org.id, 'tasks');
    setTasks(all.filter((x) => x.status === 'open').sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate))));
    setAllowed(await remindersAllowed());
  }, [store, org, me]);
  useEffect(() => void load(), [load, version]);

  async function finish(task: any, record: boolean) {
    if (!org || !engine) return;
    const day = localDate();
    if (record) {
      return router.push({ pathname: '/activity-new', params: { parcelId: task.parcelId ?? '', type: task.activityType ?? '', taskId: task.id } });
    }
    await engine.submit(org.id, taskCompleteOp(Crypto.randomUUID(), task.id, day), optimisticTaskDone(task, day));
    refresh();
    void syncNow();
    if (task.recurrence) Alert.alert(t('tasks.nextAfterSync'));
  }
  async function cancel(task: any) {
    if (!org || !engine) return;
    await engine.submit(org.id, taskCancelOp(Crypto.randomUUID(), task.id), optimisticTaskCancelled(task));
    refresh();
    void syncNow();
  }

  const today = localDate();
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Stack.Screen options={{ title: t('tasks.title') }} />
      <SyncBar />
      <Button title={t('tasks.new')} onPress={() => router.push('/task-new')} />
      {!allowed ? (
        <Button title={t('tasks.remindersOn')} tone="light" onPress={async () => { const ok = await enableReminders(); setDenied(!ok); await load(); if (ok && store && org) await rescheduleReminders(await store.listRecords(org.id, 'tasks'), me).catch(() => undefined); }} />
      ) : null}
      {denied ? <Notice text={t('tasks.remindersDenied')} /> : null}
      {tasks.length === 0 ? <Text style={styles.muted}>{t('tasks.empty')}</Text> : null}
      {GROUPS.map((g) => {
        const items = tasks.filter((x) => dueGroup(x.dueDate, today) === g);
        if (!items.length) return null;
        return (
          <View key={g} style={{ gap: 8 }}>
            <Text style={[styles.section, g === 'overdue' && { color: colors.danger }]}>{t(`tasks.${g}` as any)}</Text>
            {items.map((x) => (
              <View key={x.id} style={styles.card}>
                <Text style={styles.title}>{x.title}</Text>
                <Text style={styles.label}>
                  {String(x.dueDate).split('-').reverse().join('/')}
                  {x.parcelName ? ` · ${x.parcelName}` : ''}
                  {x.activityType ? ` · ${ACTIVITY_EL[x.activityType] ?? x.activityType}` : ''}
                  {x.assignedTo && x.assignedTo === me ? ` · ${t('tasks.mine')}` : ''}
                  {x.localOnly ? ` · ${t('tree.notSent')}` : ''}
                </Text>
                <View style={styles.actions}>
                  <View style={{ flex: 1 }}><Button title={t('tasks.done')} onPress={() => finish(x, false)} /></View>
                  {x.parcelId ? <View style={{ flex: 1 }}><Button title={t('tasks.doneRecord')} tone="light" onPress={() => finish(x, true)} /></View> : null}
                </View>
                <Text style={styles.cancel} onPress={() => cancel(x)}>{t('tasks.cancel')}</Text>
              </View>
            ))}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  section: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: 6 },
  card: { backgroundColor: colors.card, borderRadius: radius, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 8 },
  title: { fontSize: 16, fontWeight: '600', color: colors.text },
  label: { color: colors.muted, fontSize: 13 },
  actions: { flexDirection: 'row', gap: 8 },
  cancel: { color: colors.muted, textDecorationLine: 'underline', fontSize: 13 },
  muted: { color: colors.muted, textAlign: 'center', marginTop: 12 },
});
