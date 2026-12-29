-- Sam, 2026-12-29: "yes" to an automatic number lookup for leads with a dead number (prepaid Tracerfy credits,
-- 5 credits = $0.10 for each person found, a miss is free).
--
-- Measured first: 346 leads on agents' lists were marked bad number; 132 of them come with a street address
-- (client_leads) and 13 more dialer leads have one in the dialer's own record under the same last name. Only a
-- lead with an address can be looked up, and only a lead an agent still holds is worth paying for.
--
-- The lead-number-finder edge function asks Tracerfy who lives at that address under the lead's name, drops
-- every number Tracerfy marks Do Not Call or litigator, and any person who is deceased, a litigator or the wrong
-- age, and hands the rest to number_finder_record. The database, not the function, decides whether a number may
-- go on the card, with the rules an agent's own fix passes (my_lead_update_contact): a working US line, not the
-- number already tried, not an agent's number, not Do Not Call, not a current client, not live on another lead.
--
-- 1. galaxy_operations.number_lookups: one row per lookup, paid or free. A person is never paid for twice and the
--    daily spend cap reads the same rows.
-- 2. public.number_finder_targets(limit): bad-number leads on a live list, with an address, never looked up.
-- 3. public.number_finder_record(...): puts the first number that passes on the lead, or records why none did.
-- 4. public.number_finder_spent(hours): credits spent in the last N hours (the function's daily cap).
-- 5. cron: hourly 14:20-02:20 UTC (7:20 am - 7:20 pm Phoenix), 15 leads a run.
-- 6. my_lead_update_contact: the same current-client test made 13x faster (below).
-- All four functions are for the service role only.

create table if not exists galaxy_operations.number_lookups (
  id bigint generated always as identity primary key,
  item_id uuid not null,
  person_key text not null,
  provider text not null default 'tracerfy',
  outcome text not null check (outcome in ('applied', 'no_match', 'no_safe_number', 'refused', 'error')),
  credits integer not null default 0 check (credits >= 0),
  old_phone text,
  new_phone text,
  email_added text,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists number_lookups_person on galaxy_operations.number_lookups (person_key);
create index if not exists number_lookups_item on galaxy_operations.number_lookups (item_id);
create index if not exists number_lookups_at on galaxy_operations.number_lookups (created_at desc);
alter table galaxy_operations.number_lookups enable row level security;
revoke all on galaxy_operations.number_lookups from public, anon, authenticated;

-- A five-digit zip from what the files hold: ZIP+4 cut to five, a zip a spreadsheet stripped of its leading
-- zero (2134 for 02134) padded back, anything else left out rather than sent wrong.
create or replace function galaxy_operations.number_finder_zip(p_zip text)
returns text
language sql
immutable
set search_path to ''
as $function$
  select case
    when btrim(coalesce(p_zip, '')) ~ '^[0-9]{5}([^0-9].*)?$' then left(btrim(p_zip), 5)
    when btrim(coalesce(p_zip, '')) ~ '^[0-9]{4}$' then '0' || btrim(p_zip)
  end;
$function$;
revoke all on function galaxy_operations.number_finder_zip(text) from public, anon, authenticated;

create or replace function public.number_finder_targets(p_limit integer default 15)
returns table (item_id uuid, person_key text, first_name text, last_name text, street text, city text,
               state text, zip text, age integer, dob date, phone10 text, has_email boolean)
language plpgsql
stable
security definer
set search_path to ''
as $function$
#variable_conflict use_column
declare
  c record;
  v_left integer := least(greatest(coalesce(p_limit, 15), 1), 100);
begin
  for c in
    select t.item_id, t.person_key, t.first_name, t.last_name, t.street, t.city, t.state, t.zip, t.age, t.dob,
             t.phone10, t.has_email
        from (
          select i.id as item_id, a.person_key,
                 coalesce(nullif(btrim(i.first_name), ''), a.first_name) as first_name,
                 coalesce(nullif(btrim(i.last_name), ''), a.last_name) as last_name,
                 a.street, a.city, a.state, a.zip,
                 coalesce(a.age, i.age) as age, a.dob, i.phone10,
                 nullif(btrim(coalesce(i.email, '')), '') is not null as has_email,
                 i.status_at
            from public.lead_bundle_items i
            join public.lead_bundles b on b.id = i.bundle_id and b.archived_at is null
            cross join lateral (
              select x.person_key, x.first_name, x.last_name, x.street, x.city, x.state, x.zip, x.age, x.dob
                from (
                  select 'lead:' || cl.id::text as person_key, cl.first_name, cl.last_name,
                         btrim(cl.street_address) as street, btrim(cl.city) as city, upper(btrim(cl.state)) as state,
                         galaxy_operations.number_finder_zip(cl.zip) as zip, cl.age, cl.dob, 1 as pri, cl.updated_at as seen_at
                    from public.client_leads cl
                   where cl.id = i.lead_id
                  union all
                  -- a dialer lead has no client_leads row: the dialer's own record, only under the same last name
                  select 'rm:' || r.rm_lead_id::text, r.first_name, r.last_name,
                         btrim(r.address), btrim(r.city), upper(btrim(r.state)),
                         galaxy_operations.number_finder_zip(r.zip), r.age, null::date, 2, r.pulled_at
                    from public.readymode_leads r
                   where i.lead_id is null and r.phone10 = i.phone10
                     and lower(btrim(r.last_name)) = lower(btrim(i.last_name))
                ) x
               where nullif(x.street, '') is not null and nullif(x.city, '') is not null and x.state ~ '^[A-Z]{2}$'
               order by x.pri, x.seen_at desc nulls last
               limit 1
            ) a
           where i.removed_at is null
             and (i.status = 'bad_number' or (i.attrs ? 'invalid_number' and i.status in ('new', 'no_answer')))
             -- held the way the agent's own card counts it (my_lead_phone_grant): a live grant to an agent who is not
             -- suspended (the website book hold is checked in the loop below)
             and exists (select 1 from public.lead_bundle_grants g
                          where g.bundle_id = i.bundle_id and g.revoked_at is null
                            and not exists (select 1 from public.agent_access_suspensions s
                                             where s.user_id = g.user_id and s.lifted_at is null))
             and not exists (select 1 from public.lead_contact_dnc d
                              where d.phone10 in (i.phone10, i.attrs->>'replaced_phone10'))
             -- never pay twice for one person; a provider error may be retried after a day
             and not exists (select 1 from galaxy_operations.number_lookups n
                              where (n.person_key = a.person_key or n.item_id = i.id)
                                and (n.outcome <> 'error' or n.created_at > now() - interval '1 day'))
        ) t
       -- the match needs both names: a lead without one would be paid for and then refused
       where nullif(btrim(coalesce(t.last_name, '')), '') is not null
         and nullif(btrim(coalesce(t.first_name, '')), '') is not null
       order by t.status_at desc nulls last
  loop
    -- The website book hold costs ~45 ms a lead (policy repost checks): ask it only of the leads that would be
    -- looked up, newest first, and stop at the limit. Asked of every candidate it made this query take 15 s.
    continue when galaxy_operations.website_lead_book_held(c.item_id);
    item_id := c.item_id; person_key := c.person_key; first_name := c.first_name; last_name := c.last_name;
    street := c.street; city := c.city; state := c.state; zip := c.zip; age := c.age; dob := c.dob;
    phone10 := c.phone10; has_email := c.has_email;
    return next;
    v_left := v_left - 1;
    exit when v_left = 0;
  end loop;
end
$function$;
revoke all on function public.number_finder_targets(integer) from public, anon, authenticated;
grant execute on function public.number_finder_targets(integer) to service_role;

create or replace function public.number_finder_record(
  p_item uuid,
  p_person_key text,
  p_outcome text,
  p_phones text[] default '{}',
  p_email text default null,
  p_credits integer default 0,
  p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  item public.lead_bundle_items%rowtype;
  v_outcome text := coalesce(p_outcome, 'found');
  v_cand text;
  v_new text;
  v_why text;
  v_refused jsonb := '[]'::jsonb;
  v_email text;
  v_note text := p_note;
begin
  if v_outcome not in ('found', 'no_match', 'refused', 'error') then
    raise exception 'Unknown outcome %.', p_outcome using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_person_key, '')), '') is null then
    raise exception 'person_key is required.' using errcode = '22023';
  end if;
  select i.* into item from public.lead_bundle_items i where i.id = p_item for update;
  if not found then raise exception 'No such lead.' using errcode = '22023'; end if;

  if v_outcome = 'found' then
    -- An agent may have fixed or closed the lead while the lookup ran.
    if item.removed_at is not null
       or not (item.status = 'bad_number' or (item.attrs ? 'invalid_number' and item.status in ('new', 'no_answer')))
       or exists (select 1 from public.lead_contact_dnc d
                   where d.phone10 in (item.phone10, item.attrs->>'replaced_phone10')) then
      v_outcome := 'refused';
      v_note := concat_ws('; ', v_note, 'the lead changed before the number came back');
    else
      foreach v_cand in array coalesce(p_phones, '{}'::text[]) loop
        v_new := regexp_replace(coalesce(v_cand, ''), '[^0-9]', '', 'g');
        if length(v_new) = 11 and left(v_new, 1) = '1' then v_new := substr(v_new, 2); end if;
        if v_new !~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' or substr(v_new, 2, 2) = '11' or substr(v_new, 5, 2) = '11'
           or substr(v_new, 4, 3) = '555' or v_new ~ '^([0-9])\1{9}$' then
          v_why := 'not a working US number';
        else
          perform pg_advisory_xact_lock(hashtextextended(v_new, 951));
          v_why := case
            when v_new = item.phone10 or v_new = item.attrs->>'replaced_phone10' then 'the number already tried'
            when exists (select 1 from public.profiles p
                          where right(regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g'), 10) = v_new)
              then 'an agent''s number'
            when exists (select 1 from public.lead_contact_dnc d where d.phone10 = v_new)
              or exists (select 1 from public.mat_lead_pool m where m.phone10 = v_new and m.flags @> '{"true_dnc":true}')
              then 'Do Not Call'
            -- released_book_phones is a view that costs ~750 ms a probe: ask it only about a current client
            when exists (select 1 from public.mat_lead_pool m
                          where m.phone10 = v_new and m.flags @> '{"current_client":true}')
              and not exists (select 1 from public.released_book_phones r where r.phone10 = v_new)
              then 'a current client'
            when exists (select 1 from public.lead_bundle_items x
                          where x.phone10 = v_new and x.removed_at is null and x.id <> p_item)
              then 'live on another lead'
          end;
        end if;
        exit when v_why is null;
        v_refused := v_refused || jsonb_build_object('last4', right(v_new, 4), 'why', v_why);
        v_new := null;
        v_why := null;
      end loop;

      if v_new is not null then
        update public.lead_bundle_items i
           set phone10 = v_new,
               attrs = (coalesce(i.attrs, '{}'::jsonb) - 'invalid_number' - 'readymode_number')
                       || jsonb_build_object('replaced_phone10', i.phone10, 'number_fixed_at', now(),
                                             'number_fixed_why', 'number_finder', 'status_before_fix', i.status),
               status = case when i.status in ('bad_number', 'no_answer') then 'new' else i.status end,
               status_note = case when i.status in ('bad_number', 'no_answer')
                                  then 'New number found. Call again.' else i.status_note end
         where i.id = p_item;
        v_outcome := 'applied';
      else
        v_outcome := case when cardinality(coalesce(p_phones, '{}'::text[])) = 0 then 'no_match' else 'no_safe_number' end;
      end if;

      -- The person matched, so their email is theirs too: add it when the lead has none.
      v_email := lower(btrim(coalesce(p_email, '')));
      if v_email <> '' and nullif(btrim(coalesce(item.email, '')), '') is null
         and length(v_email) <= 254 and v_email ~ '^[a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,}$' and v_email !~ '\.\.' then
        update public.lead_bundle_items i
           set email = v_email,
               attrs = coalesce(i.attrs, '{}'::jsonb) || jsonb_build_object('email_added_by', 'number_finder',
                                                                            'email_added_at', now())
         where i.id = p_item;
      else
        v_email := null;
      end if;
    end if;
  end if;

  insert into galaxy_operations.number_lookups (item_id, person_key, outcome, credits, old_phone, new_phone,
                                                email_added, note)
  values (p_item, p_person_key, v_outcome, greatest(coalesce(p_credits, 0), 0), item.phone10, v_new, v_email,
          left(concat_ws('; ', v_note, case when jsonb_array_length(v_refused) > 0
                                            then 'refused ' || v_refused::text end), 1000));

  return jsonb_build_object('outcome', v_outcome, 'phone10', v_new, 'email', v_email, 'refused', v_refused);
end
$function$;
revoke all on function public.number_finder_record(uuid, text, text, text[], text, integer, text)
  from public, anon, authenticated;
grant execute on function public.number_finder_record(uuid, text, text, text[], text, integer, text) to service_role;

create or replace function public.number_finder_spent(p_hours integer default 24)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select jsonb_build_object(
    'credits', coalesce(sum(n.credits), 0),
    'lookups', count(*),
    'applied', count(*) filter (where n.outcome = 'applied'),
    -- seconds since the last lookup of any run: a run in progress shows here, so two never overlap
    'idle_seconds', (select extract(epoch from now() - max(z.created_at))::integer
                       from galaxy_operations.number_lookups z))
    from galaxy_operations.number_lookups n
   where n.created_at > now() - make_interval(hours => least(greatest(coalesce(p_hours, 24), 1), 24 * 31));
$function$;
revoke all on function public.number_finder_spent(integer) from public, anon, authenticated;
grant execute on function public.number_finder_spent(integer) to service_role;

-- 6. An agent's own number fix (PR #591) paid the same 750 ms on every save: the same split, body otherwise
--    unchanged (production md5 cd684821bc237fa7ef4ccf4964f9d49d = 20261229213000's body before this edit).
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
    -- Two tests, not one: released_book_phones is a view that costs ~750 ms to probe, so it is asked only about a
    -- number that is a current client in the pool (2026-12-29: every save paid 761 ms here; now 59 ms).
    if exists (select 1 from public.mat_lead_pool m where m.phone10 = v_new and m.flags @> '{"current_client":true}')
       and not exists (select 1 from public.released_book_phones r where r.phone10 = v_new) then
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

-- Hourly through the working day. The function enforces its own daily credit cap and stops on a low balance;
-- this job only asks it to run. Pause = select cron.unschedule('galaxy-lead-number-finder');
do $cron$
begin
  if exists (select 1 from cron.job where jobname = 'galaxy-lead-number-finder') then
    perform cron.unschedule('galaxy-lead-number-finder');
  end if;
  perform cron.schedule(
    'galaxy-lead-number-finder',
    '20 0-2,14-23 * * *',
    $job$
    select net.http_post(
      url := 'https://xrzweoneiieddzxogewk.supabase.co/functions/v1/lead-number-finder',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'apex_bot_token' limit 1),
        'Content-Type', 'application/json'
      ),
      body := '{"limit": 15}'::jsonb,
      timeout_milliseconds := 120000
    );
    $job$
  );
end
$cron$;
