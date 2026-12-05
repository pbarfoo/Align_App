import { useEffect, useRef, useState } from 'react';
import type { Goal } from './data';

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
function demoDate(days: number) { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); }
function formatDate(date: string) { const d = new Date(`${date}T12:00:00`); return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }); }
export type Decision = 'later' | 'dismissed' | 'added';
export type ReviewDecision = { status: Decision; deferredAt?: number };
export type Decisions = Record<string, ReviewDecision | undefined>;

// Sample feed only: the preview never creates real tasks from fictitious listings.
export const sampleOpportunities: Opportunity[] = [
  { id: 'sample-1', title: 'Documentary production grant', organization: 'Independent film funding', category: 'Funding', description: 'Funding to develop and produce an independent documentary. It could cover production costs for the MFA film.', source: 'https://canadacouncil.ca/', assessment: { goalFit: 100, strategicValue: 95, feasibility: 85, timing: 90 }, deadline: demoDate(47), timeline: [{ label: 'Funding decisions', date: demoDate(120) }] },
  { id: 'sample-2', title: 'Sessional instructor — film & media', organization: 'Southern Ontario university', category: 'Teaching', description: 'Teach film production or media studies part-time and build classroom experience alongside production work.', source: 'https://www.uwo.ca/', assessment: { goalFit: 95, strategicValue: 95, feasibility: 80, timing: 85 }, deadline: demoDate(21), timeline: [{ label: 'Teaching begins', date: demoDate(90) }] },
  { id: 'sample-3', title: 'Synthetic media & trust conference', organization: 'Media research symposium', category: 'Academic', description: 'A call for talks on media authenticity. Use a clip from the MFA to show what viewers can verify from a Content Credential.', source: 'https://www.iamcr.org/', assessment: { goalFit: 98, strategicValue: 85, feasibility: 80, timing: 80 }, deadline: demoDate(7), timeline: [{ label: 'Conference', date: demoDate(150) }] },
  { id: 'sample-4', title: 'Creative services manager', organization: 'Higher education', category: 'Employment', description: 'Manage a university media team and take on staff supervision alongside production.', source: 'https://www.universityaffairs.ca/', assessment: { goalFit: 85, strategicValue: 90, feasibility: 75, timing: 75 }, deadline: demoDate(28) },
  { id: 'sample-5', title: 'Documentary filmmaker roundtable', organization: 'Industry networking', category: 'Connections', description: 'Meet filmmakers and researchers to compare how each would verify disputed footage.', source: 'https://docorg.ca/', assessment: { goalFit: 75, strategicValue: 80, feasibility: 90, timing: 65 }, timeline: [{ label: 'Roundtable', date: demoDate(50) }] },
];

function deferOrder(a?: ReviewDecision, b?: ReviewDecision): number {
  return (a?.status === 'later' ? a.deferredAt ?? 0 : -1)
    - (b?.status === 'later' ? b.deferredAt ?? 0 : -1);
}

export function reviewQueue(items: Opportunity[], decisions: Decisions, today: string, archive = false): Opportunity[] {
  return items.filter(o => {
    const available = (!o.sourceStage || o.sourceStage === 'Researching') && (!o.deadline || o.deadline >= today);
    const status = decisions[o.id]?.status;
    const archived = !available || status === 'dismissed' || status === 'added';
    return archived === archive;
  }).sort((a, b) => (archive ? 0 : deferOrder(decisions[a.id], decisions[b.id]))
    || (radarScore(b) ?? -1) - (radarScore(a) ?? -1)
    || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999'));
}

export function readDecisions(key: string): Decisions {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, Decision | ReviewDecision | null>;
    const entries = Object.entries(raw ?? {}).flatMap(([id, value]) => {
      const status = typeof value === 'string' ? value : value?.status;
      if (status !== 'later' && status !== 'dismissed' && status !== 'added') return [];
      const deferredAt = typeof value === 'object' ? value?.deferredAt : undefined;
      return [[id, { status, deferredAt: Number.isFinite(deferredAt) ? deferredAt : undefined }]];
    });
    return Object.fromEntries(entries);
  } catch { return {}; }
}

