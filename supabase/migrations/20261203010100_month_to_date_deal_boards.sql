-- Freeze the daily, weekly and monthly totals together for both channel deliveries.
create or replace function galaxy_operations.capture_deal_boards(p_day date,p_initial boolean)
returns void language plpgsql set search_path = '' as $$
declare
  credits jsonb := galaxy_operations.deal_board_credits(p_day);
  week_start date := date_trunc('week', p_day::timestamp)::date;
  month_start date := date_trunc('month', p_day::timestamp)::date;
  prior_periods jsonb;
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

    -- Read earlier Phoenix business dates once, and only when a sale needs a
    -- snapshot. A week can start in the previous month. Preserve corrections
    -- until each producer's earlier and same-day credits have been combined.
    if prior_periods is null then
      select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into prior_periods
      from (
        select coalesce(p.agent_id::text, 'name:' || lower(btrim(p.agent_name))) as person,
               sum(p.annual_premium) filter (where p.posted_date >= week_start) as week_ap,
               sum(p.annual_premium) filter (where p.posted_date >= month_start) as month_ap
        from public.mv_production_comp_truth p
        where p.posted_date >= least(week_start, month_start) and p.posted_date < p_day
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
    ), period_credits as (
      select person, week_ap, month_ap
      from jsonb_to_recordset(prior_periods) prior(person text, week_ap numeric, month_ap numeric)
      union all
      select r.person::text, r.ap, r.ap from rows r join known using (source_key)
    ), by_person as (
      select person, sum(week_ap) as week_ap, sum(month_ap) as month_ap
      from period_credits group by person
    ), totals as (
      select jsonb_build_object(
               'totalAP', coalesce(sum(round(week_ap, 2)) filter (where week_ap > 0), 0),
               'agentCount', count(*) filter (where week_ap > 0)) as week,
             jsonb_build_object(
               'totalAP', coalesce(sum(round(month_ap, 2)) filter (where month_ap > 0), 0),
               'agentCount', count(*) filter (where month_ap > 0)) as month
      from by_person
    )
    select jsonb_build_object('day',p_day,'sale',jsonb_build_object('name',deal.name,'ap',deal.amount),
      'first',is_opening,'totalDeals',(select count(*) from known),'totalAP',sum(ap),
      'week',(select week from totals),'month',(select month from totals),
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
