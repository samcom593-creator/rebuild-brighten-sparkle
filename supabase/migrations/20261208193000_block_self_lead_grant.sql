-- Nobody hands leads to themselves except the owner (Sam, 2026-12-08, after a manager assigned herself 200
-- marketing leads from Lead Manager). Every hand-out path (lead_pool_assign, lead_bundle_assign, lead_bundle_grant,
-- lead_bundle_handoff, lead_move_unworked) writes lead_bundle_grants, so the rule lives on that table and covers
-- any path added later. Scheduled jobs run with no signed-in user and are not affected. Idempotent.
create or replace function galaxy_operations.block_self_lead_grant()
returns trigger language plpgsql security definer set search_path to '' as $fn$
begin
  if auth.uid() is not null and new.user_id = auth.uid() and new.revoked_at is null and not public.is_sam()
     and (tg_op = 'INSERT' or old.user_id is distinct from new.user_id or old.revoked_at is not null) then
    raise exception 'You cannot hand leads to yourself. Ask Sam to drop them to you.' using errcode = '42501';
  end if;
  return new;
end $fn$;
revoke all on function galaxy_operations.block_self_lead_grant() from public, anon, authenticated;
drop trigger if exists block_self_lead_grant on public.lead_bundle_grants;
create trigger block_self_lead_grant before insert or update of user_id, revoked_at on public.lead_bundle_grants
  for each row execute function galaxy_operations.block_self_lead_grant();
