-- Match each posted policy by its site ID or carrier policy number using two
-- equality lookups. Either match excludes it under the original written/lapsed rule.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '8s';

create or replace view public.v_unlogged_carrier_book with (security_barrier = true) as
with feed as (
  select 'external-deal:carrier_' || lower(p.carrier) || ':' || p.carrier || ':' || p.policy_key as row_key,
    p.site_deal_id, p.policy_key, case when p.carrier = 'Chubb' then 'Combined' else p.carrier end as carrier,
    p.agent_id, p.agent_name, p.client_name, p.product, p.policy_number,
    p.annual_premium, coalesce(p.sold_on,p.effective_on) as posted_date,
    p.effective_on as effective_date, p.status_bucket, p.updated_at as synced_at, 0 as priority
  from public.carrier_book_policies p
  where p.status_bucket not in ('started','quote')
  union all
  select 'external-deal:carrier_legacy:' || p.id::text, p.matched_deal_id,
    public.fn_carrier_pn_key(p.policy_number), p.carrier_name, p.agent_id, p.agent_raw,
    nullif(btrim(concat_ws(' ',p.client_first_name,p.client_last_name)),''),
    null::text, p.policy_number, p.annual_premium, p.effective_date, p.effective_date,
    case lower(btrim(p.policy_status))
      when 'active' then 'active' when 'approved' then 'active'
      when 'issued' then 'active' when 'in force' then 'active' when 'in-force' then 'active'
      when 'in review' then 'pending' when 'submitted' then 'pending' when 'pending' then 'pending'
      when 'underwriting' then 'pending' when 'issued not paid' then 'pending'
      when 'lapse pending' then 'at_risk' when 'lapsed' then 'lapsed'
      when 'declined' then 'declined' when 'not taken' then 'not_taken'
      when 'withdrawn' then 'withdrawn' when 'cancelled' then 'withdrawn'
      else 'unknown'
    end,
    p.updated_at, 1
  from public.carrier_policies p
  where public.fn_carrier_pn_key(p.policy_number) is not null
    and nullif(btrim(p.carrier_name),'') is not null
    and lower(btrim(coalesce(p.policy_status,''))) not in ('started','quote','draft')
), normalized as (
  select f.*, case lower(btrim(f.carrier)) when 'chubb' then 'combined'
    else lower(btrim(f.carrier)) end as carrier_key
  from feed f
), policy as (
  select distinct on (f.carrier_key,f.policy_key) f.*
  from normalized f
  order by f.carrier_key,f.policy_key,f.priority,f.synced_at desc,f.row_key
), native_keys as materialized (
  select d.id as site_deal_id, public.fn_carrier_pn_key(d.policy_number) as policy_key,
    case lower(btrim(c.name)) when 'chubb' then 'combined' else lower(btrim(c.name)) end as carrier_key,
    lower(coalesce(d.status,'')) not in ('lapsed','cancelled','charged_back','withdrawn','not_taken','declined') as written
  from public.deals d
  join public.carriers c on c.id = d.carrier_id
  where d.source::text = 'apex_native' and d.agent_id is not null and d.annual_premium is not null
    and not public.fn_agent_is_roster_excluded(d.agent_id)
    and lower(coalesce(d.status,'')) <> 'draft'
    and (lower(coalesce(d.status,'')) in ('lapsed','cancelled','charged_back','withdrawn','not_taken','declined')
         or not exists (select 1 from public.v_carrier_dead_site_deals dead where dead.deal_id = d.id))
)
select p.row_key, 'carrier_book'::text as origin, p.agent_id,
  coalesce(a.display_name,nullif(btrim(p.agent_name),''),'Unassigned') as agent_name,
  p.client_name, p.carrier, p.product, p.policy_number,
  case when p.annual_premium > 0 then p.annual_premium end as annual_premium,
  p.posted_date, p.effective_date,
  case p.status_bucket when 'claim' then 'active' when 'pending' then 'submitted'
    when 'at_risk' then 'lapse_pending' else p.status_bucket end as status,
  p.synced_at, p.status_bucket,
  coalesce(public.fn_carrier_bucket_written(p.status_bucket) and p.posted_date is not null,false) as counts_as_written
from policy p
left join public.agents a on a.id=p.agent_id
where (current_user not in ('anon','authenticated')
       or (select public.api_is_full_reader())
       or (p.agent_id is not null and public.production_can_read_agent(p.agent_id)))
  and (p.agent_id is null or not public.fn_agent_is_roster_excluded(p.agent_id))
  and not exists (
    select 1 from native_keys n
    where n.carrier_key = p.carrier_key and n.site_deal_id = p.site_deal_id
      and n.written = coalesce(public.fn_carrier_bucket_written(p.status_bucket), false)
  )
  and not exists (
    select 1 from native_keys n
    where n.carrier_key = p.carrier_key and n.policy_key = p.policy_key
      and n.written = coalesce(public.fn_carrier_bucket_written(p.status_bucket), false)
  )
  and not exists (
    select 1 from public.v_agentlink_book_scoped b
    where (case lower(btrim(b.carrier)) when 'chubb' then 'combined' else lower(btrim(b.carrier)) end)=p.carrier_key
      and public.fn_carrier_pn_key(b.policy_number)=p.policy_key
      and (b.agent_id is not null or public.fn_book_agent_name_known(b.agent_name))
      and (b.is_dead is not true or not coalesce(public.fn_carrier_bucket_written(p.status_bucket),false))
  )
  and not exists (
    select 1 from public.production_external_deals e
    where e.source not in ('carrier_ethos','carrier_chubb')
      and (case lower(btrim(e.carrier)) when 'chubb' then 'combined' else lower(btrim(e.carrier)) end)=p.carrier_key
      and public.fn_carrier_pn_key(e.policy_number)=p.policy_key
      and lower(coalesce(e.status,'')) not in ('duplicate','lapsed','cancelled','charged_back','withdrawn','not_taken','declined')
      and not public.fn_agent_is_roster_excluded(e.agent_id)
  );

-- The production projection reads the same scoped imports five times to display
-- them and remove duplicate posts. Keep the caller's snapshot for this statement.
-- Edit only that inner projection so other production sources keep their own scope.
do $migration$
declare
  definition text := pg_get_viewdef('public.v_production_canonical'::regclass, true);
  anchor constant text := 'WITH external_ranked AS (';
  tail_anchor constant text := 'FROM v_deal_comp_split_credit ';
  source_name constant text := 'FROM v_agentlink_book_scoped ';
  start_at integer := strpos(definition, anchor);
  end_at integer := strpos(definition, tail_anchor);
  projection text;
begin
  if strpos(definition, 'scoped_imports AS MATERIALIZED (') > 0 then return; end if;
  if start_at = 0 or end_at <= start_at then
    raise exception 'Cannot locate the canonical import projection';
  end if;
  projection := substr(definition, start_at, end_at - start_at);
  if length(projection) - length(replace(projection, source_name, '')) <> 5 * length(source_name) then
    raise exception 'Unexpected number of scoped import reads';
  end if;
  projection := replace(projection, source_name, 'FROM scoped_imports ');
  projection := replace(projection, anchor, 'WITH scoped_imports AS MATERIALIZED (
    SELECT deal_key, agent_id, agent_name, client_name, carrier, product, policy_number,
           annual_premium, posted_date, effective_date, status, imported_at, face_amount, is_dead
    FROM public.v_agentlink_book_scoped
  ), external_ranked AS (');
  execute 'create or replace view public.v_production_canonical with (security_invoker=true) as ' ||
    substr(definition, 1, start_at - 1) || projection || substr(definition, end_at);
end;
$migration$;
commit;
