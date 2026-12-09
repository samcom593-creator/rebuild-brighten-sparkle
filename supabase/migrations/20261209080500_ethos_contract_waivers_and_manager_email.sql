-- Ethos contract check, part 2 (Sam, 2026-12-08):
--   "Those two people don't have their license, but it's okay for the queue cell. We'll worry about that later."
--     -> agent_ethos_contract_waivers: a waived seller stays listed (state unchanged) but is never alerted.
--   "Also, the email manager. Yeah."
--     -> agent_ethos_contract_status.manager_emailed_at; ethos_contract_manager_due() lists who the Mac reader
--        (~/business-ops/ethos-contract-check/sync.py) emails, at most every 3 days per agent; Sam's own
--        agents are skipped (he already gets the bot_alerts email).
-- Idempotent.

create table if not exists public.agent_ethos_contract_waivers (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  reason text not null,
  until date,
  created_by text,
  created_at timestamptz not null default now()
);
alter table public.agent_ethos_contract_waivers enable row level security;
revoke all on public.agent_ethos_contract_waivers from anon, authenticated;

alter table public.agent_ethos_contract_status add column if not exists manager_emailed_at timestamptz;

create or replace function public.ethos_contract_waived(p_agent uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.agent_ethos_contract_waivers w
                 where w.agent_id = p_agent and (w.until is null or w.until >= (now() at time zone 'America/Phoenix')::date))
$$;
revoke all on function public.ethos_contract_waived(uuid) from public, anon, authenticated;

-- Same body as 20261209073000 plus: waived agents are not alerted and do not count as flagged.
create or replace function public.refresh_agent_ethos_contract_status(p_alert boolean default true)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_last_ok timestamptz;
  v_due jsonb;
  v_flagged integer;
  v_body text;
  v_names text;
  v_today date := (now() at time zone 'America/Phoenix')::date;
