begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';

-- A recorded first sale can satisfy the course requirement, so an ordinary
-- profile update must not manufacture or erase that historical milestone.
-- Trusted server reconcilers keep their existing SECURITY DEFINER write path.
create or replace function galaxy_operations.guard_first_sale_history()
returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' and new.first_deal_at is null then return new; end if;
  if tg_op='UPDATE' and new.first_deal_at is not distinct from old.first_deal_at then return new; end if;
  if current_user in ('authenticated','anon') and not coalesce(public.is_sam(),false) then
    raise insufficient_privilege using message='First-sale history is maintained from recorded production.';
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.guard_first_sale_history() from public,anon,authenticated;
drop trigger if exists guard_first_sale_history on public.agents;
create trigger guard_first_sale_history before insert or update of first_deal_at on public.agents
  for each row execute function galaxy_operations.guard_first_sale_history();

-- A known expiry cannot be erased or extended by self-service to revive old
-- verification. The role setting retains the caller's role inside the existing
-- SECURITY DEFINER profile RPC; current_user alone would see its trusted owner.
-- New dates and earlier dates remain editable, while renewals need admin review.
create or replace function galaxy_operations.guard_recorded_license_expiry()
returns trigger language plpgsql set search_path='' as $$
begin
  if old.license_expires_at is null
    or new.license_expires_at is not distinct from old.license_expires_at
    or (new.license_expires_at is not null and new.license_expires_at<old.license_expires_at) then
    return new;
  end if;
  if current_user in ('authenticated','anon')
    or current_setting('role',true) in ('authenticated','anon') then
    if not coalesce(public.is_owner(),false) then
      raise insufficient_privilege using message='Extending or clearing a recorded license expiry requires verified administrative review.';
    end if;
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.guard_recorded_license_expiry() from public,anon,authenticated;
drop trigger if exists guard_recorded_license_expiry on public.agents;
create trigger guard_recorded_license_expiry before update of license_expires_at on public.agents
  for each row execute function galaxy_operations.guard_recorded_license_expiry();

-- Contracting evidence relies on the verified agent mirror remaining trusted.
-- Own-row profile UPDATE is otherwise allowed, so an agent must not restore that
-- mirror after changing NPN. The existing self-profile RPC already clears both
-- fields; authorized SECURITY DEFINER verifiers and service writes keep working.
create or replace function galaxy_operations.guard_npn_verification()
returns trigger language plpgsql set search_path='' as $$
begin
  if current_user not in ('authenticated','anon') or coalesce(public.is_owner(),false) then
    return new;
  end if;
  if tg_op='UPDATE' and new.nipr_number is distinct from old.nipr_number then
    new.nipr_verified := false;
    new.nipr_verified_at := null;
    return new;
  end if;
  if tg_op='INSERT' then
    if new.nipr_verified is true or new.nipr_verified_at is not null then
      raise insufficient_privilege using message='NPN verification requires an authorized verifier.';
    end if;
  elsif row(new.nipr_verified,new.nipr_verified_at) is distinct from row(old.nipr_verified,old.nipr_verified_at)
    and (new.nipr_verified is true or new.nipr_verified_at is not null) then
    raise insufficient_privilege using message='NPN verification requires an authorized verifier.';
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.guard_npn_verification() from public,anon,authenticated;
drop trigger if exists guard_npn_verification on public.agents;
create trigger guard_npn_verification before insert or update of nipr_number,nipr_verified,nipr_verified_at on public.agents
  for each row execute function galaxy_operations.guard_npn_verification();

-- Training belongs inside the workspace. Login depends only on the existing
-- staffing approval and active identity; no lesson or film is an admission gate.
create or replace function public.galaxy_workspace_admitted()
returns boolean language plpgsql stable security definer set search_path='' as $$
declare learner uuid := auth.uid();
begin
  if learner is null or galaxy_operations.workspace_membership(learner) is null then return false; end if;
  if public.fn_user_login_blocked(learner) is distinct from false
    or public.fn_user_is_suspended(learner) is distinct from false then return false; end if;
  if public.is_sam() then return true; end if;
  return galaxy_operations.required_orientation_track(learner) is not null;
end $$;

-- A typed NPN, a claimed license, a course-purchase screenshot or a manager's
-- attestation is not license verification. Reuse the restricted registry and
-- contracting evidence already recorded by the existing review workflows.
create or replace function galaxy_operations.lead_license_verified(p_user uuid)
returns boolean language plpgsql stable set search_path='' as $$
declare
  root_id uuid;
  current_npn text;
  profile_verified boolean := false;
  family uuid[];
