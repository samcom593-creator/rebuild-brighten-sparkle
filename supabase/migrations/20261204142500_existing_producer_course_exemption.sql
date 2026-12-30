begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';

-- Prior sales remove the new-agent course requirement. They do not grant
-- membership or reactivate blocked, suspended or ambiguous agent identities.
create or replace function galaxy_operations.orientation_has_recorded_sale(p_user uuid)
returns boolean language plpgsql stable set search_path='' as $$
declare
  root_id uuid;
  family uuid[];
  business_today date := (now() at time zone 'America/Phoenix')::date;
begin
  if p_user is null or p_user is distinct from auth.uid() then return false; end if;
  root_id := public.training_canonical_self_id();
  if root_id is null then return false; end if;
  select array_agg(a.id) into family from public.agents a
    where coalesce(nullif(a.canonical_agent_id,a.id),a.id)=root_id;

  -- The historical first-sale milestone survives a later lapse. A merged
  -- alias's history belongs to the same active canonical person.
  if exists(select 1 from public.agents a where a.id=any(family)
    and a.first_deal_at is not null and a.first_deal_at<=now()) then
    return true;
  end if;

  -- The indexed snapshot includes older AgentCloud producer sales that the
  -- forward-only first-sale reconciler intentionally does not backfill.
  -- An unattributed agency daily total is not a person's sale.
  if exists(select 1 from public.mat_production_unified p
    where p.agent_id=any(family) and p.posted_date<=business_today
      and p.origin<>'external_daily_gap') then
    return true;
  end if;

  -- Fresh canonical imports qualify before the snapshot or hourly milestone
  -- reconciler catches up. Neither time window nor recent activity is required.
  return exists(select 1 from public.v_production_canonical p
    where p.agent_id=any(family) and p.posted_date<=business_today);
end $$;
revoke all on function galaxy_operations.orientation_has_recorded_sale(uuid)
  from public,anon,authenticated;

-- Keep the OID used by PostgREST, table, Storage, Realtime and worker policies.
create or replace function public.galaxy_workspace_admitted()
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  learner uuid := auth.uid();
  track text;
begin
  if learner is null or galaxy_operations.workspace_membership(learner) is null then return false; end if;
  if public.fn_user_login_blocked(learner) is distinct from false
    or public.fn_user_is_suspended(learner) is distinct from false then return false; end if;
  if public.is_sam() then return true; end if;
  track := galaxy_operations.required_orientation_track(learner);
  if track is null then return false; end if;
  if galaxy_operations.orientation_has_recorded_sale(learner) then return true; end if;
  return coalesce(galaxy_operations.free_sales_course_completed(learner),false)
    and not exists(select 1 from galaxy_operations.next_required_orientation(learner,track));
end $$;

create or replace function public.galaxy_orientation_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  learner uuid := auth.uid();
  track text := galaxy_operations.required_orientation_track(learner);
  next_film text;
  saved_position integer;
  orientation_done boolean;
  sales_count integer := 0;
  sales_done boolean;
  approved boolean := false;
  exempt boolean := false;
  admitted boolean := public.galaxy_workspace_admitted();
begin
  if track is not null then
    select f.film,f.saved_seconds into next_film,saved_position
      from galaxy_operations.next_required_orientation(learner,track) f;
    sales_count := coalesce(galaxy_operations.free_sales_passed_count(learner),0);
    approved := galaxy_operations.workspace_membership(learner) is not null;
    exempt := galaxy_operations.orientation_has_recorded_sale(learner);
  end if;
  if learner is not null and public.is_sam() and admitted then
    approved := true;
    exempt := true;
  end if;
  sales_done := sales_count=6;
  orientation_done := track is not null and next_film is null;
  -- Keep real completion receipts truthful. Exemption never marks a video
  -- watched or a lesson passed, and completed videos keep their saved progress.
  return jsonb_build_object('track',track,
    'film',case when exempt then null else next_film end,
    'position',case when exempt then 0 else coalesce(saved_position,0) end,
    'orientation_complete',orientation_done,'sales_complete',sales_done,'sales_passed_count',sales_count,
    'workspace_eligible',approved,'admitted',admitted,
    'training_required',track is not null and not exempt);
end $$;

revoke all on function public.galaxy_orientation_status(),public.galaxy_workspace_admitted() from public,anon;
grant execute on function public.galaxy_orientation_status(),public.galaxy_workspace_admitted() to authenticated;
commit;
