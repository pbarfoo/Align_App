import { useEffect, useRef, useState } from 'react';
import type { Goal } from './data';

export type Opportunity = {
  id: string; title: string; organization: string; category: string;
  description: string; deadline?: string; source?: string;
  suggestedGoalId?: string;
  assessment?: Assessment;
  timeline?: { label: string; date: string }[];
  portalFit?: number;
  portalAssessment?: Record<string, number>;
  sourceStage?: string;
  closingNote?: string;
};
export type Assessment = { goalFit: number; strategicValue: number; feasibility: number; timing: number };
export const scoreFactors = [ ['goalFit', 'Goal fit', 40], ['strategicValue', 'Strategic value', 25], ['feasibility', 'Feasibility', 20], ['timing', 'Timing', 15] ] as const;
export function opportunityScore(assessment?: Assessment): number | undefined {
  if (!assessment || scoreFactors.some(([key]) => !Number.isFinite(assessment[key]) || assessment[key] < 0 || assessment[key] > 100)) return undefined;
  return Math.round(scoreFactors.reduce((sum, [key, , weight]) => sum + assessment[key] * weight / 100, 0));
}
export function radarScore(o?: Opportunity): number | undefined {
  if (!o) return undefined;
  if (typeof o.portalFit === 'number' && Number.isFinite(o.portalFit) && o.portalFit >= 0 && o.portalFit <= 100) return o.portalFit;
  return opportunityScore(o.assessment);
}
function demoDate(days: number) { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); }
function formatDate(date: string) { const d = new Date(`${date}T12:00:00`); return Number.isNaN(d.getTime()) ? date : d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }); }
export type Decision = 'later' | 'dismissed' | 'added';
export type Decisions = Record<string, Decision>;

// Sample feed only: the preview never creates real tasks from fictitious listings.
export const sampleOpportunities: Opportunity[] = [
  { id: 'sample-1', title: 'Documentary production grant', organization: 'Independent film funding', category: 'Funding', description: 'Funding to develop and produce an independent documentary. It could cover production costs for the MFA film.', source: 'https://canadacouncil.ca/', assessment: { goalFit: 100, strategicValue: 95, feasibility: 85, timing: 90 }, deadline: demoDate(47), timeline: [{ label: 'Funding decisions', date: demoDate(120) }] },
  { id: 'sample-2', title: 'Sessional instructor — film & media', organization: 'Southern Ontario university', category: 'Teaching', description: 'Teach film production or media studies part-time and build classroom experience alongside production work.', source: 'https://www.uwo.ca/', assessment: { goalFit: 95, strategicValue: 95, feasibility: 80, timing: 85 }, deadline: demoDate(21), timeline: [{ label: 'Teaching begins', date: demoDate(90) }] },
  { id: 'sample-3', title: 'Synthetic media & trust conference', organization: 'Media research symposium', category: 'Academic', description: 'A call for talks on media authenticity. Use a clip from the MFA to show what viewers can verify from a Content Credential.', source: 'https://www.iamcr.org/', assessment: { goalFit: 98, strategicValue: 85, feasibility: 80, timing: 80 }, deadline: demoDate(7), timeline: [{ label: 'Conference', date: demoDate(150) }] },
  { id: 'sample-4', title: 'Creative services manager', organization: 'Higher education', category: 'Employment', description: 'Manage a university media team and take on staff supervision alongside production.', source: 'https://www.universityaffairs.ca/', assessment: { goalFit: 85, strategicValue: 90, feasibility: 75, timing: 75 }, deadline: demoDate(28) },
  { id: 'sample-5', title: 'Documentary filmmaker roundtable', organization: 'Industry networking', category: 'Connections', description: 'Meet filmmakers and researchers to compare how each would verify disputed footage.', source: 'https://docorg.ca/', assessment: { goalFit: 75, strategicValue: 80, feasibility: 90, timing: 65 }, timeline: [{ label: 'Roundtable', date: demoDate(50) }] },
];

