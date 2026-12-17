import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTodayView } from './todayModel';
import { buildX3Today, floweBatches } from './x3Today';
import type { Goal, Habit } from './data';

const goal = (id: string, extra: Partial<Goal> = {}): Goal => ({
  id, title: 'Goal ' + id, domainId: 'career', valueIndexes: [], horizon: 'ongoing',
  createdAt: Date.parse('2026-07-01T12:00:00'), timeframe: 1, ...extra,
});
const task = (id: string, extra: Partial<Habit> = {}): Habit => ({
  id, title: 'Task ' + id, goalId: 'g', kind: 'task', doneToday: false, ...extra,
});
const habit = (id: string, extra: Partial<Habit> = {}): Habit => ({
  ...task(id), title: 'Habit ' + id, kind: 'habit', recurrence: 'daily',
  startDate: '2026-07-01', completions: [], ...extra,
});
afterEach(() => vi.useRealTimers());
describe('Align X3: shared Today selection', () => {
  it('preserves sprint, flags, overdue cap, due-today, backlog, completion and next seven days', () => {
    vi.setSystemTime(new Date('2026-07-15T12:00:00'));
    const goals = [goal('g', { sprintFocusAt: Date.now() }), goal('child', { parentGoalId: 'g' }),
      goal('paused', { archivedAt: Date.now() }), goal('hidden', { parentGoalId: 'paused' })];
    const actions = [
      task('flag', { dueDate: '2026-07-01', focusDate: '2026-07-16' }),
      ...[1, 2, 3, 4].map((n) => task('late' + n, { dueDate: '2026-07-0' + n })),
      task('due', { dueDate: '2026-07-15', goalId: 'child' }),
      task('future', { dueDate: '2026-07-22' }), task('notnext', { dueDate: '2026-07-23' }),
      task('hidden', { dueDate: '2026-07-15', goalId: 'hidden' }),
      task('complete', { completed: true, completedAt: Date.now() }),
      habit('weekly', { recurrence: 'weekly', startDate: '2026-07-03' }),
      habit('done', { completions: ['2026-07-15'] }),
    ];
    const web = buildTodayView(goals, actions);
    const x3 = buildX3Today(goals, actions);
    const ids = (heading: string) => x3.sections.find(s => s.heading === heading)?.rows.map(r => r.id);
    expect(ids('Sprint: Goal g')).toEqual(web.sprintFocusItems.map(h => h.id));
    expect(ids("Today's tasks")).toEqual(['flag']);
    expect(ids('Overdue')).toEqual(['late1', 'late2', 'late3']);
    expect(ids('Due today')).toEqual(['due']);
    expect(ids('Next 7 days')).toEqual(['future']);
    expect(ids('Done today')).toEqual(['done', 'complete']);
    expect(ids('Habits today')).toContain('weekly');
    expect(x3.sections.find(s => s.heading === 'Habits today')?.rows.find(r => r.id === 'weekly')?.missedDates?.length).toBeGreaterThan(0);
    expect(x3.sections.flatMap(s => s.rows).map(r => r.id)).not.toContain('hidden');
  });
  it('splits large output into bounded batches without dropping rows', () => {
    vi.setSystemTime(new Date('2026-07-15T12:00:00'));
    const actions = Array.from({ length: 100 }, (_, i) => task('t' + i, {
      title: 'A long task ' + i + ' ' + 'x'.repeat(180), dueDate: '2026-07-15',
    }));
    const snapshot = buildX3Today([goal('g')], actions);
    const batches = floweBatches(snapshot);
    expect(batches.length).toBeGreaterThan(1);
    let count = 0;
    for (const batch of batches) {
      expect(new TextEncoder().encode(JSON.stringify(batch)).length).toBeLessThanOrEqual(8192);
      count += batch.pages.flatMap(p => [p.a, p.b, p.c, p.d]).filter(Boolean).length;
    }
    expect(count).toBe(100);
  });
});