export function dueSoonQueue(items: Opportunity[], decisions: Decisions, today: string): Opportunity[] {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() + 10);
  const lastDay = cutoff.toISOString().slice(0, 10);
  return items.filter(({ id, deadline, sourceStage }) =>
    (!sourceStage || sourceStage === 'Researching') &&
    (!decisions[id] || decisions[id]?.status === 'later') &&
    !!deadline && deadline >= today && deadline <= lastDay
  ).sort((a, b) => deferOrder(decisions[a.id], decisions[b.id])
    || a.deadline!.localeCompare(b.deadline!)
    || (radarScore(b) ?? -1) - (radarScore(a) ?? -1));
}

function RadarStar({ item, disabled, onToggle }: {
  item: Opportunity; disabled: boolean; onToggle: () => void;
}) {
  return <button type="button" className="radar-star" aria-label={`Star ${item.title}`}
    aria-pressed={Boolean(item.starred)} disabled={disabled} onClick={onToggle}>
    <span aria-hidden="true">{item.starred ? '★' : '☆'}</span>
  </button>;
}

function RadarListRow({ item, status, onOpen, onDismiss, onAdd, onStar, starDisabled }: {
  item: Opportunity; status?: string; onOpen: () => void; onDismiss?: () => void; onAdd?: () => void;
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
        start.current = onDismiss && event.pointerType === 'touch' && event.isPrimary
          ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
      }}
      onPointerMove={event => {
        const origin = start.current;
        if (!origin || origin.id !== event.pointerId) return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        shift(Math.abs(dx) >= 12 && Math.abs(dx) >= 1.5 * Math.abs(dy) ? Math.max(-110, Math.min(110, dx)) : 0);
      }}
      onPointerCancel={() => { start.current = null; shift(0); }}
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
        <small>{[item.organization, status].filter(Boolean).join(' · ')}</small>
        <small className="radar-list-deadline">
          {item.deadline ? <>Due <time dateTime={item.deadline}>{formatDate(item.deadline)}</time></> : 'No deadline recorded'}
        </small>
      </span>
      <span className="radar-list-score">{radarScore(item) ?? '—'}<small>/100</small></span>
    </button>
    <RadarStar item={item} disabled={starDisabled} onToggle={onStar} />
  </div>;
}

