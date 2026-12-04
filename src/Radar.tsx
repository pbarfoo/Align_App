import { useState } from 'react';
import type { Goal } from './data';

export type Opportunity = {
  id: string; title: string; organization: string; category: string;
  description: string; relevance: string; deadline?: string; source?: string;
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
  { id: 'sample-1', title: 'Documentary production grant', organization: 'Independent film funding', category: 'Funding', description: 'Support for developing and producing an independent documentary.', relevance: 'Advances your filmmaking practice and MFA research.', source: 'https://canadacouncil.ca/', assessment: { goalFit: 100, strategicValue: 95, feasibility: 85, timing: 90 }, deadline: demoDate(47), timeline: [{ label: 'Funding decisions', date: demoDate(120) }] },
  { id: 'sample-2', title: 'Sessional instructor — film & media', organization: 'Southern Ontario university', category: 'Teaching', description: 'A part-time teaching opportunity in film production and media studies.', relevance: 'Builds teaching experience alongside your creative practice.', source: 'https://www.uwo.ca/', assessment: { goalFit: 95, strategicValue: 95, feasibility: 80, timing: 85 }, deadline: demoDate(21), timeline: [{ label: 'Teaching begins', date: demoDate(90) }] },
  { id: 'sample-3', title: 'Synthetic media & trust conference', organization: 'Media research symposium', category: 'Academic', description: 'A call for research presentations on media authenticity and trust.', relevance: 'Connects directly with your MFA research and scholarly dissemination.', source: 'https://www.iamcr.org/', assessment: { goalFit: 98, strategicValue: 85, feasibility: 80, timing: 80 }, deadline: demoDate(35), timeline: [{ label: 'Conference', date: demoDate(150) }] },
  { id: 'sample-4', title: 'Creative services manager', organization: 'Higher education', category: 'Employment', description: 'Lead a team delivering creative and educational media services.', relevance: 'Builds on your technology, production and leadership experience.', source: 'https://www.universityaffairs.ca/', assessment: { goalFit: 85, strategicValue: 90, feasibility: 75, timing: 75 }, deadline: demoDate(28) },
  { id: 'sample-5', title: 'Documentary filmmaker roundtable', organization: 'Industry networking', category: 'Connections', description: 'Meet filmmakers and researchers interested in AI and documentary ethics.', relevance: 'Builds professional relationships and potential collaborations.', source: 'https://docorg.ca/', assessment: { goalFit: 75, strategicValue: 80, feasibility: 90, timing: 65 }, timeline: [{ label: 'Roundtable', date: demoDate(50) }] },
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

export function Radar({ items, decisions, onDecision, goals, onAdd, preview, loading, error, onPreview, onRefresh }: {
  items: Opportunity[]; decisions: Decisions; onDecision: (id: string, decision?: Decision) => void;
  goals: Goal[]; onAdd: (o: Opportunity, goalId: string, title: string, dueDate: string) => Promise<void>;
  preview: boolean; loading: boolean; error: string; onPreview: () => void; onRefresh: () => void;
}) {
  const [later, setLater] = useState(false);
  const [archive, setArchive] = useState(false);
  const [view, setView] = useState<'card' | 'list'>('card');
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState<{ goal: string; title: string; date: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState<{ id: string; previous?: Decision } | null>(null);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const queue = reviewQueue(items, decisions, later, today, archive);
  const deferred = reviewQueue(items, decisions, true, today).length;
  const opportunity = queue.find(o => o.id === selected) ?? queue[0];
  const score = radarScore(opportunity);
  const timeline = opportunity ? [...(opportunity.deadline ? [{ label: 'Application deadline', date: opportunity.deadline }] : []), ...(opportunity.timeline ?? [])].sort((a, b) => a.date.localeCompare(b.date)) : [];
  const decide = (decision: Decision) => {
    if (!opportunity) return;
    setLast({ id: opportunity.id, previous: decisions[opportunity.id] });
    onDecision(opportunity.id, decision);
    setSelected(null);
    setForm(null);
  };
  const begin = () => {
    if (!opportunity) return;
    setForm({ goal: goals.some(g => g.id === opportunity.suggestedGoalId) ? opportunity.suggestedGoalId! : '', title: `Pursue ${opportunity.title}`, date: opportunity.deadline ?? '' });
  };
  const submit = async () => {
    if (!opportunity || !form || !form.goal || !form.title.trim() || saving) return;
    setSaving(true);
    try { await onAdd(opportunity, form.goal, form.title.trim(), form.date); setForm(null); setLast(null); setSelected(null); }
    catch { /* Parent reports failure; retain the form for retry. */ }
    finally { setSaving(false); }
  };
  const goalLabel = (g: Goal) => {
    const parent = goals.find(p => p.id === g.parentGoalId);
    return parent ? `${parent.title} › ${g.title}` : g.title;
  };
  return <section className="screen radar-screen">
    <div className="eyebrow">Career</div><h1>Opportunity Radar</h1>
    <p className="lede">Discover opportunities aligned with your goals.</p>
    <div className="radar-view"><button className={view === 'card' ? 'selected' : ''} onClick={() => { setView('card'); setForm(null); }}>One at a time</button><button className={view === 'list' ? 'selected' : ''} onClick={() => { setView('list'); setForm(null); }}>List view</button></div>
    <div className="radar-toolbar"><button className={!later && !archive ? 'selected' : ''} onClick={() => { setLater(false); setArchive(false); setSelected(null); setForm(null); }}>New</button><button className={later && !archive ? 'selected' : ''} onClick={() => { setLater(true); setArchive(false); setSelected(null); setForm(null); }}>Review later · {deferred}</button><button className={archive ? 'selected' : ''} onClick={() => { setArchive(true); setSelected(null); setForm(null); setView('list'); }}>Archive</button><button onClick={() => { setLast(null); setForm(null); onRefresh(); }} disabled={loading || saving}>{preview ? 'Reset demo' : 'Refresh'}</button></div>
    {preview && <p className="radar-notice">Sample feed · decisions are simulated; no real tasks are created. <button onClick={onPreview}>Exit demo</button></p>}
    {error && !preview && <p className="radar-notice">{error} <button onClick={onPreview}>Try sample feed</button></p>}
    {loading && !preview ? <p className="radar-notice">Loading opportunities…</p> : opportunity ? <>
      <div className="radar-progress">{queue.length} {archive ? 'archived' : later ? 'deferred' : 'awaiting review'}</div>
      {view === 'list' ? <div className="radar-list">{queue.map(o => <button className="radar-list-row" key={o.id} onClick={() => { setSelected(o.id); setView('card'); setForm(null); }}><div><div className="eyebrow">{o.category}</div><strong>{o.title}</strong><small>{o.organization}{o.deadline ? ` · ${formatDate(o.deadline)}` : ''}{archive ? ` · ${decisions[o.id] ?? o.sourceStage ?? 'Expired'}` : ''}</small></div><span className="radar-list-score">{radarScore(o) ?? '—'}<small>/100</small></span></button>)}</div> :
      <article key={opportunity.id} className="radar-card">
        <div className="radar-card-head"><div className="eyebrow">{opportunity.category}</div><span className="radar-score">{score ?? '—'}<small>/100</small></span></div><h2>{opportunity.title}</h2><p className="radar-org">{opportunity.organization}</p>
        <p className="radar-description">{opportunity.description}</p>
        <div className="radar-relevance"><strong>Why it fits</strong><p>{opportunity.relevance}</p></div>
        {opportunity.assessment && score !== undefined && <details className="radar-score-detail"><summary>Alignment score breakdown</summary>{scoreFactors.map(([key, label, weight]) => <div key={key}><span>{label} ({weight}%)</span><strong>{opportunity.assessment![key]}/100</strong></div>)}</details>}
        {opportunity.portalFit !== undefined && <details className="radar-score-detail"><summary>Original Portal score</summary>{opportunity.portalAssessment ? ([['vision','Vision alignment'],['goals','Goal alignment'],['impact','Impact'],['lifeFit','Life fit'],['effort','Effort efficiency'],['time','Time efficiency'],['cost','Cost efficiency']] as const).map(([key,label]) => typeof opportunity.portalAssessment![key] === 'number' && <div key={key}><span>{label}</span><strong>{opportunity.portalAssessment![key]}/5</strong></div>) : <p>Imported assessment · {opportunity.portalFit}/100</p>}</details>}
        {timeline.length > 0 && <div className="radar-timeline"><strong>Timeline</strong>{timeline.map((t, i) => <div key={`${t.date}-${i}`}><span>{t.label}</span><time dateTime={t.date}>{formatDate(t.date)}</time></div>)}</div>}
        {opportunity.closingNote && <p className="radar-deadline">Portal timing: {opportunity.closingNote}</p>}
        {archive && <p className="radar-notice">Status: {decisions[opportunity.id] ?? opportunity.sourceStage ?? 'Expired'}</p>}
        {opportunity.source && /^https?:\/\//i.test(opportunity.source) ? <div className="radar-source-wrap"><a className="radar-source" href={opportunity.source} target="_blank" rel="noopener noreferrer">Go to source ↗</a>{preview && <small>Illustrative source · not an actual listing</small>}</div> : <p className="radar-notice">Original source unavailable.</p>}
        {!archive && (form ? <div className="radar-form">
          <label>Goal or sub-goal<select value={form.goal} onChange={e => setForm({ ...form, goal: e.target.value })}><option value="">Choose a Career goal</option>{goals.map(g => <option key={g.id} value={g.id}>{goalLabel(g)}</option>)}</select></label>
          <label>Task<input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
          <label>Due date<input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></label>
          <button className="radar-add" disabled={saving || !form.goal || !form.title.trim()} onClick={submit}>{saving ? 'Adding…' : 'Confirm task'}</button><button disabled={saving} onClick={() => setForm(null)}>Cancel</button>
        </div> : <div className="radar-actions"><button className="radar-add" onClick={begin}>+ Add task</button>{!later && <button onClick={() => decide('later')}>Review later</button>}<button className="radar-dismiss" onClick={() => decide('dismissed')}>Not interested</button></div>)}
      </article>}
    </> : <div className="radar-empty"><h2>You're caught up.</h2><p>{later ? 'No deferred opportunities.' : 'New opportunities will appear here.'}</p>{!preview && <button onClick={onPreview}>Try sample feed</button>}</div>}
    {last && <button className="radar-undo" onClick={() => { onDecision(last.id, last.previous); setLast(null); setForm(null); }}>Undo last decision</button>}
  </section>;
}
