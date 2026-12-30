-- Galaxy Dialer seat dues and seat rules (Sam, 2026-12-09).
--
--   $185 a week per agent, paid on Cash App. The agent taps "I paid", the owner taps Verify.
--   Free: an agent's first 30 days (from agents.start_date), or IP above $20K with activation above 60% in the last 30 days.
--   Seat turns off by itself when:
--     first_week_no_sale  - 3 dialing days in a row with no sale inside the agent's first week;
--     seven_days_no_sale  - 7 dialing days with no sale (stays off until the owner switches it back on after a plan);
--     unpaid              - the week is not verified by its due time (end of Monday, Phoenix; or the day after the
--                           free period ends). Verifying the payment switches it back on by itself.
--   A "dialing day" is a Phoenix day with at least one call on Galaxy Dialer. A sale is any posted deal (Sam's rule:
--   unproven deals still count), dated by posted_at, then submitted_at, then created_at; duplicates do not count.
--   The owner switching a seat on starts the no-sale count again and waives the current week if it is unpaid.
--
-- Only seats the owner controls (dialer_agent_logins.owner_switch) are billed or switched. The Mac job
-- ~/business-ops/galaxy-dialer/scripts/floor-snapshot.py runs galaxy_operations.dialer_seat_enforce() every minute,
-- mirrors each seat onto the dialer login itself, and pushes the owner a note for each switch and each new payment.

alter table public.dialer_agent_logins
  add column if not exists off_reason text,
  add column if not exists rules_reset_at timestamptz,
  add column if not exists waived_week date;

create table if not exists public.galaxy_dialer_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  week_start date not null,
  amount_cents integer not null,
  cashapp_name text,
  status text not null default 'claimed' check (status in ('claimed', 'verified', 'rejected')),
  claimed_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid,
  notified_at timestamptz,
  unique (user_id, week_start)
);
alter table public.galaxy_dialer_payments enable row level security;
revoke all on public.galaxy_dialer_payments from anon, authenticated;

create table if not exists galaxy_operations.dialer_seat_rule_log (
  id bigserial primary key,
  user_id uuid not null,
  action text not null,
  reason text,
  detail jsonb,
  at timestamptz not null default now(),
  notified_at timestamptz
);
revoke all on galaxy_operations.dialer_seat_rule_log from anon, authenticated;

insert into public.system_settings (key, value) values
  ('galaxy_dialer_weekly_cents', '18500'),
  ('galaxy_dialer_cashapp_tag', '')
on conflict (key) do nothing;

-- One row per owner-controlled seat: where the agent stands today.
create or replace function galaxy_operations.dialer_seat_eval()
returns table (
  user_id uuid, agent_id uuid, name text, active boolean, off_reason text,
  joined_on date, day_n integer, ip_30d numeric, posted_30d integer, ip_deals_30d integer, activation numeric,
  last_sale_on date, streak integer, slump_first_week boolean,
  free_reason text, free_until date, week_start date, due_at timestamptz, paid text, block text
)
language sql
stable
security definer
set search_path = ''
as $$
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
              when g.paid not in ('free', 'waived', 'verified') and now() >= g.due_at then 'unpaid'
         end as block
  from g
$$;
revoke all on function galaxy_operations.dialer_seat_eval() from public, anon, authenticated;

-- Switch seats off for a broken rule, back on when a verified payment clears an unpaid stop. Returns what it did.
create or replace function galaxy_operations.dialer_seat_enforce()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
    elsif not r.active and r.off_reason = 'unpaid' and r.block is null then
      update public.dialer_agent_logins set active = true, off_reason = null, updated_at = now() where user_id = r.user_id;
      insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason, detail)
      values (r.user_id, 'on', 'paid', jsonb_build_object('name', r.name, 'paid', r.paid, 'week', r.week_start));
      acts := acts || jsonb_build_object('user_id', r.user_id, 'name', r.name, 'action', 'on', 'reason', 'paid');
    end if;
  end loop;
  return acts;
end $$;
revoke all on function galaxy_operations.dialer_seat_enforce() from public, anon, authenticated;

-- Owner's switch: switching on clears the stop, starts the no-sale count again and waives an unpaid week.
create or replace function public.galaxy_owner_dialer_seat(p_user_id uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_wk date := date_trunc('week', (now() at time zone 'America/Phoenix'))::date;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  if coalesce(p_on, false) then
    update public.dialer_agent_logins l
       set active = true, off_reason = null, rules_reset_at = now(), updated_at = now()
     where l.user_id = p_user_id and l.owner_switch and not l.active;
    update public.dialer_agent_logins l set waived_week = v_wk
     where l.user_id = p_user_id and l.owner_switch
       and exists (select 1 from galaxy_operations.dialer_seat_eval() e where e.user_id = p_user_id and e.block = 'unpaid');
    insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (p_user_id, 'on', 'owner');
  else
    update public.dialer_agent_logins l set active = false, off_reason = null, updated_at = now()
     where l.user_id = p_user_id and l.owner_switch and l.active;
    insert into galaxy_operations.dialer_seat_rule_log (user_id, action, reason) values (p_user_id, 'off', 'owner');
  end if;
  return public.galaxy_owner_dialer_floor();
end $function$;

-- Owner: every seat's dues and rules, plus payments waiting for a Verify.
create or replace function public.galaxy_owner_dialer_billing()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'amount_cents', coalesce((select value::int from public.system_settings where key = 'galaxy_dialer_weekly_cents'), 18500),
    'cashapp_tag', coalesce((select nullif(btrim(value), '') from public.system_settings where key = 'galaxy_dialer_cashapp_tag'), null),
    'seats', coalesce((select jsonb_agg(jsonb_build_object(
        'user_id', e.user_id, 'name', e.name, 'on', e.active, 'off_reason', e.off_reason, 'day_n', e.day_n,
        'free_reason', e.free_reason, 'free_until', e.free_until, 'ip_30d', e.ip_30d, 'activation', e.activation,
        'last_sale_on', e.last_sale_on, 'streak', e.streak, 'week_start', e.week_start, 'due_at', e.due_at,
        'paid', e.paid, 'block', e.block) order by e.name)
      from galaxy_operations.dialer_seat_eval() e), '[]'::jsonb),
    'waiting', coalesce((select jsonb_agg(jsonb_build_object(
        'id', gp.id, 'user_id', gp.user_id, 'week_start', gp.week_start, 'amount_cents', gp.amount_cents,
        'cashapp_name', gp.cashapp_name, 'claimed_at', gp.claimed_at,
        'name', coalesce((select e.name from galaxy_operations.dialer_seat_eval() e where e.user_id = gp.user_id), 'Agent'))
        order by gp.claimed_at)
      from public.galaxy_dialer_payments gp where gp.status = 'claimed'), '[]'::jsonb)
  );
