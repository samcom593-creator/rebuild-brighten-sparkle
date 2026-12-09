-- The owner's 07:00 recruit digest gains one line: speed to lead over the last 7 days.
--
-- "Speed to lead, 7 days: 12 of 40 called, median 9 working min". Read from
-- fn_recruit_speed_to_lead(7), the function behind the same line on the Call now screen, and
-- stored on the digest's log row so there is one measured value a day.
-- Everything else in the function is as 20261209111917 left it.

create or replace function public.fn_recruit_sla_digest()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_cutoff timestamptz := public.fn_wp3_cutoff();
  v_sam uuid := public.fn_recruit_sam_user_id();
  c_link constant text := 'https://apex-financial.org/dashboard/recruiting';
  c_call constant text := 'https://apex-financial.org/dashboard/recruiting/call-now';
  -- The owner's goal for agents with a posted deal in the last 30 days. Same number as
  -- SELLING_AGENT_GOAL in src/lib/teamCallNow.ts.
  c_goal constant int := 30;
  v_yday date := (now() at time zone 'America/Phoenix')::date - 1;
  v_prev_sub text := current_setting('request.jwt.claim.sub', true);
  v_prev_claims text := current_setting('request.jwt.claims', true);
  v_dash jsonb;
  v_selling int;
  v_stuck int;
  v_stuck_licensed int;
  v_checkins int;
  v_marked int;
  v_team text := '';
  v_team_counts jsonb := '{}'::jsonb;
  v_speed jsonb;
  v_speed_line text := '';
  v_counts jsonb;
  v_last timestamptz;
  v_new_untouched int;
  v_backlog int;
  v_stalls int;
  v_total int;
  v_body text;
  v_log bigint;
  v_nid uuid;
  v_sent_inbox int := 0;
  v_sent_email int := 0;
  v_owner_total int;
  v_names text[];
  v_new_n int;
  v_backlog_n int;
  v_mail text;
  v_out uuid;
  r record;
