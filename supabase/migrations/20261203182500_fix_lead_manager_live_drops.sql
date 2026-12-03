-- Lead Manager's POS preview and assignment repeatedly evaluated the entire protected book.
-- Use the indexed POS phone set once, then apply the existing live qualification and identity checks.
-- The independent write trigger still checks every new item.
set local lock_timeout='2s';

create or replace function galaxy_operations.pos_drop_phones() returns text[]
language sql stable set search_path='' as $$
  select array(
    select p.phone10 from public.mat_lead_pool p
    where p.source='marketing' and p.flags @> '{"pos_inventory":true}' and p.phone10 is not null
    union
    select p.phone10 from public.v_recent_pending_policy_leads p where p.phone10 is not null
  );
$$;
revoke all on function galaxy_operations.pos_drop_phones() from public, anon, authenticated;

-- The source and slim rows are published by the same atomic inventory refresh.
-- Reuse its cross-source phone flags. DNC on either phone, sales, active packs,
-- pending releases and protected-book aliases are still checked live.
create or replace view public.cached_book_lead_candidates with (security_invoker=true) as
with held as materialized (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null),
base as (
  select m.source,m.lead_id,m.phone10,m.first_name,m.last_name,m.email,m.state,m.age,m.tier,m.tags,
         m.flags,m.lead_age_days,m.under_9mo,
         f.flag_true_dnc or d.phone10 is not null or old_dnc.phone10 is not null as true_dnc,
         f.current_client,f.needs_review,
         exists(select 1 from public.lead_resale_ledger r where r.phone10=m.phone10) as already_sold,
         exists(select 1 from public.lead_bundle_items i where i.phone10=m.phone10 and i.removed_at is null) as in_bundle
  from public.mat_lead_pool m
  join public.mat_lead_pool_slim f on f.rid=m.rid and f.source=m.source and f.phone10=m.phone10
  left join public.lead_contact_dnc d on d.phone10=m.phone10
  left join public.lead_contact_dnc old_dnc on old_dnc.phone10=m.flags->>'replaced_phone10'
  where not exists(select 1 from public.v_recent_pending_policy_leads recent
                   where m.source='marketing' and recent.lead_id=m.lead_id)
  union all select * from public.v_recent_pending_policy_candidates
)
select b.* from base b
where not exists(select 1 from held where held.phone10=b.phone10)
  and not exists(select 1 from held where held.phone10=b.flags->>'replaced_phone10');

-- Keep sort, phone masking, role checks, evidence and receipts on their established paths.
-- Patch only the candidate inputs so independent releases cannot overwrite each other's changes.
do $patch$
declare signature text; body text; edit record;
begin
  foreach signature in array array['public.lead_pool_counts(text,jsonb)','public.lead_pool_assign(text,jsonb,integer,uuid,text,text)'] loop
    body:=pg_get_functiondef(signature::regprocedure);
    for edit in select * from (values
      ('public.lead_pool_counts(text,jsonb)',$old$declare result jsonb; refreshed timestamptz;$old$,$new$declare
  result jsonb;
  refreshed timestamptz;
  is_pos boolean := p_source='marketing' and coalesce(p_filters->'require_flags' ? 'pos_inventory',false);$new$),
      ('public.lead_pool_counts(text,jsonb)',$old$with candidates as materialized (
    select * from public.lead_pool_preview_candidates(p_source,p_filters)
  ), unique_ready$old$,$new$with pos_rows as materialized (
    select m.* from public.lead_pool_candidates_for_phones(p_source,p_filters,
      case when is_pos then galaxy_operations.pos_drop_phones() else array[]::text[] end) m where is_pos
  ), candidates as materialized (
    select m.phone10,m.tier,m.lead_age_days,m.under_9mo,(m.flags->>'true_dnc')::boolean as true_dnc,
      (m.flags->>'current_client')::boolean as current_client,(m.flags->>'import_review_required')::boolean as needs_review,
      m.already_sold,m.in_bundle from pos_rows m
    union all
    select * from public.lead_pool_preview_candidates(p_source,p_filters) where not is_pos
  ), unique_ready$new$),
      ('public.lead_pool_counts(text,jsonb)',$old$from public.lead_pool_candidates_for_phones(p_source,p_filters,array(select phone10 from sample_phones))$old$,$new$from (
      select m.* from pos_rows m where m.phone10 in (select s.phone10 from sample_phones s)
      union all
      select * from public.lead_pool_candidates_for_phones(p_source,p_filters,array(select phone10 from sample_phones)) where not is_pos
    ) sample$new$),
      ('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)',$old$  v_sort text := coalesce(p_filters->>'sort', 'tier');$old$,$new$  is_pos boolean := p_source='marketing' and coalesce(p_filters->'require_flags' ? 'pos_inventory',false);
  v_sort text := coalesce(p_filters->>'sort', 'tier');$new$),
      ('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)',$old$      with selected_phones as materialized ($old$,$new$      select m.* from public.lead_pool_candidates_for_phones(p_source,p_filters,
        case when is_pos then galaxy_operations.pos_drop_phones() else array[]::text[] end) m
      where is_pos and not (m.flags->>'blocked')::boolean
      union all
      select picked.* from (
      with selected_phones as materialized ($new$),
      ('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)',$old$      where not (m.flags->>'blocked')::boolean
    ) q$old$,$new$      where not (m.flags->>'blocked')::boolean
      ) picked where not is_pos
    ) q$new$)
    ) edits(target,anchor,replacement) where target=signature loop
      continue when position(edit.replacement in body)>0;
      if length(body)-length(replace(body,edit.anchor,''))<>length(edit.anchor) then
        raise exception 'Unexpected lead selection in % near %',signature,left(edit.anchor,52);
      end if;
      body:=replace(body,edit.anchor,edit.replacement);
    end loop;
    execute body;
  end loop;
