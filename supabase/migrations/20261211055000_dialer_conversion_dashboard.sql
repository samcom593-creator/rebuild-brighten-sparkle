create or replace function public.galaxy_conversion_dashboard()
returns table(agent text, seat text, mine boolean, dials bigint, talks bigint, sales bigint,
              topic text, examples bigint, sample_call uuid, stamp text, practice text, avg_sale_seconds numeric, timed_sales bigint)
language sql stable security definer set search_path = '' as $$
  with seats as materialized (
    select l.user_id, l.dialer_user, coalesce(nullif(btrim(a.display_name), ''), l.dialer_user) as name
    from public.dialer_agent_logins l
    left join lateral (select g.display_name from public.agents g where g.user_id=l.user_id order by g.created_at limit 1) a on true
    where auth.uid() is not null and (l.user_id=auth.uid() or
      (public.is_owner() and not exists(select 1 from public.user_roles r where r.user_id=l.user_id and r.role='admin')))
  ), bounds as (
    select (((now() at time zone 'America/Phoenix')::date - 6)::timestamp at time zone 'America/Phoenix') as since
  ), activity as (
    select c.dialer_user, count(*) as dials, count(*) filter(where c.talk_seconds>=60) as talks,
           count(*) filter(where c.status='SALE') as sales,
           avg(c.talk_seconds) filter(where c.status='SALE' and c.talk_seconds>0) as avg_sale_seconds,
           count(*) filter(where c.status='SALE' and c.talk_seconds>0) as timed_sales
    from public.dialer_call_log c join seats s using(dialer_user) cross join bounds
    where c.created_at>=bounds.since group by c.dialer_user
  ), matched as (
    select distinct on (s.user_id,c.id,k.topic) s.user_id,c.id,c.call_started_at,k.topic,
      coalesce(nullif(line->>'t',''),split_part(line->>'s','.',1)) as stamp
    from public.readymode_dialer_calls c join seats s on lower(s.dialer_user)=lower(c.agent_raw)
    cross join bounds
    join lateral (select t.segments from public.readymode_call_transcripts t where t.call_id=c.id order by t.transcribed_at desc limit 1) t on true
    cross join lateral jsonb_array_elements(case when jsonb_typeof(t.segments)='array' then t.segments else '[]'::jsonb end) with ordinality as x(line,ord)
    join (values ('price_cant_afford','too expensive|outside my budget|can.t afford|cannot afford'),
      ('existing_coverage','already covered|already have (life )?insurance|already have (a )?policy'),
      ('spouse_decision','(talk to|ask|check with) my (wife|husband|spouse|partner)'),
      ('think_about_it','think about it|think it over|sleep on it'),
      ('trust_scam','is this (a scam|legit)|how do i know (this|you)')) k(topic,pattern)
      on (line->>'text') ~* k.pattern
    where c.call_started_at>=bounds.since and c.raw->>'source'='galaxy_dialer'
      and upper(trim(c.disposition)) in ('NI','NOT INTERESTED')
    order by s.user_id,c.id,k.topic,x.ord
  ), ranked as (
    select distinct on (user_id) user_id, topic, count(*) as examples,
      (array_agg(id order by call_started_at desc,id))[1] as sample_call,
      (array_agg(stamp order by call_started_at desc,id))[1] as stamp
    from matched group by user_id,topic order by user_id,count(*) desc,max(call_started_at) desc,topic
  )
  select s.name,s.dialer_user,s.user_id=auth.uid(),coalesce(a.dials,0),coalesce(a.talks,0),coalesce(a.sales,0),
    r.topic,coalesce(r.examples,0),r.sample_call,r.stamp,p.status,a.avg_sale_seconds,coalesce(a.timed_sales,0)
  from seats s left join activity a using(dialer_user) left join ranked r using(user_id)
  left join lateral (select l.status from public.call_lab_sessions l cross join bounds
    where l.user_id=s.user_id and l.focus_objection_id=r.topic and l.provider<>'demo' and l.created_at>=bounds.since
    order by l.created_at desc,l.id limit 1) p on true
  order by coalesce(a.dials,0) desc,s.name,s.dialer_user
$$;
revoke all on function public.galaxy_conversion_dashboard() from public,anon;
grant execute on function public.galaxy_conversion_dashboard() to authenticated;
