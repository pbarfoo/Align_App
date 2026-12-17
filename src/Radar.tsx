import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Goal } from './data';
import { CalendarDatePicker } from './CalendarDatePicker';

export type Opportunity = {
  id: string; title: string; organization: string; category: string;
  description: string; deadline?: string; source?: string;
  suggestedGoalId?: string;
  assessment?: Assessment;
  timeline?: { label: string; date: string }[];
  portalFit?: number;
  sourceStage?: string;
  closingNote?: string;
  starred?: boolean;
  addedAt?: string;
};
export type Assessment = { goalFit: number; strategicValue: number; feasibility: number; timing: number };
const scoreWeights = [['goalFit', 40], ['strategicValue', 25], ['feasibility', 20], ['timing', 15]] as const;
export function opportunityScore(assessment?: Assessment): number | undefined {
  if (!assessment || scoreWeights.some(([key]) => !Number.isFinite(assessment[key]) || assessment[key] < 0 || assessment[key] > 100)) return undefined;
  return Math.round(scoreWeights.reduce((sum, [key, weight]) => sum + assessment[key] * weight / 100, 0));
}
export function radarScore(o?: Opportunity): number | undefined {
  if (!o) return undefined;
  if (typeof o.portalFit === 'number' && Number.isFinite(o.portalFit) && o.portalFit >= 0 && o.portalFit <= 100) return o.portalFit;
  return opportunityScore(o.assessment);
}
function formatDate(date: string) { const d = new Date(`${date}T12:00:00`); return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }); }
export type Decision = 'later' | 'dismissed' | 'added';
export type ReviewDecision = { status: Decision; deferredAt?: number };
export type Decisions = Record<string, ReviewDecision | undefined>;
type RadarSort = 'review' | 'score' | 'date' | 'added';

function deferOrder(a?: ReviewDecision, b?: ReviewDecision): number {
  return (a?.status === 'later' ? a.deferredAt ?? 0 : -1)
    - (b?.status === 'later' ? b.deferredAt ?? 0 : -1);
}

function compareRadar(a: Opportunity, b: Opportunity, decisions: Decisions, sort: RadarSort, byDate: number, dueSoon = false) {
  // A real deferral is a queue action, not a sort choice. Imported "later"
  // decisions without a timestamp have not been explicitly deferred.
  const deferred = (decision?: ReviewDecision) =>
    decision?.status === 'later' ? decision.deferredAt ?? -1 : -1;
  const byDeferral = deferred(decisions[a.id]) - deferred(decisions[b.id]);
  if (byDeferral) return byDeferral;
  const byScore = (radarScore(b) ?? -1) - (radarScore(a) ?? -1);
  if (sort === 'added') {
    const aAdded = Date.parse(a.addedAt ?? '') || 0;
    const bAdded = Date.parse(b.addedAt ?? '') || 0;
    return bAdded - aAdded || a.id.localeCompare(b.id);
  }
  if (sort === 'score') return byScore || byDate;
  if (sort === 'date') return byDate || byScore;

  return deferOrder(decisions[a.id], decisions[b.id]) || (dueSoon ? byDate || byScore : byScore || byDate);
}

