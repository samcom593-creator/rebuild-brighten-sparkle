-- A hire link that lands on a person already on file reuses their agent record (consume-invite-token sets
-- status = 'active') but never cleared is_deactivated, so someone deactivated months ago and hired again was created,
-- signed in and bounced on every page. Measured 2026-12-08: Andres Sanabria Velasquez, hired by the owner's licensed
-- link on 12-07, signed in repeatedly on 12-08 while still flagged deactivated.
-- A completed hire now makes the record active, the same three columns set_agent_active(true) writes.
-- A removal is never undone by a link: a banned login or an open access suspension keeps the record as it is.
-- Idempotent: already applied to production by hand, unrecorded.
create or replace function galaxy_operations.reactivate_on_hire()
returns trigger language plpgsql security definer set search_path to '' as $fn$
declare v_user uuid;
begin
  if new.kind = 'hire' and new.used_by_agent_id is not null
     and (tg_op = 'INSERT' or old.used_by_agent_id is distinct from new.used_by_agent_id) then
    select a.user_id into v_user from public.agents a where a.id = new.used_by_agent_id;
    if exists (select 1 from auth.users u where u.id = v_user and u.banned_until is not null and u.banned_until > now())
       or exists (select 1 from public.agent_access_suspensions s where s.user_id = v_user and s.lifted_at is null) then
      return new;
    end if;
    update public.agents a
       set is_deactivated = false, is_inactive = false, status = 'active', updated_at = now()
     where a.id = new.used_by_agent_id and (a.is_deactivated or a.is_inactive);
  end if;
  return new;
end $fn$;
revoke all on function galaxy_operations.reactivate_on_hire() from public, anon, authenticated;
drop trigger if exists reactivate_on_hire on public.invite_tokens;
create trigger reactivate_on_hire after insert or update of used_by_agent_id on public.invite_tokens
  for each row execute function galaxy_operations.reactivate_on_hire();
