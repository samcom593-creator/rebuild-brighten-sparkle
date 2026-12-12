-- Galaxy Dialer: "Call these first" on the call screen.
--
-- 1. Agents' own call-backs. The dialer never rings an agent-only call-back by itself, and Galaxy's call screen had no
--    list of them, so every "Call back" an agent saved since the move to Galaxy sat on the dialer unworked (12-11: three
--    overdue, the oldest a day old). The Mac copies each signed-in agent's due call-backs here.
-- 2. Warm leads for the closers (Sam, 2026-12-11: "those leads that have more and more client data should be fed to
--    agents with higher closing rates"). The Mac picks people somebody already had a real conversation with (never sold,
--    never "do not call"), pushback on price/bank/SSN first, and hands a few at a time to the signed-in agents with the
--    most deals in the last 30 days.
-- The agent taps Call: the call screen dials the number like the dial pad does, and the lead card shows the profile.
-- Rows are written only by the Mac (service role). An agent reads and closes only their own login's rows.

create table if not exists public.dialer_call_first (
  id bigserial primary key,
  dialer_user text not null,
  kind text not null check (kind in ('callback', 'warm')),
  lead_id text not null,
  phone10 text not null check (phone10 ~ '^[0-9]{10}$'),
  first_name text,
  state text,
  reason text,
  due_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  done_at timestamptz,
  done_how text check (done_how is null or done_how in ('dialed', 'gone', 'expired'))
);
create unique index if not exists dialer_call_first_open_uq on public.dialer_call_first (kind, lead_id, dialer_user) where done_at is null;
create index if not exists dialer_call_first_user_open on public.dialer_call_first (dialer_user, due_at) where done_at is null;
alter table public.dialer_call_first enable row level security;
revoke all on table public.dialer_call_first from anon, authenticated;

-- The caller's own due rows: their call-backs first (they promised a time), then warm leads. At most 8.
create or replace function public.galaxy_my_call_first()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', q.id::text, 'kind', q.kind, 'phone10', q.phone10, 'first_name', q.first_name, 'state', q.state,
    'reason', q.reason, 'due_at', q.due_at
  ) order by q.kind = 'warm', q.due_at), '[]'::jsonb)
  from (
    select f.*
    from public.dialer_call_first f
    where f.done_at is null
      and f.due_at <= now()
      and f.dialer_user = (select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active limit 1)
    order by f.kind = 'warm', f.due_at
    limit 8
  ) q
$$;
revoke all on function public.galaxy_my_call_first() from public, anon;
grant execute on function public.galaxy_my_call_first() to authenticated;

-- The agent tapped Call on one of their own rows.
create or replace function public.galaxy_call_first_done(p_id bigint)
returns boolean
language sql
volatile
security definer
set search_path to ''
as $$
  with done as (
    update public.dialer_call_first f
    set done_at = now(), done_how = 'dialed'
    where f.id = p_id
      and f.done_at is null
      and f.dialer_user = (select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active limit 1)
    returning 1
  )
  select exists (select 1 from done)
$$;
revoke all on function public.galaxy_call_first_done(bigint) from public, anon;
grant execute on function public.galaxy_call_first_done(bigint) to authenticated;
