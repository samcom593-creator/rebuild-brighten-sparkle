-- Week-one huddle reminders (Sam 2026-12-18 directive 8: midweek hires carried into Monday ready to go).
--
-- Measured 2026-12-19: 65% of hires land Tue-Thu; monday_starter_notifications has never sent a starter
-- email (it reads agent_start_plans, 1 row ever), so a Wednesday hire hears nothing from the weekend
-- until the Monday huddle. 7 agents would get the first Sunday reminder (hires 12-14..12-17, 4 licensed).
--
-- Two touches for every agent hired in the last 7 days:
--   * Sunday 6:00 PM Central: "Monday starts at 10:00 AM Central" (huddle, check in first, first block).
--   * Monday 9:00 AM Central: "Huddle in one hour".
-- Each goes out as an in-app notification (fn_emit_inbox_notification) and an email through the
-- receipted hire-lane email pipeline (fn_hire_lane_email_enqueue: unsubscribe, suspension and ban gates,
-- then fn_hire_lane_email_dispatch every 5 minutes). SMS is deliberately not used: 99.6% of SMS sends are
-- skipped for want of a carrier.
--
-- Safety:
--   * Deduped per agent per day by galaxy_operations.week_one_rhythm_log (primary key agent_id, day) and
--     by the email dedupe key.
--   * Only active agents of the Galaxy workspace (galaxy_operations.workspace_membership), not banned,
--     not suspended, and not opted out (Settings "Morning check-in and huddle reminders" =
--     notification_prefs.morning_huddle).
--   * Nothing is sent by this migration. The cron runs hourly and the function acts only inside the
--     Sunday 18:00 and Monday 09:00 Central hours, so the first send is the next natural slot.
--   * No rows are deleted.

create table if not exists galaxy_operations.week_one_rhythm_log (
  agent_id uuid not null references public.agents(id) on delete cascade,
  day date not null,
  slot text not null check (slot in ('sunday_evening', 'monday_morning')),
  user_id uuid not null,
  notification_id uuid,
  email_id uuid,
  email_error text,
  created_at timestamptz not null default now(),
  primary key (agent_id, day)
);
alter table galaxy_operations.week_one_rhythm_log enable row level security;
revoke all on table galaxy_operations.week_one_rhythm_log from public, anon, authenticated;

-- The hire-lane email kinds as of 2026-12-19 (pg_get_constraintdef) plus rhythm_week_one.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.hire_lane_email_outbox'::regclass
       and conname = 'hire_lane_email_outbox_kind_check'
       and pg_get_constraintdef(oid) like '%rhythm_week_one%'
  ) then
    alter table public.hire_lane_email_outbox drop constraint if exists hire_lane_email_outbox_kind_check;
    alter table public.hire_lane_email_outbox add constraint hire_lane_email_outbox_kind_check
      check (kind = any (array['starter_pack', 'contracting_request', 'recruit_page', 'recruit_digest',
        'morning_leads', 'license_state_ask', 'recruit_license_owner', 'recruit_license_call',
        'recruit_license_contracting', 'rhythm_week_one']::text[]));
  end if;
end $$;

