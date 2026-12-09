-- Who on the roster did anything in the last 60 days.
--
-- Owner, 2026-12-09: "it still shows 100+ agents on my hierarchy… There's no point of even showing
-- them as active if they haven't done [anything] in the last 2 months."
--
-- Measured that day: 177 people on the roster. 70 signed in or sold in the last 60 days, 39 were added
-- in the last 60 days and never started, 68 did nothing at all. The team page showed all 177 as one list.
--
-- This function answers one question per person the caller is allowed to see on the roster:
--   active  a posted sale, a sign-in, or a session still in use, in the last 60 days
--   new     added in the last 60 days and none of the above yet
--   quiet   everything else
-- Nobody is deactivated, removed or changed. The page decides what to show; the default is "active".
--
-- A session counts because sign-in alone misses people: a phone stays signed in for weeks, so
-- auth.users.last_sign_in_at goes stale while the person uses the site every day.
--
-- Same reader rules as crm_agent_roster(): crm_can_read_roster() + crm_can_read_agent_scope(id), and the
-- same people (not inactive, not deactivated, not roster-excluded).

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
         greatest(d.last_deal::timestamptz, se.last_session, au.last_sign_in_at) as last_active_at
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
       case when s.last_active_at > now() - interval '60 days' then 'active'
            when s.created_at > now() - interval '60 days' then 'new'
            else 'quiet' end
from seen s;
$function$;

comment on function public.crm_agent_activity() is
  'Per roster person: last sale, sign-in or session, and active / new / quiet over 60 days. Read-only; same reader rules as crm_agent_roster().';

revoke all on function public.crm_agent_activity() from public, anon;
grant execute on function public.crm_agent_activity() to authenticated;
