-- Sam 2026-12-09: when a policy goes from pending to issued/active with the carrier (the
-- Policy book on Finances), congratulate every agent on it in Slack. Slack only.
-- Names and counts. Never a client, a policy number or a dollar amount.

create table if not exists public.policy_congrats_state (
  id integer primary key default 1 check (id = 1),
  last_event_id bigint not null,
  pending_request_id bigint,
  pending_through_id bigint,
  pending_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.policy_congrats_state enable row level security;
revoke all on public.policy_congrats_state from anon, authenticated;

-- First post is this week's roll call: everything issued since Monday 2026-12-07.
insert into public.policy_congrats_state (id, last_event_id)
select 1, coalesce(max(id), 0) from public.carrier_book_status_events
where created_at < timestamptz '2026-12-07 00:00 America/Phoenix'
on conflict (id) do nothing;

create or replace function public.fn_post_policy_issued_congrats()
returns text
language plpgsql security definer set search_path to 'public'
as $function$
declare
  s public.policy_congrats_state%rowtype;
  r record;
  v_channel text;
  v_hour integer := extract(hour from now() at time zone 'America/Phoenix');
  v_through bigint;
  v_people text;
  v_count integer;
  v_text text;
  v_req bigint;
begin
  select * into s from public.policy_congrats_state where id = 1 for update;
  if not found then return 'no state'; end if;

  -- Settle the last post before sending another. The cursor only moves on a confirmed delivery.
  if s.pending_request_id is not null then
    select status_code, content, timed_out, error_msg into r from net._http_response where id = s.pending_request_id;
    if found and r.status_code = 200 and coalesce(r.content, '') ~ '"ok"\s*:\s*true' then
      update public.policy_congrats_state
         set last_event_id = s.pending_through_id, pending_request_id = null, pending_through_id = null, pending_at = null, updated_at = now()
       where id = 1;
      insert into public.automation_run_log(job_name, status, error, created_at)
      values ('policy_issued_congrats', 'ok', 'delivered through event ' || s.pending_through_id, now());
      s.last_event_id := s.pending_through_id;
    elsif found or s.pending_at < now() - interval '15 minutes' then
      update public.policy_congrats_state
         set pending_request_id = null, pending_through_id = null, pending_at = null, updated_at = now() where id = 1;
      insert into public.automation_run_log(job_name, status, error, created_at)
      values ('policy_issued_congrats', 'error',
              'post not confirmed, will retry: ' || coalesce(r.status_code::text, 'no response') || ' ' || left(coalesce(r.error_msg, r.content, ''), 200), now());
      return 'retry next run';
    else
      return 'waiting on delivery';
    end if;
  end if;

  if v_hour < 7 or v_hour >= 19 then return 'outside posting hours'; end if;

  select count(*), min(channel_name) into v_count, v_channel
  from public.messaging_destinations where purpose = 'announcements' and is_enabled;
  if v_count <> 1 then
    insert into public.automation_run_log(job_name, status, error, created_at)
    values ('policy_issued_congrats', 'error', 'expected 1 enabled announcements destination, found ' || v_count, now());
    return 'no channel';
  end if;

  with issued as (
    select e.id, coalesce(p.agent_id, (select x.agent_id from public.fn_carrier_resolve_agent(p.agent_npn, p.agent_name) x limit 1)) as agent_id
    from public.carrier_book_status_events e
    join public.carrier_book_policies p on p.carrier = e.carrier and p.policy_key = e.policy_key
    where e.id > s.last_event_id and e.from_bucket = 'pending' and e.to_bucket = 'active'
  ), people as (
    select a.id, btrim(a.display_name) as name, count(*) as policies,
           (public.fn_policy_slack_agent(a.id, a.display_name) ->> 'slackUserId') as slack_id
    from issued i join public.agents a on a.id = i.agent_id
    where nullif(btrim(a.display_name), '') is not null and a.status::text = 'active' and not coalesce(a.is_deactivated, false)
    group by a.id, a.display_name
  )
  select (select max(id) from issued),
         (select count(*) from people),
         (select string_agg('• ' || case when slack_id is not null then '<@' || slack_id || '>' else '*' || name || '*' end
                            || case when policies > 1 then '  ·  ' || policies || ' policies' else '' end,
                            E'\n' order by policies desc, name) from people)
    into v_through, v_count, v_people;

  if v_through is null then return 'nothing new'; end if;
  if v_count = 0 then
    update public.policy_congrats_state set last_event_id = v_through, updated_at = now() where id = 1;
    return 'no named agents';
  end if;

  v_text := '🎉 *Congrats! Policies issued and in force.*' || E'\n' || v_people || E'\n'
         || 'Issued business is the business that pays. Keep stacking.';

  select net.http_post(
    url := 'https://xrzweoneiieddzxogewk.supabase.co/functions/v1/slack-announce',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'apex_bot_token' limit 1),
      'Content-Type', 'application/json'),
    body := jsonb_build_object('channel', v_channel, 'text', v_text),
    timeout_milliseconds := 30000
  ) into v_req;

  update public.policy_congrats_state
     set pending_request_id = v_req, pending_through_id = v_through, pending_at = now(), updated_at = now() where id = 1;
  return 'dispatched ' || v_count || ' agents through event ' || v_through;
exception when others then
  insert into public.automation_run_log(job_name, status, error, created_at)
  values ('policy_issued_congrats', 'error', sqlerrm, now());
  return 'error';
end
$function$;

revoke all on function public.fn_post_policy_issued_congrats() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'galaxy-policy-issued-congrats';
select cron.schedule('galaxy-policy-issued-congrats', '3-59/10 * * * *', $$select public.fn_post_policy_issued_congrats()$$);
