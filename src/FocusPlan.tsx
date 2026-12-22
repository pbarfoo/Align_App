import { createContext, useContext, type ReactNode, useEffect, useRef, useState } from 'react';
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

type Choices = {plan:Plan; tasks:Habit[]; update:(p:Plan,message:string)=>void};
const QuickContext = createContext<Choices | null>(null);

export function QuickPlan({owner,tasks,children,flash}:{
  owner:string; tasks:Habit[]; children:ReactNode; flash:(message:string,error?:boolean)=>void;
}) {
  const key = 'align-week-plan:' + owner;
  const localDay = () => {
    const d = new Date();
    return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
  };
  const [plan,setPlan] = useState(()=>readPlan(key,localDay()));
  useEffect(()=>{
    const refresh = ()=>setPlan(readPlan(key,localDay()));
    const timer = window.setInterval(()=>setPlan(p=>p.day===localDay()?p:planFor(localDay(),p)),15000);
    window.addEventListener('storage',refresh);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{clearInterval(timer);window.removeEventListener('storage',refresh);document.removeEventListener('visibilitychange',refresh);};
  },[key]);
  function update(next:Plan,message:string) {
    try { localStorage.setItem(key,JSON.stringify(next)); }
    catch { flash('Could not save your focus plan on this device.',true); return; }
    setPlan(next);
    const {excess,outcomes}=weeklyTasks(tasks,next);
    flash(message+(excess ? ' · Over capacity '+outcomes.length+'/'+LIMIT : ''));
  }
  return <QuickContext.Provider value={{plan,tasks,update}}>{children}</QuickContext.Provider>;
}

export function targetState(plan:Plan,id:string) {
  return plan.sprint===id ? 'today' : plan.picks.includes(id) ? 'week' : 'none';
}

export function cycleTarget(plan:Plan,id:string):Plan {
  switch(targetState(plan,id)) {
    case 'none': return chooseSprint(plan,id);
    case 'today': return {...chooseSprint(plan,id),sprint:undefined};
    case 'week': return {...plan,picks:plan.picks.filter(p=>p!==id)};
  }
}

export function QuickActions({task}:{task:Habit}) {
  const state=useContext(QuickContext);
  if (!state || task.kind!=='task' || task.completed || !state.tasks.includes(task)) return null;
  const {plan,update}=state;
  const current=targetState(plan,task.id);
  const scheduled=weeklyTasks([task],plan).scheduled(task);
  const hint=current==='today' ? 'Today’s sprint · Move to this week' :
    current==='week' ? 'This week · Clear target'+(scheduled?' and keep scheduled date':'') :
    'Make today’s sprint';
  return <button type="button" className={'fp-target fp-target-'+current}
    title={hint} aria-label={hint+' — '+task.title}
    onClick={e=>{
      e.stopPropagation();
      const next=cycleTarget(plan,task.id);
      update(next,current==='today'?'Moved to this week':current==='week'?
        (scheduled?'Target cleared · Still scheduled':'Target cleared'):
        (plan.sprint?'Sprint replaced · Previous task kept this week':'Today’s sprint selected'));
    }}>
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="9.5"/>
      <circle cx="12" cy="12" r="5" fill={current==='week'?'currentColor':'none'}/>
      {current==='today' && <circle cx="12" cy="12" r="2" fill="currentColor"/>}
    </svg>
  </button>;
}

export function FocusPlan({today,owner,tasks,context,complete,edit,children}:{
  children?:ReactNode; today:string; owner:string; tasks:(Habit & {note?:string})[]; context:(t:Habit)=>string;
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
  const [mode,setMode] = useState<'focus'>();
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
    setMode(undefined); setRunning(false);
  }
  function selectWeekly(t: Habit) {
    setPlan(prev=>({...prev,picks:[...new Set([...prev.picks,t.id])]}));
  }
  function remove(id:string) {
    setPlan({...plan,picks:plan.picks.filter(p=>p!==id),sprint:plan.sprint===id?undefined:plan.sprint});
  }

  const due = (t:Habit) => t.dueDate && <span className={t.dueDate<=today?'fp-alert':''}> · Due {short(t.dueDate)} {t.dueTime}</span>;
  const label = (t:Habit) => <><strong>{t.title}</strong><small>{context(t)}{due(t)}</small></>;
  const finish = () => {
    if (!sprint) return;
    close(); complete(sprint.id); setPlan({...plan,sprint:undefined});
  };
  return <>
    <section className="fp" aria-label="Today’s sprint">
    <div className="fp-card">
      <div className="fp-head">Today’s sprint <span>{sprint?1:0}/1</span></div>

      {sprint ? <>
        {label(sprint)}
        <div className="fp-actions">
          <button className="fp-main" onClick={()=>{setMode('focus');setElapsed(0);setRunning(true);}}>Start focus</button>
          <button onClick={finish}>Complete</button>
          <button onClick={()=>setPlan({...chooseSprint(plan,sprint.id),sprint:undefined})}>Move to week</button>
        </div>
      </> : <small>Tap a task’s target in Align once for today, twice for this week.</small>}
    </div>
    </section>
    {children}
    <section className="fp fp-week" aria-label="This week">
    <div className="fp-card">
      <div className="fp-head">This week <span>{outcomes.length}/{LIMIT}</span></div>
      <small>{short(plan.week)} – {short(shift(plan.week,6))} · {outcomes.filter(t=>t.completed).length} completed</small>
      {excess>0 && <p className="fp-alert" role="status">Over capacity by {excess}. Remove a pick, reschedule a task or keep all {outcomes.length}.</p>}
      {outcomes.map(t=><div className="fp-row" key={t.id}>
        <div>{t.completed?'✓ ':''}{t.title}
          <small>{t===sprint?'Today’s sprint':scheduled(t)?'Scheduled '+short(t.startDate!):context(t)}{due(t)}</small>
        </div>
        {!t.completed && <div className="fp-actions">
          {!sprint && <button onClick={()=>setPlan(chooseSprint(plan,t.id))}>Sprint</button>}
          {scheduled(t) ? <button onClick={()=>{edit(t.id,{startDate:undefined});remove(t.id);}}>Unschedule</button>
            : <button onClick={()=>remove(t.id)}>Remove</button>}
        </div>}
      </div>)}


      {unsaved && <p role="alert">Browser storage unavailable. Picks won’t persist.</p>}
      {!!previous.length && <details><summary>Unfinished last week ({previous.length})</summary>
        {previous.map(t=><button className="fp-option" key={t.id} onClick={()=>selectWeekly(t)}>+ {t.title}</button>)}
      </details>}
    </div>
    <dialog ref={dialog} onCancel={close} aria-label="Focus mode">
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
      </> : null}
    </dialog>
  </section></>;
}
