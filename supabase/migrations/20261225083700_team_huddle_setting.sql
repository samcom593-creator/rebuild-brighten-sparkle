-- MP-316 (2026-12-25): one fact for the team huddle.
-- The screens disagreed: Home said Monday 10:00 AM Central in Slack #general, the welcome page said Discord.
-- The owner's two sources disagree on the days: his written rule of 2026-12-08
-- (supabase/functions/send-licensing-instructions/index.ts) says Monday, his calendar says Monday to Saturday.
-- Until he answers, this seeds only what both say: Monday, 10:00 AM Central, in Slack, camera on. The app
-- renders every agent-facing mention from this one setting (src/lib/teamHuddle.ts, src/hooks/useTeamHuddle.ts)
-- and falls back to the same value when the row is missing or malformed. When he answers, update this row;
-- no deploy is needed.
--
-- Shape (JSON text in system_settings.value):
--   days       ISO weekdays, 1 = Monday ... 7 = Sunday
--   time       start, 24-hour HH:MM, in time_zone
--   time_zone  IANA zone
--   minutes    length
--   place      where, in plain words
--   join_url   https link that opens it, or null (none is known yet)
--   bring      one short line
--
-- The key is not secret-shaped, so the existing "read non-secret system settings" policy lets every signed-in
-- person read it; writes stay admin-only. Insert-if-missing: never overwrite a value someone already set.
insert into public.system_settings (key, value) values
  ('team_huddle', '{"days":[1],"time":"10:00","time_zone":"America/Chicago","minutes":30,"place":"Slack","join_url":null,"bring":"Camera on."}')
on conflict (key) do nothing;
