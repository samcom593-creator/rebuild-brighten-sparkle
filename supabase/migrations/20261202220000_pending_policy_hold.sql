-- A pending application is tracked independently of production credit and delivery.
-- Seven full days start on the server when the native deal is first accepted.
create table public.deal_pending_policies (
  deal_id uuid primary key references public.deals(id) on delete cascade,
  pending_since timestamptz not null default now(),
  release_at timestamptz not null default (now() + interval '168 hours'),
  released_at timestamptz,
  lead_id uuid references public.client_leads(id),
  resolved_at timestamptz,
  retry_after timestamptz,
  check (release_at = pending_since + interval '168 hours'),
  check ((released_at is null) = (lead_id is null))
);
alter table public.deal_pending_policies enable row level security;
revoke all on public.deal_pending_policies from public, anon, authenticated;
grant select on public.deal_pending_policies to service_role;
create index deal_pending_due on public.deal_pending_policies(release_at)
  where resolved_at is null and released_at is null;
create index deal_pending_recent_release on public.deal_pending_policies(released_at, lead_id)
  where resolved_at is null and released_at is not null;

-- Preserve old offline payloads and their existing 30-day input rule. Replays
-- and split-credit receipts still return before this new-application check.
do $migration$
declare
  body text := pg_get_functiondef('public.submit_apex_deal_ledger_impl(uuid,jsonb,uuid)'::regprocedure);
  -- Match the old UTC expression verbatim, then install a Phoenix business-date check.
  anchor constant text := format($a$if v_policy_number = '' and v_application_date < %s - 30 then$a$, 'current_date');
begin
  if strpos(body,anchor)=0 or strpos(body,$num$nullif(v_policy_number, ''), round(v_paid / 12, 2)$num$)=0 then
    raise exception 'Unexpected policy-number validation in deal writer';
  end if;
  -- The ledger's policy_number column is NOT NULL. Its partial unique policy
  -- index intentionally excludes empty numbers so each pending sale is distinct.
  body := replace(body,$num$nullif(v_policy_number, ''), round(v_paid / 12, 2)$num$,
                        $num$v_policy_number, round(v_paid / 12, 2)$num$);
  execute replace(body,anchor,$new$if p_payload ? 'policyNumberPending' and
      (jsonb_typeof(p_payload->'policyNumberPending') <> 'boolean'
       or (p_payload->'policyNumberPending' = 'true'::jsonb) <> (v_policy_number = '')) then
    raise exception 'Enter the carrier number or select Pending policy number.' using errcode = '22023';
  end if;
  if v_policy_number = '' and v_application_date < (now() at time zone 'America/Phoenix')::date - 30
     and p_payload->'policyNumberPending' is distinct from 'true'::jsonb then$new$);
end;
$migration$;

create function public.track_pending_policy_number() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.source,'') not in ('apex_native','apex') or new.duplicate_of_deal_id is not null
     or new.status='draft' then return new; end if;
  if public.fn_normalize_policy_number(new.policy_number) = '' then
    if tg_op = 'UPDATE' and public.fn_normalize_policy_number(old.policy_number) <> '' then
      raise exception 'A numbered deal cannot be reopened as pending.' using errcode='22023';
    end if;
    insert into public.deal_pending_policies(deal_id) values(new.id) on conflict do nothing;
  else
    update public.deal_pending_policies set resolved_at = now()
      where deal_id = new.id and resolved_at is null;
  end if;
  return new;
end;
$$;
revoke all on function public.track_pending_policy_number() from public, anon, authenticated;
create trigger track_deal_pending_number after insert or update of policy_number, source, status on public.deals
  for each row execute function public.track_pending_policy_number();

-- Give any already-saved blank native posts a full notice period on rollout.
-- Never reinterpret a carrier mirror, an identified duplicate or a numbered sale.
insert into public.deal_pending_policies(deal_id)
  select id from public.deals where source in ('apex_native','apex') and status is distinct from 'draft'
    and duplicate_of_deal_id is null
    and public.fn_normalize_policy_number(policy_number) = ''
  on conflict do nothing;

