-- Lead Manager remembers each agent (Sam, 2026-12-08): "make me have to do less typing, make it easier to
-- remember ... different agents and their states, and their preferred states."
--
-- What was wrong. The drop form showed "Licensed in ..." from the licence file, and that file is empty or out of
-- date for most of the people leads are dropped to (no state at all for two of them, a single home state for five
-- more), so every drop meant picking the same states again from a list of 50. The page also kept the last agent's
-- states selected when the next agent was picked.
--
-- What this adds.
--   galaxy_operations.lead_drop_prefs   the states an agent takes and the ones they usually get, when the owner
--                                       has saved them. The licence file (agents.license_states) is not touched:
--                                       it still decides the automatic morning packs.
--   public.lead_drop_roster()           one read for the drop form: for every agent who can receive leads, the
--                                       licence states on file, their states, their usual states, how many leads
--                                       they hold, and the last three different packs dropped to them by hand.
--                                       With nothing saved, the states are learned from the hand drops of the last
--                                       90 days: usual = in at least half of their last four packs that named a
--                                       state; none when their latest pack and most of their last six named no
--                                       state (they get every state); the licence file for someone never dropped
--                                       to. With a saved list, a state dropped to them after the save is added.
--   public.lead_drop_prefs_set()        save an agent's states and usual states.
-- Both are for the people who can drop leads (can_view_sold_calls). Safe to run more than once.

create table if not exists galaxy_operations.lead_drop_prefs (
  user_id uuid primary key,
  states text[] not null default '{}'::text[],
  usual text[] not null default '{}'::text[],
  saved_at timestamptz not null default now(),
  saved_by uuid
);
alter table galaxy_operations.lead_drop_prefs enable row level security;
revoke all on galaxy_operations.lead_drop_prefs from public, anon, authenticated;

create or replace function public.lead_drop_roster()
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $fn$
declare v jsonb;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can drop leads into a portal.' using errcode = '42501';
  end if;
  with roster as materialized (
    select r.user_id, r.agent_id from public.lead_assignable_agents(null) r
  ), hand as materialized (
    -- A pack dropped from the Lead Manager form: the form always sends a sort, automatic packs carry their own keys.
    select b.id, b.created_at, b.criteria, g.user_id
      from public.lead_bundles b
      join lateral (select g.user_id from public.lead_bundle_grants g
                     where g.bundle_id = b.id order by g.granted_at limit 1) g on true
     where b.created_at > now() - interval '90 days'
       and b.created_by is not null
       and b.criteria ? 'pool' and b.criteria ? 'sort'
       and not (b.criteria ?| array['morning_batch', 'starter_pack', 'blend', 'recipe', 'granted_by', 'agent_id', 'kind', 'repair_ref'])
  ), used as (
    select h.user_id, upper(btrim(s.state)) as state, count(*)::int as n, max(h.created_at) as last_at
      from hand h
      cross join lateral jsonb_array_elements_text(
        case when jsonb_typeof(h.criteria->'states') = 'array' then h.criteria->'states' else '[]'::jsonb end) s(state)
     where upper(btrim(s.state)) in (select z.state from public.us_state_timezones z)
     group by 1, 2
  ), ranked as (
    select h.user_id, h.created_at, h.criteria,
           row_number() over (partition by h.user_id order by h.created_at desc) as rn,
           (jsonb_typeof(h.criteria->'states') = 'array' and jsonb_array_length(h.criteria->'states') > 0) as named
      from hand h
  ), tally as (
    select k.user_id, count(*)::int as drops, max(k.created_at) as last_at,
           coalesce(bool_or(k.named) filter (where k.rn = 1), false) as last_named,
           count(*) filter (where k.rn <= 6)::int as recent,
           count(*) filter (where k.rn <= 6 and k.named)::int as recent_named
      from ranked k group by k.user_id
  ), ballot as (
    -- the last four packs that named a state: a state in at least half of them is a usual state
    select k.user_id, k.criteria, count(*) over (partition by k.user_id)::int as ballots
      from (select n.user_id, n.criteria, row_number() over (partition by n.user_id order by n.created_at desc) as nrn
              from ranked n where n.named) k
     where k.nrn <= 4
  ), vote as (
    select b.user_id, upper(btrim(s.state)) as state, count(*)::int as votes, max(b.ballots) as ballots
      from ballot b cross join lateral jsonb_array_elements_text(b.criteria->'states') s(state)
     where upper(btrim(s.state)) in (select z.state from public.us_state_timezones z)
     group by 1, 2
  ), held as (
    select g.user_id, count(i.id)::int as live_leads, count(i.id) filter (where i.status = 'new')::int as unworked
      from public.lead_bundle_grants g
      join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
      join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null
     where g.revoked_at is null
     group by g.user_id
  ), recipe as (
    -- The last three different packs per agent. A pack with a filter the form cannot show again is left out,
    -- so "send the same again" never sends something different from what it says.
    select q.user_id,
           jsonb_agg(jsonb_build_object('pool', q.criteria->>'pool', 'limit', q.criteria->'limit', 'at', q.created_at,
                                        'filters', q.criteria - 'pool' - 'limit' - 'exclude_dnc' - 'exclude_resold')
                     order by q.created_at desc) as recipes
      from (
        select d.user_id, d.criteria, d.created_at,
               row_number() over (partition by d.user_id order by d.created_at desc) as rn
          from (
            select distinct on (h.user_id, h.criteria - 'limit') h.user_id, h.criteria, h.created_at
              from hand h
             where not exists (
                     select 1 from jsonb_object_keys(h.criteria) k
                      where k not in ('pool', 'limit', 'sort', 'exclude_dnc', 'exclude_resold', 'tiers', 'require_flags',
                                      'states', 'campaigns', 'min_age', 'max_age', 'vantage_only'))
             order by h.user_id, h.criteria - 'limit', h.created_at desc
          ) d
      ) q
     where q.rn <= 3
     group by q.user_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', r.user_id,
           'licensed', coalesce(to_jsonb(lic.states), '[]'::jsonb),
           'saved', p.user_id is not null,
           'states', coalesce(to_jsonb(case when p.user_id is not null then
               -- the saved list, then anything dropped to them since it was saved
               p.states || coalesce((select array_agg(u.state order by u.n desc, u.state) from used u
                                      where u.user_id = r.user_id and u.last_at > p.saved_at
                                        and not (u.state = any (p.states))), '{}'::text[])
             else
               -- learned: what has been dropped to them, most often first, then the rest of the licence file
               coalesce((select array_agg(u.state order by u.n desc, u.state) from used u where u.user_id = r.user_id), '{}'::text[])
               || coalesce((select array_agg(x order by x) from unnest(coalesce(lic.states, '{}'::text[])) x
                             where not exists (select 1 from used u where u.user_id = r.user_id and u.state = x)), '{}'::text[])
             end), '[]'::jsonb),
           'usual', coalesce(to_jsonb(case
             when p.user_id is not null then p.usual
             when t.user_id is null then lic.states
             when not t.last_named and t.recent_named * 2 < t.recent then '{}'::text[]
             else (select array_agg(w.state order by w.votes desc, w.state) from vote w
                    where w.user_id = r.user_id and w.votes * 2 >= w.ballots)
             end), '[]'::jsonb),
           'unworked', coalesce(h.unworked, 0),
           'live_leads', coalesce(h.live_leads, 0),
           'drops', coalesce(t.drops, 0),
           'last_drop_at', t.last_at,
           'recipes', coalesce(rc.recipes, '[]'::jsonb))), '[]'::jsonb)
    into v
    from roster r
    left join lateral public.fn_agent_lead_states(r.agent_id) lic on true
    left join galaxy_operations.lead_drop_prefs p on p.user_id = r.user_id
    left join tally t on t.user_id = r.user_id
    left join held h on h.user_id = r.user_id
    left join recipe rc on rc.user_id = r.user_id;
  return v;
