-- Point every link the database sends at galaxyfinancial.org.
--
-- apex-financial.org is the old domain. Today it only forwards (308, path
-- kept) to galaxyfinancial.org, and its registration ends 2027-01-10. 43 live
-- functions still write it into texts, emails, Slack/Discord/push alerts,
-- invite links and magic sign-in links ("Apply at apex-financial.org/apply",
-- onboarding drip texts, hire-lane emails, recruit SLA digest and pager).
-- If the domain lapses, every one of those links dies, and whoever buys the
-- name gets the clicks.
--
-- This rewrites only those 43 functions, from their live definition at apply
-- time, so a function another PR changed earlier tonight keeps that change.
-- Owner, grants and SECURITY DEFINER settings are kept by CREATE OR REPLACE.
-- A function that no longer holds the old domain is skipped, not rewritten
-- (re-checked 2026-12-20 01:55Z: apex_agent_onboarding_roadmap already links
-- galaxyfinancial.org live, so 42 remain, 57 links).
--
-- Left as they are on purpose:
--   auto_admin_for_sam, get_canonical_sam_agent, sam_agent_ids_to_exclude:
--     match Sam's old sign-in email sam@apex-financial.org (identity, not a link).
--   fn_applicant_lane_pkg1_health: checks stored template data for the
--     hello@apex-financial.org address; change it with that data.
--   fn_close_communication_gaps: sender address notifications@apex-financial.org
--     (cron off, 0 runs in 7 days).
--   fn_queue_onboarding_call_invites: calendar UID ...@apex-financial.org;
--     changing it would duplicate invites already sent.
do $$
declare
  v_sigs constant text[] := array[
    'public.apex_agent_onboarding_roadmap(uuid)',
    'public.bot_alert_agent_contracted()',
    'public.bot_alert_insuracloud_err_throttled(text,text,text)',
    'public.bot_alert_licensed_app()',
    'public.bot_alert_newly_licensed()',
    'public.dm_overnight_digest()',
    'public.fn_agent_license_returned_alert()',
    'public.fn_book_audit_run()',
    'public.fn_contracting_request_backfill(boolean,timestamp with time zone)',
    'public.fn_contracting_request_open(uuid,boolean,boolean)',
    'public.fn_culture_loop_on_deal()',
    'public.fn_email_bounce_react(text[])',
    'public.fn_emit_bounty_reversed()',
    'public.fn_enqueue_production_celebrations(boolean)',
    'public.fn_enqueue_weekly_leaderboard(date)',
    'public.fn_evaluate_personal_records(date,boolean)',
    'public.fn_evaluate_recruiter_bounties()',
    'public.fn_hire_lane_email_dispatch(integer,boolean)',
    'public.fn_on_licensing_proof_submitted()',
    'public.fn_onboarding_contracting_stalled_alert()',
    'public.fn_perf_bot_run()',
    'public.fn_post_new_applicant_to_onboarding_chat()',
    'public.fn_queue_application_slack()',
    'public.fn_queue_contracting_slack()',
    'public.fn_queue_deal_slack()',
    'public.fn_queue_external_deal_channels()',
    'public.fn_queue_interview_noshow_slack()',
    'public.fn_queue_licensing_milestone_slack()',
    'public.fn_recruit_sla_digest()',
    'public.fn_recruit_sla_pager()',
    'public.fn_social_lane_alert()',
    'public.fn_sweep_recruiting_milestones(text)',
    'public.fn_win_post_detect(integer,boolean)',
    'public.generate_invite_token(text,integer,text,uuid,jsonb,text)',
    'public.notify_sam_on_licensing_milestone()',
    'public.nudge_unlicensed_applicants()',
    'public.onboarding_drip()',
    'public.refresh_agent_ethos_contract_status(boolean)',
    'public.rescue_stale_applications()',
    'public.stuck_applicants_daily_digest()',
    'public.telegram_autolink_application()',
    'public.trg_fn_agentlink_book_queue_discord()',
    'public.trigger_interview_noshow_recovery(uuid)'
  ];
  v_sig text;
  v_oid regprocedure;
  v_def text;
  v_done int := 0;
  v_missing int := 0;
begin
  foreach v_sig in array v_sigs loop
    v_oid := to_regprocedure(v_sig);
    if v_oid is null then
      v_missing := v_missing + 1;
      raise notice 'skip %: not found', v_sig;
      continue;
    end if;
    v_def := pg_get_functiondef(v_oid);
    if strpos(v_def, 'apex-financial.org') = 0 then
      continue;
    end if;
    -- Every hit in these 43 is a link or link text. An email address here
    -- would be an identity match, so stop rather than rewrite it.
    if v_def ~ '@apex-financial\.org' then
      raise exception '% has an @apex-financial.org address; not rewriting it. Fix that address first, or drop % from v_sigs in 20261219063000 and list it under "Left as they are"', v_sig, v_sig;
    end if;
    execute replace(v_def, 'apex-financial.org', 'galaxyfinancial.org');
    v_done := v_done + 1;
  end loop;

  foreach v_sig in array v_sigs loop
    v_oid := to_regprocedure(v_sig);
    if v_oid is not null and strpos(pg_get_functiondef(v_oid), 'apex-financial.org') > 0 then
      raise exception '% still links apex-financial.org after the rewrite', v_sig;
    end if;
  end loop;

  raise notice 'db links: % function(s) now point at galaxyfinancial.org, % not found', v_done, v_missing;
end
$$;
