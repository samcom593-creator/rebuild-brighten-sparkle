CREATE OR REPLACE FUNCTION public.galaxy_dialer_analytics(p_days integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_now_h numeric := extract(hour from now() at time zone 'America/Phoenix') + extract(minute from now() at time zone 'America/Phoenix') / 60;
  v_days int := greatest(1, least(coalesce(p_days, 14), 90));
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return (
  with c as (
    select v.agent_id,v.login,v.seconds,v.started_at, (v.started_at at time zone 'America/Phoenix')::date as d,
           extract(hour from v.started_at at time zone 'America/Phoenix')::int as h,
           extract(hour from v.started_at at time zone 'America/Phoenix') + extract(minute from v.started_at at time zone 'America/Phoenix') / 60 as hm,
           coalesce(nullif(btrim(a.display_name), ''), a.agent_code, v.login) as name
    from galaxy_operations.dialer_calls_v v
    left join public.agents a on a.id = v.agent_id
    where v.started_at >= (v_today - v_days - 20)::timestamp at time zone 'America/Phoenix'
  ),
  s as (
    select d.id, coalesce(x.canonical_agent_id, x.id) as agent_id,
           (d.posted_at at time zone 'America/Phoenix')::date as d,
           coalesce(d.annual_premium, 0) as ap
    from public.deals d join public.agents x on x.id = d.agent_id
    where d.duplicate_of_deal_id is null and d.status::text is distinct from 'draft' and d.posted_at >= (v_today - v_days - 20)::timestamp at time zone 'America/Phoenix'
  ),
  days as (
    select g::date as d from generate_series(v_today - v_days + 1, v_today, interval '1 day') g
  ),
  call_days as (
    select d,count(*) as dials,count(*) filter (where seconds >= 60) as convos,
           sum(seconds) as talk_s,count(distinct login) as dialers,
           count(*) filter (where hm <= v_now_h) as dials_sofar
    from c group by d
  ),
  sale_days as (
    select d,count(*) as deals,round(sum(ap)) as ap from s group by d
  ),
  by_day as (
    select days.d,coalesce(cd.dials,0) as dials,coalesce(cd.convos,0) as convos,
           coalesce(cd.talk_s,0) as talk_s,coalesce(cd.dialers,0) as dialers,
           coalesce(sd.deals,0) as deals,coalesce(sd.ap,0) as ap
    from days left join call_days cd using(d) left join sale_days sd using(d)
  ),
  base_days as (
    select * from call_days where d < v_today and extract(isodow from d) < 6 order by d desc limit 10
  ),
  hours as (
    select c.h,count(*) filter (where c.d=v_today) as today,
           count(*) filter (where b.d is not null) as previous
    from c left join base_days b using(d) group by c.h
  ),
  baseline as (
    select coalesce(round(avg(dials)), 0) as dials, coalesce(round(avg(convos)), 0) as convos, coalesce(round(avg(dialers)), 0) as dialers,
           coalesce(round(avg(deals), 1), 0) as deals, coalesce(round(avg(ap)), 0) as ap, coalesce(round(avg(talk_s)), 0) as talk_s,
           coalesce(round(avg(dials_sofar)), 0) as dials_sofar
    from (select bd.*,coalesce(sd.deals,0) as deals,coalesce(sd.ap,0) as ap
          from base_days bd left join sale_days sd using(d)) x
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
                'today', coalesce(t.today,0),
                'base', round(coalesce(t.previous,0)::numeric / greatest(1, (select count(*) from base_days))))
              order by h.h) from generate_series(6, 20) h(h) left join hours t using(h)),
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
end $function$;
