import { addDays, localDate } from './builders';

export interface PlannedReminder {
  taskId: string;
  title: string;
  body: string;
  /** Epoch milliseconds. */
  fireAt: number;
}

/** The phone can hold only so many scheduled notifications (iOS: 64). The nearest ones are kept. */
export const MAX_REMINDERS = 60;
export const REMINDER_HOUR = 8;

/**
 * Which reminders to schedule on the phone, from the tasks it has. Pure, so it is easy to test and works
 * without any connection.
 *  - Only open tasks that are unassigned or assigned to this person.
 *  - A reminder fires at 08:00 local time, `remindDaysBefore` days before the due date.
 *  - Reminders in the past are not scheduled (the list shows overdue work).
 */
export function planReminders(tasks: Record<string, any>[], userId: string | null, now: number, texts: { due: (parcel: string | null, day: string) => string }): PlannedReminder[] {
  const out: PlannedReminder[] = [];
  for (const t of tasks) {
    if (t.status !== 'open') continue;
    if (t.assignedTo && userId && t.assignedTo !== userId) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(t.dueDate))) continue;
    const day = addDays(t.dueDate, -(Number(t.remindDaysBefore) || 0));
    const [y, m, d] = day.split('-').map(Number);
    const fireAt = new Date(y, m - 1, d, REMINDER_HOUR, 0, 0, 0).getTime();
    if (fireAt <= now) continue;
    out.push({ taskId: t.id, title: t.title, body: texts.due(t.parcelName ?? null, t.dueDate), fireAt });
  }
  return out.sort((a, b) => a.fireAt - b.fireAt).slice(0, MAX_REMINDERS);
}

export type DueGroup = 'overdue' | 'today' | 'week' | 'later';

/** For the list: where a task belongs relative to today. */
export function dueGroup(dueDate: string, today: string = localDate()): DueGroup {
  if (dueDate < today) return 'overdue';
  if (dueDate === today) return 'today';
  return dueDate <= addDays(today, 7) ? 'week' : 'later';
}
