import { createContext, useContext, useId, type ReactNode, useEffect, useRef, useState } from 'react';
import type { Habit, Goal, Domain } from './data';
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

type Choices = {plan:Plan; tasks:Habit[]; update:(p:Plan)=>void};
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
  function update(next:Plan) {
    try { localStorage.setItem(key,JSON.stringify(next)); }
    catch { flash('Could not save your focus plan on this device.',true); return; }
    setPlan(next);
    const {excess,outcomes}=weeklyTasks(tasks,next);
    flash(excess ? 'Over capacity · '+outcomes.length+'/'+LIMIT+' this week' :
      next.sprint && next.sprint!==plan.sprint ? 'Today’s sprint selected' : 'Focus plan updated');
  }
  return <QuickContext.Provider value={{plan,tasks,update}}>{children}</QuickContext.Provider>;
}

export function QuickActions({task}:{task:Habit}) {
  const state=useContext(QuickContext);
  if (!state || task.kind!=='task' || task.completed || !state.tasks.includes(task)) return null;
  const {plan,update}=state;
  const fixed=weeklyTasks([task],plan).scheduled(task);
  const active=plan.sprint===task.id;
  const picked=plan.picks.includes(task.id);
  return <div className="fp-quick" onClick={e=>e.stopPropagation()}>
    <button type="button" aria-pressed={active} onClick={()=>update(active ? {...plan,sprint:undefined} :
      fixed ? {...plan,sprint:task.id} : chooseSprint(plan,task.id))}>{active?'✓ ':''}Today</button>
    <button type="button" aria-pressed={fixed||picked} disabled={fixed}
      onClick={()=>update(toggleWeek(plan,task.id))}>{fixed?'Scheduled this week':picked?'✓ This week':'+ This week'}</button>
  </div>;
}

export function toggleWeek(plan:Plan,id:string):Plan {
  return plan.picks.includes(id)
    ? {...plan,picks:plan.picks.filter(p=>p!==id),sprint:plan.sprint===id?undefined:plan.sprint}
    : {...plan,picks:[...plan.picks,id]};
}

type Browse = {goals:Goal[]; domains:Domain[]; subtree:(goals:Goal[],id:string)=>Set<string>};
export function suggestions(tasks:Habit[],plan:Plan,weekly:Set<string>,day:boolean) {
  const cutoff=day?shift(plan.day,7):shift(plan.week,6);
  const byDate=(a:Habit,b:Habit)=>(a.dueDate||'9999').localeCompare(b.dueDate||'9999') || a.title.localeCompare(b.title);
  return {
    selected:day?tasks.filter(t=>weekly.has(t.id)).sort(byDate):[],
    due:tasks.filter(t=>!weekly.has(t.id)&&t.dueDate && t.dueDate<=cutoff).sort(byDate),
  };
}