begin
  select max(ran_at) into v_last_ok from public.ethos_contract_sheet_syncs where ok;
  if v_last_ok is null then
    return jsonb_build_object('ok', false, 'reason', 'the Ethos sheet has never been read');
  end if;

  with sellers as (
    select d.agent_id,
      count(*)::int as deals_total,
      count(*) filter (where coalesce(d.posted_at, d.created_at) >= now() - interval '60 days')::int as deals_60d,
      count(*) filter (where coalesce(d.posted_at, d.created_at) >= now() - interval '60 days' and c.name ilike '%ethos%')::int as ethos_deals_60d,
      max(coalesce(d.posted_at, d.created_at) at time zone 'America/Phoenix')::date as last_deal_on
    from public.deals d
    left join public.carriers c on c.id = d.carrier_id
    where d.duplicate_of_deal_id is null
    group by d.agent_id
  ),
  ids as (
    select s.*, a.is_deactivated, p.full_name,
      nullif(regexp_replace(coalesce(a.nipr_number, ''), '\D', '', 'g'), '') as agent_npn,
      array_remove(array[nullif(regexp_replace(coalesce(a.nipr_number, ''), '\D', '', 'g'), '')]
        || coalesce((select array_agg(distinct regexp_replace(ci.npn, '\D', '', 'g')) from public.contracting_intakes ci
                     where ci.agent_id = a.id and coalesce(ci.npn, '') ~ '\d'), '{}'), null) as npns,
      array_remove(array[nullif(lower(trim(p.email)), '')]
        || coalesce((select array_agg(distinct lower(trim(ci.email))) from public.contracting_intakes ci
                     where ci.agent_id = a.id and coalesce(ci.email, '') <> ''), '{}'), null) as emails,
      nullif(regexp_replace(lower(coalesce(p.full_name, '')), '[^a-z]', '', 'g'), '') as name_key
    from sellers s
    join public.agents a on a.id = s.agent_id
    left join public.profiles p on p.id = a.profile_id
  ),
  sheet as (
    select r.*, regexp_replace(lower(coalesce(r.first_name, '') || coalesce(r.last_name, '')), '[^a-z]', '', 'g') as name_key,
      case when r.tab = 'new_agents' and r.sent_to_ethos then 0 when r.tab = 'needs_reparenting' then 1 else 2 end as rank
    from public.ethos_contract_sheet_rows r
  ),
  live as (
    select distinct regexp_replace(e.npn, '\D', '', 'g') as npn
    from public.ethos_live_production e
    where e.snapshot_on = (select max(snapshot_on) from public.ethos_live_production)
  ),
  matched as (
    select i.*,
      m.tab as sheet_tab, m.row_no as sheet_row, m.sent_to_ethos,
      trim(coalesce(m.first_name, '') || ' ' || coalesce(m.last_name, '')) as sheet_name,
      m.npn as sheet_npn, m.how,
      exists (select 1 from live l where l.npn = any(i.npns)) as in_ethos_hierarchy
    from ids i
    left join lateral (
      select x.* from (
        select s.*, 'npn'::text as how, 0 as pri from sheet s where s.npn <> '' and s.npn = any(i.npns)
        union all
        select s.*, 'email', 1 from sheet s where coalesce(s.email, '') <> '' and lower(s.email) = any(i.emails)
        union all
        select s.*, 'name', 2 from sheet s where i.name_key is not null and s.name_key = i.name_key
      ) x order by x.pri, x.rank, x.row_no limit 1
    ) m on true
  ),
  computed as (
    select m.*,
      case
        when m.npns && public.ethos_contract_owner_npns() then 'owner'
        when m.sheet_tab = 'new_agents' and m.sent_to_ethos then 'submitted'
        when m.sheet_tab = 'needs_reparenting' then 'needs_reparenting'
        when m.sheet_tab = 'new_agents' then 'not_sent'
        when m.in_ethos_hierarchy then 'in_ethos'
        else 'missing'
      end as state
    from matched m
  )
  insert into public.agent_ethos_contract_status as t (
    agent_id, state, matched_by, sheet_tab, sheet_row, sheet_name, sheet_npn, agent_npn, in_ethos_hierarchy,
    is_deactivated, deals_total, deals_60d, ethos_deals_60d, last_deal_on, flagged_since, checked_at)
  select c.agent_id, c.state, c.how, c.sheet_tab, c.sheet_row, nullif(c.sheet_name, ''), c.sheet_npn,
    coalesce(c.agent_npn, c.npns[1]), c.in_ethos_hierarchy, coalesce(c.is_deactivated, false),
    c.deals_total, c.deals_60d, c.ethos_deals_60d, c.last_deal_on,
    case when c.state in ('missing', 'not_sent') then now() end, now()
  from computed c
  on conflict (agent_id) do update set
    state = excluded.state, matched_by = excluded.matched_by, sheet_tab = excluded.sheet_tab,
    sheet_row = excluded.sheet_row, sheet_name = excluded.sheet_name, sheet_npn = excluded.sheet_npn,
    agent_npn = excluded.agent_npn, in_ethos_hierarchy = excluded.in_ethos_hierarchy,
    is_deactivated = excluded.is_deactivated, deals_total = excluded.deals_total, deals_60d = excluded.deals_60d,
    ethos_deals_60d = excluded.ethos_deals_60d, last_deal_on = excluded.last_deal_on,
    flagged_since = case when excluded.state in ('missing', 'not_sent') then coalesce(t.flagged_since, now()) end,
    alerted_at = case when excluded.state in ('missing', 'not_sent') then t.alerted_at end,
    manager_emailed_at = case when excluded.state in ('missing', 'not_sent') then t.manager_emailed_at end,
    checked_at = now();

  select count(*) into v_flagged from public.agent_ethos_contract_status s
  where s.state in ('missing', 'not_sent') and not s.is_deactivated and s.last_deal_on >= v_today - 30
    and not public.ethos_contract_waived(s.agent_id);

  if p_alert then
    select jsonb_agg(jsonb_build_object('agent_id', s.agent_id, 'name', coalesce(p.full_name, s.sheet_name, 'Unnamed agent'),
             'state', s.state, 'deals', s.deals_60d, 'ethos', s.ethos_deals_60d, 'last', s.last_deal_on,
             'npn', s.agent_npn, 'manager', mp.full_name) order by s.last_deal_on desc),
           string_agg(coalesce(p.full_name, s.sheet_name, 'Unnamed agent'), ', ' order by s.last_deal_on desc)
      into v_due, v_names
    from public.agent_ethos_contract_status s
    join public.agents a on a.id = s.agent_id
    left join public.profiles p on p.id = a.profile_id
    left join public.agents m on m.id = a.manager_id
    left join public.profiles mp on mp.id = m.profile_id
    where s.state in ('missing', 'not_sent') and not s.is_deactivated
      and s.last_deal_on >= v_today - 30
      and not public.ethos_contract_waived(s.agent_id)
      and (s.alerted_at is null or s.alerted_at < now() - interval '3 days');

    if v_due is not null then
      select '<p>These agents are selling but their Ethos contract is not on MGN''s Ethos sheet (not on New Agents as sent, not on Needs Reparenting). Get each one submitted so their book and their upline stay with us.</p><ul>'
        || string_agg(format('<li><b>%s</b>%s: %s. %s deal(s) in 60 days, %s Ethos, last %s. NPN %s.</li>',
             x->>'name',
             case when x->>'manager' is not null then ' (under ' || (x->>'manager') || ')' else '' end,
             case x->>'state' when 'not_sent' then 'on New Agents but Sent To Ethos is not checked' else 'on neither tab' end,
             x->>'deals', x->>'ethos', x->>'last', coalesce(x->>'npn', 'not on file')), '')
        || format('</ul><p>Sheet read %s. Full list: owner Home &gt; Operations &gt; Ethos contracts.</p>',
             to_char(v_last_ok at time zone 'America/Phoenix', 'Mon DD HH12:MI AM'))
        into v_body
      from jsonb_array_elements(v_due) x;

      insert into public.bot_alerts (source, event_type, severity, subject, body, sms_body, action_link, channels)
      values ('cron', 'ethos_contract_missing', 'critical',
        'No Ethos contract on the sheet: ' || left(v_names, 160),
        v_body,
        'Galaxy: selling with no Ethos contract on the sheet: ' || left(v_names, 100),
        'https://apex-financial.org/dashboard',
        array['email']);

      update public.agent_ethos_contract_status set alerted_at = now()
      where agent_id in (select (x->>'agent_id')::uuid from jsonb_array_elements(v_due) x);
    end if;
  end if;

  return jsonb_build_object('ok', true, 'sheet_read_at', v_last_ok, 'active_flagged', v_flagged,
    'alerted', coalesce(jsonb_array_length(v_due), 0));
