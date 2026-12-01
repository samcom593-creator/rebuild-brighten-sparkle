create function galaxy_operations.production_recognition_report(p_day date, p_include_hires boolean, p_producer_limit integer)
returns jsonb language sql stable security definer set search_path = '' as $fn$
  with canonical_deals as materialized (
    select coalesce(m.canonical_agent_id, p.agent_id) as person_id,
           p.annual_premium, p.origin
    from public.v_production_canonical p
    left join public.v_agent_canonical_map m on m.agent_id = p.agent_id
    where p.posted_date = p_day and p.annual_premium > 0
  ), producers as (
    select a.id, a.display_name as name, round(sum(d.annual_premium),2) as ap,
           count(*)::integer as deals,
           coalesce(nullif(btrim(pr.avatar_url),''),nullif(btrim(pr.photo_url),'')) as photo_url
    from canonical_deals d
    join public.agents a on a.id = d.person_id
    left join lateral (
      select p.avatar_url, p.photo_url from public.profiles p
      where (p.id = a.profile_id or p.user_id = a.user_id)
        and (nullif(btrim(p.avatar_url),'') is not null or nullif(btrim(p.photo_url),'') is not null)
      order by (p.id = a.profile_id) desc nulls last, p.id limit 1
    ) pr on true
    where d.origin is distinct from 'external_daily_gap'
      and nullif(btrim(a.display_name),'') is not null
      and not public.is_placeholder_agent(a.agent_code,a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
    group by a.id, a.display_name, pr.avatar_url, pr.photo_url
    order by ap desc, deals desc, a.id limit p_producer_limit
  )
  , hires as (
    select count(*)::integer as total,
           count(*) filter (where a.license_status::text = 'licensed')::integer as licensed
    from galaxy_operations.verified_agent_hire_dates h
    join public.agents a on a.id = h.agent_id
    where p_include_hires and h.hire_day = p_day
      and coalesce(a.account_mode, 'agent') = 'agent'
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  )
  select jsonb_build_object(
    'day', p_day,
    'hires', (select to_jsonb(hires) from hires),
    'total_ap', coalesce((select round(sum(annual_premium),2) from canonical_deals),0),
    'producers', coalesce((select jsonb_agg(to_jsonb(p) order by p.ap desc,p.deals desc,p.id) from producers p),'[]'::jsonb)
  );
$fn$;
revoke all on function galaxy_operations.production_recognition_report(date,boolean,integer) from public, anon, authenticated;
grant execute on function galaxy_operations.production_recognition_report(date,boolean,integer) to service_role;


-- Printed artwork has seven slots. The login sequence paginates the full ranking.
create or replace function galaxy_operations.production_spotlight(p_day date, p_include_hires boolean default true)
returns jsonb language sql stable security definer set search_path = '' as $$
  select galaxy_operations.production_recognition_report(p_day, p_include_hires, 7);
$$;

create or replace function public.get_daily_production_spotlight()
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout = '5s' as $fn$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_day date;
  v_snapshot jsonb;
begin
  if auth.uid() is null then raise exception 'Sign in to see the production spotlight' using errcode = '42501'; end if;
  select max(posted_date) into v_day
  from public.v_production_canonical
  where posted_date >= v_today - 7 and posted_date < v_today
    and annual_premium > 0 and agent_id is not null and origin is distinct from 'external_daily_gap';
  if v_day is null then return null; end if;
  v_snapshot := galaxy_operations.production_recognition_report(v_day, false, case when public.leaderboard_viewer_is_teammate() then null else 1 end);
  if jsonb_array_length(v_snapshot->'producers') = 0 then return null; end if;
  return jsonb_build_object('show_on',v_today,'day',v_day,'producer',v_snapshot->'producers'->0,
    'leaders', (select jsonb_agg(item - 'photo_url' order by ord) from jsonb_array_elements(v_snapshot->'producers') with ordinality as r(item,ord)));
end;
$fn$;
revoke all on function public.get_daily_production_spotlight() from public, anon, authenticated;
grant execute on function public.get_daily_production_spotlight() to authenticated;

-- The publication amount belongs to one dated poster. Deals and leaderboard totals
-- continue to come from v_production_canonical.
create table galaxy_operations.production_poster_amounts (
  day date primary key check (isfinite(day)),
  amount numeric(14,2) not null check (amount >= 0 and amount < 1000000000000)
);
alter table galaxy_operations.production_poster_amounts enable row level security;
revoke all on galaxy_operations.production_poster_amounts from public, anon, authenticated;

create function public.award_poster_amount(p_day date)
returns numeric language sql stable security definer set search_path = '' as $$
  select amount from galaxy_operations.production_poster_amounts
  where day = p_day and (public.is_active_agent_login() or public.api_is_admin_role()
    or public.has_role(auth.uid(), 'manager'));
$$;
revoke all on function public.award_poster_amount(date) from public, anon, authenticated;
grant execute on function public.award_poster_amount(date) to authenticated;

create function public.save_award_poster_amount(p_day date, p_amount numeric, p_expected numeric)
returns numeric language plpgsql security definer set search_path = '' as $$
declare
  previous_amount numeric;
begin
  if public.can_edit_award_poster() is not true then
    raise exception 'Only the owner can edit the production amount' using errcode = '42501';
  end if;
  if p_day is null or not isfinite(p_day) or p_day >= (now() at time zone 'America/Phoenix')::date
    or not exists (select 1 from storage.objects where bucket_id = 'galaxy-award-posters'
      and name = 'editions/' || to_char(p_day,'YYYY-MM-DD') || '.json') then
    raise exception 'Select a completed poster edition' using errcode = '22023';
  end if;
  if p_amount is not null and (p_amount < 0 or p_amount >= 1000000000000 or p_amount <> round(p_amount,2)) then
    raise exception 'Enter a dollar amount with up to two decimal places' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('production_poster_amounts'), p_day - date '2000-01-01');
  select amount into previous_amount from galaxy_operations.production_poster_amounts where day = p_day;
  if previous_amount is distinct from p_expected and previous_amount is distinct from p_amount then
    raise exception 'The poster amount changed in another session' using errcode = '40001';
  end if;
  if p_amount is null then
    delete from galaxy_operations.production_poster_amounts where day = p_day;
  else
    insert into galaxy_operations.production_poster_amounts(day,amount) values (p_day,p_amount)
    on conflict(day) do update set amount = excluded.amount;
  end if;
  return p_amount;
end;
$$;
revoke all on function public.save_award_poster_amount(date,numeric,numeric) from public, anon, authenticated;
grant execute on function public.save_award_poster_amount(date,numeric,numeric) to authenticated;
