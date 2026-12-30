-- Mirrored from production schema_migrations (applied directly on 20261208, version 20261208170514).
-- The seat keeper now ends the live session of a login it has just locked, and records that as its own action.
alter table public.readymode_seat_actions drop constraint readymode_seat_actions_action_check;
alter table public.readymode_seat_actions add constraint readymode_seat_actions_action_check
  check (action = any (array['signout_inactive'::text, 'lock_banned_account'::text, 'signout_locked_account'::text]));
