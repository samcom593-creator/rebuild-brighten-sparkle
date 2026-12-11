begin;
set local lock_timeout='2s';

-- Retire the separate team roll call. Policy history and delivery receipts stay intact.
select cron.unschedule(jobid) from cron.job where jobname='galaxy-policy-issued-congrats';
drop function if exists public.fn_post_policy_issued_congrats();

-- Positive policy transitions have their own private event. Other transitions retain their existing rules.
create or replace trigger trg_queue_policy_status_slack after insert on public.carrier_book_status_events
  for each row when (new.to_bucket not in ('active','not_taken')) execute function public.fn_queue_policy_status_slack();

create or replace function galaxy_operations.queue_private_deal_notice()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  deal uuid;
  kind text;
  key text;
begin
  if tg_table_name='commission_ledger' then
    deal := new.deal_id;
    kind := 'deal.commission_paid';
    key := kind||':'||new.id::text;
  else
    select p.site_deal_id into deal from public.carrier_book_policies p
      where p.carrier=new.carrier and p.policy_key=new.policy_key;
    kind := 'deal.policy_issued';
    key := kind||':'||new.id::text;
  end if;
  if deal is not null then
    insert into public.outbox_events(aggregate_type,aggregate_id,event_type,destination,payload,idempotency_key)
    values ('deal',deal,kind,'slack','{}'::jsonb,key) on conflict (idempotency_key) do nothing;
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.queue_private_deal_notice() from public,anon,authenticated;
create trigger queue_private_policy_issued after insert on public.carrier_book_status_events
  for each row when (new.from_bucket='pending' and new.to_bucket='active') execute function galaxy_operations.queue_private_deal_notice();
create trigger queue_private_commission_paid after insert or update of status,actual_paid_date,amount on public.commission_ledger
  for each row when (new.status='paid' and new.actual_paid_date is not null and new.amount>0)
  execute function galaxy_operations.queue_private_deal_notice();

-- Old workers must never deliver a pending positive notice via their channel fallback.
insert into public.outbox_events(aggregate_type,aggregate_id,event_type,destination,payload,idempotency_key)
select 'deal',d.id,'deal.policy_issued','slack','{}'::jsonb,'private:'||e.idempotency_key
from public.outbox_events e join public.deals d on d.id=e.aggregate_id
where e.destination='slack' and e.event_type='policy.status_changed' and e.payload->>'toBucket'='active'
  and e.status not in ('delivered','cancelled_retired','processing') and e.locked_at is null
  and not exists(select from public.messaging_delivery_receipts r where r.outbox_event_id=e.id and r.status in ('delivered','claimed'))
on conflict(idempotency_key) do nothing;

update public.outbox_events set status='cancelled_retired',processed_at=now(),locked_at=null,updated_at=now(),
  last_error_redacted='Replaced by private submitter notices'
  where destination='slack' and event_type='policy.status_changed' and payload->>'toBucket'='active'
    and status not in ('delivered','cancelled_retired');

insert into public.messaging_route_rules(installation_id,event_type,destination_id,audience_scope,priority,batch_policy,is_enabled)
select r.installation_id,k.kind,r.destination_id,r.audience_scope,r.priority,r.batch_policy,r.is_enabled
from public.messaging_route_rules r join public.messaging_destinations dst on dst.id=r.destination_id
cross join (values ('deal.commission_paid'),('deal.policy_issued')) as k(kind)
where r.event_type='policy.status_changed' and dst.purpose='manager_ops'
on conflict (installation_id,event_type,destination_id,audience_scope) do nothing;

-- Resolve from the durable deal at delivery, including retries. A delegate, alias with a different
-- login, assist, or carrier name match cannot become the recipient. An ambiguous identity stays private.
create or replace function public.private_deal_slack_recipient(p_deal uuid,p_kind text,p_installation uuid)
returns text language sql stable security definer set search_path='' as $$
  select case when count(distinct i.slack_user_id)=1 then min(i.slack_user_id) end
  from public.deals d join public.agents a on a.id=d.agent_id and a.user_id=d.submitted_by_user_id
  join public.messaging_identity_links i on i.agent_id=a.id and i.installation_id=p_installation
    and i.verification_status='verified' and i.slack_user_id ~ '^[UW][A-Z0-9]{8,}$'
  join public.messaging_workspace_installations w on w.id=i.installation_id and w.status='active'
    and w.environment='production' and w.provider='slack'
  where d.id=p_deal and d.duplicate_of_deal_id is null and d.posted_at is not null
    and d.carrier_id is not null and coalesce(d.contract_writer_agent_id,d.agent_id)=a.id
    and not exists (select from public.deal_comp_splits s where s.deal_id=d.id and s.used_partner_portal)
    and not exists (select from public.messaging_identity_links other where other.installation_id=i.installation_id
      and other.slack_user_id=i.slack_user_id and other.verification_status='verified' and other.agent_id<>a.id)
    and not exists (select from public.carrier_book_policies b join public.agents listed on listed.id=b.agent_id
      where b.site_deal_id=d.id and coalesce(listed.canonical_agent_id,listed.id)<>coalesce(a.canonical_agent_id,a.id))
    and galaxy_operations.verified_carrier_contract(a.id,d.carrier_id)
    and case p_kind
      when 'deal.commission_paid' then exists (select from public.commission_ledger l where l.deal_id=d.id
        and l.agent_id=a.id and l.status='paid' and l.actual_paid_date<=current_date and l.amount>0)
      when 'deal.policy_issued' then exists (select from public.carrier_book_policies b where b.site_deal_id=d.id
        and b.agent_id=a.id and b.status_bucket='active')
      else false end
$$;
revoke all on function public.private_deal_slack_recipient(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.private_deal_slack_recipient(uuid,text,uuid) to service_role;

commit;