end $patch$;

-- Keep a lead-only departure hold distinct from a temporary pause on automatic refills.
alter table public.lead_agent_holds add column if not exists departure_confirmed boolean not null default false;
update public.lead_agent_holds h set departure_confirmed=true
where h.user_id='9307a329-a54d-4393-9024-c50bb5afe715' and h.lifted_at is null
  and h.reason='Former agent. Sam confirmed departure December 3, 2026. Pause lead drops.'
  and not h.departure_confirmed and exists (
    select 1 from public.agents a where a.id='0bf065c7-268f-4f4a-8d43-6243ff97915d' and a.user_id=h.user_id
  );

create or replace function galaxy_operations.lead_recipient_available(p_user uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.agents a
    left join public.applications ap on ap.id=a.source_application_id
    where a.user_id=p_user and a.status::text='active' and not coalesce(a.is_inactive,false)
      and not coalesce(a.is_deactivated,false) and coalesce(a.canonical_agent_id,a.id)=a.id
      and ap.terminated_at is null
      and not exists (select 1 from public.roster_exclusions x where x.agent_id=a.id)
  ) and not exists (
    select 1 from public.lead_agent_holds h where h.user_id=p_user and h.lifted_at is null and h.departure_confirmed
  );
$$;
revoke all on function galaxy_operations.lead_recipient_available(uuid) from public,anon,authenticated;

-- Filter the chooser and both schedulers before they allocate. Recheck the recorded
-- recipient on every fresh grant, including an old picker, pack share or starter job.
do $migration$
declare entry record; body text;
begin
  for entry in select * from (values
    ('public.lead_assignable_agents(text)','and a.user_id is not null',
      'and a.user_id is not null and galaxy_operations.lead_recipient_available(a.user_id)'),
    ('public.fn_morning_lead_candidates()','when p.user_id is null then ''no_login''',
      'when p.user_id is null then ''no_login'' when not galaxy_operations.lead_recipient_available(p.user_id) then ''departed'''),
    ('public.fn_starter_pack_candidates()','when public.fn_agent_is_suspended(p.id)',
      'when not galaxy_operations.lead_recipient_available(p.user_id) then ''departed'' when public.fn_agent_is_suspended(p.id)'),
    ('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)','where a.user_id = p_agent_user_id and a.status = ''active''',
      'where a.user_id = p_agent_user_id and a.status = ''active'' and galaxy_operations.lead_recipient_available(p_agent_user_id)')
  ) e(signature,anchor,replacement)
  loop
    body:=pg_get_functiondef(entry.signature::regprocedure);
    continue when position(entry.replacement in body)>0;
    if length(body)-length(replace(body,entry.anchor,''))<>length(entry.anchor) then
      raise exception 'Unexpected recipient predicate in %',entry.signature;
    end if;
    execute replace(body,entry.anchor,entry.replacement);
  end loop;
end $migration$;

create or replace function galaxy_operations.guard_lead_drop_recipient() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.revoked_at is not null then return new; end if;
  if tg_op='UPDATE' and old.revoked_at is null and old.user_id=new.user_id and old.bundle_id=new.bundle_id then return new; end if;
  if exists(select 1 from public.lead_bundles b where b.id=new.bundle_id and b.format='client_leads')
    and not galaxy_operations.lead_recipient_available(new.user_id) then
    raise exception 'This agent is no longer eligible for new leads. Choose an active agent.' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function galaxy_operations.guard_lead_drop_recipient() from public,anon,authenticated;
create or replace trigger guard_lead_drop_recipient before insert or update of user_id,revoked_at,bundle_id
on public.lead_bundle_grants for each row execute function galaxy_operations.guard_lead_drop_recipient();
