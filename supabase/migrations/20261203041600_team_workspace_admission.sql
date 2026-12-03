-- Grant admission from server-owned staffing or completed onboarding evidence.
create function public.galaxy_workspace_admitted() returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and (
 exists(select 1 from public.user_roles r where r.user_id=auth.uid() and r.role::text in ('admin','manager','va_manager','va','recruiter') and not exists
 (select 1 from public.agents a where a.user_id=r.user_id and (a.is_deactivated or a.status::text='terminated')))
 or exists(select 1 from public.agents a where a.user_id=auth.uid() and a.status::text='active'
 and not coalesce(a.is_deactivated,false) and not coalesce(a.is_inactive,false)
 and (a.contracted_at is not null or a.onboarding_completed_at is not null or a.production_unlocked_at is not null
 or a.first_deal_at is not null or a.has_production_access=true)))
$$;
revoke all on function public.galaxy_workspace_admitted() from public,anon;
grant execute on function public.galaxy_workspace_admitted() to authenticated,service_role;
-- Apply to all signed-in PostgREST data paths, including SECURITY DEFINER reporting RPCs.
-- Applicant status stays accessible through the same limited status lookup as the public application.
create function public.galaxy_require_workspace() returns void language plpgsql stable set search_path='' as $$
declare path text:=current_setting('request.path',true);
begin
 if current_user <> 'authenticated' or path in ('/rpc/galaxy_workspace_admitted','/rpc/get_application_status','/rpc/has_licensing_proof','/rpc/my_workspace_application') then return; end if;
 if not public.galaxy_workspace_admitted() then raise insufficient_privilege using message='Your application is awaiting team access.'; end if;
end $$;
revoke all on function public.galaxy_require_workspace() from public;
grant execute on function public.galaxy_require_workspace() to anon,authenticated,service_role;
alter role authenticator set pgrst.db_pre_request='public.galaxy_require_workspace';
notify pgrst,'reload config';

-- Realtime authorization does not pass through PostgREST.
do $$ declare r record; begin
 for r in select distinct schemaname,tablename from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' loop
   execute format('create policy team_workspace_admission on %I.%I as restrictive for select to authenticated using ((select public.galaxy_workspace_admitted()))',r.schemaname,r.tablename);
 end loop;
end $$;

create function public.recent_team_deal_meteors() returns table(id uuid,name text)
language sql stable security invoker set search_path='' as $$
 select d.id,a.display_name from public.deals d join public.agents a on a.id=d.agent_id
 where public.galaxy_workspace_admitted() and d.posted_at between now()-interval '24 hours' and now()
 and d.source='apex_native' and d.duplicate_of_deal_id is null and d.status::text in ('submitted','approved','issued','active','in_force','needs_review','pending')
 and nullif(trim(a.display_name),'') is not null order by d.posted_at desc limit 8
$$;
revoke all on function public.recent_team_deal_meteors() from public,anon;
grant execute on function public.recent_team_deal_meteors() to authenticated;

create function public.my_workspace_application() returns table(id uuid,first_name text,status text,license_progress text,license_status text,created_at timestamptz)
language sql stable security definer set search_path='' as $$
 select a.id,a.first_name::text,a.status::text,a.license_progress::text,a.license_status::text,a.created_at
 from auth.users u join public.applications a on lower(a.email)=lower(u.email)
 where u.id=auth.uid() and u.email_confirmed_at is not null order by a.created_at desc,a.id limit 1
$$;
revoke all on function public.my_workspace_application() from public,anon;
grant execute on function public.my_workspace_application() to authenticated;
