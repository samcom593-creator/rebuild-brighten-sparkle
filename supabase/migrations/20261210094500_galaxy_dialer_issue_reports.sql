-- "Still stuck? Tell the office" on the dialer's Fix my dialer panel (Sam, 2026-12-10: "allow them to adjust and fix their dialer").
-- The Mac's floor-snapshot.py posts each new row to the floor channel and stamps posted_at.
create table if not exists public.dialer_issue_reports (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  dialer_user text,
  agent_name text,
  body text not null,
  created_at timestamptz not null default now(),
  posted_at timestamptz
);
alter table public.dialer_issue_reports enable row level security;
revoke all on table public.dialer_issue_reports from public, anon, authenticated;

create or replace function public.galaxy_dialer_report_issue(p_text text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  uid uuid := auth.uid();
  v_text text := left(btrim(coalesce(p_text, '')), 400);
  v_login text;
  v_name text;
  v_recent int;
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if v_text = '' then raise exception 'say what you see' using errcode = '22023'; end if;
  select count(*) into v_recent from public.dialer_issue_reports r where r.user_id = uid and r.created_at > now() - interval '10 minutes';
  if v_recent >= 5 then raise exception 'that is plenty for now; the office has it' using errcode = '22023'; end if;
  select l.dialer_user into v_login from public.dialer_agent_logins l where l.user_id = uid;
  select coalesce(nullif(btrim(a.display_name), ''), p.full_name) into v_name
    from public.agents a left join public.profiles p on p.id = a.profile_id where a.user_id = uid order by a.created_at limit 1;
  insert into public.dialer_issue_reports (user_id, dialer_user, agent_name, body) values (uid, v_login, v_name, v_text);
  return jsonb_build_object('ok', true);
end $function$;
revoke all on function public.galaxy_dialer_report_issue(text) from public, anon;
grant execute on function public.galaxy_dialer_report_issue(text) to authenticated;
