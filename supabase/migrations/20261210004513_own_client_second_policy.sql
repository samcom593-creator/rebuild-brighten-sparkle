-- A producer's own earlier sale no longer blocks their next policy for the same client.
-- Sam 2026-12-09: "JT ... not able to post deals anymore ... with the policy numbers".
-- Live definition copied from production, one condition changed (owner-aware, like the UPDATE branch).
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
  if exists(select 1 from public.policy_repost_holds_for(phone,policy,public.fn_carrier_name_key(full_name),new.client_dob,false) h
            where (tg_op<>'UPDATE' or h.deal_id is distinct from old.id)
              and (h.owner_id is distinct from (select coalesce(a.canonical_agent_id,a.id) from public.agents a where a.id=new.agent_id)
                   or (policy is not null and h.policy_key = policy))) then
    raise exception 'This client or policy belongs to an active agent. Reposting opens only after a recorded chargeback has gone seven full days without work.' using errcode='P0001';
  end if;
  return new;
end $function$;
