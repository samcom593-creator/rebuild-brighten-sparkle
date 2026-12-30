-- Sam 2026-12-17 (Darriell Buckingham, Dana Warnke): the owner wrote new Ethos policies for clients
-- that other active agents had posted earlier under other policy numbers (the Combined book moving
-- to Ethos). The site refused both posts, and the only way past was to name the other agent as a comp
-- split partner, which he does not want: he shares no percentage on these.
--  * guard_active_book_repost: a hold never blocks the owner (apex_is_admin) posting a NEW policy
--    number, with or without a split partner. The same policy number is still refused for everyone,
--    and every other producer is still held.
-- Applied live 2026-12-17 13:10 Phoenix (function only, not recorded).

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
              and (h.owner_id is distinct from poster
                   or (policy is not null and h.policy_key = policy))) then
    raise exception 'This client or policy belongs to an active agent. Reposting opens only after a recorded chargeback has gone seven full days without work.' using errcode='P0001';
  end if;
  return new;
end $function$;
