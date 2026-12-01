-- Record the opening deal and an immutable, dated ranking after each real sale.
-- Only the two team channels receive later boards. The first sale also gets
-- one private email per active, reachable team address.
create table galaxy_operations.deal_board_cursor (
  singleton boolean primary key default true check (singleton),
  started_at timestamptz not null default now(),
  scanned_at timestamptz
);
insert into galaxy_operations.deal_board_cursor default values;

create table galaxy_operations.deal_boards (
  id uuid primary key default gen_random_uuid(),
  sequence bigint generated always as identity unique,
  day date not null,
  source_key text not null,
  policy_key text,
  opening boolean not null,
  publish_board boolean not null,
  snapshot jsonb not null,
  unique(day,source_key)
);
create unique index deal_boards_one_opener on galaxy_operations.deal_boards(day) where opening;
create unique index deal_boards_policy on galaxy_operations.deal_boards(day,policy_key) where policy_key is not null;
alter table galaxy_operations.deal_board_cursor enable row level security;
alter table galaxy_operations.deal_boards enable row level security;
revoke all on galaxy_operations.deal_board_cursor, galaxy_operations.deal_boards from public, anon, authenticated;

create function galaxy_operations.deal_board_credits(p_day date)
returns jsonb language sql stable set search_path = '' as $$
  with credits as (
    select p.*, regexp_replace(p.row_key,'^shared-deal:','') as deal_key,
           coalesce(m.canonical_agent_id,p.agent_id) as person_id
    from public.v_production_canonical p
    left join public.v_agent_canonical_map m on m.agent_id=p.agent_id
    where p.posted_date=p_day and p.annual_premium>0 and p.origin <> 'external_daily_gap'
  ), normalized as (
    select encode(sha256(convert_to(c.deal_key,'UTF8')),'hex') as source_key,
      case when nullif(btrim(c.policy_number),'') is not null and nullif(btrim(c.carrier),'') is not null then
        encode(sha256(convert_to(lower(btrim(c.carrier))||'|'||lower(btrim(c.policy_number)),'UTF8')),'hex') end as policy_key,
      coalesce(d.posted_at,e.occurred_at,c.synced_at) as posted, c.origin <> 'shared_deal' as writer,
      a.id as person, a.display_name as name, c.annual_premium as ap
    from credits c
    left join public.deals d on d.id=case when c.origin in ('apex_native','shared_deal') then c.deal_key::uuid end
    left join public.production_external_deals e on c.origin='discord_external'
      and 'external-deal:'||e.source||':'||e.external_ref=c.row_key
    join public.agents a on a.id=c.person_id
    where nullif(btrim(a.display_name),'') is not null
      and not public.is_placeholder_agent(a.agent_code,a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  )
  select coalesce(jsonb_agg(to_jsonb(n)),'[]') from normalized n;
$$;

-- Resolve an address by the agency's own identity links; the queue stores
-- only an agent id and a fingerprint, never a team mailing list.
create function galaxy_operations.first_deal_contacts()
returns table(agent_id uuid, email text, fingerprint text) language sql stable set search_path = '' as $$
  with candidates as (
    select a.id, lower(coalesce(case when u.email_confirmed_at is not null and split_part(u.email,'@',2) !~* '(\.invalid|\.apex|\.test|\.local)$' then nullif(btrim(u.email),'') end, profile.email,
      nullif(btrim(cp.email),''), intake.email, nullif(btrim(app.email),''),
      case when r.deactivated_at is null and r.approval_status='approved'
        and lower(btrim(concat_ws(' ',btrim(r.first_name),btrim(r.last_name))))=lower(btrim(a.display_name))
        then nullif(btrim(r.email),'') end)) as email
    from public.agents a
    left join auth.users u on u.id=a.user_id
    left join lateral (
      select min(lower(btrim(p.email))) as email from public.profiles p where p.user_id=a.user_id
        and nullif(btrim(p.email),'') is not null and split_part(p.email,'@',2) !~* '(\.invalid|\.apex|\.test|\.local)$'
      having count(distinct lower(btrim(p.email)))=1
    ) profile on true
    left join public.agent_contract_profile cp on cp.agent_id=a.id
    left join public.applications app on app.id=a.source_application_id
    left join lateral (
      select min(lower(btrim(i.email))) as email from public.contracting_intakes i
      where i.agent_id=a.id and nullif(btrim(i.email),'') is not null
      having count(distinct lower(btrim(i.email)))=1
    ) intake on true
    left join public.agentlink_roster r on r.al_user_id=a.al_user_id
    left join public.notification_prefs prefs on prefs.user_id=a.user_id
    where a.status='active' and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and (a.canonical_agent_id is null or a.canonical_agent_id=a.id)
      and a.email_bounced_at is null and coalesce(prefs.deal_celebration,true)
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<=now())
      and not public.is_placeholder_agent(a.agent_code,a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id) and not public.fn_agent_is_suspended(a.id)
  ), eligible as (
    select distinct on (c.email) c.id,c.email from candidates c
    where c.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      and split_part(c.email,'@',2) !~ '((^|\.)example\.(com|org|net)|\.(invalid|test|example|apex|local|localhost))$'
      and not exists(select 1 from public.email_suppressions s where lower(s.email)=c.email)
      and not exists(select 1 from public.email_unsubscribes u where lower(u.email)=c.email)
    order by c.email,c.id
  )
  select id, e.email, encode(sha256(convert_to(e.email,'UTF8')),'hex') from eligible e;
$$;

create function public.first_deal_recipient(p_agent uuid,p_fingerprint text)
returns text language sql stable security definer set search_path = '' as $$
  select email from galaxy_operations.first_deal_contacts() where agent_id=p_agent and fingerprint=p_fingerprint;
