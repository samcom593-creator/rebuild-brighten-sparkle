-- Team recognition and the owner's private actuals share a policy-level ledger.
-- The canonical view already allocates a split between writer and partner.
create or replace function galaxy_operations.team_policy_totals(p_start date,p_end date)
returns table(posted_ap numeric, team_deals bigint)
language sql stable set search_path='' as $$
  with credits as (
    select regexp_replace(p.row_key,'^shared-deal:','') as source_key,
      case when nullif(trim(p.carrier),'') is not null and length(trim(p.policy_number)) >= 4
        and lower(trim(p.policy_number)) not in ('pending','unknown','none','not available','n/a','0000')
        then lower(trim(p.carrier)) || '|' || lower(trim(p.policy_number)) end as policy_key,
      p.annual_premium, p.origin, p.synced_at
    from public.v_production_canonical p
    where p.posted_date>=p_start and p.posted_date<p_end and p.annual_premium>0
      and p.origin is distinct from 'external_daily_gap'
  ), applications as (
    select source_key, max(policy_key) as policy_key, sum(annual_premium) as ap,
      bool_or(origin='apex_native') as native, max(synced_at) as latest
    from credits group by source_key
  ), policies as (
    select distinct on (coalesce('policy:' || policy_key,'source:' || source_key)) ap
    from applications
    order by coalesce('policy:' || policy_key,'source:' || source_key), native desc, latest desc nulls last, source_key
  )
  select coalesce(round(sum(ap),2),0),count(*) from policies
$$;
revoke all on function galaxy_operations.team_policy_totals(date,date) from public, anon, authenticated;

create or replace function public.galaxy_recognition_total(p_start date,p_end date,p_true boolean default false)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare totals record;
begin
  if auth.uid() is null or (case when p_true then public.is_sam() is not true
    else (public.leaderboard_viewer_is_teammate() or public.is_sam()) is not true end) then
    raise exception 'Access denied' using errcode='42501';
  end if;
  if p_start is null or p_end is null or p_end<=p_start or p_end-p_start>3660 then
    raise exception 'Invalid reporting window' using errcode='22023';
  end if;
  select * into totals from galaxy_operations.team_policy_totals(p_start,p_end);
  return jsonb_build_object('amount',case when p_true then totals.posted_ap else totals.posted_ap+10000 end,'deals',totals.team_deals);
end $$;
revoke all on function public.galaxy_recognition_total(date,date,boolean) from public, anon;
grant execute on function public.galaxy_recognition_total(date,date,boolean) to authenticated;
