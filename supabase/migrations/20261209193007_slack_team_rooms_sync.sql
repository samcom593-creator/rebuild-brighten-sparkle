-- Sam 2026-12-09: "Make sure all agents are inside that Slack for all announcements."
-- Every hour, put every member of the team Slack into #general and #announcements
-- (the rooms with purpose general_licensed / announcements). The slack-admin function
-- logs each run to automation_run_log as slack_team_rooms_sync.
select cron.unschedule(jobid) from cron.job where jobname = 'galaxy-slack-team-rooms-sync';
select cron.schedule('galaxy-slack-team-rooms-sync', '17 * * * *', $$
  select net.http_post(
    url := 'https://xrzweoneiieddzxogewk.supabase.co/functions/v1/slack-admin',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'apex_bot_token' limit 1),
      'Content-Type', 'application/json'),
    body := jsonb_build_object('action', 'sync_members'),
    timeout_milliseconds := 60000)
$$);
