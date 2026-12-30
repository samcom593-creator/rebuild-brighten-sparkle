-- Lead Manager evaluated the whole protected book about five times on every
-- preview and every drop: held clients three times and released phones twice,
-- roughly three seconds and one second each. A preview took nine to eleven
-- seconds and every drop started ten seconds behind, whatever its size.
-- Read both lists from the three-minute snapshot the My Leads list already
-- uses. Assignment is still guarded against the live book on insert, and a
-- drop that meets a hold newer than the snapshot refreshes the snapshot and
-- selects again. A snapshot older than fifteen minutes is ignored and the pool
-- reads the live book, so a stopped refresh can slow the page but never open it.
--
-- Every statement is safe to run twice.
set local lock_timeout = '2s';

create table if not exists galaxy_operations.lead_pool_held_phones (
  phone10 text primary key
);
create table if not exists galaxy_operations.lead_pool_hold_snapshot (
  only_row boolean primary key default true check (only_row),
  refreshed_at timestamptz not null,
  held_phones integer not null,
  took_ms integer not null
);
alter table galaxy_operations.lead_pool_held_phones enable row level security;
alter table galaxy_operations.lead_pool_hold_snapshot enable row level security;
revoke all on galaxy_operations.lead_pool_held_phones, galaxy_operations.lead_pool_hold_snapshot
  from public, anon, authenticated;
grant select on galaxy_operations.lead_pool_held_phones, galaxy_operations.lead_pool_hold_snapshot
  to service_role;

-- One refresh at a time. The table is replaced by difference in a single
-- statement, so readers keep the previous list until this commits.
create or replace function galaxy_operations.refresh_lead_pool_hold_snapshot() returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  started timestamptz := clock_timestamp();
  n_held integer;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('galaxy:lead-pool-hold-snapshot', 0)) then
    return null;
  end if;

  with fresh as materialized (
    select distinct h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null
  ), gone as (
    delete from galaxy_operations.lead_pool_held_phones t
    where not exists (select 1 from fresh f where f.phone10 = t.phone10) returning 1
  ), added as (
    insert into galaxy_operations.lead_pool_held_phones(phone10)
    select f.phone10 from fresh f on conflict do nothing returning 1
  )
  select count(*) into n_held from fresh;

  insert into galaxy_operations.lead_pool_hold_snapshot(only_row, refreshed_at, held_phones, took_ms)
  values (true, started, n_held, (extract(epoch from clock_timestamp() - started) * 1000)::integer)
  on conflict (only_row) do update set refreshed_at = excluded.refreshed_at,
    held_phones = excluded.held_phones, took_ms = excluded.took_ms;
  return started;
end $$;
revoke all on function galaxy_operations.refresh_lead_pool_hold_snapshot() from public, anon, authenticated;
grant execute on function galaxy_operations.refresh_lead_pool_hold_snapshot() to service_role;

-- Fill the list before the pool starts reading it.
select galaxy_operations.refresh_lead_pool_hold_snapshot();

-- The list each pool read uses: the snapshot while it is fresh, the live book
-- otherwise. The freshness test reads no pool row, so only one branch runs.
create or replace view galaxy_operations.lead_pool_held_phones_current with (security_invoker = true) as
select c.phone10 from galaxy_operations.lead_pool_held_phones c
where (select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.lead_pool_hold_snapshot s)
union all
select h.phone10 from public.policy_repost_blocked_phones h
where h.phone10 is not null
  and coalesce((select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.lead_pool_hold_snapshot s), false) is not true;

-- Neither branch returns a null phone. A null in the live release list made
-- "not in" unknown for every unreleased client: still withheld, never counted.
create or replace view galaxy_operations.lead_pool_released_phones_current with (security_invoker = true) as
select c.phone10 from galaxy_operations.my_leads_released_phones c
where (select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.my_leads_book_snapshot s)
union all
select r.phone10 from public.released_book_phones r
where r.phone10 is not null
  and coalesce((select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.my_leads_book_snapshot s), false) is not true;

revoke all on galaxy_operations.lead_pool_held_phones_current, galaxy_operations.lead_pool_released_phones_current
  from public, anon, authenticated;
grant select on galaxy_operations.lead_pool_held_phones_current, galaxy_operations.lead_pool_released_phones_current
  to service_role;

-- Same rows and protections as before. Only the source of the two lists changes.
-- The nightly pool rebuild holds the pool tables for about three minutes each
-- hour. Wait for it instead of failing the release; nothing is locked while waiting.
set local lock_timeout = '5min';
create or replace view public.cached_book_lead_candidates with (security_invoker=true) as
with held as materialized (select h.phone10 from galaxy_operations.lead_pool_held_phones_current h where h.phone10 is not null),
base as (
  select m.source,m.lead_id,m.phone10,m.first_name,m.last_name,m.email,m.state,m.age,m.tier,m.tags,
         m.flags,m.lead_age_days,m.under_9mo,
         f.flag_true_dnc or d.phone10 is not null or old_dnc.phone10 is not null as true_dnc,
         f.current_client,
         case when f.needs_review and reviewed.lead_id is not null then exists(
           select 1 from public.mat_lead_pool other where other.phone10=m.phone10
             and other.flags @> '{"import_review_required":true}'
             and galaxy_operations.import_review_active(other.source,other.lead_id,other.phone10,other.flags)
         ) else f.needs_review end as needs_review,
         exists(select 1 from public.lead_resale_ledger r where r.phone10=m.phone10) as already_sold,
         exists(select 1 from public.lead_bundle_items i where i.phone10=m.phone10 and i.removed_at is null) as in_bundle
  from public.mat_lead_pool m
  join public.mat_lead_pool_slim f on f.rid=m.rid and f.source=m.source and f.phone10=m.phone10
  left join galaxy_operations.reviewed_lead_imports reviewed on reviewed.phone10=m.phone10
  left join public.lead_contact_dnc d on d.phone10=m.phone10
  left join public.lead_contact_dnc old_dnc on old_dnc.phone10=m.flags->>'replaced_phone10'
  where not exists(select 1 from public.v_recent_pending_policy_leads recent
                   where m.source='marketing' and recent.lead_id=m.lead_id)
  union all select * from public.v_recent_pending_policy_candidates
)
select b.* from base b
where (b.phone10 is null or b.phone10 not in (select phone10 from held))
  and (b.flags->>'replaced_phone10' is null
    or b.flags->>'replaced_phone10' not in (select phone10 from held));

