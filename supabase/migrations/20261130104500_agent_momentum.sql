create table if not exists galaxy_operations.agent_momentum_targets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  deal_goal integer not null check (deal_goal between 1 and 50),
  review_goal integer not null check (review_goal between 1 and 20),
  dashboard_focus text not null check (dashboard_focus in ('production', 'training', 'income'))
);

create table if not exists galaxy_operations.agent_call_reviews (
  user_id uuid not null references auth.users(id) on delete cascade,
  call_id uuid not null references public.readymode_dialer_calls(id) on delete cascade,
  takeaway text not null check (char_length(takeaway) between 12 and 300),
  reviewed_at timestamptz not null default now(),
  primary key (user_id, call_id)
);
create index if not exists agent_call_reviews_user_time on galaxy_operations.agent_call_reviews(user_id, reviewed_at desc);
alter table galaxy_operations.agent_momentum_targets enable row level security;
alter table galaxy_operations.agent_call_reviews enable row level security;
revoke all on galaxy_operations.agent_momentum_targets, galaxy_operations.agent_call_reviews from public, anon, authenticated;

create or replace function public.get_my_agent_momentum()
returns jsonb
language plpgsql stable security definer
set search_path = public, galaxy_operations
set statement_timeout = '8s'
as $$
declare
  v_user uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_week date := date_trunc('week', v_today)::date;
  v_target galaxy_operations.agent_momentum_targets%rowtype;
  v_daily jsonb := public.fn_my_daily_standard();
  v_reviews integer;
  v_points integer;
  v_recent jsonb;
  v_best integer;
  v_previous_best integer;
begin
  if v_user is null or not coalesce((v_daily->>'has_agent')::boolean, false) then
    return jsonb_build_object('has_agent', false);
  end if;
  select * into v_target from galaxy_operations.agent_momentum_targets where user_id = v_user;
  select count(*) filter (where reviewed_at >= v_today::timestamp at time zone 'America/Phoenix'),
         count(*) * 10
    into v_reviews, v_points
  from galaxy_operations.agent_call_reviews
  where user_id = v_user and reviewed_at >= v_week::timestamp at time zone 'America/Phoenix';
  select coalesce(jsonb_agg(call_id), '[]'::jsonb) into v_recent
  from (select call_id from galaxy_operations.agent_call_reviews where user_id = v_user order by reviewed_at desc limit 200) r;
  select max(per_day), max(per_day) filter (where posted_date < v_today) into v_best, v_previous_best
  from (
    select p.posted_date, count(*)::integer as per_day
    from public.v_production_canonical p
    where p.posted_date between v_today - 89 and v_today and p.agent_id in (
      select coalesce(m.canonical_agent_id, a.id)
      from public.agents a left join public.v_agent_canonical_map m on m.agent_id = a.id
      where a.user_id = v_user
    )
    group by p.posted_date
  ) daily;
  return v_daily || jsonb_build_object(
    'personal_deal_goal', coalesce(v_target.deal_goal, (v_daily->>'goal')::integer, 1),
    'ap_target', coalesce((select value::numeric from public.system_settings where key='producer_ap_goal_daily'), 1000),
    'ap_today', coalesce((v_daily->>'ap_today')::numeric,0),
    'review_goal', coalesce(v_target.review_goal, 1),
    'focus', coalesce(v_target.dashboard_focus, 'production'),
    'reviews_today', v_reviews, 'review_points_week', v_points,
    'reviewed_call_ids', v_recent, 'best_day_deals', coalesce(v_best, 0), 'previous_best_day_deals', coalesce(v_previous_best, 0)
  );
end
$$;

create or replace function public.save_my_agent_momentum_targets(p_deal_goal integer, p_review_goal integer, p_focus text)
returns jsonb
language plpgsql security definer
set search_path = public, galaxy_operations
as $$
begin
  if auth.uid() is null or not public.is_active_agent_login() then
    raise exception 'An active agent account is required' using errcode = '42501';
  end if;
  if p_deal_goal is null or p_deal_goal not between 1 and 50
    or p_review_goal is null or p_review_goal not between 1 and 20
    or p_focus is null or p_focus not in ('production', 'training', 'income') then
    raise exception 'Choose 1–50 deals and 1–20 call reviews per day' using errcode = '22023';
  end if;
  insert into galaxy_operations.agent_momentum_targets (user_id, deal_goal, review_goal, dashboard_focus)
  values (auth.uid(), p_deal_goal, p_review_goal, p_focus)
  on conflict (user_id) do update set deal_goal=excluded.deal_goal,
    review_goal=excluded.review_goal, dashboard_focus=excluded.dashboard_focus;
  return public.get_my_agent_momentum();
