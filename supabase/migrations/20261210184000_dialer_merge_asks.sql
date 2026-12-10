-- Galaxy Dialer: bring a teammate into a live call from the site (Sam, 2026-12-10: "the person they're merging ... be on
-- the website and it pops up on the screen, all of the screen, alerting them that someone's merging them in, they tap
-- that and they're merging the call automatically").
--
-- An agent on a call taps a teammate in "Bring in help". That writes one ask here. The teammate's site, on any page,
-- hears it (realtime on this table, own rows only) and covers the screen: Join or Can't now. Join tells the asking
-- agent's line, which rings the teammate's phone into the call by itself. Asks live 60 seconds.
-- The teammate sees the asking agent's name and the caller's first name and state, nothing else.

create table if not exists public.dialer_merge_asks (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references auth.users (id) on delete cascade,
  to_user uuid not null references auth.users (id) on delete cascade,
  from_name text not null,
  lead_first text,
  lead_state text,
  status text not null default 'asked' check (status in ('asked', 'joining', 'declined', 'cancelled')),
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create index if not exists dialer_merge_asks_to_user_idx on public.dialer_merge_asks (to_user, created_at desc);
create index if not exists dialer_merge_asks_from_user_idx on public.dialer_merge_asks (from_user, created_at desc);
comment on table public.dialer_merge_asks is 'MP-311 Galaxy Dialer: one row per "come into my call" ask. Written only by the galaxy_dialer_merge_* functions; read by the two people in it.';

alter table public.dialer_merge_asks enable row level security;
drop policy if exists "merge asks: the two people in it read" on public.dialer_merge_asks;
create policy "merge asks: the two people in it read" on public.dialer_merge_asks
  for select to authenticated using (to_user = auth.uid() or from_user = auth.uid());
revoke all on public.dialer_merge_asks from anon, authenticated;
grant select on public.dialer_merge_asks to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'dialer_merge_asks') then
    alter publication supabase_realtime add table public.dialer_merge_asks;
  end if;
end $$;

-- Ask a teammate (by agent id, as galaxy_dialer_helpers lists them) to come into the caller's live call.
create or replace function public.galaxy_dialer_merge_ask(p_agent uuid, p_lead_first text default null, p_lead_state text default null)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  target uuid;
  me text;
  new_id uuid;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if not ((public.is_active_agent_login() and exists (select 1 from public.dialer_agent_logins dl where dl.user_id = uid)) or public.is_owner() or public.api_is_admin_role()) then
    return jsonb_build_object('ok', false, 'reason', 'no_seat');
  end if;
  select a.user_id into target from public.agents a
  where a.id = p_agent and a.status = 'active' and a.canonical_agent_id is null and a.user_id is not null and a.user_id <> uid;
  if target is null then return jsonb_build_object('ok', false, 'reason', 'not_a_teammate'); end if;
  if (select count(*) from public.dialer_merge_asks m where m.from_user = uid and m.created_at > now() - interval '10 minutes') >= 20 then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;
  select coalesce(
           (select nullif(btrim(a.display_name), '') from public.agents a where a.user_id = uid and a.canonical_agent_id is null order by (a.status = 'active') desc limit 1),
           (select nullif(btrim(p.full_name), '') from public.profiles p where p.user_id = uid limit 1),
           'A teammate') into me;
  -- One open ask per caller: a new one replaces the last.
  update public.dialer_merge_asks set status = 'cancelled', answered_at = now() where from_user = uid and status = 'asked';
  insert into public.dialer_merge_asks (from_user, to_user, from_name, lead_first, lead_state)
  values (uid, target, me, nullif(left(btrim(coalesce(p_lead_first, '')), 40), ''), nullif(upper(left(btrim(coalesce(p_lead_state, '')), 2)), ''))
  returning id into new_id;
  return jsonb_build_object('ok', true, 'id', new_id);
end $function$;

-- The teammate's answer. Only theirs, only while the ask is open.
create or replace function public.galaxy_dialer_merge_answer(p_id uuid, p_join boolean)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  done text;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  update public.dialer_merge_asks
     set status = case when p_join then 'joining' else 'declined' end, answered_at = now()
   where id = p_id and to_user = uid and status = 'asked' and created_at > now() - interval '60 seconds'
  returning status into done;
  if done is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  return jsonb_build_object('ok', true, 'status', done);
end $function$;

-- The asker takes it back (they found help, or the call ended).
create or replace function public.galaxy_dialer_merge_cancel(p_id uuid)
returns jsonb
language plpgsql
volatile security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  n int;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  update public.dialer_merge_asks set status = 'cancelled', answered_at = now() where id = p_id and from_user = uid and status = 'asked';
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n > 0);
end $function$;

-- Where the asker's ask stands: asked, joining, declined, cancelled, or expired (open past 60 seconds).
create or replace function public.galaxy_dialer_merge_status(p_id uuid)
returns jsonb
language sql
stable security definer
set search_path to ''
as $function$
  select coalesce(
    (select jsonb_build_object('status', case when m.status = 'asked' and m.created_at <= now() - interval '60 seconds' then 'expired' else m.status end,
                               'answered_at', m.answered_at)
     from public.dialer_merge_asks m where m.id = p_id and m.from_user = auth.uid()),
    jsonb_build_object('status', 'gone'));
$function$;

-- Open asks waiting on the signed-in teammate, newest first.
create or replace function public.galaxy_my_dialer_merge_asks()
returns jsonb
language sql
stable security definer
set search_path to ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'from_name', m.from_name, 'lead_first', m.lead_first, 'lead_state', m.lead_state, 'created_at', m.created_at)
                            order by m.created_at desc), '[]'::jsonb)
  from public.dialer_merge_asks m
  where m.to_user = auth.uid() and m.status = 'asked' and m.created_at > now() - interval '60 seconds';
$function$;

revoke all on function public.galaxy_dialer_merge_ask(uuid, text, text) from public, anon;
revoke all on function public.galaxy_dialer_merge_answer(uuid, boolean) from public, anon;
revoke all on function public.galaxy_dialer_merge_cancel(uuid) from public, anon;
revoke all on function public.galaxy_dialer_merge_status(uuid) from public, anon;
revoke all on function public.galaxy_my_dialer_merge_asks() from public, anon;
grant execute on function public.galaxy_dialer_merge_ask(uuid, text, text) to authenticated;
grant execute on function public.galaxy_dialer_merge_answer(uuid, boolean) to authenticated;
grant execute on function public.galaxy_dialer_merge_cancel(uuid) to authenticated;
grant execute on function public.galaxy_dialer_merge_status(uuid) to authenticated;
grant execute on function public.galaxy_my_dialer_merge_asks() to authenticated;