begin
  if p_user is null or p_user is distinct from auth.uid() then return false; end if;
  root_id := public.training_canonical_self_id();
  if root_id is null then return false; end if;
  select btrim(a.nipr_number),a.nipr_verified is true into current_npn,profile_verified from public.agents a
    where a.id=root_id and a.license_status::text='licensed'
      and (a.nipr_verified_at is null or a.nipr_verified_at<=now())
      and (a.license_expires_at is null
        or (a.license_expires_at at time zone 'UTC')::date >= (now() at time zone 'America/Phoenix')::date);
  if current_npn is null or current_npn !~ '^[0-9]{1,10}$' then return false; end if;
  select array_agg(a.id) into family from public.agents a
    where coalesce(nullif(a.canonical_agent_id,a.id),a.id)=root_id
      and btrim(a.nipr_number)=current_npn;

  if exists(select 1 from public.agents a
    join public.applications app on app.id=a.source_application_id
    join auth.users u on u.id=p_user and u.email_confirmed_at is not null
      and lower(btrim(u.email))=lower(btrim(app.email))
    join public.notification_log n on n.metadata->>'application_id'=app.id::text
      and n.metadata->>'npn'=current_npn and n.created_at=app.nipr_verified_at
    where a.id=any(family) and app.license_status::text='licensed'
      and app.nipr_verified is true and btrim(app.nipr_number)=current_npn
      and n.notification_type='recruit_license_verification' and n.status='verified'
      and n.created_at<=now()) then return true; end if;

  return profile_verified and exists(select 1 from public.contracting_ethos_approvals e
    where e.agent_id=any(family) and e.evidence_mode='verified'
      and e.npn_verified_at is not null and e.npn_verified_at<=now()
      and e.npn_verified_by is not null and nullif(btrim(e.npn_verified_source),'') is not null
      and e.license_verified_at is not null and e.license_verified_at<=now()
      and e.license_verified_by is not null and nullif(btrim(e.license_evidence_ref),'') is not null);
end $$;
revoke all on function galaxy_operations.lead_license_verified(uuid) from public,anon,authenticated;

create or replace function public.galaxy_lead_access()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  learner uuid := auth.uid();
  approved boolean := public.galaxy_workspace_admitted();
  owner_exempt boolean := approved and public.is_sam();
  has_sale boolean := false;
  verified boolean := false;
  passed integer := 0;
  course_needed boolean := true;
begin
  if learner is not null and galaxy_operations.required_orientation_track(learner) is not null then
    has_sale := galaxy_operations.orientation_has_recorded_sale(learner);
    verified := galaxy_operations.lead_license_verified(learner);
    passed := coalesce(galaxy_operations.free_sales_passed_count(learner),0);
  end if;
  course_needed := not (owner_exempt or has_sale);
  return jsonb_build_object(
    'allowed',approved and (owner_exempt or (verified and (not course_needed or passed=6))),
    'workspace_eligible',approved,
    'license_verified',verified,'license_required',not owner_exempt,
    'course_complete',passed=6,'course_required',course_needed,
    'course_passed_count',passed,'has_recorded_sale',has_sale);
end $$;

create or replace function public.galaxy_leads_admitted()
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce((public.galaxy_lead_access()->>'allowed')::boolean,false);
$$;
revoke all on function public.galaxy_lead_access(),public.galaxy_leads_admitted() from public,anon;
grant execute on function public.galaxy_lead_access(),public.galaxy_leads_admitted() to authenticated,service_role;

-- Keep dashboard, training, profile and licensing routes usable. The lead gate
-- also covers direct RPC calls, including SECURITY DEFINER phone-reveal paths.
create or replace function public.galaxy_require_workspace()
returns void language plpgsql stable set search_path='' as $$
declare
  path text := current_setting('request.path',true);
  personal_leads boolean;
  lead_operations boolean;
begin
  if current_user<>'authenticated' or path in (
    '/rpc/galaxy_workspace_admitted','/rpc/galaxy_lead_access','/rpc/galaxy_leads_admitted',
    '/rpc/get_application_status','/rpc/has_licensing_proof','/rpc/my_workspace_application',
    '/rpc/galaxy_orientation_status','/rpc/galaxy_orientation_checkpoint',
    '/rpc/galaxy_free_sales_course','/rpc/galaxy_sales_lesson_checkpoint','/rpc/galaxy_submit_sales_quiz'
  ) then return; end if;
  if not public.galaxy_workspace_admitted() then
    raise insufficient_privilege using message='Your application is awaiting team access.';
  end if;
  personal_leads := path ~ '^/rpc/my_lead_';
  lead_operations := path ~ '^/rpc/(lead_bundle_|lead_item_|lead_pool_)'
    or path='/rpc/lead_call_evidence_audit'
    or path in ('/leads','/lead_bundles','/lead_bundle_grants','/lead_bundle_items',
      '/lead_bundle_events','/lead_item_recordings','/lead_phone_reveals','/lead_dial_taps');
  if (personal_leads or lead_operations) and not public.galaxy_leads_admitted()
    and not (not personal_leads and public.can_view_sold_calls()) then
    raise insufficient_privilege using message='Verify your insurance license and complete the required sales course to open Leads.';
  end if;
end $$;

-- Realtime and direct table access do not necessarily use the REST pre-request
-- hook. Existing staff Lead Manager permissions stay separate from prospecting.
do $$
declare relation_name text;
begin
  foreach relation_name in array array['leads','lead_bundles','lead_bundle_grants',
    'lead_bundle_items','lead_bundle_events','lead_item_recordings','lead_phone_reveals','lead_dial_taps']
  loop
    if to_regclass(format('public.%I',relation_name)) is not null then
      execute format('drop policy if exists require_lead_training on public.%I',relation_name);
      execute format('create policy require_lead_training on public.%I as restrictive for all to authenticated
        using ((select public.galaxy_leads_admitted()) or ((select public.galaxy_workspace_admitted()) and (select public.can_view_sold_calls())))
        with check ((select public.galaxy_leads_admitted()) or ((select public.galaxy_workspace_admitted()) and (select public.can_view_sold_calls())))',relation_name);
    end if;
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
