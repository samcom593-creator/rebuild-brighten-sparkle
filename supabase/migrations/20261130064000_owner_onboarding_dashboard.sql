-- MGN is a read-only reconciliation source. Replacement is atomic and retains
-- the previous good snapshot when upstream reads or validation fail.
create table if not exists galaxy_operations.onboarding_mgn_snapshot (
  singleton boolean primary key default true check (singleton),
  fetched_at timestamptz not null default now(),
  roster jsonb not null check (jsonb_typeof(roster) = 'array' and jsonb_array_length(roster) > 0),
  updates jsonb not null check (jsonb_typeof(updates) = 'array')
);
alter table galaxy_operations.onboarding_mgn_snapshot enable row level security;
revoke all on galaxy_operations.onboarding_mgn_snapshot from public, anon, authenticated;

create table if not exists galaxy_operations.onboarding_contact_events (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id),
  channel text not null check (channel in ('Email','SMS','Phone','Other')),
  outcome text not null check (outcome in ('Reached','Sent','No reply','Bad contact','Declined')),
  note text not null check (char_length(note) between 1 and 500),
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists onboarding_contact_events_agent_at
  on galaxy_operations.onboarding_contact_events(agent_id, created_at desc);
alter table galaxy_operations.onboarding_contact_events enable row level security;
revoke all on galaxy_operations.onboarding_contact_events from public, anon, authenticated;

create or replace function public.owner_log_onboarding_contact(
  p_event_id uuid, p_agent_id uuid, p_channel text, p_outcome text, p_note text
)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;
  if p_event_id is null or nullif(btrim(p_note),'') is null or char_length(btrim(p_note)) > 500 then
    raise exception 'Enter a contact note between 1 and 500 characters' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.agents a where a.id = p_agent_id
      and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
      and coalesce(a.account_mode, 'agent') in ('agent','manager')
      and not public.is_placeholder_agent(a.agent_code, a.user_id)
      and not public.fn_agent_is_roster_excluded(a.id)
  ) then
    raise exception 'Agent record unavailable' using errcode = '22023';
  end if;
  insert into galaxy_operations.onboarding_contact_events (id, agent_id, channel, outcome, note, created_by)
  values (p_event_id,p_agent_id,p_channel,p_outcome,btrim(p_note),auth.uid())
  on conflict (id) do nothing;
