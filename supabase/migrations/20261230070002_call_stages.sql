-- Live my_lead_bundles, 2026-12-30. Expose just the stage through the existing allowlist.
CREATE OR REPLACE FUNCTION public.my_lead_bundles()
 RETURNS TABLE(item_id uuid, bundle_id uuid, bundle_name text, bundle_note text, format text, phone10 text, first_name text, last_name text, email text, state text, age integer, quality_tier text, quality_reason text, attrs jsonb, attempts integer, last_dialed_at timestamp with time zone, last_disposition text, status text, status_note text, status_at timestamp with time zone, granted_at timestamp with time zone, callable_now boolean, callable_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with roster as materialized (
   select a.id, nullif(upper(btrim(a.agent_code)), '') as code,
     case when btrim(a.display_name) ~ '[[:space:]]'
       then regexp_replace(lower(btrim(a.display_name)), '[^a-z0-9]+', '', 'g') end as name_key,
     a.status::text in ('terminated','inactive') or coalesce(a.is_deactivated,false) as departed
   from public.agents a
   where a.canonical_agent_id is null or a.canonical_agent_id=a.id
 ), by_code as (
   select code,min(id::text)::uuid as id,bool_or(departed) as departed
   from roster where code is not null group by code having count(*)=1
 ), by_name as (
   select name_key,min(id::text)::uuid as id,bool_or(departed) as departed
   from roster where nullif(name_key,'') is not null group by name_key having count(*)=1
 )
 select r.item_id, r.bundle_id, public.mask_lead_phone_text(r.bundle_name), public.mask_lead_phone_text(r.bundle_note),
   r.format, null::text, case when opened.item_id is not null then public.mask_lead_phone_text(r.first_name)
             else split_part(btrim(public.mask_lead_phone_text(r.first_name)),' ',1) end,
           case when opened.item_id is not null then public.mask_lead_phone_text(r.last_name)
             else left(nullif(btrim(public.mask_lead_phone_text(r.last_name)),''),1)||'.' end,
   case when opened.item_id is not null then public.mask_lead_phone_text(r.email) end, r.state, r.age, r.quality_tier, public.mask_lead_phone_text(r.quality_reason),
   coalesce((
     select jsonb_object_agg(f.key, f.value)
     from jsonb_each(coalesce(r.attrs, '{}'::jsonb)) f
     where f.value = 'true'::jsonb and f.key in ('mortgage','veteran','homeowner','policyholder','cc',
       'direct_express','bank_on_file','no_bank','ssn_collected','bank_collected','hung_up','spouse',
       'lapsed','vantage','readymode_number','under_9mo','true_dnc','dnc','current_client',
       'import_review_required','invalid_number','blocked')
   ), '{}'::jsonb) || jsonb_build_object(
     'call_stage', r.attrs->>'call_stage',
     'contact_locked', opened.item_id is null, 'has_phone', coalesce(r.phone10 ~ '^[0-9]{10}$', false),
     'pool', case when r.attrs->>'pool' in ('marketing','dialer','rewrite','winback') then r.attrs->>'pool' end,
     'pos_source', case
       when r.attrs->>'source_type' = 'pos' or r.attrs->>'pos_inventory' = 'true' or public.lead_has_policy_info(cl) then coalesce(
         public.mask_lead_phone_text(nullif(btrim(coalesce(cl.policy_carrier, r.attrs->>'policy_carrier')), '')),
         public.mask_lead_phone_text(nullif(btrim(coalesce(cl.source_file, r.attrs->>'source_file')), '')), 'Policy info on file')
       when r.attrs->>'pos_campaign' = 'true' then coalesce(
         public.mask_lead_phone_text(nullif(btrim(r.attrs->>'pos_source_file'), '')), 'Readymode POS campaign')
       when lower(r.quality_tier) = 'pos' then 'Readymode reported sale'
       when lower(r.format) = 'pos' then 'POS pack'
     end,
     'policy_carrier', public.mask_lead_phone_text(cl.policy_carrier),
     'policy_product', public.mask_lead_phone_text(cl.policy_product),
     'policy_monthly_premium', cl.policy_monthly_premium,
     'policy_annual_premium', cl.policy_annual_premium,
     'policy_face_amount', cl.policy_face_amount,
     'policy_date', cl.policy_date,
     'policy_standing', public.mask_lead_phone_text(nullif(btrim(cl.raw->>'sheet_status'), '')),
     'policy_number', case when opened.item_id is not null then public.mask_lead_phone_text(cl.policy_number) end,
     'policy_original_agent', case when opened.item_id is not null then public.mask_lead_phone_text(cl.original_agent) end,
     'pos_policy_age', life.policy_age,
     'sort_policy_date', cl.policy_date,
     'sort_policy_monthly', coalesce(cl.policy_monthly_premium,cl.policy_annual_premium/12.0),
     'chargeback', case when lower(trim(cl.policy_carrier))='ethos' and nullif(trim(cl.policy_number),'') is not null
       then exists(select 1 from public.carrier_book_chargebacks cb
         where cb.carrier='Ethos' and cb.policy_number=cl.policy_number)
       else false end,
     'pos_departed_producer', life.producer_departed,
     'callback_at', r.attrs->'callback_at',
     'next_action', public.mask_lead_phone_text(r.attrs->>'next_action')
   ), r.attempts, r.last_dialed_at, public.mask_lead_phone_text(r.last_disposition), r.status,
   public.mask_lead_phone_text(r.status_note), r.status_at, r.granted_at, r.callable_now, r.callable_at
 from public.my_lead_bundles_raw() r
       left join (select distinct e.item_id,e.phone10 from public.lead_phone_reveals e
         join public.lead_bundle_grants g on g.id=e.grant_id and g.user_id=e.actor and g.revoked_at is null
         where e.actor=(select auth.uid())) opened on opened.item_id=r.item_id and opened.phone10=r.phone10
 left join public.lead_bundle_items item on item.id=r.item_id and item.source_kind='marketing'
 left join public.client_leads cl on cl.id=item.lead_id
 left join by_code c on c.code=nullif(upper(btrim(cl.original_agent_code)), '')
 left join by_name n on btrim(cl.original_agent) ~ '[[:space:]]'
   and n.name_key=regexp_replace(lower(btrim(cl.original_agent)), '[^a-z0-9]+', '', 'g')
 left join lateral (
   select case
     when cl.policy_date is null or cl.policy_date > (now() at time zone 'America/Phoenix')::date then 'unknown'
     when cl.policy_date + interval '9 months' <= (now() at time zone 'America/Phoenix')::date then '9mo_plus'
     else 'under_9mo' end as policy_age,
     case when c.id is not null and n.id is not null and c.id<>n.id then false
       else coalesce(c.departed,n.departed,false) end as producer_departed
   where public.lead_has_policy_info(cl)
 ) life on true;
$function$;

-- A result stays a result. Callbacks and retries must not erase a quote.
create or replace function galaxy_operations.call_stage_from_result()
returns trigger language plpgsql security definer set search_path='' as $$
declare stage text:=new.attrs->>'call_stage';
begin
  if new.status in ('sold','bad_number','not_interested') then stage:=new.status;
  elsif new.status='do_not_call' then stage:='not_interested';
  elsif new.status='new' then stage:='new';
  elsif new.status in ('callback','appointment') and coalesce(stage,'') not in ('quoted','application','submitted') then stage:='reached';
  elsif stage in ('sold','not_interested','bad_number') then stage:='new';
  end if;
  new.attrs:=coalesce(new.attrs,'{}'::jsonb)||jsonb_build_object('call_stage',coalesce(stage,'new'));
  return new;
end $$;
revoke all on function galaxy_operations.call_stage_from_result() from public,anon,authenticated;
drop trigger if exists call_stage_from_result on public.lead_bundle_items;
create trigger call_stage_from_result before update of status on public.lead_bundle_items
  for each row execute function galaxy_operations.call_stage_from_result();

create or replace function public.my_lead_stage(p_item uuid, p_stage text)
returns boolean language plpgsql security definer set search_path='' as $$
declare previous text;
begin
  perform galaxy_operations.capture_grant(p_item,true);
  if p_stage is null or p_stage not in ('new','reached','quoted','application','submitted') then
    raise exception 'Choose a stage' using errcode='22023';
  end if;
  select status into previous from public.lead_bundle_items i where i.id=p_item for update;
  if previous='do_not_call' or exists(select from public.lead_contact_dnc d
      join public.lead_bundle_items i using(phone10) where i.id=p_item) then
    raise exception 'Lead held' using errcode='42501';
  end if;
  if previous in ('sold','not_interested','bad_number') then
    perform public.lead_bundle_item_log(p_item,'new',null,null);
  end if;
  update public.lead_bundle_items set attrs=coalesce(attrs,'{}'::jsonb)||jsonb_build_object('call_stage',p_stage)
    where id=p_item;
  return true;
end $$;
revoke all on function public.my_lead_stage(uuid,text) from public,anon,authenticated;
grant execute on function public.my_lead_stage(uuid,text) to authenticated;

-- Never copy application values into the event stream.
create or replace function galaxy_operations.record_call_stage()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is not null and new.attrs->>'call_stage' in ('reached','quoted','application','submitted')
    and old.attrs->>'call_stage' is distinct from new.attrs->>'call_stage' then
    insert into public.lead_bundle_events(bundle_id,item_id,user_id,actor,action,detail)
      values(new.bundle_id,new.id,auth.uid(),auth.uid(),'call_stage',jsonb_build_object('stage',new.attrs->>'call_stage'));
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.record_call_stage() from public,anon,authenticated;
drop trigger if exists record_call_stage on public.lead_bundle_items;
create trigger record_call_stage after update of attrs on public.lead_bundle_items
  for each row execute function galaxy_operations.record_call_stage();

create or replace function public.my_lead_call_today()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'calls',count(*) filter(where action='dial_tap'),
    'reached',count(distinct item_id) filter(where action='call_stage' or detail->>'status' in ('appointment','callback','sold','not_interested')),
    'quoted',count(distinct item_id) filter(where action='call_stage' and detail->>'stage'='quoted'),
    'sold',count(distinct item_id) filter(where action='status' and detail->>'status'='sold'))
  from public.lead_bundle_events
  where actor=(select auth.uid()) and at>=date_trunc('day',now(),'America/Phoenix')
    and action in ('status','dial_tap','call_stage')
$$;
revoke all on function public.my_lead_call_today() from public,anon,authenticated;
grant execute on function public.my_lead_call_today() to authenticated;
