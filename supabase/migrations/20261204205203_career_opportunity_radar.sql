create table public.career_opportunities (
 id text not null,
 user_id uuid not null references auth.users(id) on delete cascade,
 title text not null, organization text not null default '', category text not null default 'Career',
 description text not null default '', relevance text not null default '',
 deadline date, closing_note text, source_url text, source_stage text not null default 'Researching',
 portal_fit integer check (portal_fit between 0 and 100), portal_assessment jsonb,
 assessment jsonb, timeline jsonb, suggested_goal_id text,
 decision text check (decision in ('later','dismissed','added')),
 created_at timestamptz not null default now(),
 primary key (user_id,id)
);
alter table public.career_opportunities enable row level security;
revoke all on public.career_opportunities from anon, authenticated;
grant select on public.career_opportunities to authenticated;
grant update (decision) on public.career_opportunities to authenticated;
grant all on public.career_opportunities to service_role;
create policy career_opportunities_read_own on public.career_opportunities for select to authenticated using ((select auth.uid())=user_id);
create policy career_opportunities_decide_own on public.career_opportunities for update to authenticated using ((select auth.uid())=user_id) with check ((select auth.uid())=user_id);
create index career_opportunities_queue_idx on public.career_opportunities(user_id,decision,deadline);
create or replace function public.career_opportunity_add_task(opportunity_id text, target_goal_id text, task_title text, task_due_date text)
returns void language plpgsql security invoker set search_path = '' as $$
declare caller uuid := auth.uid(); selected_decision text; selected_stage text;
begin
 if caller is null or length(trim(coalesce(task_title,'')))=0 then raise exception 'Invalid task'; end if;
 if task_due_date is not null then perform task_due_date::date; end if;
 select o.decision,o.source_stage into selected_decision,selected_stage from public.career_opportunities o
 where o.user_id=caller and o.id=opportunity_id for update;
 if not found then raise exception 'Opportunity not found'; end if;
 if selected_decision='added' then return; end if;
 if selected_decision='dismissed' or selected_stage<>'Researching' then raise exception 'Opportunity is not open for review'; end if;
 if not exists (select 1 from public.goals g where g.id=target_goal_id and g.user_id=caller and g.domain_id='career') then raise exception 'Choose a Career goal'; end if;
 if exists (with recursive ancestors as (
  select g.id,g.parent_goal_id,g.archived_at,g.completed_at from public.goals g where g.id=target_goal_id and g.user_id=caller
  union
  select p.id,p.parent_goal_id,p.archived_at,p.completed_at from public.goals p join ancestors a on p.id=a.parent_goal_id where p.user_id=caller
 ) select 1 from ancestors where archived_at is not null or completed_at is not null) then raise exception 'Choose an active Career goal'; end if;
 insert into public.habits(id,user_id,goal_id,title,kind,done_today,completed,due_date,created_at,completions,source_ref)
 values('radar-task-'||gen_random_uuid()::text,caller,target_goal_id,trim(task_title),'task',false,false,task_due_date,(extract(epoch from now())*1000)::bigint,'[]'::jsonb,'career-radar:'||opportunity_id)
 on conflict (user_id,source_ref) do nothing;
 update public.career_opportunities set decision='added' where user_id=caller and id=opportunity_id;
end $$;
revoke all on function public.career_opportunity_add_task(text,text,text,text) from public,anon;
grant execute on function public.career_opportunity_add_task(text,text,text,text) to authenticated;