export function reviewQueue(items: Opportunity[], decisions: Decisions, later: boolean, today: string, archive = false): Opportunity[] {
  return items.filter(o => {
    const available = (!o.sourceStage || o.sourceStage === 'Researching') && (!o.deadline || o.deadline >= today);
    const archived = !available || decisions[o.id] === 'dismissed' || decisions[o.id] === 'added';
    return archive ? archived : available && (later ? decisions[o.id] === 'later' : !decisions[o.id]);
  }).sort((a, b) => (radarScore(b) ?? -1) - (radarScore(a) ?? -1) || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999'));
}

export function readDecisions(key: string): Decisions {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '{}');
    return Object.fromEntries(Object.entries(raw ?? {}).filter(([, v]) => v === 'later' || v === 'dismissed' || v === 'added')) as Decisions;
  } catch { return {}; }
}

export function dueSoonQueue(items: Opportunity[], decisions: Decisions, today: string): Opportunity[] {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() + 10);
  const lastDay = cutoff.toISOString().slice(0, 10);
  return items.filter(({ id, deadline, sourceStage }) =>
    (!sourceStage || sourceStage === 'Researching') &&
    (!decisions[id] || decisions[id] === 'later') &&
    !!deadline && deadline >= today && deadline <= lastDay
  ).sort((a, b) => a.deadline!.localeCompare(b.deadline!) || (radarScore(b) ?? -1) - (radarScore(a) ?? -1));
}

function RadarListRow({ item, status, onOpen, onDismiss, onAdd }: {
  item: Opportunity; status?: string; onOpen: () => void; onDismiss?: () => void; onAdd?: () => void;
}) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const row = useRef<HTMLDivElement>(null);
  const shift = (dx: number) => {
    row.current?.style.setProperty('--swipe-offset', `${dx}px`);
    if (row.current) row.current.dataset.swipe = dx < 0 ? 'remove' : dx > 0 ? 'add' : '';
  };
  return <div className="radar-swipe-row" ref={row}>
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
  </div>;
}

