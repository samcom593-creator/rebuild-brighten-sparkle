-- Every time an agent opens a lead, sees its number or saves an outcome, the site first checks the client
-- is not already a live policyholder (galaxy_operations.website_lead_book_held). On a purchased lead that
-- check took about 0.7 seconds, and most lead actions run it two or three times. deals already had indexes
-- for it. The imported books below did not, so every check cleaned every policy number and phone in them.
--
-- Nothing about who is held changes: the helper runs the same two calls, and an index cannot change a result.
-- Undo: drop the six indexes. The helper can stay.
set local lock_timeout = '2s';

-- Same logic as before. As plpgsql it keeps its inner plans between rows, about 3 times faster per call.
create or replace function public.repost_policy_key(p_number text) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
begin
  if public.fn_policy_number_grade(p_number) in ('ok','short') then
    return public.fn_carrier_pn_key(p_number);
  end if;
  return null;
end $$;

create index if not exists repost_ethos_book_number on public.ethos_book_policies (public.repost_policy_key(policy_number));
create index if not exists repost_ethos_book_phone on public.ethos_book_policies (public.consumer_phone10(client_phone));
create index if not exists repost_ethos_book_birth on public.ethos_book_policies (client_dob) where client_dob is not null;
create index if not exists repost_carrier_book_number on public.carrier_book_policies (public.repost_policy_key(policy_number));
create index if not exists repost_external_deal_number on public.production_external_deals (public.repost_policy_key(policy_number))
  where policy_number is not null;
-- repost_pos_policy already covers this key, but only where policy_number is not null, which the planner
-- cannot prove from the key alone. This one matches the filter the check really uses.
create index if not exists repost_attributed_number on public.client_leads (public.repost_policy_key(policy_number))
  where original_agent_code is not null or original_agent is not null;

analyze public.ethos_book_policies;
analyze public.carrier_book_policies;
analyze public.production_external_deals;
