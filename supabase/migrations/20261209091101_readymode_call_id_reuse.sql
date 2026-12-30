-- ReadyMode call ids were re-issued and calls were credited to the wrong agent (Sam, 2026-12-08).
--
-- Found by the Call Floor bot: the voice on the recordings matched the ReadyMode login, not agent_id. Cause: ReadyMode
-- issued Dec 5's call-log ids (320893-321968) again on Dec 8. upsert_readymode_dialer_calls keys on external_call_id,
-- so the Dec 8 pull overwrote 612 Dec 5 rows in place: new login, new lead, new time, but agent_id kept from the
-- Dec 5 call, because trg_rmd_resolve_agent_alias only fills an EMPTY agent_id. 70 calls on the Nasir Silas login
-- read as Zach Tidwell's, and so on.
--
-- 1. upsert: a re-issued id no longer overwrites the stored call (it is kept as "<id>~<date>"), and a changed login
--    always re-derives agent_id from readymode_agent_aliases.
-- 2. repair: the 612 overwritten rows (imported before they were made) get the agent their login belongs to. Every
--    change is kept in galaxy_operations.readymode_call_agent_repair_20261209 so it can be undone.
--    The Dec 5 originals were already overwritten and ReadyMode no longer lists Dec 5; they are not recoverable here.
--    None of the 612 rows has a transcript, audio copy, lead match or application match, so nothing else moves.

create or replace function public.upsert_readymode_dialer_calls(p_rows jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_changed integer := 0;
begin
  if jsonb_typeof(p_rows) <> 'array' then
    raise exception 'p_rows must be a JSON array' using errcode = '22023';
  end if;

  -- ReadyMode re-issued call ids (2026-12-08: Dec 5's range 320893-321968 came back as Dec 8 calls). A stored call
  -- whose id arrives again with a start time more than 12 hours away is a different call: keep it under
  -- "<id>~<its Chicago date>" instead of overwriting it.
  update public.readymode_dialer_calls d
  set external_call_id = d.external_call_id || '~' || to_char(d.call_started_at at time zone 'America/Chicago', 'YYYYMMDD'),
      updated_at = now()
  from jsonb_to_recordset(p_rows) as x(external_call_id text, call_started_at timestamptz)
  where d.external_call_id = x.external_call_id
    and d.call_started_at is not null and x.call_started_at is not null
    and abs(extract(epoch from d.call_started_at - x.call_started_at)) > 43200
    and not exists (select 1 from public.readymode_dialer_calls z
                    where z.external_call_id = d.external_call_id || '~' || to_char(d.call_started_at at time zone 'America/Chicago', 'YYYYMMDD'));

  with incoming as (
    select *
    from jsonb_to_recordset(p_rows) as x(
      external_call_id text,
      agent_raw text,
      campaign_name text,
      lead_phone text,
      lead_first_name text,
      lead_last_name text,
      lead_email text,
      disposition text,
      disposition_at timestamptz,
      call_started_at timestamptz,
      call_ended_at timestamptz,
      duration_seconds integer,
      recording_url text,
      notes text,
      raw jsonb
    )
  ), changed as (
    insert into public.readymode_dialer_calls as d
      (external_call_id, agent_raw, campaign_name, lead_phone,
       lead_first_name, lead_last_name, lead_email, disposition,
       disposition_at, call_started_at, call_ended_at, duration_seconds,
       recording_url, notes, raw)
    select external_call_id, agent_raw, campaign_name, lead_phone,
           lead_first_name, lead_last_name, lead_email, disposition,
           disposition_at, call_started_at, call_ended_at, duration_seconds,
           recording_url, notes, raw
    from incoming
    where nullif(external_call_id, '') is not null
    on conflict (external_call_id) do update set
      agent_raw = excluded.agent_raw,
      agent_id = case when d.agent_raw is distinct from excluded.agent_raw then null else d.agent_id end,
      campaign_name = excluded.campaign_name,
      lead_phone = excluded.lead_phone,
      lead_first_name = excluded.lead_first_name,
      lead_last_name = excluded.lead_last_name,
      lead_email = excluded.lead_email,
      disposition = excluded.disposition,
      disposition_at = excluded.disposition_at,
      call_started_at = excluded.call_started_at,
      call_ended_at = excluded.call_ended_at,
      duration_seconds = excluded.duration_seconds,
      recording_url = excluded.recording_url,
      notes = excluded.notes,
      raw = excluded.raw,
      updated_at = now()
    where (d.agent_raw, d.campaign_name, d.lead_phone,
           d.lead_first_name, d.lead_last_name, d.lead_email,
           d.disposition, d.disposition_at, d.call_started_at,
           d.call_ended_at, d.duration_seconds, d.recording_url,
           d.notes, d.raw)
      is distinct from
          (excluded.agent_raw, excluded.campaign_name, excluded.lead_phone,
           excluded.lead_first_name, excluded.lead_last_name,
           excluded.lead_email, excluded.disposition,
           excluded.disposition_at, excluded.call_started_at,
           excluded.call_ended_at, excluded.duration_seconds,
           excluded.recording_url, excluded.notes, excluded.raw)
    returning 1
  )
  select count(*)::integer into v_changed from changed;
  return v_changed;
end
$function$;


create table if not exists galaxy_operations.readymode_call_agent_repair_20261209 (
  call_id uuid primary key, external_call_id text, agent_raw text, old_agent_id uuid, new_agent_id uuid,
  repaired_at timestamptz not null default now());
alter table galaxy_operations.readymode_call_agent_repair_20261209 enable row level security;
revoke all on galaxy_operations.readymode_call_agent_repair_20261209 from anon, authenticated;

with target as (
  select c.id, c.external_call_id, c.agent_raw, c.agent_id old_agent_id,
         case when x.person_type = 'agent' then x.agent_id end new_agent_id
  from public.readymode_dialer_calls c
  left join public.readymode_agent_aliases x on x.agent_raw = lower(btrim(c.agent_raw))
  where c.imported_at < c.call_started_at - interval '1 hour'
), logged as (
  insert into galaxy_operations.readymode_call_agent_repair_20261209 (call_id, external_call_id, agent_raw, old_agent_id, new_agent_id)
  select id, external_call_id, agent_raw, old_agent_id, new_agent_id from target
  where old_agent_id is distinct from new_agent_id
  on conflict (call_id) do nothing
  returning call_id, new_agent_id
)
update public.readymode_dialer_calls c set agent_id = l.new_agent_id, updated_at = now()
from logged l where c.id = l.call_id;
