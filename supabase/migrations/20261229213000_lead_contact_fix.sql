-- Sam, 2026-12-29: "I have a problem with agents putting bad phone numbers in ... I frequently use TruePeopleSearch
-- ... making the full call now thing efficient, even allowing them when they work leads to add the email".
--
-- Measured first: 786 pack leads had been marked bad_number (12% of every lead worked); 323 were still on agents'
-- lists and only 7 of those had a second number anywhere Galaxy holds one. So the fix is on the card: the agent
-- looks the client up, types the number they found, and the lead goes back to To call on that number.
--
-- 1. galaxy_operations.lead_contact_fixes: every number or email an agent changes, old and new.
-- 2. public.my_lead_update_contact(item, phone, email): the agent holding the lead saves a new number and/or email.
--    A new number follows fn_repair_pack_phones' convention (phone10 = new, attrs.replaced_phone10 = old, why/when/
--    who), which the reveal, detail, Do Not Call and pool code already honour. A bad_number / no_answer lead goes
--    back to new. Refused: not a real US line, the agent's own number, a Do Not Call number, a number already live
--    on another lead, a current client's number, and any change on a lead whose person asked not to be called.
-- 3. public.lead_drop_roster(): the states shown for an agent are the ones they can write (licence file plus the
--    states of clients they wrote in the last 365 days, the rule the morning packs use since today), and a
--    licensed agent's learned usual states keep only those. Saved usual states are left as the owner saved them.

create table if not exists galaxy_operations.lead_contact_fixes (
  id bigint generated always as identity primary key,
  item_id uuid not null,
  user_id uuid not null,
  field text not null check (field in ('phone', 'email')),
  old_value text,
  new_value text not null,
  created_at timestamptz not null default now()
);
create index if not exists lead_contact_fixes_user_at on galaxy_operations.lead_contact_fixes (user_id, created_at desc);
create index if not exists lead_contact_fixes_item on galaxy_operations.lead_contact_fixes (item_id);
alter table galaxy_operations.lead_contact_fixes enable row level security;
revoke all on galaxy_operations.lead_contact_fixes from public, anon, authenticated;

