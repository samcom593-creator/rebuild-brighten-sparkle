-- Unlicensed hires get their licensing emails again (day 1, 4 and 10 after hire).
--
-- The sweep waits when the person was emailed in the last 20 hours, and it counted ANY email. The daily
-- 9 AM team email goes to every agent, so the wait never ended: each step is tried 10 times, then expires.
-- December 2026: 36 steps for 15 unlicensed hires were never sent.
--
-- Now only recruiting and licensing emails count (p_any => false). fn_next_step_send_gate still allows one
-- automated next-step email per person per day, and every other stop rule is unchanged. Expired steps are
-- not sent late. Body is the live function with that one argument changed.
-- ROLLBACK: the same function with p_any => true (20261112000350).

CREATE OR REPLACE FUNCTION public.fn_course_lane_hired_unlicensed_sweep(p_dry_run boolean DEFAULT true, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
  v_from timestamptz := public.fn_course_lane_hired_unlicensed_from();
  v_rows jsonb := '[]'::jsonb;
  v_zones text[];
  v_step text;
  v_tpl text;
  v_reason text;
  v_touch timestamptz;
  v_id uuid;
  v_queued int := 0;
  v_started timestamptz := clock_timestamp();
begin
  if v_from is null then
    return jsonb_build_object('dry_run', p_dry_run, 'queued', 0, 'rows', v_rows,
                              'note', 'hired_unlicensed_nudges_from missing or garbled: nothing sends');
  end if;

  for r in
    select g.id as agent_id, g.created_at,
           split_part(btrim(coalesce(nullif(btrim(g.display_name), ''), nullif(btrim(p.full_name), ''), 'there')), ' ', 1) as first_name,
           lower(btrim(p.email)) as email_lower
      from public.agents g
      left join public.profiles p on p.user_id = g.user_id
     where g.canonical_agent_id is null
       and coalesce(g.is_deactivated, false) = false
       and g.status::text = 'active'
       and g.license_status::text is distinct from 'licensed'
       and g.licensed_at is null
       and g.created_at >= v_from
       and g.created_at > now() - interval '12 days'
     order by g.created_at
  loop
    -- exact elapsed day 1, 4 or 10, inside 08:00-21:00 recipient time (the shared parser)
    v_zones := public.fn_next_step_send_zones(null, r.agent_id);
    v_step := public.fn_next_step_cadence_due_local('day:1,4,10', r.created_at, now(), v_zones);
    continue when v_step is null;
    continue when exists (select 1 from public.next_step_messages m
                           where m.dedupe_key = r.agent_id::text || ':hired_unlicensed:' || v_step);

    v_reason := public.fn_course_lane_block_reason(null, r.agent_id);
    if v_reason is null and public.fn_course_lane_agent_course_started(r.agent_id) then
      v_reason := 'course_started';
    end if;
    if v_reason is not null then
      v_rows := v_rows || jsonb_build_object('agent_id', r.agent_id, 'first_name', r.first_name, 'step', v_step,
                                             'action', 'skip', 'reason', v_reason);
      continue;
    end if;

    v_touch := public.fn_course_lane_recent_touch(r.email_lower, null, r.agent_id, interval '20 hours', false);
    if v_touch is not null then
      v_rows := v_rows || jsonb_build_object('agent_id', r.agent_id, 'first_name', r.first_name, 'step', v_step,
                                             'action', 'wait', 'reason', 'emailed_within_20h', 'last_touch_at', v_touch);
      continue;
    end if;

    v_tpl := case v_step when 'day1' then 'hired_unlicensed' when 'day4' then 'hired_unlicensed_d4' else 'hired_unlicensed_d10' end;
    if p_dry_run then
      v_rows := v_rows || jsonb_build_object('agent_id', r.agent_id, 'first_name', r.first_name, 'step', v_step,
                                             'template', v_tpl, 'action', 'would_send');
      continue;
    end if;

    v_id := null;
    -- channel 'email' and metadata.lane_step (never 'step'): see the header's dispatch contract
    insert into public.next_step_messages (application_id, agent_id, stage_key, channel, template_key, dedupe_key, metadata)
    values (null, r.agent_id, v_tpl, 'email',
            'hired_unlicensed:' || v_step,
            r.agent_id::text || ':hired_unlicensed:' || v_step,
            jsonb_build_object('day', substring(v_step from 4)::int, 'lane_step', v_step, 'source', 'auto',
                               'send_zones', coalesce(to_jsonb(v_zones), '"unknown: ET+PT"'::jsonb),
                               'sender', 'fn_course_lane_hired_unlicensed_sweep', 'package', 'MP-ONBOARD-ANCHOR-PKG3'))
    on conflict (dedupe_key) where dedupe_key is not null do nothing
    returning id into v_id;
    continue when v_id is null;
    v_queued := v_queued + 1;
    v_rows := v_rows || jsonb_build_object('agent_id', r.agent_id, 'first_name', r.first_name, 'step', v_step,
                                           'template', v_tpl, 'action', 'queued', 'message_id', v_id);
    exit when v_queued >= greatest(coalesce(p_limit, 50), 0);
  end loop;

  if not p_dry_run then
    insert into public.automation_run_log (job_name, triggered_at, completed_at, status, response_body, duration_ms)
    values ('course-lane-hired-unlicensed-sweep', v_started, clock_timestamp(), 'success',
            jsonb_build_object('queued', v_queued, 'rows', v_rows),
            (extract(epoch from (clock_timestamp() - v_started)) * 1000)::int);
  end if;
  return jsonb_build_object('dry_run', p_dry_run, 'anchor', v_from, 'queued', v_queued, 'rows', v_rows);
end;
$function$;
