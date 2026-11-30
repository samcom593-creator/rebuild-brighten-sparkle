-- Based on the observed carrier formats, independently of whether a specific
-- policy has been verified in the carrier book. Blank remains the explicit
-- pending-number path in the existing deal workflow.
create or replace function public.fn_validate_deal_policy_entry()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_number text := public.fn_normalize_policy_number(new.policy_number);
  v_key text := public.fn_carrier_pn_key(v_number);
  v_carrier text;
begin
  if tg_op = 'UPDATE' and new.policy_number is not distinct from old.policy_number
    and new.carrier_id is not distinct from old.carrier_id then
    return new;
  end if;
  if v_number = '' or (auth.uid() is null and new.source is distinct from 'apex_native') then
    return new;
  end if;
  if public.fn_policy_number_grade(v_number) in ('placeholder', 'blank') then
    raise exception 'Enter the number shown by the carrier. If it is pending, use the pending-number path.' using errcode = '22023';
  end if;
  select lower(btrim(name)) into v_carrier from public.carriers where id = new.carrier_id;
  if v_carrier = 'ethos' and coalesce(v_key, '') !~ '^([0-9]{7,10}|[a-z]{2}[0-9]{7,10}|ptsn[0-9]{9})$' then
    raise exception 'This does not match an Ethos number. Check the carrier and copy the application or policy number from Ethos.' using errcode = '22023';
  end if;
  if v_carrier in ('combined', 'chubb', 'combined insurance') and coalesce(v_key, '') !~ '^[0-9]gg[0-9]{5}$' then
    raise exception 'Use the Combined policy number shown in the carrier portal, including GG and all digits.' using errcode = '22023';
  end if;
  return new;
end
$$;

revoke all on function public.fn_validate_deal_policy_entry() from public, anon, authenticated;
drop trigger if exists trg_validate_deal_policy_entry on public.deals;
create trigger trg_validate_deal_policy_entry
before insert or update of policy_number, carrier_id on public.deals
for each row execute function public.fn_validate_deal_policy_entry();

-- Keep carrier imports out of Monday attendance unless the person subsequently
-- accepted an actual hire invitation. Preserve the older outreach worklist.
do $migration$
declare
  v_body text := pg_get_functiondef('public.owner_monday_rollcall_uncached(date)'::regprocedure);
  v_anchor text := 'and coalesce(a.account_mode, ''agent'') not in (''manager'', ''admin'')';
  v_filter text := $filter$and (coalesce(a.origin, '') <> 'import' or exists (
         select 1 from public.invite_tokens t
         where t.kind = 'hire' and t.used_at is not null and t.used_by_agent_id = a.id
       ))$filter$;
begin
  if position(v_filter in v_body) > 0 then return; end if;
  if position(v_anchor in v_body) = 0 then
    raise exception 'Monday roll-call roster filter changed';
  end if;
  execute replace(v_body, v_anchor, v_anchor || E'\n       ' || v_filter);
end
$migration$;
