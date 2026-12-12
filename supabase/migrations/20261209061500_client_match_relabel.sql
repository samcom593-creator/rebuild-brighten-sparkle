-- Carrier records: a corrected number becomes a policy-number link in the same run.
--
-- carrier_book_apply_client_matches() wrote the carrier's number onto a deal matched on client
-- details but left the row labelled 'client_data' until the next reconcile. In between,
-- owner_carrier_coverage() reported that deal in both "linked" and "numbers", so the owner card
-- said 23 deals matched when 14 had.
CREATE OR REPLACE FUNCTION public.carrier_book_apply_client_matches()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r record;
  n integer := 0;
  v_outcome text;
  v_detail text;
begin
  for r in
    select p.carrier, p.policy_key, p.policy_number as book_number, d.id as deal_id, d.policy_number as typed
      from public.carrier_book_policies p
      join public.deals d on d.id = p.site_deal_id
     where p.site_match = 'client_data'
       and public.fn_policy_number_grade(p.policy_number) = 'ok'
       and public.fn_carrier_pn_key(d.policy_number) is distinct from p.policy_key
       and not exists (select 1 from public.deal_policy_number_merges k
                        where k.deal_id = d.id and k.carrier = p.carrier and k.policy_key = p.policy_key
                          and k.outcome = 'blocked' and k.updated_at > now() - interval '20 hours')
  loop
    v_detail := null;
    v_outcome := case when public.fn_normalize_policy_number(r.typed) = '' then 'filled' else 'corrected' end;
    if exists (select 1 from public.deals o
                where o.id <> r.deal_id and o.duplicate_of_deal_id is null
                  and lower(coalesce(o.status, '')) not in ('draft', 'duplicate')
                  and public.fn_carrier_pn_key(o.policy_number) = r.policy_key) then
      v_outcome := 'blocked';
      v_detail := 'Another deal already carries this number.';
    else
      begin
        update public.deals set policy_number = r.book_number where id = r.deal_id;
        -- The numbers agree from here on, so this is a policy-number link. Without this the row kept
        -- its client-details label until the next reconcile and the owner card counted the deal twice.
        update public.carrier_book_policies set site_match = 'policy_number'
         where carrier = r.carrier and policy_key = r.policy_key;
        n := n + 1;
      exception when others then
        -- The deal's own guards decide. A refusal leaves the link in place and the typed number alone.
        v_outcome := 'blocked';
        v_detail := left(sqlerrm, 300);
      end;
    end if;
    insert into public.deal_policy_number_merges as k
      (deal_id, carrier, policy_key, old_number, new_number, outcome, detail)
    values (r.deal_id, r.carrier, r.policy_key, nullif(btrim(coalesce(r.typed, '')), ''), r.book_number, v_outcome, v_detail)
    on conflict (deal_id, carrier, policy_key) do update
      set outcome = excluded.outcome, detail = excluded.detail, new_number = excluded.new_number,
          old_number = coalesce(k.old_number, excluded.old_number), updated_at = now();
  end loop;
  return n;
end
$function$;
