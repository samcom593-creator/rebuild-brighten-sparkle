-- Galaxy Dialer: type a number to dial, and call back someone from your own recent calls
-- (Sam, 2026-12-10: "add a way for them to dial a number back and or type in a number to dial").
--
-- galaxy_my_dialer_recent_calls(): the signed-in agent's OWN calls from the last 7 days, one row per number, at most
--   20: the ones who asked for a call back first, then newest first. Numbers marked do-not-call anywhere we hold that fact are left out, so they cannot be
--   redialed from here. This is the agent's own call log (Sam, 12-10: "he needs a call log history ... a redial
--   history"), so each row carries the outcome the agent saved and the talk time. The lead card rule (no counts or
--   results from other agents' calls) is unchanged.
-- galaxy_my_dialer_dial_check(p_phone): before a typed number is dialed, says whether it is on a do-not-call record.
--   The dialer checks its own do-not-call lists and the calling hours as well (campaign manual_dial_filter
--   DNC_AND_CAMPDNC, manual_dial_call_time_check ENABLED); this adds the portal's records it does not hold.

create or replace function public.galaxy_my_dialer_recent_calls()
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with me as (
    select l.dialer_user from public.dialer_agent_logins l
    where l.user_id = (select auth.uid()) and l.active
    limit 1
  ),
  calls as (
    select right(regexp_replace(coalesce(g.phone, ''), '\D', '', 'g'), 10) as phone10,
           g.first_name, g.last_name, g.state, g.lead_id, g.status, g.talk_seconds, g.created_at
    from public.dialer_call_log g, me
    where g.dialer_user = me.dialer_user
      and g.created_at > now() - interval '7 days'
  ),
  latest as (
    select distinct on (c.phone10) c.*
    from calls c
    where length(c.phone10) = 10
    order by c.phone10, c.created_at desc
  ),
  allowed as (
    select x.* from latest x
    where not exists (select 1 from public.lead_contact_dnc d where d.phone10 = x.phone10)
      and not exists (select 1 from calls c where c.phone10 = x.phone10 and c.status = 'DNC')
      and not exists (select 1 from public.readymode_dialer_calls r where r.lead_phone10 = x.phone10 and r.disposition ilike 'do not call%')
    order by (x.status = 'CALLBK') desc, x.created_at desc
    limit 20
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'phone10', a.phone10,
           'first_name', a.first_name,
           'last_name', a.last_name,
           'state', a.state,
           'lead_id', a.lead_id,
           'at', a.created_at,
           'callback', a.status = 'CALLBK',
           'status', a.status,
           'talk_seconds', a.talk_seconds)
         order by (a.status = 'CALLBK') desc, a.created_at desc), '[]'::jsonb)
  from allowed a
$function$;
revoke all on function public.galaxy_my_dialer_recent_calls() from public, anon;
grant execute on function public.galaxy_my_dialer_recent_calls() to authenticated;

create or replace function public.galaxy_my_dialer_dial_check(p_phone text)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with n as (select right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10) as phone10),
  seat as (
    select 1 from public.dialer_agent_logins l where l.user_id = (select auth.uid()) and l.active limit 1
  )
  select case
    when not exists (select 1 from seat) then jsonb_build_object('ok', false, 'reason', 'no_seat')
    when (select length(phone10) from n) <> 10 or (select phone10 from n) !~ '^[2-9][0-9]{2}[2-9][0-9]{6}$'
      then jsonb_build_object('ok', false, 'reason', 'not_a_number')
    when exists (select 1 from public.lead_contact_dnc d, n where d.phone10 = n.phone10)
      or exists (select 1 from public.dialer_call_log g, n where g.status = 'DNC' and right(regexp_replace(coalesce(g.phone, ''), '\D', '', 'g'), 10) = n.phone10)
      or exists (select 1 from public.readymode_dialer_calls r, n where r.lead_phone10 = n.phone10 and r.disposition ilike 'do not call%')
      then jsonb_build_object('ok', false, 'reason', 'do_not_call')
    else jsonb_build_object('ok', true)
  end
$function$;
revoke all on function public.galaxy_my_dialer_dial_check(text) from public, anon;
grant execute on function public.galaxy_my_dialer_dial_check(text) to authenticated;
