-- Use the agent's own activity within the life of an assignment. Imported
-- dialer timestamps and the arrival of more leads are not evidence of work.
create view galaxy_operations.website_lead_inactivity as
with open_work as (
  select g.user_id, min(g.granted_at) as first_assignment
  from public.lead_bundle_grants g
  join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
  where g.revoked_at is null and exists (
    select 1 from public.lead_bundle_items i where i.bundle_id = b.id and i.removed_at is null
      and i.status not in ('sold', 'do_not_call', 'bad_number', 'not_interested')
  )
  group by g.user_id
), evidence as (
  select e.actor as user_id, e.bundle_id, e.at from public.lead_bundle_events e
  where e.actor = e.user_id and e.item_id is not null and (
    e.action in ('dial_tap', 'to_pipeline')
    or e.action = 'status' and nullif(e.detail->>'status','') <> 'new'
    or e.action = 'followup' and coalesce(e.detail->>'callback_at', nullif(trim(e.detail->>'next_action'),'')) is not null
  )
  union all
  select r.user_id, r.bundle_id, r.created_at from public.lead_item_recordings r
  union all
  select i.status_by, i.bundle_id, i.status_at from public.lead_bundle_items i
  where i.status_by is not null and i.status_at is not null and i.status <> 'new'
), worked as (
  select e.user_id, max(e.at) as last_worked_at from evidence e
  where exists (select 1 from public.lead_bundle_grants g where g.user_id=e.user_id
    and g.bundle_id=e.bundle_id and e.at >= g.granted_at and (g.revoked_at is null or e.at < g.revoked_at))
  group by e.user_id
), resumed as (
  select user_id, max(lifted_at) as last_resumed from public.lead_agent_holds
  where lifted_at is not null group by user_id
)
select o.user_id, w.last_worked_at,
  greatest(o.first_assignment, w.last_worked_at, r.last_resumed) + interval '48 hours' as reclaim_at
from open_work o left join worked w using (user_id) left join resumed r using (user_id);
revoke all on galaxy_operations.website_lead_inactivity from public, anon, authenticated;

-- A writer finishing work before the sweep owns a shared grant lock. If the
-- sweep wins, the writer refreshes its assignment instead of logging stale work.
create function galaxy_operations.lock_website_work_grant()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.user_id is null or new.user_id is distinct from auth.uid() then return new; end if;
  perform 1 from public.lead_bundle_grants g where g.user_id=new.user_id
    and g.bundle_id=new.bundle_id and g.revoked_at is null for share;
  if not found and not public.can_view_sold_calls() then
    raise exception 'This assignment changed. Refresh My Leads.' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.lock_website_work_grant() from public, anon, authenticated;
create trigger lock_worked_website_lead before insert on public.lead_bundle_events for each row
  when (new.item_id is not null and new.actor = new.user_id and new.action in ('dial_tap','to_pipeline','status','followup'))
  execute function galaxy_operations.lock_website_work_grant();
create trigger lock_recorded_website_lead before insert on public.lead_item_recordings
  for each row execute function galaxy_operations.lock_website_work_grant();

-- Normal manual grants and the sweep serialize on the pack. A brand-new
-- grant cannot revive a fully reclaimed archive after waiting for its lock.
create function galaxy_operations.lock_open_website_pack()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text,4831));
  perform 1 from public.lead_bundles where id=new.bundle_id and archived_at is null for share;
  if not found then raise exception 'This pack was closed. Refresh the lead list.' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function galaxy_operations.lock_open_website_pack() from public, anon, authenticated;
create trigger lock_open_website_pack before insert on public.lead_bundle_grants
  for each row execute function galaxy_operations.lock_open_website_pack();