end $$;

-- Owner: verify or reject a payment the agent reported. Verifying switches an unpaid stop back on at once.
create or replace function public.galaxy_owner_dialer_payment_decide(p_id uuid, p_ok boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  update public.galaxy_dialer_payments
     set status = case when coalesce(p_ok, false) then 'verified' else 'rejected' end, decided_at = now(), decided_by = auth.uid()
   where id = p_id and status = 'claimed';
  if not found then raise exception 'that payment was already decided' using errcode = 'P0001'; end if;
  perform galaxy_operations.dialer_seat_enforce();
  return public.galaxy_owner_dialer_billing();
end $$;

-- Owner: mark this week paid for an agent who paid without tapping "I paid".
create or replace function public.galaxy_owner_dialer_mark_paid(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_wk date := date_trunc('week', (now() at time zone 'America/Phoenix'))::date;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  if not exists (select 1 from public.dialer_agent_logins l where l.user_id = p_user_id and l.owner_switch) then
    raise exception 'no dialer seat for that agent' using errcode = 'P0001';
  end if;
  insert into public.galaxy_dialer_payments (user_id, week_start, amount_cents, status, decided_at, decided_by, notified_at)
  values (p_user_id, v_wk, coalesce((select value::int from public.system_settings where key = 'galaxy_dialer_weekly_cents'), 18500),
          'verified', now(), auth.uid(), now())
  on conflict (user_id, week_start) do update set status = 'verified', decided_at = now(), decided_by = auth.uid();
  perform galaxy_operations.dialer_seat_enforce();
  return public.galaxy_owner_dialer_billing();
end $$;

-- Agent: my dues, my week, why my seat is off.
create or replace function public.galaxy_my_dialer_billing()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  uid uuid := auth.uid();
  e record;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  select * into e from galaxy_operations.dialer_seat_eval() x where x.user_id = uid;
  if not found then return jsonb_build_object('seat', false); end if;
  return jsonb_build_object(
    'seat', true, 'on', e.active, 'off_reason', e.off_reason, 'free_reason', e.free_reason, 'free_until', e.free_until,
    'week_start', e.week_start, 'due_at', e.due_at, 'paid', e.paid, 'streak', e.streak, 'day_n', e.day_n,
    'amount_cents', coalesce((select value::int from public.system_settings where key = 'galaxy_dialer_weekly_cents'), 18500),
    'cashapp_tag', (select nullif(btrim(value), '') from public.system_settings where key = 'galaxy_dialer_cashapp_tag'));
end $$;

-- Agent: "I paid" for this week.
create or replace function public.galaxy_my_dialer_payment_claim(p_cashapp_name text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  uid uuid := auth.uid();
  e record;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  select * into e from galaxy_operations.dialer_seat_eval() x where x.user_id = uid;
  if not found then raise exception 'no dialer seat' using errcode = 'P0001'; end if;
  if e.paid in ('verified', 'free', 'waived') then return public.galaxy_my_dialer_billing(); end if;
  insert into public.galaxy_dialer_payments (user_id, week_start, amount_cents, cashapp_name)
  values (uid, e.week_start, coalesce((select value::int from public.system_settings where key = 'galaxy_dialer_weekly_cents'), 18500),
          nullif(left(btrim(coalesce(p_cashapp_name, '')), 60), ''))
  on conflict (user_id, week_start) do update
    set status = 'claimed', cashapp_name = excluded.cashapp_name, claimed_at = now(), decided_at = null, decided_by = null, notified_at = null
    where public.galaxy_dialer_payments.status = 'rejected';
  return public.galaxy_my_dialer_billing();
end $$;

revoke all on function public.galaxy_owner_dialer_billing() from public, anon;
revoke all on function public.galaxy_owner_dialer_payment_decide(uuid, boolean) from public, anon;
revoke all on function public.galaxy_owner_dialer_mark_paid(uuid) from public, anon;
revoke all on function public.galaxy_my_dialer_billing() from public, anon;
revoke all on function public.galaxy_my_dialer_payment_claim(text) from public, anon;
grant execute on function public.galaxy_owner_dialer_billing() to authenticated;
grant execute on function public.galaxy_owner_dialer_payment_decide(uuid, boolean) to authenticated;
grant execute on function public.galaxy_owner_dialer_mark_paid(uuid) to authenticated;
grant execute on function public.galaxy_my_dialer_billing() to authenticated;
grant execute on function public.galaxy_my_dialer_payment_claim(text) to authenticated;
