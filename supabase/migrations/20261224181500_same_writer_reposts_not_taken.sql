-- A client's first payment fails, the policy goes Not Taken, the agent fixes the payment and posts it again.
-- guard_active_book_repost has allowed that since 2026-12-12, but two older replay checks matched the dead post
-- (same carrier, number and writer) and answered "already recorded", so the sale was never posted
-- (Darriell Buckingham, 2026-12-24, posted by hand).
--  * Both checks now ignore a Not Taken post. A live post of the number still answers "already recorded".
--  * The dead post is linked to the new one (duplicate_of_deal_id), which frees deals_policy_identity_unique.
-- Patches the live definitions in place and stops if they are not the ones it was written for. Safe to run twice.
do $patch$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('public.submit_apex_deal_without_pipeline_attribution(uuid,jsonb,uuid)'::regprocedure);
  if position('d.policy_status_standard is distinct from ''Not Taken''' in v_def) = 0 then
    v_new := replace(v_def,
      'and d.writing_npn = v_npn and d.duplicate_of_deal_id is null) then',
      'and d.writing_npn = v_npn and d.duplicate_of_deal_id is null
          and d.policy_status_standard is distinct from ''Not Taken'') then');
    if v_new = v_def then raise exception 'submit_apex_deal_without_pipeline_attribution changed; review this patch'; end if;
    execute v_new;
  end if;

  v_def := pg_get_functiondef('public.submit_apex_deal_before_coverage_review(uuid,jsonb,uuid)'::regprocedure);
  if position('v_not_taken' in v_def) = 0 then
    v_new := replace(v_def, '  v_existing public.deals;
begin', '  v_existing public.deals;
  v_not_taken uuid;
  v_receipt jsonb;
begin');
    if v_new = v_def then raise exception 'submit_apex_deal_before_coverage_review changed (declare); review this patch'; end if;
    v_def := v_new;
    v_new := replace(v_def, '      and d.duplicate_of_deal_id is null
    order by d.created_at', '      and d.duplicate_of_deal_id is null
      and d.policy_status_standard is distinct from ''Not Taken''
    order by d.created_at');
    if v_new = v_def then raise exception 'submit_apex_deal_before_coverage_review changed (lookup); review this patch'; end if;
    v_def := v_new;
    v_new := replace(v_def, '  return public.submit_apex_deal_ledger_impl(p_idempotency_key, p_payload, p_agent_id);
', '  -- Step the Not Taken post aside for the insert, then point it at the new sale. nullif puts it back
  -- when this was only a retry of that same post; any refusal below rolls the whole step back.
  update public.deals d set duplicate_of_deal_id = d.id
  where d.carrier_id = v_carrier_id
    and v_policy_number <> ''''
    and lower(btrim(d.policy_number)) = lower(v_policy_number)
    and d.writing_npn = v_writing_npn
    and d.duplicate_of_deal_id is null
    and d.policy_status_standard = ''Not Taken''
  returning d.id into v_not_taken;
  v_receipt := public.submit_apex_deal_ledger_impl(p_idempotency_key, p_payload, p_agent_id);
  if v_not_taken is not null then
    update public.deals set duplicate_of_deal_id = nullif((v_receipt->>''dealId'')::uuid, v_not_taken)
    where id = v_not_taken;
  end if;
  return v_receipt;
');
    if v_new = v_def then raise exception 'submit_apex_deal_before_coverage_review changed (post); review this patch'; end if;
    execute v_new;
  end if;
end
$patch$;
