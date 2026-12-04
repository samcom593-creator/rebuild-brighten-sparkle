begin;

create table if not exists galaxy_operations.team_call_results (
  id uuid primary key,
  agent_id uuid not null references public.agents(id),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  outcome text not null,
  note text not null default '' check (char_length(note) <= 500)
);
alter table galaxy_operations.team_call_results drop constraint if exists team_call_results_outcome_check;
alter table galaxy_operations.team_call_results add constraint team_call_results_outcome_check
  check (outcome in ('spoke', 'callback_requested', 'no_answer', 'left_voicemail', 'wrong_number',
                     'coming_back', 'not_returning', 'undecided'));
create index if not exists team_call_results_return_idx
  on galaxy_operations.team_call_results (agent_id, recorded_at desc, id desc)
  where outcome in ('coming_back', 'not_returning', 'undecided');
create index if not exists team_call_results_recent_idx
  on galaxy_operations.team_call_results (agent_id, recorded_at desc, id desc);
alter table galaxy_operations.team_call_results enable row level security;
revoke all on galaxy_operations.team_call_results from public, anon, authenticated;

create or replace function public.team_dashboard_call_history(p_agent_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public set statement_timeout = '2s'
as $$
begin
  if not exists (select 1 from public.team_dashboard_contacts(array[p_agent_id])) then
    raise exception 'Team member unavailable' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(c) order by c.recorded_at desc, c.id desc), '[]'::jsonb)
    from (select id, agent_id, recorded_at, outcome, note from galaxy_operations.team_call_results
      where agent_id = p_agent_id order by recorded_at desc, id desc limit 20) c);
end;
$$;

create or replace function public.log_team_dashboard_call(p_id uuid, p_agent_id uuid, p_outcome text, p_note text)
returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '2s'
as $$
declare
  entry galaxy_operations.team_call_results%rowtype;
  cleaned_note text := btrim(coalesce(p_note, ''));
begin
  if not exists (select 1 from public.team_dashboard_contacts(array[p_agent_id])) then
    raise exception 'Team member unavailable' using errcode = '42501';
  end if;
  insert into galaxy_operations.team_call_results (id, agent_id, recorded_by, outcome, note)
  values (p_id, p_agent_id, auth.uid(), p_outcome, cleaned_note)
  on conflict (id) do nothing returning * into entry;

  if not found then
    select * into strict entry from galaxy_operations.team_call_results
    where id = p_id and agent_id = p_agent_id and recorded_by = auth.uid()
      and outcome = p_outcome and note = cleaned_note;
  elsif p_outcome in ('spoke', 'callback_requested', 'coming_back', 'not_returning', 'undecided') then
    insert into galaxy_operations.team_contact_status as s (agent_id, talked_at, updated_by)
    values (p_agent_id, entry.recorded_at, auth.uid())
    on conflict (agent_id) do update set talked_at = excluded.talked_at, updated_by = excluded.updated_by
      where s.talked_at is null or s.talked_at < excluded.talked_at;
  end if;
  return to_jsonb(entry) - 'recorded_by';
end;
$$;

-- One index lookup per requested hire. Loss of contact and account inactivity are not return decisions.
create or replace function public.team_dashboard_return_plans(p_agent_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = public set statement_timeout = '2s'
as $$
begin
  if auth.uid() is null or (public.apex_is_admin() or public.has_role(auth.uid(), 'manager')) is not true then
    raise exception 'Team leadership access required' using errcode = '42501';
  end if;
  if cardinality(p_agent_ids) > 60 then
    raise exception 'Request up to 60 team members at a time' using errcode = '22023';
  end if;
  return (select coalesce(jsonb_object_agg(a.id, jsonb_build_object(
      'plan', coalesce(decision.outcome, 'unconfirmed'), 'note', decision.note, 'recorded_at', decision.recorded_at)), '{}'::jsonb)
    from public.agents a
    left join lateral (
      select c.outcome, c.note, c.recorded_at from galaxy_operations.team_call_results c
      where c.agent_id = a.id and c.outcome in ('coming_back','not_returning','undecided')
      order by c.recorded_at desc, c.id desc limit 1
    ) decision on true
    where a.id = any(p_agent_ids) and public.crm_can_read_agent_scope(a.id)
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and not public.is_placeholder_agent(a.agent_code,a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id));
end;
$$;

revoke all on function public.team_dashboard_return_plans(uuid[]) from public, anon;
grant execute on function public.team_dashboard_return_plans(uuid[]) to authenticated;
revoke all on function public.team_dashboard_call_history(uuid), public.log_team_dashboard_call(uuid,uuid,text,text) from public, anon;
grant execute on function public.team_dashboard_call_history(uuid), public.log_team_dashboard_call(uuid,uuid,text,text) to authenticated;
commit;
