-- Lane onboarding-comms (finding onboarding-3), 2026-12-19.
-- The Next Step 'hired' stage (licensed hire, cadence hour:6,24,72) had no next_step_step_copy
-- rows, so every step re-sent the stage template "Welcome to Galaxy, your pre-selling course is
-- live": the same welcome at hour 6, 24 and 72, on top of the day-1 first-steps and onboarding
-- video emails (live: 30 hour6 + 40 hour24 + 34 hour72 sent in 30 days), linking the retired
-- apex-financial.org host.
--   1. Drop the hour-6 step: the day-1 emails already welcome the hire that same day.
--   2. Day 2 (hour24) and day 4 (hour72) get their own copy: the 10:00 AM Central weekday huddle
--      in Slack with camera on (Sam 2026-12-18, per the Google Calendar series), training, a
--      role-play, the first calling block, this weekend's session and the Monday huddle.
-- Links are galaxyfinancial.org. The dispatcher already strips the dead "reply STOP" mailto and
-- pins reply_to; these bodies never carry it.
-- Idempotent: an UPDATE guarded on the old value and upserts keyed on (stage_key, step_key).
-- Sends nothing and enqueues nothing: the sweep picks up the new copy at each person's next
-- natural step, and the send gate still allows one next-step email per person per local day.

update public.next_step_stages
   set reminder_cadence = 'hour:24,72',
       updated_at = now()
 where stage_key = 'hired'
   and reminder_cadence = 'hour:6,24,72';

insert into public.next_step_step_copy (stage_key, step_key, email_subject, email_body, notes, updated_at)
values
(
  'hired', 'hour24',
  '{{first_name}}, day 2: see you at the 10:00 huddle',
  '<p>{{first_name}},</p>'
  || '<p>Day 2 at Galaxy. Two habits for this week:</p>'
  || '<ul>'
  || '<li>Join the team huddle every weekday at 10:00 AM Central, in Slack, camera on.</li>'
  || '<li>Go straight into your next training videos after it.</li>'
  || '</ul>'
  || '<p><a href="https://galaxyfinancial.org/dashboard/training/sales-course">Open my training</a></p>'
  || '<p>Not in Slack yet? Your invite is on your <a href="https://galaxyfinancial.org/dashboard/getting-started">Getting Started page</a>.</p>'
  || '<p>Sam</p>'
  || E'\n<hr style="margin:24px 0;border:none;border-top:1px solid #e5e7eb"/>\n'
  || '<p style="font-size:11px;color:#6b7280;line-height:1.5">Galaxy Financial · Recruiting Communications<br/>You received this because you joined Galaxy Financial. You can <a href="https://xrzweoneiieddzxogewk.supabase.co/functions/v1/unsubscribe?u={{email}}" style="color:#6b7280">unsubscribe</a> at any time.<br/>Galaxy Financial, a brand of Apex Financial Empire LLC, 30 North Gould Street, Sheridan, WY 82801</p>',
  'Licensed hire, day 2 (onboarding-3, 2026-12-19). Replaces the repeated stage welcome.',
  now()
),
(
  'hired', 'hour72',
  '{{first_name}}, your first-week plan',
  '<p>{{first_name}},</p>'
  || '<p>Here is how to finish your first week strong:</p>'
  || '<ol>'
  || '<li>Run a role-play with your manager or a teammate. Say the opening and the close out loud.</li>'
  || '<li>Ask your manager in Slack what your first calling block looks like.</li>'
  || '<li>Ask in Slack for this weekend''s training session and join it.</li>'
  || '<li>Be on the Monday team huddle at 10:00 AM Central, in Slack, camera on.</li>'
  || '</ol>'
  || '<p><a href="https://galaxyfinancial.org/dashboard/training/sales-course">Keep going in training</a></p>'
  || '<p>Sam</p>'
  || E'\n<hr style="margin:24px 0;border:none;border-top:1px solid #e5e7eb"/>\n'
  || '<p style="font-size:11px;color:#6b7280;line-height:1.5">Galaxy Financial · Recruiting Communications<br/>You received this because you joined Galaxy Financial. You can <a href="https://xrzweoneiieddzxogewk.supabase.co/functions/v1/unsubscribe?u={{email}}" style="color:#6b7280">unsubscribe</a> at any time.<br/>Galaxy Financial, a brand of Apex Financial Empire LLC, 30 North Gould Street, Sheridan, WY 82801</p>',
  'Licensed hire, day 4 (onboarding-3, 2026-12-19): role-play, first calling block, weekend session, Monday huddle.',
  now()
)
on conflict (stage_key, step_key) do update
  set email_subject = excluded.email_subject,
      email_body = excluded.email_body,
      notes = excluded.notes,
      updated_at = now();
