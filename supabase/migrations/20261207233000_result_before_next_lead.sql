-- PL-LEAD-DISCIPLINE-001: result before next lead.
-- An agent who opened a lead's phone number must log a result (status other than
-- "new", a follow-up, or move to pipeline) before Galaxy reveals another number.
-- Window: reveals in the last 12 hours, starting at rollout, still assigned to them.
-- Off switch: insert/update system_settings key 'lead_result_gate_enabled' = 'false'.

create or replace function galaxy_operations.pending_lead_result(p_user uuid, p_except uuid)
returns table(item_id uuid, first_name text, revealed_at timestamptz)
language sql stable security definer set search_path to ''
as $$
  select r.item_id, i.first_name, r.revealed_at
  from public.lead_phone_reveals r
  join public.lead_bundle_grants g on g.id=r.grant_id and g.user_id=p_user and g.revoked_at is null
  join public.lead_bundle_items i on i.id=r.item_id and i.removed_at is null
  join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
  where r.actor=p_user
    and r.item_id is distinct from p_except
    and r.revealed_at > greatest(now()-interval '12 hours', timestamptz '2026-12-07 23:20:00+00')
    and coalesce(i.status,'new') <> 'do_not_call'
    and not exists (
      select 1 from public.lead_bundle_events e
      where e.item_id=r.item_id and e.actor=p_user and e.at >= r.revealed_at - interval '5 seconds'
        and (e.action in ('followup','to_pipeline') or (e.action='status' and coalesce(e.detail->>'status','') <> 'new')))
  order by r.revealed_at desc
  limit 1
$$;
revoke all on function galaxy_operations.pending_lead_result(uuid, uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.my_lead_reveal_phone(p_item uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := auth.uid();
  v_grant uuid;
  v_phone text;
  v_at timestamptz;
  item public.lead_bundle_items%rowtype;
  v_pending record;
begin
  -- PL-LEAD-DISCIPLINE-001: an agent logs what happened on the lead they last opened
  -- before Galaxy opens the next one. Re-opening that same lead is always allowed.
  if coalesce(lower(btrim((select s.value from public.system_settings s where s.key='lead_result_gate_enabled'))),'true')='true' then
    select * into v_pending from galaxy_operations.pending_lead_result(v_user, p_item) limit 1;
    if v_pending.item_id is not null then
      raise exception 'Log a result for % before you open your next lead.', coalesce(nullif(btrim(v_pending.first_name),''),'your last lead')
        using errcode='P0001', hint=v_pending.item_id::text;
    end if;
  end if;
  select g.id,i.phone10 into v_grant,v_phone
  from public.lead_bundle_items i
  join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
  join public.lead_bundle_grants g on g.bundle_id=b.id and g.user_id=v_user and g.revoked_at is null
  where i.id=p_item and i.removed_at is null
    and not exists(select 1 from public.agent_access_suspensions s where s.user_id=v_user and s.lifted_at is null)
  order by g.granted_at desc,g.id limit 1;
  if v_grant is null then raise exception 'This lead is no longer assigned to you.' using errcode='42501'; end if;
  if v_phone is null or v_phone !~ '^[0-9]{10}$' then raise exception 'Phone unavailable.' using errcode='22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_phone,951));
  select i.* into item from public.lead_bundle_grants g
  join public.lead_bundles b on b.id=g.bundle_id and b.archived_at is null
  join public.lead_bundle_items i on i.bundle_id=b.id and i.removed_at is null
  where g.id=v_grant and g.user_id=v_user and g.revoked_at is null and i.id=p_item and i.phone10=v_phone
  for share of g,b,i;
  if not found or galaxy_operations.website_lead_book_held(p_item) then raise exception 'This lead is no longer assigned to you.' using errcode='42501'; end if;
  if exists(select 1 from public.agent_access_suspensions s where s.user_id=v_user and s.lifted_at is null)
    or item.status='do_not_call' or item.attrs @> '{"invalid_number":true}'
    or not exists(select 1 from public.lead_calling_window(item.state,v_phone) w where w.callable is true)
    or exists(select 1 from public.lead_contact_dnc d where d.phone10 in (v_phone,item.attrs->>'replaced_phone10'))
    or exists(select 1 from public.mat_lead_pool m where m.phone10=v_phone and
      (m.flags @> '{"true_dnc":true}' or (m.flags @> '{"import_review_required":true}' and galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags)) or
       (m.flags @> '{"current_client":true}' and not exists(select 1 from public.released_book_phones p where p.phone10=v_phone))))
  then raise exception 'Calling is unavailable for this lead right now. Refresh My Leads.' using errcode='23514'; end if;
  select e.revealed_at into v_at from public.lead_phone_reveals e
  where e.item_id=p_item and e.actor=v_user and e.grant_id=v_grant and e.phone10=v_phone
     and e.revealed_at>now()-interval '30 seconds' order by e.revealed_at desc limit 1;
  if v_at is null then
    insert into public.lead_phone_reveals(item_id,grant_id,actor,phone10)
    values(p_item,v_grant,v_user,v_phone) returning revealed_at into v_at;
  end if;
  return jsonb_build_object('phone',v_phone,'revealed_at',v_at);
end $function$;
