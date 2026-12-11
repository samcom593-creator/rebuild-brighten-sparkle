-- Shared-login check (Sam 2026-12-08): flag any account that signed in from two or more states within a window,
-- the clearest sign one login is being passed around. Reads the sign-in records the sign-in code check keeps
-- (login_session_verifications, login_challenges); returns nothing until those exist. A code asked for and never
-- entered counts too: someone had the password somewhere else. Rows whose state could not be looked up
-- ("net:...") are left out. Service role only; ~/business-ops/scripts/galaxy-shared-login-alert.sh pushes the result daily.

create or replace function galaxy_operations.shared_login_suspects(p_hours integer default 24)
returns table (user_id uuid, name text, places text[], signins integer, codes_not_entered integer)
language plpgsql
stable
security definer
set search_path to ''
as $$
begin
  if to_regclass('galaxy_operations.login_session_verifications') is null
     or to_regclass('galaxy_operations.login_challenges') is null then
    return;
  end if;
  return query
  with ev as (
    select v.user_id as uid, v.location as k, 'signin' as src, true as entered
      from galaxy_operations.login_session_verifications v
     where v.verified_at > now() - make_interval(hours => greatest(p_hours, 1))
       and v.location is not null and v.location not like 'net:%'
    union all
    select c.user_id, c.location, 'code', c.consumed_at is not null
      from galaxy_operations.login_challenges c
     where c.created_at > now() - make_interval(hours => greatest(p_hours, 1))
       and c.location not like 'net:%'
  )
  select e.uid,
         coalesce((select a.display_name from public.agents a where a.user_id = e.uid
                    order by (a.canonical_agent_id is null) desc, a.created_at limit 1),
                  (select u.raw_user_meta_data ->> 'full_name' from auth.users u where u.id = e.uid), 'Unknown'),
         array_agg(distinct regexp_replace(e.k, '^US-', '') order by regexp_replace(e.k, '^US-', '')),
         (count(*) filter (where e.src = 'signin'))::integer,
         (count(*) filter (where e.src = 'code' and not e.entered))::integer
    from ev e
   group by e.uid
  having count(distinct e.k) >= 2;
end $$;
revoke execute on function galaxy_operations.shared_login_suspects(integer) from public, anon, authenticated;