create function public.can_complete_pending_policy(p_agent uuid) returns boolean
language sql stable set search_path = '' as $$
  select auth.uid() is not null and not public.fn_user_login_blocked(auth.uid())
     and not public.fn_user_is_suspended(auth.uid()) and (
       exists(select 1 from public.agents a where a.id=p_agent and a.user_id=auth.uid())
       or public.apex_is_admin()
       or (public.apex_has_any_role(array['manager']) and public.apex_can_read_agent(p_agent)));
$$;
revoke all on function public.can_complete_pending_policy(uuid) from public, anon, authenticated;

create function public.my_pending_policy_numbers()
returns table(deal_id uuid,client_name text,carrier_name text,pending_since timestamptz,release_at timestamptz,
              released_at timestamptz,resolved_at timestamptz,lead_id uuid)
language sql stable security definer set search_path = '' as $$
  select h.deal_id, concat_ws(' ',d.client_first_name,d.client_last_name), c.name,
         h.pending_since,h.release_at,h.released_at,h.resolved_at,h.lead_id
    from public.deal_pending_policies h join public.deals d on d.id=h.deal_id
    left join public.carriers c on c.id=d.carrier_id
    where h.resolved_at is null and d.duplicate_of_deal_id is null
      and public.can_complete_pending_policy(d.agent_id)
    order by h.release_at,h.deal_id;
$$;
revoke all on function public.my_pending_policy_numbers() from public, anon;
grant execute on function public.my_pending_policy_numbers() to authenticated;