export function Radar({ items, decisions, onDecision, goals, onAdd, preview, loading, error, onPreview, onRefresh, onStar }: {
  items: Opportunity[]; decisions: Decisions; onDecision: (id: string, decision?: ReviewDecision) => Promise<boolean>;
  onStar: (id: string, starred: boolean) => Promise<void>;
  goals: Goal[]; onAdd: (o: Opportunity, goalId: string, title: string, dueDate: string) => Promise<void>;
  preview: boolean; loading: boolean; error: string; onPreview: () => void; onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<'new' | 'due' | 'archive'>('new');
  const [view, setView] = useState<'card' | 'list'>('card');
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState<{ goal: string; title: string; date: string } | null>(null);
  const inlineTask = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [demoStars, setDemoStars] = useState<Record<string, boolean>>({});
  const toggleStar = async (item: Opportunity) => {
    if (saving || loading) return;
    if (preview) {
      setDemoStars(previous => ({ ...previous, [item.id]: !item.starred }));
      return;
    }
    setSaving(true);
    try { await onStar(item.id, !item.starred); }
    finally { setSaving(false); }
  };
  const [last, setLast] = useState<{ id: string; previous?: ReviewDecision } | null>(null);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const archive = filter === 'archive';
  const dueSoon = filter === 'due';
  const feed = preview ? items.map(item => ({ ...item, starred: demoStars[item.id] })) : items;
  const queue = dueSoon ? dueSoonQueue(feed, decisions, today) : reviewQueue(feed, decisions, today, archive);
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
    if (next === 'due' || next === 'archive') setView('list');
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
  const begin = (item: Opportunity) => {
    setSelected(item.id);
    setForm({ goal: goals.some(g => g.id === item.suggestedGoalId) ? item.suggestedGoalId! : '', title: `Pursue ${item.title}`, date: item.deadline ?? '' });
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
    <label>Due date<input type="date" value={form.date} disabled={saving} onChange={e => setForm({ ...form, date: e.target.value })} /></label>
    <button className="radar-add" disabled={saving || !form.goal || !form.title.trim()} onClick={submit}>{saving ? 'Adding…' : 'Confirm task'}</button><button disabled={saving} onClick={() => setForm(null)}>Cancel</button>
  </div> : null;
  return <section className="screen radar-screen">
    <div className="eyebrow">Career</div><h1>Opportunity Radar</h1>
    <p className="lede">Discover opportunities aligned with your goals.</p>
    <div className="radar-view"><button className={view === 'card' ? 'selected' : ''} onClick={() => { setView('card'); setForm(null); }}>One at a time</button><button className={view === 'list' ? 'selected' : ''} onClick={() => { setView('list'); setForm(null); }}>List view</button></div>
    <div className="radar-toolbar">
      <button aria-pressed={filter === 'new'} onClick={() => changeFilter('new')} disabled={saving}>New</button>
      <button aria-pressed={dueSoon} onClick={() => changeFilter('due')} disabled={saving}>Due soon</button>
      <button aria-pressed={archive} onClick={() => changeFilter('archive')} disabled={saving}>Archive</button>
      <button onClick={() => { setLast(null); setForm(null); setDemoStars({}); onRefresh(); }} disabled={loading || saving}>{preview ? 'Reset demo' : 'Refresh'}</button>
    </div>
    {preview && <p className="radar-notice">Sample feed · decisions are simulated; no real tasks are created. <button onClick={onPreview}>Exit demo</button></p>}
    {error && !preview && <p className="radar-notice">{error} <button onClick={onPreview}>Try sample feed</button></p>}
    {loading && !preview && items.length === 0 ? <p className="radar-notice">Loading opportunities…</p> : opportunity ? <>
      <div className="radar-progress">{queue.length} {archive ? 'archived' : dueSoon ? 'due in the next 10 days' : 'awaiting review'}</div>
      {view === 'list' ? <div className="radar-list">
        {!archive && <p className="radar-swipe-hint">Swipe left to remove · Swipe right to add a task</p>}
        {queue.map(o => <div key={o.id}>
          <RadarListRow item={o} status={archive ? decisions[o.id]?.status ?? o.sourceStage ?? 'Expired' : undefined}
            onOpen={() => { if (!saving) { setSelected(o.id); setView('card'); setForm(null); } }}
            onDismiss={archive || saving ? undefined : () => decide(o, 'dismissed')}
            onAdd={archive || saving ? undefined : () => begin(o)}
            onStar={() => toggleStar(o)} starDisabled={saving || loading}
          />
          {o.id === formItem?.id && <div className="radar-list-task" ref={inlineTask}>{taskForm}</div>}
        </div>)}
      </div> :
      <article key={opportunity.id} className={opportunity.starred ? 'radar-card starred' : 'radar-card'}>
        <div className="radar-card-head"><div className="eyebrow">{opportunity.category}</div><div className="radar-card-badges"><span className="radar-score">{score ?? '—'}<small>/100</small></span>
          <RadarStar item={opportunity} disabled={saving || loading} onToggle={() => toggleStar(opportunity)} />
        </div></div><h2>{opportunity.title}</h2><p className="radar-org">{opportunity.organization}</p>
        <p className="radar-description">{opportunity.description}</p>
        {timeline.length > 0 && <div className="radar-timeline"><strong>Timeline</strong>{timeline.map((t, i) => <div key={`${t.date}-${i}`}><span>{t.label}</span><time dateTime={t.date}>{formatDate(t.date)}</time></div>)}</div>}
        {opportunity.closingNote && <p className="radar-deadline">Portal timing: {opportunity.closingNote}</p>}
        {archive && <p className="radar-notice">Status: {decisions[opportunity.id]?.status ?? opportunity.sourceStage ?? 'Expired'}</p>}
        {opportunity.source && /^https?:\/\//i.test(opportunity.source) ? <div className="radar-source-wrap"><a className="radar-source" href={opportunity.source} target="_blank" rel="noopener noreferrer">Go to source ↗</a>{preview && <small>Illustrative source · not an actual listing</small>}</div> : <p className="radar-notice">Original source unavailable.</p>}
        {!archive && (taskForm ?? <div className="radar-actions"><button className="radar-add" disabled={saving} onClick={() => begin(opportunity)}>+ Add task</button><button disabled={saving} onClick={() => decide(opportunity, 'later')}>Review later</button><button className="radar-dismiss" disabled={saving} onClick={() => decide(opportunity, 'dismissed')}>Not interested</button></div>)}
      </article>}
    </> : <div className="radar-empty"><h2>You're caught up.</h2><p>{dueSoon ? 'No deadlines in the next 10 days.' : 'New opportunities will appear here.'}</p>{!preview && <button onClick={onPreview}>Try sample feed</button>}</div>}
    {last && <button className="radar-undo" disabled={saving} onClick={undo}>Undo last decision</button>}
  </section>;
}
