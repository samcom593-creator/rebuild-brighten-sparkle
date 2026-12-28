-- Dialer seat rule: one day of dialing with no sale (Sam, 2026-12-11).
-- Adds block 'no_sale_yesterday' to galaxy_operations.dialer_seat_eval(): here over 20 days, dialed yesterday, no sale yesterday,
-- no Ethos sale today -> the floor job (dialer_seat_enforce, every minute) switches the seat off. The seat comes back on by itself
-- once a sale is posted on or after the day it went off, or when Sam switches it on (that resets the rule clock).
-- Starts counting 2026-12-11 dials (first possible switch-off 2026-12-12 00:00 Phoenix). Admins never.

CREATE OR REPLACE FUNCTION galaxy_operations.dialer_seat_eval()
 RETURNS TABLE(user_id uuid, agent_id uuid, name text, active boolean, off_reason text, joined_on date, day_n integer, ip_30d numeric, posted_30d integer, ip_deals_30d integer, activation numeric, last_sale_on date, streak integer, slump_first_week boolean, free_reason text, free_until date, week_start date, due_at timestamp with time zone, paid text, block text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with t as (
    select (now() at time zone 'America/Phoenix')::date as today,
           date_trunc('week', (now() at time zone 'America/Phoenix'))::date as wk
  ),
  s as (
    select l.user_id, l.dialer_user, l.active, l.off_reason, l.rules_reset_at, l.waived_week, a.id as agent_id,
           coalesce(nullif(btrim(a.display_name), ''), p.full_name, l.dialer_user) as name,
           coalesce(a.start_date, (a.created_at at time zone 'America/Phoenix')::date, t.today) as joined_on
    from public.dialer_agent_logins l
    cross join t
    left join lateral (select ag.* from public.agents ag where ag.user_id = l.user_id order by ag.created_at limit 1) a on true
    left join public.profiles p on p.id = a.profile_id
    where l.owner_switch
  ),
  sales as (
    select s.user_id, (coalesce(d.posted_at, d.submitted_at, d.created_at) at time zone 'America/Phoenix')::date as day
    from s
    join public.agents x on x.id = s.agent_id or x.canonical_agent_id = s.agent_id
    join public.deals d on d.agent_id = x.id and d.duplicate_of_deal_id is null
  ),
  dials as (
    select distinct s.user_id, (c.created_at at time zone 'America/Phoenix')::date as day
    from s
    join public.dialer_call_log c on c.dialer_user = s.dialer_user
    where c.created_at >= coalesce(s.rules_reset_at, '-infinity'::timestamptz)
  ),
  ip as (
    select s.user_id,
           count(*)::int as posted,
           (count(*) filter (where r.is_ip))::int as ip_deals,
           coalesce(sum(case when r.is_ip then coalesce(r.carrier_ap, r.posted_ap) end), 0) as ip_ap
    from s
    cross join lateral (
      select coalesce(c.annual_premium, 0) as posted_ap, b.annual_premium as carrier_ap,
             (c.state in ('on_file', 'other_code') and coalesce(c.bucket, b.status_bucket) in ('active', 'claim')) as is_ip
      from public.carrier_coverage_rows(30, s.agent_id) c
      left join lateral (
        select bp.annual_premium, bp.status_bucket from public.carrier_book_policies bp
        where bp.policy_number = c.carrier_number order by bp.last_seen_on desc nulls last limit 1
      ) b on c.state in ('on_file', 'other_code')
      where c.posted_on >= (select today from t) - 30
    ) r
    where s.agent_id is not null
    group by s.user_id
  ),
  k as (
    select s.*, t.today, t.wk,
           (t.today - s.joined_on + 1) as day_n,
           coalesce(ip.ip_ap, 0) as ip_30d, coalesce(ip.posted, 0) as posted_30d, coalesce(ip.ip_deals, 0) as ip_deals_30d,
           case when coalesce(ip.posted, 0) > 0 then round(ip.ip_deals::numeric / ip.posted, 3) else 0 end as activation,
           (select max(x.day) from sales x where x.user_id = s.user_id) as last_sale_on,
           exists (select 1 from dials dy where dy.user_id = s.user_id and dy.day = t.today - 1) as dialed_yesterday,
           exists (select 1 from sales sy where sy.user_id = s.user_id and sy.day = t.today - 1) as sold_yesterday,
           exists (select 1 from public.agents xe join public.v_production_canonical c on c.agent_id = xe.id
                    where (xe.id = s.agent_id or xe.canonical_agent_id = s.agent_id)
                      and c.posted_date = t.today and c.carrier ilike '%ethos%') as ethos_today,
           exists (select 1 from public.user_roles ur where ur.user_id = s.user_id and ur.role::text = 'admin') as is_admin,
           (select count(*)::int from dials dd where dd.user_id = s.user_id
              and dd.day > coalesce((select max(x.day) from sales x where x.user_id = s.user_id), '-infinity'::date)) as streak,
           exists (
             select 1 from dials d1
             where d1.user_id = s.user_id and d1.day between s.joined_on and s.joined_on + 6
               and (select count(*) from dials d2
                     where d2.user_id = s.user_id and d2.day <= d1.day and d2.day >= s.joined_on
                       and d2.day > coalesce((select max(x.day) from sales x where x.user_id = s.user_id and x.day <= d1.day), '-infinity'::date)
                   ) >= 3
           ) as slump_first_week
    from s cross join t left join ip on ip.user_id = s.user_id
  ),
  f as (
    select k.*,
           case when k.day_n between 1 and 30 then 'new'
                when k.ip_30d >= 20000 and k.activation >= 0.6 then 'producer' end as free_reason,
           case when k.day_n between 1 and 30 then k.joined_on + 29 end as free_until
    from k
  ),
  g as (
    select f.*,
           (greatest(f.wk + 1, coalesce(f.free_until + 2, f.wk + 1))::timestamp at time zone 'America/Phoenix') as due_at,
           case when f.free_reason is not null then 'free'
                when f.waived_week = f.wk then 'waived'
                else coalesce((select gp.status from public.galaxy_dialer_payments gp where gp.user_id = f.user_id and gp.week_start = f.wk), 'none')
           end as paid
    from f
  )
  select g.user_id, g.agent_id, g.name, g.active, g.off_reason, g.joined_on, g.day_n, g.ip_30d, g.posted_30d, g.ip_deals_30d,
         g.activation, g.last_sale_on, g.streak, g.slump_first_week, g.free_reason, g.free_until, g.wk, g.due_at, g.paid,
         case when g.slump_first_week then 'first_week_no_sale'
              when g.streak >= 7 then 'seven_days_no_sale'
              -- Sam 2026-12-11: "every agent who's been here for over 20 days ... did not sell a policy yesterday, and did not sell a
              -- policy with Ethos today ... will be removed from the free lead auto dialer." Only agents who dialed yesterday (burned
              -- leads); first counted day is 2026-12-11 (warned that day). Back on when they post a sale (enforce) or Sam switches on.
              when g.day_n > 20 and not g.is_admin and g.today >= date '2026-12-12'
                   and g.dialed_yesterday and not g.sold_yesterday and not g.ethos_today then 'no_sale_yesterday'
              when g.paid not in ('free', 'waived', 'verified') and now() >= g.due_at then 'unpaid'
         end as block
  from g
