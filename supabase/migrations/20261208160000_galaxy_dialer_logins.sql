-- MP-311 Galaxy Dialer pilot. Who may open the dialer inside the portal, and with which dialer login.
-- Rows are added by the owner's tooling (service role) one pilot agent at a time. No row = no dialer.
-- The browser never reads this table: RLS is on with no policies, and the function below returns the caller's OWN row only.
create table if not exists public.dialer_agent_logins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  dialer_user text not null,
  dialer_pass text not null,
  campaigns text[] not null default '{}',
  active boolean not null default true,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.dialer_agent_logins enable row level security;
revoke all on table public.dialer_agent_logins from public, anon, authenticated;
comment on table public.dialer_agent_logins is 'MP-311 Galaxy Dialer pilot: portal user -> dialer login. Service role only; read through galaxy_my_dialer_session().';

create or replace function public.galaxy_my_dialer_session()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  r public.dialer_agent_logins%rowtype;
begin
  if uid is null then raise exception 'sign in required' using errcode='42501'; end if;
  select l.* into r from public.dialer_agent_logins l where l.user_id = uid and l.active;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_on_pilot'); end if;
  return jsonb_build_object('ok', true, 'login', r.dialer_user, 'pass', r.dialer_pass, 'campaigns', to_jsonb(r.campaigns));
end $function$;
revoke all on function public.galaxy_my_dialer_session() from public, anon;
grant execute on function public.galaxy_my_dialer_session() to authenticated;
