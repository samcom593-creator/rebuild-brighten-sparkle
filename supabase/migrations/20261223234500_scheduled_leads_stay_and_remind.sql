-- Sam 2026-12-23: "when somebody schedules an appointment ... it doesn't take their lead out, and it
-- also sends them a reminder about that appointment."
--
-- Before this, every pack pull took scheduled leads with it: all 5 appointments ever saved and 62 of 70
-- callbacks were removed (2-day no-sale rule, waste rule, revoked packs, owner archives).
--
-- 1. A lead with a callback/appointment that is upcoming (or under 2 hours past) is never removed while
--    its agent is active. Its removal is cancelled and the row moves into the agent's own
--    "Appointments" pack (criteria.keeper = 'scheduled'), which a pack pull cannot revoke or archive.
--    Agents who left (status <> active or deactivated) lose them as before. A session that must take
--    them anyway sets galaxy.release_scheduled = 'on'.
-- 2. Every 5 minutes, a scheduled lead coming up in the next 30 minutes puts one reminder in the
--    agent's bell (type lead_followup_reminder). The Mac texter sends the same reminder by text.

create or replace function galaxy_operations.scheduled_keep_allowed(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(current_setting('galaxy.release_scheduled', true), '') <> 'on'
     and exists (select 1 from public.agents a
                  where a.user_id = p_user and a.status::text = 'active' and not coalesce(a.is_deactivated, false));
$$;

create or replace function galaxy_operations.scheduled_keeper_bundle(p_user uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid; v_name text;
begin
  perform pg_advisory_xact_lock(hashtextextended('scheduled-keeper:' || p_user::text, 952));
  select b.id into v from public.lead_bundles b
    join public.lead_bundle_grants g on g.bundle_id = b.id and g.user_id = p_user and g.revoked_at is null
   where b.archived_at is null and b.criteria->>'keeper' = 'scheduled'
   order by b.created_at limit 1;
  if v is not null then return v; end if;
  select coalesce(nullif(btrim(a.display_name), ''), 'Agent') into v_name from public.agents a where a.user_id = p_user limit 1;
  insert into public.lead_bundles (name, format, criteria, note, created_by)
  values ('Appointments - ' || coalesce(v_name, 'Agent'), 'client_leads', jsonb_build_object('keeper', 'scheduled'),
          'Your callbacks and appointments. They stay with you when a pack is taken back.', p_user)
  returning id into v;
  insert into public.lead_bundle_grants (bundle_id, user_id, granted_by, note) values (v, p_user, p_user, 'scheduled keeper');
  return v;
end;
$$;

-- BEFORE: cancel the removal of an upcoming scheduled lead and mark it for the move.
create or replace function galaxy_operations.keep_scheduled_lead()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_user uuid;
begin
  if not (old.removed_at is null and new.removed_at is not null) then return new; end if;
  if new.status not in ('appointment', 'callback') or new.callback_at is null
     or new.callback_at < now() - interval '2 hours' then return new; end if;
  select g.user_id into v_user from public.lead_bundle_grants g
   where g.bundle_id = new.bundle_id order by (g.revoked_at is null) desc, g.granted_at desc limit 1;
  if v_user is null or not galaxy_operations.scheduled_keep_allowed(v_user) then return new; end if;
  new.removed_at := null;
  if not exists (select 1 from public.lead_bundles b where b.id = new.bundle_id and b.criteria->>'keeper' = 'scheduled') then
    new.attrs := coalesce(new.attrs, '{}'::jsonb) || jsonb_build_object('keep_for', v_user::text);
  end if;
  return new;
end;
$$;

-- AFTER: move it into the keeper pack. Only bundle_id/attrs change, so the assignment-hold guard
-- (fires on phone10/removed_at) does not treat it as a new distribution.
create or replace function galaxy_operations.move_kept_lead()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_user uuid := (new.attrs->>'keep_for')::uuid; v_keeper uuid;
begin
  v_keeper := galaxy_operations.scheduled_keeper_bundle(v_user);
  update public.lead_bundle_items set bundle_id = v_keeper, attrs = attrs - 'keep_for' where id = new.id;
  insert into public.lead_bundle_events (bundle_id, item_id, user_id, actor, action, detail)
  values (v_keeper, new.id, v_user, coalesce(auth.uid(), v_user), 'kept_scheduled',
          jsonb_build_object('from_bundle', new.bundle_id, 'status', new.status, 'callback_at', new.callback_at));
  return null;
end;
$$;

create or replace function galaxy_operations.keep_scheduled_grant()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.revoked_at is null and new.revoked_at is not null
     and exists (select 1 from public.lead_bundles b where b.id = new.bundle_id and b.criteria->>'keeper' = 'scheduled')
     and galaxy_operations.scheduled_keep_allowed(new.user_id) then
    new.revoked_at := null; new.revoked_by := null;
  end if;
  return new;
end;
$$;

create or replace function galaxy_operations.keep_scheduled_bundle()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.archived_at is null and new.archived_at is not null and new.criteria->>'keeper' = 'scheduled'
     and exists (select 1 from public.lead_bundle_grants g where g.bundle_id = new.id
                  and galaxy_operations.scheduled_keep_allowed(g.user_id)) then
    new.archived_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists keep_scheduled_lead on public.lead_bundle_items;
create trigger keep_scheduled_lead before update of removed_at on public.lead_bundle_items
  for each row execute function galaxy_operations.keep_scheduled_lead();
drop trigger if exists move_kept_lead on public.lead_bundle_items;
create trigger move_kept_lead after update on public.lead_bundle_items
  for each row when (new.attrs ? 'keep_for') execute function galaxy_operations.move_kept_lead();
drop trigger if exists keep_scheduled_grant on public.lead_bundle_grants;
create trigger keep_scheduled_grant before update of revoked_at on public.lead_bundle_grants
  for each row execute function galaxy_operations.keep_scheduled_grant();
drop trigger if exists keep_scheduled_bundle on public.lead_bundles;
create trigger keep_scheduled_bundle before update of archived_at on public.lead_bundles
  for each row execute function galaxy_operations.keep_scheduled_bundle();

create index if not exists lead_bundle_items_scheduled_due
  on public.lead_bundle_items (callback_at)
  where removed_at is null and status in ('appointment', 'callback');

create or replace function galaxy_operations.scheduled_lead_reminders()
returns integer language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  with due as materialized (
    select i.id, i.callback_at, i.status, i.first_name, i.last_name, i.state, g.user_id
      from public.lead_bundle_items i
      join lateral (select g.user_id from public.lead_bundle_grants g
                     where g.bundle_id = i.bundle_id and g.revoked_at is null
                     order by g.granted_at desc limit 1) g on true
     where i.removed_at is null and i.status in ('appointment', 'callback')
       and i.callback_at > now() and i.callback_at <= now() + interval '30 minutes'
       and coalesce(i.attrs->>'reminded_for', '') <> i.callback_at::text
       and not galaxy_operations.lead_view_paused(g.user_id)
  ), note as (
    insert into public.notifications (user_id, title, body, type, priority, link, metadata)
    select d.user_id,
           initcap(d.status) || ' in ' || greatest(1, ceil(extract(epoch from (d.callback_at - now())) / 60))::int || ' min',
           btrim(coalesce(d.first_name, '') || ' ' || coalesce(left(d.last_name, 1) || '.', ''))
             || coalesce(' (' || d.state || ')', '') || '. Open My Leads, Scheduled, and call.',
           'lead_followup_reminder', 'high', '/dashboard/my-leads',
           jsonb_build_object('item_id', d.id, 'callback_at', d.callback_at, 'status', d.status,
                              'client', btrim(coalesce(d.first_name, '') || ' ' || coalesce(left(d.last_name, 1) || '.', '')),
                              'state', d.state)
      from due d
    returning 1
  ), mark as (
    update public.lead_bundle_items i
       set attrs = coalesce(i.attrs, '{}'::jsonb) || jsonb_build_object('reminded_for', i.callback_at::text)
      from due d where i.id = d.id
    returning 1
  )
  select (select count(*) from note) + 0 * (select count(*) from mark) into v_n;
  return v_n;
end;
$$;

revoke all on function galaxy_operations.scheduled_keep_allowed(uuid) from public, anon, authenticated;
revoke all on function galaxy_operations.scheduled_keeper_bundle(uuid) from public, anon, authenticated;
revoke all on function galaxy_operations.scheduled_lead_reminders() from public, anon, authenticated;

select cron.schedule('lead-followup-reminders', '*/5 * * * *', 'select galaxy_operations.scheduled_lead_reminders()');
