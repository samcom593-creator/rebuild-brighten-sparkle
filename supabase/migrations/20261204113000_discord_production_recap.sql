-- Read the same authorized roster used to render the daily awards and the existing
-- message receipt. The channel can revise its own original graphic without reposting.
create or replace function public.production_discord_recap(p_day date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with report as (
    select galaxy_operations.production_recognition_report(p_day, false, null) as data
  )
  select jsonb_build_object(
    'messageId', (select d.provider_message_id from galaxy_operations.production_poster_delivery d
                  where d.production_day=p_day and d.delivered_at is not null),
    'teamDeals', (select count(distinct c.source_key) from jsonb_to_recordset(galaxy_operations.deal_board_credits(p_day)) c(source_key text)),
    'totalAP', (report.data->>'total_ap')::numeric, 'leaders', coalesce(report.data->'producers','[]'::jsonb)
  ) from report;
$$;
revoke all on function public.production_discord_recap(date) from public, anon, authenticated;
grant execute on function public.production_discord_recap(date) to service_role;
