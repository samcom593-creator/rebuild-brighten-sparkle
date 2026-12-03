-- An MGN workbook receipt is not an Agent Hub identity. Keep the two sources separate.
create table galaxy_operations.contract_profile_evidence (
  agent_id uuid primary key references public.agents(id),
  licensed_once boolean not null default false,
  hub_id uuid unique,
  hub_status text check (hub_status in ('approved','pending','inactive')),
  checked_at timestamptz,
  checked_by uuid,
  check ((hub_id is null) = (hub_status is null))
);
create table galaxy_operations.contract_release_answers (
  id bigint generated always as identity primary key,
  agent_id uuid references public.agents(id),
  intake_id uuid references public.contracting_intakes(id),
  carriers text[] not null,
  recorded_at timestamptz not null default now(),
  check (num_nonnulls(agent_id,intake_id) = 1),
  unique(agent_id), unique(intake_id)
);
revoke all on galaxy_operations.contract_profile_evidence, galaxy_operations.contract_release_answers from public, anon, authenticated;
alter table galaxy_operations.contract_profile_evidence enable row level security;
alter table galaxy_operations.contract_release_answers enable row level security;

create function galaxy_operations.remember_contract_license() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.license_status = 'licensed' or (tg_op = 'UPDATE' and old.license_status = 'licensed') then
    insert into galaxy_operations.contract_profile_evidence(agent_id,licensed_once)
      values(new.id,true) on conflict(agent_id) do update set licensed_once=true
      where not contract_profile_evidence.licensed_once;
  end if;
  return new;
end;
$$;
revoke all on function galaxy_operations.remember_contract_license() from public;
create trigger contracts_remember_license after insert or update of license_status on public.agents
for each row execute function galaxy_operations.remember_contract_license();

insert into galaxy_operations.contract_profile_evidence(agent_id,licensed_once)
select a.id,true from public.agents a where a.license_status='licensed' or a.licensed_at is not null
or exists(select 1 from public.contracting_intakes i where i.agent_id=a.id and i.license_status='licensed')
or exists(select 1 from public.applications app where app.id=a.source_application_id and (app.license_status='licensed' or app.licensed_at is not null));