end
$$;

create or replace function public.record_my_agent_call_review(p_call_id uuid, p_takeaway text)
returns jsonb
language plpgsql security definer
set search_path = public, galaxy_operations
as $$
declare
  v_user uuid := auth.uid();
  v_takeaway text := btrim(coalesce(p_takeaway, ''));
  v_awarded uuid;
begin
  if v_user is null or not public.is_active_agent_login() or not exists (
    select 1 from public.readymode_dialer_calls c
    join public.agents a on a.id = c.agent_id and a.user_id = v_user
    join public.readymode_call_analysis analysis on analysis.call_id = c.id
    where c.id = p_call_id and coalesce(analysis.stage_reached, '') not in ('voicemail','no_contact')
  ) then
    raise exception 'This call is not eligible for your review' using errcode = '42501';
  end if;
  if char_length(v_takeaway) not between 12 and 300 then
    raise exception 'Write a takeaway between 12 and 300 characters' using errcode = '22023';
  end if;
  insert into galaxy_operations.agent_call_reviews (user_id, call_id, takeaway)
    values (v_user, p_call_id, v_takeaway)
    on conflict (user_id, call_id) do nothing
    returning call_id into v_awarded;
  return jsonb_build_object('call_id', p_call_id, 'points_awarded', case when v_awarded is null then 0 else 10 end);
end
$$;

revoke all on function public.get_my_agent_momentum() from public, anon, authenticated;
revoke all on function public.save_my_agent_momentum_targets(integer,integer,text) from public, anon, authenticated;
revoke all on function public.record_my_agent_call_review(uuid,text) from public, anon, authenticated;
grant execute on function public.get_my_agent_momentum() to authenticated;
grant execute on function public.save_my_agent_momentum_targets(integer,integer,text) to authenticated;
grant execute on function public.record_my_agent_call_review(uuid,text) to authenticated;

-- Continue the existing verified wins outbox to the writer's email and the team
-- Discord channel. The Slack event sets the eligibility; nothing is backfilled.
insert into public.system_settings (key,value)
values ('discord_deal_celebrations_enabled','true')
on conflict (key) do nothing;

create or replace function public.enqueue_agent_deal_win_channels()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  insert into public.outbox_events(aggregate_type,aggregate_id,event_type,destination,payload,idempotency_key,correlation_id)
  values
    (new.aggregate_type,new.aggregate_id,'deal.posted','email','{}'::jsonb,
       regexp_replace(new.idempotency_key, ':slack$', '') || ':email',new.correlation_id),
    (new.aggregate_type,new.aggregate_id,'deal.posted','discord','{}'::jsonb,
       regexp_replace(new.idempotency_key, ':slack$', '') || ':discord',new.correlation_id)
  on conflict (idempotency_key) do nothing;
  return new;
exception when others then
  raise warning 'Deal win channel queue failed for outbox %', new.id;
  return new;
end
$$;
revoke all on function public.enqueue_agent_deal_win_channels() from public, anon, authenticated;

drop trigger if exists trg_agent_deal_win_channels on public.outbox_events;
create trigger trg_agent_deal_win_channels after insert on public.outbox_events
for each row when (
  new.event_type='deal.posted' and new.destination='slack' and
  new.aggregate_type in ('deal','external_production_deal') and new.idempotency_key like '%:slack'
) execute function public.enqueue_agent_deal_win_channels();

-- The default Discord pause remains in effect for every other event. The
-- separately enabled deal route still requires the primary outbox receipt.
create or replace function public.fn_block_paused_discord_outbox()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if public.fn_discord_paused() and not (
    new.event_type='deal.posted' and new.destination='discord'
    and new.aggregate_type in ('deal','external_production_deal')
    and exists (select 1 from public.system_settings where key='discord_deal_celebrations_enabled' and value='true')
  ) then return null; end if;
  return new;
exception when others then
  return new;
end
$$;

insert into public.system_settings(key,value) values ('producer_ap_goal_daily','1000')
on conflict (key) do update set value=excluded.value;

create or replace function public.get_daily_production_targets(p_scope text)
returns jsonb
language plpgsql stable security definer set search_path=public
set statement_timeout='8s'
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_per_agent numeric := coalesce((select value::numeric from public.system_settings where key='producer_ap_goal_daily'),1000);
  v_agency numeric := coalesce((select value::numeric from public.system_settings where key='production_goal_daily'),14000);
  v_result jsonb;