create function public.complete_pending_policy_number(p_deal_id uuid,p_policy_number text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  sale public.deals;
  policy text := public.fn_normalize_policy_number(p_policy_number);
begin
  select d.* into sale from public.deals d join public.deal_pending_policies h on h.deal_id=d.id
    where d.id=p_deal_id and d.duplicate_of_deal_id is null and public.can_complete_pending_policy(d.agent_id)
    for update of d;
  if not found then raise exception 'This pending deal is outside your writing scope.' using errcode='42501'; end if;
  if length(policy) not between 1 and 160 or public.fn_policy_number_grade(policy) in ('blank','placeholder') then
    raise exception 'Enter the application or policy number shown by the carrier.' using errcode='22023';
  end if;
  if public.fn_normalize_policy_number(sale.policy_number) <> '' then
    if sale.policy_number is distinct from policy then
      raise exception 'The policy number has already been completed.' using errcode='22023';
    end if;
  else
    if exists(select 1 from public.deals d where d.id <> sale.id and d.duplicate_of_deal_id is null
      and lower(btrim(d.policy_number))=lower(policy)) then
      raise exception 'This policy number is already recorded.' using errcode='23505';
    end if;
    -- Existing carrier-format validation and policy identity triggers still run.
    update public.deals set policy_number=policy where id=sale.id;
  end if;
  return jsonb_build_object('dealId',sale.id,'policyNumber',policy);
end;
$$;
revoke all on function public.complete_pending_policy_number(uuid,text) from public, anon;
grant execute on function public.complete_pending_policy_number(uuid,text) to authenticated;

-- Release the original contact once, without overwriting an existing prospect's
-- assignment, disposition, policy history, DNC or source. Ambiguous identities
-- and other protected policies stay held and are checked again.
create function public.release_due_pending_policies() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  sale public.deals;
  prospect public.client_leads;
  phone text;
  released integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('galaxy:release-pending-policy',0)) then return 0; end if;
  for sale in select d.* from public.deal_pending_policies h join public.deals d on d.id=h.deal_id
    where h.release_at<=now() and h.released_at is null and h.resolved_at is null
      and coalesce(h.retry_after,'-infinity'::timestamptz)<=now() and d.duplicate_of_deal_id is null
      and public.fn_normalize_policy_number(d.policy_number)=''
    order by h.release_at,h.deal_id limit 100 for update of d skip locked
  loop
    phone := public.consumer_phone10(sale.client_phone);
    if phone is null or exists(select 1 from public.lead_contact_dnc c where c.phone10=phone)
       or exists(select 1 from public.mat_lead_pool m where m.phone10=phone and
         (m.flags @> '{"true_dnc":true}' or m.flags @> '{"import_review_required":true}'))
       or public.policy_repost_blocked(phone,null,
      concat_ws(' ',sale.client_first_name,sale.client_last_name),sale.client_dob,sale.id) then
      update public.deal_pending_policies set retry_after=now()+interval '1 hour' where deal_id=sale.id;
      continue;
    end if;
    begin
      -- The unique normalized phone index also arbitrates a simultaneous import.
      insert into public.client_leads(external_id,source_file,source_files,first_name,last_name,dob,phone_digits,phone_e164,
                                     lead_type,lead_date,policy_carrier,raw)
        values('pending-policy:'||sale.id,'Pending policy follow-up',array['Pending policy follow-up'],
               sale.client_first_name,sale.client_last_name,sale.client_dob,phone,'+1'||phone,'POS',
               (now() at time zone 'America/Phoenix')::date,(select name from public.carriers where id=sale.carrier_id),
               jsonb_build_object('source_type','pos','pending_policy_pos',true))
        on conflict(phone_digits) where phone_digits is not null do nothing;
      select * into strict prospect from public.client_leads l where l.phone_digits=phone for update;
      if coalesce(prospect.dnc,false) or prospect.raw @> '{"import_review_required":true}'
         or public.deal_coverage_name(prospect.first_name,prospect.last_name) is distinct from
           public.deal_coverage_name(sale.client_first_name,sale.client_last_name)
         or (prospect.dob is not null and prospect.dob is distinct from sale.client_dob) then
        update public.deal_pending_policies set retry_after=now()+interval '1 hour' where deal_id=sale.id;
        continue;
      end if;
      if not coalesce(prospect.raw @> '{"pending_policy_pos":true}',false) then
        update public.client_leads set raw=coalesce(raw,'{}'::jsonb)||'{"pending_policy_pos":true}'::jsonb
          where id=prospect.id;
      end if;
      update public.deal_pending_policies set released_at=now(),lead_id=prospect.id,retry_after=null where deal_id=sale.id;
      -- A recorded chargeback may have its own, later work clock. Re-evaluate
      -- the full book with the proposed release visible in this transaction.
      if sale.chargeback_at is not null or 'charged_back' in (
          public.fn_commissions_loss_kind(sale.status),public.fn_commissions_loss_kind(sale.chargeback_status),
          public.fn_commissions_loss_kind(sale.policy_status_standard)) then
        if public.policy_repost_blocked(phone,null,concat_ws(' ',sale.client_first_name,sale.client_last_name),sale.client_dob)
        then raise exception 'Chargeback work hold' using errcode='PZ701'; end if;
      end if;
    exception when sqlstate 'PZ701' then
      -- Roll back both the provisional POS and its release receipt.
      update public.deal_pending_policies set retry_after=now()+interval '1 hour' where deal_id=sale.id;
      continue;
    end;
    released := released+1;
  end loop;
  return released;
end;
$$;
revoke all on function public.release_due_pending_policies() from public, anon, authenticated;
grant execute on function public.release_due_pending_policies() to service_role;
select cron.schedule('galaxy-release-pending-policies','* * * * *',
  $job$set lock_timeout = '2s'; set statement_timeout = '45s'; select public.release_due_pending_policies();$job$);

-- Shared view definitions are read back at migration time to retain independent
-- carrier, employee, DNC and other-policy suppression. Guard every substitution.
do $migration$
declare
  predicate text := 'not exists(select 1 from public.deal_pending_policies h where h.deal_id=%s.id
    and h.released_at is not null and h.resolved_at is null)';
  body text;
  anchor text;
begin
  body := pg_get_viewdef('public.v_dialer_client_suppression'::regclass,true);
  anchor := 'FROM deals' || chr(10);
  if strpos(body,anchor)=0 then raise exception 'Unexpected dialer suppression source'; end if;
  execute 'create or replace view public.v_dialer_client_suppression as '||
    replace(body,anchor,'FROM deals where '||format(predicate,'deals')||chr(10));

  body := pg_get_viewdef('public.v_leads_sold_already'::regclass,true);
  anchor := 'WHERE l.phone_digits IS NOT NULL';
  if strpos(body,anchor)=0 then raise exception 'Unexpected sold lead suppression source'; end if;
  execute 'create or replace view public.v_leads_sold_already as '||
    replace(body,anchor,anchor||' and '||format(predicate,'d'));

  body := pg_get_functiondef('public.lead_has_policy_info(public.client_leads)'::regprocedure);
  anchor := 'select coalesce(p_lead.has_existing_policy, false)';
  if strpos(body,anchor)=0 then raise exception 'Unexpected POS predicate'; end if;
  execute replace(body,anchor,anchor||$new$ or coalesce(p_lead.raw @> '{"pending_policy_pos":true}', false)$new$);
