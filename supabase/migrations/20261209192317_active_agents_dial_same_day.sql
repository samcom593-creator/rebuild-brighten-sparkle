-- Sam 2026-12-09: agents coming out of training must dial the same day. Every
-- active agent who signed in after hire was sent to the "finish onboarding"
-- screen until a contracting/onboarding/production stamp existed, or (licensed
-- only) every orientation film was watched. 54 active agents were held there,
-- including Andres Sanabria Velasquez and Garrett King on 12-09.
--
-- Rule now: an active agent (not deactivated, not inactive, not terminated) is a
-- workspace member. Blocked or suspended logins stay closed in
-- galaxy_workspace_admitted(). Who gets leads is still decided by the lead gate
-- (team-cleared and not paused), not here. Applied live 2026-12-09 before this
-- file merged; create-or-replace, so the deploy re-run is a no-op.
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
    ) then 'member'
  end
$function$;
