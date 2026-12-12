-- Join outstanding carrier debt to the same agent and policy shown in the chargeback selector.
create or replace function public.owner_carrier_debt() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare snapshot jsonb;
begin
 if not public.is_sam() then raise insufficient_privilege; end if;
 select to_jsonb(b) into snapshot from (
 select s.as_of,s.personal,s.team,s.total,s.rounded,s.policy_rows,'Carrier statement' as source from galaxy_operations.owner_debt_statements s where carrier='Ethos'
 union all
 select m.snapshot_on,m.personal_debt,m.rolled_up_debt,m.total_outstanding_debt,false,
 coalesce((select jsonb_agg(jsonb_build_object('agent',c.agent_name,'amount',c.amount,'policy',c.policy_number,'created',c.chargeback_on)) from public.carrier_book_chargebacks c where c.carrier='Ethos' and c.source='debt_outstanding' and c.last_seen_on=m.snapshot_on),'[]'::jsonb),
 'Ethos import' from public.carrier_live_metrics m where m.carrier='Ethos' and m.total_outstanding_debt is not null
 ) b order by b.as_of desc,b.rounded desc limit 1;
 return jsonb_build_object('balance', snapshot, 'agents', (
   with book as (
     select distinct agent_id, policy_number, nullif(trim(agent_name),'') as carrier_name
     from public.carrier_book_policies
     where carrier='Ethos' and agent_id is not null and nullif(trim(policy_number),'') is not null
   ), policies as (
     select agent_id,count(distinct policy_number) as policies,
       array_agg(distinct carrier_name order by carrier_name) filter (where carrier_name is not null) as aliases
     from book group by agent_id
   ), ledger as (
     select c.agent_id,count(distinct c.policy_number) filter(where exists(
       select 1 from book p where p.agent_id=c.agent_id and p.policy_number=c.policy_number
     )) as affected,jsonb_agg(jsonb_build_object('policy',c.policy_number,'amount',c.amount,
        'created',c.chargeback_on,'source',c.source) order by c.chargeback_on desc) as rows
     from public.carrier_book_chargebacks c
     where c.carrier='Ethos' and c.source='comp_ledger' and c.agent_id is not null group by c.agent_id
   ), statement_rows as (
     select row from jsonb_array_elements(coalesce(snapshot->'policy_rows','[]'::jsonb)) as r(row)
   ), matched as (
     -- A policy that has multiple writers requires the statement's source-agent name.
     select r.row, (array_agg(distinct b.agent_id))[1] as agent_id
     from statement_rows r join book b on b.policy_number=r.row->>'policy'
     where lower(trim(r.row->>'agent'))=lower(b.carrier_name)
     group by r.row having count(distinct b.agent_id)=1
   ), outstanding as (
     select agent_id,jsonb_agg(row order by row->>'created' desc) as rows
     from matched group by agent_id
   )
   select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.display_name,
     'aliases',coalesce(p.aliases,'{}'::text[]),'affected',coalesce(l.affected,0),
     'policies',coalesce(p.policies,0),'rows',coalesce(l.rows,'[]'::jsonb),
     'outstanding_rows',coalesce(o.rows,'[]'::jsonb)) order by a.display_name),'[]'::jsonb)
   from public.agents a left join policies p on p.agent_id=a.id
   left join ledger l on l.agent_id=a.id left join outstanding o on o.agent_id=a.id
   where p.agent_id is not null or l.agent_id is not null
 ));
end $$;
