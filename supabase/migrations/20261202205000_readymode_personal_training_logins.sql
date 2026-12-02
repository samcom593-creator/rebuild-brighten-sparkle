-- A confirmed second Galaxy login can read the same person's Readymode calls.
-- Each vendor call keeps one agent_id for agency totals and conversion rates.
create table galaxy_operations.readymode_training_login_links (
  viewer_agent_id uuid primary key references public.agents(id),
  reporting_agent_id uuid not null references public.agents(id),
  confirmed_at timestamptz not null default now(),
  check (viewer_agent_id <> reporting_agent_id)
);
alter table galaxy_operations.readymode_training_login_links enable row level security;
revoke all on galaxy_operations.readymode_training_login_links from public, anon, authenticated;

create function public.my_additional_readymode_agent_ids()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select reporting.id
  from galaxy_operations.readymode_training_login_links link
  join public.agents viewer on viewer.id = link.viewer_agent_id
  join public.agents reporting on reporting.id = link.reporting_agent_id
  where viewer.user_id = (select auth.uid())
    and viewer.status::text = 'active' and reporting.status::text = 'active'
    and viewer.is_inactive is not true and viewer.is_deactivated is not true
    and reporting.is_inactive is not true and reporting.is_deactivated is not true
$$;
revoke all on function public.my_additional_readymode_agent_ids() from public, anon, authenticated;
grant execute on function public.my_additional_readymode_agent_ids() to authenticated;

-- Both personal reports retain the existing team permission gate. The recording
-- signer and storage policy grant the alternate login only the owner's redacted audio.
do $patch$
declare
  edit record;
  definition text;
begin
  for edit in select * from (values
    ('public.readymode_training_audit(integer,boolean)',
     'p_team is true or a.user_id = v_user',
     'p_team is true or a.user_id = v_user or a.id in (select public.my_additional_readymode_agent_ids())'),
    ('public.readymode_training_sources(integer,boolean)',
     'coalesce(canonical.user_id, a.user_id) = v_user)',
     'coalesce(canonical.user_id, a.user_id) = v_user or c.agent_id in (select public.my_additional_readymode_agent_ids()))'),
    ('public.my_readymode_recordings(boolean)',
     'coalesce(canonical.user_id,a.user_id)=auth.uid()',
     '(coalesce(canonical.user_id,a.user_id)=auth.uid() or a.id in (select public.my_additional_readymode_agent_ids()))'),
    ('public.my_readymode_recordings(boolean)',
     'where c.agent_id in (select id from public.agents where user_id=auth.uid())',
     'where c.agent_id in (select id from public.agents where user_id=auth.uid()) or c.agent_id in (select public.my_additional_readymode_agent_ids())'),
    ('public.call_audio_for(uuid[])',
     'or c.agent_id in (select g.id from public.agents g where g.user_id = auth.uid())',
     'or c.agent_id in (select g.id from public.agents g where g.user_id = auth.uid()) or c.agent_id in (select public.my_additional_readymode_agent_ids())'),
    ('public.can_play_call_audio(text)',
     'or c.agent_id in (select g.id from public.agents g where g.user_id = auth.uid())',
     'or c.agent_id in (select g.id from public.agents g where g.user_id = auth.uid()) or c.agent_id in (select public.my_additional_readymode_agent_ids())')
  ) edits(signature, old_clause, new_clause)
  loop
    definition := pg_get_functiondef(edit.signature::regprocedure);
    if length(definition)-length(replace(definition,edit.old_clause,'')) <> length(edit.old_clause) then
      raise exception 'Unexpected personal call scope in %',edit.signature;
    end if;
    execute replace(definition, edit.old_clause, edit.new_clause);
  end loop;
end $patch$;

-- The graded-call view uses the caller's RLS on both tables.
create policy readymode_confirmed_login_call_read on public.readymode_dialer_calls
for select to authenticated using (agent_id in (select public.my_additional_readymode_agent_ids()));
create policy readymode_confirmed_login_grade_read on public.readymode_call_analysis
for select to authenticated using (exists (
  select 1 from public.readymode_dialer_calls c where c.id=readymode_call_analysis.call_id
  and c.agent_id in (select public.my_additional_readymode_agent_ids())
));

-- Owner-confirmed Dec 2. Keep the accepted contracting profile as the reporting
-- identity. Skip environments that do not contain these two exact identities.
insert into galaxy_operations.readymode_training_login_links(viewer_agent_id,reporting_agent_id)
select viewer.id, reporting.id
from public.agents viewer cross join public.agents reporting
where viewer.id='78b1f6e3-6da7-46fc-9ce2-0756f694d870'
  and viewer.user_id='c5f5e691-ce61-43c8-983a-bd01944b137f'
  and reporting.id='ccdee7a1-6cd4-45f9-b500-52d02c49fc90'
  and reporting.user_id='143154c6-641b-4615-b9b3-296b94745c26'
  and viewer.display_name='Nasir Silas' and reporting.display_name=viewer.display_name;