begin
  if auth.uid() is null or p_scope is null or p_scope not in ('team','agency')
    or (p_scope='agency' and not public.apex_is_admin()) then
    raise exception 'Production target access denied' using errcode='42501';
  end if;
  if p_scope='agency' then
    return jsonb_build_object('per_agent_ap',v_per_agent,'target_ap',v_agency,
      'agency_baseline_producers',ceil(v_agency/nullif(v_per_agent,0)),'today',v_today);
  end if;
  with team as (
    select m.agent_id from public.my_downline_agent_ids() m
    union
    select a.id from public.agents a where a.user_id=auth.uid()
  ), canonical_team as materialized (
    select distinct coalesce(m.canonical_agent_id,t.agent_id) as id
    from team t left join public.v_agent_canonical_map m on m.agent_id=t.agent_id
  ), eligible as (
    select a.id from canonical_team t join public.agents a on a.id=t.id
    where a.status::text='active' and a.license_status::text='licensed'
      and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and not public.is_placeholder_agent(a.agent_code,a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id) and not public.fn_agent_is_suspended(a.id)
  ), production_by_agent as (
    select p.agent_id,
      coalesce(sum(p.annual_premium) filter (where p.posted_date=v_today),0) as today_ap,
      coalesce(sum(p.annual_premium),0) as month_ap, count(*) as month_deals
    from public.v_production_canonical p join eligible e on e.id=p.agent_id
    where p.posted_date between date_trunc('month',v_today)::date and v_today
    group by p.agent_id
  )
  select jsonb_build_object('per_agent_ap',v_per_agent,'target_ap',
      count(*)*v_per_agent,
    'eligible_agents',count(*),'hit_agents',count(*) filter (where coalesce(p.today_ap,0)>=v_per_agent),
    'posted_ap',coalesce(sum(p.today_ap),0),'agency_baseline_producers',ceil(v_agency/nullif(v_per_agent,0)),
    'month_ap', coalesce(sum(p.month_ap),0), 'month_deals', coalesce(sum(p.month_deals),0),
    'agents', coalesce(jsonb_agg(jsonb_build_object(
      'id',e.id, 'display_name',a.display_name, 'today_ap',coalesce(p.today_ap,0),
      'month_ap',coalesce(p.month_ap,0),'month_deals',coalesce(p.month_deals,0)
    ) order by p.month_ap desc nulls last,a.display_name,e.id), '[]'::jsonb),
    'today',v_today)
  into v_result from eligible e
  join public.agents a on a.id=e.id
  left join production_by_agent p on p.agent_id=e.id;
  return v_result;
end
$$;

revoke all on function public.get_daily_production_targets(text) from public, anon, authenticated;
grant execute on function public.get_daily_production_targets(text) to authenticated;

-- The owner's planning assumptions stay behind the primary owner identity.
-- The advance illustration is independent of contracts, payable amounts and cash receipts.
create or replace function public.get_owner_advance_forecast()
returns jsonb
language plpgsql stable security definer set search_path=public
set statement_timeout='8s'
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_start date := date_trunc('month', v_today)::date;
  v_prev date := (v_start - interval '1 month')::date;
  v_next date := (v_start + interval '1 month')::date;
  v_rate constant numeric := 1.25;
  v_months constant integer := 9;
  v_ap numeric;
  v_prev_ap numeric;
begin
  if auth.uid() is null or auth.uid() is distinct from public.fn_recruit_sam_user_id()
      or not public.apex_is_admin() then
    return null;
  end if;
  with my_agents as (
    select distinct coalesce(m.canonical_agent_id,a.id) as id
    from public.agents a left join public.v_agent_canonical_map m on m.agent_id=a.id
    where a.user_id=auth.uid()
  )
  select coalesce(sum(p.annual_premium) filter (where p.posted_date >= v_start),0),
         coalesce(sum(p.annual_premium) filter (where p.posted_date < v_start),0)
  into v_ap,v_prev_ap
  from public.v_production_canonical p join my_agents a on a.id=p.agent_id
  where p.posted_date between v_prev and v_today;

  return jsonb_build_object('posted_ap',v_ap,'comp_rate',v_rate*100,'advance_months',v_months,
    'current_advance',round(v_ap*v_rate*v_months/12,2),
    'prior_advance',round(v_prev_ap*v_rate*v_months/12,2),
    'month_end_advance',round(v_ap*(v_next-v_start)/(v_today-v_start+1)*v_rate*v_months/12,2));
end
$$;

revoke all on function public.get_owner_advance_forecast() from public, anon, authenticated;
grant execute on function public.get_owner_advance_forecast() to authenticated;