create or replace view public.v_lead_pool_candidate_base with (security_invoker=true) as
with released as materialized (select release.phone10 from galaxy_operations.lead_pool_released_phones_current release)
select c.source,c.lead_id,c.phone10,c.first_name,c.last_name,c.email,c.state,c.age,c.tier,c.tags,
  case when r.phone10 is null then c.flags
       else c.flags || '{"current_client": false, "policy_standing": "unverified"}'::jsonb end as flags,
  c.lead_age_days,c.under_9mo,c.true_dnc,
  c.current_client and r.phone10 is null as current_client,
  c.needs_review,c.already_sold,c.in_bundle
from public.cached_book_lead_candidates c
left join released r on c.current_client and r.phone10=c.phone10;

set local lock_timeout = '2s';

-- Preserve every filter, sort and protection in the installed functions.
-- Replace only the reads named below, and abort if a definition has changed.
-- The pack list and pack detail are owner views: the same snapshot My Leads shows agents.
do $migration$
declare
  target text;
  edit record;
  body text;
  changed boolean;
  held_items constant text := 'case when (select s.refreshed_at > now() - interval ''15 minutes'' from galaxy_operations.my_leads_book_snapshot s)'
    ||' then not exists (select 1 from galaxy_operations.my_leads_blocked_items held where held.item_id = i.id)'
    ||' else i.id not in (select item_id from public.policy_repost_blocked_items) end';
begin
  foreach target in array array[
    'public.lead_pool_preview_candidates(text,jsonb)',
    'public.lead_pool_assign(text,jsonb,integer,uuid,text,text)',
    'public.lead_bundle_export_detail(uuid)',
    'public.lead_bundle_items_manage(uuid)'
  ] loop
    body := pg_get_functiondef(target::regprocedure);
    changed := false;
    -- Every edit to one function lands in a single replacement.
    for edit in select * from (values
      ('public.lead_pool_preview_candidates(text,jsonb)', 'public.policy_repost_blocked_phones',
       'galaxy_operations.lead_pool_held_phones_current', 2),
      ('public.lead_pool_preview_candidates(text,jsonb)', 'public.released_book_phones',
       'galaxy_operations.lead_pool_released_phones_current', 1),
      ('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)', 'v_proposed integer;',
       'v_proposed integer; v_reread boolean := false;', 1),
      ('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)', 'for v_collision_attempt in 1..3 loop',
       'for v_collision_attempt in 1..3 loop begin', 1),
      ('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)', 'exit when v_n>0 or v_proposed=0;',
       $new$exception when check_violation then
      -- The insert guard met a hold newer than the snapshot. Read the live book once and select again.
      if v_reread or v_collision_attempt=3 or current_setting('transaction_isolation')<>'read committed' then raise; end if;
      v_reread := true;
      perform pg_advisory_xact_lock(hashtextextended('galaxy:lead-pool-hold-snapshot', 0));
      perform galaxy_operations.refresh_lead_pool_hold_snapshot();
      perform pg_advisory_xact_lock(hashtextextended('galaxy:my-leads-book-snapshot', 0));
      perform galaxy_operations.refresh_my_leads_book_snapshot();
      continue;
    end;
    exit when v_n>0 or v_proposed=0;$new$, 1),
      -- Opening a pack read the whole book as well: the list of held items, and for the detail the released phones.
      ('public.lead_bundle_export_detail(uuid)', 'i.id not in (select item_id from public.policy_repost_blocked_items)', held_items, 1),
      ('public.lead_bundle_export_detail(uuid)', 'public.released_book_phones',
       'galaxy_operations.lead_pool_released_phones_current', 1),
      ('public.lead_bundle_items_manage(uuid)', 'i.id not in (select item_id from public.policy_repost_blocked_items)', held_items, 1)
    ) t(routine, anchor, replacement, occurrences) where t.routine = target
    loop
      continue when position(edit.replacement in body) > 0;
      if (length(body) - length(replace(body, edit.anchor, ''))) / length(edit.anchor) <> edit.occurrences then
        raise exception 'Unrecognized % definition near: %', target, edit.anchor;
      end if;
      body := replace(body, edit.anchor, edit.replacement);
      changed := true;
    end loop;
    if changed then execute body; end if;
  end loop;
end;
$migration$;

-- A full pack of 5,000 leads builds its detail in more than the signed-in eight seconds.
alter function public.lead_bundle_export_detail(uuid) set statement_timeout = '30s';

-- Offset from the My Leads snapshot, which starts on minutes 1, 4, 7 and so on.
select cron.schedule('galaxy-lead-pool-hold-snapshot', '2-59/3 * * * *',
  $job$set lock_timeout = '2s'; set statement_timeout = '45s'; select galaxy_operations.refresh_lead_pool_hold_snapshot();$job$);
