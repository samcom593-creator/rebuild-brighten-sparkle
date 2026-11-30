create table if not exists galaxy_operations.team_checkins (
  id uuid primary key,
  agent_id uuid not null references public.agents(id),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  commitment text not null check (char_length(commitment) between 1 and 500),
  due_on date not null,
  transcript_url text,
  completed_at timestamptz,
  constraint team_checkin_transcript_url check (
    transcript_url is null or (
      length(transcript_url) <= 1000
      and transcript_url ~ '^https://app[.]fireflies[.]ai/view/[^[:space:]]+$'
    )
  )
);
alter table galaxy_operations.team_checkins enable row level security;
revoke all on galaxy_operations.team_checkins from public, anon, authenticated;
create index if not exists team_checkins_agent_recent
  on galaxy_operations.team_checkins (agent_id, created_at desc);
create index if not exists team_checkins_outstanding
  on galaxy_operations.team_checkins (agent_id, due_on) where completed_at is null;

create or replace function public.team_checkin_workspace(p_agent_id uuid default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
set statement_timeout = '8s'
as $$
declare
  admin boolean := public.apex_is_admin();
  today date := (now() at time zone 'America/Phoenix')::date;
begin
  if auth.uid() is null or (admin or public.has_role(auth.uid(), 'manager')) is not true then
    raise exception 'Team leadership access required' using errcode = '42501';
  end if;
  if p_agent_id is not null and public.crm_can_read_agent_scope(p_agent_id) is not true then
    raise exception 'Agent is outside your team' using errcode = '42501';
  end if;

  return (
    with recursive downline as (
      select p_agent_id as id, array[p_agent_id] as path where p_agent_id is not null
      union all
      select child.id, d.path || child.id
      from downline d join public.agents child on coalesce(child.manager_id, child.invited_by_manager_id) = d.id
      where not child.id = any(d.path) and cardinality(d.path) < 25
        and (child.canonical_agent_id is null or child.canonical_agent_id = child.id)
    ), relevant as materialized (
      select a.id, coalesce(nullif(btrim(a.display_name), ''), 'Team member') as name,
             a.next_action_text, a.next_action_due_at, a.next_step_stage_key, a.next_step_due_at,
             a.license_status::text as license,
             a.status::text in ('active','pending') and not coalesce(a.is_deactivated,false)
               and not coalesce(a.is_inactive,false) and not public.fn_agent_is_suspended(a.id) as active
      from public.agents a
      where (p_agent_id is null or exists (select 1 from downline d where d.id = a.id))
        and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
        and coalesce(a.account_mode,'agent') in ('agent','manager','admin')
        and not public.is_placeholder_agent(a.agent_code, a.user_id)
        and not public.fn_agent_is_roster_excluded(a.id)
        and (admin or public.crm_can_read_agent_scope(a.id))
    ), people_with_sales as materialized (
      select distinct r.id
      from public.v_production_canonical sale
      left join public.v_agent_canonical_map identity on identity.agent_id = sale.agent_id
      join relevant r on r.id = coalesce(identity.canonical_agent_id,sale.agent_id)
      where sale.posted_date <= today and sale.origin is distinct from 'external_daily_gap'
    ), commitments as materialized (
      select m.id::text as key, m.agent_id, r.name, m.commitment as action, m.due_on,
             'Check-in' as source, (admin or m.created_by = auth.uid()) as can_complete
      from galaxy_operations.team_checkins m join relevant r on r.id = m.agent_id
      where m.completed_at is null
      union all
      select 'followup:' || f.agent_id::text, f.agent_id, r.name, f.note, f.next_on, 'Owner follow-up', false
      from galaxy_operations.production_followups f join relevant r on r.id = f.agent_id
      where admin and f.resolved_at is null
      union all
      select 'action:' || r.id::text, r.id, r.name, coalesce(nullif(btrim(r.next_action_text), ''), 'Review planned next action'),
             r.next_action_due_at, 'Agent next action', false
      from relevant r where r.next_action_due_at is not null
      union all
      select 'stage:' || r.id::text, r.id, r.name, s.next_action_label,
             (r.next_step_due_at at time zone 'America/Phoenix')::date, 'Onboarding milestone', false
      from relevant r
      join public.next_step_stages s on s.stage_key = r.next_step_stage_key and not s.is_terminal
      left join people_with_sales sale on sale.id = r.id
      where r.active and r.next_action_due_at is null and isfinite(r.next_step_due_at)
        and r.next_step_stage_key <> 'first_deal' and sale.id is null
        and (r.next_step_stage_key <> 'hired_unlicensed' or r.license is distinct from 'licensed')
    )
    select jsonb_build_object(
      'today', today,
      'open_count', (select count(*) from commitments),
      'due_count', (select count(*) from commitments where due_on <= today),
      'deadlines', coalesce((select jsonb_agg(to_jsonb(x) order by due_on, name, key) from (
        select * from commitments order by due_on, name, key limit 100
      ) x), '[]'::jsonb),
      'recent_checkins', coalesce((select jsonb_agg(to_jsonb(x) order by agent_id) from (
        select m.agent_id, max(m.created_at) as last_checkin
        from galaxy_operations.team_checkins m join relevant r on r.id = m.agent_id
        where p_agent_id is null
        group by m.agent_id
      ) x), '[]'::jsonb),
      'history', coalesce((select jsonb_agg(to_jsonb(x) order by created_at desc, id) from (
        select m.id, m.created_at, m.commitment, m.due_on, m.transcript_url, m.completed_at,
               (admin or m.created_by = auth.uid()) as can_edit
        from galaxy_operations.team_checkins m join relevant r on r.id = m.agent_id
        where m.agent_id = p_agent_id
        order by m.created_at desc, m.id limit 12
      ) x), '[]'::jsonb)
    )
  );
end;
$$;

create or replace function public.save_team_checkin(
  p_agent_id uuid, p_meeting_id uuid, p_commitment text,
  p_due_on date, p_transcript_url text, p_complete boolean
)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  admin boolean := public.apex_is_admin();
  today date := (now() at time zone 'America/Phoenix')::date;
  saved uuid;
begin
  if auth.uid() is null or (admin or public.has_role(auth.uid(), 'manager')) is not true
      or public.crm_can_read_agent_scope(p_agent_id) is not true then
    raise exception 'Team leadership access required' using errcode = '42501';
  end if;
  if p_meeting_id is null or p_complete is null or not exists (
    select 1 from public.agents a where a.id = p_agent_id
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode,'agent') in ('agent','manager','admin')
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  ) then
    raise exception 'Check-in subject unavailable' using errcode = '22023';
  end if;
  if p_complete then
    update galaxy_operations.team_checkins m
    set completed_at = coalesce(m.completed_at, now())
    where m.id = p_meeting_id and m.agent_id = p_agent_id and (admin or m.created_by = auth.uid())
    returning m.id into saved;
  else
    if p_due_on is null or nullif(btrim(p_commitment), '') is null then
      raise exception 'Set the next action and deadline' using errcode = '22023';
    end if;
    insert into galaxy_operations.team_checkins as m (id, agent_id, created_by, commitment, due_on, transcript_url)
    select p_meeting_id, p_agent_id, auth.uid(), btrim(p_commitment), p_due_on, nullif(btrim(p_transcript_url), '')
    where p_due_on >= today or exists (
      select 1 from galaxy_operations.team_checkins existing
      where existing.id = p_meeting_id and existing.agent_id = p_agent_id and existing.due_on = p_due_on
    )
    on conflict (id) do update
    set commitment = excluded.commitment, due_on = excluded.due_on, transcript_url = excluded.transcript_url
    where m.agent_id = p_agent_id and (admin or m.created_by = auth.uid())
    returning m.id into saved;
  end if;
  if saved is null then
    raise exception 'The check-in could not be saved. Check the deadline and your access.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.team_checkin_workspace(uuid) from public, anon, authenticated;
revoke all on function public.save_team_checkin(uuid, uuid, text, date, text, boolean) from public, anon, authenticated;
grant execute on function public.team_checkin_workspace(uuid) to authenticated;
grant execute on function public.save_team_checkin(uuid, uuid, text, date, text, boolean) to authenticated;
