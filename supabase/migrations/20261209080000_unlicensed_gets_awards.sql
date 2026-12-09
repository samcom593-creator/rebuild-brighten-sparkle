-- Sam, 2026-12-08: unlicensed prospects sit in #unlicensed "where all the awards and achievements are pushed".
-- #unlicensed already received deal.posted, production.first_deal, agent.hired and licensing milestones.
-- This adds the award/achievement posts that only went to #apex-sales-wins: personal records, month-to-date
-- milestones, the daily leaderboard and the weekly leaderboard. Same template, same installation.
-- Applied live by hand 2026-12-09 00:10 Phoenix; this file re-runs safely (insert only where missing).
insert into public.messaging_route_rules (installation_id, event_type, destination_id, audience_scope, hierarchy_rule,
  template_version, priority, quiet_hours_timezone, batch_policy, is_enabled)
select s.installation_id, s.event_type, '50f541c1-f9ae-447c-a6ec-240d84a3ac76'::uuid, s.audience_scope, s.hierarchy_rule,
  s.template_version, 5, s.quiet_hours_timezone, s.batch_policy, true
from public.messaging_route_rules s
where s.destination_id = '3495845d-9b3d-4f5c-a5ea-ab9ff8baba44'::uuid and s.is_enabled
  and s.event_type in ('production.personal_record', 'production.mtd_milestone', 'leaderboard.weekly', 'production.daily_leaderboard')
  and not exists (
    select 1 from public.messaging_route_rules x
    where x.destination_id = '50f541c1-f9ae-447c-a6ec-240d84a3ac76'::uuid and x.event_type = s.event_type
  );
