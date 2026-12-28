-- Lead training check-in. Sam 2026-12-09: a quick link on every agent's Home
-- and on the owner's, "so we can see who's actively in training and who needs
-- leads", then tap to dispense leads to them, with a group setting for each
-- portion of the distribution.
--
-- Agents tap "I'm in lead training" (one row per agent per Phoenix day). The
-- owner's Lead training page reads lead_training_board(): today's check-ins,
-- split into Licensed and Not licensed yet, with their leads, pauses and states,
-- plus each group's saved drop settings. Sending reuses lead_view_pause_set and
-- lead_pool_assign from the page, so every Lead Manager guard still applies.
--
-- Also: pipeline_selling_agents() states now include the states the owner has
-- dropped each agent in by hand over the last 90 days (the Lead Manager memory),
-- so the Flip deal picker can answer "who has California" for more agents.
begin;
set local lock_timeout = '2s';

create table if not exists galaxy_operations.lead_training_checkins (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  checked_in_at timestamptz not null default now(),
  primary key (user_id, day)
);
revoke all on galaxy_operations.lead_training_checkins from public, anon, authenticated;

create table if not exists galaxy_operations.lead_training_groups (
  group_key text primary key check (group_key in ('licensed','unlicensed')),
  pool text not null default 'dialer' check (pool in ('dialer','marketing')),
  pack_size integer not null default 100 check (pack_size between 1 and 1000),
  tiers text[] not null default '{A,B}',
  use_states boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
revoke all on galaxy_operations.lead_training_groups from public, anon, authenticated;
insert into galaxy_operations.lead_training_groups(group_key, pool, pack_size, tiers, use_states)
values ('licensed','dialer',200,'{A,B}',true), ('unlicensed','dialer',100,'{A,B}',false)
on conflict (group_key) do nothing;

create or replace function galaxy_operations.phoenix_today() returns date
language sql stable set search_path='' as $$ select (now() at time zone 'America/Phoenix')::date $$;

-- The agent's own states: licence record, texted states, owner's saved Lead
-- Manager states, and the states of hand drops in the last 90 days.
create or replace function galaxy_operations.agent_known_states(p_user uuid) returns text[]
language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(distinct s.st order by s.st), '{}'::text[]) from (
    select upper(btrim(x)) as st from public.agents a cross join unnest(a.license_states) x where a.user_id=p_user
    union all select upper(btrim(x)) from public.agent_state_replies sr join public.agents a on a.id=sr.agent_id
      cross join unnest(sr.states) x where a.user_id=p_user
    union all select upper(btrim(x)) from galaxy_operations.lead_drop_prefs lp cross join unnest(lp.states) x where lp.user_id=p_user
    union all select upper(btrim(x.st)) from public.lead_bundles b
      join public.lead_bundle_grants g on g.bundle_id=b.id and g.user_id=p_user
      cross join lateral jsonb_array_elements_text(case when jsonb_typeof(b.criteria->'states')='array' then b.criteria->'states' else '[]'::jsonb end) x(st)
      where b.created_at > now()-interval '90 days' and b.created_by is not null and b.criteria ? 'pool' and b.criteria ? 'sort'
        and not (b.criteria ?| array['morning_batch','starter_pack','blend','recipe','granted_by','agent_id','kind','repair_ref'])
  ) s where s.st in (select z.state from public.us_state_timezones z)
$$;
revoke all on function galaxy_operations.agent_known_states(uuid) from public, anon, authenticated;

drop function if exists public.pipeline_selling_agents();
create function public.pipeline_selling_agents() returns table(agent_id uuid, name text, agent_code text, states text[])
language sql stable security definer set search_path='' as $$
  with posted as materialized (
    select distinct coalesce(m.canonical_agent_id,p.agent_id) as agent_id
    from public.v_production_canonical p left join public.v_agent_canonical_map m on m.agent_id=p.agent_id
    where p.posted_date between (now() at time zone 'America/Phoenix')::date-29 and (now() at time zone 'America/Phoenix')::date
      and p.origin is distinct from 'external_daily_gap'
  )
  select a.id, r.display_name, r.agent_code, galaxy_operations.agent_known_states(a.user_id)
  from public.v_apex_roster r
  join posted p on p.agent_id=r.id join public.agents a on a.id=r.id
  where (exists(select public.pipeline_my_writer_ids()) or (select public.is_sam()))
    and a.user_id is not null and a.user_id<>(select auth.uid())
    and a.status::text='active' and r.license_status::text='licensed'
    and not public.fn_agent_is_suspended(a.id) and not public.fn_user_login_blocked(a.user_id)
    and not public.fn_user_is_suspended(a.user_id)
  order by r.display_name,a.id
$$;
revoke all on function public.pipeline_selling_agents() from public,anon;
grant execute on function public.pipeline_selling_agents() to authenticated;

