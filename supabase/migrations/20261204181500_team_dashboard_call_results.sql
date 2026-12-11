begin;

create table if not exists galaxy_operations.team_call_results (
  id uuid primary key,
  agent_id uuid not null references public.agents(id),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  outcome text not null check (outcome in ('spoke', 'callback_requested', 'no_answer', 'left_voicemail', 'wrong_number')),
  note text not null default '' check (char_length(note) <= 500)
);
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
  elsif p_outcome in ('spoke', 'callback_requested') then
    insert into galaxy_operations.team_contact_status as s (agent_id, talked_at, updated_by)
    values (p_agent_id, entry.recorded_at, auth.uid())
    on conflict (agent_id) do update set talked_at = excluded.talked_at, updated_by = excluded.updated_by
      where s.talked_at is null or s.talked_at < excluded.talked_at;
  end if;
  return to_jsonb(entry) - 'recorded_by';
end;
$$;

revoke all on function public.team_dashboard_call_history(uuid), public.log_team_dashboard_call(uuid,uuid,text,text) from public, anon;
grant execute on function public.team_dashboard_call_history(uuid), public.log_team_dashboard_call(uuid,uuid,text,text) to authenticated;
commit;
