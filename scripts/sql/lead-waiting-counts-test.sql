-- Run inside lead-routing-test.sql. Use the seller whose first pack reached 3,000.
alter table public.us_state_timezones add column tz_east text, add column tz_west text;
create table public.us_area_codes(area_code text, state text);
create table public.policy_repost_blocked_items(item_id uuid);
create table galaxy_operations.my_leads_book_snapshot(refreshed_at timestamptz);
insert into galaxy_operations.my_leads_book_snapshot values(now());
create function public.lead_calling_holiday(date) returns boolean language sql as $$select false$$;
create function public.lead_calling_hours(text,integer) returns table(open_t time,close_t time)
  language sql as $$select time '00:00',time '24:00'$$;
create function public.lead_has_policy_info(public.client_leads) returns boolean language sql as $$select false$$;
create function public.galaxy_lead_access() returns jsonb language sql as $$
  select jsonb_build_object('allowed',current_setting('fixture.access')::boolean)
$$;
create or replace function auth.uid() returns uuid language sql as $$select current_setting('fixture.seller')::uuid$$;

\ir ../../supabase/migrations/20261230235901_my_lead_waiting_counts.sql
\ir ../../supabase/migrations/20261230235901_my_lead_waiting_counts.sql

do $$
declare seller uuid; pack uuid; leads uuid[];
begin
  assert not has_function_privilege('anon','public.my_lead_waiting_counts()','execute');
  assert not has_function_privilege('service_role','public.my_lead_waiting_counts()','execute');
  assert has_function_privilege('authenticated','public.my_lead_waiting_counts()','execute');
  select a.user_id,c.bundle_id into strict seller,pack from public.agents a
    join galaxy_operations.stock_control c on c.agent_id=a.id where a.display_name='Yesterday';
  perform set_config('fixture.seller',seller::text,true);
  perform set_config('fixture.access','true',true);
  assert (public.my_lead_waiting_counts()->>'open')::int=3000;
  select array_agg(id order by id) into leads from public.lead_bundle_items
    where bundle_id=pack and removed_at is null and status='new';
  update public.lead_bundle_items set status='callback',callback_at=now()+interval '1 day' where id=leads[1];
  update public.lead_bundle_items set status='appointment',callback_at=now()-interval '1 hour' where id=leads[2];
  update public.lead_bundle_items set status='callback' where id=leads[3];
  update public.lead_bundle_items set quality_tier='pos' where id=leads[4];
  insert into public.lead_contact_dnc select phone10 from public.lead_bundle_items where id=leads[5];
  insert into galaxy_operations.my_leads_blocked_items values(leads[6]);
  assert public.my_lead_waiting_counts() = '{"open":2999,"toCall":2997,"scheduled":1,"held":1,
    "callbacks":1,"neverCalled":2995,"closedHours":0,"followupsWithoutTime":1,"posWaiting":1}'::jsonb;
  perform set_config('fixture.access','false',true);
  assert (public.my_lead_waiting_counts()->>'open')::int=0;
  perform set_config('fixture.access','true',true);
  update public.lead_bundle_grants set revoked_at=now() where bundle_id=pack and user_id=seller;
  assert (public.my_lead_waiting_counts()->>'open')::int=0;
end $$;
