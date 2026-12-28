-- Galaxy Dialer analytics (Sam, 2026-12-09, after the worst sales day: "Make the analytics flawless").
--
-- One source for every dialing number on the site. Calls come from both dialers while both exist:
--   readymode_dialer_calls (ReadyMode, agent_raw = login) and dialer_call_log (Galaxy Dialer, dialer_user = login).
-- A "conversation" is a call of 60 seconds or more. A sale is a posted deal (duplicates excluded), dated by
-- posted_at, then submitted_at, then created_at. Phoenix days throughout. Nothing here is estimated.
--
--   galaxy_operations.dialer_calls_v          every call with the portal agent it belongs to
--   public.galaxy_dialer_analytics(p_days)    owner: days, agents, hours, today vs the 10-weekday baseline, who is missing
--   public.galaxy_my_dialer_stats()           agent: my numbers today / this week, close rate, rank among dialers

create or replace view galaxy_operations.dialer_calls_v as
  with rm_login as (
    -- ReadyMode login -> portal agent, via the dialer-access board (rm_user_id -> dialer_access) and personal logins
    select distinct on (lower(l.login)) lower(l.login) as login, l.agent_id
    from (
      select pl.login_id as login, pl.agent_id from galaxy_operations.readymode_personal_logins pl where pl.login_id is not null
    ) l
    where l.agent_id is not null
  ),
  gx_login as (
    select l.dialer_user, (select a.id from public.agents a where a.user_id = l.user_id order by a.created_at limit 1) as agent_id
    from public.dialer_agent_logins l where l.owner_switch
  )
  select 'readymode'::text as source, r.external_call_id as call_id, r.agent_raw as login,
         coalesce(m.agent_id, r.agent_id) as agent_id,
         r.call_started_at as started_at, coalesce(r.duration_seconds, 0)::int as seconds,
         (r.duration_seconds is not null) as answered, r.disposition, r.lead_phone10 as phone10
  from public.readymode_dialer_calls r
  left join rm_login m on m.login = lower(r.agent_raw)
  where r.call_started_at is not null
  union all
  select 'galaxy', c.call_id::text, c.dialer_user, g.agent_id, c.created_at, coalesce(c.talk_seconds, 0)::int,
         coalesce(c.talk_seconds, 0) > 0, c.status, right(regexp_replace(coalesce(c.phone, ''), '\D', '', 'g'), 10)
  from public.dialer_call_log c
  left join gx_login g on g.dialer_user = c.dialer_user;
revoke all on galaxy_operations.dialer_calls_v from public, anon, authenticated;

