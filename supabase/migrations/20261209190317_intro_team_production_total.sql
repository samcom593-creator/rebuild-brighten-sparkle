-- Sam, 2026-12-09, about the sign-in leaderboard intro: "it's showing 16K, it should show 26K ... every public
-- leaderboard should add that. But just say team production."
--
-- The intro used to add up the producers' rows in the browser, so it was the one shared board that did not
-- carry the team adjustment the leaderboard, the live board and the hype bar already show
-- (20261208024000_team_production_plus_10k.sql). The headline now comes from the server: the same
-- team_policy_totals() figure for that day plus the same 10000, returned as team_total / team_deals.
-- The app prints it under the one label "Team production".
create or replace function public.get_daily_production_spotlight()
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout = '5s' as $fn$
declare
  v_today date := (now() at time zone 'America/Phoenix')::date;
  v_day date;
  v_snapshot jsonb;
  v_team record;
begin
  if auth.uid() is null then raise exception 'Sign in to see the production spotlight' using errcode = '42501'; end if;
  select max(posted_date) into v_day
  from public.v_production_canonical
  where posted_date >= v_today - 7 and posted_date < v_today
    and annual_premium > 0 and agent_id is not null and origin is distinct from 'external_daily_gap';
  if v_day is null then return null; end if;
  v_snapshot := galaxy_operations.production_recognition_report(v_day, false, case when public.leaderboard_viewer_is_teammate() then null else 1 end);
  if jsonb_array_length(v_snapshot->'producers') = 0 then return null; end if;
  select * into v_team from galaxy_operations.team_policy_totals(v_day, v_day + 1);
  return jsonb_build_object('show_on',v_today,'day',v_day,'producer',v_snapshot->'producers'->0,
    'leaders', (select jsonb_agg(item - 'photo_url' order by ord) from jsonb_array_elements(v_snapshot->'producers') with ordinality as r(item,ord)),
    'team_total', v_team.posted_ap + 10000,
    'team_deals', v_team.team_deals);
end;
$fn$;
revoke all on function public.get_daily_production_spotlight() from public, anon, authenticated;
grant execute on function public.get_daily_production_spotlight() to authenticated;
