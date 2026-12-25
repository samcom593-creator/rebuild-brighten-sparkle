-- Sam 2026-12-23: "stop limiting people's calling hours. Izzy's trying to call and you can't call."
-- Before: every lead closed at 7 PM in the client's own time zone (MP-LEAD-CALLING-HOURS, 2026-11-10).
-- Now: the legal maximum. 8 AM to 9 PM client time (federal TCPA cap, 47 CFR 64.1200(c)(1)), with each state's
-- stricter law kept. Same table as the Galaxy dialer profile GALAXY8A7P (galaxy-dialer/scripts/calling-hours-9pm.py
-- and sunday-calling.py), so the site never offers a call the dialer refuses, or the other way round.
-- Never later than 9 PM: that is illegal for every lead.

create or replace function public.lead_calling_hours(p_state text, p_dow integer)
returns table(open_t time, close_t time)
language sql
immutable
set search_path to ''
as $$
  with s as (select upper(coalesce(p_state, '')) st)
  select
    case
      when p_dow = 0 and s.st in ('AL', 'LA', 'MS', 'PA', 'RI', 'SD', 'UT') then null
      when p_dow = 0 and s.st = 'TX' then time '12:00'
      when s.st = 'KY' then time '10:00'
      when p_dow = 0 or s.st in ('CT', 'IN', 'ME', 'NV', 'PA', 'RI', 'SD', 'TX', 'UT') then time '09:00'
      else time '08:00'
    end,
    case
      when p_dow = 0 and s.st in ('AL', 'LA', 'MS', 'PA', 'RI', 'SD', 'UT') then null
      when s.st = 'ME' then time '17:00'
      when s.st = 'RI' then time '18:00'
      when s.st = 'PA' or (p_dow = 0 and s.st in ('TX', 'KY')) then time '19:00'
      when s.st in ('AL', 'CT', 'FL', 'IN', 'LA', 'MD', 'MA', 'MS', 'NV', 'OK', 'UT', 'WA', 'WY') then time '20:00'
      else time '21:00'
    end
  from s
$$;

create or replace function public.lead_calling_window(p_state text, p_phone10 text, p_at timestamp with time zone default now())
 returns table(callable boolean, opens_at timestamp with time zone, tz_east text, tz_west text, located_by text)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  with loc as (
    select coalesce(
             (select z.state from public.us_state_timezones z where z.state = upper(nullif(btrim(p_state), ''))),
             (select z.state from public.us_area_codes a join public.us_state_timezones z on z.state = upper(a.state)
               where a.area_code = left(regexp_replace(coalesce(p_phone10, ''), '[^0-9]', '', 'g'), 3) limit 1)
           ) as st,
           case when exists (select 1 from public.us_state_timezones z where z.state = upper(nullif(btrim(p_state), ''))) then 'state'
                when exists (select 1 from public.us_area_codes a where a.area_code = left(regexp_replace(coalesce(p_phone10, ''), '[^0-9]', '', 'g'), 3)) then 'area_code'
                else 'unknown' end as how
  ),
  z as (
    select loc.st, coalesce(t.tz_east, 'America/New_York') as e, coalesce(t.tz_west, 'America/Los_Angeles') as w, loc.how
    from loc left join public.us_state_timezones t on t.state = loc.st
  ),
  t as (
    select z.*, (p_at at time zone z.e) as le, (p_at at time zone z.w) as lw from z
  ),
  -- A state spanning two zones closes by its eastern clock and opens by its western clock.
  v as (
    select t.*,
      (select h.close_t from public.lead_calling_hours(t.st, extract(dow from t.le)::int) h) as close_e,
      (select h.open_t from public.lead_calling_hours(t.st, extract(dow from t.lw)::int) h) as open_w
    from t
  )
  select
    coalesce(v.le::time < v.close_e and v.lw::time >= v.open_w, false) as callable,
    case when coalesce(v.le::time < v.close_e and v.lw::time >= v.open_w, false) then null else (
      select min(((v.lw::date + k) + h.open_t) at time zone v.w)
      from generate_series(0, 7) k
      cross join lateral public.lead_calling_hours(v.st, extract(dow from (v.lw::date + k))::int) h
      where h.open_t is not null and ((v.lw::date + k) + h.open_t) at time zone v.w > p_at
    ) end as opens_at,
    v.e, v.w, v.how
  from v
$function$;