create function galaxy_operations.reclaim_inactive_website_leads()
returns integer language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare candidate record; pack record; returned integer; retained integer; changed integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('fn_grant_morning_leads',7))
    or not pg_try_advisory_xact_lock(hashtextextended('fn_grant_starter_packs',7)) then return 0; end if;
  for candidate in select user_id from galaxy_operations.website_lead_inactivity where reclaim_at<=now() order by user_id
  loop
    begin
      if not pg_try_advisory_xact_lock(hashtextextended(candidate.user_id::text,4831)) then continue; end if;
      perform 1 from public.lead_bundles b where exists (
        select 1 from public.lead_bundle_grants g where g.bundle_id=b.id and g.user_id=candidate.user_id and g.revoked_at is null
      ) order by b.id for update nowait;
      perform 1 from public.lead_bundle_grants g where g.user_id=candidate.user_id and g.revoked_at is null
        order by g.id for update nowait;
      if not exists (select 1 from galaxy_operations.website_lead_inactivity
        where user_id=candidate.user_id and reclaim_at<=now()) then continue; end if;
      insert into public.lead_agent_holds (user_id, reason) values
        (candidate.user_id, 'No recorded website lead work for 48 hours')
        on conflict (user_id) where lifted_at is null do nothing;
      for pack in update public.lead_bundle_grants set revoked_at=now()
          where user_id=candidate.user_id and revoked_at is null returning bundle_id
      loop
        returned := 0;
        retained := 0;
        if not exists (select 1 from public.lead_bundle_grants where bundle_id=pack.bundle_id and revoked_at is null) then
          -- Keep declines, commitments and terminal records out of circulation. Preserve
          -- the original rows and their complete history on every return.
          update public.lead_bundle_items i set removed_at=now() where i.bundle_id=pack.bundle_id
            and i.removed_at is null and i.status in ('new','no_answer')
            and i.callback_at is null and nullif(trim(i.next_action),'') is null
            and not exists(select 1 from public.lead_bundle_events e where e.item_id=i.id and e.action='to_pipeline');
          get diagnostics returned = row_count;
          select count(*) into retained from public.lead_bundle_items i where i.bundle_id=pack.bundle_id and i.removed_at is null;
          if retained=0 then
            update public.lead_bundles set archived_at=now() where id=pack.bundle_id and archived_at is null;
          end if;
        end if;
        insert into public.lead_bundle_events (bundle_id,user_id,action,detail) values
          (pack.bundle_id,candidate.user_id,'revoked',jsonb_build_object('reason','website_inactive_48h','returned',returned,'retained_for_review',retained));
      end loop;
      changed := changed + 1;
    exception when lock_not_available or deadlock_detected then
      -- Leave the whole agent unchanged and retry on the next scheduled run.
      continue;
    end;
  end loop;
  return changed;
end $$;
revoke all on function galaxy_operations.reclaim_inactive_website_leads() from public, anon, authenticated;

-- Preserve the live routing rules; both routes exclude a due account even in
-- the few minutes before its first sweep. A manual resume starts a fresh clock.
do $$
declare proc regprocedure; original text; anchor constant text := 'when public.fn_agent_is_suspended(p.id) then ''suspended''';
begin
  foreach proc in array array['public.fn_starter_pack_candidates()'::regprocedure,'public.fn_morning_lead_candidates()'::regprocedure]
  loop
    original := pg_get_functiondef(proc);
    if strpos(original,anchor)=0 then raise exception 'Cannot locate eligibility rules in %',proc; end if;
    execute replace(original,anchor, $gate$when p.user_id in (
      select h.user_id from public.lead_agent_holds h where h.lifted_at is null
      union all select x.user_id from galaxy_operations.website_lead_inactivity x where x.reclaim_at<=now()
    ) then 'leads_paused'
    $gate$ ||anchor);
  end loop;
end $$;

do $$
declare original text := pg_get_functiondef('public.lead_holder_board()'::regprocedure);
        anchor constant text := 'h.oldest_unworked_at, h.last_worked_at,';
begin
  if strpos(original,anchor)=0 or strpos(original,'from who w left join held h on h.user_id = w.user_id')=0 then
    raise exception 'Cannot locate holder activity display';
  end if;
  original := replace(original,'from who w left join held h on h.user_id = w.user_id',
    'from who w left join held h on h.user_id = w.user_id left join galaxy_operations.website_lead_inactivity clock on clock.user_id=w.user_id');
  execute replace(original,anchor, $board$h.oldest_unworked_at,
    clock.last_worked_at,
    (select h2.reason from public.lead_agent_holds h2 where h2.user_id=w.user_id and h2.lifted_at is null limit 1) as pause_reason,$board$);
end $$;
select cron.schedule('website-lead-inactivity','*/5 * * * *','select galaxy_operations.reclaim_inactive_website_leads()');