-- Agent side: check in for today. Idempotent.
create or replace function public.lead_training_check_in() returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid := auth.uid(); at timestamptz;
begin
  if me is null or not exists (select 1 from public.agents a where a.user_id=me and a.status::text='active'
      and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)) then
    raise exception 'Only active agents can check in for lead training.' using errcode='42501';
  end if;
  insert into galaxy_operations.lead_training_checkins(user_id, day) values (me, galaxy_operations.phoenix_today())
  on conflict (user_id, day) do nothing;
  select c.checked_in_at into at from galaxy_operations.lead_training_checkins c where c.user_id=me and c.day=galaxy_operations.phoenix_today();
  return jsonb_build_object('checked_in', true, 'checked_in_at', at);
end $$;
revoke all on function public.lead_training_check_in() from public, anon;
grant execute on function public.lead_training_check_in() to authenticated;

create or replace function public.my_lead_training_status() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'eligible', exists (select 1 from public.agents a where a.user_id=auth.uid() and a.status::text='active'
        and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)),
    'checked_in_at', (select c.checked_in_at from galaxy_operations.lead_training_checkins c
        where c.user_id=auth.uid() and c.day=galaxy_operations.phoenix_today()),
    'unworked_leads', (select count(i.id)::int from public.lead_bundle_grants g
        join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
        join public.lead_bundle_items i on i.bundle_id=b.id and i.removed_at is null and i.status='new'
        where g.user_id=auth.uid() and g.revoked_at is null))
$$;
revoke all on function public.my_lead_training_status() from public, anon;
grant execute on function public.my_lead_training_status() to authenticated;

-- Owner side: today's check-ins with what the owner needs to send leads.
create or replace function public.lead_training_board() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v jsonb;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can send training leads.' using errcode='42501';
  end if;
  with today as (select galaxy_operations.phoenix_today() as d),
  checked as (
    select c.user_id, c.checked_in_at from galaxy_operations.lead_training_checkins c, today t where c.day=t.d
  ), agent as (
    select distinct on (a.user_id) a.user_id, a.display_name, a.license_status::text as license_status
    from public.agents a join checked c on c.user_id=a.user_id
    order by a.user_id, (a.canonical_agent_id is null) desc, a.created_at
  ), held as (
    select g.user_id, count(i.id)::int as live_leads, count(i.id) filter (where i.status='new')::int as unworked
    from public.lead_bundle_grants g
    join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
    join public.lead_bundle_items i on i.bundle_id=b.id and i.removed_at is null
    where g.revoked_at is null and g.user_id in (select user_id from checked)
    group by g.user_id
  )
  select jsonb_build_object(
    'day', (select d from today),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('group_key',x.group_key,'pool',x.pool,'pack_size',x.pack_size,
        'tiers',x.tiers,'use_states',x.use_states,'updated_at',x.updated_at) order by x.group_key)
        from galaxy_operations.lead_training_groups x), '[]'::jsonb),
    'agents', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', c.user_id,
        'name', coalesce(a.display_name, 'Agent'),
        'group_key', case when a.license_status='licensed' then 'licensed' else 'unlicensed' end,
        'checked_in_at', c.checked_in_at,
        'live_leads', coalesce(h.live_leads,0),
        'unworked', coalesce(h.unworked,0),
        'view_paused', exists (select 1 from galaxy_operations.lead_view_pauses vp where vp.user_id=c.user_id),
        'hold_reason', (select lh.reason from public.lead_agent_holds lh where lh.user_id=c.user_id and lh.lifted_at is null
                          and lh.reason is distinct from 'Leads paused by owner' limit 1),
        'can_receive', galaxy_operations.lead_recipient_available(c.user_id),
        'states', to_jsonb(galaxy_operations.agent_known_states(c.user_id))
      ) order by coalesce(h.unworked,0), c.checked_in_at)
      from checked c left join agent a on a.user_id=c.user_id left join held h on h.user_id=c.user_id), '[]'::jsonb)
  ) into v;
  return v;
end $$;
revoke all on function public.lead_training_board() from public, anon;
grant execute on function public.lead_training_board() to authenticated;

create or replace function public.lead_training_group_set(p_group text, p_pool text, p_pack_size integer, p_tiers text[], p_use_states boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can change training lead settings.' using errcode='42501';
  end if;
  update galaxy_operations.lead_training_groups set
    pool = p_pool,
    pack_size = p_pack_size,
    tiers = coalesce((select array_agg(distinct upper(btrim(t)) order by upper(btrim(t))) from unnest(p_tiers) t
                       where upper(btrim(t)) in ('S','A','B','C','D','F')), '{}'::text[]),
    use_states = coalesce(p_use_states, false),
    updated_at = now(), updated_by = auth.uid()
  where group_key = p_group;
  if not found then raise exception 'Pick Licensed or Not licensed yet.' using errcode='22023'; end if;
  return jsonb_build_object('group_key', p_group);
end $$;
revoke all on function public.lead_training_group_set(text,text,integer,text[],boolean) from public, anon;
grant execute on function public.lead_training_group_set(text,text,integer,text[],boolean) to authenticated;

commit;
