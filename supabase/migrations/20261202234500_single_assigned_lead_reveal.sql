-- Point reads for Reveal. The list and inventory retain their set-based book checks.
create function galaxy_operations.website_lead_book_held(p_item uuid)
returns boolean language plpgsql stable set search_path='' as $$
declare
  r record;
begin
  select i.phone10, i.attrs->>'replaced_phone10' as previous_phone,
    public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164)) as source_phone,
    l.policy_number as source_policy, i.attrs->>'policy_number' as item_policy,
    concat_ws(' ',i.first_name,i.last_name) as full_name,l.dob
    into strict r from public.lead_bundle_items i
    left join public.client_leads l on l.id=i.lead_id where i.id=p_item;
  if public.policy_repost_blocked(r.phone10,r.source_policy,r.full_name,r.dob) then return true; end if;
  if r.previous_phone is not null and r.previous_phone is distinct from r.phone10
    or r.item_policy is not null and public.repost_policy_key(r.item_policy) is distinct from public.repost_policy_key(r.source_policy) then
    if public.policy_repost_blocked(r.previous_phone,r.item_policy) then return true; end if;
  end if;
  return r.source_phone is not null and r.source_phone is distinct from r.phone10
    and r.source_phone is distinct from r.previous_phone and public.policy_repost_blocked(r.source_phone);
end $$;
revoke all on function galaxy_operations.website_lead_book_held(uuid) from public,anon,authenticated;

-- Preserve the audit, deduplication, caller scope, and the post-lock check of the
-- same grant and phone. Check one item's calling window and suppression records.
create or replace function public.my_lead_reveal_phone(p_item uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v_user uuid := auth.uid();
  v_grant uuid;
  v_phone text;
  v_at timestamptz;
  item public.lead_bundle_items%rowtype;
begin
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
      (m.flags @> '{"true_dnc":true}' or m.flags @> '{"import_review_required":true}' or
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
end $$;
