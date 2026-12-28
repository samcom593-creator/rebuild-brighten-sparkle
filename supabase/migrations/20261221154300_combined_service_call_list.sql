create or replace function public.combined_service_call_list()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', a.policy_number,
    'name', a.insured,
    'status', a.status,
    'phone', case when d.phone10 is null then normalized.phone end,
    'doNotCall', d.phone10 is not null,
    'asOf', a.observed_on,
    'effectiveDate', a.effective_date,
    'terminationDate', nullif(a.details->>'Termination Date', ''),
    'lastDraft', nullif(a.details->>'Last Draft Date', ''),
    'paidThrough', nullif(a.details->>'Paid Through Date', '')
  ) order by a.insured, a.policy_number), '[]'::jsonb)
  from public.combined_policy_archive a
  cross join lateral (
    select substring(regexp_replace(a.details->>'Mobile Phone', '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') as phone
  ) normalized
  left join public.lead_contact_dnc d on d.phone10 = normalized.phone
  where a.source = 'carrier'
    and (select public.has_role((select auth.uid()), 'admin'::public.app_role))
$$;

revoke all on function public.combined_service_call_list() from public, anon, authenticated;
grant execute on function public.combined_service_call_list() to authenticated;
