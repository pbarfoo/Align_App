import { describe, expect, it } from 'vitest';
import { calendarMonthDays, shiftCalendarMonth } from './CalendarDatePicker';

describe('calendar date picker', () => {
  it('aligns days with weekdays and includes every day', () => {
    const days = calendarMonthDays('2026-12');
    expect(days.slice(0, 4)).toEqual([null, null, '2026-12-01', '2026-12-02']);
    expect(days[days.length - 1]).toBe('2026-12-31');
    expect(days.filter(Boolean)).toHaveLength(31);
  });
  it('handles leap years and month boundaries', () => {
    expect(calendarMonthDays('2028-02').filter(Boolean)).toHaveLength(29);
    expect(calendarMonthDays('2027-02').filter(Boolean)).toHaveLength(28);
    expect(shiftCalendarMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftCalendarMonth('2027-01', -1)).toBe('2026-12');
  });
});
