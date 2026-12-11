-- IP production on every agent profile.
--
-- Posted deals keep counting on every board. This is the number shown beside them:
-- of the deals an agent posted, the ones a carrier's own record lists as issued and
-- in force. The carrier records tracker already matches each post to the carrier's
-- row; this groups those matches per agent for the last 30 days and the last 12 months.
--
-- Premium: the carrier's own annual premium where the carrier gives one, the posted
-- premium where it does not (Combined gives none). Posts that are on no record keep
-- the posted premium, since that is the only figure there is.

create or replace function public.agent_ip_production(p_agent_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_out jsonb;
begin
  if auth.uid() is null or not public.apex_can_read_agent(p_agent_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  with r as (
    select c.deal_id,
           c.posted_on,
           coalesce(c.annual_premium, 0) as posted_ap,
           b.annual_premium as carrier_ap,
           case
             when c.state = 'no_feed' then 'unreadable'
             when c.reason = 'too_new' then 'waiting'
             when c.state not in ('on_file', 'other_code') then 'none'
             when coalesce(c.bucket, b.status_bucket) in ('active', 'claim') then 'ip'
             when coalesce(c.bucket, b.status_bucket) in ('pending', 'started', 'quote') then 'pending'
             when coalesce(c.bucket, b.status_bucket) = 'at_risk' then 'at_risk'
             when coalesce(c.bucket, b.status_bucket) in ('not_taken', 'declined', 'lapsed', 'abandoned') then 'fell_off'
             else 'unclear'
           end as grp
    from public.carrier_coverage_rows(365, p_agent_id) c
    left join lateral (
      select p.annual_premium, p.status_bucket
      from public.carrier_book_policies p
      where p.policy_number = c.carrier_number
      order by p.last_seen_on desc nulls last
      limit 1
    ) b on c.state in ('on_file', 'other_code')
  ),
  w as (
    select 'd30'::text as win, r.* from r where r.posted_on >= v_today - 30
    union all
    select 'y1'::text as win, r.* from r
  ),
  g as (
    select w.win, w.grp,
           count(*)::int as deals,
           round(sum(case when w.grp in ('ip', 'pending', 'at_risk', 'fell_off', 'unclear')
                          then coalesce(w.carrier_ap, w.posted_ap) else w.posted_ap end)) as ap,
           (count(*) filter (where w.carrier_ap is null))::int as posted_premium_deals
    from w
    group by w.win, w.grp
  ),
  t as (
    select w.win, count(*)::int as deals, round(sum(w.posted_ap)) as ap
    from w
    group by w.win
  )
  select jsonb_build_object(
    'agent_id', p_agent_id,
    'as_of', v_today,
    'windows', coalesce((
      select jsonb_object_agg(t.win, jsonb_build_object(
        'posted', jsonb_build_object('deals', t.deals, 'ap', t.ap),
        'groups', coalesce((
          select jsonb_object_agg(g.grp, jsonb_build_object(
            'deals', g.deals, 'ap', g.ap, 'posted_premium_deals', g.posted_premium_deals))
          from g where g.win = t.win), '{}'::jsonb)))
      from t), '{}'::jsonb),
    'carriers_read', coalesce((
      select jsonb_agg(jsonb_build_object('carrier', s.carrier, 'last_seen_on', s.last_seen_on) order by s.carrier)
      from (select p.carrier, max(p.last_seen_on) as last_seen_on
            from public.carrier_book_policies p group by p.carrier) s), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$fn$;

comment on function public.agent_ip_production(uuid) is
  'Of the deals an agent posted, what a carrier record shows issued and in force (IP), for the last 30 days and 12 months. Readable by the agent, their upline and admins.';

revoke all on function public.agent_ip_production(uuid) from public, anon;
grant execute on function public.agent_ip_production(uuid) to authenticated, service_role;
