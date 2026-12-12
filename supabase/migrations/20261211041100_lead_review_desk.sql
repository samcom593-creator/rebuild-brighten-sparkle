begin;
set local lock_timeout='2s';

create or replace function public.owner_lead_review() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not coalesce(public.is_sam() or public.is_owner(),false) or auth.uid() is null then raise insufficient_privilege; end if;
 with base as (
   select m.*,galaxy_operations.lead_channel_mix(hand,dialer,unique_leads) as mix
   from galaxy_operations.lead_use_metrics m
 ), peers as (select mix,sum(mature)::bigint as sample,sum(mature_converted)::bigint as successes from base group by mix),
 ids as (select user_id from base union select user_id from galaxy_operations.lead_review_limits where released_at is null union select user_id from galaxy_operations.lead_review_economics),
 report as (
  select i.user_id,coalesce(a.display_name,'Agent') as name,coalesce(a.created_at>=now()-interval '30 days',false) as new_agent,
    coalesce(b.hand,0) as hand,coalesce(b.dialer,0) as dialer,coalesce(b.unique_leads,0) as leads,
    coalesce(b.confirmed_returns,0) as returns,coalesce(b.mature_since_return,0) as since_return,
    coalesce(b.graded,0) as graded,coalesce(b.off_script,0) as off_script,coalesce(b.stale_unworked,0) as stale,
    coalesce(b.inventory,0) as inventory,b.last_return,b.calculated_at,
    l.id is not null as limited,l.reason as limit_reason,
    coalesce(b.mature_since_return>=galaxy_operations.lead_waste_limit()*3/4,false) as volume_flag,
    coalesce(b.graded>=5 and b.off_script*5>=b.graded*3,false) as script_flag,
    coalesce(b.stale_unworked>=25 and b.stale_unworked*5>=b.inventory*4,false) as effort_flag,
    galaxy_operations.low_lead_conversion(b.mature,b.mature_converted,p.sample-b.mature,p.successes-b.mature_converted) as conversion_flag,
    e.period_start,e.spend,e.net_receipts,
    round((e.net_receipts-e.spend)*100/nullif(e.spend,0),1) as roi_pct,
    coalesce((select jsonb_agg(jsonb_build_object('reason',k.reason,'key',k.evidence_key,'date',k.observed_at,'details',k.details)
      order by k.observed_at desc) from galaxy_operations.lead_review_cases k
      where k.user_id=i.user_id and k.resolved_at is null and k.reviewed_at is null),'[]'::jsonb) cases
  from ids i left join base b using(user_id) left join peers p on p.mix=b.mix
  left join lateral(select a.display_name,a.created_at from public.agents a where a.user_id=i.user_id order by (a.canonical_agent_id is null) desc,a.created_at limit 1) a on true
  left join galaxy_operations.lead_review_limits l on l.user_id=i.user_id and l.released_at is null
  left join lateral(select e.* from galaxy_operations.lead_review_economics e where e.user_id=i.user_id order by e.period_start desc limit 1) e on true
 )
 select jsonb_build_object('checked_at',(select checked_at from galaxy_operations.lead_review_settings where singleton),
   'coverage',(select jsonb_build_object('calls',call_records,'attributed',attributed_records,'transcripts',reviewable_transcripts)
      from galaxy_operations.lead_review_settings where singleton),
   'rows',coalesce(jsonb_agg(to_jsonb(report) order by limited desc,(jsonb_array_length(cases)>0) desc,
     (roi_pct<0) desc nulls last,script_flag desc,conversion_flag desc,volume_flag desc,since_return desc,name),'[]'::jsonb))
 into result from report;
 return result;
end $$;

