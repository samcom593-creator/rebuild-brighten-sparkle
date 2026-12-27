-- Book guard: the carrier's own record never refuses its writer, and the owner can clear one post.
--
-- Why (Sam 2026-12-23: "Jontay has a deal he still has not been able to post")
--   * Jontay Taylor sold two POS policies to the Mims household. Cynthia Mims was already on Danon
--     Turner's book (a 12-01 sale written through Jontay's own Ethos contract) and on an old Not Taken
--     record of the owner's, so both posts were refused as another active agent's client.
--   * Ethos listed one of the two numbers (TA3154745378) under Jontay the next morning. From then on
--     his own carrier record refused him too: the same-number rule treated it as a second post. Since
--     12-12 only one site deal was posted after the carrier first listed its number.
--
-- What
-- 1. galaxy_operations.deal_post_clearances: the owner clears ONE producer to post ONE exact policy
--    number. A cleared post passes every hold except a posted deal with the same number.
-- 2. guard_active_book_repost(): reads the clearance, and a carrier_book_policies /
--    production_external_deals row of the same number under the poster no longer refuses the poster.
--    Everything else is unchanged: other producers are still held, the same number twice is still
--    refused, and a post with no clearance is refused exactly as before.
--
-- Applied live on 2026-12-23 as a function-plus-table hotfix (every statement here is idempotent).

create table if not exists galaxy_operations.deal_post_clearances (
  id uuid primary key default gen_random_uuid(),
  policy_key text not null check (btrim(policy_key) <> ''),
  agent_id uuid not null references public.agents(id),
  cleared_by uuid not null,
  reason text not null check (btrim(reason) <> ''),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (policy_key, agent_id)
);
alter table galaxy_operations.deal_post_clearances enable row level security;
revoke all on galaxy_operations.deal_post_clearances from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_active_book_repost()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  phone text := public.consumer_phone10(new.client_phone);
  policy text := public.repost_policy_key(new.policy_number);
  full_name text := concat_ws(' ',new.client_first_name,new.client_last_name);
  birth_key text := case when new.client_dob is not null and nullif(btrim(new.client_first_name),'') is not null
                         and nullif(btrim(new.client_last_name),'') is not null
                         then public.fn_carrier_name_key(full_name)||':'||new.client_dob::text end;
  lock_key text;
  -- Set only by submit_apex_deal for this one insert, after it validated the named split partner.
  split_partner uuid := nullif(current_setting('galaxy.split_partner_hold', true),'')::uuid;
  poster uuid := (select coalesce(a.canonical_agent_id,a.id) from public.agents a where a.id=new.agent_id);
  rerun boolean := false;
  cleared boolean := false;
