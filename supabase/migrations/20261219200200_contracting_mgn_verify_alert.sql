-- 2026-12-19 the contracting reminder names the real blocker when a hire's Ethos request is held for MGN verification.
--
-- Measured live 12-19: 11 Ethos requests sit in manual_review with hold 'contract_profile' (reason "MGN Agent Hub
-- profile needs verification"), 9 of them for hires from the last 14 days, the oldest since 12-03. The daily 15:00 UTC
-- reminder told the owner those hires had "no contracting record on file" and to mark carriers on the hire clock,
-- which cannot clear the hold. The one action that does is Verify MGN profile on /dashboard/contracts
-- (confirm_contract_hub_profile); resume_contract_profile_holds then re-queues the request every 10 minutes.
-- Starter leads wait on contracting, so every day the hold sits is a day the hire has no leads.
--
-- Same channel (bot_alerts, ntfy + email to the owner), same cadence and dedupe (day 3, 7 and 14 checkpoints in
-- contracting_stalled_checkpoints): no new job, no new recipient, nothing sent at deploy time. Hires held for MGN
-- verification now get their own alert with the right action and link; everyone else keeps the existing alert.

create or replace function galaxy_operations.contract_profile_hold_waiting(p_agent uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1 from public.contracting_intakes i
      join public.contracting_intake_deliveries d on d.intake_id = i.id
     where i.agent_id = p_agent
       and d.destination = 'ethos_sheet' and d.state = 'manual_review'
       and d.receipt->>'hold' = 'contract_profile'
       and public.contract_ethos_profile_hold(i.id) is not null)
$$;

revoke all on function galaxy_operations.contract_profile_hold_waiting(uuid) from public, anon, authenticated;

create or replace function public.fn_onboarding_contracting_stalled_alert()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_anchor timestamptz;
  v_required text[];
  v_n int;
  v_list text;
  v_mgn uuid[];
  v_mgn_n int;
  v_mgn_list text;
  v_mgn_alert uuid;
  v_alert uuid;
begin
  perform public.fn_contracting_stalled_settle();
  v_anchor := coalesce(nullif(btrim((select s.value from public.system_settings s where s.key = 'contracting_stalled_crossing_anchor')), '')::timestamptz, now());
  v_required := public.fn_contracting_required_carriers();

  -- 2026-12-19: a hire whose Ethos request is saved and held only for the MGN Agent Hub check is not missing a
  -- contracting record. They get their own line with the one action that clears it (Verify MGN profile).
  select coalesce(array_agg(d.agent_id), '{}'::uuid[]), count(*),
         string_agg(d.first_name || ' (day ' || d.days_since_hire || ')', ', ' order by d.days_since_hire desc, d.first_name)
    into v_mgn, v_mgn_n, v_mgn_list
    from public.fn_contracting_stalled_due(v_anchor) d
   where galaxy_operations.contract_profile_hold_waiting(d.agent_id);

  select count(*), string_agg(d.first_name || ' (day ' || d.days_since_hire || ')', ', ' order by d.days_since_hire desc, d.first_name)
    into v_n, v_list from public.fn_contracting_stalled_due(v_anchor) d
   where not (d.agent_id = any(v_mgn));
  if coalesce(v_n, 0) + coalesce(v_mgn_n, 0) = 0 then return; end if;

  if coalesce(v_mgn_n, 0) > 0 then
    insert into public.bot_alerts (source, event_type, severity, subject, body, sms_body, channels, action_link)
    values ('onboarding', 'contracting_mgn_verify', 'critical',
      v_mgn_n || ' licensed hire' || case when v_mgn_n = 1 then ' is' else 's are' end || ' ready for Ethos: verify the MGN profile',
      'Ethos contracting request saved and waiting on one check for: ' || v_mgn_list
        || '. Open Contracts, choose Verify MGN profile on each, and their Ethos request goes out on its own once the profile is verified.',
      v_mgn_n || ' hire(s) wait on MGN profile verification. Open Contracts.',
      array['ntfy', 'email'],
      'https://apex-financial.org/dashboard/contracts')
    returning id into v_mgn_alert;
  end if;

  if coalesce(v_n, 0) = 0 then
    insert into public.contracting_stalled_checkpoints (agent_id, checkpoint, crossed_at, bot_alert_id, attempts, queued_at)
    select d.agent_id, d.checkpoint, d.crossed_at, v_mgn_alert, 1, now() from public.fn_contracting_stalled_due(v_anchor) d
     where d.agent_id = any(v_mgn)
    on conflict (agent_id, checkpoint) do update
      set bot_alert_id = excluded.bot_alert_id, attempts = public.contracting_stalled_checkpoints.attempts + 1,
          queued_at = now(), expired_at = null;
    return;
  end if;

  insert into public.bot_alerts (source, event_type, severity, subject, body, sms_body, channels, action_link)
  values ('onboarding', 'contracting_stalled', 'critical',
    v_n || ' licensed hire' || case when v_n = 1 then '' else 's' end
        || case when cardinality(v_required) = 0 then ': no contracting record on file' else ': missing required carrier contracts' end,
    case when cardinality(v_required) = 0
      then 'No contracting record on file for: ' || v_list || '. Each just crossed day 3, 7 or 14 since hire with no carrier marked and no deal. Open the hire clock and mark carriers from their My Team card.'
      else 'Missing a required carrier (' || array_to_string(v_required, ', ') || ') for: ' || v_list || '. Each just crossed day 3, 7 or 14 since hire with no deal. Open the hire clock.' end,
    v_n || ' licensed hire(s) have no contracting record. Open the hire clock.',
    array['ntfy', 'email'],
    'https://apex-financial.org/dashboard/team?view=hire-clock')
  returning id into v_alert;

  insert into public.contracting_stalled_checkpoints (agent_id, checkpoint, crossed_at, bot_alert_id, attempts, queued_at)
  select d.agent_id, d.checkpoint, d.crossed_at, case when d.agent_id = any(v_mgn) then v_mgn_alert else v_alert end, 1, now()
    from public.fn_contracting_stalled_due(v_anchor) d
  on conflict (agent_id, checkpoint) do update
    set bot_alert_id = excluded.bot_alert_id, attempts = public.contracting_stalled_checkpoints.attempts + 1,
        queued_at = now(), expired_at = null;
end;
$function$;

revoke all on function public.fn_onboarding_contracting_stalled_alert() from public, anon, authenticated;
grant execute on function public.fn_onboarding_contracting_stalled_alert() to service_role;
