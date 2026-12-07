begin;
set local lock_timeout = '2s';
set local statement_timeout = '8s';
set local search_path = pg_catalog, public;

-- The administrator check is independent of the carrier row. Evaluate it once per
-- scan while keeping the original policy, audience and visible-agent predicate.
alter policy carrier_book_policies_read on public.carrier_book_policies
  using ((select public.apex_is_admin()) or
         agent_id in (select unnest(public.fn_carrier_visible_agent_ids())));

-- A carrier and normalized policy number identify at most one status. Read the
-- statuses visible to the caller once instead of probing the RLS table for every
-- book row. Preserve the deployed book projection, status mapping and match keys.
do $migration$
declare
  definition text := pg_get_viewdef('public.v_book_of_business'::regclass, true);
  parts text[];
begin
  if definition ~* '^\s*WITH visible_carrier_status AS MATERIALIZED' then
    return;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.carrier_book_policies'::regclass and contype = 'p'
      and pg_get_constraintdef(oid) = 'PRIMARY KEY (carrier, policy_key)'
  ) then
    raise exception 'Carrier lookup requires a unique carrier and policy key';
  end if;

  parts := regexp_match(definition, $pattern$^(.*\) b)\s+LEFT JOIN LATERAL \( SELECT\s+(CASE p\.status_bucket.*?END AS status_key)\s+FROM (?:public\.)?carrier_book_policies p\s+WHERE (p\.carrier =\s+CASE lower\(btrim\(b\.carrier\)\).*?END AND p\.policy_key = (?:public\.)?fn_carrier_pn_key\(b\.policy_number\))\s+LIMIT 1\) k ON true;?\s*$$pattern$);
  if parts is null then
    raise exception 'Unrecognized carrier lookup in v_book_of_business';
  end if;

  execute format($view$
    create or replace view public.v_book_of_business
      with (security_barrier=true, security_invoker=true) as
    with visible_carrier_status as materialized (
      select p.carrier, p.policy_key, %s from public.carrier_book_policies p
    )
    %s
    left join visible_carrier_status k on %s
  $view$, parts[2], parts[1], replace(parts[3], 'p.', 'k.'));
end;
$migration$;
commit;