$function$;

revoke all on function galaxy_operations.dialer_seat_eval() from public, anon, authenticated;

CREATE OR REPLACE FUNCTION galaxy_operations.dialer_seat_enforce()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  acts jsonb := '[]'::jsonb;
  r record;
begin
  for r in select * from galaxy_operations.dialer_seat_eval() e loop
    if r.active and r.block is not null then
      update public.dialer_agent_logins set active = false, off_reason = r.block, updated_at = now() where user_id = r.user_id;
      insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason, detail)
      values (r.user_id, 'off', r.block, jsonb_build_object('name', r.name, 'streak', r.streak, 'last_sale_on', r.last_sale_on, 'paid', r.paid, 'week', r.week_start));
      acts := acts || jsonb_build_object('user_id', r.user_id, 'name', r.name, 'action', 'off', 'reason', r.block);
    elsif not r.active and r.off_reason = 'no_sale_yesterday' and r.block is null and r.last_sale_on is not null
          and r.last_sale_on >= coalesce((select max((g.at at time zone 'America/Phoenix')::date) from galaxy_operations.dialer_seat_rule_log g
                                          where g.user_id = r.user_id and g.action = 'off' and g.reason = 'no_sale_yesterday'), r.last_sale_on) then
      update public.dialer_agent_logins set active = true, off_reason = null, updated_at = now() where user_id = r.user_id;
      insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason, detail)
      values (r.user_id, 'on', 'sold', jsonb_build_object('name', r.name, 'last_sale_on', r.last_sale_on));
      acts := acts || jsonb_build_object('user_id', r.user_id, 'name', r.name, 'action', 'on', 'reason', 'sold');
    elsif not r.active and r.off_reason = 'unpaid' and r.block is null then
      update public.dialer_agent_logins set active = true, off_reason = null, updated_at = now() where user_id = r.user_id;
      insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason, detail)
      values (r.user_id, 'on', 'paid', jsonb_build_object('name', r.name, 'paid', r.paid, 'week', r.week_start));
      acts := acts || jsonb_build_object('user_id', r.user_id, 'name', r.name, 'action', 'on', 'reason', 'paid');
    end if;
  end loop;
  return acts;
end $function$;

revoke all on function galaxy_operations.dialer_seat_enforce() from public, anon, authenticated;
