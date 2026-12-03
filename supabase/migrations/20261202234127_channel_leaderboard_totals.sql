-- Capture the complete team before limiting the weekly Slack podium to five names.
create or replace function public.fn_enqueue_weekly_leaderboard(p_week_start date default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_start date := coalesce(p_week_start, date_trunc('week', v_today)::date - 7);  -- last completed Mon-Sun
  v_end date;
  v_entries jsonb;
  v_team_ap numeric;
  v_agent_count bigint;
  v_event_id uuid;
begin
  if coalesce(auth.role(), '') not in ('service_role', '') and not coalesce(public.apex_is_admin(), false) then
    raise exception 'service role or admin required' using errcode = '42501';
  end if;
  v_end := v_start + 6;
  if v_end >= v_today then
    return jsonb_build_object('ok', false, 'reason', 'week not complete', 'week_start', v_start);
  end if;
  if exists (select 1 from public.channel_celebration_ledger l
             where l.kind = 'weekly_leaderboard' and l.subject_key = 'org' and l.period_key = v_start::text) then
    return jsonb_build_object('ok', true, 'reason', 'already handled', 'week_start', v_start);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('rank', rnk, 'firstName', first_name, 'alp', round(alp)) order by rnk) filter (where rnk <= 5), '[]'::jsonb),
         coalesce(sum(alp), 0), count(*)
    into v_entries, v_team_ap, v_agent_count
  from (
    select row_number() over (order by sum(m.annual_premium) desc, a.id) as rnk,
           split_part(coalesce(nullif(btrim(a.display_name), ''), 'Galaxy producer'), ' ', 1) as first_name,
           sum(m.annual_premium) as alp
    from public.mat_production_unified m
    join public.agents a on a.id = coalesce(public.fn_canonical_agent_id(m.agent_id), m.agent_id)
    where m.posted_date between v_start and v_end
      and lower(coalesce(m.status, '')) not in
          ('lapsed', 'cancelled', 'canceled', 'charged_back', 'chargeback', 'withdrawn', 'not_taken', 'declined', 'terminated')
      and a.status::text = 'active'
      and coalesce(a.is_deactivated, false) = false
      and coalesce(a.is_inactive, false) = false
      and not public.fn_agent_is_roster_excluded(a.id)
    group by a.id, a.display_name
    having sum(m.annual_premium) > 0
  ) t;

  if jsonb_array_length(v_entries) = 0 then
    insert into public.channel_celebration_ledger(kind, subject_key, period_key, tier, state, reason)
    values ('weekly_leaderboard', 'org', v_start::text, 0, 'skipped', 'no posted production that week')
    on conflict do nothing;
    return jsonb_build_object('ok', true, 'reason', 'no production', 'week_start', v_start);
  end if;

  insert into public.outbox_events(aggregate_type, aggregate_id, event_type, destination, payload, idempotency_key, correlation_id)
  values ('leaderboard', md5('leaderboard.weekly:' || v_start::text)::uuid, 'leaderboard.weekly', 'slack',
          jsonb_build_object(
            'weekLabel', to_char(v_start, 'Mon FMDD') || ' – ' || to_char(v_end, 'Mon FMDD'),
            'entries', v_entries, 'teamAP', v_team_ap, 'agentCount', v_agent_count,
            'openUrl', 'https://apex-financial.org/dashboard/production'),
          'leaderboard.weekly:' || v_start::text || ':slack', gen_random_uuid())
  on conflict (idempotency_key) do nothing
  returning id into v_event_id;
  insert into public.channel_celebration_ledger(kind, subject_key, period_key, tier, state, outbox_event_id)
  values ('weekly_leaderboard', 'org', v_start::text, 0, 'enqueued', v_event_id)
  on conflict do nothing;
  return jsonb_build_object('ok', true, 'week_start', v_start, 'entries', jsonb_array_length(v_entries), 'outbox_event_id', v_event_id);
end;
$function$;

