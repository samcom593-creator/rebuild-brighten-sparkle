create index if not exists client_leads_contact_inventory_idx on public.client_leads (lead_type)
  where lead_type in ('CHUBB leads', 'Combined book', 'Imported policy inventory')
     or raw ? 'combined_book';

create or replace function public.lead_manager_contact_inventory()
returns table (
  contact_key uuid, first_name text, last_name text, phone text, email text,
  city text, state text, sources text[]
)
language sql stable security definer set search_path = ''
as $$
  with allowed as (
    select public.has_role((select auth.uid()), 'admin'::public.app_role) as ok
  ),
  candidates as materialized (
    select l.id, l.first_name, l.last_name,
           coalesce(active.phone, nullif(btrim(l.phone_digits), '')) as phone_digits,
           l.email, l.city, l.state,
           nullif(lower(btrim(concat_ws(' ', l.first_name, l.last_name))), '') as contact_name,
           l.lead_type,
           case when active.policy_number is not null then 'Combined book'
             when l.lead_type = 'Imported policy inventory'
               and l.has_existing_policy
               and l.raw->>'import_review_required' = 'false'
               and l.raw->>'source_review' = 'source_matched_owner_confirmed'
             then 'Reviewed import'
           end as verified_source
    from public.client_leads l
    left join lateral (
      select a.policy_number, substring(regexp_replace(a.details->>'Mobile Phone', '[^0-9]', '', 'g') from '^(?:1)?([0-9]{10})$') as phone
      from jsonb_array_elements(
        case when jsonb_typeof(l.raw #> '{combined_book,policies}') = 'array'
             then l.raw #> '{combined_book,policies}' else '[]'::jsonb end
      ) as p(policy)
      join public.combined_policy_archive a on a.policy_number = upper(btrim(p.policy->>'policy_number'))
      where a.source = 'carrier' and a.status = 'In-Force'
      order by a.policy_number
      limit 1
    ) active on l.raw ? 'combined_book'
    where (select ok from allowed)
      and (l.lead_type in ('CHUBB leads', 'Combined book', 'Imported policy inventory') or l.raw ? 'combined_book')
      and (active.phone is not null or nullif(btrim(l.phone_digits), '') is not null or nullif(btrim(l.email), '') is not null)
  ),
  keyed as (
    select *,
      case when contact_name is null then id::text
           when nullif(btrim(phone_digits), '') is not null then 'phone:' || phone_digits || ':' || contact_name
           when nullif(btrim(email), '') is not null then 'email:' || lower(btrim(email)) || ':' || contact_name
           else id::text end as identity_key
    from candidates
    where verified_source is not null or lead_type = 'CHUBB leads'
  )
  select (array_agg(k.id order by k.verified_source nulls last, k.id))[1],
         (array_agg(nullif(btrim(k.first_name), '') order by k.verified_source nulls last, k.id)
            filter (where nullif(btrim(k.first_name), '') is not null))[1],
         (array_agg(nullif(btrim(k.last_name), '') order by k.verified_source nulls last, k.id)
            filter (where nullif(btrim(k.last_name), '') is not null))[1],
         max(nullif(btrim(k.phone_digits), '')),
         (array_agg(nullif(btrim(k.email), '') order by k.verified_source nulls last, k.id)
            filter (where nullif(btrim(k.email), '') is not null))[1],
         (array_agg(nullif(btrim(k.city), '') order by k.verified_source nulls last, k.id)
            filter (where nullif(btrim(k.city), '') is not null))[1],
         (array_agg(nullif(btrim(k.state), '') order by k.verified_source nulls last, k.id)
            filter (where nullif(btrim(k.state), '') is not null))[1],
         array_agg(distinct k.verified_source order by k.verified_source) filter (where k.verified_source is not null)
  from keyed k
  group by k.identity_key
  having count(k.verified_source) > 0
  order by 3 nulls last, 2 nulls last, 1;
$$;
revoke all on function public.lead_manager_contact_inventory() from public, anon, authenticated;
grant execute on function public.lead_manager_contact_inventory() to authenticated;
