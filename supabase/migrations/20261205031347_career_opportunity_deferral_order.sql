-- Queue position for Review later, stored as milliseconds since the Unix epoch.
alter table public.career_opportunities add column deferred_at bigint;
grant update (deferred_at) on public.career_opportunities to authenticated;