begin
  if exists (select 1 from public.recruit_sla_push_log
              where kind = 'digest' and owner_user_id = v_sam and created_at > now() - interval '20 hours') then
    return jsonb_build_object('skipped', 'already_sent_today', 'at', now());
  end if;

  select coalesce(jsonb_object_agg(sla_state, n), '{}'::jsonb), coalesce(sum(n), 0)::int
    into v_counts, v_total
    from (select sla_state, count(*) n from public.v_recruit_sla_queue group by 1) x;
  select count(*) filter (where post_deploy), count(*) filter (where not post_deploy)
    into v_new_untouched, v_backlog
    from public.v_recruit_sla_queue where sla_state = 'NEW_UNTOUCHED';
  v_last := greatest(v_cutoff, coalesce((select max(created_at) from public.recruit_sla_push_log
                                           where kind = 'digest' and owner_user_id = v_sam), v_cutoff));
  -- New stall crossings since the last digest, as a count. Never a per-row alert.
  select count(*) into v_stalls from public.next_step_progress
   where status = 'active' and is_stalled and stalled_at > v_last;

  -- The owner's own team: who is selling, who is not, and what was logged yesterday.
  -- One source of truth: the same owner_onboarding_dashboard() the Call now screen reads,
  -- read as the owner for this one call. That function refuses anyone but an owner, and this
  -- job runs with no signed-in user, so the owner's id is set for the call and put back after.
  -- A failure here drops these lines and records why. It never stops the digest.
  begin
    perform set_config('request.jwt.claim.sub', v_sam::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', v_sam, 'role', 'authenticated')::text, true);
    v_dash := public.owner_onboarding_dashboard();
    select count(*) filter (where coalesce((a ->> 'deals_30d')::int, 0) > 0),
           count(*) filter (where coalesce((a ->> 'deals_30d')::int, 0) = 0),
           count(*) filter (where coalesce((a ->> 'deals_30d')::int, 0) = 0 and a ->> 'license' = 'licensed'),
           count(*) filter (where exists (
             select 1 from jsonb_array_elements(coalesce(a -> 'communications', '[]'::jsonb)) c
              where c ->> 'kind' = 'Manual contact'
                and ((c ->> 'at')::timestamptz at time zone 'America/Phoenix')::date = v_yday))
      into v_selling, v_stuck, v_stuck_licensed, v_checkins
      from jsonb_array_elements(coalesce(v_dash -> 'agents', '[]'::jsonb)) a
     where coalesce((a ->> 'active')::boolean, false);
    select count(*) into v_marked from public.application_contact_log
     where source_surface = 'call_now'
       and (logged_at at time zone 'America/Phoenix')::date = v_yday;
    v_team := 'Agents selling: ' || v_selling || ' of ' || c_goal || E'\n'
           || 'Not selling yet: ' || v_stuck || ' (' || v_stuck_licensed || ' licensed)' || E'\n'
           || 'Yesterday: ' || v_marked || ' applicant calls marked, ' || v_checkins || ' agent check-ins' || E'\n\n';
    v_team_counts := jsonb_build_object(
      'agents_selling', v_selling, 'agents_selling_goal', c_goal,
      'agents_not_selling', v_stuck, 'agents_not_selling_licensed', v_stuck_licensed,
      'agent_checkins_yesterday', v_checkins, 'applicant_calls_marked_yesterday', v_marked);
  exception when others then
    v_selling := null;
    v_team := '';
    v_team_counts := jsonb_build_object('team_error', left(sqlerrm, 200));
  end;
  perform set_config('request.jwt.claim.sub', coalesce(v_prev_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);

  -- Speed to lead over the last 7 days, from the same function the Call now screen shows.
  -- A failure here drops the line and records why. It never stops the digest.
  begin
    v_speed := public.fn_recruit_speed_to_lead(7);
    v_speed_line := 'Speed to lead, 7 days: ' || (v_speed ->> 'called') || ' of ' || (v_speed ->> 'applied') || ' called'
                 || case when (v_speed ->> 'median_minutes') is not null
                         then ', median ' || (v_speed ->> 'median_minutes') || ' working min'
                         else '' end
                 || E'\n';
    v_team_counts := v_team_counts || jsonb_build_object('speed_to_lead_7d', v_speed);
  exception when others then
    v_speed_line := '';
    v_team_counts := v_team_counts || jsonb_build_object('speed_error', left(sqlerrm, 200));
  end;

  v_body := 'New since go-live, no human contact: ' || v_new_untouched || E'\n'
         || 'Call ended, no outcome: ' || coalesce((v_counts ->> 'CALL_NO_OUTCOME')::int, 0) || E'\n'
         || 'Callback due: ' || coalesce((v_counts ->> 'CALLBACK')::int, 0) || E'\n'
         || 'Follow-up due: ' || coalesce((v_counts ->> 'FOLLOWUP_DUE')::int, 0) || E'\n'
         || 'Licensed, never booked: ' || coalesce((v_counts ->> 'LICENSED_UNBOOKED')::int, 0) || E'\n'
         || 'Older untouched (before go-live, last 45 days): ' || v_backlog || E'\n'
         || 'New next-step stalls since last digest: ' || v_stalls || E'\n'
         || v_speed_line || E'\n'
         || v_team
         || 'Call applicants: ' || c_call
         || case when v_selling is not null then E'\n' || 'Call agents: ' || c_call || '?lane=team' else '' end;

  insert into public.recruit_sla_push_log (kind, owner_user_id, channel, req_id, counts)
  values ('digest', v_sam, 'ntfy',
          public.fn_ntfy_relay('Recruit queue: ' || v_total || ' need a human'
                                 || case when v_selling is not null then ' · ' || v_selling || '/' || c_goal || ' selling' else '' end,
                               v_body, '3', 'clipboard'),
          v_counts || jsonb_build_object('new_untouched_post_cutoff', v_new_untouched,
                                         'backlog_pre_cutoff', v_backlog, 'new_stalls', v_stalls, 'total', v_total)
                   || v_team_counts)
  returning id into v_log;

  -- Other staff owners: their own counts in the app they work in. Owners come from
  -- the queue plus every active VA seat, so an active seat hears '0' rather than silence.
  for r in
    select o.uid from (
      select distinct q.owner_user_id as uid from public.v_recruit_sla_queue q where q.owner_user_id <> v_sam
      union
      select ur.user_id from public.user_roles ur
       where ur.role in ('va', 'va_manager') and public.fn_recruit_user_is_active(ur.user_id)
    ) o where o.uid is not null and o.uid <> v_sam
  loop
    select coalesce(jsonb_object_agg(sla_state, n), '{}'::jsonb) into v_counts
      from (select sla_state, count(*) n from public.v_recruit_sla_queue where owner_user_id = r.uid group by 1) x;
    v_nid := public.fn_emit_inbox_notification(r.uid, 'recruit_sla_digest',
               'Your recruit queue today',
               'New, untouched: ' || coalesce((v_counts ->> 'NEW_UNTOUCHED')::int, 0)
               || ' · Call, no outcome: ' || coalesce((v_counts ->> 'CALL_NO_OUTCOME')::int, 0)
               || ' · Callback: ' || coalesce((v_counts ->> 'CALLBACK')::int, 0)
               || ' · Follow-up: ' || coalesce((v_counts ->> 'FOLLOWUP_DUE')::int, 0),
               '/dashboard/recruiting', 'normal', v_counts);
    insert into public.recruit_sla_push_log (kind, owner_user_id, channel, notification_id, counts, settled_at, settle_note)
    values ('digest', r.uid, 'inbox', v_nid, v_counts, now(), case when v_nid is null then 'inbox_emit_returned_null' else 'stored' end);
    v_sent_inbox := v_sent_inbox + 1;

    -- PKG2 (N5): the same digest by EMAIL, once per owner per Phoenix day, only to an owner who has rows in the
    -- queue and passes fn_recruit_owner_email_ok (active, unsuspended, unbanned, in the recruit-owner pool). Names:
    -- first names of recruits who applied since go-live with no human contact (up to 10). The pre-go-live backlog is
    -- a count only.
    select coalesce(sum((value)::int), 0) into v_owner_total from jsonb_each_text(v_counts);
    continue when v_owner_total = 0 or not public.fn_recruit_owner_email_ok(r.uid);
    select count(*) filter (where q.post_deploy), count(*) filter (where not q.post_deploy)
      into v_new_n, v_backlog_n
      from public.v_recruit_sla_queue q
     where q.owner_user_id = r.uid and q.sla_state = 'NEW_UNTOUCHED';
    select coalesce(array_agg(z.nm order by z.created_at desc), '{}'::text[]) into v_names
      from (select q.created_at,
                   coalesce(nullif(split_part(btrim(coalesce(q.first_name, '')), ' ', 1), ''), 'A recruit')
                   || ' (' || coalesce(q.license_status, 'unknown') || ', ' || coalesce(nullif(btrim(q.state), ''), '?') || ')' as nm
              from public.v_recruit_sla_queue q
             where q.owner_user_id = r.uid and q.sla_state = 'NEW_UNTOUCHED' and q.post_deploy
             order by q.created_at desc
             limit 10) z;
    v_mail := 'Your recruit queue today: ' || v_owner_total || ' need a human.' || E'\n\n'
           || 'New since go-live, no human contact: ' || coalesce(v_new_n, 0)
           || case when cardinality(v_names) > 0 then ' (' || array_to_string(v_names, ', ') || ')' else '' end || E'\n'
           || 'Older untouched (before go-live): ' || coalesce(v_backlog_n, 0) || E'\n'
           || 'Call ended, no outcome: ' || coalesce((v_counts ->> 'CALL_NO_OUTCOME')::int, 0) || E'\n'
           || 'Callback due: ' || coalesce((v_counts ->> 'CALLBACK')::int, 0) || E'\n'
           || 'Follow-up due: ' || coalesce((v_counts ->> 'FOLLOWUP_DUE')::int, 0) || E'\n\n'
           || 'Open the recruiting queue: ' || c_link;
    v_out := public.fn_hire_lane_email_enqueue(
      'recruit_digest',
      'recruit_digest:' || r.uid::text || ':' || to_char(now() at time zone 'America/Phoenix', 'YYYY-MM-DD'),
      r.uid, null,
      'Your recruit queue today: ' || v_owner_total || ' need a human',
      v_mail,
      '<p>' || replace(public.fn_pkg2_html_escape(replace(v_mail, E'\n\nOpen the recruiting queue: ' || c_link, '')), E'\n', '<br>') || '</p>'
        || '<p><a href="' || c_link || '">Open the recruiting queue</a></p>',
      null, null, v_counts);
    if v_out is not null then v_sent_email := v_sent_email + 1; end if;
  end loop;

  return jsonb_build_object('digest_log_id', v_log, 'total', v_total, 'backlog_pre_cutoff', v_backlog,
                            'new_stalls', v_stalls, 'inbox_digests', v_sent_inbox, 'email_digests', v_sent_email, 'at', now());
end $$;
