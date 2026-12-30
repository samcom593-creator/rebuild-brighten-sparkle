-- A posted deal keeps a real client phone, and an AgentLink deal with no phone takes the one
-- the writing agent already has on file for that client (Sam, 2026-12-29: "agents putting bad
-- phone numbers in ... phone numbers going bad").
--
-- Measured 2026-12-29 on production: 202 deals from the last year have no working client phone
-- (165 blank, the rest '0000000000'-style placeholders); 197 of them came in from AgentLink. AgentLink's
-- deal record has no phone for these clients, but its client record often does, and
-- agentlink-cookie-sync rewrites every field of an existing deal on each run, so a corrected number
-- was put back to blank on the next sync. One BEFORE trigger covers every writer (the cookie sync,
-- agentlink_live_pull, agentlink-import, agentlink_upsert_from_payload, the site):
--   1. A placeholder never replaces a working number. The old number stays; with nothing else
--      changed, zz_suppress_noop_update then turns the sync's rewrite into no write at all.
--   2. An AgentLink deal that still has no working number takes the writing agent's own AgentLink
--      client record with the same first and last name, only when that client has exactly one
--      working number, is not marked do-not-call, the number is not on the DNC list, is not an
--      agent's own phone, and is not shared by clients with different last names (a household
--      line is fine). Otherwise the combined book row with the same policy number and last name.
--      Every fill is logged in galaxy_operations.deal_phone_fills (old and new value, how).
-- The one-time pass over existing deals is the next migration (20261229234600), in its own
-- transaction, so the lock CREATE TRIGGER takes on deals is held for under a second.

-- A working US number as 10 digits, or null. Same rule as src/lib/leadContact.ts cleanUsPhone:
-- area code and exchange start 2-9, neither is an N11, the exchange is not 555, not ten of one digit.
create or replace function galaxy_operations.working_us_phone10(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when d is null then null
    when substr(d, 2, 2) = '11' or substr(d, 5, 2) = '11' then null
    when substr(d, 4, 3) = '555' then null
    when d ~ '^(\d)\1{9}$' then null
    else d end
  from (select public.consumer_phone10(p_value) d) s
$$;

revoke all on function galaxy_operations.working_us_phone10(text) from public, anon, authenticated;

create table if not exists galaxy_operations.deal_phone_fills (
  id bigint generated always as identity primary key,
  deal_id uuid not null,
  old_phone text,
  new_phone text not null,
  how text not null check (how in ('agentlink_client', 'combined_book')),
  created_at timestamptz not null default now()
);

create index if not exists deal_phone_fills_deal on galaxy_operations.deal_phone_fills (deal_id, created_at desc);

alter table galaxy_operations.deal_phone_fills enable row level security;
revoke all on table galaxy_operations.deal_phone_fills from public, anon, authenticated;

-- The number on file for this client, or null. Read by the trigger below only.
create or replace function galaxy_operations.deal_phone_on_file(
  p_agent_id uuid, p_first text, p_last text, p_policy text, out found_phone text, out found_how text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_first text := lower(btrim(coalesce(p_first, '')));
  v_last text := lower(btrim(coalesce(p_last, '')));
  v_phones text[];
begin
  if v_first in ('', 'unknown') or v_last in ('', 'unknown') then
    return;
  end if;

  if p_agent_id is not null then
    select array_agg(distinct galaxy_operations.working_us_phone10(c.phone))
           filter (where galaxy_operations.working_us_phone10(c.phone) is not null)
      into v_phones
      from public.agentlink_clients c
     where c.agent_id = p_agent_id
       and lower(btrim(c.first_name)) = v_first
       and lower(btrim(c.last_name)) = v_last
    having not bool_or(coalesce(c.do_not_call, false));

    if cardinality(v_phones) = 1
       and not exists (select 1 from public.lead_contact_dnc x where x.phone10 = v_phones[1])
       and not exists (select 1 from public.profiles pr
                        where right(regexp_replace(coalesce(pr.phone, ''), '\D', '', 'g'), 10) = v_phones[1])
       and (select count(distinct lower(btrim(c2.last_name)))
              from public.agentlink_clients c2
             where public.consumer_phone10(c2.phone) = v_phones[1]) <= 1 then
      found_phone := v_phones[1];
      found_how := 'agentlink_client';
      return;
    end if;
  end if;

  if nullif(btrim(coalesce(p_policy, '')), '') is not null then
    select galaxy_operations.working_us_phone10(b.phone)
      into found_phone
      from galaxy_operations.combined_book_archive b
     where b.policy_number = p_policy
       and lower(btrim(b.last_name)) = v_last
       and galaxy_operations.working_us_phone10(b.phone) is not null
     order by b.snapshot_on desc
     limit 1;

    if found_phone is not null
       and not exists (select 1 from public.lead_contact_dnc x where x.phone10 = found_phone)
       and not exists (select 1 from public.profiles pr
                        where right(regexp_replace(coalesce(pr.phone, ''), '\D', '', 'g'), 10) = found_phone) then
      found_how := 'combined_book';
      return;
    end if;
    found_phone := null;
  end if;
end;
$$;

revoke all on function galaxy_operations.deal_phone_on_file(uuid, text, text, text) from public, anon, authenticated;

create or replace function galaxy_operations.deal_keep_client_phone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_found record;
begin
  if galaxy_operations.working_us_phone10(new.client_phone) is not null then
    return new;
  end if;

  if tg_op = 'UPDATE' and galaxy_operations.working_us_phone10(old.client_phone) is not null then
    new.client_phone := old.client_phone;
    return new;
  end if;

  if coalesce(new.source, '') <> 'agent_link' then
    return new;
  end if;

  select * into v_found
    from galaxy_operations.deal_phone_on_file(new.agent_id, new.client_first_name, new.client_last_name, new.policy_number);

  if v_found.found_phone is not null then
    insert into galaxy_operations.deal_phone_fills (deal_id, old_phone, new_phone, how)
    values (new.id, new.client_phone, v_found.found_phone, v_found.found_how);
    new.client_phone := v_found.found_phone;
  end if;

  return new;
end;
$$;

revoke all on function galaxy_operations.deal_keep_client_phone() from public, anon, authenticated;

drop trigger if exists keep_client_phone on public.deals;
create trigger keep_client_phone
  before insert or update of client_phone on public.deals
  for each row execute function galaxy_operations.deal_keep_client_phone();