export function reviewQueue(items: Opportunity[], decisions: Decisions, today: string, sort: RadarSort = 'review'): Opportunity[] {
  return items.filter(o => {
    const available = (!o.sourceStage || o.sourceStage === 'Researching') && (!o.deadline || o.deadline >= today);
    const status = decisions[o.id]?.status;
    return available && status !== 'dismissed' && status !== 'added';
  }).sort((a, b) => compareRadar(a, b, decisions, sort, (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999')));
}

const radarGroups = [
  ['jobs', 'Jobs'],
  ['teaching', 'Teaching'],
  ['funding', 'Funding'],
  ['academic', 'Conferences & calls'],
  ['film', 'Festivals & labs'],
  ['connections', 'Networking'],
  ['other', 'Other'],
] as const;

function categoryKey(item: Opportunity): typeof radarGroups[number][0] {
  const category = item.category.trim().toLowerCase();
  if (/^teaching\b/.test(category)) return 'teaching';
  if (/^job\b|^employment\b/.test(category)) return 'jobs';
  if (/funding|grant|scholarship|award|credits|in-kind|travel & pd/.test(category)) return 'funding';
  if (/academic|conference|call for proposals/.test(category)) return 'academic';
  if (/festival|film lab/.test(category)) return 'film';
  if (/networking|connection|partnership/.test(category)) return 'connections';
  return 'other';
}

export function radarCategoryOptions(items: Opportunity[], queue: Opportunity[]) {
  const available = new Set(items.map(categoryKey));
  return radarGroups.filter(([key]) => available.has(key)).map(([key, label]) => ({
    key, label, count: queue.filter(item => categoryKey(item) === key).length,
  }));
}

export function filterRadarCategory(items: Opportunity[], category: string | null) {
  return category === null ? items : items.filter(item => categoryKey(item) === category);
}

const dueSoonDays = 30;

export function dueSoonQueue(items: Opportunity[], decisions: Decisions, today: string, sort: RadarSort = 'review'): Opportunity[] {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() + dueSoonDays);
  const lastDay = cutoff.toISOString().slice(0, 10);
  return items.flatMap(item => {
    const { id, deadline, sourceStage } = item;
    const decision = decisions[id];
    if ((sourceStage && sourceStage !== 'Researching') ||
        (decision && decision.status !== 'later') ||
        (deadline && deadline < today)) return [];
    const due = nextRadarDate(item, today);
    return due && due.date <= lastDay ? [{ item, date: due.date }] : [];
  }).sort((a, b) => compareRadar(a.item, b.item, decisions, sort, a.date.localeCompare(b.date), true))
    .map(({ item }) => item);
}

function nextRadarDate(item: Opportunity, today: string) {
  const dates = item.deadline ? [{ label: 'Application deadline', date: item.deadline }] : [];
  for (const entry of item.timeline ?? []) {
    if (/deadline|cutoff|review (starts|begins)|priority date/i.test(entry.label)) dates.push(entry);
  }
  return dates.filter(entry => /^\d{4}-\d{2}-\d{2}$/.test(entry.date) && entry.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
}

function RadarStar({ item, disabled, onToggle }: {
  item: Opportunity; disabled: boolean; onToggle: () => void;
}) {
  return <button type="button" className="radar-star" aria-label={`Star ${item.title}`}
    aria-pressed={Boolean(item.starred)} disabled={disabled} onClick={onToggle}>
    <span aria-hidden="true">{item.starred ? '★' : '☆'}</span>
  </button>;
}

export function radarSwipeDecision(dx: number, dy: number): 'later' | 'dismissed' | undefined {
  return Math.abs(dx) >= 72 && Math.abs(dx) >= 1.5 * Math.abs(dy) ? (dx < 0 ? 'dismissed' : 'later') : undefined;
}

function SwipeCard({ children, starred, onLater, onDismiss }: { children: ReactNode; starred?: boolean; onLater?: () => void; onDismiss?: () => void }) {
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  const [offset, setOffset] = useState(0);
  const enabled = !!onLater || !!onDismiss;
  const reset = () => { origin.current = null; setOffset(0); };
  return <div className="radar-card-swipe" data-direction={offset < 0 ? 'left' : offset > 0 ? 'right' : undefined}>
    <div className="radar-card-swipe-labels" aria-hidden="true"><span>Review later</span><span>Remove</span></div>
    <article className={`radar-card${starred ? ' starred' : ''}${enabled ? ' swipeable-card' : ''}`} style={{ transform: `translateX(${offset}px)` }}
      tabIndex={enabled ? 0 : undefined} aria-label={enabled ? 'Opportunity card. Left arrow: Remove. Right arrow: Review later.' : undefined}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || !enabled) return;
        const action = event.key === 'ArrowLeft' ? onDismiss : event.key === 'ArrowRight' ? onLater : undefined;
        if (action) { event.preventDefault(); action(); }
      }}
      onPointerDown={event => {
        if (!enabled || !event.isPrimary || event.button !== 0 || (event.target as HTMLElement).closest('button,a,input,select,textarea,label,[role="button"]')) return;
        origin.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = origin.current;
        if (!start || start.id !== event.pointerId) return;
        const dx = event.clientX - start.x, dy = event.clientY - start.y;
        setOffset((dx < 0 ? onDismiss : onLater) && Math.abs(dx) >= 12 && Math.abs(dx) >= 1.5 * Math.abs(dy) ? Math.max(-150, Math.min(150, dx)) : 0);
      }}
      onPointerCancel={reset} onLostPointerCapture={reset}
      onPointerUp={event => {
        const start = origin.current;
        reset();
        if (!enabled || !start || start.id !== event.pointerId) return;
        const decision = radarSwipeDecision(event.clientX - start.x, event.clientY - start.y);
        if (decision === 'later') onLater?.();
        if (decision === 'dismissed') onDismiss?.();
      }}>{children}</article>
  </div>;
}

