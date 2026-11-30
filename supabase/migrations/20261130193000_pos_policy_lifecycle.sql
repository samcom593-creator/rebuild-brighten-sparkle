-- Policy age uses the recorded policy date, including a separate unknown bucket.
-- Producer precedence uses an exact roster code or a unique normalized full name.
create view public.v_lead_policy_lifecycle with (security_invoker = true) as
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
), policy as (
  select l.id as lead_id,
    case when l.policy_date is null or l.policy_date > (now() at time zone 'America/Phoenix')::date then 'unknown'
      when l.policy_date + interval '9 months' <= (now() at time zone 'America/Phoenix')::date then '9mo_plus'
      else 'under_9mo' end as policy_age,
    case when c.id is not null and n.id is not null and c.id<>n.id then false
      else coalesce(c.departed,n.departed,false) end as producer_departed
  from public.client_leads l
  left join by_code c on c.code=nullif(upper(btrim(l.original_agent_code)), '')
  left join by_name n on btrim(l.original_agent) ~ '[[:space:]]'
    and n.name_key=regexp_replace(lower(btrim(l.original_agent)), '[^a-z0-9]+', '', 'g')
  where public.lead_has_policy_info(l)
)
select lead_id,policy_age,producer_departed,
  jsonb_build_object('pos_age:' || policy_age,true,'pos_policy_age',policy_age,
    'pos_departed_producer',producer_departed) as flags
from policy;
revoke all on public.v_lead_policy_lifecycle from public, anon, authenticated;
grant select on public.v_lead_policy_lifecycle to service_role;

