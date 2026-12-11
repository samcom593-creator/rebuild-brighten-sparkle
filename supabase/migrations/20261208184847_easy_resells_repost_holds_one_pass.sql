-- Easy Resells timed out for everyone who can open it (Aisha: 23 failed loads on 2026-12-08).
-- Cause: the last filter called policy_repost_blocked() once per client, about 0.6 s a call, so the
-- page could not finish inside the 8-second request limit. policy_repost_holds_for(..., p_all => true)
-- returns every held policy in one pass (about 1.2 s); the filter now reads that set once.
-- Same answer: 38 sampled clients, 14 held both ways, 0 disagreements (2026-12-08).
-- Written as a patch of the stored definition so nothing else in the function can drift.
do $patch$
declare
  d text;
  old_filter constant text := '  from dedup d where not public.policy_repost_blocked(d.phone,d.flip_policy_number,d.client_name,d.dob)';
  new_filter constant text := $new$  from dedup d
  cross join lateral (select public.consumer_phone10(d.phone) as ph, public.repost_policy_key(d.flip_policy_number) as pk,
                             public.fn_carrier_name_key(d.client_name) as nk) k
  -- The repost holds are read once (repost_held above). policy_repost_blocked() answers the same question
  -- one client at a time at about 0.6 s a call, which put this page past the 8-second limit.
  where not exists (select 1 from repost_held h where h.phone10 = k.ph)
    and not exists (select 1 from repost_held h where h.policy_key = k.pk)
    and not exists (select 1 from repost_held h where h.dob = d.dob and h.name_key = k.nk)$new$;
  anchor constant text := '  -- One row per phone, at its easiest tier; a row with no dialable number is not a resell to call.';
  held_cte constant text := $cte$  -- Every held policy, phone and person in one pass: the rows policy_repost_blocked() reads per client.
  repost_held as materialized (
    select h.phone10, h.policy_key, h.name_key, h.dob
    from public.policy_repost_holds_for(null, null, null, null, true) h
  ),
$cte$;
begin
  select pg_get_functiondef(p.oid) into d
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'easy_resells' and pg_get_function_identity_arguments(p.oid) = '';
  if d is null then raise exception 'public.easy_resells() is missing'; end if;
  if position('repost_held as materialized' in d) > 0 then return; end if;  -- already patched
  if position(old_filter in d) = 0 or position(anchor in d) = 0 then
    raise exception 'public.easy_resells() no longer matches the definition this patch was written for';
  end if;
  d := replace(d, anchor, held_cte || anchor);
  d := replace(d, old_filter, new_filter);
  execute d;
end
$patch$;