begin
  -- The external feed's own durable ID authenticates a mirror insert at this
  -- layer. Normal website sales must pass the guard even if a source is omitted.
  if new.source='agent_link' and new.external_deal_id is not null and auth.uid() is null then return new; end if;
  if lower(coalesce(new.status,''))='draft' then return new; end if;
  if tg_op='UPDATE' and lower(coalesce(old.status,''))<>'draft' then
    -- Correcting or completing an existing deal does not repost it. A number
    -- already protected for a different producer cannot be attached to it.
    if policy is not null and policy is distinct from public.repost_policy_key(old.policy_number) then
      perform pg_advisory_xact_lock(hashtextextended('galaxy:policy-repost:policy:'||policy,0));
      if exists(select 1 from public.policy_repost_holds_for(null,policy,null,null,false) h
        where h.deal_id is distinct from old.id and h.owner_id is distinct from
          (select coalesce(a.canonical_agent_id,a.id) from public.agents a where a.id=new.agent_id)) then
        raise exception 'This policy number is protected for another active agent.' using errcode='P0001';
      end if;
    end if;
    return new;
  end if;
  if public.fn_normalize_policy_number(new.policy_number)<>'' and policy is null then
    raise exception 'Enter the carrier-issued number or select Pending policy number.' using errcode='22023';
  end if;
  if public.fn_normalize_policy_number(new.policy_number)='' and
     (phone is null or nullif(btrim(new.client_first_name),'') is null or nullif(btrim(new.client_last_name),'') is null) then
    raise exception 'A pending application needs the client''s full name and a valid phone for follow-up.' using errcode='22023';
  end if;
  -- Same phone, number, or insured must serialize even across carriers and writers.
  for lock_key in select distinct k from unnest(array['phone:'||phone,'policy:'||policy,'insured:'||birth_key]) t(k)
                  where k is not null order by k loop
    perform pg_advisory_xact_lock(hashtextextended('galaxy:policy-repost:'||lock_key,0));
  end loop;
  -- Sam 2026-12-09 (JT could not post a second policy for his own client): a hold only blocks a
  -- DIFFERENT producer. The same producer may post another policy for a client they already hold;
  -- the same policy number twice is still refused.
  -- Sam 2026-12-12 (Paul Small, Ethos initial premium failed): a number whose every earlier post
  -- ended Not Taken was never placed, so writing it again is a new sale. Its own producer may post
  -- it again, and the owner (apex_is_admin) may post it over another producer's hold on the client.
  -- A live post of the same number still blocks everyone.
  rerun := policy is not null
    and exists(select 1 from public.deals o where public.repost_policy_key(o.policy_number)=policy
               and o.policy_status_standard='Not Taken' and (tg_op<>'UPDATE' or o.id<>old.id))
    and not exists(select 1 from public.deals o where public.repost_policy_key(o.policy_number)=policy
               and o.policy_status_standard is distinct from 'Not Taken' and o.duplicate_of_deal_id is null
               and lower(coalesce(o.status,''))<>'draft' and (tg_op<>'UPDATE' or o.id<>old.id));
  -- Sam 2026-12-23 (Jontay Taylor, James and Cynthia Mims: a POS sale refused because the household
  -- was already on another producer's book). The owner can clear one producer to post one exact
  -- policy number. A cleared post passes every hold except a posted deal with the same number.
  cleared := policy is not null and exists(
    select 1 from galaxy_operations.deal_post_clearances c
    where c.policy_key = policy and c.agent_id = poster and c.revoked_at is null);
  if exists(select 1 from public.policy_repost_holds_for(phone,policy,public.fn_carrier_name_key(full_name),new.client_dob,false) h
            where (tg_op<>'UPDATE' or h.deal_id is distinct from old.id)
              -- Sam 2026-12-10 (Danny could not post Karla Liles, written through Jontay's Ethos portal):
              -- a carrier, feed or lead record held by the split partner the poster named does not block.
              -- The partner's own posted sale still does (that path attaches to it instead).
              and not (split_partner is not null and h.owner_id = split_partner and h.source_name <> 'deals')
              -- Sam 2026-12-17 (Darriell Buckingham, Dana Warnke: clients on Edwin's and Wendell's books,
              -- written again by the owner on a new Ethos policy, no share): a hold never blocks the owner
              -- posting a NEW policy number, and he does not have to name a split partner. The same policy
              -- number is still refused for everyone, and every other producer is still held.
              and not (public.apex_is_admin() and (policy is null or h.policy_key is distinct from policy))
              and not (rerun and (public.apex_is_admin() or (h.owner_id = poster and h.policy_key = policy)))
              and not (cleared and not (h.source_name = 'deals' and h.policy_key = policy))
              -- Sam 2026-12-23 (Cynthia A Mims TA3154745378, listed by Ethos under Jontay before he could
              -- post it): the carrier's own record of this number under the poster proves he wrote it.
              -- It is not a second post. A posted deal with the same number still refuses everyone.
              and (h.owner_id is distinct from poster
                   or (policy is not null and h.policy_key = policy
                       and h.source_name not in ('carrier_book_policies','production_external_deals')))) then
    raise exception 'This client or policy belongs to an active agent. Reposting opens only after a recorded chargeback has gone seven full days without work.' using errcode='P0001';
  end if;
  return new;
end $function$;
