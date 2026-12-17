import type { Goal, Habit } from './data';
import { getRecurrenceString } from './data';
import { buildTodayView, getGraceDays, isHabitDoneThisPeriod, isHabitScheduledToday, toDateStr, type StaleTask } from './todayModel';

export type X3Row = {
  id: string; title: string; kind: 'task' | 'habit' | 'goal'; done: boolean;
  dueDate?: string; dueTime?: string; daysOverdue?: number;
  missedDates?: string[]; scheduled?: boolean; cadence?: string;
};
export type X3Section = { heading: string; rows: X3Row[] };
export type X3Today = { version: 1; date: string; generatedAt: string; sections: X3Section[] };

/** A narrow projection: no notes, reflections, Radar, account data or history. */
export function buildX3Today(goals: Goal[], habits: Habit[], stale: StaleTask[] = []): X3Today {
  const view = buildTodayView(goals, habits, stale);
  const action = (h: Habit): X3Row => {
    const done = h.kind === 'task' ? !!h.completed : isHabitDoneThisPeriod(h);
    return {
      id: h.id, title: h.title, kind: h.kind, done,
      ...(h.kind === 'task'
        ? { dueDate: h.dueDate, dueTime: h.dueTime,
            daysOverdue: !done && h.dueDate && h.dueDate < view.today ? view.daysOverdueOf(h) : undefined }
        : { missedDates: done ? [] : getGraceDays(h), scheduled: isHabitScheduledToday(h),
            cadence: getRecurrenceString(h) }),
    };
  };
  const sections: X3Section[] = [];
  const add = (heading: string, rows: X3Row[], always = false) => {
    if (rows.length || always) sections.push({ heading, rows });
  };
  if (view.sprintFocusGoal) add('Sprint: ' + view.sprintFocusGoal.title, view.sprintFocusItems.map(action), true);
  add("Today's tasks", view.focusTasks.map(action));
  const expired = view.expiredGoals.map((g): X3Row => ({
    id: g.id, title: g.title, kind: 'goal', done: false,
    dueDate: toDateStr(new Date(view.goalDeadline(g)!)),
    daysOverdue: Math.max(1, Math.floor((Date.now() - view.goalDeadline(g)!) / 86_400_000)),
  }));
  add('Overdue', [...expired, ...view.pinnedOverdue.map(action)]);
  add('Due today', view.pinnedDueToday.map(action));
  add('Habits today', view.habitsToday.map(action));
  add('Next 7 days', view.upcomingTasks.map(action), true);
  add('Done today', view.doneItems.map(action));
  return { version: 1, date: view.today, generatedAt: new Date().toISOString(), sections };
}

type FloweRow = { title: string; detail: string };
type FlowePage = { heading: string; a?: FloweRow; b?: FloweRow; c?: FloweRow; d?: FloweRow; empty?: string };
export type FloweData = { date: string; synced: string; batch: string; totalRows: number; pages: FlowePage[] };

const bytes = (s: string) => new TextEncoder().encode(s).length;
/** Flowe has a bounded text buffer and a limited glyph repertoire. Full titles stay in the JSON projection. */
function inkText(s: string, limit = 220): string {
  const normalized = s.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[—–]/g, '-')
    .replace(/…/g, '...').replace(/\s+/g, ' ').trim();
  if (bytes(normalized) <= limit) return normalized;
  let out = '';
  for (const char of normalized) {
    if (bytes(out + char) > limit - 3) break;
    out += char;
  }
  return out + '...';
}

function inkRow(row: X3Row): FloweRow {
  const details = [row.done ? 'DONE' : row.kind.toUpperCase()];
  if (row.dueDate) details.push(row.dueDate + (row.dueTime ? ' ' + row.dueTime.slice(0, 5) : ''));
  if (row.daysOverdue) details.push(row.daysOverdue + 'd overdue');
  if (row.missedDates?.length) details.push('Missed ' + row.missedDates.join(', '));
  else if (row.kind === 'habit' && row.scheduled) details.push('Scheduled');
  return { title: inkText(row.title), detail: inkText(details.join(' | '), 120) };
}

/** Pack whole pages into <=8KB data files. No rows are silently discarded.
 *  Larger lists are exposed as multiple batches; firmware must fetch all batches
 *  of one snapshot before publishing a new local cache.
 */
export function floweBatches(snapshot: X3Today): FloweData[] {
  const pages: FlowePage[] = [];
  const keys = ['a', 'b', 'c', 'd'] as const;
  for (const section of snapshot.sections) {
    if (!section.rows.length) {
      // The sprint and upcoming sections are meaningful even when empty.
      pages.push({ heading: inkText(section.heading, 160), empty: 'No items.' });
      continue;
    }
    for (let i = 0; i < section.rows.length; i += keys.length) {
      const page: FlowePage = { heading: inkText(section.heading, 160) };
      section.rows.slice(i, i + keys.length).forEach((r, index) => { page[keys[index]] = inkRow(r); });
      pages.push(page);
    }
  }
  const totalRows = snapshot.sections.reduce((n, s) => n + s.rows.length, 0);
  const make = (batch: string, list: FlowePage[]): FloweData => ({
    date: snapshot.date, synced: snapshot.generatedAt, batch, totalRows, pages: list,
  });
  const groups: FlowePage[][] = [];
  let current: FlowePage[] = [];
  // 20 chars reserved for the label; 7,900 bytes leaves headroom below 8,192.
  for (const page of pages) {
    if (current.length && bytes(JSON.stringify(make('999999999/999999999', [...current, page]))) > 7900) {
      groups.push(current);
      current = [];
    }
    current.push(page);
  }
  groups.push(current);
  const batches = groups.map((list, i) => make((i + 1) + '/' + groups.length, list));
  if (batches.some((batch) => bytes(JSON.stringify(batch)) > 8192)) throw new Error('Flowe payload exceeds limit');
  return batches;
}
