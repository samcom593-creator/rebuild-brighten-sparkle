-- Only share the contract-review version between marks and the hire clock.
-- PostgreSQL can then skip the production freshness scan when a caller only
-- selects contracting and lead-grant fields. Full clock reads still include it.
create or replace view public.v_licensed_hire_clock with (security_barrier = true) as
with review_version as materialized (
  select version from public.contract_review_config where singleton
), cfg as (
  select public.fn_contracting_required_carriers() as required,
         nullif(btrim(coalesce((select s.value from public.system_settings s where s.key = 'contracting_owner_agent_id'::text), ''::text)), ''::text) as owner_setting,
         coalesce((select array_agg(f.origin order by f.origin) as array_agg
                     from public.v_production_origin_freshness f
                    where f.verdict = any (array['DARK'::text, 'DYING'::text])), '{}'::text[]) as dark_origins,
         coalesce((select lower(btrim(s.value)) from public.system_settings s where s.key = 'dialer_status'), 'unset') as dialer_status
    from review_version
), pop as (
  select g.agent_id, g.hired_at, g.first_name, g.manager_id, g.marked_count, g.required_missing, g.has_deal, g.gap
    from public.fn_licensed_contracting_gaps() g(agent_id, hired_at, first_name, manager_id, marked_count, required_missing, has_deal, gap)
   where public.apex_is_admin()
      or public.has_role(auth.uid(), 'manager'::public.app_role) and public.apex_can_read_agent(g.agent_id)
      or current_user = any (array['postgres'::name, 'service_role'::name, 'supabase_admin'::name])
), base as (
  select p.agent_id, p.first_name, p.hired_at, p.manager_id, p.marked_count, p.required_missing, p.gap, p.has_deal,
         floor(extract(epoch from now() - p.hired_at) / 86400::numeric)::integer as days_since_hire,
         a.user_id,
         a.nipr_number,
         (select jsonb_object_agg(m.carrier_key, m.confirmed_at) as jsonb_object_agg
            from public.contract_review_marks m cross join review_version
           where m.agent_id = p.agent_id and m.version = review_version.version) as marks,
         (exists (select 1 from public.agent_contract_profile cp where cp.agent_id = p.agent_id)) as contract_profile_present,
         (select min(ie.scheduled_at) as min
            from public.interview_events ie
           where ie.call_track = 'onboarding'::text and ie.canceled_at is null
             and (ie.agent_id in (select a2.id from public.agents a2 where a2.id = p.agent_id or a2.canonical_agent_id = p.agent_id))) as onboarding_call_booked_at,
         (exists (select 1
                    from public.interview_events ie
                   where ie.call_track = 'onboarding'::text and ie.canceled_at is null and ie.scheduled_at < now()
                     and (ie.agent_id in (select a2.id from public.agents a2 where a2.id = p.agent_id or a2.canonical_agent_id = p.agent_id)))) as onboarding_call_held,
         (select min(g.granted_at) as min
            from public.lead_bundle_grants g
           where g.user_id = a.user_id and a.user_id is not null and g.revoked_at is null) as lead_grant_at,
         -- definer twin: the invoker v_agent_first_deal_any_source denies every signed-in reader (see part 2)
         (select f.first_deal_at from public.v_agent_first_deal_definer f where f.agent_id = p.agent_id) as first_deal_at
    from pop p
    join public.agents a on a.id = p.agent_id
)
select b.agent_id,
       b.first_name,
       b.hired_at,
       b.days_since_hire,
       b.manager_id,
       (select coalesce(nullif(split_part(btrim(coalesce(m.display_name, ''::text)), ' '::text, 1), ''::text), 'Unnamed'::text) as "coalesce"
          from public.agents m where m.id = b.manager_id) as manager_first_name,
       case when cfg.owner_setting ~ '^[0-9a-f-]{36}$'::text then cfg.owner_setting::uuid else b.manager_id end as owner_agent_id,
       case when cfg.owner_setting ~ '^[0-9a-f-]{36}$'::text then 'contracting_owner'::text else 'manager'::text end as owner_source,
       (nullif(regexp_replace(coalesce(b.nipr_number, ''::text), '\D'::text, ''::text, 'g'::text), ''::text) ~ '^[0-9]{5,10}$'::text) is true as has_npn,
       b.contract_profile_present,
       coalesce(b.marks, '{}'::jsonb) as marks,
       b.marked_count,
       cfg.required as required_carriers,
       b.required_missing,
       case
         when cardinality(cfg.required) = 0 and b.marked_count = 0 then 'no_record'::text
         when cardinality(cfg.required) = 0 then 'marked_required_unset'::text
         when cardinality(b.required_missing) = 0 then 'required_complete'::text
         when b.marked_count = 0 then 'no_record'::text
         else 'partial'::text
       end as contracting_state,
       b.onboarding_call_booked_at,
       b.onboarding_call_held,
       ds.first_dial_at as dialer_first_dial_at,
       coalesce(ds.dials_14d, 0) as dials_14d,
       coalesce(ds.dials_total, 0) as dials_total,
       coalesce(ds.has_open_seat, false) as has_open_seat,
       b.lead_grant_at,
       b.first_deal_at,
       cardinality(cfg.dark_origins) > 0 as production_truth_degraded,
       cfg.dark_origins,
       case
         when b.first_deal_at is not null then 'has_deal'::text
         when cardinality(cfg.dark_origins) > 0 then 'unprovable'::text
         else 'none'::text
       end as first_deal_state,
       (select max(x.x) as max from unnest(array[3, 7, 14, 21]) x(x) where (b.hired_at + make_interval(days => x.x)) <= now()) as last_checkpoint,
       (select min(x.x) as min from unnest(array[3, 7, 14, 21]) x(x) where (b.hired_at + make_interval(days => x.x)) > now()) as next_checkpoint,
       (select b.hired_at + make_interval(days => min(x.x)) from unnest(array[3, 7, 14, 21]) x(x) where (b.hired_at + make_interval(days => x.x)) > now()) as next_checkpoint_at,
       b.gap and b.first_deal_at is null and b.days_since_hire >= 7 as stalled,
       case
         when b.first_deal_at is not null then 'Producing'::text
         when b.gap then 'Get a carrier contract on file'::text
         when b.onboarding_call_booked_at is null then 'Book the onboarding call'::text
         when coalesce(ds.dials_any_source_14d, 0) >= 300 then 'Coach the close (dialing, no deal)'::text
         -- PKG2: a dialer seat is a next action only while the dialer exists (dialer_status = 'active').
         when cfg.dialer_status = 'active' and not coalesce(ds.has_open_seat, false) and coalesce(ds.dials_14d, 0) = 0
           then 'Decide on a dialer seat'::text
         when b.lead_grant_at is null then 'Decide on starter leads'::text
         else 'Get the first deal'::text
       end as next_action,
       -- appended 2026-11-12 (PKG2)
       cfg.dialer_status,
       coalesce(ds.app_calls_14d, 0) as app_calls_14d,
       coalesce(ds.dials_any_source_14d, 0) as dials_any_source_14d,
       ds.app_last_activity_at
  from base b
  cross join cfg
  left join public.v_agent_dialer_state ds on ds.agent_id = b.agent_id;