create function galaxy_operations.release_carriers(p jsonb) returns text[]
language plpgsql immutable set search_path='' as $$
declare result text[];
begin
  if p->'needs_release' = 'false'::jsonb then return '{}'::text[]; end if;
  if p->'needs_release' is distinct from 'true'::jsonb or jsonb_typeof(p->'release_carriers') is distinct from 'array' then
    raise exception 'Choose whether you need a carrier release.' using errcode='22023';
  end if;
  if jsonb_array_length(p->'release_carriers') not between 1 and 25 or exists (
    select 1 from jsonb_array_elements(p->'release_carriers') e where jsonb_typeof(e)<>'string'
      or length(btrim(e#>>'{}')) not between 1 and 100) then
    raise exception 'Enter the names of the carriers that require a release.' using errcode='22023';
  end if;
  select array_agg(distinct btrim(s) order by btrim(s)) into result from jsonb_array_elements_text(p->'release_carriers') s;
  return result;
end;
$$;
revoke all on function galaxy_operations.release_carriers(jsonb) from public;

-- First public disclosure is replay-safe. Signed-in agents can correct it on their own profile.
create function public.submit_contract_join(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare answer text[] := galaxy_operations.release_carriers(p); result jsonb;
begin
  if exists (select 1 from public.contracting_intakes i where i.npn=p->>'npn'
      and (lower(btrim(i.email)) is distinct from lower(btrim(p->>'email')) or
        (i.upline_agent_id is not null and i.upline_agent_id<>(p->>'actor_agent_id')::uuid
         and not exists (select 1 from public.fn_hierarchy_first_hops(array[(p->>'actor_agent_id')::uuid]) h where h.member=i.upline_agent_id))))
    or exists(select 1 from public.agents a where a.nipr_number=p->>'npn' and coalesce(a.canonical_agent_id,a.id)=a.id
      and not exists(select 1 from public.fn_hierarchy_first_hops(array[(p->>'actor_agent_id')::uuid]) h where h.member=a.id)) then
    return jsonb_build_object('ok',false,'verdict','needs_fix','field','form','message','Your manager must review this identity before contracting.');
  end if;
  result := public.submit_downline_contracting(p,false);
  if (result->>'ok')::boolean then
    insert into galaxy_operations.contract_release_answers(intake_id,carriers)
    values((result->>'intake_id')::uuid,answer) on conflict(intake_id) do nothing;
  end if;
  return result;
end;
$$;
revoke all on function public.submit_contract_join(jsonb) from public,anon,authenticated;
grant execute on function public.submit_contract_join(jsonb) to service_role;

create function public.record_hire_release(p_agent uuid,p jsonb) returns void
language sql security definer set search_path='' as $$
  insert into galaxy_operations.contract_release_answers(agent_id,carriers)
  values(p_agent,galaxy_operations.release_carriers(p)) on conflict(agent_id) do nothing;
$$;
revoke all on function public.record_hire_release(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.record_hire_release(uuid,jsonb) to service_role;

create function public.save_my_contract_handoff(p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb; agent uuid; answer text[] := galaxy_operations.release_carriers(p); dest text;
begin
  result := public.save_my_contracting_profile(p->>'npn',p->>'first_name',p->>'last_name',p->>'email',p->>'resident_state');
  if not coalesce((result->>'ok')::boolean,false) then return result; end if;
  agent := public.fn_contract_review_my_agent();
  insert into galaxy_operations.contract_release_answers(agent_id,carriers) values(agent,answer)
  on conflict(agent_id) do update set carriers=excluded.carriers,recorded_at=now();
  select coalesce(nullif(btrim(a.mgn_link),''),l.url) into dest from public.agents a left join public.contracting_links l on l.manager_id=a.manager_id and l.name='mgn_referral' where a.id=agent;
  return result || jsonb_build_object('mgn_url',coalesce(dest,'https://mgnagenthub.com/dashboard'));
end;
$$;
revoke all on function public.save_my_contract_handoff(jsonb) from public,anon;
grant execute on function public.save_my_contract_handoff(jsonb) to authenticated;

create function galaxy_operations.contracts_leader() returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and (public.apex_is_admin() or exists(select 1 from public.agents a
    where a.id=public.fn_contracting_caller_agent() and a.is_manager and a.status='active' and not coalesce(a.is_deactivated,false)));
$$;
revoke all on function galaxy_operations.contracts_leader() from public;

-- The same licensed-profile gate powers dispatch, the board, and reactivation of held requests.
create view galaxy_operations.contract_profile_checks as
select a.id agent_id,
  (coalesce(e.licensed_once,false) or a.license_status='licensed' or a.licensed_at is not null) as licensed_once,
  (a.nipr_number ~ '^[0-9]{5,10}$' and exists(select 1 from auth.users u join public.profiles p on p.user_id=u.id
    where u.id=a.user_id and u.deleted_at is null and (u.banned_until is null or u.banned_until < now())
      and nullif(btrim(u.email),'') is not null and coalesce(a.profile_id,p.id)=p.id)
    and not exists(select 1 from public.agents other where other.id<>a.id and other.nipr_number=a.nipr_number
      and other.status='active' and not coalesce(other.is_deactivated,false) and coalesce(other.canonical_agent_id,other.id)=other.id)) is true as galaxy_profile_ok,
  e.hub_id,e.hub_status,e.checked_at
from public.agents a left join galaxy_operations.contract_profile_evidence e on e.agent_id=a.id;
revoke all on galaxy_operations.contract_profile_checks from public,anon,authenticated;

create function public.contract_ethos_profile_hold(p_intake uuid) returns text
language sql stable security definer set search_path='' as $$
  select case when not coalesce(c.galaxy_profile_ok,false) or not coalesce(c.licensed_once,false) or i.npn is distinct from a.nipr_number
    then 'Galaxy licensed profile needs verification'
    when c.hub_status is null or c.hub_status='inactive' then 'MGN Agent Hub profile needs verification' end
  from public.contracting_intakes i left join public.agents a on a.id=i.agent_id
  left join galaxy_operations.contract_profile_checks c on c.agent_id=a.id where i.id=p_intake;
$$;
revoke all on function public.contract_ethos_profile_hold(uuid) from public,anon,authenticated;
grant execute on function public.contract_ethos_profile_hold(uuid) to service_role;

create function public.contracts_workspace() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not galaxy_operations.contracts_leader() then raise exception 'Managers and admins only' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(b) || jsonb_build_object('on_sheet',exists(select 1 from galaxy_operations.onboarding_mgn_snapshot s
      cross join lateral jsonb_array_elements(s.roster) r where r->>'npn'=b.npn)
      or exists(select 1 from public.contracting_intake_deliveries d where d.intake_id=b.intake_id and d.destination='ethos_sheet'
        and d.state='delivered' and d.receipt->>'layout'='mgn'),
    'ethos_listed',exists(select 1 from public.ethos_callsheet_people e where e.on_ethos and e.in_latest_snapshot
      and (e.agent_id=b.agent_id or e.npn=b.npn)), 'licensed_once',c.licensed_once,'galaxy_profile_ok',c.galaxy_profile_ok,
    'hub_id',c.hub_id,'hub_status',c.hub_status,'hub_checked_at',c.checked_at,'release_carriers',answer.carriers) order by b.display_name),'[]'::jsonb)
  from public.my_contracting_downlines() b
  left join galaxy_operations.contract_profile_checks c on c.agent_id=b.agent_id
  left join lateral (select r.carriers from galaxy_operations.contract_release_answers r
    left join public.contracting_intakes i on i.id=r.intake_id
    where r.agent_id=b.agent_id or r.intake_id=b.intake_id or i.agent_id=b.agent_id
    order by (r.agent_id is not null) desc,r.recorded_at desc limit 1) answer on true);
end;
$$;
revoke all on function public.contracts_workspace() from public,anon;
grant execute on function public.contracts_workspace() to authenticated;

create function public.confirm_contract_hub_profile(p_agent uuid,p_hub uuid,p_status text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not galaxy_operations.contracts_leader() or not public.fn_contracting_scope_ok(p_agent) then
    raise exception 'Outside your contracting hierarchy' using errcode='42501';
  end if;
  if p_hub is null or p_status is null or p_status not in ('approved','pending','inactive') then
    raise exception 'Check the Agent 360 profile and its status in MGN.' using errcode='22023';
  end if;
  insert into galaxy_operations.contract_profile_evidence(agent_id,hub_id,hub_status,checked_at,checked_by)
  values(p_agent,p_hub,p_status,now(),auth.uid())
  on conflict(agent_id) do update set hub_id=excluded.hub_id,hub_status=excluded.hub_status,checked_at=excluded.checked_at,checked_by=excluded.checked_by;
  insert into public.contracting_case_events(agent_id,carrier_name,action,after,actor,source)
    values(p_agent,'Ethos','update',jsonb_build_object('kind','mgn_profile_check','hub_id',p_hub,'status',p_status),auth.uid(),'staff');
end;
$$;
revoke all on function public.confirm_contract_hub_profile(uuid,uuid,text) from public,anon;
grant execute on function public.confirm_contract_hub_profile(uuid,uuid,text) to authenticated;

-- Only our own two machine-readable profile holds are eligible for automatic retry.
create function galaxy_operations.resume_contract_profile_holds() returns void
language sql security definer set search_path='' as $$
  with ready as (
    select d.intake_id from public.contracting_intake_deliveries d
    where d.destination='ethos_sheet' and d.state='manual_review' and d.receipt->>'hold'='contract_profile'
      and public.contract_ethos_profile_hold(d.intake_id) is null
      and not exists(select 1 from public.outbox_events o where o.aggregate_type='contracting_intake' and o.aggregate_id=d.intake_id
        and o.destination='ethos_sheet' and o.status in ('pending','processing'))
    order by d.updated_at limit 30 for update skip locked
  ), resumed as (
    update public.contracting_intake_deliveries d set state='queued',receipt=null,last_error_redacted=null,updated_at=now()
    from ready where ready.intake_id=d.intake_id and d.destination='ethos_sheet' returning d.intake_id
  )
  insert into public.outbox_events(aggregate_type,aggregate_id,event_type,destination,payload,idempotency_key)
  select 'contracting_intake',intake_id,'contracting_intake_submitted','ethos_sheet',
    jsonb_build_object('intake_id',intake_id,'destination','ethos_sheet'),'contract-profile-'||gen_random_uuid() from resumed;
$$;
revoke all on function galaxy_operations.resume_contract_profile_holds() from public;
select cron.schedule('resume-contract-profile-holds','*/10 * * * *','select galaxy_operations.resume_contract_profile_holds()');

create or replace function public.fn_contracting_scope_ok(p_agent uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select p_agent is not null and galaxy_operations.contracts_leader() and (public.apex_is_admin() or
    (p_agent<>public.fn_contracting_caller_agent() and exists(
      select 1 from public.fn_hierarchy_first_hops(array[public.fn_contracting_caller_agent()]) h where h.member=p_agent)));
$$;

-- Existing authenticated callers use this same board. Gate it at the SQL boundary as well as in navigation.
do $$
declare def text := pg_get_functiondef('public.my_contracting_downlines()'::regprocedure);
        old text := 'as id, public.apex_is_admin() as admin)';
begin
  if strpos(def,old)=0 then raise exception 'Contract board definition changed'; end if;
  execute replace(def,old,'as id, public.apex_is_admin() as admin where galaxy_operations.contracts_leader())');
end;
$$;

do $$
declare def text := pg_get_functiondef('public.get_my_contracting_profile()'::regprocedure);
        old text := 'return v;';
begin
  if strpos(def,old)=0 then raise exception 'Contract profile definition changed'; end if;
  execute replace(def,old,$new$return v || jsonb_build_object('release_carriers',(
    select r.carriers from galaxy_operations.contract_release_answers r
    left join public.contracting_intakes i on i.id=r.intake_id
    where r.agent_id=v_agent or i.agent_id=v_agent
    order by (r.agent_id is not null) desc,r.recorded_at desc limit 1));$new$);
end;
$$;
