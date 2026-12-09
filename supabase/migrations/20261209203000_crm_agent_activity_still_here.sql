-- Team map still showed people who are not really here (owner, 2026-12-09, second ask the same day:
-- "make sure team map has now been adjusted to not show all those agents that aren't really there anymore").
--
-- Measured that day: 72 of 180 were "active" under the 60-day rule, but only 21 had a sale in 60 days;
-- 51 counted only because they had signed in at some point in two months.
-- New rule: active = a posted sale in the last 60 days, OR seen on the site (sign-in or live session) in
-- the last 14 days. That day: 54 active. Sign-in alone older than 14 days no longer counts.
-- Display only, same as before: nobody is deactivated or removed.

create or replace function public.crm_agent_activity()
returns table (agent_id uuid, last_active_at timestamptz, activity_state text)
language sql
stable
security definer
set search_path to 'public'
as $function$
with ses as (
  select s.user_id,
         max(greatest(s.created_at, s.refreshed_at at time zone 'UTC', s.updated_at)) as last_session
  from auth.sessions s
  group by 1
),
deal as (
  select b.agent_id, max(b.posted_date) as last_deal
  from public.mat_production_unified b
  where b.agent_id is not null and b.posted_date is not null
  group by 1
),
seen as (
  select a.id, a.created_at,
         -- greatest() skips nulls, so one signal is enough and none at all stays null.
         greatest(d.last_deal::timestamptz, se.last_session, au.last_sign_in_at) as last_active_at,
         d.last_deal,
         greatest(se.last_session, au.last_sign_in_at) as last_seen
  from public.agents a
  left join deal d on d.agent_id = a.id
  left join ses se on se.user_id = a.user_id
  left join auth.users au on au.id = a.user_id
  where public.crm_can_read_roster()
    and public.crm_can_read_agent_scope(a.id)
    and coalesce(a.is_inactive, false) = false
    and coalesce(a.is_deactivated, false) = false
    and not public.fn_agent_is_roster_excluded(a.id)
)
select s.id,
       s.last_active_at,
       case when s.last_deal > (now() at time zone 'America/Phoenix')::date - 60 then 'active'
            when s.last_seen > now() - interval '14 days' then 'active'
            when s.created_at > now() - interval '60 days' then 'new'
            else 'quiet' end
from seen s;
$function$;

comment on function public.crm_agent_activity() is
  'Per roster person: last sale, sign-in or session, active = a sale in 60 days or seen on the site in 14 days. Read-only; same reader rules as crm_agent_roster().';

revoke all on function public.crm_agent_activity() from public, anon;
grant execute on function public.crm_agent_activity() to authenticated;