end $fn$;
revoke all on function public.lead_drop_roster() from public, anon;
grant execute on function public.lead_drop_roster() to authenticated, service_role;

create or replace function public.lead_drop_prefs_set(p_user uuid, p_states text[], p_usual text[])
returns jsonb
language plpgsql
security definer
set search_path to ''
as $fn$
declare v_states text[]; v_usual text[];
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can save an agent''s lead states.' using errcode = '42501';
  end if;
  if p_user is null or not exists (select 1 from public.agents a where a.user_id = p_user) then
    raise exception 'Pick an agent.' using errcode = '22023';
  end if;
  -- Two-letter states only, in the order given, each once. Anything else is dropped, never stored.
  select coalesce(array_agg(q.s order by q.ord), '{}'::text[]) into v_usual
    from (select upper(btrim(x.s)) as s, min(x.ord) as ord
            from unnest(coalesce(p_usual, '{}'::text[])) with ordinality x(s, ord)
           where upper(btrim(x.s)) in (select z.state from public.us_state_timezones z)
           group by 1) q;
  select coalesce(array_agg(q.s order by q.ord), '{}'::text[]) into v_states
    from (select upper(btrim(x.s)) as s, min(x.ord) as ord
            from unnest(coalesce(p_states, '{}'::text[])) with ordinality x(s, ord)
           where upper(btrim(x.s)) in (select z.state from public.us_state_timezones z)
           group by 1) q;
  -- A usual state is one of their states by definition.
  v_states := v_states || coalesce((select array_agg(u order by ord) from unnest(v_usual) with ordinality t(u, ord)
                                     where not (u = any (v_states))), '{}'::text[]);
  insert into galaxy_operations.lead_drop_prefs as p (user_id, states, usual, saved_at, saved_by)
  values (p_user, v_states, v_usual, now(), auth.uid())
  on conflict (user_id) do update
    set states = excluded.states, usual = excluded.usual, saved_at = excluded.saved_at, saved_by = excluded.saved_by;
  return jsonb_build_object('user_id', p_user, 'states', to_jsonb(v_states), 'usual', to_jsonb(v_usual), 'saved', true);
end $fn$;
revoke all on function public.lead_drop_prefs_set(uuid, text[], text[]) from public, anon;
grant execute on function public.lead_drop_prefs_set(uuid, text[], text[]) to authenticated, service_role;
