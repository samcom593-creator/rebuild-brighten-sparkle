begin;
set local lock_timeout = '2s';

-- A synced sale can appear under the agent whose carrier portal was used.
-- Attach the mirror only when the producer, carrier, policy and insured (or
-- effective date + exact AP) agree AND there is one match in each direction.
-- The read returns only the caller's authorized producer credits.
create or replace view public.v_posted_split_production with (security_barrier=true) as
with originals as materialized (
  select d.id,d.agent_id,s.partner_agent_id,s.posting_share_percent,d.client_first_name,d.client_last_name,
    public.deal_coverage_name(d.client_first_name,d.client_last_name) as insured,
    d.product_sold,d.policy_number,d.annual_premium,d.effective_date,d.status,d.posted_at,
    greatest(d.updated_at,s.partner_posted_at) as updated_at,c.name as carrier,
    case lower(btrim(c.name)) when 'chubb' then 'combined' else lower(btrim(c.name)) end as carrier_key,
    public.fn_carrier_pn_key(d.policy_number) as policy_key,
    d.duplicate_of_deal_id is null and not exists (select 1 from public.v_carrier_dead_site_deals x where x.deal_id=d.id)
      and lower(coalesce(d.status,'')) not in ('draft','duplicate','lapsed','cancelled','canceled','charged_back','withdrawn','not_taken','declined') as eligible
  from public.deal_comp_splits s join public.deals d on d.id=s.deal_id and d.agent_id=s.posting_agent_id
  join public.carriers c on c.id=d.carrier_id
  where d.source::text='apex_native' and d.posted_at is not null and d.annual_premium is not null
    and not public.fn_agent_is_roster_excluded(d.agent_id)
), mirrors as materialized (
  select b.deal_key,b.agent_id,b.annual_premium,b.effective_date,b.status,b.is_dead,b.imported_at,
    public.fn_carrier_pn_key(b.policy_number) as policy_key,lower(btrim(b.client_name)) as insured,
    case lower(btrim(b.carrier)) when 'chubb' then 'combined' else lower(btrim(b.carrier)) end as carrier_key
  from public.v_agentlink_book_scoped b
  where b.agent_id in (select agent_id from originals union select partner_agent_id from originals)
), candidates as (
  select d.id,b.* from originals d join mirrors b using(carrier_key,policy_key)
  where b.agent_id in (d.agent_id,d.partner_agent_id) and
    ((d.insured<>'' and b.insured=d.insured) or (b.effective_date=d.effective_date and b.annual_premium=d.annual_premium))
  union all
  select d.id,b.* from originals d join mirrors b using(carrier_key,insured,effective_date,annual_premium)
  where (d.policy_key is null or b.policy_key is null) and d.insured<>'' and b.agent_id in (d.agent_id,d.partner_agent_id)
), matches as (
  select c.*,count(*) over(partition by id) as book_matches,count(*) over(partition by deal_key) as split_matches
  from candidates c
), allocation as (
  select d.*,m.deal_key,m.status as mirror_status,m.imported_at,
    coalesce(m.annual_premium,d.annual_premium) as gross,
    round(coalesce(m.annual_premium,d.annual_premium)*d.posting_share_percent/100,2) as writer_ap,
    d.eligible and m.is_dead is not true as counted
  from originals d left join matches m on m.id=d.id
  where m.id is null or (m.book_matches=1 and m.split_matches=1)
)
select case when part.writer then d.id::text else 'shared-deal:'||d.id end as row_key,
  case when part.writer then 'apex_native' else 'shared_deal' end as origin,
  a.id as agent_id,coalesce(a.display_name,'Agent') as agent_name,
  case when part.writer then btrim(concat_ws(' ',d.client_first_name,d.client_last_name)) end as client_name,
  d.carrier,d.product_sold as product,case when part.writer then d.policy_number end as policy_number,
  case when part.writer then coalesce(d.writer_ap,d.gross) else d.gross-d.writer_ap end as annual_premium,
  (d.posted_at at time zone 'America/Phoenix')::date as posted_date,d.effective_date,
  coalesce(d.mirror_status,d.status) as status,greatest(d.updated_at,d.imported_at) as synced_at,
  md5(d.deal_key) as mirror_key_hash,d.counted
