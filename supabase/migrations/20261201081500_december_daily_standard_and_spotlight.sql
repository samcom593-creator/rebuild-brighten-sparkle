-- The agency hiring floor is independent of the personal one-hire goal.
insert into public.system_settings (key, value) values
  ('production_goal_daily', '16000'),
  ('producer_deal_goal_daily', '2'),
  ('producer_licensed_hire_goal_daily', '1'),
  ('goal_standard_label', 'Agency daily: $16,000 in posted annual premium and 2 licensed hires. Individual daily: 2 posted deals and 1 licensed hire.')
on conflict (key) do update set value = excluded.value;

-- One count for the signed-in recruiter's verified hires. The hire link
-- takes precedence over roster attribution when both exist.
create or replace function galaxy_operations.personal_licensed_hires(p_user uuid, p_day date)
returns integer language sql stable security definer set search_path = '' as $fn$
  with recruiters as (
    select distinct coalesce(m.canonical_agent_id, a.id) as agent_id
    from public.agents a
    left join public.profiles p on p.id = a.profile_id
    left join public.v_agent_canonical_map m on m.agent_id = a.id
    where a.user_id = p_user or p.user_id = p_user
  )
  select count(*)::integer
  from galaxy_operations.verified_agent_hire_dates h
  join public.agents a on a.id = h.agent_id
  left join lateral (
    select coalesce(m.canonical_agent_id, t.created_by) as recruiter_id
    from public.invite_tokens t
    left join public.v_agent_canonical_map m on m.agent_id = t.created_by
    where t.used_by_agent_id = a.id and t.kind = 'hire' and t.used_at is not null
    order by t.used_at, t.id limit 1
  ) invite on true
  left join public.v_agent_canonical_map fallback on fallback.agent_id = a.invited_by_manager_id
  where h.hire_day = p_day
    and a.license_status::text = 'licensed'
    and coalesce(invite.recruiter_id, fallback.canonical_agent_id, a.invited_by_manager_id) in (select agent_id from recruiters)
    and coalesce(a.account_mode, 'agent') = 'agent'
    and not public.is_placeholder_agent(a.agent_code, a.user_id)
    and not public.fn_agent_is_roster_excluded(a.id);
$fn$;
revoke all on function galaxy_operations.personal_licensed_hires(uuid,date) from public, anon, authenticated;

