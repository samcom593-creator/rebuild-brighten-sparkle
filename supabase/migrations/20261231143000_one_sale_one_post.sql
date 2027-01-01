-- One sale is one post per room. Each sale queued deal.posted AND a daily
-- leaderboard for the same Slack and Discord rooms; the leaderboard already
-- names the sale, its premium and the first deal of the day. The gate captures
-- boards just before it calls the dispatcher, so a sale post whose board exists
-- is retired in between. No board, or a channel whose last board did not go
-- out: the sale post is left alone and still delivers.
-- The deal.posted row itself must keep being queued: the agent win channels and
-- fn_is_first_slack_deal_today() both read its insert.
create function galaxy_operations.retire_board_covered_sales()
returns integer language plpgsql set search_path = '' as $$
declare
  retired integer;
begin
  update public.outbox_events e
  set status='cancelled_retired', processed_at=now(), updated_at=now(),
      last_error_redacted='Covered by the daily leaderboard post for the same sale'
  where e.event_type='deal.posted' and e.destination in ('slack','discord')
    and e.aggregate_type='deal' and e.status='pending' and e.attempts=0
    and exists (
      select 1 from galaxy_operations.deal_boards b
      where b.publish_board
        and b.day=(e.created_at at time zone 'America/Phoenix')::date
        and (b.source_key=encode(sha256(convert_to(e.aggregate_id::text,'UTF8')),'hex')
          -- The carrier's copy of a sale can reach the board under its own key.
          or b.policy_key=(
            select encode(sha256(convert_to(lower(btrim(c.name))||'|'||lower(btrim(d.policy_number)),'UTF8')),'hex')
            from public.deals d join public.carriers c on c.id=d.carrier_id
            where d.id=e.aggregate_id and nullif(btrim(d.policy_number),'') is not null
              and nullif(btrim(c.name),'') is not null))
    )
    and coalesce((
      select o.status in ('pending','processing','delivered') and not
        (o.status<>'delivered' and o.created_at<now()-interval '10 minutes')
      from public.outbox_events o
      where o.event_type='production.daily_leaderboard' and o.destination=e.destination
      order by o.created_at desc limit 1), false);
  get diagnostics retired = row_count;
  return retired;
end;
$$;
revoke all on function galaxy_operations.retire_board_covered_sales() from public, anon, authenticated;

create or replace function public.run_apex_outbox_dispatch_if_pending()
returns uuid language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare
  v_log_id uuid;
begin
  -- One cron owns the gate today, but the lock keeps a manual overlap from
  -- launching a second dispatcher for the same visible work.
  if not pg_try_advisory_xact_lock(hashtextextended('apex-outbox-pending-gate', 0)) then
    return null;
  end if;

  -- Carrier-only production can arrive while the outbox is empty. Discover it
  -- before deciding whether to invoke the dispatcher. Already queued work still
  -- dispatches if recognition is temporarily unavailable.
  begin
    perform public.queue_daily_deal_boards();
  exception when others then
    raise warning 'Daily leaderboard capture failed [%]: %', SQLSTATE, SQLERRM;
  end;

  -- Its own block: a failure here must not undo the boards above.
  begin
    perform galaxy_operations.retire_board_covered_sales();
  exception when others then
    raise warning 'Covered sale posts not retired [%]: %', SQLSTATE, SQLERRM;
  end;

  if not exists (
    select 1
    from public.outbox_events oe
    where (
      oe.status in ('pending', 'failed')
      or (oe.status = 'processing' and oe.locked_at < now() - interval '10 minutes')
    )
      and oe.available_at <= now()
      and oe.attempts < 5
  ) then
    return null;
  end if;

  v_log_id := public.run_automation_job(
    'apex-outbox-dispatcher',
    'apex-outbox-dispatcher',
    '{"limit":20}'::jsonb
  );
  return v_log_id;
end
$$;