function TaskSelect({tasks,context,plan,day=false,onSelect,weekly,scheduled,browse}:{
  tasks:Habit[]; context:(t:Habit)=>string; plan:Plan; day?:boolean; onSelect:(t:Habit)=>void;
  weekly:Set<string>; scheduled:(t:Habit)=>boolean; browse:Browse;
}) {
  const [expanded,setExpanded]=useState(false);
  const [query,setQuery]=useState('');
  const root=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const panel=useId();
  const active=day?tasks.find(t=>t.id===plan.sprint):undefined;
  function close(restore=false) {
    setExpanded(false); setQuery('');
    if(restore) trigger.current?.focus();
  }
  useEffect(()=>{
    if(!expanded) return;
    const outside=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node)) close();};
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[expanded]);
  const {goals,domains,subtree}=browse;
  const {selected,due}=suggestions(tasks,plan,weekly,day);
  const search=query.trim().toLowerCase();
  const matches=search?tasks.filter(t=>(t.title+' '+context(t)).toLowerCase().includes(search)):[];
  const row=(t:Habit)=>{
    const checked=day?t===active:weekly.has(t.id);
    const fixed=!day&&scheduled(t);
    return <button type="button" className="fp-choice" key={t.id} aria-pressed={checked} disabled={fixed}
      onClick={()=>{onSelect(t);if(day)close(true);}}>
      <span className="fp-mark">{checked?'✓':''}</span>
      <span>{t.title}<small>{context(t)}{fixed?' · Scheduled':''}
        {t.dueDate && <span className={t.dueDate<=plan.day?'fp-alert':''}> · Due {short(t.dueDate)} {t.dueTime}</span>}</small></span>
    </button>;
  };
  function branch(g:Goal):ReactNode {
    const ids=subtree(goals,g.id);
    const count=tasks.filter(t=>ids.has(t.goalId)).length;
    if(!count) return null;
    return <details key={g.id}><summary>{g.title} ({count})</summary>
      {tasks.filter(t=>t.goalId===g.id).map(row)}
      {goals.filter(child=>child.parentGoalId===g.id).map(branch)}
    </details>;
  }
  return <div className="fp-picker" ref={root}
    onBlur={e=>{if(e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))close();}}
    onKeyDown={e=>{if(e.key==='Escape'&&expanded){e.stopPropagation();close(true);}}}>
    <button type="button" className="fp-select" ref={trigger} aria-expanded={expanded} aria-controls={panel}
      aria-label={day?'Choose today’s sprint':'Select weekly tasks'} disabled={!tasks.length}
      onClick={()=>expanded?close():setExpanded(true)}>
      <span>{active?.title || (!tasks.length?'No open tasks':day?'Choose one task':'+ Select tasks')}</span>
      <span aria-hidden="true">{expanded?'▴':'▾'}</span>
    </button>
    {expanded && <div className="fp-menu" id={panel}>
      <input autoFocus type="search" aria-label="Search tasks or goals" placeholder="Search tasks or goals" value={query} onChange={e=>setQuery(e.target.value)} />
      <div className="fp-list">
        {search ? (matches.length?matches.map(row):<small>No matching tasks</small>) : <>
          {!!selected.length && <><h3>This week</h3>{selected.map(row)}</>}
          {!!due.length && <><h3>{day?'Overdue or due in 7 days':'Overdue or due this week'}</h3>{due.map(row)}</>}
          <h3>Browse by goal</h3>
          {domains.map(d=>{
            const roots=goals.filter(g=>g.domainId===d.id&&!g.parentGoalId).map(branch).filter(Boolean);
            return roots.length?<details key={d.id}><summary>{d.name}</summary>{roots}</details>:null;
          })}
        </>}
      </div>
      <div className="fp-actions"><span role="status" className={weekly.size>LIMIT?'fp-alert':''}>
        {weekly.size}/{LIMIT} this week{weekly.size>LIMIT?' · Over capacity':''}</span>
        <button type="button" onClick={()=>close(true)}>Done</button></div>
    </div>}
  </div>;
}

export function FocusPlan({today,owner,tasks,context,complete,edit,browse}:{
  browse: Browse; today:string; owner:string; tasks:(Habit & {note?:string})[]; context:(t:Habit)=>string;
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
  function selectSprint(t: Habit) {
    setPlan(prev=>scheduled(t) ? {...prev,sprint:t.id} : chooseSprint(prev,t.id));
  }
  function selectWeekly(t: Habit) {
    setPlan(prev=>({...prev,picks:[...new Set([...prev.picks,t.id])]}));
  }
  function remove(id:string) {
    setPlan({...plan,picks:plan.picks.filter(p=>p!==id),sprint:plan.sprint===id?undefined:plan.sprint});
  }
  const weeklyIds = new Set(outcomes.map(t=>t.id));

  const due = (t:Habit) => t.dueDate && <span className={t.dueDate<=today?'fp-alert':''}> · Due {short(t.dueDate)} {t.dueTime}</span>;
  const label = (t:Habit) => <><strong>{t.title}</strong><small>{context(t)}{due(t)}</small></>;
  const finish = () => {
    if (!sprint) return;
    close(); complete(sprint.id); setPlan({...plan,sprint:undefined});
  };
  return <section className="fp" aria-label="Focus plan">
    <div className="fp-card">
      <div className="fp-head">Today’s sprint <span>{sprint?1:0}/1</span></div>
      <TaskSelect day tasks={open} plan={plan} browse={browse} context={context} weekly={weeklyIds} scheduled={scheduled} onSelect={selectSprint} />
      {sprint && <>
        <small>{context(sprint)}{due(sprint)}</small>
        <div className="fp-actions">
          <button className="fp-main" onClick={()=>{setMode('focus');setElapsed(0);setRunning(true);}}>Start focus</button>
          <button onClick={finish}>Complete</button>
          <button onClick={()=>setPlan({...plan,sprint:undefined})}>Clear</button>
        </div>
      </>}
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
      <TaskSelect tasks={open} plan={plan} browse={browse} context={context} weekly={weeklyIds} scheduled={scheduled} onSelect={t=>setPlan(p=>toggleWeek(p,t.id))} />
      <small>Scheduled tasks count automatically. Manual picks and sprint stay on this device.</small>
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
  </section>;
}
