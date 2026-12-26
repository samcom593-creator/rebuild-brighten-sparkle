-- The 9 PM change (20261224010000) kept the dialer's stock list of stricter states. That list is out of date.
-- Read in the official text on 2026-12-23 (NM: the section as printed in a 2020 legislature bill):
--   OR 8 AM-8 PM        ORS 646.563(1)(b), Oregon Laws 2025 ch. 580, in force 2026-01-01
--   MN 9 AM-9 PM        Minn. Stat. 325E.30
--   NM 9 AM-9 PM        NMSA 57-12-22(B)(5)
--   RI Saturday 10-5    R.I. Gen. Laws 5-61-2(2) (the dialer already had this; the site did not)
-- No calls on legal holidays: UT (Utah Code 13-25a-103(3)(c)), RI (5-61-2(2)), PA (73 P.S. 2245, since 2026-10-18),
-- AL (Admin. Code 770-X-5-.17), LA (LPSC order R-35852). PA, AL and LA come from compliance summaries that cite those
-- rules, not from the rule text. Federal holidays only; state-only holidays are not covered.
-- Every other state is unchanged. The dialer half is galaxy-dialer/scripts/calling-law.py, which also checks both daily.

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
      when s.st = 'KY' or (p_dow = 6 and s.st = 'RI') then time '10:00'
      when p_dow = 0 or s.st in ('CT', 'IN', 'ME', 'MN', 'NM', 'NV', 'PA', 'RI', 'SD', 'TX', 'UT') then time '09:00'
      else time '08:00'
    end,
    case
      when p_dow = 0 and s.st in ('AL', 'LA', 'MS', 'PA', 'RI', 'SD', 'UT') then null
      when s.st = 'ME' or (p_dow = 6 and s.st = 'RI') then time '17:00'
      when s.st = 'RI' then time '18:00'
      when s.st = 'PA' or (p_dow = 0 and s.st in ('TX', 'KY')) then time '19:00'
      when s.st in ('AL', 'CT', 'FL', 'IN', 'LA', 'MD', 'MA', 'MS', 'NV', 'OK', 'OR', 'UT', 'WA', 'WY') then time '20:00'
      else time '21:00'
    end
  from s
$$;

create or replace function public.lead_calling_holiday(p_day date)
returns boolean
language sql
immutable
set search_path to ''
as $$
  select case extract(month from p_day)::int
    when 1 then extract(day from p_day) = 1 or (extract(dow from p_day) = 1 and extract(day from p_day) between 15 and 21)
    when 2 then extract(dow from p_day) = 1 and extract(day from p_day) between 15 and 21
    when 5 then extract(dow from p_day) = 1 and extract(day from p_day) >= 25
    when 6 then extract(day from p_day) = 19
    when 7 then extract(day from p_day) = 4
    when 9 then extract(dow from p_day) = 1 and extract(day from p_day) <= 7
    when 10 then extract(dow from p_day) = 1 and extract(day from p_day) between 8 and 14
    when 11 then extract(day from p_day) = 11 or (extract(dow from p_day) = 4 and extract(day from p_day) between 22 and 28)
    when 12 then extract(day from p_day) = 25
    else false
  end
  -- A fixed-date holiday that lands on a Sunday is kept on the Monday.
  or (extract(dow from p_day) = 1 and to_char(p_day - 1, 'MMDD') in ('0101', '0619', '0704', '1111', '1225'))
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
      case when t.st in ('AL', 'LA', 'PA', 'RI', 'UT') and public.lead_calling_holiday(t.le::date) then null
        else (select h.close_t from public.lead_calling_hours(t.st, extract(dow from t.le)::int) h) end as close_e,
      (select h.open_t from public.lead_calling_hours(t.st, extract(dow from t.lw)::int) h) as open_w
    from t
  )
  select
    coalesce(v.le::time < v.close_e and v.lw::time >= v.open_w, false) as callable,
    case when coalesce(v.le::time < v.close_e and v.lw::time >= v.open_w, false) then null else (
      select min(((v.lw::date + k) + h.open_t) at time zone v.w)
      from generate_series(0, 7) k
      cross join lateral public.lead_calling_hours(v.st, extract(dow from (v.lw::date + k))::int) h
      where h.open_t is not null
        and not (v.st in ('AL', 'LA', 'PA', 'RI', 'UT') and public.lead_calling_holiday(v.lw::date + k))
        and ((v.lw::date + k) + h.open_t) at time zone v.w > p_at
    ) end as opens_at,
    v.e, v.w, v.how
  from v
$function$;
