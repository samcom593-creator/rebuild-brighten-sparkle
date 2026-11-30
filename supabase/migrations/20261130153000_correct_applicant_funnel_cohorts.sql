-- Compare mature partial applications with new application records from the
-- same intake period. An older application with the same email is not evidence
-- that the current attempt was completed.
create or replace view public.v_applicant_funnel_health as
with settings as (
  select 28 as window_days, 2 as mature_hours, 10 as min_starts, 50 as crit_rate_pct
), partial_window as (
  select lower(btrim(p.email)) as email, p.created_at,
         coalesce(p.email, '') ~* '\+test|^test|test@|example\.com|\+qa|demo@'
           or coalesce(p.email, '') ilike 'sam.com593%' as is_test
  from public.partial_applications p
  cross join settings s
  where p.created_at >= now() - make_interval(days => s.window_days)
    and p.created_at <= now()
), partial_stats as (
  select
    count(*) filter (where p.email <> '' and not p.is_test
      and p.created_at < now() - make_interval(hours => s.mature_hours))::integer as starts,
    count(*) filter (where p.email <> '' and not p.is_test
      and p.created_at < now() - make_interval(hours => s.mature_hours)
      and exists (
        select 1 from public.applications a
        where a.record_type = 'application'
          and lower(btrim(a.email)) = p.email
          -- The browser's asynchronous partial write can finish after submit.
          and a.created_at between p.created_at - interval '5 minutes' and now()
      ))::integer as completed,
    count(*) filter (where p.is_test)::integer as test_rows_excluded
  from partial_window p
  cross join settings s
), application_stats as (
  select
    count(*) filter (where a.created_at >= now() - make_interval(days => s.window_days))::integer as apps_window,
    count(*) filter (where a.created_at >= now() - make_interval(days => 2 * s.window_days)
      and a.created_at < now() - make_interval(days => s.window_days))::integer as apps_prior_4w,
    max(a.created_at) as newest_app
  from public.applications a
  cross join settings s
  where a.record_type = 'application' and a.created_at <= now()
)
select p.starts, p.completed,
       round(100.0 * p.completed / nullif(p.starts, 0), 1) as completion_pct,
       p.test_rows_excluded, a.apps_window, a.apps_prior_4w,
       round(extract(epoch from now() - a.newest_app) / 3600.0, 1) as newest_app_hours_ago,
       s.window_days, s.mature_hours, s.min_starts, s.crit_rate_pct,
       case when p.starts < s.min_starts then 'insufficient_starts'
            when 100.0 * p.completed / nullif(p.starts, 0) < s.crit_rate_pct then 'conversion_break'
            else 'converting' end as verdict
from partial_stats p cross join application_stats a cross join settings s;

revoke all on public.v_applicant_funnel_health from public, anon, authenticated;
grant select on public.v_applicant_funnel_health to service_role;

comment on view public.v_applicant_funnel_health is
  'Operational aggregate. Mature partial records matched to application creation by normalized email and chronology. Five-minute grace covers asynchronous partial writes. Prior volume is the adjacent 28-day window. Repeated submissions that update existing applications are outside this creation metric.';