do $migration$
declare
  v_momentum text := pg_get_functiondef('public.get_my_agent_momentum()'::regprocedure);
  v_standard text := pg_get_functiondef('public.fn_daily_standard()'::regprocedure);
  v_save text := pg_get_functiondef('public.save_my_agent_momentum_targets(integer,integer,text)'::regprocedure);
  v_save_anchor constant text := 'p_deal_goal not between 1 and 50';
  v_momentum_anchor constant text := '''personal_deal_goal'', coalesce(v_target.deal_goal, (v_daily->>''goal'')::integer, 1),';
  v_standard_anchor constant text := 'ceil(v_ap_goal / greatest(v_avg, 1))';
begin
  if length(v_momentum) - length(replace(v_momentum, v_momentum_anchor, '')) <> length(v_momentum_anchor)
    or length(v_standard) - length(replace(v_standard, v_standard_anchor, '')) <> length(v_standard_anchor)
    or length(v_save) - length(replace(v_save, v_save_anchor, '')) <> length(v_save_anchor) then
    raise exception 'Unexpected daily goal definitions';
  end if;
  execute replace(v_momentum, v_momentum_anchor, $new$'personal_deal_goal', greatest(coalesce(v_target.deal_goal, 0), (v_daily->>'goal')::integer),
    'licensed_hires_today', galaxy_operations.personal_licensed_hires(v_user, v_today),
    'licensed_hire_goal', coalesce((select value::integer from public.system_settings where key = 'producer_licensed_hire_goal_daily'),1),
    'agency_ap_goal', coalesce((select value::numeric from public.system_settings where key = 'production_goal_daily'),16000),$new$);
  execute replace(v_standard, v_standard_anchor, 'ceil(v_ap_goal / (greatest(v_avg, 1) * greatest(v_deal_goal, 1)))');
  execute replace(replace(v_save, v_save_anchor, $new$p_deal_goal not between coalesce((
    select value::integer from public.system_settings where key = 'producer_deal_goal_daily'), 2) and 50$new$),
    'Choose 1–50 deals and 1–20 call reviews per day',
    'Set deals at or above the agency minimum, up to 50, and choose 1–20 call reviews per day');
end;
$migration$;

-- Posted AP only, with canonical roster attribution, and no customer data.
create or replace function galaxy_operations.production_spotlight(p_day date, p_include_hires boolean default true)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  with canonical_deals as materialized (
    select coalesce(m.canonical_agent_id, p.agent_id) as person_id,
           p.annual_premium, p.origin
    from public.v_production_canonical p
    left join public.v_agent_canonical_map m on m.agent_id = p.agent_id
    where p.posted_date = p_day and p.annual_premium > 0
  ), producers as (
    select a.id, a.display_name as name, round(sum(d.annual_premium),2) as ap,
           count(*)::integer as deals,
           coalesce(nullif(btrim(pr.avatar_url),''),nullif(btrim(pr.photo_url),'')) as photo_url
    from canonical_deals d
    join public.agents a on a.id = d.person_id
    left join lateral (
      select p.avatar_url, p.photo_url from public.profiles p
      where (p.id = a.profile_id or p.user_id = a.user_id)
        and (nullif(btrim(p.avatar_url),'') is not null or nullif(btrim(p.photo_url),'') is not null)
      order by (p.id = a.profile_id) desc nulls last, p.id limit 1
    ) pr on true
    where d.origin is distinct from 'external_daily_gap'
      and nullif(btrim(a.display_name),'') is not null
      and not public.is_placeholder_agent(a.agent_code,a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
    group by a.id, a.display_name, pr.avatar_url, pr.photo_url
    order by ap desc, deals desc, a.id limit 7
  )
  , hires as (
    select count(*)::integer as total,
           count(*) filter (where a.license_status::text = 'licensed')::integer as licensed
    from galaxy_operations.verified_agent_hire_dates h
    join public.agents a on a.id = h.agent_id
    where p_include_hires and h.hire_day = p_day
      and coalesce(a.account_mode, 'agent') = 'agent'
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  )
  select jsonb_build_object(
    'day', p_day,
    'hires', (select to_jsonb(hires) from hires),
    'total_ap', coalesce((select round(sum(annual_premium),2) from canonical_deals),0),
    'producers', coalesce((select jsonb_agg(to_jsonb(p) order by p.ap desc,p.deals desc,p.id) from producers p),'[]'::jsonb)
  );
$fn$;
revoke all on function galaxy_operations.production_spotlight(date,boolean) from public, anon, authenticated;
grant execute on function galaxy_operations.production_spotlight(date,boolean) to service_role;

create or replace function public.get_daily_production_spotlight()
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout = '5s' as $fn$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_day date;
  v_snapshot jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in to see the production spotlight' using errcode = '42501'; end if;
  select max(posted_date) into v_day
  from public.v_production_canonical
  where posted_date >= v_today - 7 and posted_date < v_today
    and annual_premium > 0 and agent_id is not null and origin is distinct from 'external_daily_gap';
  if v_day is null then return null; end if;
  v_snapshot := galaxy_operations.production_spotlight(v_day, false);
  if jsonb_array_length(v_snapshot->'producers') = 0 then return null; end if;
  return jsonb_build_object('show_on',v_today,'day',v_day,'producer',v_snapshot->'producers'->0);
end;
$fn$;
revoke all on function public.get_daily_production_spotlight() from public, anon, authenticated;
grant execute on function public.get_daily_production_spotlight() to authenticated;

-- A retry after a lost provider response must never publish the same day twice.
create table galaxy_operations.production_poster_delivery (
  production_day date primary key,
  claimed_at timestamptz not null default now(),
  delivered_at timestamptz,
  provider_message_id text
);
alter table galaxy_operations.production_poster_delivery enable row level security;
revoke all on galaxy_operations.production_poster_delivery from public, anon, authenticated;

create function public.claim_daily_production_poster(p_day date)
returns boolean language plpgsql security definer set search_path = '' as $fn$
declare
  v_claimed date;
begin
  if p_day is distinct from ((now() at time zone 'America/Phoenix')::date - 1) then
    return false;
  end if;
  insert into galaxy_operations.production_poster_delivery (production_day)
  values (p_day) on conflict do nothing returning production_day into v_claimed;
  return v_claimed is not null;
end;
$fn$;
revoke all on function public.claim_daily_production_poster(date) from public, anon, authenticated;
grant execute on function public.claim_daily_production_poster(date) to service_role;

create function public.finish_daily_production_poster(p_day date, p_message text)
returns boolean language sql security definer set search_path = '' as $fn$
  with receipt as (
    update galaxy_operations.production_poster_delivery
    set delivered_at = now(), provider_message_id = p_message
    where production_day = p_day and delivered_at is null and p_message ~ '^[0-9]{16,22}$'
    returning 1
  )
  select exists (select 1 from receipt);
$fn$;
revoke all on function public.finish_daily_production_poster(date,text) from public, anon, authenticated;
grant execute on function public.finish_daily_production_poster(date,text) to service_role;

-- After a verified vendor setup, the existing Call Log reconciler checks the
-- first real dial automatically. A second setup reuses a pending check.
create function galaxy_operations.watch_verified_dialer_setup()
returns trigger language plpgsql security definer set search_path = '' as $fn$
begin
  insert into public.readymode_commands (requested_by, kind, login, requested_at)
  values (new.requested_by, 'check_activity', new.login, coalesce(new.resolved_at, now()))
  on conflict (kind,login,states,campaigns) where status='pending' do nothing;
  return new;
end;
$fn$;
revoke all on function galaxy_operations.watch_verified_dialer_setup() from public, anon, authenticated;

create trigger watch_verified_dialer_setup
after update of status on public.readymode_commands
for each row when (
  old.status = 'pending' and new.status = 'verified'
  and new.kind in ('create_login','assign_states')
  and new.evidence->>'source' = 'owner_readback'
)
execute function galaxy_operations.watch_verified_dialer_setup();
