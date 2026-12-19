-- Owner-authorized posting of one saved Ethos application.
-- The old Transamerica decline and Sam's imported book entry use other numbers.
-- Restore the original guard in the same transaction as the submit.
do $post$
declare
  draft public.deal_drafts;
  writer uuid;
  receipt jsonb;
  guard_definition text := pg_get_functiondef('public.guard_active_book_repost()'::regprocedure);
  anchor constant text := 'and (h.owner_id is distinct from poster';
  previous_actor text := current_setting('request.jwt.claim.sub', true);
begin
  select * into draft from public.deal_drafts
   where id = 'ca555a5c-e650-43ed-970c-8bad878c5e0e' for update;
  -- Already posted (the repair ran live on 2026-12-16 as deal 70e99f0d). Reopening the dialog later
  -- reset the draft to status 'draft' but kept deal_id, so the deal itself is the proof of completion.
  if not found
     or (draft.status = 'submitted' and draft.deal_id is not null)
     or (draft.deal_id is not null and exists (select from public.deals d where d.id = draft.deal_id)) then
    return;
  end if;
  select id into strict writer from public.agents
   where user_id = draft.owner_user_id and display_name = 'Jontay Taylor';
  if draft.status is distinct from 'draft'
     or draft.payload->>'policyStatus' is distinct from 'Pending'
     or public.repost_policy_key(draft.payload->>'policyNumber') is null
     or not exists (select from public.carriers where name = 'Ethos' and id::text = draft.payload->>'carrierId')
     or strpos(guard_definition, anchor) = 0 then
    raise exception 'Unexpected state for the authorized Ethos draft';
  end if;

  execute replace(guard_definition, anchor, format($guard$
    and not (
      new.idempotency_key = %L::uuid and new.agent_id = %L::uuid
      and new.carrier_id = %L::uuid and policy = %L
      and h.policy_key is distinct from policy
      and h.owner_id = '7c3c5581-3544-437f-bfe2-91391afb217d'::uuid
      and (h.source_name = 'agentlink_book'
        or (h.source_name = 'deals' and h.deal_id = '2bb4abf8-c3a4-41ad-b783-b2ca94d56c2e'::uuid
          and exists (select from public.deals prior where prior.id = h.deal_id
                         and prior.policy_status_standard = 'Declined')))
    )
    %s$guard$, draft.idempotency_key, writer, draft.payload->>'carrierId',
    public.repost_policy_key(draft.payload->>'policyNumber'), anchor));

  perform set_config('request.jwt.claim.sub', draft.owner_user_id::text, true);
  receipt := public.submit_apex_deal(draft.idempotency_key,
    draft.payload || '{"policyNumberPending": false}'::jsonb, writer);
  perform set_config('request.jwt.claim.sub', coalesce(previous_actor, ''), true);
  execute guard_definition;

  if receipt->>'status' is distinct from 'submitted'
     or not exists (select from public.deals
                     where id::text = receipt->>'dealId' and agent_id = writer
                       and idempotency_key = draft.idempotency_key
                       and policy_status_standard = 'Pending') then
    raise exception 'Expected a new pending Ethos deal, got status %', receipt->>'status';
  end if;
end $post$;
