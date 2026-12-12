-- Lead Manager can distribute a source correction as soon as the owner or importer records it.
-- Keep the nightly bulk rebuild out of the manual drop path.
set local lock_timeout='2s';

create table if not exists galaxy_operations.reviewed_lead_imports (
  lead_id uuid primary key references public.client_leads(id) on delete cascade,
  phone10 text not null unique check (phone10 ~ '^[0-9]{10}$'),
  state text not null check (state ~ '^[A-Z]{2}$'),
  source_batch text not null,
  source_digest text not null check (source_digest ~ '^[a-f0-9]{64}$'),
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now()
);
revoke all on galaxy_operations.reviewed_lead_imports from public,anon,authenticated;

-- An old flag is stale only for the same verified consumer, phone, state and import.
-- Fresh source holds and holds on other records for the same phone still apply.
create or replace function galaxy_operations.import_review_active(src text, lid uuid, phone text, flags jsonb)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce((flags->>'import_review_required')::boolean,false) and not exists (
    select 1 from galaxy_operations.reviewed_lead_imports r
    join public.client_leads l on l.id=r.lead_id
    where src='marketing' and r.lead_id=lid and r.phone10=phone and l.phone_digits=r.phone10 and l.state=r.state
      and r.source_batch=flags->>'source_batch_id' and r.source_batch=l.raw->>'source_batch_id'
      and l.raw @> '{"import_review_required":false}'
      and r.source_digest=l.raw->>'verified_source_digest'
      and r.source_digest=encode(sha256(convert_to(l.phone_digits||'|'||
        regexp_replace(upper(l.policy_number),'[^A-Z0-9]','','g')||'|'||
        regexp_replace(upper(l.last_name||','||l.first_name),'[^A-Z]','','g'),'UTF8')),'hex')
  )
$$;
revoke all on function galaxy_operations.import_review_active(text,uuid,text,jsonb) from public,anon,authenticated;

create or replace view public.cached_book_lead_candidates with (security_invoker=true) as
with held as materialized (select h.phone10 from public.policy_repost_blocked_phones h where h.phone10 is not null),
base as (
  select m.source,m.lead_id,m.phone10,m.first_name,m.last_name,m.email,m.state,m.age,m.tier,m.tags,
         m.flags,m.lead_age_days,m.under_9mo,
         f.flag_true_dnc or d.phone10 is not null or old_dnc.phone10 is not null as true_dnc,
         f.current_client,
         case when f.needs_review and reviewed.lead_id is not null then exists(
           select 1 from public.mat_lead_pool other where other.phone10=m.phone10
             and other.flags @> '{"import_review_required":true}'
             and galaxy_operations.import_review_active(other.source,other.lead_id,other.phone10,other.flags)
         ) else f.needs_review end as needs_review,
         exists(select 1 from public.lead_resale_ledger r where r.phone10=m.phone10) as already_sold,
         exists(select 1 from public.lead_bundle_items i where i.phone10=m.phone10 and i.removed_at is null) as in_bundle
  from public.mat_lead_pool m
  join public.mat_lead_pool_slim f on f.rid=m.rid and f.source=m.source and f.phone10=m.phone10
  left join galaxy_operations.reviewed_lead_imports reviewed on reviewed.phone10=m.phone10
  left join public.lead_contact_dnc d on d.phone10=m.phone10
  left join public.lead_contact_dnc old_dnc on old_dnc.phone10=m.flags->>'replaced_phone10'
  where not exists(select 1 from public.v_recent_pending_policy_leads recent
                   where m.source='marketing' and recent.lead_id=m.lead_id)
  union all select * from public.v_recent_pending_policy_candidates
)
select b.* from base b
where not exists(select 1 from held where held.phone10=b.phone10)
  and not exists(select 1 from held where held.phone10=b.flags->>'replaced_phone10');

-- Use the same source correction when writing the pack, showing its live hold or revealing a number.
do $patch$
declare e record; body text; occurrences integer;
begin
  for e in select * from (values
    ('public.fn_lead_assignment_hold()', $a$coalesce((s.flags->>'import_review_required')::boolean, false)$a$,
      $r$(coalesce((s.flags->>'import_review_required')::boolean, false) and galaxy_operations.import_review_active(s.source,s.lead_id,s.phone10,s.flags))$r$,1),
    ('public.my_lead_bundles_raw()', $a$m.flags @> '{"import_review_required":true}'$a$,
      $r$(m.flags @> '{"import_review_required":true}' and galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags))$r$,2),
    ('public.my_lead_reveal_phone(uuid)', $a$m.flags @> '{"import_review_required":true}'$a$,
      $r$(m.flags @> '{"import_review_required":true}' and galaxy_operations.import_review_active(m.source,m.lead_id,m.phone10,m.flags))$r$,1)
  ) v(signature,anchor,replacement,expected)
  loop
    body:=pg_get_functiondef(e.signature::regprocedure);
    continue when position(e.replacement in body)>0;
    occurrences:=(length(body)-length(replace(body,e.anchor,'')))/length(e.anchor);
    if occurrences<>e.expected then raise exception 'Unexpected import review logic in %',e.signature; end if;
    execute replace(body,e.anchor,e.replacement);
  end loop;
end $patch$;
