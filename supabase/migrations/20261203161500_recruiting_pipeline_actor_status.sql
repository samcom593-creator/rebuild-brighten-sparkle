-- The recruiting view runs function permission checks as the signed-in reader.
-- Only the caller's own eligibility is needed for its two action flags.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
set local search_path = pg_catalog;

create or replace function galaxy_operations.recruiting_actor_active()
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and not public.fn_user_login_blocked(auth.uid())
    and not public.fn_user_is_suspended(auth.uid());
$$;
revoke all on function galaxy_operations.recruiting_actor_active() from public, anon;
grant execute on function galaxy_operations.recruiting_actor_active() to authenticated, service_role;

-- Preserve the deployed view's column list, row visibility and other action checks.
-- Pin the deparser search path so these names are fully qualified.
do $migration$
declare
  source text := pg_get_viewdef('public.v_recruiting_pipeline'::regclass, false);
  before_check constant text := '((NOT public.fn_user_login_blocked(auth.uid())) AND (NOT public.fn_user_is_suspended(auth.uid())))';
  after_check constant text := 'galaxy_operations.recruiting_actor_active()';
  matches integer := cardinality(string_to_array(source, before_check)) - 1;
begin
  if matches = 2 then
    execute 'create or replace view public.v_recruiting_pipeline with (security_barrier=true) as '
      || replace(source, before_check, after_check);
  elsif matches <> 0 or cardinality(string_to_array(source, after_check)) <> 3 then
    raise exception 'Unexpected recruiting pipeline action predicates. Review the view before applying.';
  end if;

  if exists (
    select 1 from pg_rewrite r
    join pg_depend d on d.classid='pg_rewrite'::regclass and d.objid=r.oid
      and d.refclassid='pg_proc'::regclass
    where r.ev_class='public.v_recruiting_pipeline'::regclass
      and not has_function_privilege('authenticated', d.refobjid, 'execute')
  ) then
    raise exception 'The recruiting view still requires a function its signed-in readers cannot execute.';
  end if;
end;
$migration$;
commit;
