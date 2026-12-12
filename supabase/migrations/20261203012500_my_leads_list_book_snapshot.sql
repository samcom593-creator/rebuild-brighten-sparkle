-- The My Leads list evaluated the whole protected book twice on every load:
-- once for held clients and once for released phones, about four seconds
-- together. That exceeded the signed-in statement budget and failed the list.
-- Keep the list on a small snapshot of that evaluation, refreshed every three
-- minutes. Reveal, dial, detail, pipeline handoff and every write still check
-- the live book for the one lead, and assignment is still guarded on insert.
-- A snapshot older than fifteen minutes is ignored and the list reads the live
-- book again, so a stopped refresh can slow the list but never open it.
--
-- Every statement is safe to run twice.
create table if not exists galaxy_operations.my_leads_blocked_items (
  item_id uuid primary key
);
create table if not exists galaxy_operations.my_leads_released_phones (
  phone10 text primary key
);
create table if not exists galaxy_operations.my_leads_book_snapshot (
  only_row boolean primary key default true check (only_row),
  refreshed_at timestamptz not null,
  blocked_items integer not null,
  released_phones integer not null,
  took_ms integer not null
);
alter table galaxy_operations.my_leads_blocked_items enable row level security;
alter table galaxy_operations.my_leads_released_phones enable row level security;
alter table galaxy_operations.my_leads_book_snapshot enable row level security;
revoke all on galaxy_operations.my_leads_blocked_items, galaxy_operations.my_leads_released_phones,
  galaxy_operations.my_leads_book_snapshot from public, anon, authenticated;
grant select on galaxy_operations.my_leads_blocked_items, galaxy_operations.my_leads_released_phones,
  galaxy_operations.my_leads_book_snapshot to service_role;

-- One refresh at a time. Each table is replaced by difference in a single
-- statement, so readers keep the previous snapshot until this commits.
create or replace function galaxy_operations.refresh_my_leads_book_snapshot() returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  started timestamptz := clock_timestamp();
  n_items integer;
  n_phones integer;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('galaxy:my-leads-book-snapshot', 0)) then
    return null;
  end if;

  with fresh as materialized (
    select distinct b.item_id from public.policy_repost_blocked_items b where b.item_id is not null
  ), gone as (
    delete from galaxy_operations.my_leads_blocked_items t
    where not exists (select 1 from fresh f where f.item_id = t.item_id) returning 1
  ), added as (
    insert into galaxy_operations.my_leads_blocked_items(item_id)
    select f.item_id from fresh f on conflict do nothing returning 1
  )
  select count(*) into n_items from fresh;

  with fresh as materialized (
    select distinct r.phone10 from public.released_book_phones r where r.phone10 is not null
  ), gone as (
    delete from galaxy_operations.my_leads_released_phones t
    where not exists (select 1 from fresh f where f.phone10 = t.phone10) returning 1
  ), added as (
    insert into galaxy_operations.my_leads_released_phones(phone10)
    select f.phone10 from fresh f on conflict do nothing returning 1
  )
  select count(*) into n_phones from fresh;

  insert into galaxy_operations.my_leads_book_snapshot(only_row, refreshed_at, blocked_items, released_phones, took_ms)
  values (true, started, n_items, n_phones,
    (extract(epoch from clock_timestamp() - started) * 1000)::integer)
  on conflict (only_row) do update set refreshed_at = excluded.refreshed_at,
    blocked_items = excluded.blocked_items, released_phones = excluded.released_phones,
    took_ms = excluded.took_ms;
  return started;
end $$;
revoke all on function galaxy_operations.refresh_my_leads_book_snapshot() from public, anon, authenticated;
grant execute on function galaxy_operations.refresh_my_leads_book_snapshot() to service_role;

-- Fill the snapshot before the list starts reading it.
select galaxy_operations.refresh_my_leads_book_snapshot();

-- Preserve grants, masking, DNC, import review and the calling window in the
-- installed list. Replace only its two whole-book reads, and abort if either
-- no longer matches the installed definition.
do $migration$
declare
  edit record;
  body text;
  fresh constant text := '(select s.refreshed_at > now() - interval ''15 minutes'' from galaxy_operations.my_leads_book_snapshot s)';
begin
  for edit in select * from (values
    ('i.id not in (select item_id from public.policy_repost_blocked_items)',
     'case when '||fresh||' then not exists (select 1 from galaxy_operations.my_leads_blocked_items held where held.item_id = i.id)'
       ||' else i.id not in (select item_id from public.policy_repost_blocked_items) end'),
    ('i.phone10 not in (select release.phone10 from public.released_book_phones release)',
     'case when '||fresh||' then not exists (select 1 from galaxy_operations.my_leads_released_phones freed where freed.phone10 = i.phone10)'
       ||' else i.phone10 not in (select release.phone10 from public.released_book_phones release) end')
  ) t(anchor, replacement)
  loop
    body := pg_get_functiondef('public.my_lead_bundles_raw()'::regprocedure);
    continue when position(edit.replacement in body) > 0;
    if length(body) - length(replace(body, edit.anchor, '')) <> length(edit.anchor) then
      raise exception 'Unrecognized My Leads list definition near: %', edit.anchor;
    end if;
    execute replace(body, edit.anchor, edit.replacement);
  end loop;
end;
$migration$;

-- Offset from the top of the minute, where most scheduled work already starts.
select cron.schedule('galaxy-my-leads-book-snapshot', '1-59/3 * * * *',
  $job$set lock_timeout = '2s'; set statement_timeout = '45s'; select galaxy_operations.refresh_my_leads_book_snapshot();$job$);