create or replace view public.v_pool_marketing with (security_invoker = true) as
 SELECT s.lead_id,
    COALESCE(f.to_phone10, s.phone10) AS phone10,
    s.first_name,
    s.last_name,
    s.email,
    COALESCE(
        CASE WHEN s.state IN (SELECT DISTINCT a.state FROM us_area_codes a) THEN s.state END,
        ( SELECT upper(a.state) FROM us_area_codes a WHERE (a.area_code = "left"(COALESCE(f.to_phone10, s.phone10), 3)) LIMIT 1)) AS state,
    s.age,
    s.grade AS tier,
    NULLIF(concat_ws(', '::text,
        CASE WHEN s.wants_mortgage THEN 'mortgage'::text ELSE NULL::text END,
        CASE WHEN s.is_veteran THEN 'veteran'::text ELSE NULL::text END,
        CASE WHEN s.is_homeowner THEN 'homeowner'::text ELSE NULL::text END,
        CASE WHEN s.is_policyholder THEN 'supplier-reported policy owner'::text ELSE NULL::text END), ''::text) AS tags,
    jsonb_strip_nulls(jsonb_build_object(
        'mortgage', s.wants_mortgage, 'veteran', s.is_veteran, 'homeowner', s.is_homeowner, 'policyholder', s.is_policyholder,
        'dnc', (s.dnc OR (d_old.phone10 IS NOT NULL) OR COALESCE((q.quality_tier = 'blocked'::text), false)),
        'true_dnc', (s.dnc OR (d_old.phone10 IS NOT NULL) OR COALESCE((q.quality_tier = 'blocked'::text), false)),
        'current_client', ((cs.phone10 IS NOT NULL) OR (cs_old.phone10 IS NOT NULL)),
        'import_review_required', (COALESCE((l.raw ->> 'import_review_required'::text), 'false'::text) = 'true'::text),
        'readymode_number', (f.to_phone10 IS NOT NULL),
        'replaced_phone10', f.from_phone10,
        'original_producer', l.original_agent,
        'source_file', l.source_file,
        'source_batch_id', (l.raw ->> 'source_batch_id'::text),
        'source_type', (l.raw ->> 'source_type'::text),
        'policy_ownership_claim', (l.raw ->> 'policy_ownership_claim'::text),
        'policy_standing', CASE WHEN ((cs.phone10 IS NOT NULL) OR (cs_old.phone10 IS NOT NULL)) THEN 'current_client'::text ELSE 'unverified'::text END,
        'policy_carrier', l.policy_carrier, 'policy_product', l.policy_product,
        'pos_inventory', CASE WHEN public.lead_has_policy_info(l) THEN true END,
        'policy_monthly_premium', l.policy_monthly_premium, 'policy_face_amount', l.policy_face_amount,
        'last_caller', CASE WHEN (q.last_dialed_at > COALESCE(s.last_dialed_at, '-infinity'::timestamp with time zone)) THEN q.last_agent ELSE NULL::text END,
        'last_outcome', lead_outcome_key(CASE WHEN (q.last_dialed_at > COALESCE(s.last_dialed_at, '-infinity'::timestamp with time zone)) THEN q.last_disposition ELSE s.last_disposition END),
        'last_touched_at', GREATEST(q.last_dialed_at, s.last_dialed_at),
        'times_called', GREATEST(COALESCE(q.attempts, 0), COALESCE(s.dial_count, 0)),
        'callback_at', l.next_touch_by,
        'next_action', (l.raw ->> 'next_action'::text),
        'state_from_area_code', CASE WHEN (s.state IS NULL OR s.state NOT IN (SELECT DISTINCT a.state FROM us_area_codes a)) THEN true ELSE NULL::boolean END))
    || case when nullif(btrim(l.policy_carrier), '') is not null
         then jsonb_build_object('pos_carrier:' || lower(btrim(l.policy_carrier)), true) else '{}'::jsonb end
    || coalesce(life.flags, '{}'::jsonb) AS flags,
    s.lead_age_days,
    (s.lead_age_days < 274) AS under_9mo
   FROM ((((((v_sellable_client_leads s
     JOIN client_leads l ON ((l.id = s.lead_id)))
     LEFT JOIN mat_lead_phone_fix f ON (((f.source = 'marketing'::text) AND (f.from_phone10 = s.phone10) AND (f.name_key = regexp_replace(lower((COALESCE(s.first_name, ''::text) || COALESCE(s.last_name, ''::text))), '[^a-z0-9]'::text, ''::text, 'g'::text)))))
     LEFT JOIN lead_contact_dnc d_old ON ((d_old.phone10 = s.phone10)))
     LEFT JOIN v_readymode_lead_quality q ON ((q.phone10 = COALESCE(f.to_phone10, s.phone10))))
     LEFT JOIN ( SELECT DISTINCT v_dialer_client_suppression.phone10 FROM v_dialer_client_suppression WHERE (v_dialer_client_suppression.verdict = 'suppress'::text)) cs ON ((cs.phone10 = COALESCE(f.to_phone10, s.phone10))))
     LEFT JOIN ( SELECT DISTINCT v_dialer_client_suppression.phone10 FROM v_dialer_client_suppression WHERE (v_dialer_client_suppression.verdict = 'suppress'::text)) cs_old ON ((cs_old.phone10 = s.phone10)))
     left join public.v_lead_policy_lifecycle life on life.lead_id=l.id;

create or replace function public.my_lead_bundles()
returns table(item_id uuid, bundle_id uuid, bundle_name text, bundle_note text, format text, phone10 text,
  first_name text, last_name text, email text, state text, age integer, quality_tier text,
  quality_reason text, attrs jsonb, attempts integer, last_dialed_at timestamptz,
  last_disposition text, status text, status_note text, status_at timestamptz,
  granted_at timestamptz, callable_now boolean, callable_at timestamptz)
