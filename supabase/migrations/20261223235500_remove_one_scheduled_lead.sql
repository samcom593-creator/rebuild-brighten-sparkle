-- Companion to 20261223234500 (scheduled leads stay with their agent). Safe before or after it.
-- 1. Lead Manager's per-lead remove button: that rule cancelled the removal of an upcoming appointment
--    or callback while this function still answered removed = true and logged it. One lead picked by
--    hand is a decision, so it now leaves. Bulk pulls still keep scheduled leads.
-- 2. "Remove all leads" counted a kept appointment as returned. It counts only leads that left.

CREATE OR REPLACE FUNCTION public.lead_bundle_remove_item(p_item uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_bundle uuid; v_prior text := current_setting('galaxy.release_scheduled', true);
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can take a lead out of a bundle.' using errcode = '42501';
  end if;
  -- The owner picked this one lead, so the scheduled-lead keeper steps aside for it only.
  perform set_config('galaxy.release_scheduled', 'on', true);
  update public.lead_bundle_items set removed_at = now() where id = p_item and removed_at is null returning bundle_id into v_bundle;
  perform set_config('galaxy.release_scheduled', coalesce(v_prior, ''), true);
  if v_bundle is not null then
    insert into public.lead_bundle_events (bundle_id, item_id, actor, action) values (v_bundle, p_item, auth.uid(), 'removed');
  end if;
  return jsonb_build_object('removed', v_bundle is not null);
end $function$;

CREATE OR REPLACE FUNCTION galaxy_operations.lead_remove_all_as(p_user uuid, p_reason text, p_actor uuid, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_run bigint; v_items integer := 0; v_packs integer := 0; v_shared integer := 0;
  v_reason text := left(coalesce(nullif(btrim(p_reason), ''), 'Leads removed by owner'), 200);
  s record;
begin
  if p_user is null then raise exception 'Pick an agent.' using errcode = '22023'; end if;
  if p_kind not in ('owner', 'rule') then raise exception 'Unknown removal kind.' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('galaxy:lead-remove:' || p_user::text, 0));
  select c.* into s from galaxy_operations.lead_scorecard() c where c.user_id = p_user;

  insert into galaxy_operations.lead_removal_runs (user_id, kind, reason, actor, worked_since_sale, handed, sales, last_sale_at)
  values (p_user, p_kind, v_reason, p_actor, s.worked_since, s.handed, s.sales, s.last_sale_at)
  returning id into v_run;

  insert into galaxy_operations.lead_removal_packs (run_id, grant_id, bundle_id, closed)
  select v_run, g.id, g.bundle_id,
         not exists (select 1 from public.lead_bundle_grants o
                      where o.bundle_id = g.bundle_id and o.revoked_at is null and o.user_id <> p_user)
    from public.lead_bundle_grants g
   where g.user_id = p_user and g.revoked_at is null;

  with gone as (
    update public.lead_bundle_items i set removed_at = now()
     where i.removed_at is null
       and i.bundle_id in (select p.bundle_id from galaxy_operations.lead_removal_packs p where p.run_id = v_run and p.closed)
    returning i.id, i.bundle_id, i.status, i.removed_at
  ), kept as (
    insert into galaxy_operations.lead_removal_items (run_id, item_id, bundle_id, status)
    select v_run, gone.id, gone.bundle_id, gone.status from gone
    where gone.removed_at is not null -- a kept appointment did not leave
    returning bundle_id
  )
  select count(*)::int into v_items from kept;

  update public.lead_bundle_grants g set revoked_at = now(), revoked_by = p_actor
   where g.id in (select p.grant_id from galaxy_operations.lead_removal_packs p where p.run_id = v_run);

  update public.lead_bundles b set archived_at = now()
   where b.archived_at is null
     and b.id in (select p.bundle_id from galaxy_operations.lead_removal_packs p where p.run_id = v_run and p.closed);
  get diagnostics v_packs = row_count;

  select count(*)::int into v_shared from galaxy_operations.lead_removal_packs p where p.run_id = v_run and not p.closed;

  insert into public.lead_bundle_events (bundle_id, user_id, actor, action, detail)
  select p.bundle_id, p_user, p_actor, case when p.closed then 'archived' else 'revoked' end,
         jsonb_build_object('removal_run', v_run, 'reason', v_reason, 'kind', p_kind,
           'leads_returned', (select count(*) from galaxy_operations.lead_removal_items x where x.run_id = v_run and x.bundle_id = p.bundle_id))
    from galaxy_operations.lead_removal_packs p where p.run_id = v_run;

  insert into public.lead_agent_holds (user_id, held_by, reason) values (p_user, p_actor, v_reason)
  on conflict (user_id) where lifted_at is null
  do update set reason = excluded.reason, held_by = excluded.held_by, held_at = now();

  update galaxy_operations.lead_removal_runs
     set leads_returned = v_items, packs_closed = v_packs, shared_packs_left = v_shared
   where id = v_run;

  return jsonb_build_object('removal_run', v_run, 'leads_returned', v_items, 'packs_closed', v_packs,
                            'shared_packs_left', v_shared, 'reason', v_reason);
end $function$;

revoke all on function public.lead_bundle_remove_item(uuid) from public, anon;
grant execute on function public.lead_bundle_remove_item(uuid) to authenticated, service_role;
revoke all on function galaxy_operations.lead_remove_all_as(uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function galaxy_operations.lead_remove_all_as(uuid, text, uuid, text) to service_role;