end;
$function$;

-- Managers to email: one row per manager with their flagged agents. Sam's own agents are left out.
create or replace function public.ethos_contract_manager_due()
returns table (manager_id uuid, manager_name text, manager_email text, agents jsonb)
language sql
stable
security definer
set search_path to ''
as $$
  select m.id, mp.full_name, lower(trim(mp.email)),
    jsonb_agg(jsonb_build_object('agent_id', s.agent_id, 'name', coalesce(p.full_name, s.sheet_name, 'Unnamed agent'),
      'state', s.state, 'deals', s.deals_60d, 'ethos', s.ethos_deals_60d, 'last', s.last_deal_on, 'npn', s.agent_npn)
      order by s.last_deal_on desc)
  from public.agent_ethos_contract_status s
  join public.agents a on a.id = s.agent_id
  left join public.profiles p on p.id = a.profile_id
  join public.agents m on m.id = a.manager_id
  join public.profiles mp on mp.id = m.profile_id
  where s.state in ('missing', 'not_sent') and not s.is_deactivated
    and s.last_deal_on >= (now() at time zone 'America/Phoenix')::date - 30
    and not public.ethos_contract_waived(s.agent_id)
    and (s.manager_emailed_at is null or s.manager_emailed_at < now() - interval '3 days')
    and coalesce(mp.email, '') like '%@%'
    and not (coalesce(regexp_replace(m.nipr_number, '\D', '', 'g'), '') = any(public.ethos_contract_owner_npns()))
    and not coalesce(m.is_deactivated, false)
  group by m.id, mp.full_name, mp.email