create or replace function galaxy_operations.week_one_rhythm_tick(
  p_dry_run boolean default true, p_now timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_local timestamp := p_now at time zone 'America/Chicago';
  v_dow int := extract(dow from v_local)::int;
  v_hour int := extract(hour from v_local)::int;
  v_day date := v_local::date;
  v_slot text;
  v_huddle text;
  v_invite text;
  v_app text := 'https://galaxyfinancial.org/dashboard';
  r record;
  v_name text;
  v_next text;
  v_subject text; v_text text; v_html text; v_title text; v_body text;
  v_notif uuid; v_email uuid; v_err text;
  v_sent int := 0;
  v_plan jsonb := '[]'::jsonb;
begin
  v_slot := case when v_dow = 0 and v_hour = 18 then 'sunday_evening'
                 when v_dow = 1 and v_hour = 9 then 'monday_morning' end;
  if v_slot is null then
    return jsonb_build_object('skipped', 'not a reminder slot', 'local', v_local);
  end if;

  v_huddle := coalesce((select nullif(btrim(s.value), '') from public.system_settings s where s.key = 'team_huddle_url'),
                       'https://apex-financial-co.slack.com/archives/C0BSRRNVC2V');
  v_invite := (select nullif(btrim(s.value), '') from public.system_settings s where s.key = 'slack_community_invite_url');

  for r in
    select distinct on (a.id) a.id as agent_id, a.user_id,
           nullif(split_part(btrim(coalesce(a.display_name, '')), ' ', 1), '') as first_name,
           coalesce(a.license_status::text, '') = 'licensed' as licensed
      from galaxy_operations.verified_agent_hire_dates h
      join public.agents a on a.id = h.agent_id
      left join public.notification_prefs np on np.user_id = a.user_id
     where h.hire_day > v_day - 7 and h.hire_day <= v_day
       and a.user_id is not null
       and coalesce(a.account_mode, 'agent') = 'agent'
       and a.status::text = 'active' and not coalesce(a.is_deactivated, false) and not coalesce(a.is_inactive, false)
       and (a.canonical_agent_id is null or a.canonical_agent_id = a.id)
       and galaxy_operations.workspace_membership(a.user_id) is not null
       and public.fn_user_login_blocked(a.user_id) is not true
       and public.fn_user_is_suspended(a.user_id) is not true
       and public.fn_agent_is_suspended(a.id) is not true
       and coalesce(np.morning_huddle, true)
       and not exists (select 1 from galaxy_operations.week_one_rhythm_log l where l.agent_id = a.id and l.day = v_day)
     order by a.id
  loop
    if p_dry_run then
      v_plan := v_plan || jsonb_build_array(jsonb_build_object('agent_id', r.agent_id, 'slot', v_slot));
      continue;
    end if;

    insert into galaxy_operations.week_one_rhythm_log (agent_id, day, slot, user_id)
    values (r.agent_id, v_day, v_slot, r.user_id)
    on conflict (agent_id, day) do nothing;
    if not found then continue; end if;

    v_name := replace(replace(replace(coalesce(r.first_name, 'there'), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
    v_next := case when r.licensed then 'one training lesson, then a dial block'
                   else 'one study block on your licensing path' end;

    if v_slot = 'sunday_evening' then
      v_title := 'Monday huddle: 10:00 AM Central in Slack';
      v_body := 'Check in on Galaxy before the huddle and set your targets. Camera on, be a few minutes early.';
      v_subject := 'Monday starts at 10:00 AM Central';
      v_text := 'Hi ' || coalesce(r.first_name, 'there') || ',' || chr(10) || chr(10)
        || 'Tomorrow is Monday. Here is how to start your week strong:' || chr(10) || chr(10)
        || '1. Team huddle at 10:00 AM Central (11:00 AM Eastern), live in Slack #general. Camera on, be a few minutes early. It runs every weekday.' || chr(10)
        || '2. Before the huddle, open Galaxy and check in: set your targets for the day.' || chr(10)
        || '3. Right after: ' || v_next || '.' || chr(10) || chr(10)
        || 'Join the huddle: ' || v_huddle || chr(10)
        || coalesce('Not in Slack yet? Join here: ' || v_invite || chr(10), '')
        || 'Open Galaxy: ' || v_app || chr(10) || chr(10)
        || 'See you there,' || chr(10) || 'Sam';
      v_html := '<p>Hi ' || v_name || ',</p>'
        || '<p>Tomorrow is Monday. Here is how to start your week strong:</p><ol>'
        || '<li>Team huddle at <strong>10:00 AM Central</strong> (11:00 AM Eastern), live in Slack #general. Camera on, be a few minutes early. It runs every weekday.</li>'
        || '<li>Before the huddle, open Galaxy and check in: set your targets for the day.</li>'
        || '<li>Right after: ' || v_next || '.</li></ol>'
        || '<p><a href="' || v_huddle || '">Join the huddle</a>'
        || coalesce(' &middot; <a href="' || v_invite || '">Not in Slack yet? Join here</a>', '')
        || ' &middot; <a href="' || v_app || '">Open Galaxy</a></p>'
        || '<p>See you there,<br>Sam</p>';
    else
      v_title := 'Huddle in one hour: 10:00 AM Central';
      v_body := 'Check in first and set today''s targets, then join the team in Slack #general. Camera on.';
      v_subject := 'Huddle at 10:00 AM Central, one hour from now';
      v_text := 'Good morning ' || coalesce(r.first_name, 'there') || '.' || chr(10) || chr(10)
        || 'The team huddle starts at 10:00 AM Central in Slack #general. Camera on.' || chr(10)
        || 'Check in on Galaxy first and set today''s targets: ' || v_app || chr(10)
        || 'Join the huddle: ' || v_huddle || chr(10) || chr(10)
        || 'Right after: ' || v_next || '.' || chr(10) || chr(10) || 'Sam';
      v_html := '<p>Good morning ' || v_name || '.</p>'
        || '<p>The team huddle starts at <strong>10:00 AM Central</strong> in Slack #general. Camera on.</p>'
        || '<p><a href="' || v_app || '">Check in on Galaxy first</a> and set today''s targets, then '
        || '<a href="' || v_huddle || '">join the huddle</a>.</p>'
        || '<p>Right after: ' || v_next || '.</p><p>Sam</p>';
    end if;

    v_notif := public.fn_emit_inbox_notification(r.user_id, 'rhythm_week_one', v_title, v_body, '/dashboard', 'normal',
      jsonb_build_object('slot', v_slot, 'day', v_day));
    v_email := null; v_err := null;
    begin
      v_email := public.fn_hire_lane_email_enqueue('rhythm_week_one',
        'rhythm_week_one:' || r.agent_id::text || ':' || v_day::text,
        r.user_id, r.agent_id, v_subject, v_text, v_html, null, null, jsonb_build_object('slot', v_slot));
    exception when others then
      v_err := sqlerrm;  -- the in-app notice still stands; the receipt says why the email did not queue
    end;
    update galaxy_operations.week_one_rhythm_log
       set notification_id = v_notif, email_id = v_email, email_error = v_err
     where agent_id = r.agent_id and day = v_day;
    v_sent := v_sent + 1;
  end loop;

  return jsonb_build_object('slot', v_slot, 'day', v_day, 'dry_run', p_dry_run,
    'sent', v_sent, 'would_send', case when p_dry_run then v_plan end);
end $$;
revoke all on function galaxy_operations.week_one_rhythm_tick(boolean, timestamptz) from public, anon, authenticated;

-- Hourly, every day: the function itself decides the slot in Central time, so daylight time needs no
-- second schedule. Outside the two slot hours it returns immediately without reading any agent.
select cron.unschedule(jobid) from cron.job where jobname = 'galaxy-week-one-rhythm';
select cron.schedule('galaxy-week-one-rhythm', '0 * * * *',
  $$select galaxy_operations.week_one_rhythm_tick(false)$$);