end;
$$;
revoke all on function public.owner_log_onboarding_contact(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.owner_log_onboarding_contact(uuid,uuid,text,text,text) to authenticated;

create or replace function public.owner_onboarding_dashboard()
returns jsonb
language plpgsql stable security definer
set search_path = public
set statement_timeout = '15s'
as $$
declare
  today date := (now() at time zone 'America/Phoenix')::date;
  worklist jsonb;
begin
  if auth.uid() is null or not public.apex_is_admin() then
    raise exception 'Owner dashboard access required' using errcode = '42501';
  end if;

  worklist := public.owner_production_worklist(today - 89, today);

  return (
    with recursive
    identities as materialized (
      select agent_id, coalesce(canonical_agent_id, agent_id) as id
      from public.v_agent_canonical_map
    ), roster as materialized (
      select a.id, a.user_id, a.created_at, coalesce(a.account_mode, 'agent') as account_mode,
             coalesce(m.id, a.manager_id, a.invited_by_manager_id) as manager_id,
             coalesce(nullif(btrim(a.display_name), ''), 'Unnamed agent') as name,
             nullif(regexp_replace(coalesce(a.nipr_number, ''), '[^0-9]', '', 'g'), '') as npn,
             coalesce(a.license_status::text, '') as license,
             cardinality(coalesce(a.license_states, '{}'::text[])) > 0 as has_states,
             a.license_progress::text as license_step,
             a.contracted_at, a.onboarding_completed_at, a.slack_joined_at,
             a.is_manager is true or a.agency_owner_qualified_at is not null as leader,
             coalesce(a.comp_percentage, a.contract_percentage) as comp,
             a.status::text in ('active', 'pending') and not coalesce(a.is_inactive, false)
               and not coalesce(a.is_deactivated, false) and not public.fn_agent_is_suspended(a.id) as active
      from public.agents a
      left join identities m on m.agent_id = coalesce(a.manager_id, a.invited_by_manager_id)
      where (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
        and coalesce(a.account_mode, 'agent') in ('agent','manager','admin')
        and not public.is_placeholder_agent(a.agent_code, a.user_id)
        and not public.fn_agent_is_roster_excluded(a.id)
    ), npns as materialized (
      select regexp_replace(a.nipr_number,'[^0-9]','','g') as npn,
             min(r.id::text)::uuid as id
      from public.agents a join identities i on i.agent_id = a.id join roster r on r.id = i.id
      where regexp_replace(a.nipr_number,'[^0-9]','','g') ~ '^[1-9][0-9]{4,9}$'
      group by 1 having count(distinct r.id) = 1
    ), ethos as materialized (
      select p.full_name, p.sub_agency, coalesce(i.id, n.id) as id, h.id as head,
             p.snapshot_on, p.person_key
      from public.ethos_callsheet_people p
      left join identities i on i.agent_id = p.agent_id
      left join identities h on h.agent_id = p.sub_agency_agent_id
      left join npns n on n.npn = regexp_replace(p.npn,'[^0-9]','','g')
      where p.on_ethos and p.in_latest_snapshot
    ), ethos_agent as (
      select id, string_agg(distinct nullif(btrim(sub_agency),''), ' / ') as agency,
             case when count(distinct head) = 1 then min(head::text)::uuid end as head
      from ethos where id is not null group by id
    ), links as materialized (
      select a.id, case when a.manager_id = a.id then null
                   when e.head <> a.id and h.active and (a.manager_id is null or parent.manager_id is null)
                     then e.head
                   else a.manager_id end as parent,
             e.agency, e.head
      from roster a left join roster parent on parent.id = a.manager_id
      left join ethos_agent e on e.id = a.id left join roster h on h.id = e.head
    ), ancestry as (
      select l.id, l.parent, l.id as ancestor, array[l.id] as path from links l
      union all
      select a.id, l.parent, l.id, a.path || l.id
      from ancestry a join links l on l.id = a.parent
      where not l.id = any(a.path) and cardinality(a.path) < 20
    ), tree as (
      select distinct on (id) id, path, parent as unresolved_parent from ancestry
      order by id, cardinality(path) desc
    ), branch as materialized (
      select t.id,
             case when cardinality(t.path) >= 3 then t.path[cardinality(t.path)-1]
                  when cardinality(t.path) = 2 and (r.leader or exists (select 1 from links child where child.parent = t.id))
                    then t.id
                  else t.path[cardinality(t.path)] end as owner_id,
             case when cardinality(t.path) >= 3 then t.path[cardinality(t.path)-2]
                  when cardinality(t.path) = 2 and not (r.leader or exists (select 1 from links child where child.parent = t.id))
                    then t.id end as leg_id,
             t.unresolved_parent is not null as hierarchy_gap
      from tree t join roster r on r.id = t.id
    ), mgn_raw as materialized (
      select x.*, n.id
      from galaxy_operations.onboarding_mgn_snapshot s
      cross join lateral jsonb_to_recordset(s.roster) as x(row_no int, name text, npn text, upline text, comp text, sent text)
      left join npns n using (npn)
    ), mgn as materialized (
      select id, min(upline) as upline, min(comp) as comp,
             count(distinct (upline,comp,sent)) > 1 as conflict,
             bool_or(sent = 'yes') as sent, bool_or(sent = 'unknown') as unknown,
             count(*)::int as row_count
      from mgn_raw where id is not null group by id
    ), mgn_updates as (
      select n.id, count(*)::int as update_count
      from galaxy_operations.onboarding_mgn_snapshot s
      cross join lateral jsonb_to_recordset(s.updates) as x(npn text)
      join npns n using (npn) group by n.id
    ), hire as materialized (
      select x.* from jsonb_to_recordset(worklist->'hires') as x(
        agent_id uuid, hire_day date, field_due date, field_day date, deal_due date,
        first_deal date, paid_day date, training_complete boolean, lead_grant_at timestamptz)
    ), sales as materialized (
      select i.id, min(p.posted_date) as first_posted, max(p.posted_date) as last_posted,
             count(*) filter(where p.posted_date > today - 30)::int as deals_30d,
             coalesce(sum(p.annual_premium) filter(where p.posted_date > today - 30),0) as ap_30d
      from public.v_production_canonical p join identities i on i.agent_id = p.agent_id
      where p.posted_date <= today and p.origin is distinct from 'external_daily_gap'
      group by i.id
    ), carrier as materialized (
      select i.id, bool_or(c.contract_status in ('completed','active','approved') or c.contract_completed_at is not null) as complete,
             max(c.contract_sent_at) as sent_at,
             jsonb_agg(jsonb_build_object('name',c.carrier_name,'status',c.contract_status,'sent_at',c.contract_sent_at,
               'completed_at',c.contract_completed_at) order by c.contract_sent_at desc nulls last, c.carrier_name) as records
      from public.agent_carrier_comp c join identities i on i.agent_id = c.agent_id
      where c.contract_status not in ('not_started','unknown') or c.contract_sent_at is not null or c.contract_completed_at is not null
      group by i.id
    ), intake as materialized (
      select distinct on (r.id) r.id, a.created_at as intake_at, a.status as intake_status,
             a.review_reason, d.state as delivery_state, d.delivered_at as delivery_at
      from public.contracting_intakes a
      left join identities i on i.agent_id = a.agent_id
      left join npns n on n.npn = regexp_replace(coalesce(a.npn,''),'[^0-9]','','g')
      join roster r on r.id = coalesce(i.id,n.id)
      left join public.contracting_intake_deliveries d on d.intake_id = a.id and d.destination = 'ethos_sheet'
      order by r.id, a.created_at desc, a.id
    ), communication_events as materialized (
      select i.id, 'Email' as channel, q.email_kind as kind, null::text as note,
             case when q.resend_message_id is not null and q.sent_at is not null then 'Sent'
                  when q.sent_at is not null then 'No provider receipt'
                  when q.last_error is not null then 'Needs review' else 'Queued' end as status,
             coalesce(q.sent_at,q.target_send_at,q.created_at) as event_at
      from public.agent_onboarding_queue q join identities i on i.agent_id = q.agent_id
      union all
      select i.id, 'Email', e.template, null,
             case when e.bounced_at is not null then 'Bounced' when e.delivered_at is not null then 'Delivered'
                  when e.status = 'sent' and e.provider_message_id is not null then 'Sent'
                  when e.status = 'sent' then 'No provider receipt' else 'Needs review' end,
             coalesce(e.bounced_at,e.delivered_at,e.sent_at,e.created_at)
      from public.email_delivery_log e join identities i on i.agent_id = e.agent_id
      where e.template ~ '^(hire-lane-|contracting|onboarding|welcome)'
      union all
      select coalesce(i.id,r.id), case when n.channel = 'sms' then 'SMS' else 'Email' end,
             coalesce(nullif(n.notification_type,''),nullif(n.title,''),'Message'), null,
             'Logged ' || n.status, n.created_at
      from public.notification_log n left join identities i on i.agent_id = n.agent_id
      left join roster r on r.user_id = n.recipient_user_id and i.id is null
      where n.channel in ('sms','email') and n.created_at >= now() - interval '90 days'
        and coalesce(i.id,r.id) is not null
        and concat_ws(' ',n.notification_type,n.title,n.subject) ~* '(contract|onboard|welcome|train|licen[cs]|starter|first day|first deal|hired|discord|whatsapp)'
      union all
      select i.id, e.channel, 'Manual contact', e.note, e.outcome, e.created_at
      from galaxy_operations.onboarding_contact_events e join identities i on i.agent_id = e.agent_id
    ), communication as (
      select id, max(event_at) filter(where status in ('Sent','Delivered','Logged sent','Reached','No reply','Declined','Bad contact')) as last_touch_at,
             jsonb_agg(jsonb_build_object('channel',channel,'kind',kind,'status',status,'note',note,'at',event_at) order by event_at desc)
               filter(where slot <= 12) as records
      from (
        select e.*, row_number() over(partition by id order by (event_at <= now()) desc, event_at desc, kind, status) as slot
        from communication_events e
      ) ranked group by id
    ), facts as materialized (
      select r.id, r.name, r.active, r.leader, r.comp, r.license, r.license_step, r.has_states,
             r.account_mode = 'agent' and r.active as can_follow_up,
             r.onboarding_completed_at, r.slack_joined_at,
             owner.name as owner_name, owner.comp as owner_comp, b.owner_id, leg.name as leg_name, b.leg_id,
             supervisor.name as manager_name, l.agency as ethos_agency,
             case when l.head is not null and l.head <> r.id and l.head is distinct from l.parent then true else false end as hierarchy_conflict,
             b.hierarchy_gap, (e.id is not null or exists (
               select 1 from public.ethos_live_production x
               where x.snapshot_on = (select max(snapshot_on) from public.ethos_live_production)
                 and r.id = (select n.id from npns n where n.npn = regexp_replace(x.npn,'[^0-9]','','g'))
             )) as on_ethos,
             m.id is not null as mgn_match, m.comp as mgn_comp, m.upline as mgn_upline,
             coalesce(m.conflict,false) as mgn_conflict, coalesce(m.sent,false) as mgn_sent, coalesce(m.unknown,false) as mgn_unknown,
             case when m.comp ~ '^[0-9]+([.][0-9]+)?%$' and not m.conflict and r.comp is not null
                  then replace(m.comp,'%','')::numeric <> r.comp else false end as mgn_comp_differs,
             coalesce(mu.update_count,0) as mgn_updates, coalesce(m.row_count,0) as mgn_rows,
             (up.id is not null and l.parent is not null and up.id <> l.parent) as mgn_upline_differs,
             a.intake_at, a.intake_status, a.review_reason, a.delivery_state, a.delivery_at,
             r.contracted_at, coalesce(c.complete,false) as carrier_complete, c.sent_at as contract_sent_at,
             coalesce(c.records,'[]'::jsonb) as carriers,
             h.hire_day, h.field_due, h.field_day, h.deal_due, h.first_deal as hire_first_deal, h.paid_day, h.training_complete, h.lead_grant_at,
             s.first_posted, s.last_posted, coalesce(s.deals_30d,0) as deals_30d, coalesce(s.ap_30d,0) as ap_30d,
             (h.first_deal - h.hire_day) as days_to_first,
             coalesce(t.records,'[]'::jsonb) as communications, t.last_touch_at,
             f.next_on as follow_up_on, f.note as follow_up_note,
             (r.created_at at time zone 'America/Phoenix')::date as record_day
      from roster r join branch b on b.id = r.id join links l on l.id = r.id
      left join roster owner on owner.id = b.owner_id left join roster leg on leg.id = b.leg_id
      left join roster supervisor on supervisor.id = l.parent
      left join ethos_agent e on e.id = r.id left join mgn m on m.id = r.id left join mgn_updates mu on mu.id = r.id
      left join npns up on up.npn = m.upline
      left join hire h on h.agent_id = r.id left join sales s on s.id = r.id
      left join carrier c on c.id = r.id left join intake a on a.id = r.id
      left join communication t on t.id = r.id
      left join galaxy_operations.production_followups f on f.agent_id = r.id and f.resolved_at is null
      where r.account_mode <> 'admin'
    ), stages as (
      select f.*, (on_ethos or carrier_complete or contracted_at is not null) as contracted,
             case when not active then 'Exited'
                  when first_posted is not null and deals_30d > 0 then 'Producing'
                  when first_posted is not null then 'Dormant'
                  when on_ethos or carrier_complete or contracted_at is not null then 'Contracted'
                  when contract_sent_at is not null then 'Contract sent'
                  when mgn_sent and not mgn_conflict then 'Sent to Ethos'
                  when mgn_match or delivery_state = 'delivered' then 'At MGN'
                  when intake_at is not null then 'Intake'
                  when license = 'licensed' then 'Licensed'
                  else 'Licensing' end as stage
      from facts f
    )
    select jsonb_build_object(
      'today',today,
      'mgn_fetched_at',(select fetched_at from galaxy_operations.onboarding_mgn_snapshot),
      'ethos_snapshot_on',(select max(snapshot_on) from ethos),
      'production_degraded',coalesce((worklist->>'production_degraded')::boolean,true),
      'agents',coalesce((select jsonb_agg(to_jsonb(s) order by name,id) from stages s
        where active or license = 'licensed' or contracted or hire_day is not null or mgn_match),'[]'::jsonb),
      'unmatched',coalesce((select jsonb_agg(to_jsonb(x) order by source, name, row_no) from (
        select 'MGN' as source, name, row_no, comp, upline, sent as state from mgn_raw where id is null
        union all
        select 'Ethos', full_name, null, null, null, sub_agency from ethos where id is null
        union all
        select 'MGN update', x.name, x.row_no, null, null, 'Update request'
        from galaxy_operations.onboarding_mgn_snapshot s
        cross join lateral jsonb_to_recordset(s.updates) as x(row_no int, name text, npn text)
        left join npns n using (npn) where n.id is null
      ) x),'[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.owner_onboarding_dashboard() from public, anon, authenticated;
grant execute on function public.owner_onboarding_dashboard() to authenticated;
