import { useEffect, useRef, useState } from 'react';
import type { Habit } from './data';
import './focus.css';

type Plan = { week: string; picks: string[]; previous: string[]; day: string; sprint?: string };
const LIMIT = 3;
function shift(day: string, days: number) {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
const short = (day: string) => new Date(day + 'T12:00').toLocaleDateString('en-CA', {month:'short',day:'numeric'});

export function planFor(day: string, old?: Plan): Plan {
  const week = shift(day, -((new Date(day + 'T12:00').getDay() + 6) % 7));
  if (old?.week === week && Array.isArray(old.picks) && Array.isArray(old.previous))
    return { ...old, day, sprint: old.day === day ? old.sprint : undefined };
  const previous = old?.week === shift(week,-7) && Array.isArray(old.picks) ? old.picks : [];
  return { week, day, picks: [], previous };
}

export function chooseSprint(plan: Plan, id: string): Plan {
  return {...plan, sprint:id, picks: [...new Set([...plan.picks,id])]};
}

export function weeklyTasks(tasks: Habit[], plan: Plan) {
  const end = shift(plan.week, 7);
  const scheduled = (t: Habit) => !!t.startDate && t.startDate >= plan.week && t.startDate < end;
  const outcomes = tasks.filter(t => t.kind === 'task' && (scheduled(t) || plan.picks.includes(t.id)));
  return { outcomes, scheduled, excess: Math.max(0,outcomes.length-LIMIT) };
}

function readPlan(storageKey: string, today: string) {
  try { return planFor(today, JSON.parse(localStorage.getItem(storageKey) || 'null')); }
  catch { return planFor(today); }
}

export function FocusPlan({today,owner,tasks,context,complete,edit}:{
  today:string; owner:string; tasks:(Habit & {note?:string})[]; context:(t:Habit)=>string;
  complete:(id:string)=>void; edit:(id:string,changes:Partial<Habit>)=>void;
}) {
  const storageKey = 'align-week-plan:' + owner;
  const [plan,setPlan] = useState(() => readPlan(storageKey,today));
  const [unsaved,setUnsaved] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(storageKey,JSON.stringify(plan)); setUnsaved(false); }
    catch { setUnsaved(true); }
  },[plan,storageKey]);
  const {outcomes,scheduled,excess} = weeklyTasks(tasks,plan);
  const open = tasks.filter(t=>t.kind==='task' && !t.completed);
  const sprint = open.find(t=>t.id===plan.sprint);
  const previous = open.filter(t=>!outcomes.includes(t) && (plan.previous.includes(t.id) ||
    (t.startDate && t.startDate >= shift(plan.week,-7) && t.startDate < plan.week)));
  const [mode,setMode] = useState<'week'|'day'|'focus'>();
  const [query,setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const [running,setRunning] = useState(false);
  const [elapsed,setElapsed] = useState(0);
  useEffect(()=>{
    if (!mode || (mode==='focus' && !sprint)) return;
    const el = dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[mode,sprint?.id]);
  useEffect(()=>{
    if (!running || mode!=='focus' || !sprint) return;
    const start = Date.now();
    const timer = window.setInterval(()=>setElapsed(elapsed+Math.floor((Date.now()-start)/1000)),500);
    return ()=>clearInterval(timer);
  },[mode,running,sprint?.id]);
  function close() {
    setMode(undefined); setRunning(false); setQuery('');
  }
  function select(t: Habit) {
    if (mode==='day') setPlan(scheduled(t) ? {...plan,sprint:t.id} : chooseSprint(plan,t.id));
    else setPlan({...plan,picks:[...plan.picks,t.id]});
    close();
  }
  function remove(id:string) {
    setPlan({...plan,picks:plan.picks.filter(p=>p!==id),sprint:plan.sprint===id?undefined:plan.sprint});
  }
  const options = open.filter(t=>(mode==='day'?t!==sprint:!outcomes.includes(t)) &&
    (t.title+' '+context(t)).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>Number(outcomes.includes(b))-Number(outcomes.includes(a)) ||
      (a.dueDate||'9999').localeCompare(b.dueDate||'9999'));
  const due = (t:Habit) => t.dueDate && <span className={t.dueDate<=today?'fp-alert':''}> · Due {short(t.dueDate)} {t.dueTime}</span>;
  const label = (t:Habit) => <><strong>{t.title}</strong><small>{context(t)}{due(t)}</small></>;
  const finish = () => {
    if (!sprint) return;
    close(); complete(sprint.id); setPlan({...plan,sprint:undefined});
  };
  return <section className="fp" aria-label="Focus plan">
    <div className="fp-card">
      <div className="fp-head">Today’s sprint <span>{sprint?1:0}/1</span></div>
      {sprint ? <>
        {label(sprint)}
        <div className="fp-actions">
          <button className="fp-main" onClick={()=>{setMode('focus');setElapsed(0);setRunning(true);}}>Start focus</button>
          <button onClick={finish}>Complete</button>
          <button onClick={()=>setMode('day')}>Change</button>
          <button onClick={()=>setPlan({...plan,sprint:undefined})}>Clear</button>
        </div>
      </> : <button className="fp-main" onClick={()=>setMode('day')}>Choose one task</button>}
    </div>
    <div className="fp-card">
      <div className="fp-head">This week <span>{outcomes.length}/{LIMIT}</span></div>
      <small>{short(plan.week)} – {short(shift(plan.week,6))} · {outcomes.filter(t=>t.completed).length} completed</small>
      {excess>0 && <p className="fp-alert" role="status">Over capacity by {excess}. Remove a pick, reschedule a task or keep all {outcomes.length}.</p>}
      {outcomes.map(t=><div className="fp-row" key={t.id}>
        <div>{t.completed?'✓ ':''}{t.title}
          <small>{scheduled(t)?'Scheduled '+short(t.startDate!):'Selected'}{due(t)}</small>
        </div>
        {!t.completed && <div className="fp-actions">
          {!sprint && <button onClick={()=>setPlan({...plan,sprint:t.id})}>Sprint</button>}
          {scheduled(t) ? <button onClick={()=>{edit(t.id,{startDate:undefined});remove(t.id);}}>Unschedule</button>
            : <button onClick={()=>remove(t.id)}>Remove</button>}
        </div>}
      </div>)}
      <button onClick={()=>setMode('week')}>+ Select task</button>
      <small>Scheduled tasks count automatically. Manual picks and sprint stay on this device.</small>
      {unsaved && <p role="alert">Browser storage unavailable. Picks won’t persist.</p>}
      {!!previous.length && <details><summary>Unfinished last week ({previous.length})</summary>
        {previous.map(t=><button className="fp-option" key={t.id} onClick={()=>select(t)}>+ {t.title}</button>)}
      </details>}
    </div>
    <dialog ref={dialog} onCancel={close} aria-label={mode==='focus'?'Focus mode':'Select task'}>
      {mode==='focus' && sprint ? <>
        <div className="fp-head">Focus mode</div>
        {label(sprint)}
        {sprint.note && <p className="fp-note">{sprint.note}</p>}
        <div className="fp-clock">{Math.floor(elapsed/60)}:{String(elapsed%60).padStart(2,'0')}</div>
        <div className="fp-actions">
          <button className="fp-main" onClick={finish}>Complete</button>
          <button onClick={()=>setRunning(!running)}>{running?'Pause':'Resume'}</button>
          <button onClick={close}>Exit focus</button>
        </div>
      </> : <>
        <div className="fp-head">{mode==='day'?'Today’s sprint':'This week'} <button onClick={close}>Cancel</button></div>
        {mode==='day' && sprint && <p>Choose a replacement for “{sprint.title}”. It will stay in this week’s plan.</p>}
        <input aria-label="Search tasks" placeholder="Search tasks or goals" value={query} onChange={e=>setQuery(e.target.value)}/>
        {options.map(t=><button className="fp-option" key={t.id} onClick={()=>select(t)}>
          {label(t)}
          {outcomes.includes(t)?<small>This week</small>:outcomes.length>=LIMIT && <small className="fp-alert">Adds an outcome over capacity</small>}
        </button>)}
        {!options.length && <p>No matching open tasks.</p>}
      </>}
    </dialog>
  </section>;
}
