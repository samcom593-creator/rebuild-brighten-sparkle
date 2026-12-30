-- Leaderboard daily team bars (Sam, 2026-12-08: "bring the same gold graphs to the Leaderboard").
-- Same credit and de-duplication rules as galaxy_operations.team_policy_totals, split by day: each policy lands
-- once, on the first day any of its applications posted, so the days add up to team_policy_totals' posted_ap.
-- Real amounts only; the public share uplift stays inside galaxy_recognition_total.
create or replace function galaxy_operations.team_policy_daily(p_start date, p_end date)
returns table(day date, posted_ap numeric, deals bigint)
language sql stable set search_path='' as $$
  with credits as (
    select regexp_replace(p.row_key,'^shared-deal:','') as source_key,
      case when nullif(trim(p.carrier),'') is not null and length(trim(p.policy_number)) >= 4
        and lower(trim(p.policy_number)) not in ('pending','unknown','none','not available','n/a','0000')
        then lower(trim(p.carrier)) || '|' || lower(trim(p.policy_number)) end as policy_key,
      p.annual_premium, p.origin, p.synced_at, p.posted_date
    from public.v_production_canonical p
    where p.posted_date>=p_start and p.posted_date<p_end and p.annual_premium>0
      and p.origin is distinct from 'external_daily_gap'
  ), applications as (
    select source_key, max(policy_key) as policy_key, sum(annual_premium) as ap,
      bool_or(origin='apex_native') as native, max(synced_at) as latest, min(posted_date) as first_day
    from credits group by source_key
  ), policies as (
    select distinct on (coalesce('policy:' || policy_key,'source:' || source_key)) ap, first_day
    from applications
    order by coalesce('policy:' || policy_key,'source:' || source_key), native desc, latest desc nulls last, source_key
  )
  select first_day, round(sum(ap),2), count(*) from policies group by first_day order by first_day
$$;
revoke all on function galaxy_operations.team_policy_daily(date,date) from public, anon, authenticated;

create or replace function public.galaxy_team_daily(p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or (public.leaderboard_viewer_is_teammate() or public.is_sam()) is not true then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>400 then
    raise exception 'Invalid reporting window' using errcode='22023';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('day',d.day,'ap',d.posted_ap,'deals',d.deals) order by d.day)
    from galaxy_operations.team_policy_daily(p_start,p_end) d), '[]'::jsonb);
end $$;
revoke all on function public.galaxy_team_daily(date,date) from public, anon;
grant execute on function public.galaxy_team_daily(date,date) to authenticated;