create or replace function public.galaxy_dialer_analytics(p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_now_h numeric := extract(hour from now() at time zone 'America/Phoenix') + extract(minute from now() at time zone 'America/Phoenix') / 60;
  v_days int := greatest(1, least(coalesce(p_days, 14), 90));
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return (
  with c as (
    select v.*, (v.started_at at time zone 'America/Phoenix')::date as d,
           extract(hour from v.started_at at time zone 'America/Phoenix')::int as h,
           extract(hour from v.started_at at time zone 'America/Phoenix') + extract(minute from v.started_at at time zone 'America/Phoenix') / 60 as hm,
           coalesce(nullif(btrim(a.display_name), ''), a.agent_code, v.login) as name
    from galaxy_operations.dialer_calls_v v
    left join public.agents a on a.id = v.agent_id
    where v.started_at >= (v_today - v_days - 20)::timestamp at time zone 'America/Phoenix'
  ),
  s as (
    select d.id, coalesce(x.canonical_agent_id, x.id) as agent_id,
           (coalesce(d.posted_at, d.submitted_at, d.created_at) at time zone 'America/Phoenix')::date as d,
           coalesce(d.annual_premium, 0) as ap
    from public.deals d join public.agents x on x.id = d.agent_id
    where d.duplicate_of_deal_id is null and coalesce(d.posted_at, d.submitted_at, d.created_at) >= (v_today - v_days - 20)::timestamp at time zone 'America/Phoenix'
  ),
  days as (
    select g::date as d from generate_series(v_today - v_days + 1, v_today, interval '1 day') g
  ),
  by_day as (
    select days.d,
           (select count(*) from c where c.d = days.d) as dials,
           (select count(*) from c where c.d = days.d and c.seconds >= 60) as convos,
           (select coalesce(sum(seconds), 0) from c where c.d = days.d) as talk_s,
           (select count(distinct login) from c where c.d = days.d) as dialers,
           (select count(*) from s where s.d = days.d) as deals,
           (select coalesce(round(sum(ap)), 0) from s where s.d = days.d) as ap
    from days
  ),
  base_days as (   -- the last 10 weekdays before today with any dialing
    select d from (select distinct d from c where d < v_today and extract(isodow from d) < 6 order by d desc limit 10) b
  ),
  baseline as (
    select coalesce(round(avg(dials)), 0) as dials, coalesce(round(avg(convos)), 0) as convos, coalesce(round(avg(dialers)), 0) as dialers,
           coalesce(round(avg(deals), 1), 0) as deals, coalesce(round(avg(ap)), 0) as ap, coalesce(round(avg(talk_s)), 0) as talk_s,
           coalesce(round(avg(dials_sofar)), 0) as dials_sofar
    from (select bd.d, (select count(*) from c where c.d = bd.d) dials, (select count(*) from c where c.d = bd.d and seconds >= 60) convos,
                 (select count(distinct login) from c where c.d = bd.d) dialers, (select count(*) from s where s.d = bd.d) deals,
                 (select coalesce(sum(ap), 0) from s where s.d = bd.d) ap, (select coalesce(sum(seconds), 0) from c where c.d = bd.d) talk_s,
                 (select count(*) from c where c.d = bd.d and c.hm <= v_now_h) dials_sofar
          from base_days bd) x
  ),
  agents as (
    select coalesce(c.agent_id::text, 'login:' || c.login) as key, min(c.name) as name, c.agent_id,
           count(*) as dials, count(*) filter (where seconds >= 60) as convos, sum(seconds) as talk_s,
           count(distinct d) as days_active, max(started_at) as last_dial,
           count(*) filter (where d = v_today) as dials_today, count(*) filter (where d = v_today and seconds >= 60) as convos_today
    from c where c.d > v_today - v_days
    group by 1, c.agent_id
  ),
  agent_sales as (
    select agent_id, count(*) as deals, round(sum(ap)) as ap, count(*) filter (where d = v_today) as deals_today
    from s where s.d > v_today - v_days group by 1
  ),
  regulars as (  -- people who dialed 100+ times in the last 10 days: the floor we expect
    select login, min(name) as name from c where started_at >= now() - interval '10 days' group by 1 having count(*) >= 100
  )
  select jsonb_build_object(
    'as_of', now(), 'today', v_today, 'days', v_days,
    'today_row', (select to_jsonb(b) from by_day b where b.d = v_today),
    'baseline', (select to_jsonb(b) from baseline b),
    'by_day', (select jsonb_agg(to_jsonb(b) order by b.d) from by_day b),
    'hours', (select jsonb_agg(jsonb_build_object('h', h.h,
                'today', (select count(*) from c where c.d = v_today and c.h = h.h),
                'base', (select coalesce(round(count(*)::numeric / greatest(1, (select count(*) from base_days))), 0) from c where c.d in (select d from base_days) and c.h = h.h))
              order by h.h) from generate_series(6, 20) h(h)),
    'agents', coalesce((select jsonb_agg(jsonb_build_object(
                'key', a.key, 'agent_id', a.agent_id, 'name', a.name, 'dials', a.dials, 'convos', a.convos, 'talk_s', a.talk_s,
                'days_active', a.days_active, 'last_dial', a.last_dial, 'dials_today', a.dials_today, 'convos_today', a.convos_today,
                'deals', coalesce(sa.deals, 0), 'ap', coalesce(sa.ap, 0), 'deals_today', coalesce(sa.deals_today, 0),
                'close_rate', case when a.convos > 0 then round(coalesce(sa.deals, 0)::numeric / a.convos, 3) else 0 end,
                'convo_rate', case when a.dials > 0 then round(a.convos::numeric / a.dials, 3) else 0 end,
                'ap_per_hour', case when a.talk_s > 0 then round(coalesce(sa.ap, 0) / (a.talk_s / 3600.0)) else 0 end)
                order by coalesce(sa.ap, 0) desc, a.dials desc)
               from agents a left join agent_sales sa on sa.agent_id = a.agent_id), '[]'::jsonb),
    'sellers_not_dialing', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(nullif(btrim(x.display_name), ''), x.agent_code), 'deals', sa.deals, 'ap', sa.ap) order by sa.ap desc)
                            from agent_sales sa join public.agents x on x.id = sa.agent_id
                            where not exists (select 1 from agents a where a.agent_id = sa.agent_id)), '[]'::jsonb),
    'missing_today', coalesce((select jsonb_agg(r.name order by r.name) from regulars r
                      where not exists (select 1 from c where c.d = v_today and c.login = r.login)), '[]'::jsonb),
    'first_dial_today', (select min(started_at) from c where c.d = v_today)
  ));
