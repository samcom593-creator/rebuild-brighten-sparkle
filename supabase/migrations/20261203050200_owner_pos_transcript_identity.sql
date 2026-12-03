-- Link the integer pipeline identifier through the carrier client to its native UUID.
create or replace function galaxy_operations.pos_transcript_refs(p_id uuid) returns table(source text,call_at timestamptz,transcript_id uuid)
language plpgsql stable security definer set search_path='' as $$
declare i public.owner_priority_items; digits text;
begin
 select * into strict i from public.owner_priority_items where id=p_id and kind='pos';
 digits:=right(regexp_replace(i.phone,'[^0-9]','','g'),10);
 return query
 with matched as (
 select r.id,r.call_started_at from public.readymode_dialer_calls r
 where r.agent_id=i.agent_id and (
 exists(select 1 from public.readymode_booking_packets p where p.call_id=r.id and nullif(trim(i.policy_number),'') in (trim(p.policy_number),trim(p.booked_policy_number)) and lower(trim(p.carrier))=lower(trim(i.carrier)))
 or (digits ~ '^[2-9][0-9]{2}[2-9][0-9]{6}$' and r.lead_phone10=digits and r.disposition='Completed Sale'
 and r.call_started_at between i.happened_at-interval '3 days' and i.happened_at+interval '1 hour'
 and not exists(select 1 from public.deals d where d.agent_id=i.agent_id and d.id is distinct from i.deal_id
 and right(regexp_replace(d.client_phone,'[^0-9]','','g'),10)=digits and d.duplicate_of_deal_id is null and d.posted_at between r.call_started_at-interval '1 hour' and r.call_started_at+interval '3 days')))
 )
 select 'ReadyMode'::text,m.call_started_at,t.id from matched m cross join lateral
 (select x.id from public.readymode_call_transcripts x where x.call_id=m.id and nullif(trim(x.raw_text),'') is not null order by x.transcribed_at desc limit 1) t
 union all
 select 'Client sale transcript'::text,t.created_at,t.id from public.deals d
 join public.agentlink_clients ac on ac.insuracloud_pipeline_client_id=d.pipeline_client_id
 join public.producer_client_call_links l on l.client_id=ac.id and l.category='sale'
 join public.call_transcripts t on t.id=l.transcript_id where d.id=i.deal_id and t.agent_id=i.agent_id and nullif(trim(t.transcript),'') is not null
 and t.created_at between i.happened_at-interval '3 days' and i.happened_at+interval '1 day';
end $$;
revoke all on function galaxy_operations.pos_transcript_refs(uuid) from public,anon,authenticated;