$$;
revoke all on function public.ethos_contract_manager_due() from public, anon, authenticated;
grant execute on function public.ethos_contract_manager_due() to service_role;

create or replace function public.owner_ethos_contract_check()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v jsonb;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin'::public.app_role) then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'asOf', now(),
    'sheet', (select jsonb_build_object(
        'lastOkAt', (select max(ran_at) from public.ethos_contract_sheet_syncs where ok),
        'lastTryAt', (select max(ran_at) from public.ethos_contract_sheet_syncs),
        'lastError', (select error from public.ethos_contract_sheet_syncs where not ok and ran_at > coalesce(
            (select max(ran_at) from public.ethos_contract_sheet_syncs where ok), '-infinity') order by ran_at desc limit 1),
        'newAgents', (select count(*) from public.ethos_contract_sheet_rows where tab = 'new_agents'),
        'needsReparenting', (select count(*) from public.ethos_contract_sheet_rows where tab = 'needs_reparenting'))),
    'agents', coalesce((select jsonb_agg(jsonb_build_object(
        'agentId', s.agent_id, 'name', coalesce(p.full_name, s.sheet_name, 'Unnamed agent'), 'state', s.state,
        'matchedBy', s.matched_by, 'sheetTab', s.sheet_tab, 'sheetRow', s.sheet_row, 'sheetName', s.sheet_name,
        'npn', s.agent_npn, 'inEthosHierarchy', s.in_ethos_hierarchy, 'deals60d', s.deals_60d,
        'ethosDeals60d', s.ethos_deals_60d, 'dealsTotal', s.deals_total, 'lastDealOn', s.last_deal_on,
        'flaggedSince', s.flagged_since, 'manager', mp.full_name, 'managerEmailedAt', s.manager_emailed_at,
        'waiver', (select w.reason from public.agent_ethos_contract_waivers w where w.agent_id = s.agent_id
                   and (w.until is null or w.until >= (now() at time zone 'America/Phoenix')::date)))
        order by (s.state in ('missing', 'not_sent')) desc, s.last_deal_on desc nulls last)
      from public.agent_ethos_contract_status s
      join public.agents a on a.id = s.agent_id
      left join public.profiles p on p.id = a.profile_id
      left join public.agents m on m.id = a.manager_id
      left join public.profiles mp on mp.id = m.profile_id
      where not s.is_deactivated and s.state <> 'owner'
        and s.last_deal_on >= (now() at time zone 'America/Phoenix')::date - 90), '[]'::jsonb)
  ) into v;
  return v;
end;
$function$;

-- Sam, 2026-12-08: Jakara Edwards-House and Leslie Ac-Lumor (both under Edwin Ac-lumor) are unlicensed and
-- selling through the queue cell; fine for now, licensing later.
insert into public.agent_ethos_contract_waivers (agent_id, reason, created_by)
select a.id, 'Unlicensed, selling through the queue cell. Sam: fine for now, licensing later.', 'sam 2026-12-08'
from public.agents a
where a.id in ('6ccafb75-8295-45a2-a563-018eeb889a76', '4954b731-17c4-462a-8d89-41c1adad034d')
on conflict (agent_id) do nothing;
