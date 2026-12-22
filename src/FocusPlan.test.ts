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
import { FocusPlan, suggestions, toggleWeek } from './FocusPlan';

it('renders every scheduled outcome and a soft capacity warning without blocking selection',()=>{
  const tasks = [...['Alpha','Bravo','Charlie','Delta'].map(id=>task(id,plan.day)),task('Echo')];
  const html = renderToStaticMarkup(createElement(FocusPlan,{
    browse:{goals:[],domains:[],subtree:()=>new Set<string>()},today:plan.day,owner:'sample',tasks,context:()=> 'Career',complete:()=>{},edit:()=>{}
  }));
  for (const t of tasks.slice(0,4)) expect(html).toContain(t.title);
  expect(html).toContain('Over capacity by 1');
  expect(html).toContain('4/3');
  expect(html).toContain('Select task');
  expect(html).toContain('Select weekly tasks');
});

it('puts weekly commitments before other deadlines without duplicating them',()=>{
  const rows=[{...task('due'),dueDate:plan.day},{...task('pick'),dueDate:plan.day},
    {...task('late'),dueDate:plan.week},{...task('next'),dueDate:'2027-01-05'},task('other')];
  const ids=new Set(['pick']);
  const daily=suggestions(rows,plan,ids,true);
  expect(daily.selected.map(t=>t.id)).toEqual(['pick']);
  expect(daily.due.map(t=>t.id)).toEqual(['late','due','next']);
  expect(suggestions(rows,plan,ids,false).due.map(t=>t.id)).toEqual(['late','due']);
});
it('allows multiple picks, clearing the sprint only when its own task is removed',()=>{
  const picks=toggleWeek(chooseSprint(plan,'a'),'b');
  expect(picks.picks).toEqual(['a','b']);
  expect(toggleWeek(picks,'b').sprint).toBe('a');
  expect(toggleWeek(picks,'a')).toMatchObject({picks:['b'],sprint:undefined});
});
