-- 2026-12-07 incident: licensed agents who finished every required orientation film
-- (e.g. Izayah Bland) stayed on the onboarding screen because workspace membership
-- also required a contracting/onboarding/production stamp that nothing sets when the
-- films finish. A licensed, active agent who has completed orientation is a member.
-- Unlicensed applicants remain gated exactly as before.
create or replace function galaxy_operations.workspace_membership(p_user uuid)
returns text language sql stable set search_path to '' as $function$
  select case
    when exists (
      select 1 from public.user_roles r where r.user_id = p_user
      and r.role::text in ('admin','manager','va_manager','va','recruiter')
      and not exists (select 1 from public.agents a where a.user_id = r.user_id
        and (a.is_deactivated or a.status::text = 'terminated'))
    ) then 'staff'
    when exists (
      select 1 from public.agents a where a.user_id = p_user and a.status::text = 'active'
      and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
      and (a.contracted_at is not null or a.onboarding_completed_at is not null
        or a.production_unlocked_at is not null or a.first_deal_at is not null or a.has_production_access
        or (a.license_status::text = 'licensed'
            and not exists (select 1 from galaxy_operations.next_required_orientation(p_user,'licensed'))))
    ) then 'member'
  end
$function$;
