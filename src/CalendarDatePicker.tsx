import { useId, useState } from 'react';

export function calendarMonthDays(month: string): (string | null)[] {
  const [year, monthNumber] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, monthNumber - 1, 1));
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return [...Array<null>(first.getUTCDay()).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
}

export function shiftCalendarMonth(month: string, offset: number): string {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
}

const formatDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { dateStyle: 'long', timeZone: 'UTC' });

export function CalendarDatePicker({ value, today, disabled, onChange }: {
  value: string; today: string; disabled?: boolean; onChange: (date: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState((value || today).slice(0, 7));
  const id = useId();
  const monthLabel = new Date(`${month}-01T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const choose = (date: string) => { onChange(date); setOpen(false); };
  return <div className="calendar-date-picker">
    <span className="date-field-label">Due date</span>
    <button type="button" className="calendar-date-trigger" aria-label={`Due date: ${value ? formatDay(value) : 'Choose date'}`} aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => {
      if (!open) setMonth((value || today).slice(0, 7));
      setOpen(!open);
    }}><span className="calendar-date-label"><svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18"/></svg>{value ? formatDay(value) : 'Choose date'}</span><span aria-hidden="true">{open ? '▴' : '▾'}</span></button>
    {open && <div className="calendar-panel" id={id} role="group" aria-label="Choose due date">
      <div className="calendar-month-nav">
        <button type="button" aria-label="Previous month" disabled={disabled} onClick={() => setMonth(shiftCalendarMonth(month, -1))}>‹</button>
        <strong aria-live="polite">{monthLabel}</strong>
        <button type="button" aria-label="Next month" disabled={disabled} onClick={() => setMonth(shiftCalendarMonth(month, 1))}>›</button>
      </div>
      <div className="calendar-days">
        {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(day => <span className="calendar-weekday" key={day}>{day}</span>)}
        {calendarMonthDays(month).map((day, index) => day ? <button type="button" key={day} className="calendar-day" aria-label={formatDay(day)} aria-pressed={day === value} aria-current={day === today ? 'date' : undefined} disabled={disabled} onClick={() => choose(day)}>{Number(day.slice(-2))}</button> : <span key={`empty-${index}`} aria-hidden="true" />)}
      </div>
      <div className="calendar-shortcuts"><button type="button" disabled={disabled} onClick={() => choose(today)}>Today</button><button type="button" disabled={disabled} onClick={() => choose('')}>No due date</button></div>
    </div>}
  </div>;
}
