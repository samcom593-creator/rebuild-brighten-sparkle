-- An owner-provided carrier statement may be newer than the last successful portal import.
create table galaxy_operations.owner_debt_statements(
 carrier text not null, as_of date not null, personal numeric not null, team numeric not null, total numeric not null,
 rounded boolean not null default false, policy_rows jsonb not null default '[]', primary key(carrier,as_of)
);
revoke all on galaxy_operations.owner_debt_statements from public, anon, authenticated;
create function public.owner_carrier_debt() returns jsonb language plpgsql stable security definer set search_path='' as $$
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
 return jsonb_build_object('balance',snapshot,'agents',(
 with policies as (select agent_id,count(distinct policy_number) as policies from public.carrier_book_policies where agent_id is not null and carrier='Ethos' and policy_number is not null group by 1),
 cb as (select c.agent_id,count(distinct c.policy_number) filter(where exists(select 1 from public.carrier_book_policies p where p.agent_id=c.agent_id and p.carrier=c.carrier and p.policy_number=c.policy_number)) as affected,
 jsonb_agg(jsonb_build_object('policy',c.policy_number,'amount',c.amount,'created',c.chargeback_on,'source',c.source) order by c.chargeback_on desc) as rows
 from public.carrier_book_chargebacks c where c.carrier='Ethos' and c.source='comp_ledger' and c.agent_id is not null group by 1)
 select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.display_name,'affected',coalesce(cb.affected,0),'policies',coalesce(p.policies,0),'rows',coalesce(cb.rows,'[]'::jsonb)) order by a.display_name),'[]'::jsonb)
 from public.agents a left join policies p on p.agent_id=a.id left join cb on cb.agent_id=a.id where p.agent_id is not null or cb.agent_id is not null));
end $$;
revoke all on function public.owner_carrier_debt() from public,anon;
grant execute on function public.owner_carrier_debt() to authenticated;
