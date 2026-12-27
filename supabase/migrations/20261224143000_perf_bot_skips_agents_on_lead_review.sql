-- The performance bot hands a deal with no real policy number back to the agent who posted it. When that
-- agent was on lead review, guard_lead_drop_recipient refused the grant and the error rolled back the whole
-- run: no deals returned for anyone, no findings and no morning digest (failed 2026-12-22 and 2026-12-23).
CREATE OR REPLACE FUNCTION public.fn_perf_return_deals_to_leads(p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_grace int := coalesce(nullif((select value from system_settings where key = 'perf_policy_grace_days'), '')::int, 14);
  r record; v_user uuid; v_name text; v_bundle uuid; v_item uuid; v_first text; v_last text; v_live_bundle uuid;
  n_due int := 0; n_done int := 0; n_already int := 0; n_skip int := 0; n_held int := 0; v_ap numeric := 0;
begin
  for r in
    select f.deal_id, f.canonical_agent_id as aid, f.annual_premium, f.policy_grade, f.posted_date, f.p10
      from perf_deal_facts() f
     where f.source in ('apex_native','apex') and f.policy_grade in ('blank','placeholder')
       and f.posted_date <= (now() at time zone 'America/Phoenix')::date - v_grace
       and length(f.p10) = 10
       and not exists (select 1 from deal_lead_returns x where x.deal_id = f.deal_id)
  loop
    n_due := n_due + 1;
    if p_dry_run then continue; end if;

    -- A phone can sit in only one live bundle. If this customer is already someone's lead, link to that lead
    -- instead of duplicating or moving it; the page lists these separately.
    select i.id, i.bundle_id into v_item, v_live_bundle from lead_bundle_items i where i.phone10 = r.p10 and i.removed_at is null limit 1;
    if v_item is not null then
      insert into deal_lead_returns (deal_id, agent_id, bundle_id, item_id, policy_grade, annual_premium, outcome)
      values (r.deal_id, r.aid, v_live_bundle, v_item, r.policy_grade, r.annual_premium, 'already_a_lead') on conflict (deal_id) do nothing;
      n_already := n_already + 1;
      continue;
    end if;

    select a.user_id, coalesce(a.display_name, 'Agent') into v_user, v_name from agents a where a.id = r.aid;
    if v_user is null then n_skip := n_skip + 1; continue; end if;

    select b.id into v_bundle from lead_bundles b
     where b.archived_at is null and b.criteria->>'kind' = 'deal_no_policy' and b.criteria->>'agent_id' = r.aid::text limit 1;
    -- On lead review or gone: the grant guard refuses them. Leave the deal due, so it is handed over
    -- the day they can take leads again, and carry on with everyone else.
    if not galaxy_operations.lead_recipient_available(v_user)
       and not exists (select 1 from lead_bundle_grants g where g.bundle_id = v_bundle and g.user_id = v_user and g.revoked_at is null) then
      n_held := n_held + 1;
      continue;
    end if;
    if v_bundle is null then
      insert into lead_bundles (name, format, criteria, note)
      values ('Confirm these deals: ' || v_name, 'client_leads', jsonb_build_object('kind', 'deal_no_policy', 'agent_id', r.aid),
              'Deals posted without a real policy number. Confirm the number with the carrier, then re-submit the deal.')
      returning id into v_bundle;
    end if;
    if not exists (select 1 from lead_bundle_grants g where g.bundle_id = v_bundle and g.user_id = v_user and g.revoked_at is null) then
      insert into lead_bundle_grants (bundle_id, user_id, note) values (v_bundle, v_user, 'perf bot: deals without a policy number');
    end if;

    select d.client_first_name, d.client_last_name into v_first, v_last from deals d where d.id = r.deal_id;
    v_item := null;
    begin
      insert into lead_bundle_items (bundle_id, phone10, first_name, last_name, source_kind, status, status_note)
      values (v_bundle, r.p10, v_first, v_last, 'rewrite', 'new',
              'Sold ' || r.posted_date::text || ' for $' || round(r.annual_premium)::text || ' a year with no real policy number. Get the number from the carrier and re-submit the deal.')
      returning id into v_item;
    exception when unique_violation then
      n_already := n_already + 1;
      continue;
    end;

    insert into deal_lead_returns (deal_id, agent_id, bundle_id, item_id, policy_grade, annual_premium)
    values (r.deal_id, r.aid, v_bundle, v_item, r.policy_grade, r.annual_premium) on conflict (deal_id) do nothing;
    n_done := n_done + 1; v_ap := v_ap + coalesce(r.annual_premium, 0);
  end loop;
  return jsonb_build_object('dry_run', p_dry_run, 'due', n_due, 'returned', n_done, 'already_a_lead', n_already, 'skipped_no_login', n_skip, 'waiting_on_lead_access', n_held, 'returned_ap', round(v_ap), 'grace_days', v_grace);
end $function$;