function RadarListRow({ item, due, onOpen, onDismiss, onAdd, onStar, starDisabled }: {
  item: Opportunity; due?: { label: string; date: string };
  onOpen: () => void; onDismiss?: () => void; onAdd?: () => void;
  onStar: () => void; starDisabled: boolean;
}) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const row = useRef<HTMLDivElement>(null);
  const shift = (dx: number) => {
    row.current?.style.setProperty('--swipe-offset', `${dx}px`);
    if (row.current) row.current.dataset.swipe = dx < 0 ? 'remove' : dx > 0 ? 'add' : '';
  };
  return <div className={item.starred ? 'radar-swipe-row starred' : 'radar-swipe-row'} ref={row}>
    {onDismiss && <div className="radar-swipe-labels" aria-hidden="true"><span>Add task</span><span>Remove</span></div>}
    <button type="button" className={onDismiss ? 'radar-list-row swipeable' : 'radar-list-row'}
      onPointerDown={event => {
        swiped.current = false;
        start.current = onDismiss && event.button === 0 && event.isPrimary
          ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
        if (start.current) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const origin = start.current;
        if (!origin || origin.id !== event.pointerId) return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        if (Math.abs(dx) >= 12 && Math.abs(dx) >= 1.5 * Math.abs(dy)) swiped.current = true;
        shift(Math.abs(dx) >= 12 && Math.abs(dx) >= 1.5 * Math.abs(dy) ? Math.max(-110, Math.min(110, dx)) : 0);
      }}
      onPointerCancel={() => { start.current = null; shift(0); }}
      onLostPointerCapture={() => { start.current = null; shift(0); }}
      onPointerUp={event => {
        const origin = start.current;
        start.current = null;
        shift(0);
        if (!origin || origin.id !== event.pointerId) return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        if (Math.abs(dx) < 56 || Math.abs(dx) < 1.5 * Math.abs(dy)) return;
        const action = dx < 0 ? onDismiss : onAdd;
        if (!action) return;
        swiped.current = true;
        action();
      }}
      onClick={event => {
        if (event.detail !== 0 && swiped.current) { swiped.current = false; return; }
        onOpen();
      }}>
      <span>
        <span className="eyebrow">{item.category}</span>
        <strong>{item.title}</strong>
        <small>{item.organization}</small>
        <small className="radar-list-deadline">
          {due ? <>{due.label}: <time dateTime={due.date}>{formatDate(due.date)}</time></>
            : item.deadline ? <>Due <time dateTime={item.deadline}>{formatDate(item.deadline)}</time></>
            : 'No deadline recorded'}
        </small>
      </span>
      <span className="radar-list-score">{radarScore(item) ?? '—'}<small>/100</small></span>
    </button>
    <RadarStar item={item} disabled={starDisabled} onToggle={onStar} />
  </div>;
}

