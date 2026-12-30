-- Signed-in book readers may see their production rows. Coverage review's
-- private name helper is unavailable to them, even inside a barrier view.
-- Normalize the supplied row's name here using the same expression.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '8s';

create or replace view public.v_posted_split_production with (security_barrier=true) as
with originals as materialized (
  select d.id,d.agent_id,s.partner_agent_id,s.posting_share_percent,d.client_first_name,d.client_last_name,
    lower(regexp_replace(btrim(coalesce(d.client_first_name,'') || ' ' || coalesce(d.client_last_name,'')),
      '[[:space:]]+', ' ', 'g')) as insured,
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

commit;
