begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';

-- Storage authorizes outside the REST pre-request hook. Course films are public assets.
drop policy if exists require_course_workspace on storage.objects;
create policy require_course_workspace on storage.objects as restrictive for all to authenticated
  using ((select public.galaxy_workspace_admitted()))
  with check ((select public.galaxy_workspace_admitted()));

do $$
declare r record;
begin
  for r in select distinct p.schemaname, p.tablename from pg_publication_tables p
    where p.pubname='supabase_realtime' and p.schemaname='public'
    and not exists(select 1 from pg_policies pol where pol.schemaname=p.schemaname
      and pol.tablename=p.tablename and pol.policyname='team_workspace_admission')
  loop
    execute format('create policy team_workspace_admission on %I.%I as restrictive for select to authenticated using ((select public.galaxy_workspace_admitted()))', r.schemaname,r.tablename);
  end loop;
  if to_regclass('realtime.messages') is not null then
    drop policy if exists require_course_workspace on realtime.messages;
    create policy require_course_workspace on realtime.messages as restrictive for all to authenticated
      using ((select public.galaxy_workspace_admitted())) with check ((select public.galaxy_workspace_admitted()));
  end if;
end $$;

-- Verify the calendar token owner's receipts without changing the worker's JWT.
create or replace function public.galaxy_worker_workspace_admitted(p_user uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  roots uuid[];
  root public.agents%rowtype;
  track text;
begin
  if p_user is null or not exists(select 1 from auth.users u where u.id=p_user)
     or public.fn_user_login_blocked(p_user) or public.fn_user_is_suspended(p_user)
     or galaxy_operations.workspace_membership(p_user) is null
     or not galaxy_operations.free_sales_course_completed(p_user) then
    return false;
  end if;

  -- Apply the same canonical-family checks as personal_task_identity() for the supplied owner.
  select array_agg(distinct coalesce(nullif(a.canonical_agent_id,a.id),a.id)) into roots
    from public.agents a where a.user_id=p_user;
  if roots is not null then
    if cardinality(roots)<>1 then return false; end if;
    select a.* into root from public.agents a where a.id=roots[1];
    if not found or coalesce(root.canonical_agent_id,root.id)<>root.id
       or coalesce(root.status::text,'') not in ('active','pending')
       or coalesce(root.is_inactive,false) or coalesce(root.is_deactivated,false)
       or public.fn_agent_is_suspended(root.id)
       or (select count(*) from public.agents a where coalesce(nullif(a.canonical_agent_id,a.id),a.id)=root.id) not between 1 and 200 then
      return false;
    end if;
    track := case when root.license_status::text='licensed' then 'licensed' else 'unlicensed' end;
  else
    -- Staff without an agent row follow the track on their most recent confirmed-email application.
    select case when a.license_status::text='licensed' or a.license_progress::text='licensed'
                then 'licensed' else 'unlicensed' end into track
      from auth.users u join public.applications a on lower(a.email)=lower(u.email)
      where u.id=p_user and u.email_confirmed_at is not null order by a.created_at desc,a.id limit 1;
    track := coalesce(track,'unlicensed');
  end if;
  return not exists(select 1 from galaxy_operations.next_required_orientation(p_user,track));
end $$;
revoke all on function public.galaxy_worker_workspace_admitted(uuid) from public,anon,authenticated;
grant execute on function public.galaxy_worker_workspace_admitted(uuid) to service_role;

create or replace function public.galaxy_calendar_feed_owner(p_token text)
returns uuid language sql stable security definer set search_path='' as $$
  select t.user_id from public.ics_feed_tokens t
  where t.token=p_token and public.galaxy_worker_workspace_admitted(t.user_id)
$$;
revoke all on function public.galaxy_calendar_feed_owner(text) from public,anon,authenticated;
grant execute on function public.galaxy_calendar_feed_owner(text) to service_role;

-- The scheduled ReadyMode pull uses the private worker credential.
create or replace function public.run_readymode_sync_if_due()
returns bigint
language plpgsql
security definer
set search_path = public, net, extensions
as $function$
declare
  v_last_nonempty timestamptz;
  v_last_direct_attempt timestamptz;
  v_request_id bigint;
begin
  select
    max(started_at) filter (where status = 'ok' and coalesce(pulled_count, 0) > 0),
    max(started_at) filter (
      where error_message is null
         or error_message not like 'ReadyMode ingest dark;%'
    )
  into v_last_nonempty, v_last_direct_attempt
  from public.readymode_sync_log;

  if (v_last_nonempty is null or v_last_nonempty < now() - interval '2 hours')
     and v_last_direct_attempt is not null
     and v_last_direct_attempt > now() - interval '55 minutes' then
    return null;
  end if;

  v_request_id := net.http_post(
    url := 'https://xrzweoneiieddzxogewk.supabase.co/functions/v1/readymode-sync',
    headers := jsonb_build_object('Content-Type','application/json','Authorization',public.fn_edge_auth_header()),
    body := jsonb_build_object('source', 'pg_cron', 'max_pages', 12),
    timeout_milliseconds := 20000
  );
  return v_request_id;
end
$function$;

-- Replace the credential only on the legacy named schedule that used the bot token.
do $$
declare j record; new_command text;
begin
  for j in select jobid,command from cron.job where jobname='apex-daily-churn-check'
    and position('functions/v1/check-churn-risk' in command)>0
    and position('apex_bot_token' in command)>0
  loop
    new_command := replace(j.command,
      $old$'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='apex_bot_token' LIMIT 1)$old$,
      'public.fn_edge_auth_header()');
    if new_command=j.command then raise exception 'Unrecognized worker credential in the churn schedule'; end if;
    perform cron.alter_job(j.jobid, command := new_command);
  end loop;
end $$;
create table if not exists galaxy_operations.training_course_delivery_receipts (
  delivery_key text primary key,
  provider_id text not null,
  sent_at timestamptz not null default now()
);
alter table galaxy_operations.training_course_delivery_receipts enable row level security;
revoke all on galaxy_operations.training_course_delivery_receipts from public,anon,authenticated;
create or replace function public.galaxy_course_delivery_receipt(p_key text,p_provider_id text default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_provider_id is not null then
    insert into galaxy_operations.training_course_delivery_receipts(delivery_key,provider_id)
      values(p_key,p_provider_id) on conflict do nothing;
  end if;
  return exists(select 1 from galaxy_operations.training_course_delivery_receipts where delivery_key=p_key);
end $$;
revoke all on function public.galaxy_course_delivery_receipt(text,text) from public,anon,authenticated;
grant execute on function public.galaxy_course_delivery_receipt(text,text) to service_role;
notify pgrst,'reload schema';
commit;
