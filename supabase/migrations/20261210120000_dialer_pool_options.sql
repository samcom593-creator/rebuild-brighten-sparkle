-- Galaxy Dialer smart pool: lead options per seat (VET A-D, FEX A-D, GEN A-D, BEN A-D, Policyholders) and the pool switch.
-- Sam, 2026-12-10: "I don't see vet a, b, c or d leads", "it should be a smart pool", "I will pick who calls them" (policyholders).
-- The Mac tags every dialer lead's owner as state + option (TXVETB, OHPOL) and gives each seat the matching dialer territories
-- (business-ops/galaxy-dialer/scripts/pool-tag.py, pool-seats.py). This file only stores what the owner picks and what the Mac counts.

create table if not exists public.dialer_pool (
  id int primary key default 1 check (id = 1),
  live boolean not null default false,          -- true once lead lists sit in GXPOOL; seats then dial the pool
  counts jsonb not null default '{}'::jsonb,    -- {"TX": {"VETA": 120, "POL": 14, ...}, ...} written by the Mac
  counted_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.dialer_pool (id) values (1) on conflict (id) do nothing;
alter table public.dialer_pool enable row level security;
revoke all on public.dialer_pool from anon, authenticated;

-- A lead option code: a type (all four grades), a type + grade, or POL.
create or replace function public.galaxy_dialer_option_ok(p_code text)
returns boolean language sql immutable set search_path to '' as $$
  select p_code ~ '^(VET|FEX|GEN|BEN)[A-D]?$' or p_code = 'POL'
$$;

-- The owner picks states and lead options for one seat. Options may be types (VET), graded (VETB) or POL.
-- Campaigns (the per-state lines used until the pool is live) follow the types the options name; POL alone adds none.
create or replace function public.galaxy_owner_dialer_seat_states(p_user_id uuid, p_states text[], p_types text[] default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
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
    update public.dialer_agent_logins l set states_by_owner = null, types_by_owner = null, updated_at = now() where l.user_id = p_user_id;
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

-- Lead counts per state and option, for the owner's picker.
create or replace function public.galaxy_owner_dialer_pool()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if auth.uid() is null or not public.is_owner() then raise exception 'owner only' using errcode = '42501'; end if;
  return (select jsonb_build_object('live', p.live, 'counts', p.counts, 'counted_at', p.counted_at) from public.dialer_pool p where p.id = 1);
end $$;
revoke all on function public.galaxy_owner_dialer_pool() from public, anon;
grant execute on function public.galaxy_owner_dialer_pool() to authenticated;

-- Once the pool is live, a seat with any state line dials the pool (one line, every state and option it holds).
create or replace function public.galaxy_my_dialer_session()
returns jsonb language plpgsql stable security definer set search_path to '' as $function$
declare
  uid uuid := auth.uid();
  r public.dialer_agent_logins%rowtype;
  v_camps text[];
begin
  if uid is null then raise exception 'sign in required' using errcode='42501'; end if;
  select l.* into r from public.dialer_agent_logins l where l.user_id = uid and l.active;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_on_pilot'); end if;
  v_camps := r.campaigns;
  if (select p.live from public.dialer_pool p where p.id = 1)
     and exists (select 1 from unnest(r.campaigns) c where c ~ '^GX[A-Z]{2}([A-Z]{3})?$' and c <> 'GXTEST') then
    v_camps := array['GXPOOL'] || (case when 'GXTEST' = any (r.campaigns) then array['GXTEST'] else '{}'::text[] end);
  end if;
  return jsonb_build_object('ok', true, 'login', r.dialer_user, 'pass', r.dialer_pass, 'campaigns', to_jsonb(v_camps));
end $function$;
