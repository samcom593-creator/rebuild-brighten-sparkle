set local lock_timeout = '2s';

-- Restrict the statement-level book check to the identities actually entering a pack.
-- The source entries are a superset of the live policy holds. Unrelated numbers can
-- return before evaluating the owners, chargebacks and recent work for every policy.
-- A dialer row may have no lead_id while an import for the same phone carries
-- the protected policy or date of birth. Look up only records with this evidence.
create index if not exists client_leads_policy_identity_phone
on public.client_leads(public.consumer_phone10(coalesce(phone_digits,phone_e164)))
where policy_number is not null or dob is not null;

create or replace function public.guard_lead_book_assignment() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  changed uuid[];
  phones text[];
  policies text[];
  dobs date[];
  names text[];
  matches boolean;
begin
  if tg_op='UPDATE' then
    select array_agg(n.id) into changed
    from new_items n join old_items o using(id)
    where n.removed_at is null and
      (n.bundle_id,n.phone10,n.lead_id,n.first_name,n.last_name,n.attrs->>'policy_number',n.attrs->>'replaced_phone10',n.removed_at)
      is distinct from
      (o.bundle_id,o.phone10,o.lead_id,o.first_name,o.last_name,o.attrs->>'policy_number',o.attrs->>'replaced_phone10',o.removed_at);
    if changed is null then return null; end if;
  end if;

  with identities as materialized (
    select n.id,n.phone10,n.attrs->>'replaced_phone10' as old_phone,
      public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164)) as source_phone,
      public.repost_policy_key(l.policy_number) as source_policy,
      public.repost_policy_key(n.attrs->>'policy_number') as item_policy,
      l.dob,public.fn_carrier_name_key(concat_ws(' ',n.first_name,n.last_name)) as name_key
    from new_items n left join public.client_leads l on l.id=n.lead_id
    where n.removed_at is null and (changed is null or n.id=any(changed))
  ), submitted_phones as materialized (
    select distinct p from identities i
    cross join lateral unnest(array[i.phone10,i.old_phone,i.source_phone]) p where p is not null
  ), linked as materialized (
    select public.repost_policy_key(l.policy_number) as policy_key,l.dob,
      public.fn_carrier_name_key(concat_ws(' ',l.first_name,l.last_name)) as name_key
    from submitted_phones s join public.client_leads l
      on public.consumer_phone10(coalesce(l.phone_digits,l.phone_e164))=s.p
    where l.policy_number is not null or l.dob is not null
  ), people as materialized (
    select i.dob,i.name_key from identities i where i.dob is not null and i.name_key is not null
    union select l.dob,l.name_key from linked l where l.dob is not null and l.name_key is not null
  )
  select array(select s.p from submitted_phones s),
         array(select i.source_policy from identities i where i.source_policy is not null
               union select i.item_policy from identities i where i.item_policy is not null
               union select l.policy_key from linked l where l.policy_key is not null),
         array(select p.dob from people p order by p.dob,p.name_key),
         array(select p.name_key from people p order by p.dob,p.name_key)
    into phones,policies,dobs,names;
  if cardinality(phones)+cardinality(policies)+cardinality(dobs)=0 then return null; end if;

  -- Each branch can use its source's identity indexes. Only an actual entry can
  -- produce a hold. The live decision below still governs releases and aliases.
  select exists (
    select 1 from public.policy_repost_entries e where e.phone10=any(phones)
    union all select 1 from public.policy_repost_entries e where cardinality(policies)>0 and e.policy_key=any(policies)
    union all select 1 from public.policy_repost_entries e where cardinality(dobs)>0
      and (e.dob,e.name_key) in (select * from unnest(dobs,names))
  ) into matches;
  if not matches then return null; end if;
  if exists (
    select 1 from public.policy_repost_holds h
    where h.phone10=any(phones) or h.policy_key=any(policies)
      or (h.dob,h.name_key) in (select * from unnest(dobs,names))
  ) then
    raise exception 'This client is protected from lead assignment.' using errcode='23514';
  end if;
  return null;
end $$;