$$;
revoke all on function public.first_deal_recipient(uuid,text) from public, anon, authenticated;
grant execute on function public.first_deal_recipient(uuid,text) to service_role;

create function galaxy_operations.capture_deal_boards(p_day date,p_initial boolean)
returns void language plpgsql set search_path = '' as $$
declare
  credits jsonb := galaxy_operations.deal_board_credits(p_day);
  deal record;
  opener jsonb;
  board jsonb;
  new_id uuid;
  is_opening boolean;
  last_id uuid;
begin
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
    insert into galaxy_operations.deal_boards(day,source_key,policy_key,opening,publish_board,snapshot)
    values(p_day,deal.source_key,deal.policy_key,is_opening,not p_initial,board) returning id into new_id;
    last_id := new_id;
    if is_opening then
      insert into public.outbox_events(aggregate_type,aggregate_id,event_type,destination,payload,idempotency_key,available_at)
      select 'agent',agent_id,'production.day_opened','email',
        jsonb_build_object('day',p_day,'sale',opener,'fingerprint',fingerprint),
        'production.day_opened:'||p_day||':'||fingerprint,
        now()+((row_number() over(order by agent_id)-1)/10)*interval '1 minute'
      from galaxy_operations.first_deal_contacts() on conflict(idempotency_key) do nothing;
    end if;
  end loop;
  if p_initial and last_id is not null then
    update galaxy_operations.deal_boards set publish_board=true,
      snapshot=snapshot||jsonb_build_object('opener',opener) where id=last_id;
  end if;
end;
$$;

-- Publish in sale order, independently per channel. A Discord retry cannot
-- reorder Slack. A terminal delivery failure remains visible in the outbox.
create function public.queue_daily_deal_boards()
returns void language plpgsql security definer set search_path = '' as $$
declare
  cursor_row galaxy_operations.deal_board_cursor;
  day_to_scan date;
  today date := (now() at time zone 'America/Phoenix')::date;
  channel text;
begin
  if not pg_try_advisory_xact_lock(hashtext('galaxy.daily_deal_boards')) then return; end if;
  select * into strict cursor_row from galaxy_operations.deal_board_cursor where singleton;
  day_to_scan := (coalesce(cursor_row.scanned_at,cursor_row.started_at) at time zone 'America/Phoenix')::date;
  while day_to_scan<=today loop
    perform galaxy_operations.capture_deal_boards(day_to_scan,cursor_row.scanned_at is null
      and day_to_scan=(cursor_row.started_at at time zone 'America/Phoenix')::date);
    day_to_scan := day_to_scan+1;
  end loop;
  update galaxy_operations.deal_board_cursor set scanned_at=now() where singleton;
  foreach channel in array array['slack','discord'] loop
    if exists(select 1 from public.outbox_events where event_type='production.daily_leaderboard'
      and destination=channel and status in ('pending','processing','failed')) then continue; end if;
    insert into public.outbox_events(aggregate_type,aggregate_id,event_type,destination,payload,idempotency_key)
    select 'production_board',b.id,'production.daily_leaderboard',channel,b.snapshot,
      'production.daily_leaderboard:'||b.id||':'||channel
    from galaxy_operations.deal_boards b where b.publish_board
      and not exists(select 1 from public.outbox_events o where o.idempotency_key='production.daily_leaderboard:'||b.id||':'||channel)
    order by b.sequence limit 1 on conflict(idempotency_key) do nothing;
  end loop;
end;
$$;

-- Authorize this Discord destination only for a snapshot recorded from production.
create or replace function public.fn_block_paused_discord_outbox()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if public.fn_discord_paused() and not (
    new.destination='discord' and exists (select 1 from public.system_settings where key='discord_deal_celebrations_enabled' and value='true')
    and ((new.event_type='deal.posted' and new.aggregate_type in ('deal','external_production_deal'))
      or (new.event_type='production.daily_leaderboard' and new.aggregate_type='production_board'
        and exists(select 1 from galaxy_operations.deal_boards b where b.id=new.aggregate_id and b.publish_board and b.snapshot=new.payload)))
  ) then return null; end if;
  return new;
end;
$$;

create function public.verified_daily_deal_board(p_event uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select b.snapshot from public.outbox_events e join galaxy_operations.deal_boards b on b.id=e.aggregate_id
  where e.id=p_event and e.aggregate_type='production_board' and e.event_type='production.daily_leaderboard'
    and e.destination='discord' and e.status='processing' and b.publish_board
    and exists(select 1 from public.system_settings where key='discord_deal_celebrations_enabled' and value='true');
$$;
revoke all on function public.verified_daily_deal_board(uuid) from public, anon, authenticated;
grant execute on function public.verified_daily_deal_board(uuid) to service_role;
revoke all on function galaxy_operations.deal_board_credits(date), galaxy_operations.first_deal_contacts(),
  galaxy_operations.capture_deal_boards(date,boolean), public.queue_daily_deal_boards() from public, anon, authenticated;

insert into public.messaging_route_rules(installation_id,event_type,destination_id,audience_scope,priority)
select d.installation_id,'production.daily_leaderboard',d.id,'destination',2
from public.messaging_destinations d join public.messaging_workspace_installations w on w.id=d.installation_id
where d.purpose='sales_wins' and d.scope_type='organization' and d.is_enabled
  and w.provider='slack' and w.environment='production' and w.status='active'
on conflict(installation_id,event_type,destination_id,audience_scope) do nothing;

grant execute on function public.queue_daily_deal_boards() to service_role;
