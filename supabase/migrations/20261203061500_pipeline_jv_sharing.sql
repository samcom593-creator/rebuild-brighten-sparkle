-- A JV invitation grants read access to one existing call sheet. Ownership and
-- compensation stay with the writer. A revoked grant also delivers a final
-- Realtime update so an open partner screen drops the record.
create table public.pipeline_deal_shares (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.agentlink_clients(id) on delete cascade,
  recipient_id uuid not null references auth.users(id),
  recipient_agent_id uuid not null references public.agents(id),
  shared_by uuid not null references auth.users(id),
  updated_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  unique(client_id, recipient_id)
);
create index pipeline_shares_recipient on public.pipeline_deal_shares(recipient_id, client_id) where revoked_at is null;
alter table public.pipeline_deal_shares enable row level security;
revoke all on public.pipeline_deal_shares from public,anon,authenticated;
grant select on public.pipeline_deal_shares to authenticated;

create function public.pipeline_my_writer_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  select a.id from public.agents a where a.user_id=(select auth.uid())
    and (select public.galaxy_workspace_admitted())
    and not (select public.fn_user_login_blocked(auth.uid())) and not (select public.fn_user_is_suspended(auth.uid()))
    and a.is_deactivated is not true and a.is_inactive is not true and a.status::text not in ('terminated','inactive')
    and not public.fn_agent_is_suspended(coalesce(a.canonical_agent_id,a.id))
$$;
create function public.pipeline_shared_client_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  select s.client_id from public.pipeline_deal_shares s where s.recipient_id=(select auth.uid())
    and s.recipient_agent_id in (select public.pipeline_my_writer_ids()) and s.revoked_at is null
$$;
create or replace function public.fn_can_access_pipeline_client(p_client_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.agentlink_clients c where c.id=p_client_id
    and ((select public.is_sam()) or c.agent_id in (select public.pipeline_my_writer_ids())))
