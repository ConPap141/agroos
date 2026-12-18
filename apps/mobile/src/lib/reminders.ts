import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { planReminders } from '../core/reminders';
import { t } from './i18n';

const CHANNEL = 'tasks';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

export async function remindersAllowed(): Promise<boolean> {
  return (await Notifications.getPermissionsAsync()).granted;
}

/** Asks the person once; returns whether reminders can be shown. */
export async function enableReminders(): Promise<boolean> {
  if (await remindersAllowed()) return true;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/**
 * Replaces everything scheduled with what the current tasks call for. Runs on the phone itself, so reminders
 * arrive with no signal at all. Safe to call after every change or sync.
 */
export async function rescheduleReminders(tasks: Record<string, any>[], userId: string | null): Promise<number> {
  if (!(await remindersAllowed())) return 0;
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL, { name: t('tasks.channel'), importance: Notifications.AndroidImportance.DEFAULT });
  }
  await Notifications.cancelAllScheduledNotificationsAsync();
  const plan = planReminders(tasks, userId, Date.now(), { due: (parcel, day) => [parcel, day.split('-').reverse().join('/')].filter(Boolean).join(' · ') });
  for (const r of plan) {
    await Notifications.scheduleNotificationAsync({
      content: { title: r.title, body: r.body, data: { taskId: r.taskId } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(r.fireAt), channelId: CHANNEL },
    });
  }
  return plan.length;
}
