-- Dialer sweep 2026-12-10 (Sam: "still a lot of bugs").
-- 1. "Back to licence" really goes back to the licence states (campaigns rebuilt, not left on the owner's last pick).
-- 2. An agent whose seat is switched off mid-call still reads their own call state, so Hang up stays on screen.
-- 3. Teammate phone numbers (Bring in) only reach people who hold a dialer seat, the owner, or admins.

CREATE OR REPLACE FUNCTION public.galaxy_owner_dialer_seat_states(p_user_id uuid, p_states text[], p_types text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_states text[];
  v_types text[];
  v_camps text[];
  v_bad text;
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  select array_agg(distinct upper(btrim(s)) order by upper(btrim(s))) into v_states
    from unnest(coalesce(p_states, '{}'::text[])) s where btrim(s) <> '';
  select array_agg(distinct upper(btrim(t)) order by upper(btrim(t))) into v_types
    from unnest(coalesce(p_types, '{}'::text[])) t where btrim(t) <> '';
  if v_states is null then
    -- "Back to licence" (sweep 12-10): clearing the owner's pick used to leave campaigns on that pick, and the floor and
    -- pool-seats.py both fall back to campaigns, so the seat kept dialing the same states. Rebuild from the licence.
    select array_agg(distinct upper(btrim(s)) order by upper(btrim(s))) into v_states
      from public.agents ag, unnest(coalesce(ag.license_states, '{}'::text[])) s
     where ag.id = (select a2.id from public.agents a2 where a2.user_id = p_user_id order by a2.created_at limit 1)
       and upper(btrim(s)) ~ '^[A-Z]{2}$';
    if v_states is null then raise exception 'no licence states on file for this agent: pick their states instead' using errcode = '22023'; end if;
    with all_c as (
      select c->>'id' as id from public.dialer_floor_snapshot f, jsonb_array_elements(coalesce(f.data->'campaigns', '[]'::jsonb)) c
       where f.id = 1 and c->>'id' ~ '^GX[A-Z]{2}([A-Z]{3})?$' and substr(c->>'id', 3, 2) = any (v_states)
    ), typed_states as (select distinct substr(id, 3, 2) as st from all_c where length(id) = 7)
    select array_agg(id order by id) into v_camps
      from all_c where length(id) = 7 or (length(id) = 4 and substr(id, 3, 2) not in (select st from typed_states));
    update public.dialer_agent_logins l
       set states_by_owner = null, types_by_owner = null,
           campaigns = coalesce(v_camps, '{}'::text[]) || (case when 'GXTEST' = any (l.campaigns) then '{GXTEST}'::text[] else '{}'::text[] end),
           updated_at = now()
     where l.user_id = p_user_id;
    return public.galaxy_owner_dialer_floor();
  end if;
  select s into v_bad from unnest(v_states) s where s !~ '^[A-Z]{2}$' limit 1;
  if v_bad is not null then raise exception 'not a state: %', v_bad using errcode = '22023'; end if;
  select t into v_bad from unnest(coalesce(v_types, '{}'::text[])) t where not public.galaxy_dialer_option_ok(t) limit 1;
  if v_bad is not null then raise exception 'not a lead option: %', v_bad using errcode = '22023'; end if;
  select s into v_bad from unnest(v_states) s
   where not exists (select 1 from public.dialer_floor_snapshot f, jsonb_array_elements(coalesce(f.data->'campaigns', '[]'::jsonb)) c
                      where f.id = 1 and c->>'id' ~ ('^GX' || s || '([A-Z]{3})?$'))
   limit 1;
  if v_bad is not null then raise exception 'no dialer campaign for state %', v_bad using errcode = '22023'; end if;
  with all_c as (
    select c->>'id' as id from public.dialer_floor_snapshot f, jsonb_array_elements(coalesce(f.data->'campaigns', '[]'::jsonb)) c
     where f.id = 1 and c->>'id' ~ '^GX[A-Z]{2}([A-Z]{3})?$' and substr(c->>'id', 3, 2) = any (v_states)
  ), typed_states as (select distinct substr(id, 3, 2) as st from all_c where length(id) = 7)
  select array_agg(id order by id) into v_camps
    from all_c
   where (length(id) = 7 and (v_types is null or exists (select 1 from unnest(v_types) t where left(t, 3) = substr(id, 5, 3))))
      or (length(id) = 4 and substr(id, 3, 2) not in (select st from typed_states));
  update public.dialer_agent_logins l
     set states_by_owner = v_states, types_by_owner = v_types,
         campaigns = coalesce(v_camps, '{}'::text[]) || (case when 'GXTEST' = any (l.campaigns) then '{GXTEST}'::text[] else '{}'::text[] end),
         updated_at = now()
   where l.user_id = p_user_id;
  if not found then raise exception 'no dialer seat for that agent' using errcode = '22023'; end if;
  return public.galaxy_owner_dialer_floor();
end $function$;

create or replace function public.galaxy_my_dialer_state()
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select to_jsonb(s) - 'event' - 'event_counter' - 'wrap_next'
  from public.dialer_agent_state s
  where s.dialer_user = (select l.dialer_user from public.dialer_agent_logins l where l.user_id = (select auth.uid()) limit 1)
$function$;

CREATE OR REPLACE FUNCTION public.galaxy_dialer_helpers()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in required' using errcode = '42501'; end if;
  if not ((public.is_active_agent_login() and exists (select 1 from public.dialer_agent_logins dl where dl.user_id = uid)) or public.is_owner() or public.api_is_admin_role()) then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(h) order by h.on_dialer desc, h.owner desc, h.deals_30d desc, h.name)
    from (
      select a.id as agent_id,
             coalesce(nullif(btrim(a.display_name), ''), a.agent_code) as name,
             right(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 10) as phone,
             exists (select 1 from public.dialer_agent_logins l join public.dialer_agent_state s on s.dialer_user = l.dialer_user
                     where l.user_id = a.user_id and s.updated_at > now() - interval '3 minutes' and s.status not in ('offline', 'dead', 'problem')) as on_dialer,
             (select count(*) from public.deals d join public.agents x on x.id = d.agent_id
              where coalesce(x.canonical_agent_id, x.id) = a.id and d.duplicate_of_deal_id is null
                and coalesce(d.posted_at, d.submitted_at, d.created_at) >= now() - interval '30 days')::int as deals_30d,
             exists (select 1 from public.agent_ethos_contract_status s where s.agent_id = a.id and s.state = 'owner') as owner
      from public.agents a
      left join public.profiles p on p.user_id = a.user_id
      where a.status = 'active' and a.canonical_agent_id is null and a.user_id is not null and a.user_id <> uid
    ) h
    where length(h.phone) = 10 or h.on_dialer
  ), '[]'::jsonb);
end $function$
;
