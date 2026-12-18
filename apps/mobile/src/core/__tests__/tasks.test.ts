import { addDays, localDate, optimisticTask, optimisticTaskDone, taskCancelOp, taskCompleteOp, taskCreateOp } from '../builders';
import { dueGroup, MAX_REMINDERS, planReminders } from '../reminders';
import { MemoryStore } from '../store';
import { SyncEngine } from '../sync-engine';
import { FakeServer, makeApi } from './helpers';

const ORG = 'org-1';
const texts = { due: (p: string | null, d: string) => `${p ?? ''} ${d}`.trim() };
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime(); // local time, like the phone

describe('dates in the phone calendar', () => {
  it('adds days across month ends', () => {
    expect(addDays('2026-01-30', 3)).toBe('2026-02-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(localDate(new Date(2026, 4, 3, 23, 59))).toBe('2026-05-03'); // late evening is still that day
  });
});

describe('building task changes', () => {
  it('creates a repeating task and shows it at once', () => {
    const op = taskCreateOp('t1', { title: ' Ψεκασμός ', dueDate: '2026-05-01', parcelId: 'p1', recurrence: { every: 3, unit: 'week' }, notes: '  ' });
    expect(op).toEqual({ type: 'task.create', opId: 't1', data: { title: 'Ψεκασμός', dueDate: '2026-05-01', remindDaysBefore: 1, parcelId: 'p1', recurrence: { every: 3, unit: 'week' } } });
    expect(optimisticTask(op, 'Λόγγος')).toMatchObject({ id: 't1', status: 'open', parcelName: 'Λόγγος', localOnly: true });
  });
  it('completes with the day it was done, and links an activity when there is one', () => {
    expect(taskCompleteOp('o1', 't1', '2026-05-04')).toEqual({ type: 'task.complete', opId: 'o1', targetId: 't1', data: { completedOn: '2026-05-04' } });
    expect(taskCompleteOp('o1', 't1', '2026-05-04', 'a1').data).toEqual({ completedOn: '2026-05-04', activityId: 'a1' });
    expect(optimisticTaskDone({ id: 't1', status: 'open' }, '2026-05-04')).toMatchObject({ status: 'done', completedOn: '2026-05-04' });
    expect(taskCancelOp('o2', 't1', ' βροχή ').data).toEqual({ reason: 'βροχή' });
    expect(taskCancelOp('o2', 't1').data).toEqual({});
  });
});

describe('reminders', () => {
  const open = (id: string, due: string, extra: Record<string, any> = {}) => ({ id, title: id, status: 'open', dueDate: due, remindDaysBefore: 1, ...extra });

  it('fire at 08:00 local time the chosen number of days before the due date', () => {
    const [r] = planReminders([open('a', '2026-05-10', { remindDaysBefore: 2 })], null, at(2026, 5, 1), texts);
    expect(new Date(r.fireAt).getTime()).toBe(new Date(2026, 4, 8, 8, 0).getTime());
  });
  it('skip reminders already in the past, closed tasks, and other people\'s tasks', () => {
    const tasks = [
      open('past', '2026-05-01'),
      open('done', '2026-06-01', { status: 'done' }),
      open('cancelled', '2026-06-01', { status: 'cancelled' }),
      open('theirs', '2026-06-01', { assignedTo: 'someone-else' }),
      open('mine', '2026-06-01', { assignedTo: 'me' }),
      open('free', '2026-06-02'),
    ];
    expect(planReminders(tasks, 'me', at(2026, 5, 5), texts).map((r) => r.taskId)).toEqual(['mine', 'free']);
  });
  it('on the same day, 08:00 that has not come yet still counts', () => {
    expect(planReminders([open('x', '2026-05-05', { remindDaysBefore: 0 })], null, at(2026, 5, 5, 7), texts)).toHaveLength(1);
    expect(planReminders([open('x', '2026-05-05', { remindDaysBefore: 0 })], null, at(2026, 5, 5, 9), texts)).toHaveLength(0);
  });
  it('keep only the nearest ones the phone can hold, in order', () => {
    const many = Array.from({ length: MAX_REMINDERS + 20 }, (_, i) => open(`t${i}`, addDays('2026-06-01', MAX_REMINDERS + 20 - i)));
    const plan = planReminders(many, null, at(2026, 5, 1), texts);
    expect(plan).toHaveLength(MAX_REMINDERS);
    expect(plan.map((r) => r.fireAt)).toEqual([...plan.map((r) => r.fireAt)].sort((a, b) => a - b));
    expect(plan[0].taskId).toBe(`t${MAX_REMINDERS + 19}`);
  });
  it('ignore tasks with a broken date instead of failing', () => {
    expect(planReminders([open('bad', 'tomorrow')], null, 0, texts)).toEqual([]);
  });
  it('groups the list by urgency', () => {
    expect(dueGroup('2026-05-04', '2026-05-05')).toBe('overdue');
    expect(dueGroup('2026-05-05', '2026-05-05')).toBe('today');
    expect(dueGroup('2026-05-12', '2026-05-05')).toBe('week');
    expect(dueGroup('2026-05-13', '2026-05-05')).toBe('later');
  });
});

describe('tasks and sync', () => {
  function setup() {
    const server = new FakeServer();
    const store = new MemoryStore();
    return { server, store, engine: new SyncEngine({ api: makeApi(server), store, deviceId: 'phone', now: () => 5 }) };
  }
  it('sends a task made offline once and keeps the person\'s own change over a pulled copy', async () => {
    const { engine, store, server } = setup();
    const op = taskCreateOp('t1', { title: 'Κλάδεμα', dueDate: '2026-05-01' });
    await engine.submit(ORG, op, optimisticTask(op));
    server.online = false;
    expect((await engine.sync(ORG)).offline).toBe(true);
    server.online = true;
    await engine.sync(ORG);
    await engine.sync(ORG);
    expect([...server.tasks.keys()]).toEqual(['t1']);
    expect((await store.getRecord(ORG, 'tasks', 't1'))?.localOnly).toBeUndefined();
  });
  it('completing offline shows done at once and is sent later', async () => {
    const { engine, store, server } = setup();
    server.tasks.set('t9', { id: 't9', title: 'Ποτισμός', status: 'open', dueDate: '2026-05-01', updatedAt: server.tick() });
    await engine.sync(ORG);
    const task = (await store.getRecord(ORG, 'tasks', 't9'))!;
    await engine.submit(ORG, taskCompleteOp('c1', 't9', '2026-05-02'), optimisticTaskDone(task, '2026-05-02'));
    expect((await store.getRecord(ORG, 'tasks', 't9'))?.status).toBe('done');
    await engine.sync(ORG);
    expect(server.tasks.get('t9').status).toBe('done');
    expect(await store.listOutbox(ORG)).toEqual([]);
  });
  it('a task closed the other way on the server is a conflict, never overwritten', async () => {
    const { engine, store, server } = setup();
    server.tasks.set('t9', { id: 't9', title: 'Ποτισμός', status: 'cancelled', dueDate: '2026-05-01', updatedAt: server.tick() });
    await engine.submit(ORG, taskCompleteOp('c1', 't9', '2026-05-02'));
    await engine.sync(ORG);
    const [item] = await store.listOutbox(ORG, 'conflict');
    expect(item.serverRecord?.status).toBe('cancelled');
    expect((await store.getRecord(ORG, 'tasks', 't9'))?.status).toBe('cancelled');
  });
});
