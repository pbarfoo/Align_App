alter table public.habits add column if not exists note text;

-- Snapshot the listing at the moment of pursuit; do not overwrite personal
-- notes when listings are re-scored or refreshed later.
create or replace function public.radar_task_note(o public.career_opportunities)
returns text language plpgsql stable security invoker set search_path = '' as $$
declare score numeric; k text; rating jsonb; valid boolean := true; milestones text; factors text;
begin
  foreach k in array array['goalFit','strategicValue','feasibility','timing'] loop
    rating := o.assessment -> k;
    if rating is null or jsonb_typeof(rating) <> 'number' then valid := false; exit; end if;
    if (rating::text)::numeric not between 0 and 100 then valid := false; exit; end if;
  end loop;
  if valid then
    score := round((o.assessment->>'goalFit')::numeric * .40 + (o.assessment->>'strategicValue')::numeric * .25 + (o.assessment->>'feasibility')::numeric * .20 + (o.assessment->>'timing')::numeric * .15);
    factors := format('Goal fit: %s/100 · Strategic value: %s/100 · Feasibility: %s/100 · Timing: %s/100', o.assessment->>'goalFit', o.assessment->>'strategicValue', o.assessment->>'feasibility', o.assessment->>'timing');
  end if;
  if o.portal_fit between 0 and 100 then
    score := o.portal_fit;
    factors := case when jsonb_typeof(o.portal_assessment) = 'object' then (select string_agg(initcap(key) || ': ' || value, ' · ' order by key) from jsonb_each_text(o.portal_assessment) where key <> 'version') end;
  end if;
  if jsonb_typeof(o.timeline) = 'array' then
    select string_agg(t->>'label' || ': ' || (t->>'date'), E'\n' order by t->>'date') into milestones from jsonb_array_elements(o.timeline) t where t->>'label' is not null and t->>'date' is not null;
  end if;
  return concat_ws(E'\n\n', o.title,
    nullif(concat_ws(' · ', nullif(o.organization,''), nullif(o.category,'')),''),
    'Radar fit: ' || coalesce(score::text || '/100','Unscored'), factors,
    nullif(o.description,''), case when nullif(o.relevance,'') is not null then 'Relevance / next steps: ' || o.relevance end,
    'Official deadline: ' || coalesce(o.deadline::text,'Not published'), nullif(o.closing_note,''),
    case when milestones is not null then 'Key dates:' || E'\n' || milestones end,
    case when nullif(o.source_url,'') is not null then 'Source: ' || o.source_url end);
end $$;
revoke all on function public.radar_task_note(public.career_opportunities) from public, anon;
grant execute on function public.radar_task_note(public.career_opportunities) to authenticated, service_role;

create or replace function public.career_opportunity_add_task(opportunity_id text, target_goal_id text, task_title text, task_due_date text)
returns void language plpgsql security invoker set search_path = '' as $$
declare caller uuid := auth.uid(); selected public.career_opportunities;
begin
 if caller is null or length(trim(coalesce(task_title,'')))=0 then raise exception 'Invalid task'; end if;
 if task_due_date is not null then perform task_due_date::date; end if;
 select o.* into selected from public.career_opportunities o where o.user_id=caller and o.id=opportunity_id for update;
 if not found then raise exception 'Opportunity not found'; end if;
 if selected.decision='added' then return; end if;
 if selected.decision='dismissed' or selected.source_stage<>'Researching' then raise exception 'Opportunity is not open for review'; end if;
 if not exists (select 1 from public.goals g where g.id=target_goal_id and g.user_id=caller and g.domain_id='career') then raise exception 'Choose a Career goal'; end if;
 if exists (with recursive ancestors as (
  select g.id,g.parent_goal_id,g.archived_at,g.completed_at from public.goals g where g.id=target_goal_id and g.user_id=caller
  union
  select p.id,p.parent_goal_id,p.archived_at,p.completed_at from public.goals p join ancestors a on p.id=a.parent_goal_id where p.user_id=caller
 ) select 1 from ancestors where archived_at is not null or completed_at is not null) then raise exception 'Choose an active Career goal'; end if;
 insert into public.habits(id,user_id,goal_id,title,kind,done_today,completed,due_date,created_at,completions,source_ref,note)
 values('radar-task-'||gen_random_uuid()::text,caller,target_goal_id,trim(task_title),'task',false,false,task_due_date,(extract(epoch from now())*1000)::bigint,'[]'::jsonb,'career-radar:'||opportunity_id,public.radar_task_note(selected))
 on conflict (user_id,source_ref) do nothing;
 update public.career_opportunities set decision='added' where user_id=caller and id=opportunity_id;
end $$;
revoke all on function public.career_opportunity_add_task(text,text,text,text) from public,anon;
grant execute on function public.career_opportunity_add_task(text,text,text,text) to authenticated;

-- Backfill existing linked tasks, only when notes are empty. The exact
-- source reference keeps a prior edition distinct from a new listing.
update public.habits h set note=public.radar_task_note(o)
from public.career_opportunities o
where h.user_id=o.user_id and h.kind='task' and nullif(trim(h.note),'') is null
and (h.source_ref='career-radar:'||o.id or h.source_ref='portal:radar:'||regexp_replace(o.id,'^portal-radar-',''));
