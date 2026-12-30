-- Policyholder leads: the card and the opened lead show the policy's status (Sam 2026-12-29, "not showing information").
-- my_lead_detail: the whitelist dropped existing_policy_status and existing_policy_paid_to_date, which
--   my_lead_detail_raw has returned since 20261229183000, so the opened lead never showed them.
-- my_lead_bundles: the card gets policy_standing (the sheet's status: Active, Lapsed, Paid up ...).
-- Both bodies are production's (md5 11439298c47d42fcc15e890fee25ac15 and ebb0065ea54c3729e6040deb81bff99f)
-- plus those lines only. Applied live 2026-12-29 ~18:00Z through a guard on those md5s; not recorded by hand.

CREATE OR REPLACE FUNCTION public.my_lead_detail(p_item uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select jsonb_build_object('source', payload->'source','detail',coalesce((
   select jsonb_object_agg(e.key, case when jsonb_typeof(e.value)='string'
     then to_jsonb(public.mask_lead_phone_text(e.value #>> '{}')) else e.value end)
   from jsonb_each(coalesce(payload->'detail','{}'::jsonb)) e
   where jsonb_typeof(e.value) in ('string','number','boolean') and e.key in (
     'age','date_of_birth','street_address','city','state','zip','timezone','email','alt_email','tobacco',
     'beneficiary','burial_type','existing_policy_number','existing_policy_carrier','existing_policy_date',
     'existing_policy_product','existing_policy_face_amount','existing_policy_annual_premium','existing_policy_monthly_premium',
     -- 2026-12-29: the policy status and paid-to date the policyholder sheets carry
     'existing_policy_status','existing_policy_paid_to_date',
     'original_agent','loan_amount','loan_type','interest_rate','lien_balance','estimated_property_value',
     'estimated_equity','lender_name','last_sale_date','last_sale_amount','military_status','veteran_status',
     'lead_type','lead_pack','notes','times_dialed','last_disposition','carrier_discussed','product_discussed',
     'face_amount','monthly_premium','draft_day','payment_method','call_date','original_call_agent',
     'call_duration_seconds','carrier','product','policy_number','annual_premium','effective_date','policy_status',
     'lead_source','dialer_campaign','source_file','last_call_type','last_call_at','last_call_seconds','last_call_agent','times_called',
     -- 2026-12-08: the mortgage and property fields the purchased dialer files carry were being dropped here
     'property_address','property_city','property_state','property_zip','property_type','mailing_address','mailing_state',
     'mailing_zip','home_value','county','loan_date','interest_rate_type','credit','payment_history','apex_notes'
   )), '{}'::jsonb))
 from (select case when galaxy_operations.lead_contact_opened(p_item) then public.my_lead_detail_raw(p_item)
        else '{"detail":{}}'::jsonb end as payload) detail;
$function$;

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
