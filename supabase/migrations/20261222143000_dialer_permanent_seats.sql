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
           case when k.user_id in ('811fc5f4-05f4-446e-a916-445ce7fd051f','66bc4464-f10b-4ecf-8e8b-144486f18a44') then 'permanent'
                when k.day_n between 1 and 30 then 'new'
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
         case when g.free_reason = 'permanent' then null
              when g.slump_first_week then 'first_week_no_sale'
              when g.streak >= 7 then 'seven_days_no_sale'
              -- Sam 2026-12-11: "every agent who's been here for over 20 days ... did not sell a policy yesterday, and did not sell a
              -- policy with Ethos today ... will be removed from the free lead auto dialer." Only agents who dialed yesterday (burned
              -- leads); first counted day is 2026-12-11 (warned that day). Back on when they post a sale (enforce) or Sam switches on.
              when g.day_n > 20 and not g.is_admin and g.today >= date '2026-12-12'
                   and g.dialed_yesterday and not g.sold_yesterday and not g.ethos_today then 'no_sale_yesterday'
              when g.paid not in ('free', 'waived', 'verified') and now() >= g.due_at then 'unpaid'
         end as block
  from g
$function$
;
with restored as (
update public.dialer_agent_logins l set active=true,off_reason=null,updated_at=now(),
campaigns=coalesce((select array_agg(distinct c->>'id' order by c->>'id') from public.dialer_floor_snapshot f
cross join lateral jsonb_array_elements(f.data->'campaigns') c
where f.id=1 and f.taken_at>now()-interval '5 minutes' and c->>'id' ~ '^GX[A-Z]{2}(VET|FEX|BEN|GEN)$'
and (c->>'active')::boolean and substr(c->>'id',3,2)=any(l.states_by_owner)
and right(c->>'id',3)=any(l.types_by_owner)
and (a.license_states is null or substr(c->>'id',3,2)=any(a.license_states))
and exists(select from jsonb_array_elements(c->'lists') z where (z->>'active')::boolean and (z->>'total')::int>0)),l.campaigns)
from public.agents a where a.user_id=l.user_id and l.user_id in ('811fc5f4-05f4-446e-a916-445ce7fd051f','66bc4464-f10b-4ecf-8e8b-144486f18a44') and a.status='active' and a.license_status='licensed' and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
and l.owner_switch and not l.active and l.off_reason in ('unpaid','first_week_no_sale','seven_days_no_sale','no_sale_yesterday') returning l.user_id,l.active)
insert into galaxy_operations.dialer_seat_rule_log(user_id,action,reason) select user_id,'on','owner' from restored where active;
create or replace function public.galaxy_seat_requests(p_request uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  rec record;
  items jsonb := '[]';
begin
  if auth.uid() is null or not coalesce(public.is_owner(),false) then
    raise exception 'Owner only' using errcode='42501';
  end if;
  if p_request is not null then
    perform 1 from public.support_requests where id=p_request for update;
    perform 1 from public.dialer_agent_logins where user_id=(select created_by from public.support_requests where id=p_request) for update;
  end if;
  for rec in
    select s.id,s.created_by,s.created_at,coalesce(a.display_name,'Agent') as name,
      case when a.status is distinct from 'active' or a.is_deactivated or a.is_inactive
        or public.fn_user_login_blocked(s.created_by) or public.fn_user_is_suspended(s.created_by)
        or public.fn_agent_is_suspended(a.id) then 'Account inactive'
      when not coalesce(l.owner_switch,false) then 'Needs setup'
      when galaxy_operations.lead_under_review(s.created_by) or coalesce(l.off_reason,'') not in
        ('','unpaid','first_week_no_sale','seven_days_no_sale','no_sale_yesterday') then 'Review required'
      when coalesce(cardinality(l.campaigns),0)=0 or 'GXTEST'=any(l.campaigns) then 'Needs routing'
      when l.active then 'Already enabled'
      else 'Enable' end as action,
      l.off_reason
    from public.support_requests s left join public.agents a on a.user_id=s.created_by
    left join public.dialer_agent_logins l on l.user_id=s.created_by
    where s.category='readymode' and s.subject='Get a Dialer' and s.status not in ('resolved','closed')
      and (p_request is null or s.id=p_request) order by s.created_at
  loop
    if p_request is null then
      items:=items || jsonb_build_array(to_jsonb(rec));
    else
      if rec.action='Enable' then
        perform public.galaxy_owner_dialer_seat(rec.created_by,true);
      elsif rec.action<>'Already enabled' then raise exception 'Review seat first'; end if;
      if not exists(select from galaxy_operations.dialer_seat_eval() e where e.user_id=rec.created_by and e.active and e.block is null)
      then raise exception 'Seat blocked'; end if;
      perform public.apex_update_support_request(rec.id,'resolved',null);
      return jsonb_build_object('ok',true);
    end if;
  end loop;
  if p_request is not null then raise exception 'Request no longer open'; end if;
  return items;
end $$;
revoke all on function public.galaxy_seat_requests(uuid) from public, anon;
grant execute on function public.galaxy_seat_requests(uuid) to authenticated;