create or replace function public.my_lead_update_contact(p_item uuid, p_phone text default null, p_email text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_user uuid := auth.uid();
  v_grant uuid;
  item public.lead_bundle_items%rowtype;
  v_new text;
  v_email text;
  v_own text;
  v_status text;
  v_phone_changed boolean := false;
  v_email_changed boolean := false;
begin
  if v_user is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  if galaxy_operations.lead_view_paused(v_user) then
    raise exception 'Your leads are paused. Get on camera in the Discord room and message Sam.' using errcode = 'P0001';
  end if;
  if nullif(btrim(coalesce(p_phone, '')), '') is null and nullif(btrim(coalesce(p_email, '')), '') is null then
    raise exception 'Type the new number or the email first.' using errcode = '22023';
  end if;

  select g.grant_id into v_grant from public.my_lead_phone_grant(p_item) g;
  if v_grant is null then raise exception 'This lead is no longer assigned to you.' using errcode = '42501'; end if;
  select i.* into item from public.lead_bundle_items i where i.id = p_item and i.removed_at is null for update;
  if not found then raise exception 'This lead is no longer assigned to you.' using errcode = '42501'; end if;

  if item.status = 'do_not_call'
     or exists (select 1 from public.lead_contact_dnc d where d.phone10 in (item.phone10, item.attrs->>'replaced_phone10')) then
    raise exception 'This person asked not to be called. Leave this lead closed.' using errcode = '23514';
  end if;
  if (select count(*) from galaxy_operations.lead_contact_fixes f
       where f.user_id = v_user and f.created_at > now() - interval '1 day') >= 60 then
    raise exception 'You have updated 60 leads today. Message Sam if you need more.' using errcode = 'P0001';
  end if;

  if nullif(btrim(coalesce(p_phone, '')), '') is not null then
    v_new := regexp_replace(p_phone, '[^0-9]', '', 'g');
    if length(v_new) = 11 and left(v_new, 1) = '1' then v_new := substr(v_new, 2); end if;
    if v_new !~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' or substr(v_new, 2, 2) = '11' or substr(v_new, 5, 2) = '11'
       or substr(v_new, 4, 3) = '555' or v_new ~ '^([0-9])\1{9}$' then
      raise exception 'That is not a working US number. Check the digits.' using errcode = '22023';
    end if;
    if v_new = item.phone10 then
      raise exception 'That is the number already on this lead.' using errcode = '22023';
    end if;
    select right(regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g'), 10) into v_own
      from public.profiles p where p.user_id = v_user limit 1;
    if v_own = v_new then
      raise exception 'That is your own number. Add the client''s number.' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(v_new, 951));
    if exists (select 1 from public.lead_contact_dnc d where d.phone10 = v_new)
       or exists (select 1 from public.mat_lead_pool m where m.phone10 = v_new and m.flags @> '{"true_dnc":true}') then
      raise exception 'That number is on Do Not Call.' using errcode = '23514';
    end if;
    if exists (select 1 from public.mat_lead_pool m where m.phone10 = v_new and m.flags @> '{"current_client":true}'
                and not exists (select 1 from public.released_book_phones r where r.phone10 = v_new)) then
      raise exception 'That number belongs to a current client. Try a different one.' using errcode = '23514';
    end if;
    if exists (select 1 from public.lead_bundle_items x where x.phone10 = v_new and x.removed_at is null and x.id <> p_item) then
      raise exception 'That number is already on another lead. Try a different one.' using errcode = '23505';
    end if;

    update public.lead_bundle_items i
       set phone10 = v_new,
           attrs = (coalesce(i.attrs, '{}'::jsonb) - 'invalid_number' - 'readymode_number')
                   || jsonb_build_object('replaced_phone10', i.phone10, 'number_fixed_at', now(),
                                         'number_fixed_why', 'agent_found', 'number_fixed_by', v_user,
                                         'status_before_fix', i.status),
           status = case when i.status in ('bad_number', 'no_answer') then 'new' else i.status end,
           status_note = case when i.status in ('bad_number', 'no_answer') then 'New number added. Call again.' else i.status_note end
     where i.id = p_item;
    insert into galaxy_operations.lead_contact_fixes (item_id, user_id, field, old_value, new_value)
    values (p_item, v_user, 'phone', item.phone10, v_new);
    v_phone_changed := true;
  end if;

  if nullif(btrim(coalesce(p_email, '')), '') is not null then
    v_email := lower(btrim(p_email));
    if length(v_email) > 254 or v_email !~ '^[a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,}$' or v_email like '%..%' then
      raise exception 'That email does not look right. Check it.' using errcode = '22023';
    end if;
    if v_email is distinct from lower(btrim(coalesce(item.email, ''))) then
      update public.lead_bundle_items i
         set email = v_email,
             attrs = coalesce(i.attrs, '{}'::jsonb) || jsonb_build_object('email_added_by', v_user, 'email_added_at', now())
       where i.id = p_item;
      insert into galaxy_operations.lead_contact_fixes (item_id, user_id, field, old_value, new_value)
      values (p_item, v_user, 'email', nullif(btrim(coalesce(item.email, '')), ''), v_email);
      v_email_changed := true;
    end if;
  end if;

  select i.status into v_status from public.lead_bundle_items i where i.id = p_item;
  return jsonb_build_object('ok', true, 'phone_changed', v_phone_changed, 'email_changed', v_email_changed,
                            'status', v_status, 'phone10', case when v_phone_changed then v_new end);
end
$function$;
revoke all on function public.my_lead_update_contact(uuid, text, text) from public, anon;
grant execute on function public.my_lead_update_contact(uuid, text, text) to authenticated;

-- 3. Lead Manager: the states an agent can write (production body + the writable CTE).
CREATE OR REPLACE FUNCTION public.lead_drop_roster()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb;
begin
  if not public.can_view_sold_calls() then
    raise exception 'Only Sam and Aisha can drop leads into a portal.' using errcode = '42501';
  end if;
  with roster as materialized (
    select r.user_id, r.agent_id from public.lead_assignable_agents(null) r
  ), writable as materialized (
    -- The states an agent can write: the licence file plus the states of clients they wrote in the last 365 days
    -- (the same rule the morning packs use, Sam 2026-12-29). The licence file alone is empty or stale for many.
    select r.user_id, coalesce(a.license_status::text = 'licensed', false) as licensed,
           array(select distinct s from (
             select upper(btrim(x)) as s from public.fn_agent_lead_states(r.agent_id) st, unnest(st.states) x
             union
             select upper(i.state) from public.deals d
             cross join lateral (select y.state from public.lead_bundle_items y
                 where y.phone10 = right(regexp_replace(coalesce(d.client_phone, ''), '[^0-9]', '', 'g'), 10)
                   and y.state is not null
                 order by y.added_at desc limit 1) i
             where d.agent_id = r.agent_id and d.duplicate_of_deal_id is null
               and (d.contract_writer_agent_id is null or d.contract_writer_agent_id = r.agent_id)
               and coalesce(d.posted_at, d.created_at) > now() - interval '365 days') t
           where s ~ '^[A-Z][A-Z]$' order by s) as states
      from roster r left join public.agents a on a.id = r.agent_id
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
           'licensed', coalesce(to_jsonb(w.states), '[]'::jsonb),
           'saved', p.user_id is not null,
           'states', coalesce(to_jsonb(case when p.user_id is not null then
               -- the saved list, then anything dropped to them since it was saved
               p.states || coalesce((select array_agg(u.state order by u.n desc, u.state) from used u
                                      where u.user_id = r.user_id and u.last_at > p.saved_at
                                        and not (u.state = any (p.states))), '{}'::text[])
             else
               -- learned: what has been dropped to them, most often first, then the rest of the licence file
               coalesce((select array_agg(u.state order by u.n desc, u.state) from used u where u.user_id = r.user_id), '{}'::text[])
               || coalesce((select array_agg(x order by x) from unnest(coalesce(w.states, '{}'::text[])) x
                             where not exists (select 1 from used u where u.user_id = r.user_id and u.state = x)), '{}'::text[])
             end), '[]'::jsonb),
           'usual', coalesce(to_jsonb(case
             when p.user_id is not null then p.usual
             when t.user_id is null then w.states
             when not t.last_named and t.recent_named * 2 < t.recent then '{}'::text[]
             -- learned from past drops: a licensed agent keeps only the states they can write, when any are known
             else (select array_agg(v.state order by v.votes desc, v.state) from vote v
                    where v.user_id = r.user_id and v.votes * 2 >= v.ballots
                      and (not w.licensed or cardinality(w.states) = 0 or v.state = any (w.states)))
             end), '[]'::jsonb),
           'unworked', coalesce(h.unworked, 0),
           'live_leads', coalesce(h.live_leads, 0),
           'drops', coalesce(t.drops, 0),
           'last_drop_at', t.last_at,
           'recipes', coalesce(rc.recipes, '[]'::jsonb))), '[]'::jsonb)
    into v
    from roster r
    left join writable w on w.user_id = r.user_id
    left join galaxy_operations.lead_drop_prefs p on p.user_id = r.user_id
    left join tally t on t.user_id = r.user_id
    left join held h on h.user_id = r.user_id
    left join recipe rc on rc.user_id = r.user_id;
  return v;
end $function$;