-- Print seven featured producers while counting the full ranked team.
create or replace function galaxy_operations.production_poster_report(p_day date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with report as materialized (select galaxy_operations.production_recognition_report(p_day, true, null) as v)
  select v || jsonb_build_object(
    'headline', coalesce((select headline from galaxy_operations.production_poster_headlines
      where (kind = 'edition' and day = p_day) or (kind = 'default' and day <= p_day)
      order by (kind = 'edition') desc, day desc limit 1), 'One Day Production'),
    'agent_count', jsonb_array_length(v->'producers'),
    'producers', coalesce((
      select jsonb_agg(p.item || jsonb_build_object('first_month',
        coalesce(p_day - h.hire_day between 0 and 29, false)) order by p.ord)
      from jsonb_array_elements(v->'producers') with ordinality p(item, ord)
      left join galaxy_operations.verified_agent_hire_dates h on h.agent_id = (p.item->>'id')::uuid
      where p.ord <= 7
    ), '[]'::jsonb)
  ) from report;
$$;

-- Freeze a week-to-date score alongside each sale for both destinations and any retries.
create or replace function galaxy_operations.capture_deal_boards(p_day date,p_initial boolean)
returns void language plpgsql set search_path = '' as $$
declare
  credits jsonb := galaxy_operations.deal_board_credits(p_day);
  prior_week jsonb;
  deal record;
  opener jsonb;
  board jsonb;
  new_id uuid;
  is_opening boolean;
  last_preexisting_id uuid;
  cutover timestamptz;
  preexisting boolean;
begin
  if p_initial then select started_at into strict cutover from galaxy_operations.deal_board_cursor where singleton; end if;
  select snapshot->'sale' into opener from galaxy_operations.deal_boards where day=p_day and opening;
  for deal in
    select c.source_key,max(c.policy_key) as policy_key,min(c.posted) as posted,
      (array_agg(c.name order by c.writer desc,c.name))[1] as name, round(sum(c.ap),2) as amount
    from jsonb_to_recordset(credits) c(source_key text,policy_key text,posted timestamptz,writer boolean,name text,ap numeric)
    group by c.source_key order by min(c.posted),c.source_key
  loop
    -- A carrier mirror can acquire or replace the row key of a native sale.
    update galaxy_operations.deal_boards set policy_key=deal.policy_key
      where day=p_day and source_key=deal.source_key and policy_key is null and deal.policy_key is not null
        and not exists(select 1 from galaxy_operations.deal_boards b where b.day=p_day and b.policy_key=deal.policy_key);
    if exists(select 1 from galaxy_operations.deal_boards b where b.day=p_day
      and (b.source_key=deal.source_key or b.policy_key=deal.policy_key)) then continue; end if;

    -- Read the ranked board's Phoenix week once per day scanned, and only if
    -- there is a new sale. Keep even negative prior balances until the days
    -- are combined, matching the sales board's positive weekly total rule.
    if prior_week is null then
      select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into prior_week
      from (
        select coalesce(p.agent_id::text, 'name:' || lower(btrim(p.agent_name))) as person,
               sum(p.annual_premium) as ap
        from public.mv_production_comp_truth p
        where p.posted_date >= date_trunc('week', p_day::timestamp)::date and p.posted_date < p_day
          and p.origin is distinct from 'external_daily_gap'
          and (p.agent_id is not null or nullif(btrim(p.agent_name), '') is not null)
        group by 1
      ) t;
    end if;

    is_opening := opener is null;
    -- Use the *current canonical* credits for earlier sales (including corrections),
    -- plus this sale. A split credits both producers and counts once for the team.
    with rows as (
      select * from jsonb_to_recordset(credits) c(source_key text,policy_key text,person uuid,name text,ap numeric)
    ), known as (
      select distinct c.source_key from rows c where c.source_key=deal.source_key or exists (
        select 1 from galaxy_operations.deal_boards b where b.day=p_day
          and (b.source_key=c.source_key or b.policy_key=c.policy_key))
    ), ranked as (
      select person,name,round(sum(ap),2) ap,count(distinct source_key) deals
      from rows join known using (source_key) group by person,name
    ), weekly as (
      select person, round(sum(ap), 2) as ap
      from (
        select person, ap from jsonb_to_recordset(prior_week) as prior(person text, ap numeric)
        union all
        select r.person::text, r.ap from rows r join known using (source_key)
      ) credits_to_date
      group by person having sum(ap) > 0
    )
    select jsonb_build_object('day',p_day,'sale',jsonb_build_object('name',deal.name,'ap',deal.amount),
      'first',is_opening,'totalDeals',(select count(*) from known),'totalAP',sum(ap),
      'week',(select jsonb_build_object('totalAP',coalesce(sum(ap),0),'agentCount',count(*)) from weekly),
      'leaders',jsonb_agg(jsonb_build_object('name',name,'ap',ap,'deals',deals) order by ap desc,deals desc,person))
    into board from ranked;

    if is_opening then opener := board->'sale'; end if;
    -- Only collapse deals already on the board when recognition was installed.
    -- A later sale waiting for deployment or recovery gets its own update.
    preexisting := p_initial and coalesce(deal.posted,cutover)<=cutover;
    insert into galaxy_operations.deal_boards(day,source_key,policy_key,opening,publish_board,snapshot)
    values(p_day,deal.source_key,deal.policy_key,is_opening,not preexisting,board) returning id into new_id;
    if preexisting then last_preexisting_id := new_id; end if;
    if is_opening then
      insert into public.outbox_events(aggregate_type,aggregate_id,event_type,destination,payload,idempotency_key,available_at)
      select 'agent',agent_id,'production.day_opened','email',
        jsonb_build_object('day',p_day,'sale',opener,'fingerprint',fingerprint),
        'production.day_opened:'||p_day||':'||fingerprint,
        now()+((row_number() over(order by agent_id)-1)/10)*interval '1 minute'
      from galaxy_operations.first_deal_contacts() on conflict(idempotency_key) do nothing;
    end if;
  end loop;
  if last_preexisting_id is not null then
    update galaxy_operations.deal_boards set publish_board=true,
      snapshot=snapshot||jsonb_build_object('opener',opener) where id=last_preexisting_id;
  end if;
end;
$$;