end $$;
revoke all on function public.galaxy_dialer_analytics(integer) from public, anon;
grant execute on function public.galaxy_dialer_analytics(integer) to authenticated;

create or replace function public.galaxy_my_dialer_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  uid uuid := auth.uid();
  v_agent uuid;
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_week date := date_trunc('week', (now() at time zone 'America/Phoenix'))::date;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  select a.id into v_agent from public.agents a where a.user_id = uid order by a.created_at limit 1;
  if v_agent is null then return jsonb_build_object('ok', false); end if;
  return (
  with c as (
    select v.*, (v.started_at at time zone 'America/Phoenix')::date as d
    from galaxy_operations.dialer_calls_v v where v.started_at >= (v_week - 7)::timestamp at time zone 'America/Phoenix'
  ),
  mine as (select * from c where agent_id = v_agent),
  s as (
    select (coalesce(d.posted_at, d.submitted_at, d.created_at) at time zone 'America/Phoenix')::date as d, coalesce(d.annual_premium, 0) as ap
    from public.deals d join public.agents x on x.id = d.agent_id
    where d.duplicate_of_deal_id is null and coalesce(x.canonical_agent_id, x.id) = v_agent
      and coalesce(d.posted_at, d.submitted_at, d.created_at) >= v_week::timestamp at time zone 'America/Phoenix'
  ),
  ranks as (
    select agent_id, count(*) as dials, rank() over (order by count(*) desc) as rk, count(*) over () as n
    from c where d = v_today and agent_id is not null group by 1
  )
  select jsonb_build_object('ok', true,
    'today', jsonb_build_object('dials', (select count(*) from mine where d = v_today), 'convos', (select count(*) from mine where d = v_today and seconds >= 60),
                                'talk_s', (select coalesce(sum(seconds), 0) from mine where d = v_today), 'deals', (select count(*) from s where d = v_today),
                                'ap', (select coalesce(round(sum(ap)), 0) from s where d = v_today)),
    'week', jsonb_build_object('dials', (select count(*) from mine where d >= v_week), 'convos', (select count(*) from mine where d >= v_week and seconds >= 60),
                               'talk_s', (select coalesce(sum(seconds), 0) from mine where d >= v_week), 'deals', (select count(*) from s),
                               'ap', (select coalesce(round(sum(ap)), 0) from s),
                               'close_rate', case when (select count(*) from mine where d >= v_week and seconds >= 60) > 0
                                 then round((select count(*) from s)::numeric / (select count(*) from mine where d >= v_week and seconds >= 60), 3) else 0 end),
    'rank_today', (select rk from ranks where agent_id = v_agent), 'dialers_today', (select max(n) from ranks)));
end $$;
revoke all on function public.galaxy_my_dialer_stats() from public, anon;
grant execute on function public.galaxy_my_dialer_stats() to authenticated;
