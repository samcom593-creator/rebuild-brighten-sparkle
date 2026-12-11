-- Supplemental tables used by the cross-channel review on a disposable database.
create function public.is_sam() returns boolean language sql as $$ select auth.uid() = '00000000-0000-0000-0000-000000000099'::uuid $$;
create function public.is_owner() returns boolean language sql as $$ select public.is_sam() $$;
create function public.consumer_phone10(text) returns text language sql immutable as $$ select right(regexp_replace($1,'[^0-9]','','g'),10) $$;
create function public.fn_carrier_name_key(text) returns text language sql immutable as $$ select lower(btrim($1)) $$;
create function galaxy_operations.verified_carrier_contract(uuid,uuid) returns boolean language sql as $$
 select exists(select from public.agentlink_contracts where agent_id=$1 and carrier_id=$2 and status='active')
$$;
create function galaxy_operations.lead_waste_grace() returns interval language sql as $$ select interval '3 days' $$;
create function galaxy_operations.lead_waste_limit() returns int language sql as $$ select 200 $$;
create function galaxy_operations.lead_rule_exempt(uuid) returns boolean language sql as $$ select false $$;
create function galaxy_operations.galaxy_seat_on_call(uuid) returns boolean language sql as $$ select false $$;
create function galaxy_operations.lead_view_paused(uuid) returns boolean language sql as $$ select false $$;
create function galaxy_operations.dialer_seat_eval() returns table(user_id uuid,block text) language sql as $$ select null::uuid,null::text where false $$;
create table fixture_inventory(user_id uuid,stale_unworked int,live int);
create function galaxy_operations.lead_scorecard() returns setof fixture_inventory language sql as $$ select * from public.fixture_inventory $$;
create function cron.schedule(text,text,text) returns int language sql as $$ select 1 $$;
alter table public.dialer_agent_logins add column updated_at timestamptz,add column off_reason text;
alter table public.deals add column client_phone text,add column contract_writer_agent_id uuid;
alter table public.agents add column source_application_id uuid;
create table public.applications(id uuid,terminated_at timestamptz);
create table public.roster_exclusions(agent_id uuid);
create table public.lead_agent_holds(user_id uuid,lifted_at timestamptz,departure_confirmed boolean);
create table public.lead_phone_reveals(actor uuid,phone10 text,item_id uuid,revealed_at timestamptz default now());
create table public.lead_bundle_items(id uuid,first_name text,last_name text);
create table public.dialer_call_log(dialer_user text,phone text,first_name text,last_name text,created_at timestamptz,talk_seconds int,status text);
create table public.readymode_dialer_calls(id uuid primary key,agent_id uuid,lead_phone10 text,lead_first_name text,lead_last_name text,
 call_started_at timestamptz,duration_seconds int,raw jsonb);
create table public.readymode_call_transcripts(id uuid primary key,call_id uuid,word_count int,raw_text text,segments jsonb);
create table public.readymode_call_analysis(id uuid default gen_random_uuid(),call_id uuid,transcript_id uuid,script_score int,
 off_script boolean,stage_reached text,analyzed_at timestamptz);
create table public.ethos_book_policies(policy_number text,client_phone text);
create table public.agentlink_book(carrier text,policy_number text,pipeline_client_id text);
create table public.agentlink_clients(id uuid,insuracloud_pipeline_client_id text,phone text);
create table public.pipeline_deal_shares(client_id uuid,shared_by uuid,recipient_id uuid,revoked_at timestamptz,updated_at timestamptz);
alter table public.carrier_book_policies add column client_name text,add column sold_on date;
create table galaxy_operations.dialer_access(rm_user_id text,allowed boolean,is_system boolean,note text,changed_at timestamptz,off_with_leads boolean);
create table galaxy_operations.readymode_personal_logins(rm_user_id text, agent_id uuid);
create function galaxy_operations.deal_lead_origin_refresh() returns void language sql as $$ select $$;
create function galaxy_operations.lead_recipient_available(uuid) returns boolean language sql as $$ select true $$;
create function public.fn_morning_lead_candidates() returns setof text language sql as $$
 select case when not galaxy_operations.lead_recipient_available(p.user_id) then 'departed' else 'active' end from public.agents p
$$;
create function public.fn_starter_pack_candidates() returns setof text language sql as $$
 select case when not galaxy_operations.lead_recipient_available(p.user_id) then 'departed' else 'active' end from public.agents p
$$;
create function public.lead_assignable_agents(p_search text default null,p_include_held boolean default false) returns setof text language sql as $$
 select case when galaxy_operations.lead_recipient_available(a.user_id) then null else 'Inactive' end from public.agents a
$$;
alter table public.lead_phone_reveals add column grant_id uuid;
create table public.lead_bundle_grants(id uuid primary key,user_id uuid,revoked_at timestamptz);
create table public.fixture_raw_leads(item_id uuid,bundle_grant uuid,phone10 text,first_name text,last_name text,email text);
create function public.my_lead_phone_grant(p_item uuid) returns table(grant_id uuid,phone10 text) language sql as $$
 select g.id,r.phone10 from public.fixture_raw_leads r join public.lead_bundle_grants g on g.id=r.bundle_grant
 where r.item_id=p_item and g.user_id=auth.uid() and g.revoked_at is null
$$;
create function public.mask_lead_phone_text(text) returns text language sql as $$ select $1 $$;
create function public.my_lead_bundles_raw() returns setof public.fixture_raw_leads language sql as $$
 select r.* from public.fixture_raw_leads r join public.lead_bundle_grants g on g.id=r.bundle_grant and g.user_id=auth.uid() and g.revoked_at is null
$$;
create function public.my_lead_bundles() returns table(first_name text,last_name text,email text,attrs jsonb)
language sql security definer set search_path='' as $$
 select public.mask_lead_phone_text(r.first_name), public.mask_lead_phone_text(r.last_name),
  public.mask_lead_phone_text(r.email),jsonb_build_object('has_phone', coalesce(r.phone10 ~ '^[0-9]{10}$',false))
 from public.my_lead_bundles_raw() r
$$;
create function public.my_lead_detail_raw(uuid) returns jsonb language sql as $$ select '{"detail":{"address":"fixture"}}'::jsonb $$;
create function public.my_lead_detail(p_item uuid) returns jsonb language sql as $$
 select payload from (select public.my_lead_detail_raw(p_item) as payload) d
$$;
create function public.my_lead_source_history_raw(uuid) returns jsonb language sql as $$ select '[{"policy":"fixture"}]'::jsonb $$;
create function public.my_lead_source_history(p_item uuid) returns jsonb language sql as $$
 select coalesce(jsonb_agg(r.value),'[]'::jsonb) from jsonb_array_elements(public.my_lead_source_history_raw(p_item)) r(value)
$$;
create schema storage;
create table storage.objects(bucket_id text,name text,owner_id text);
create table public.lead_item_recordings(id uuid primary key,item_id uuid,phone10 text,user_id uuid,
 recording_path text,summary jsonb,created_at timestamptz);
create unique index on public.lead_item_recordings(item_id,recording_path);
create function public.lead_item_add_recording(p_item uuid,p_path text,p_summary jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_path text:=p_path;
begin
  insert into public.lead_item_recordings(id,item_id,user_id,recording_path,summary,created_at)
  values(gen_random_uuid(),p_item,auth.uid(),v_path,p_summary,now())
  on conflict(item_id,recording_path) do update set summary=coalesce(excluded.summary, public.lead_item_recordings.summary);
  return '{}'::jsonb;
end $$;
