grant delete on public.career_opportunities to authenticated;

create policy career_opportunities_remove_own on public.career_opportunities
for delete to authenticated
using (
  (select auth.uid()) = user_id
  and decision is distinct from 'added'
  and (source_stage = 'Researching' or decision = 'dismissed')
);
