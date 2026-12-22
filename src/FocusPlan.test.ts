import { describe,expect,it } from 'vitest';
import { chooseSprint,planFor,weeklyTasks } from './FocusPlan';
import { habitFromRow,habitToRow } from './App';
import type { Habit } from './data';

const task = (id:string,startDate?:string):Habit => ({id,goalId:'g',title:id,kind:'task',doneToday:false,startDate});
const plan = planFor('2027-01-03');
describe('Today focus plan',()=>{
  it('counts Monday through Sunday across the year boundary independently from deadlines',()=>{
    expect(plan.week).toBe('2026-12-28');
    const rows = [task('mon',plan.week),task('sun',plan.day),task('past','2026-12-27'),task('next','2027-01-04'),
      {...task('due'),dueDate:plan.day},{...task('habit',plan.day),kind:'habit' as const}];
    expect(weeklyTasks(rows,plan).outcomes.map(t=>t.id)).toEqual(['mon','sun']);
  });
  it('allows extra outcomes, counts finished work and never double counts the sprint',()=>{
    const rows = [task('a',plan.day),task('b'),task('c'),{...task('d'),completed:true}];
    const full = {...plan,picks:['b','c','d']};
    expect(weeklyTasks(rows,chooseSprint(full,'a')).excess).toBe(1);
    expect(weeklyTasks(rows.slice(1),full).excess).toBe(0);
  });
  it('replaces the single sprint, clears it daily and offers unfinished picks only next week',()=>{
    const first = chooseSprint(planFor('2026-12-29'),'a');
    const second = chooseSprint(first,'b');
    expect(second.sprint).toBe('b');
    expect(planFor(plan.day,second)).toMatchObject({picks:['a','b'],sprint:undefined});
    const monday = planFor('2027-01-04',second);
    expect(monday.picks).toEqual([]);
    expect(monday.previous).toEqual(['a','b']);
    expect(planFor('2027-01-11',monday).previous).toEqual([]);
  });
  it('round trips both task dates through the existing row mapper',()=>{
    const t = {...task('scheduled',plan.week),dueDate:plan.day};
    expect(habitFromRow(habitToRow(t,'owner'))).toMatchObject(t);
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FocusPlan, cycleTarget, targetState, QuickActions, QuickPlan } from './FocusPlan';

it('renders every scheduled outcome and a soft capacity warning without blocking selection',()=>{
  const tasks = [...['Alpha','Bravo','Charlie','Delta'].map(id=>task(id,plan.day)),task('Echo')];
  const html = renderToStaticMarkup(createElement(FocusPlan,{
    today:plan.day,owner:'sample',tasks,context:()=> 'Career',complete:()=>{},edit:()=>{}
  }));
  for (const t of tasks.slice(0,4)) expect(html).toContain(t.title);
  expect(html).toContain('Over capacity by 1');
  expect(html).toContain('4/3');
  expect(html).not.toContain('Select task');
  expect(html).not.toContain('fp-picker');
});
it('cycles through today, week and clear',()=>{
  const a=cycleTarget(plan,'a'), b=cycleTarget(a,'a'), c=cycleTarget(b,'a');
  expect([plan,a,b,c].map(p=>targetState(p,'a'))).toEqual(['none','today','week','none']);
  expect(c.picks).toEqual([]);
});
it('retains the outgoing sprint and never removes scheduled work',()=>{
  const rows=[task('a',plan.day),task('b')];
  const next=cycleTarget(cycleTarget(plan,'a'),'b');
  expect(next.sprint).toBe('b');
  expect(targetState(next,'a')).toBe('week');
  const cleared=cycleTarget(next,'a');
  expect(weeklyTasks(rows,cleared).outcomes).toEqual(rows);
  expect(cleared.sprint).toBe('b');
});
it('renders one target for an active task only',()=>{
  const rows:Habit[]=[task('a'),{...task('b'),completed:true},{...task('c'),kind:'habit'}];
  const children=rows.map(t=>createElement(QuickActions,{key:t.id,task:t}));
  const html=renderToStaticMarkup(createElement(QuickPlan,{owner:'test',tasks:rows,flash:()=>{},children}));
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain('fp-target-none');
});