language sql stable security definer set search_path = ''
as $$
 select r.item_id, r.bundle_id, public.mask_lead_phone_text(r.bundle_name), public.mask_lead_phone_text(r.bundle_note),
   r.format, null::text, public.mask_lead_phone_text(r.first_name), public.mask_lead_phone_text(r.last_name),
   public.mask_lead_phone_text(r.email), r.state, r.age, r.quality_tier, public.mask_lead_phone_text(r.quality_reason),
   coalesce((
     select jsonb_object_agg(f.key, f.value)
     from jsonb_each(coalesce(r.attrs, '{}'::jsonb)) f
     where f.value = 'true'::jsonb and f.key in ('mortgage','veteran','homeowner','policyholder','cc',
       'direct_express','bank_on_file','no_bank','ssn_collected','bank_collected','hung_up','spouse',
       'lapsed','vantage','readymode_number','under_9mo','true_dnc','dnc','current_client',
       'import_review_required','invalid_number','blocked')
   ), '{}'::jsonb) || jsonb_build_object(
     'has_phone', coalesce(r.phone10 ~ '^[0-9]{10}$', false),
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
     'pos_policy_age', life.policy_age,
     'pos_departed_producer', life.producer_departed,
     'callback_at', r.attrs->'callback_at',
     'next_action', public.mask_lead_phone_text(r.attrs->>'next_action')
   ), r.attempts, r.last_dialed_at, public.mask_lead_phone_text(r.last_disposition), r.status,
   public.mask_lead_phone_text(r.status_note), r.status_at, r.granted_at, r.callable_now, r.callable_at
 from public.my_lead_bundles_raw() r
 left join public.lead_bundle_items item on item.id=r.item_id and item.source_kind='marketing'
 left join public.client_leads cl on cl.id=item.lead_id
 left join public.v_lead_policy_lifecycle life on life.lead_id=cl.id;
$$;

-- Lookup only against the selected pool. No historical ownership or eligibility is changed.
create function public.pos_departed_priority(p_source text,p_phone10 text) returns integer
language sql stable set search_path = '' as $$
  select case when p_source='marketing' and exists (
    select from public.mat_lead_pool m where m.source='marketing' and m.phone10=p_phone10
      and m.flags @> '{"pos_departed_producer":true}'
  ) and not exists (
    select from public.mat_lead_pool m where m.source='marketing' and m.phone10=p_phone10
      and m.flags @> '{"pos_inventory":true}' and not m.flags @> '{"pos_departed_producer":true}'
  ) then 0 else 1 end;
$$;
revoke all on function public.pos_departed_priority(text,text) from public,anon,authenticated;

-- Install the same ordering in the existing preview and allocator without changing either hold path.
do $migration$
declare
  assign_sql text := pg_get_functiondef('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)'::regprocedure);
  count_sql text := pg_get_functiondef('public.lead_pool_counts(text,jsonb)'::regprocedure);
  preview_sql text := pg_get_functiondef('public.lead_pool_preview_candidates(text,jsonb)'::regprocedure);
  preview_marker text := $text$where flag.k <> 'pos_inventory' and flag.k not like 'pos_carrier:%'$text$;
  preview_replacement text := $text$where flag.k not in ('pos_inventory','pos_departed_producer') and flag.k not like 'pos_carrier:%' and flag.k not like 'pos_age:%'$text$;
  sample_marker text := $text$order by array_position(array['S','pos','A','B','F','C','D'],tier),lead_age_days limit 25$text$;
  sample_replacement text := $text$order by case when p_filters->>'sort'='departed' then public.pos_departed_priority(p_source,phone10) end asc nulls last, array_position(array['S','pos','A','B','F','C','D'],tier),lead_age_days limit 25$text$;
  pick_marker text;
  item_alias text;
begin
  if (length(preview_sql)-length(replace(preview_sql,preview_marker,'')))/length(preview_marker) <> 1
    or (length(count_sql)-length(replace(count_sql,sample_marker,'')))/length(sample_marker) <> 2 then
    raise exception 'Unexpected POS preview definition; policy ordering was not installed.';
  end if;
  foreach item_alias in array array['q','c','r','e'] loop
    pick_marker := format($text$case when v_sort = 'oldest' then %I.lead_age_days end desc,$text$,item_alias);
    if (length(assign_sql)-length(replace(assign_sql,pick_marker,'')))/length(pick_marker) <> 1 then
      raise exception 'Unexpected POS allocator definition; policy ordering was not installed.';
    end if;
    assign_sql := replace(assign_sql,pick_marker,pick_marker || format($text$ case when v_sort='departed' then public.pos_departed_priority(p_source,%I.phone10) end asc nulls last,$text$,item_alias));
  end loop;
  execute assign_sql;
  execute replace(count_sql,sample_marker,sample_replacement);
  execute replace(preview_sql,preview_marker,preview_replacement);
end;
$migration$;