export function Radar({ items, decisions, onDecision, onRemove, goals, onAdd, loading, error, onStar }: {
  items: Opportunity[]; decisions: Decisions; onDecision: (id: string, decision?: ReviewDecision) => Promise<boolean>;
  onStar: (id: string, starred: boolean) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  goals: Goal[]; onAdd: (o: Opportunity, goalId: string, title: string, dueDate: string) => Promise<void>;
  loading: boolean; error: string;
}) {
  const [filter, setFilter] = useState<'new' | 'due'>('new');
  const [sortOverride, setSortOverride] = useState<RadarSort | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [view, setView] = useState<'card' | 'list'>('card');
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState<{ goal: string; title: string; date: string } | null>(null);
  const inlineTask = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const toggleStar = async (item: Opportunity) => {
    if (saving || loading) return;
    setSaving(true);
    try { await onStar(item.id, !item.starred); }
    finally { setSaving(false); }
  };
  const [last, setLast] = useState<{ id: string; previous?: ReviewDecision } | null>(null);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const dueSoon = filter === 'due';
  const sort = sortOverride ?? (dueSoon ? 'review' : 'added');
  const statusQueue = dueSoon ? dueSoonQueue(items, decisions, today, sort) : reviewQueue(items, decisions, today, sort);
  const categories = radarCategoryOptions(items, statusQueue);
  const activeCategory = categories.some(c => c.key === category) ? category : null;
  const queue = filterRadarCategory(statusQueue, activeCategory);
  const opportunity = queue.find(o => o.id === selected) ?? queue[0];
  const formItem = form && opportunity?.id === selected ? opportunity : undefined;
  const formItemId = formItem?.id;
  useEffect(() => {
    if (formItemId && view === 'list') inlineTask.current?.scrollIntoView({ block: 'nearest' });
  }, [formItemId, view]);
  const score = radarScore(opportunity);
  const timeline = opportunity ? [...(opportunity.deadline ? [{ label: 'Application deadline', date: opportunity.deadline }] : []), ...(opportunity.timeline ?? [])].sort((a, b) => a.date.localeCompare(b.date)) : [];
  const changeFilter = (next: typeof filter) => {
    setFilter(next);
    if (next === 'due') setView('list');
    setSelected(null);
    setForm(null);
  };
  const decide = async (item: Opportunity, status: Decision) => {
    const previous = decisions[item.id];
    const decision: ReviewDecision = { status };
    if (status === 'later') {
      const latest = Object.values(decisions).reduce((time, entry) => Math.max(time, entry?.deferredAt ?? 0), 0);
      decision.deferredAt = Math.max(Date.now(), latest + 1);
    }
    setSaving(true);
    try {
      if (await onDecision(item.id, decision)) {
        setLast({ id: item.id, previous });
        setSelected(null);
        setForm(null);
      }
    } finally { setSaving(false); }
  };
  const undo = async () => {
    if (!last) return;
    setSaving(true);
    try {
      if (await onDecision(last.id, last.previous)) {
        setLast(null);
        setForm(null);
      }
    } finally { setSaving(false); }
  };
  const remove = async (item: Opportunity) => {
    if (saving || !window.confirm(`Remove “${item.title}” from Radar? A future search can add it again.`)) return;
    setSaving(true);
    try {
      await onRemove(item.id);
      setLast(null);
      setSelected(null);
      setForm(null);
    } catch { /* Parent reports the failure. */ }
    finally { setSaving(false); }
  };
  const begin = (item: Opportunity) => {
    setSelected(item.id);
    setForm({ goal: goals.some(g => g.id === item.suggestedGoalId) ? item.suggestedGoalId! : '', title: `Apply for ${item.title}`, date: item.deadline ?? '' });
  };
  const submit = async () => {
    if (!formItem || !form || !form.goal || !form.title.trim() || saving) return;
    setSaving(true);
    try { await onAdd(formItem, form.goal, form.title.trim(), form.date); setForm(null); setLast(null); setSelected(null); }
    catch { /* Parent reports failure; retain the form for retry. */ }
    finally { setSaving(false); }
  };
  const goalLabel = (g: Goal) => {
    const parent = goals.find(p => p.id === g.parentGoalId);
    return parent ? `${parent.title} › ${g.title}` : g.title;
  };
  const taskForm = form && formItem ? <div className="radar-form">
    <label>Goal or sub-goal<select value={form.goal} disabled={saving} onChange={e => setForm({ ...form, goal: e.target.value })}><option value="">Choose a Career goal</option>{goals.map(g => <option key={g.id} value={g.id}>{goalLabel(g)}</option>)}</select></label>
    <label>Task<input value={form.title} disabled={saving} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
    <CalendarDatePicker key={formItem.id} today={today} value={form.date} disabled={saving} onChange={date => setForm({ ...form, date })} />
    <button className="radar-add" disabled={saving || !form.goal || !form.title.trim()} onClick={submit}>{saving ? 'Adding…' : 'Confirm task'}</button><button disabled={saving} onClick={() => setForm(null)}>Cancel</button>
  </div> : null;
  return <section className="screen radar-screen">
    <div className="eyebrow">Career</div><h1>Opportunity Radar</h1>
    <p className="lede">Discover opportunities aligned with your goals.</p>
    <div className="radar-view"><button className={view === 'card' ? 'selected' : ''} onClick={() => { setView('card'); setForm(null); }}>One at a time</button><button className={view === 'list' ? 'selected' : ''} onClick={() => { setView('list'); setForm(null); }}>List view</button></div>
    <div className="radar-toolbar">
      <button aria-pressed={filter === 'new'} onClick={() => changeFilter('new')} disabled={saving}>New</button>
      <button aria-pressed={dueSoon} onClick={() => changeFilter('due')} disabled={saving}>Due soon</button>
    </div>
    {categories.length > 0 && <div className="radar-categories" role="group" aria-label="Opportunity type">
      <button type="button" aria-pressed={activeCategory === null} disabled={saving} onClick={() => { setCategory(null); setSelected(null); setForm(null); }}>All <span>{statusQueue.length}</span></button>
      {categories.filter(c => c.count > 0 || activeCategory === c.key).map(c => <button key={c.key} type="button" aria-pressed={activeCategory === c.key} disabled={saving} onClick={() => { setCategory(c.key); setSelected(null); setForm(null); }}>{c.label} <span>{c.count}</span></button>)}
    </div>}
    <label className="radar-sort">Sort by
      <select value={sort} disabled={saving} onChange={event => {
        const value = event.target.value;
        setSortOverride(value === 'added' || value === 'score' || value === 'date' ? value : 'review');
        if (!form) setSelected(null);
      }}>
        <option value="added">Newest added</option>
        <option value="review">Review order</option>
        <option value="score">Highest score</option>
        <option value="date">Earliest deadline</option>
      </select>
    </label>
    {error ? <p className="radar-notice" role="alert">{error}</p> : loading && items.length === 0 ? <p className="radar-notice">Loading opportunities…</p> : opportunity ? <>
      <div className="radar-progress">{queue.length} {dueSoon ? `due in the next ${dueSoonDays} days` : 'awaiting review'}</div>
      {view === 'list' ? <div className="radar-list">
        <p className="radar-swipe-hint">Drag left to remove · Drag right to add a task</p>
        {queue.map(o => <div key={o.id}>
          <RadarListRow item={o} due={dueSoon ? nextRadarDate(o, today) : undefined}
            onOpen={() => { if (!saving) { setSelected(o.id); setView('card'); setForm(null); } }}
            onDismiss={saving ? undefined : () => void remove(o)}
            onAdd={saving ? undefined : () => begin(o)}
            onStar={() => toggleStar(o)} starDisabled={saving || loading}
          />
          {o.id === formItem?.id && <div className="radar-list-task" ref={inlineTask}>{taskForm}</div>}
        </div>)}
      </div> :
      <SwipeCard key={opportunity.id} starred={opportunity.starred} onLater={!saving && !loading && !formItem ? () => decide(opportunity, 'later') : undefined} onDismiss={!saving && !loading && !formItem ? () => void remove(opportunity) : undefined}>
        <div className="radar-card-head"><div className="eyebrow">{opportunity.category}</div><div className="radar-card-badges"><span className="radar-score">{score ?? '—'}<small>/100</small></span>
          <RadarStar item={opportunity} disabled={saving || loading} onToggle={() => toggleStar(opportunity)} />
        </div></div><h2>{opportunity.title}</h2><p className="radar-org">{opportunity.organization}</p>
        <p className="radar-description">{opportunity.description}</p>
        {timeline.length > 0 && <div className="radar-timeline"><strong>Timeline</strong>{timeline.map((t, i) => <div key={`${t.date}-${i}`}><span>{t.label}</span><time dateTime={t.date}>{formatDate(t.date)}</time></div>)}</div>}
        {opportunity.closingNote && <p className="radar-deadline">Portal timing: {opportunity.closingNote}</p>}
        {opportunity.source && /^https?:\/\//i.test(opportunity.source) ? <div className="radar-source-wrap"><a className="radar-source" href={opportunity.source} target="_blank" rel="noopener noreferrer">Go to source ↗</a></div> : <p className="radar-notice">Original source unavailable.</p>}
        {taskForm ?? <div className="radar-actions"><button className="radar-add" disabled={saving} onClick={() => begin(opportunity)}>+ Add task</button></div>}
      {!formItem && <div className="radar-actions"><button disabled={saving || loading} onClick={() => void remove(opportunity)}>← Remove</button><button disabled={saving || loading} onClick={() => decide(opportunity, 'later')}>Review later →</button></div>}
      </SwipeCard>}
    </> : <div className="radar-empty"><h2>{activeCategory ? 'No matching opportunities.' : "You're caught up."}</h2><p>{activeCategory ? 'Choose another type or select All.' : dueSoon ? `No deadlines in the next ${dueSoonDays} days.` : 'New opportunities will appear here.'}</p></div>}
    {last && <button className="radar-undo" disabled={saving} onClick={undo}>Undo last decision</button>}
  </section>;
}
