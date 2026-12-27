-- Both verified owner identities use this servicing workspace. Keep the raw
-- archive and unrelated private surfaces on their existing canonical-owner gate.
create or replace function galaxy_operations.can_view_combined_servicing()
returns boolean language sql stable security definer set search_path = ''
as $$
  select coalesce(auth.uid() in (
    '71826bba-5577-4810-a226-1f6f2ad5288a'::uuid,
    '811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid
  ), false) and public.is_owner() and exists (
    select 1 from auth.sessions s
    where s.user_id = auth.uid() and s.id::text = auth.jwt()->>'session_id'
  )
$$;
revoke all on function galaxy_operations.can_view_combined_servicing() from public, anon, authenticated;

create or replace function public.combined_service_call_list()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', a.policy_number,
    'name', a.insured,
    'status', a.status,
    'source', a.source,
    'product', a.product,
    'phone', case when d.phone10 is null then normalized.phone end,
    'doNotCall', d.phone10 is not null,
    'canViewDetails', access.is_owner,
    'monthlyPremium', case when access.is_owner then nullif(btrim(a.details->>'Monthly Premium'), '') end,
    'annualPremium', case when access.is_owner then nullif(btrim(a.details->>'Annual Premium'), '') end,
    'asOf', a.observed_on,
    'effectiveDate', a.effective_date,
    'terminationDate', nullif(a.details->>'Termination Date', ''),
    'lastDraft', nullif(a.details->>'Last Draft Date', ''),
    'paidThrough', nullif(a.details->>'Paid Through Date', '')
  ) order by a.insured, a.policy_number), '[]'::jsonb)
  from public.combined_policy_archive a
  cross join (select (select galaxy_operations.can_view_combined_servicing()) as is_owner,
                     (select public.has_role((select auth.uid()), 'admin'::public.app_role)) as is_admin) access
  cross join lateral (
    select substring(regexp_replace(a.details->>'Mobile Phone', '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') as phone
  ) normalized
  left join public.lead_contact_dnc d on d.phone10 = normalized.phone
  where (access.is_owner or access.is_admin) and (a.source = 'carrier' or access.is_owner)
$$;

-- Match the same two authenticated owners for the existing masked servicing
-- details, without changing the body, source joins or public archive policy.
do $$
declare
  d text;
begin
  d := pg_get_functiondef('public.combined_service_policy_detail(text)'::regprocedure);
  if position('public.is_sam()' in d) > 0 then
    execute replace(d, 'public.is_sam()', 'galaxy_operations.can_view_combined_servicing()');
  elsif position('galaxy_operations.can_view_combined_servicing()' in d) = 0 then
    raise exception 'Expected Combined servicing owner gate not found';
  end if;
end $$;
