-- Dialer on/off per ReadyMode login, decided by the owner (Sam, 2026-12-08: "I can tell you who's down to not
-- allow login, who's down to allow login. Obviously, the same thing for leads."). One row per ReadyMode login says
-- whether it may sign in. The Studio's ReadyMode bot reads this table and locks or restores the login to match
-- (readymode-bot/scripts/rm-access.mjs); ReadyMode can only be driven from that signed-in browser, so the site
-- records the decision and the bot carries it out within a minute or two. A login nobody switched on stays off.
-- The bot fills the table as it meets logins (one it has never seen is recorded off); nothing is seeded here.
-- Idempotent: already applied to production by hand, unrecorded.
create table if not exists galaxy_operations.dialer_access (
  rm_user_id integer primary key,
  rm_name text not null,
  rm_group_id text not null default '48',
  is_system boolean not null default false,
  allowed boolean not null default false,
  actual text not null default 'unknown' check (actual in ('on', 'off', 'unknown')),
  actual_at timestamptz,
  saved jsonb,
  note text,
  changed_at timestamptz not null default now(),
  changed_by uuid,
  first_seen_at timestamptz not null default now()
);
alter table galaxy_operations.dialer_access enable row level security;
revoke all on galaxy_operations.dialer_access from public, anon, authenticated;
create table if not exists galaxy_operations.dialer_access_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  rm_user_id integer, rm_name text, action text not null, ok boolean, detail text
);
alter table galaxy_operations.dialer_access_log enable row level security;
revoke all on galaxy_operations.dialer_access_log from public, anon, authenticated;

create or replace function public.dialer_access_board()
returns jsonb language plpgsql stable security definer set search_path to '' as $fn$
declare v jsonb;
begin
  if not public.is_sam() then raise exception 'Owner only.' using errcode = '42501'; end if;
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
           coalesce(p.display_name, d.rm_name) as name, p.user_id, d.allowed, d.actual, d.actual_at, d.note, cl.last_call_at
      from galaxy_operations.dialer_access d
      left join lateral (
        select a.display_name, a.user_id from public.readymode_agent_aliases al
          join public.agents a on a.id = al.agent_id
         where al.agent_raw = lower(btrim(d.rm_name)) and al.person_type = 'agent' limit 1) p on true
      left join calls cl on cl.k = lower(btrim(d.rm_name))
     where not d.is_system
  ), people as (
    select * from logins
    union all
    -- people who hold leads (or whose leads are off) and have no dialer login: the leads switch still applies to them
    select null::integer, null::text, null::text,
           coalesce((select a.display_name from public.agents a where a.user_id = w.user_id
                      order by (a.canonical_agent_id is null) desc, a.created_at limit 1), 'Agent'),
           w.user_id, null::boolean, null::text, null::timestamptz, null::text, null::timestamptz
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
end $fn$;
revoke all on function public.dialer_access_board() from public, anon;
grant execute on function public.dialer_access_board() to authenticated, service_role;

create or replace function public.dialer_access_set(p_uid integer, p_on boolean)
returns jsonb language plpgsql security definer set search_path to '' as $fn$
begin
  if not public.is_sam() then raise exception 'Owner only.' using errcode = '42501'; end if;
  update galaxy_operations.dialer_access set allowed = coalesce(p_on, false), changed_at = now(), changed_by = auth.uid(), note = null
   where rm_user_id = p_uid and not is_system;
  if not found then raise exception 'No dialer login %.', p_uid using errcode = '22023'; end if;
  return jsonb_build_object('uid', p_uid, 'allowed', coalesce(p_on, false));
end $fn$;
revoke all on function public.dialer_access_set(integer, boolean) from public, anon;
grant execute on function public.dialer_access_set(integer, boolean) to authenticated, service_role;

-- A login the owner switched on is not locked again for having no licence. Terminated, deactivated, banned and
-- suspended people are still locked whatever the switch says.
do $do$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'fn_readymode_accounts_to_lock';
  if d is not null and position('dialer_access' in d) = 0 and position('as unlicensed' in d) > 0 then
    d := replace(d, 'and not (a.id::text = any (cfg.allow_ids)) as unlicensed',
      E'and not (a.id::text = any (cfg.allow_ids))\n             and not exists (select 1 from galaxy_operations.dialer_access da where da.rm_user_id = acc.uid and da.allowed) as unlicensed');
    if position('dialer_access' in d) > 0 then execute d; else raise notice 'fn_readymode_accounts_to_lock: anchor not found'; end if;
  end if;
end $do$;