export function Radar({ items, decisions, onDecision, goals, onAdd, preview, loading, error, onPreview, onRefresh }: {
  items: Opportunity[]; decisions: Decisions; onDecision: (id: string, decision?: Decision) => void;
  goals: Goal[]; onAdd: (o: Opportunity, goalId: string, title: string, dueDate: string) => Promise<void>;
  preview: boolean; loading: boolean; error: string; onPreview: () => void; onRefresh: () => void;
}) {
  const [filter, setFilter] = useState<'new' | 'later' | 'due' | 'archive'>('new');
  const [view, setView] = useState<'card' | 'list'>('card');
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState<{ goal: string; title: string; date: string } | null>(null);
  const inlineTask = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState<{ id: string; previous?: Decision } | null>(null);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const archive = filter === 'archive';
  const later = filter === 'later';
  const dueSoon = filter === 'due';
  const queue = dueSoon ? dueSoonQueue(items, decisions, today) : reviewQueue(items, decisions, later, today, archive);
  const deferred = reviewQueue(items, decisions, true, today).length;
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
  const decide = (item: Opportunity, decision: Decision) => {
    setLast({ id: item.id, previous: decisions[item.id] });
    onDecision(item.id, decision);
    setSelected(null);
    setForm(null);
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
      <button aria-pressed={filter === 'new'} onClick={() => changeFilter('new')}>New</button>
      <button aria-pressed={dueSoon} onClick={() => changeFilter('due')}>Due soon</button>
      <button aria-pressed={later} onClick={() => changeFilter('later')}>Review later · {deferred}</button>
      <button aria-pressed={archive} onClick={() => changeFilter('archive')}>Archive</button>
      <button onClick={() => { setLast(null); setForm(null); onRefresh(); }} disabled={loading || saving}>{preview ? 'Reset demo' : 'Refresh'}</button>
    </div>
    {preview && <p className="radar-notice">Sample feed · decisions are simulated; no real tasks are created. <button onClick={onPreview}>Exit demo</button></p>}
    {error && !preview && <p className="radar-notice">{error} <button onClick={onPreview}>Try sample feed</button></p>}
    {loading && !preview && items.length === 0 ? <p className="radar-notice">Loading opportunities…</p> : opportunity ? <>
      <div className="radar-progress">{queue.length} {archive ? 'archived' : dueSoon ? 'due in the next 10 days' : later ? 'deferred' : 'awaiting review'}</div>
      {view === 'list' ? <div className="radar-list">
        {!archive && <p className="radar-swipe-hint">Swipe left to remove · Swipe right to add a task</p>}
        {queue.map(o => <div key={o.id}>
          <RadarListRow item={o} status={archive ? decisions[o.id] ?? o.sourceStage ?? 'Expired' : undefined}
            onOpen={() => { if (!saving) { setSelected(o.id); setView('card'); setForm(null); } }}
            onDismiss={archive || saving ? undefined : () => decide(o, 'dismissed')}
            onAdd={archive || saving ? undefined : () => begin(o)}
          />
          {o.id === formItem?.id && <div className="radar-list-task" ref={inlineTask}>{taskForm}</div>}
        </div>)}
      </div> :
      <article key={opportunity.id} className="radar-card">
        <div className="radar-card-head"><div className="eyebrow">{opportunity.category}</div><span className="radar-score">{score ?? '—'}<small>/100</small></span></div><h2>{opportunity.title}</h2><p className="radar-org">{opportunity.organization}</p>
        <p className="radar-description">{opportunity.description}</p>
        {opportunity.assessment && score !== undefined && <details className="radar-score-detail"><summary>Alignment score breakdown</summary>{scoreFactors.map(([key, label, weight]) => <div key={key}><span>{label} ({weight}%)</span><strong>{opportunity.assessment![key]}/100</strong></div>)}</details>}
        {opportunity.portalFit !== undefined && <details className="radar-score-detail"><summary>Original Portal score</summary>{opportunity.portalAssessment ? ([['vision','Vision alignment'],['goals','Goal alignment'],['impact','Impact'],['lifeFit','Life fit'],['effort','Effort efficiency'],['time','Time efficiency'],['cost','Cost efficiency']] as const).map(([key,label]) => typeof opportunity.portalAssessment![key] === 'number' && <div key={key}><span>{label}</span><strong>{opportunity.portalAssessment![key]}/5</strong></div>) : <p>Imported assessment · {opportunity.portalFit}/100</p>}</details>}
        {timeline.length > 0 && <div className="radar-timeline"><strong>Timeline</strong>{timeline.map((t, i) => <div key={`${t.date}-${i}`}><span>{t.label}</span><time dateTime={t.date}>{formatDate(t.date)}</time></div>)}</div>}
        {opportunity.closingNote && <p className="radar-deadline">Portal timing: {opportunity.closingNote}</p>}
        {archive && <p className="radar-notice">Status: {decisions[opportunity.id] ?? opportunity.sourceStage ?? 'Expired'}</p>}
        {opportunity.source && /^https?:\/\//i.test(opportunity.source) ? <div className="radar-source-wrap"><a className="radar-source" href={opportunity.source} target="_blank" rel="noopener noreferrer">Go to source ↗</a>{preview && <small>Illustrative source · not an actual listing</small>}</div> : <p className="radar-notice">Original source unavailable.</p>}
        {!archive && (taskForm ?? <div className="radar-actions"><button className="radar-add" onClick={() => begin(opportunity)}>+ Add task</button>{!decisions[opportunity.id] && <button onClick={() => decide(opportunity, 'later')}>Review later</button>}<button className="radar-dismiss" onClick={() => decide(opportunity, 'dismissed')}>Not interested</button></div>)}
      </article>}
    </> : <div className="radar-empty"><h2>You're caught up.</h2><p>{dueSoon ? 'No deadlines in the next 10 days.' : later ? 'No deferred opportunities.' : 'New opportunities will appear here.'}</p>{!preview && <button onClick={onPreview}>Try sample feed</button>}</div>}
    {last && <button className="radar-undo" onClick={() => { onDecision(last.id, last.previous); setLast(null); setForm(null); }}>Undo last decision</button>}
  </section>;
}
