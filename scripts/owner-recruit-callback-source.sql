-- The caller embeds the existing, owner-scoped licensed calendar roster and verified social reports.
with roster as materialized (/* LICENSED_ROSTER */), sam as (select '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid id),
social as (select * from jsonb_to_recordset(/* SOCIAL_REPORTS */) as s(source_key text,person text,source text,source_url text,phone text,handle text,reported_at timestamptz,called_at timestamptz)),
apps as (select r.application_id,a.instagram_handle,lower(trim(a.email)) email,r.person,greatest(r.reported_at,a.license_approved_at) reported_at,r.registry_verified,case when a.phone_bad_at is null then a.phone end phone from roster r join public.applications a on a.id=r.application_id),
matched as (
  select s.*,m.application_id,m.email,m.registry_verified as verified,m.phone as app_phone from social s
  left join lateral (select a.* from apps a where (s.source='Instagram' and s.handle<>'' and lower(trim(leading '@' from a.instagram_handle))=s.handle)
    or (s.phone is not null and right(regexp_replace(s.phone,'[^0-9]','','g'),10)=right(regexp_replace(a.phone,'[^0-9]','','g'),10)) order by a.reported_at desc,a.application_id limit 1) m on true
  where not exists (select 1 from public.applications a where ((s.source='Instagram' and lower(trim(leading '@' from a.instagram_handle))=s.handle)
      or (s.phone is not null and right(regexp_replace(s.phone,'[^0-9]','','g'),10)=right(regexp_replace(a.phone,'[^0-9]','','g'),10)))
      and (a.do_not_contact_at is not null or a.contracted_at is not null or a.terminated_at is not null or a.closed_at is not null or a.status::text in ('contracting','hired','producing','rejected','disqualified','lapsed','onboarding')
        or (a.recruiting_owner_user_id is not null and a.recruiting_owner_user_id<>(select id from sam)) or exists(select 1 from public.agents g where g.source_application_id=a.id)))
    and not exists (select 1 from public.profiles p join public.agents g on g.profile_id=p.id where s.phone is not null and right(regexp_replace(s.phone,'[^0-9]','','g'),10)=right(regexp_replace(p.phone,'[^0-9]','','g'),10))
), candidates as (
  select s.source_key,s.person,s.source,s.source_url,coalesce(s.phone,s.app_phone) phone,s.application_id,s.email,coalesce(s.verified,false) registry_verified,s.reported_at,s.called_at from matched s
  union all select 'application:'||a.application_id,a.person,'Application','https://galaxyfinancial.org/dashboard/recruiting/licensed',a.phone,a.application_id,a.email,a.registry_verified,a.reported_at,null::timestamptz from apps a
), grouped as (
  select c.*,row_number() over(partition by coalesce(c.application_id::text,nullif(right(regexp_replace(c.phone,'[^0-9]','','g'),10),''),c.source_key)
    order by (c.source='Application'),c.reported_at nulls last,c.source_key) as priority from candidates c
), callbacks as (
  select c.source_key,c.person,c.source,c.source_url,c.phone,c.registry_verified,c.reported_at,c.application_id,
    greatest(c.called_at, (select max(l.logged_at) from public.application_contact_log l where l.application_id=c.application_id and l.logged_by=(select id from sam) and l.logged_at>=coalesce(c.reported_at,'-infinity'::timestamptz) and l.channel='call' and l.outcome in ('called','voicemail','connected','no_answer','spoke','completed')), b.completed) called_at,b.next_time appointment_at
  from grouped c left join lateral (
    select max(e.outcome_at) filter(where e.outcome_by=(select id from sam) and e.outcome_at>=coalesce(c.reported_at,'-infinity'::timestamptz) and e.outcome in ('completed','hired','contracted','callback','no_answer','bad_number')) completed,
      min(e.scheduled_at) filter(where e.scheduled_at>now() and e.calendly_event_uri is not null and e.owner_user_id=(select id from sam)) next_time
    from public.interview_events e where e.canceled_at is null and not e.is_backfill_duplicate and (e.application_id=c.application_id or (nullif(c.email,'')=lower(trim(e.invitee_email))) or (nullif(right(regexp_replace(c.phone,'[^0-9]','','g'),10),'')=right(regexp_replace(e.invitee_phone,'[^0-9]','','g'),10)))
  ) b on true where c.priority=1
)
select statement_timestamp() checked_at, coalesce(jsonb_agg(to_jsonb(callbacks) order by source_key),'[]'::jsonb) rows from callbacks;
