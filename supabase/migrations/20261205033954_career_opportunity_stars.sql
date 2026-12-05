alter table public.career_opportunities add column starred boolean not null default false;
grant update (starred) on public.career_opportunities to authenticated;
