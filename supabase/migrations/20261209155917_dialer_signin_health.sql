-- Dialer switch page: "On" has to mean the person can sign in.
-- 2026-12-09: the page said Edwin's dialer was On while the password on his Home no longer signed in to ReadyMode.
-- The owner opened the page three times and there was nothing on it to press.
-- A job on the office Mac (readymode-bot/scripts/rm-login-health.py) now signs in with every switched-on login's own
-- password every 15 minutes, gives a login a new password when the old one stops working, and writes what it found
-- here. The page shows that line and has a "Test login" button that asks for one login to be tested now.
-- Additive. Safe to run more than once.
alter table galaxy_operations.dialer_access
  add column if not exists signin_ok boolean,
  add column if not exists signin_checked_at timestamptz,
  add column if not exists signin_detail text,
  add column if not exists check_requested_at timestamptz;
comment on column galaxy_operations.dialer_access.signin_ok is 'Last real sign-in test with the password on the agent''s Home: true, false, or null when it could not be tested.';
comment on column galaxy_operations.dialer_access.check_requested_at is 'Owner pressed Test login. The office job tests while this is newer than signin_checked_at.';

create or replace function public.dialer_access_board()
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $$
declare v jsonb;
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  with calls as (
    select lower(btrim(c.agent_raw)) as k, max(c.call_started_at) as last_call_at
      from public.readymode_dialer_calls c
     where c.agent_raw is not null and c.call_started_at > now() - interval '30 days' group by 1
  ), held as (
    select g.user_id, count(i.id)::int as live_leads
      from public.lead_bundle_grants g
      join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
      join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null
     where g.revoked_at is null group by g.user_id
  ), logins as (
    select d.rm_user_id as uid, d.rm_name as login, case when d.rm_group_id = '46' then 'Admin' else 'Agent' end as kind,
           coalesce(p.display_name, d.rm_name) as name, p.user_id, d.allowed, d.actual, d.actual_at, d.note, cl.last_call_at,
           d.signin_ok, d.signin_checked_at, d.signin_detail,
           coalesce(d.check_requested_at > coalesce(d.signin_checked_at, '-infinity'::timestamptz), false) as signin_testing,
           pl.login_id as signin_login, (pl.secret_id is not null) as has_password
      from galaxy_operations.dialer_access d
      left join lateral (
        select a.display_name, a.user_id from public.readymode_agent_aliases al
          join public.agents a on a.id = al.agent_id
         where al.agent_raw = lower(btrim(d.rm_name)) and al.person_type = 'agent' limit 1) p on true
      left join calls cl on cl.k = lower(btrim(d.rm_name))
      left join galaxy_operations.readymode_personal_logins pl on pl.rm_user_id = d.rm_user_id
     where not d.is_system
  ), people as (
    select * from logins
    union all
    -- people who hold leads (or whose leads are off) and have no dialer login: the leads switch still applies to them
    select null::integer, null::text, null::text,
           coalesce((select a.display_name from public.agents a where a.user_id = w.user_id
                      order by (a.canonical_agent_id is null) desc, a.created_at limit 1), 'Agent'),
           w.user_id, null::boolean, null::text, null::timestamptz, null::text, null::timestamptz,
           null::boolean, null::timestamptz, null::text, false, null::text, null::boolean
      from (select h.user_id from held h union select vp.user_id from galaxy_operations.lead_view_pauses vp) w
     where w.user_id is distinct from auth.uid()
       and not exists (select 1 from logins l where l.user_id = w.user_id)
  )
  select coalesce(jsonb_agg(to_jsonb(t) order by (t.uid is null), t.allowed desc nulls last, lower(t.name)), '[]'::jsonb) into v
  from (
    select pe.*, case when pe.user_id is null then null else galaxy_operations.lead_view_paused(pe.user_id) end as leads_paused,
           coalesce(h.live_leads, 0) as live_leads
      from people pe left join held h on h.user_id = pe.user_id
  ) t;
  return v;
end $$;
revoke all on function public.dialer_access_board() from public, anon;
grant execute on function public.dialer_access_board() to authenticated, service_role;

-- A switch in either direction wipes the last test: the page never shows "Signs in" for a login that has since moved.
create or replace function public.dialer_access_set(p_uid integer, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  update galaxy_operations.dialer_access set allowed = coalesce(p_on, false), changed_at = now(), changed_by = auth.uid(), note = null,
         off_with_leads = false, signin_ok = null, signin_checked_at = null, signin_detail = null, check_requested_at = null
   where rm_user_id = p_uid and not is_system;
  if not found then raise exception 'No dialer login %.', p_uid using errcode = '22023'; end if;
  return jsonb_build_object('uid', p_uid, 'allowed', coalesce(p_on, false));
end $$;
revoke all on function public.dialer_access_set(integer, boolean) from public, anon;
grant execute on function public.dialer_access_set(integer, boolean) to authenticated, service_role;

-- "Test login": the office job signs in with that login's own password within a minute and resets it if it fails.
create or replace function public.dialer_access_check(p_uid integer)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not galaxy_operations.can_switch_dialers() then raise exception 'Owner only.' using errcode = '42501'; end if;
  update galaxy_operations.dialer_access set check_requested_at = now() where rm_user_id = p_uid and not is_system;
  if not found then raise exception 'No dialer login %.', p_uid using errcode = '22023'; end if;
  return jsonb_build_object('uid', p_uid, 'testing', true);
end $$;
revoke all on function public.dialer_access_check(integer) from public, anon;
grant execute on function public.dialer_access_check(integer) to authenticated, service_role;
