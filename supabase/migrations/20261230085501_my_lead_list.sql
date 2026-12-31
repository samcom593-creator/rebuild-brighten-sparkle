-- The table RPC can be truncated by the API row limit. A scalar aggregate
-- carries the complete masked worklist for local search, counts and windowing.
-- Based on live my_lead_bundles and my_lead_bundles_raw, plus #602's call_stage.
create or replace function public.my_lead_list()
returns json language sql stable security definer set search_path = '' as $list$
select coalesce(json_agg(l),'[]'::json)
from (
 with assigned as materialized (
    select i.id as item_id, i.bundle_id, b.name as bundle_name, b.note as bundle_note,
      b.format, b.created_at, g.granted_at, i.phone10, i.first_name, i.last_name, i.email, i.state, i.age,
      i.quality_tier, i.quality_reason, i.attrs, i.attempts, i.last_dialed_at, i.last_disposition, i.status,
      i.status_note, i.status_at, i.callback_at, i.next_action,
      case when i.source_kind='marketing' then i.lead_id end as marketing_id,
      coalesce(z.state, a.state, '') as region
    from public.lead_bundle_grants g
  join public.lead_bundles b on b.id = g.bundle_id and b.archived_at is null
  join public.lead_bundle_items i on i.bundle_id = b.id and i.removed_at is null
    left join public.us_state_timezones z on z.state=upper(nullif(btrim(i.state),''))
    left join lateral (
      select tz.state from public.us_area_codes ac
      join public.us_state_timezones tz on tz.state=upper(ac.state)
      where z.state is null and ac.area_code=left(regexp_replace(coalesce(i.phone10,''),'[^0-9]','','g'),3)
      limit 1
    ) a on true
    where g.user_id = auth.uid() and g.revoked_at is null and (select auth.uid() is not null and auth.uid()::text not like '75b17131-%'
      and not galaxy_operations.lead_view_paused(auth.uid())
      and not public.fn_user_login_blocked(auth.uid()) and not public.fn_user_is_suspended(auth.uid()))
      and case when (select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.my_leads_book_snapshot s)
        then not exists (select 1 from galaxy_operations.my_leads_blocked_items held where held.item_id = i.id)
        else i.id not in (select item_id from public.policy_repost_blocked_items) end
  -- Set form of lead_calling_window. State first, area code second, otherwise
  -- use the intersection of Eastern and Pacific. Reuse the live hours and
  -- holiday functions. A reveal still checks the individual window again.
  ), loc as (
    select distinct nullif(region,'') as st from assigned
  ), z as (
    select loc.st, coalesce(t.tz_east, 'America/New_York') as e, coalesce(t.tz_west, 'America/Los_Angeles') as w
    from loc left join public.us_state_timezones t on t.state = loc.st
  ),
  t as materialized (
    select z.*, (now() at time zone z.e) as le, (now() at time zone z.w) as lw from z
  ),
  -- A state spanning two zones closes by its eastern clock and opens by its western clock.
  v as materialized (
    select t.*,
      case when t.st in ('AL', 'LA', 'PA', 'RI', 'UT') and public.lead_calling_holiday(t.le::date) then null
        else (select h.close_t from public.lead_calling_hours(t.st, extract(dow from t.le)::int) h) end as close_e,
      (select h.open_t from public.lead_calling_hours(t.st, extract(dow from t.lw)::int) h) as open_w
    from t
  ),
  windows as materialized (
  select coalesce(v.st, '') as region,
    coalesce(v.le::time < v.close_e and v.lw::time >= v.open_w, false) as callable,
    case when coalesce(v.le::time < v.close_e and v.lw::time >= v.open_w, false) then null else (
      select min(((v.lw::date + k) + h.open_t) at time zone v.w)
      from generate_series(0, 7) k
      cross join lateral public.lead_calling_hours(v.st, extract(dow from (v.lw::date + k))::int) h
      where h.open_t is not null
        and not (v.st in ('AL', 'LA', 'PA', 'RI', 'UT') and public.lead_calling_holiday(v.lw::date + k))
        and ((v.lw::date + k) + h.open_t) at time zone v.w > now()
    ) end as opens_at,
    v.e as tz_east, v.w as tz_west,
    ((v.le::date + v.close_e) at time zone v.e) as closes_at
  from v
  ), roster as materialized (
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
 select r.item_id, r.bundle_id, regexp_replace(r.bundle_name, mask.pattern, '[phone hidden]', 'g'), regexp_replace(r.bundle_note, mask.pattern, '[phone hidden]', 'g'),
   r.format, null::text, case when opened.item_id is not null then regexp_replace(r.first_name, mask.pattern, '[phone hidden]', 'g')
             else split_part(btrim(regexp_replace(r.first_name, mask.pattern, '[phone hidden]', 'g')),' ',1) end,
           case when opened.item_id is not null then regexp_replace(r.last_name, mask.pattern, '[phone hidden]', 'g')
             else left(nullif(btrim(regexp_replace(r.last_name, mask.pattern, '[phone hidden]', 'g')),''),1)||'.' end,
   case when opened.item_id is not null then regexp_replace(r.email, mask.pattern, '[phone hidden]', 'g') end, r.state, r.age, r.quality_tier, regexp_replace(r.quality_reason, mask.pattern, '[phone hidden]', 'g'),
   facts, r.attempts, r.last_dialed_at, regexp_replace(r.last_disposition, mask.pattern, '[phone hidden]', 'g'), r.status,
   regexp_replace(r.status_note, mask.pattern, '[phone hidden]', 'g'), r.status_at, r.granted_at, w.callable and not (h.true_dnc or h.current_client or h.review), w.opens_at
 from assigned r
 join windows w using(region)
 -- Same expression as mask_lead_phone_text, without per-field SQL calls.
 cross join (select '(?<![0-9])(?:\+?1[ .-]?)?\(?[0-9]{3}\)?[ .-]*[0-9]{3}[ .-]*[0-9]{4}(?![0-9])' as pattern) mask
 cross join lateral (
    select
      r.status='do_not_call'
        or exists(select 1 from public.lead_contact_dnc d where d.phone10=r.phone10)
        or exists(select 1 from public.lead_contact_dnc d where d.phone10=r.attrs->>'replaced_phone10')
        or coalesce(bool_or(m.flags @> '{"true_dnc":true}'),false) as true_dnc,
      coalesce(bool_or(m.flags @> '{"current_client":true}'),false) and case when (select s.refreshed_at > now() - interval '15 minutes' from galaxy_operations.my_leads_book_snapshot s)
        then not exists (select 1 from galaxy_operations.my_leads_released_phones freed where freed.phone10 = r.phone10)
        else r.phone10 not in (select release.phone10 from public.released_book_phones release) end as current_client,
      coalesce(bool_or((m.flags @> '{"import_review_required":true}' and galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags))),false) as review
    from public.mat_lead_pool m
    where m.phone10=r.phone10 and (m.dnc or m.flags @> '{"true_dnc":true}'
      or m.flags @> '{"current_client":true}' or (m.flags @> '{"import_review_required":true}' and galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags)))
  ) h
       left join (select distinct e.item_id,e.phone10 from public.lead_phone_reveals e
         join public.lead_bundle_grants g on g.id=e.grant_id and g.user_id=e.actor and g.revoked_at is null
         where e.actor=(select auth.uid())) opened on opened.item_id=r.item_id and opened.phone10=r.phone10
 left join lateral (
   select count(*) as tries, max(e.at) as last_try
   from public.lead_bundle_events e
   where e.item_id=r.item_id and e.actor=(select auth.uid()) and e.action='dial_tap' and e.at>=r.granted_at
 ) taps on true
 left join public.client_leads cl on cl.id=r.marketing_id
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
   where nullif(btrim(cl.policy_carrier),'') is not null or public.lead_has_policy_info(cl)
 ) life on true
 -- Project only the approved flags. Never expand raw attributes into the response.
 cross join lateral (select
     r.attrs->'mortgage' = 'true'::jsonb as mortgage,
     r.attrs->'veteran' = 'true'::jsonb as veteran,
     r.attrs->'homeowner' = 'true'::jsonb as homeowner,
     r.attrs->'policyholder' = 'true'::jsonb as policyholder,
     r.attrs->'cc' = 'true'::jsonb as cc,
     r.attrs->'direct_express' = 'true'::jsonb as direct_express,
     r.attrs->'bank_on_file' = 'true'::jsonb as bank_on_file,
     r.attrs->'no_bank' = 'true'::jsonb as no_bank,
     r.attrs->'ssn_collected' = 'true'::jsonb as ssn_collected,
     r.attrs->'bank_collected' = 'true'::jsonb as bank_collected,
     r.attrs->'hung_up' = 'true'::jsonb as hung_up,
     r.attrs->'spouse' = 'true'::jsonb as spouse,
     r.attrs->'lapsed' = 'true'::jsonb as lapsed,
     r.attrs->'vantage' = 'true'::jsonb as vantage,
     r.attrs->'readymode_number' = 'true'::jsonb as readymode_number,
     r.attrs->'under_9mo' = 'true'::jsonb as under_9mo,
     r.attrs->'invalid_number' = 'true'::jsonb as invalid_number,
     taps.tries as dial_taps, taps.last_try as last_try,
     w.tz_east as tz_east,
     w.tz_west as tz_west,
     w.closes_at as closes_at,
     h.true_dnc as true_dnc,
     h.true_dnc as dnc,
     h.current_client as current_client,
     h.review as import_review_required,
     h.true_dnc or h.current_client or h.review as blocked,
     r.attrs->>'call_stage' as call_stage,
     opened.item_id is null as contact_locked,
     coalesce(r.phone10 ~ '^[0-9]{10}$', false) as has_phone,
     case when r.attrs->>'pool' in ('marketing','dialer','rewrite','winback') then r.attrs->>'pool' end as pool,
     case
       when r.attrs->>'source_type' = 'pos' or r.attrs->>'pos_inventory' = 'true' or life.policy_age is not null then coalesce(
         regexp_replace(nullif(btrim(coalesce(cl.policy_carrier, r.attrs->>'policy_carrier')), ''), mask.pattern, '[phone hidden]', 'g'),
         regexp_replace(nullif(btrim(coalesce(cl.source_file, r.attrs->>'source_file')), ''), mask.pattern, '[phone hidden]', 'g'), 'Policy info on file')
       when r.attrs->>'pos_campaign' = 'true' then coalesce(
         regexp_replace(nullif(btrim(r.attrs->>'pos_source_file'), ''), mask.pattern, '[phone hidden]', 'g'), 'Readymode POS campaign')
       when lower(r.quality_tier) = 'pos' then 'Readymode reported sale'
       when lower(r.format) = 'pos' then 'POS pack'
     end as pos_source,
     regexp_replace(cl.policy_carrier, mask.pattern, '[phone hidden]', 'g') as policy_carrier,
     regexp_replace(cl.policy_product, mask.pattern, '[phone hidden]', 'g') as policy_product,
     cl.policy_monthly_premium as policy_monthly_premium,
     cl.policy_annual_premium as policy_annual_premium,
     cl.policy_face_amount as policy_face_amount,
     cl.policy_date as policy_date,
     regexp_replace(nullif(btrim(cl.raw->>'sheet_status'), ''), mask.pattern, '[phone hidden]', 'g') as policy_standing,
     case when opened.item_id is not null then regexp_replace(cl.policy_number, mask.pattern, '[phone hidden]', 'g') end as policy_number,
     case when opened.item_id is not null then regexp_replace(cl.original_agent, mask.pattern, '[phone hidden]', 'g') end as policy_original_agent,
     life.policy_age as pos_policy_age,
     cl.policy_date as sort_policy_date,
     coalesce(cl.policy_monthly_premium,cl.policy_annual_premium/12.0) as sort_policy_monthly,
     case when lower(trim(cl.policy_carrier))='ethos' and nullif(trim(cl.policy_number),'') is not null
       then exists(select 1 from public.carrier_book_chargebacks cb
         where cb.carrier='Ethos' and cb.policy_number=cl.policy_number)
       else false end as chargeback,
     life.producer_departed as pos_departed_producer,
     r.callback_at as callback_at,
     regexp_replace(r.next_action, mask.pattern, '[phone hidden]', 'g') as next_action
 ) facts
 order by r.created_at desc, array_position(array['pos', 'A', 'B', 'C', 'D'], r.quality_tier), r.last_dialed_at desc nulls last, r.item_id
) l(item_id,bundle_id,bundle_name,bundle_note,format,phone10,first_name,last_name,email,state,age,
    quality_tier,quality_reason,attrs,attempts,last_dialed_at,last_disposition,status,status_note,status_at,granted_at,callable_now,callable_at);
$list$;
revoke all on function public.my_lead_list() from public, anon, authenticated;
grant execute on function public.my_lead_list() to authenticated;
