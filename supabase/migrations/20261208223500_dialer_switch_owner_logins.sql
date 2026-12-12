-- Dialer and lead switches: the owner could not open his own switch board.
-- dialer_access_board() and dialer_access_set() asked public.is_sam(), which names one login. The owner works
-- from his second owner login, so every load answered "Owner only." (11 times on 2026-12-08) and no dialer
-- switch could be flipped from the site. Both owner logins now pass, each only with the admin role and a
-- live session: the same test can_edit_award_poster() uses. Managers and agents are still refused.
-- public.is_sam() and every private surface (DMs, camera, Money Inbox) are untouched.
-- Safe to run more than once.
create or replace function galaxy_operations.can_switch_dialers()
returns boolean
language sql
stable security definer
set search_path to ''
as $$
  select coalesce(auth.uid() in (
    '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid,
    '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
  ), false) and public.is_owner() and exists (
    select 1 from auth.sessions s
    where s.user_id = auth.uid() and s.id::text = auth.jwt()->>'session_id'
  );
$$;
revoke all on function galaxy_operations.can_switch_dialers() from public, anon, authenticated;

do $$
declare
  f regprocedure;
  d text;
begin
  foreach f in array array[
    'public.dialer_access_board()'::regprocedure,
    'public.dialer_access_set(integer, boolean)'::regprocedure
  ] loop
    d := pg_get_functiondef(f);
    if position('if not public.is_sam() then' in d) > 0 then
      execute replace(d, 'if not public.is_sam() then', 'if not galaxy_operations.can_switch_dialers() then');
    elsif position('if not galaxy_operations.can_switch_dialers() then' in d) = 0 then
      raise exception 'owner gate not found in %', f;
    end if;
  end loop;
end $$;
