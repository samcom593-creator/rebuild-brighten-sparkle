-- The existing plaque insert trigger renders the shareable image in the same transaction.
create function galaxy_operations.populate_daily_plaques(day date) returns void language plpgsql security definer set search_path='' as $$
declare today date:=(now() at time zone 'America/Phoenix')::date;
begin
 if day>today then return; end if;
 insert into public.plaque_awards(agent_id,milestone_type,milestone_date,amount,amount_at_time,badge_label,share_slug)
 select coalesce(m.canonical_agent_id,d.agent_id),'first_deal_of_day',day,p.annual_premium,p.annual_premium,'First deal of the day',gen_random_uuid()::text
 from public.v_production_canonical p join public.deals d on d.id::text=p.row_key
 left join public.v_agent_canonical_map m on m.agent_id=d.agent_id
 where p.posted_date=day and p.origin='apex_native' and p.annual_premium>0 and d.posted_at is not null and d.agent_id is not null
 and not exists(select 1 from public.plaque_awards a where a.milestone_type='first_deal_of_day' and a.milestone_date=day)
 order by d.posted_at,d.id limit 1 on conflict do nothing;
 if day=today then return; end if;
 with ranks as (select item from jsonb_array_elements(galaxy_operations.production_recognition_report(day,false,null)->'producers') item)
 insert into public.plaque_awards(agent_id,milestone_type,milestone_date,amount,amount_at_time,badge_label,share_slug)
 select (item->>'id')::uuid,'daily_top_producer',day,(item->>'ap')::numeric,(item->>'ap')::numeric,'Top producer of the day',gen_random_uuid()::text
 from ranks where (item->>'ap')::numeric=(select max((item->>'ap')::numeric) from ranks)
 on conflict do nothing;
end $$;
revoke all on function galaxy_operations.populate_daily_plaques(date) from public,anon,authenticated;
select cron.schedule('galaxy-digital-deal-plaques','3,18,33,48 * * * *',$job$select galaxy_operations.populate_daily_plaques((now() at time zone 'America/Phoenix')::date-n) from generate_series(0,1) n$job$);