end;
$migration$;

-- Publish only the small set of newly released POS rows live during the day.
-- The heavy full-inventory refresh retains its normal night window. The overlap
-- covers transactions that commit while the 12-minute snapshot is in flight.
create view public.v_recent_pending_policy_leads with (security_invoker=true) as
  select distinct h.lead_id,l.phone_digits as phone10
  from public.deal_pending_policies h join public.client_leads l on l.id=h.lead_id
  where h.resolved_at is null and h.released_at is not null and h.released_at >= coalesce(
    (select refreshed_at - interval '12 minutes' from public.lead_pool_snapshot_meta where id),
    '-infinity'::timestamptz);

create view public.v_recent_pending_policy_candidates with (security_invoker=true) as
  select 'marketing'::text as source,m.lead_id,m.phone10,m.first_name,m.last_name,m.email,m.state,
    m.age,m.tier,m.tags,m.flags,m.lead_age_days,m.under_9mo,
    coalesce((m.flags->>'true_dnc')::boolean,false) or exists(
      select 1 from public.mat_lead_pool b where b.phone10=m.phone10 and
        (b.flags @> '{"true_dnc":true}' or (b.dnc and not b.flags @> '{"current_client":true}'))
    ) as true_dnc,
    coalesce((m.flags->>'current_client')::boolean,false) as current_client,
    coalesce((m.flags->>'import_review_required')::boolean,false) or exists(
      select 1 from public.mat_lead_pool b where b.phone10=m.phone10 and b.flags @> '{"import_review_required":true}'
    ) as needs_review,
    exists(select 1 from public.lead_resale_ledger r where r.phone10=m.phone10) as already_sold,
    exists(select 1 from public.lead_bundle_items i where i.phone10=m.phone10 and i.removed_at is null) as in_bundle
  from public.v_recent_pending_policy_leads h
  cross join lateral (select p.* from public.v_pool_marketing p where p.lead_id=h.lead_id offset 0) m;

revoke all on public.v_recent_pending_policy_leads, public.v_recent_pending_policy_candidates from public,anon,authenticated;
grant select on public.v_recent_pending_policy_leads, public.v_recent_pending_policy_candidates to service_role;

do $migration$
declare
  body text := rtrim(pg_get_viewdef('public.v_lead_pool_candidate_base'::regclass,true),E'; \n');
  preview text := pg_get_functiondef('public.lead_pool_preview_candidates(text,jsonb)'::regprocedure);
  anchor constant text := 'from public.mat_lead_pool_slim s';
begin
  if (length(preview)-length(replace(preview,anchor,'')))<>length(anchor) then
    raise exception 'Unexpected source for slim lead preview';
  end if;
  execute 'create or replace view public.v_lead_pool_candidate_base with (security_invoker=true) as
    select old.* from ('||body||') old where not exists
      (select 1 from public.v_recent_pending_policy_leads h where old.source=''marketing'' and h.lead_id=old.lead_id)
    union all select * from public.v_recent_pending_policy_candidates';
  execute replace(preview,anchor,$new$from (
    select b.* from public.mat_lead_pool_slim b where not exists(
      select 1 from public.v_recent_pending_policy_leads h where b.source='marketing' and h.phone10=b.phone10)
    union all
    select null::bigint,o.source,o.phone10,o.state,o.age,o.tier,o.lead_age_days,o.under_9mo,
           o.true_dnc,o.current_client,o.needs_review,o.flags->>'replaced_phone10'
    from public.v_recent_pending_policy_candidates o
  ) s$new$);
end;
$migration$;
