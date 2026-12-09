-- Owner follow-ups to the money board (Sam, 2026-12-08).
--
-- 1. owner_zero_earner_calls(): licensed, active agents who have sold before and are at $0 this month,
--    most recent seller first, with a phone number and this Monday's roll call mark. It feeds the
--    Monday roll call card on the owner Home. Population and order come from
--    galaxy_owner_money_leaders(), so the call list and the "Not making money" list cannot disagree.
-- 2. galaxy_owner_agent_photos(): award photo for a handful of agents, for the top earners poster.
--
-- Additive and idempotent: two new functions, no table changes.

create or replace function public.owner_zero_earner_calls(p_limit integer default 30)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_month date := date_trunc('month', (now() at time zone 'America/Phoenix'))::date;
  v_monday date;
  v_board jsonb;
  v_rows jsonb;
  v_total integer;
begin
  if v_uid is null or not public.has_role(v_uid, 'admin'::public.app_role) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- Same Monday the roll call uses: today when today is Monday, otherwise the next one.
  v_monday := v_today + ((8 - extract(isodow from v_today)::int) % 7);
  v_board := public.galaxy_owner_money_leaders(v_month, v_today);

  with zero as (
    select (n->>'id')::uuid as agent_id, n->>'name' as name, n->>'manager_name' as manager_name,
           (n->>'days_since_deal')::int as days_since_deal, n->>'last_deal_on' as last_deal_on,
           coalesce((n->>'lifetime')::numeric, 0) as lifetime,
           coalesce((n->>'prev_gross')::numeric, 0) as prev_gross
      from jsonb_array_elements(coalesce(v_board->'not_earning', '[]'::jsonb)) n
     where n->>'last_deal_on' is not null          -- sold before; a hire with no deal yet is already on the roll call
  ), ranked as (
    select z.*, count(*) over () as total,
           row_number() over (order by z.last_deal_on desc, z.lifetime desc, z.name) as rn
      from zero z
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'agent_id', r.agent_id, 'name', r.name, 'manager_name', r.manager_name,
           'days_since_deal', r.days_since_deal, 'last_deal_on', r.last_deal_on,
           'lifetime', r.lifetime, 'prev_gross', r.prev_gross,
           'phone', c.phone, 'email', c.email,
           'mark', mk.mark, 'mark_note', mk.note, 'marked_at', mk.created_at) order by r.rn), '[]'::jsonb),
         coalesce(max(r.total), 0)
    into v_rows, v_total
    from ranked r
    left join lateral (
      select nullif(right(regexp_replace(coalesce(nullif(pr.phone, ''), nullif(ap.phone, ''), ''), '\D', '', 'g'), 10), '') as phone,
             coalesce(nullif(btrim(pr.email), ''), nullif(btrim(ap.email), '')) as email
        from public.agents a
        left join public.profiles pr on pr.id = a.profile_id
        left join public.applications ap on ap.id = a.source_application_id
       where a.id = r.agent_id
       limit 1
    ) c on true
    left join lateral (
      select m.mark, m.note, m.created_at
        from public.monday_rollcall_marks m
       where m.agent_id = r.agent_id and m.monday = v_monday
       order by m.created_at desc
       limit 1
    ) mk on true
   where r.rn <= greatest(1, least(coalesce(p_limit, 30), 100));

  return jsonb_build_object(
    'ok', true,
    'as_of', to_char(v_today, 'YYYY-MM-DD'),
    'monday', to_char(v_monday, 'YYYY-MM-DD'),
    'month_start', to_char(v_month, 'YYYY-MM-DD'),
    'total', v_total,
    'rows', v_rows);
end
$function$;

create or replace function public.galaxy_owner_agent_photos(p_ids uuid[])
returns jsonb
language sql
stable security definer
set search_path to ''
as $function$
  -- Only a photo the agent uploaded to our own storage. A generated placeholder is skipped: the poster
  -- draws initials instead, and no outside image host is ever asked for an agent.
  select case when not public.apex_is_admin() then '{}'::jsonb else coalesce((
    select jsonb_object_agg(x.id, x.photo)
      from (
        select i.id,
               (select u.url
                  from (
                    select nullif(btrim(ap.photo_url), '') as url, 1 as pref, ap.updated_at as at
                      from public.agent_award_profiles ap
                     where ap.agent_id = i.id
                        or ap.agent_id in (select t.agent_id from public.mv_agent_truth t where t.canonical_id = i.id)
                    union all
                    select nullif(btrim(pr.avatar_url), ''), 2, null::timestamptz
                      from public.agents a
                      join public.profiles pr on pr.id = a.profile_id
                     where a.id = i.id
                  ) u
                 where u.url ~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/'
                 order by u.pref, u.at desc nulls last
                 limit 1) as photo
          from unnest(coalesce(p_ids, '{}'::uuid[])) as i(id)
         limit 12
      ) x
     where x.photo is not null), '{}'::jsonb) end
$function$;

revoke all on function public.owner_zero_earner_calls(integer) from public, anon;
revoke all on function public.galaxy_owner_agent_photos(uuid[]) from public, anon;
grant execute on function public.owner_zero_earner_calls(integer) to authenticated;
grant execute on function public.galaxy_owner_agent_photos(uuid[]) to authenticated;
