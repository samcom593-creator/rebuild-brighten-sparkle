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
  cross join (select (select public.is_sam()) as is_owner,
                     (select public.has_role((select auth.uid()), 'admin'::public.app_role)) as is_admin) access
  cross join lateral (
    select substring(regexp_replace(a.details->>'Mobile Phone', '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') as phone
  ) normalized
  left join public.lead_contact_dnc d on d.phone10 = normalized.phone
  where (access.is_owner or access.is_admin) and (a.source = 'carrier' or access.is_owner)
$$;
