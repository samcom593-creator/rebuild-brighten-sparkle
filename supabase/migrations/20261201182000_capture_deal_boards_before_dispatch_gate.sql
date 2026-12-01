create or replace function galaxy_operations.capture_deal_boards(p_day date,p_initial boolean)
returns void language plpgsql set search_path = '' as $$
declare
  credits jsonb := galaxy_operations.deal_board_credits(p_day);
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
    )
    select jsonb_build_object('day',p_day,'sale',jsonb_build_object('name',deal.name,'ap',deal.amount),
      'first',is_opening,'totalDeals',(select count(*) from known),'totalAP',sum(ap),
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

create or replace function public.run_apex_outbox_dispatch_if_pending()
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_log_id uuid;
begin
  -- One cron owns the gate today, but the lock keeps a manual overlap from
  -- launching a second dispatcher for the same visible work.
  if not pg_try_advisory_xact_lock(hashtextextended('apex-outbox-pending-gate', 0)) then
    return null;
  end if;

  -- Carrier-only production can arrive while the outbox is empty. Discover it
  -- before deciding whether to invoke the dispatcher. Already queued work still
  -- dispatches if recognition is temporarily unavailable.
  begin
    perform public.queue_daily_deal_boards();
  exception when others then
    raise warning 'Daily leaderboard capture failed [%]: %', SQLSTATE, SQLERRM;
  end;

  if not exists (
    select 1
    from public.outbox_events oe
    where (
      oe.status in ('pending', 'failed')
      or (oe.status = 'processing' and oe.locked_at < now() - interval '10 minutes')
    )
      and oe.available_at <= now()
      and oe.attempts < 5
  ) then
    return null;
  end if;

  v_log_id := public.run_automation_job(
    'apex-outbox-dispatcher',
    'apex-outbox-dispatcher',
    '{"limit":20}'::jsonb
  );
  return v_log_id;
end
$function$;