from allocation d cross join lateral (values(d.agent_id,true),(d.partner_agent_id,false)) part(agent_id,writer)
join public.agents a on a.id=part.agent_id
where not public.fn_agent_is_roster_excluded(a.id)
  and (current_user not in ('anon','authenticated') or public.production_can_read_agent(a.id));
revoke all on public.v_posted_split_production from public,anon,authenticated;
grant select on public.v_posted_split_production to authenticated,service_role;

-- Keep the existing read path for all unrelated sources. The auxiliary read
-- contains two rows per shared application and exposes no client data on the
-- partner's row. Hash-only mirror references never expose external identifiers.
do $migration$
declare base text := pg_get_viewdef('public.v_production_canonical'::regclass,true);
begin
  if strpos(base,'v_posted_split_production')>0 then return; end if;
  if strpos(base,'v_deal_comp_split_credit')=0 or strpos(base,'v_unlogged_carrier_book')=0 then
    raise exception 'Unexpected production source definition';
  end if;
  execute format($view$
    create or replace view public.v_production_canonical with (security_invoker=true) as
    with splits as materialized (select * from public.v_posted_split_production)
    select b.* from (%s) b
    where (b.origin not in ('apex_native','shared_deal') or b.row_key not in (select s.row_key from splits s))
      and (b.origin<>'agentlink' or md5(b.row_key) not in (select s.mirror_key_hash from splits s where s.mirror_key_hash is not null))
      and (b.origin<>'apex_native' or b.row_key not in (select d.id::text from public.deals d where d.duplicate_of_deal_id is not null))
    union all
    select row_key,origin,agent_id,agent_name,client_name,carrier,product,policy_number,
      annual_premium,posted_date,effective_date,status,synced_at from splits where counted
  $view$,regexp_replace(base,';[[:space:]]*$',''));
end $migration$;

-- Apply the same scoped credits to policies that later close or lapse. The
-- partner receives the carrier standing even when the portal linked only by
-- policy number; the number and the carrier's free-form notes stay private.
do $status$
declare definition text := pg_get_functiondef('public.dashboard_deal_status(date,date)'::regprocedure);
  old_dead text := 'from public.deals d' || chr(10) || '      join public.v_carrier_dead_site_deals';
  old_join text := 'left join public.agents portal_partner';
  old_number text := 'public.fn_carrier_pn_key(s.policy_number)';
begin
  if strpos(definition,'v_posted_split_production')>0 then return; end if;
  if strpos(definition,old_dead)=0 or strpos(definition,old_join)=0 or strpos(definition,old_number)=0
     or strpos(definition,$anchor$'status_raw', j.status_raw$anchor$)=0 or strpos(definition,'    union all' || chr(10) || '    select p.row_key,p.origin')=0 then
    raise exception 'Unexpected dashboard policy status definition';
  end if;
  definition := replace(definition, '    union all' || chr(10) || '    select p.row_key,p.origin', $union$
       and d.id::text not in (select s.row_key from public.v_posted_split_production s where s.origin='apex_native')
    union all
    select s.row_key,s.origin,s.agent_id,s.agent_name,s.client_name,s.carrier,s.product,
      s.policy_number,s.annual_premium,s.posted_date,false,
      case lower(s.status) when 'lapsed' then 'lapsed' when 'charged_back' then 'lapsed'
        when 'withdrawn' then 'withdrawn' when 'not_taken' then 'not_taken' when 'declined' then 'declined' end,
      s.status
    from public.v_posted_split_production s
    where not s.counted and s.posted_date>=p_start and s.posted_date<p_end
    union all
    select p.row_key,p.origin$union$);
  definition := replace(definition,old_join,'left join public.deals original on original.id=split.deal_id ' || old_join);
  definition := replace(definition,old_number,'public.fn_carrier_pn_key(coalesce(s.policy_number,original.policy_number))');
  definition := replace(definition,$old$'status_raw', j.status_raw$old$,$new$'status_raw', case when j.origin<>'shared_deal' then j.status_raw end$new$);
  definition := replace(definition,$old$'close_reason', j.close_reason$old$,$new$'close_reason', case when j.origin<>'shared_deal' then j.close_reason end$new$);
  execute definition;
end $status$;

-- Refresh through the existing serialized worker.
update public.truth_refresh_state set dirty=true,updated_at=now() where name='production';
commit;
