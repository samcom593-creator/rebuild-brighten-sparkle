begin;
set local lock_timeout = '2s';

-- A shared-deal credit and its writer have separate producer rows for earnings,
-- but the same underlying Galaxy application. Other sources retain their own
-- stable row identity, even when the carrier reuses a policy number.
create or replace function public.production_policy_key(p_origin text, p_row_key text)
returns text language sql immutable strict parallel safe set search_path = '' as $$
  select case p_origin when 'shared_deal' then 'apex_native:' || substr(p_row_key, length('shared-deal:')+1)
    else p_origin || ':' || p_row_key end
$$;

-- Keep scope, earnings and the read from the refreshed book in the same query.
-- Patch only the counted expressions in the installed definitions. A missing
-- anchor aborts the transaction rather than silently leaving one card on old math.
do $migration$
declare
  definition text;
  patch record;
begin
  definition := pg_get_functiondef('public.scoped_production_scoreboard_before_outcomes(date,date)'::regprocedure);
  if strpos(definition,'public.production_policy_key(c.origin,c.row_key)') > 0 then
    return; -- This transaction installed all three definitions together.
  end if;
  for patch in select * from (values
    ('c.row_key, c.origin, c.raw_agent_id, c.agent_id, c.agent_name,',
     'public.production_policy_key(c.origin,c.row_key) as policy_key, c.row_key, c.origin, c.raw_agent_id, c.agent_id, c.agent_name,'),
    ('count(*)::integer as policies,' || chr(10) || '      round(coalesce(sum(p.annual_premium)',
     'count(distinct p.policy_key)::integer as policies, count(*) filter (where p.origin=''shared_deal'')::int as assists, count(*) filter (where p.origin=''shared_deal'' and p.annual_premium is null)::int as pending_assists,' || chr(10) || '      round(coalesce(sum(p.annual_premium)'),
    ('count(*) filter (where is_self and origin', 'count(distinct policy_key) filter (where is_self and origin'),
    ('count(*) filter (' || chr(10) || '        where agent_id = any(v_direct_ids)', 'count(distinct policy_key) filter (' || chr(10) || '        where agent_id = any(v_direct_ids)'),
    ('count(*)::integer as recursive_policies,',
     'count(distinct policy_key)::integer as recursive_policies, count(distinct policy_key) filter (where agent_id = any(v_hier_ids) and not is_self and origin <> ''external_daily_gap'')::integer as downline_policies, count(*) filter (where is_self and origin = ''shared_deal'')::integer as personal_assists, count(*) filter (where is_self and origin = ''shared_deal'' and annual_premium is null)::integer as personal_pending_assists,'),
    ('''policies'', pr.policies,', '''policies'', pr.policies, ''assists'', pr.assists, ''pending_assists'', pr.pending_assists,'),
    ('''policies'', (select personal_policies from totals)', '''policies'', (select personal_policies from totals), ''assists'', (select personal_assists from totals), ''pending_assists'', (select personal_pending_assists from totals)'),
    ('''direct_team'', jsonb_build_object(', '''downline_policy_count'', (select downline_policies from totals), ''direct_team'', jsonb_build_object('),
    ('select agency, count(*)::integer as policies,', 'select agency, count(distinct policy_key)::integer as policies,')
  ) p(before_text,after_text) loop
    if strpos(definition,patch.before_text)=0 then raise exception 'Unexpected dashboard count definition at %',patch.before_text; end if;
    definition := replace(definition,patch.before_text,patch.after_text);
  end loop;
  execute definition;

  definition := pg_get_functiondef('public.scoped_production_scoreboard_uncached(date,date)'::regprocedure);
  if strpos(definition,$anchor$coalesce(sum((r->>'policies')::integer),0)$anchor$)=0 then
    raise exception 'Unexpected downline policy count';
  end if;
  execute replace(definition,$anchor$coalesce(sum((r->>'policies')::integer),0)$anchor$,$value$(v->>'downline_policy_count')::integer$value$);

  definition := pg_get_functiondef('public.scoped_production_projection_uncached()'::regprocedure);
  for patch in select * from (values
    ('with production as (' || chr(10) || '    select', 'with production as (' || chr(10) || '    select public.production_policy_key(c.origin,c.row_key) as policy_key,'),
    ('annual_premium, posted_date' || chr(10) || '    from production where is_self', 'annual_premium, posted_date, policy_key' || chr(10) || '    from production where is_self'),
    ('''Downline only'', annual_premium, posted_date from production', '''Downline only'', annual_premium, posted_date, policy_key from production'),
    ('''Full IMO'', annual_premium, posted_date from production', '''Full IMO'', annual_premium, posted_date, policy_key from production'),
    ('count(*)::integer as policies,','count(distinct policy_key)::integer as policies,')
  ) p(before_text,after_text) loop
    if strpos(definition,patch.before_text)=0 then raise exception 'Unexpected projection policy count at %',patch.before_text; end if;
    definition := replace(definition,patch.before_text,patch.after_text);
  end loop;
  execute definition;
end $migration$;

commit;
