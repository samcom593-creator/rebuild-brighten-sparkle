-- Idempotency for a result whose response may have been lost. No client data
-- or notes in the receipt. Keep the existing outcome, audit and schedule RPCs.
create table if not exists galaxy_operations.lead_result_receipts (
  actor uuid not null,
  revision uuid not null,
  item_id uuid not null references public.lead_bundle_items(id) on delete cascade,
  primary key (actor, revision)
);
alter table galaxy_operations.lead_result_receipts enable row level security;
revoke all on galaxy_operations.lead_result_receipts from public, anon, authenticated;

create or replace function public.my_lead_result(
  p_actor uuid, p_revision uuid, p_item uuid, p_given_at timestamptz, p_previous timestamptz,
  p_status text, p_note text, p_recording_path text, p_callback_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  prior timestamptz;
  result jsonb;
begin
  if p_actor is null or auth.uid() is distinct from p_actor or p_actor::text like '75b17131-%'
    or public.fn_user_login_blocked(p_actor) or public.fn_user_is_suspended(p_actor)
    or galaxy_operations.lead_view_paused(p_actor) then
    raise exception 'Lead unavailable' using errcode='42501';
  end if;
  select i.status_at into prior from public.lead_bundle_items i
    join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
    join public.lead_bundle_grants g on g.bundle_id=i.bundle_id and g.user_id=p_actor
      and g.granted_at=p_given_at and g.revoked_at is null
    where i.id=p_item and i.removed_at is null
    for update of i for share of g,b;
  if not found then raise exception 'Assignment changed' using errcode='42501'; end if;
  insert into galaxy_operations.lead_result_receipts(actor,revision,item_id)
    values(p_actor,p_revision,p_item) on conflict do nothing;
  if not found then
    if exists (select from galaxy_operations.lead_result_receipts
      where actor=p_actor and revision=p_revision and item_id=p_item) then
      return jsonb_build_object('ok',true);
    end if;
    raise exception 'Invalid receipt' using errcode='22023';
  end if;
  if prior is distinct from p_previous then
    raise exception 'Check the newer result first' using errcode='P0001';
  end if;
  if p_status in ('callback','appointment') then
    result := public.my_lead_schedule_outcome(p_item,p_status,p_callback_at,p_note,p_recording_path);
  else
    result := public.lead_bundle_item_log(p_item,p_status,p_note,p_recording_path);
  end if;
  if result->>'ok' is distinct from 'true' then raise exception 'Save unconfirmed'; end if;
  return result;
end $$;
revoke all on function public.my_lead_result(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.my_lead_result(uuid,uuid,uuid,timestamptz,timestamptz,text,text,text,timestamptz) to authenticated;

-- A single visible window, exact holder, current phone and reveal. Never fetch
-- routing or account digits, health notes or the full application for a list.
create or replace function public.my_lead_card_notes(p_items uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(i.id,jsonb_strip_nulls(jsonb_build_object(
    'email_on_file',nullif(btrim(coalesce(i.email,c.email)),'') is not null,
    'pitch_price',c.pitch_price,'pitch_carrier',public.mask_lead_phone_text(c.pitch_carrier),
    'monthly_budget',c.monthly_budget,'beneficiary',public.mask_lead_phone_text(
      nullif(concat_ws(' ',c.beneficiary_first_name,c.beneficiary_last_name),'')),
    'bank_on_file',a.account_last is not null or c.bank_name is not null,
    'account_last',right(a.account_last,4),
    'communication_notes',public.mask_lead_phone_text(left(c.communication_notes,300))
  ))),'{}'::jsonb)
  from (select distinct id from unnest(p_items[1:25]) id) requested
  join public.lead_bundle_items i on i.id=requested.id
  join public.lead_bundles b on b.id=i.bundle_id and b.archived_at is null
  join public.lead_bundle_grants g on g.bundle_id=b.id and g.user_id=(select auth.uid()) and g.revoked_at is null
  join galaxy_operations.lead_application_private a on a.item_id=i.id and a.grant_id=g.id
  join public.agentlink_clients c on c.id=a.client_id and c.agent_id=(select public.get_agent_id(auth.uid()))
  where (select auth.uid() is not null and auth.uid()::text not like '75b17131-%'
    and not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid())
    and not galaxy_operations.lead_view_paused(auth.uid()))
    and i.removed_at is null
    and not exists (select from public.agent_access_suspensions u where u.user_id=g.user_id and u.lifted_at is null)
    and case when (select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.my_leads_book_snapshot s)
      then not exists (select from galaxy_operations.my_leads_blocked_items held where held.item_id=i.id)
      else i.id not in (select item_id from public.policy_repost_blocked_items) end
    and exists (select from public.lead_phone_reveals r where r.item_id=i.id
      and r.phone10=i.phone10 and r.grant_id=g.id and r.actor=(select auth.uid()))
$$;
revoke all on function public.my_lead_card_notes(uuid[]) from public,anon,authenticated;
grant execute on function public.my_lead_card_notes(uuid[]) to authenticated;