-- Control only new lead access; never alter a sale, payout or historical lead record.
create or replace function public.owner_set_lead_review(p_user uuid,p_pause boolean,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare lim galaxy_operations.lead_review_limits%rowtype;
begin
 if auth.uid() is null or not coalesce(public.is_sam() or public.is_owner(),false) then raise insufficient_privilege; end if;
 if p_pause is null or not exists(select from public.agents a where a.user_id=p_user) then raise exception 'Choose an eligible agent.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('galaxy:cross-channel-lead-review',0));
 if p_pause then
   if length(btrim(coalesce(p_reason,''))) not between 3 and 300 then raise exception 'Give a brief reason for review.'; end if;
   insert into galaxy_operations.lead_review_limits(user_id,set_by,reason) values(p_user,auth.uid(),btrim(p_reason))
     on conflict(user_id) where released_at is null do nothing;
   if not galaxy_operations.galaxy_seat_on_call(p_user) then
     update public.dialer_agent_logins set active=false,off_reason='lead_review',updated_at=now() where user_id=p_user and active;
     if found then update galaxy_operations.lead_review_limits set seat_paused=true where user_id=p_user and released_at is null; end if;
   end if;
   update galaxy_operations.dialer_access d set allowed=false,note='Lead performance review',changed_at=now(),off_with_leads=false
    where d.allowed and not d.is_system and exists (select from galaxy_operations.readymode_personal_logins p
      join public.agents a on a.id=p.agent_id where p.rm_user_id=d.rm_user_id and a.user_id=p_user);
 else
   update galaxy_operations.lead_review_limits set released_at=now(),released_by=auth.uid()
     where user_id=p_user and released_at is null returning * into lim;
   if not found then return; end if;
   if lim.seat_paused and not galaxy_operations.lead_view_paused(p_user) then
     update public.dialer_agent_logins set active=true,off_reason=null,updated_at=now()
       where user_id=p_user and not active and off_reason='lead_review'
       and not exists(select from galaxy_operations.dialer_seat_eval() e where e.user_id=p_user and e.block is not null);
   end if;
   update galaxy_operations.dialer_access d set allowed=true,note=null,changed_at=now()
    where not d.allowed and not d.is_system and d.note='Lead performance review' and not galaxy_operations.lead_view_paused(p_user)
      and exists (select from galaxy_operations.readymode_personal_logins p join public.agents a on a.id=p.agent_id
        where p.rm_user_id=d.rm_user_id and a.user_id=p_user);
 end if;
end $$;

create or replace function public.owner_review_lead_case(p_user uuid,p_reason text,p_key text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(public.is_sam() or public.is_owner(),false) then raise insufficient_privilege; end if;
 update galaxy_operations.lead_review_cases set reviewed_at=now(),reviewed_by=auth.uid()
   where user_id=p_user and reason=p_reason and evidence_key=p_key and reviewed_at is null;
end $$;

create or replace function public.owner_record_lead_economics(p_user uuid,p_month date,p_spend numeric,p_net_receipts numeric,p_evidence text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(public.is_sam() or public.is_owner(),false) then raise insufficient_privilege; end if;
 if not exists(select from public.agents a where a.user_id=p_user) or p_month is null or extract(day from p_month)<>1
    or p_month>=date_trunc('month',now() at time zone 'America/Phoenix')::date or p_spend is null or p_spend<=0
    or p_net_receipts is null or p_spend::text in ('NaN','Infinity','-Infinity')
    or p_net_receipts::text in ('NaN','Infinity','-Infinity') then raise exception 'Provide reconciled amounts for a completed month.'; end if;
 insert into galaxy_operations.lead_review_economics(user_id,period_start,spend,net_receipts,evidence,recorded_by)
 values(p_user,p_month,p_spend,p_net_receipts,btrim(p_evidence),auth.uid())
 on conflict(user_id,period_start) do update set spend=excluded.spend,net_receipts=excluded.net_receipts,
    evidence=excluded.evidence,recorded_by=excluded.recorded_by,recorded_at=now();
end $$;
revoke all on function public.owner_lead_review(),public.owner_set_lead_review(uuid,boolean,text),
 public.owner_review_lead_case(uuid,text,text),public.owner_record_lead_economics(uuid,date,numeric,numeric,text) from public,anon;
grant execute on function public.owner_lead_review(),public.owner_set_lead_review(uuid,boolean,text),
 public.owner_review_lead_case(uuid,text,text),public.owner_record_lead_economics(uuid,date,numeric,numeric,text) to authenticated;
commit;
