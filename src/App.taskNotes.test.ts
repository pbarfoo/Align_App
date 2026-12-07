import { describe, it, expect } from 'vitest';
import { habitFromRow, habitToRow } from './App';
import type { Habit } from './data';

describe('task notes', () => {
  it('preserves Radar notes and source identity through an ordinary save or undo', () => {
    const task: Habit = { id: 't1', goalId: 'g1', title: 'Apply', kind: 'task', doneToday: false,
      note: 'Radar fit: 91/100\nSource: https://example.com', sourceRef: 'career-radar:listing', dueDate: '2027-01-15' };
    const row = habitToRow(task, 'user');
    expect(row.note).toBe(task.note);
    expect(row.source_ref).toBe(task.sourceRef);
    expect(habitFromRow(row)).toMatchObject(task);
  });
  it('supports legacy tasks and clearing notes', () => {
    const task = habitFromRow({ id: 't2', goal_id: 'g1', title: 'Apply', kind: 'task' });
    expect(task.note).toBeUndefined();
    expect(habitToRow(task, 'user').note).toBeNull();
  });
});