$$;
create or replace function public.producer_can_access_client(p_client_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select public.fn_can_access_pipeline_client(p_client_id)
$$;

-- The base table includes unfiltered import payloads. Only the field-limited
-- Pipeline view below can add a JV recipient to this table's audience.
drop policy agentlink_clients_book_readers_read on public.agentlink_clients;
alter policy al_clients_admin_or_own_read on public.agentlink_clients
  using ((select public.is_sam()) or agent_id in (select public.pipeline_my_writer_ids()));
alter policy al_clients_admin_write on public.agentlink_clients
  using ((select public.is_sam())) with check ((select public.is_sam()));
alter policy client_pipeline_overrides_read on public.client_pipeline_overrides
  using (client_id in (select id from public.agentlink_clients) or client_id in (select public.pipeline_shared_client_ids()));
alter policy client_pipeline_activity_read on public.client_pipeline_activity
  using (client_id in (select id from public.agentlink_clients) or client_id in (select public.pipeline_shared_client_ids()));

create policy pipeline_share_participant on public.pipeline_deal_shares for select to authenticated using (
  (select public.galaxy_workspace_admitted()) and ((select public.is_sam()) or
  (recipient_id=(select auth.uid()) and recipient_agent_id in (select public.pipeline_my_writer_ids()))
  or client_id in (select id from public.agentlink_clients))
);
alter publication supabase_realtime add table public.pipeline_deal_shares;

create function public.pipeline_selling_agents() returns table(agent_id uuid,name text,agent_code text)
language sql stable security definer set search_path='' as $$
  with posted as materialized (
    select distinct coalesce(m.canonical_agent_id,p.agent_id) as agent_id
    from public.v_production_canonical p left join public.v_agent_canonical_map m on m.agent_id=p.agent_id
    where p.posted_date between (now() at time zone 'America/Phoenix')::date-29 and (now() at time zone 'America/Phoenix')::date
      and p.origin is distinct from 'external_daily_gap'
  )
  select a.id,r.display_name,r.agent_code from public.v_apex_roster r
  join posted p on p.agent_id=r.id join public.agents a on a.id=r.id
  where (exists(select public.pipeline_my_writer_ids()) or (select public.is_sam()))
    and a.user_id is not null and a.user_id<>(select auth.uid())
    and a.status::text='active' and r.license_status::text='licensed'
    and not public.fn_agent_is_suspended(a.id) and not public.fn_user_login_blocked(a.user_id)
    and not public.fn_user_is_suspended(a.user_id)
  order by r.display_name,a.id
$$;

-- Separate idempotency receipts let a lost response be retried without making
-- a second client or silently recreating a share the writer already removed.
create table galaxy_operations.pipeline_share_requests (
  user_id uuid not null, request_id uuid not null, client_id uuid not null references public.agentlink_clients(id) on delete cascade,
  primary key(user_id,request_id)
);
revoke all on galaxy_operations.pipeline_share_requests from public,anon,authenticated;

create function public.pipeline_share_deal(p_agent_id uuid,p_request_id uuid,p_client_id uuid default null,p_new_client jsonb default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare client uuid:=p_client_id; recipient uuid; writer uuid; previous uuid;
begin
  if auth.uid() is null or p_request_id is null or num_nonnulls(p_client_id,p_new_client)<>1 then
    raise exception 'Choose one client to share.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||p_request_id::text,0));
  select r.client_id into previous from galaxy_operations.pipeline_share_requests r
    where r.user_id=auth.uid() and r.request_id=p_request_id;
  if found and public.fn_can_access_pipeline_client(previous) then return previous; end if;
  if client is null then
    if not exists(select public.pipeline_my_writer_ids()) then raise insufficient_privilege; end if;
    client:=public.fn_client_pipeline_create(p_new_client->>'firstName',p_new_client->>'lastName',p_new_client->>'phone',
      p_new_client->>'email',p_new_client->>'street',p_new_client->>'city',p_new_client->>'state',p_new_client->>'zip',
      nullif(p_new_client->>'dob','')::date,p_new_client->>'notes');
  end if;
  select c.agent_id into writer from public.agentlink_clients c where c.id=client for update;
  if not found or not public.fn_can_access_pipeline_client(client) then raise insufficient_privilege; end if;
  select a.user_id into recipient from public.pipeline_selling_agents() s join public.agents a on a.id=s.agent_id
    where s.agent_id=p_agent_id and not exists(select 1 from public.agents w where w.id=writer and w.user_id=a.user_id);
  if recipient is null then raise exception 'Choose a different active selling agent.'; end if;
  insert into public.pipeline_deal_shares(client_id,recipient_id,recipient_agent_id,shared_by)
    values (client,recipient,p_agent_id,auth.uid())
    on conflict(client_id,recipient_id) do update set revoked_at=null,updated_at=clock_timestamp(),
      recipient_agent_id=excluded.recipient_agent_id,shared_by=excluded.shared_by
      where pipeline_deal_shares.revoked_at is not null;
  insert into galaxy_operations.pipeline_share_requests values (auth.uid(),p_request_id,client);
  return client;
end $$;

create function public.pipeline_stop_sharing(p_client_id uuid,p_agent_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.agentlink_clients where id=p_client_id for update;
  if not public.fn_can_access_pipeline_client(p_client_id) then raise insufficient_privilege; end if;
  update public.pipeline_deal_shares set revoked_at=now(),updated_at=clock_timestamp()
    where client_id=p_client_id and recipient_agent_id=p_agent_id and revoked_at is null;
end $$;
create function public.pipeline_jv_partners(p_client_id uuid) returns table(agent_id uuid,name text)
language sql stable security definer set search_path='' as $$
  select a.id,a.display_name from public.pipeline_deal_shares s join public.agents a on a.id=s.recipient_agent_id
  where s.client_id=p_client_id and s.revoked_at is null and public.fn_can_access_pipeline_client(p_client_id)
  order by a.display_name,a.id
$$;

-- Signal changes without publishing client names, answers, or transcripts.
create function galaxy_operations.signal_pipeline_share() returns trigger
language plpgsql security definer set search_path='' as $$
declare client uuid; transferred boolean:=false;
begin
  if tg_table_name='agentlink_clients' then
    client:=new.id; transferred:=new.agent_id is distinct from old.agent_id;
  else
    client:=coalesce(new.client_id,old.client_id);
  end if;
  update public.pipeline_deal_shares set updated_at=clock_timestamp(),revoked_at=case when transferred then now() end
    where client_id=client and revoked_at is null;
  return null;
end $$;
create trigger notify_pipeline_client after update on public.agentlink_clients for each row execute function galaxy_operations.signal_pipeline_share();
create trigger notify_pipeline_override after insert or update or delete on public.client_pipeline_overrides for each row execute function galaxy_operations.signal_pipeline_share();
create trigger notify_pipeline_activity after insert or update or delete on public.client_pipeline_activity for each row execute function galaxy_operations.signal_pipeline_share();
create trigger notify_pipeline_call after insert or update or delete on public.producer_client_call_links for each row execute function galaxy_operations.signal_pipeline_share();

revoke all on function public.pipeline_my_writer_ids(),public.pipeline_shared_client_ids(),public.pipeline_selling_agents(),
 public.pipeline_share_deal(uuid,uuid,uuid,jsonb),public.pipeline_stop_sharing(uuid,uuid),public.pipeline_jv_partners(uuid) from public,anon;
grant execute on function public.pipeline_my_writer_ids(),public.pipeline_shared_client_ids(),public.pipeline_selling_agents(),
 public.pipeline_share_deal(uuid,uuid,uuid,jsonb),public.pipeline_stop_sharing(uuid,uuid),public.pipeline_jv_partners(uuid) to authenticated;

-- Explicit projection keeps future imported columns private by default. The view
-- applies the caller's identity even though the JV cannot select the base row.
create view public.pipeline_visible_clients with (security_barrier=true) as
select
  c.id, c.agent_id, c.insuracloud_pipeline_client_id, c.first_name, c.last_name, c.phone, c.email, c.state,
  c.city, c.zip_code, c.street_address, c.date_of_birth, c.preferred_contact_method, c.best_time_to_call,
  c.client_timezone, c.do_not_call, c.do_not_email, c.do_not_text, c.is_smoker, c.height, c.weight,
  c.born_location, c.pipeline_stage, c.stage_changed_at, c.last_contact_date, c.next_action_date,
  c.callback_date, c.callback_time, c.client_health_score, c.pitch_carrier, c.pitch_price, c.product_sold,
  c.policy_number, c.face_amount, c.policy_start_date, c.policy_review_date, c.earned_income,
  c.pension_income, c.social_security_income, c.other_monthly_income, c.total_monthly_income,
  c.mortgage_payment, c.rent_payment, c.transportation_expense, c.utilities_expense, c.insurance_expense,
  c.other_monthly_expenses, c.total_monthly_expenses, c.monthly_surplus, c.bank_name, c.bank_account_type,
  c.ssn_last4, c.medical_notes, c.physician_name, c.physician_phone, c.physician_address,
  c.employer_occupation, c.employment_status, c.qualified_accounts, c.non_qualified_accounts,
  c.non_qualified_assets, c.total_investable, c.retirement_savings_qualified, c.retirement_age_goal,
  c.retirement_year, c.legacy_estate, c.needs_analysis_completed_at, c.objectives, c.communication_notes,
  c.reminder_notes, c.beneficiary_first_name, c.beneficiary_last_name, c.beneficiary_count,
  c.referred_from_client_first_name, c.referred_from_client_last_name, c.lead_vendor_name,
  c.lead_product_name, c.external_source, c.created_at,
  c.updated_at,c.hostile_language_detected,
  case when (select public.is_sam()) then c.raw_payload end as raw_payload,
  (select public.is_sam()) or c.agent_id in (select public.pipeline_my_writer_ids()) as can_manage,
  exists(select 1 from public.pipeline_deal_shares s where s.client_id=c.id and s.revoked_at is null) as jv_active,
  a.display_name as writer_name
from public.agentlink_clients c left join public.agents a on a.id=c.agent_id
where (select public.is_sam()) or c.agent_id in (select public.pipeline_my_writer_ids())
  or c.id in (select public.pipeline_shared_client_ids());
revoke all on public.pipeline_visible_clients from public,anon,authenticated;
grant select on public.pipeline_visible_clients to authenticated;

-- Client history reuses exact producer and unique-phone matching. A JV can
-- read saved client transcripts, while agency-wide raw provider history is Sam's.
do $patch$
declare def text:=pg_get_functiondef('public.producer_client_calls(uuid,text,timestamptz,text)'::regprocedure);
begin
  if strpos(def,'if not public.producer_can_access_client(p_client_id) then')=0 or
     strpos(def,'v_raw boolean := public.can_view_sold_calls()')=0 then raise exception 'Unexpected call history definition'; end if;
  execute replace(replace(def,'if not public.producer_can_access_client(p_client_id) then',
    'if not public.producer_can_access_client(p_client_id) and p_client_id not in (select public.pipeline_shared_client_ids()) then'),
    'v_raw boolean := public.can_view_sold_calls()', 'v_raw boolean := public.is_sam()');
end $patch$;

-- Reuse the call history's exact matched writer and unambiguous client
-- identity for partner playback. The history tag/save RPCs gate edits separately.
do $patch$
declare def text:=pg_get_functiondef('public.producer_call_matches_client(uuid,uuid)'::regprocedure);
begin
  if strpos(def,'select public.producer_can_access_client(p_client_id) and exists')=0 then raise exception 'Unexpected client matching scope'; end if;
  execute replace(def,'select public.producer_can_access_client(p_client_id) and exists',
    'select (public.producer_can_access_client(p_client_id) or p_client_id in (select public.pipeline_shared_client_ids())) and exists');
end $patch$;
create function public.pipeline_shared_call(p_call_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.pipeline_shared_client_ids() s(client_id)
    where public.producer_call_matches_client(s.client_id,p_call_id))
$$;
revoke all on function public.pipeline_shared_call(uuid) from public,anon;
grant execute on function public.pipeline_shared_call(uuid) to authenticated;

-- Keep curated training playback and personal muted recordings. The raw audio
-- signer and storage policy must independently enforce the same owner check.
do $patch$
declare sig text; def text;
begin
  foreach sig in array array['public.call_audio_for(uuid[])','public.can_play_call_audio(text)'] loop
    def:=pg_get_functiondef(sig::regprocedure);
    if strpos(def,'public.can_view_sold_calls()')=0 then raise exception 'Unexpected audio scope in %',sig; end if;
    if strpos(def,'c.agent_id in (select public.my_additional_readymode_agent_ids())')=0 then raise exception 'Unexpected recording selector'; end if;
    execute replace(replace(def,'public.can_view_sold_calls()','public.is_sam()'),
      'c.agent_id in (select public.my_additional_readymode_agent_ids())',
      'c.agent_id in (select public.my_additional_readymode_agent_ids()) or public.pipeline_shared_call(c.id)');
  end loop;
end $patch$;
alter policy readymode_call_audio_read on public.readymode_call_audio using ((select public.is_sam()));
alter policy rmct_admin_all on public.readymode_call_transcripts using ((select public.is_sam())) with check ((select public.is_sam()));
alter policy rmct_sold_call_viewers_read on public.readymode_call_transcripts using ((select public.is_sam()));
alter policy rmd_admin_all on public.readymode_dialer_calls using ((select public.is_sam())) with check ((select public.is_sam()));
alter policy rmd_sold_call_viewers_read on public.readymode_dialer_calls using ((select public.is_sam()));
notify pgrst,'reload schema';

-- Merge only the fields actually typed. A background save never posts a sale,
-- marks a call completed, or clears a schedule that the writer did not touch.
create function public.pipeline_save_shared_fields(p_client_id uuid,p_fields jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare c public.agentlink_clients%rowtype; o public.client_pipeline_overrides%rowtype;
  workflow text[]:=array['communication_notes','reminder_notes','callback_date','callback_time','next_action_date'];
  core jsonb:=p_fields-workflow;
begin
  if not public.fn_can_access_pipeline_client(p_client_id) then raise insufficient_privilege; end if;
  select * into strict c from public.agentlink_clients where id=p_client_id for update;
  if not public.fn_can_access_pipeline_client(p_client_id) then raise insufficient_privilege; end if;
  if not exists(select 1 from public.pipeline_deal_shares where client_id=p_client_id and revoked_at is null)
    then raise exception 'Sharing has ended. Save this call sheet to keep your edits.'; end if;
  if core<>'{}'::jsonb then perform public.fn_client_pipeline_update(p_client_id,core); end if;
  if p_fields ?| workflow then
    select * into o from public.client_pipeline_overrides where client_id=p_client_id;
    perform public.fn_client_pipeline_action(p_client_id,
      p_callback_date=>case when p_fields?'callback_date' then nullif(p_fields->>'callback_date','')::date
        when o.schedule_overridden then o.callback_date else c.callback_date end,
      p_callback_time=>case when p_fields?'callback_time' then p_fields->>'callback_time'
        when o.schedule_overridden then o.callback_time else c.callback_time::text end,
      p_next_action_date=>case when p_fields?'next_action_date' then nullif(p_fields->>'next_action_date','')::timestamptz
        when o.schedule_overridden then o.next_action_date else c.next_action_date end,
      p_replace_schedule=>p_fields ?| array['callback_date','callback_time','next_action_date'],
      p_communication_notes=>coalesce(p_fields->>'communication_notes',o.communication_notes,c.communication_notes),
      p_reminder_notes=>coalesce(p_fields->>'reminder_notes',o.reminder_notes,c.reminder_notes),
      p_replace_notes=>p_fields ?| array['communication_notes','reminder_notes']);
  end if;
end $$;
revoke all on function public.pipeline_save_shared_fields(uuid,jsonb) from public,anon;
grant execute on function public.pipeline_save_shared_fields(uuid,jsonb) to authenticated;
