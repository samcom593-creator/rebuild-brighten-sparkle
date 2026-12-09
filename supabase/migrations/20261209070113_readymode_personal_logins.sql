-- One ReadyMode login per person, password shown only while their dialer switch is on (Sam, 2026-12-08).
--
-- Sam: "give each person their own ReadyMode login, it should just be their name ... no one should even be able to
-- log in unless they have that turned on ... it should just decrypt their password if it's turned on ... some guys
-- log in and other guys who are supposed to log in can't, because someone else is using their seat."
-- The Call Floor bot heard Vincent Edwards on the 'meja' login, Jack Seery (unlicensed) on 'zach' and Edwin on 'Leslie'.
-- ReadyMode allows one session per login, so a borrowed login locks its owner out.
--
-- The ReadyMode bot (business-ops/readymode-bot/scripts/rm-personal-logins.mjs) sets each person's Login ID to their
-- name and a password it generates, and stores the password here in Supabase Vault. An agent reads their own login
-- with my_readymode_login(): the password is decrypted only while galaxy_operations.dialer_access says the login is
-- switched on AND ReadyMode actually has it on. Switched off, the login is parked (rm-access.mjs) and the password is
-- replaced at the next switch-on, so a password someone shared stops working.

create table if not exists galaxy_operations.readymode_personal_logins (
  rm_user_id integer primary key,
  agent_id uuid not null references public.agents(id),
  login_id text not null,
  secret_id uuid,
  rotated_at timestamptz,
  rotation_reason text,
  created_at timestamptz not null default now()
);
create unique index if not exists readymode_personal_logins_agent on galaxy_operations.readymode_personal_logins (agent_id);
alter table galaxy_operations.readymode_personal_logins enable row level security;
revoke all on galaxy_operations.readymode_personal_logins from public, anon, authenticated;

create or replace function public.my_readymode_login()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare r record;
begin
  if auth.uid() is null or public.fn_user_login_blocked(auth.uid()) or public.fn_user_is_suspended(auth.uid()) then
    return jsonb_build_object('status', 'none');
  end if;
  select l.login_id, l.rotated_at, l.secret_id, d.allowed, d.actual into r
  from public.agents a
  join galaxy_operations.readymode_personal_logins l on l.agent_id = a.id
  join galaxy_operations.dialer_access d on d.rm_user_id = l.rm_user_id
  where a.user_id = auth.uid()
  order by l.rotated_at desc nulls last
  limit 1;
  if not found then
    return jsonb_build_object('status', 'none');
  end if;
  if not (r.allowed is true and r.actual = 'on') or r.secret_id is null then
    return jsonb_build_object('status', 'off', 'login', r.login_id);
  end if;
  return jsonb_build_object(
    'status', 'on',
    'login', r.login_id,
    'password', (select s.decrypted_secret from vault.decrypted_secrets s where s.id = r.secret_id),
    'url', 'https://apexfinancial.readymode.com/',
    'changed_at', r.rotated_at);
end
$function$;

revoke all on function public.my_readymode_login() from public, anon;
grant execute on function public.my_readymode_login() to authenticated;
