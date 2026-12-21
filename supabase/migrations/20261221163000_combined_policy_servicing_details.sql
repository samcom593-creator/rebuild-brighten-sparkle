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

create or replace function public.combined_service_policy_detail(p_policy_number text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'Product', nullif(btrim(a.product), ''),
    'Writing agent', nullif(btrim(a.writing_agent), ''),
    'Writing code', nullif(btrim(a.details->>'Writing Code'), ''),
    'State of issue', nullif(btrim(a.details->>'State of Issue'), ''),
    'Client address', nullif(btrim(a.details->>'Address'), ''),
    'Date of birth', nullif(btrim(a.details->>'DOB'), ''),
    'Gender', nullif(btrim(a.details->>'Gender'), ''),
    'Application date', nullif(btrim(a.details->>'Application Date'), ''),
    'Submitted', nullif(btrim(a.details->>'Submitted Time'), ''),
    'Issue date', nullif(btrim(a.details->>'Issue Date'), ''),
    'Effective date', nullif(btrim(a.effective_date), ''),
    'Last confirmed draft', nullif(btrim(a.details->>'Last Draft Date'), ''),
    'Paid through', nullif(btrim(a.details->>'Paid Through Date'), ''),
    'Termination date', nullif(btrim(a.details->>'Termination Date'), ''),
    'Recorded on', a.observed_on
  ))
  from public.combined_policy_archive a
  where a.policy_number = p_policy_number and (select public.is_sam())
$$;

revoke all on function public.combined_service_policy_detail(text) from public, anon, authenticated;
grant execute on function public.combined_service_policy_detail(text) to authenticated;
