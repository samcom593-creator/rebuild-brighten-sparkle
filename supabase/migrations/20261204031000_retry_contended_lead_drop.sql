-- A competing manager or refill can acquire every selected phone between the
-- eligibility read and the unique-index insert. Keep the same pending pack
-- and reselect from a fresh READ COMMITTED snapshot when that happens.
set local lock_timeout = '2s';

do $migration$
declare
  body text := pg_get_functiondef('public.lead_pool_assign(text,jsonb,integer,uuid,text,text)'::regprocedure);
  declarations constant text := 'declare v_agent text; v_bundle uuid; v_n int; v_name text;';
  insert_anchor constant text := '  insert into public.lead_bundle_items';
  selection_anchor constant text := '  select v_bundle, e.lead_id, p_source, e.phone10';
  conflict_anchor constant text := '  on conflict (phone10) where (removed_at is null) do nothing;';
  diagnostics_anchor constant text := '  get diagnostics v_n = row_count;';
  anchor text;
  insert_pos integer;
  select_pos integer;
  conflict_pos integer;
  end_pos integer;
  replacement text;
begin
  if position('for v_collision_attempt in 1..3 loop' in body)>0 then return; end if;
  foreach anchor in array array[declarations,insert_anchor,selection_anchor,conflict_anchor,diagnostics_anchor] loop
    if length(body)-length(replace(body,anchor,'')) <> length(anchor) then
      raise exception 'Unrecognized manual drop implementation near %',anchor;
    end if;
  end loop;
  insert_pos := strpos(body,insert_anchor);
  select_pos := strpos(body,selection_anchor);
  conflict_pos := strpos(body,conflict_anchor);
  end_pos := strpos(body,diagnostics_anchor)+length(diagnostics_anchor);
  if not (insert_pos<select_pos and select_pos<conflict_pos and conflict_pos<end_pos)
     or btrim(substring(body from conflict_pos+length(conflict_anchor) for
            strpos(body,diagnostics_anchor)-conflict_pos-length(conflict_anchor)),E' \n\r\t')<>'' then
    raise exception 'Unexpected manual drop insert boundaries';
  end if;

  -- Keep the installed candidate selection, ranking, recipient gate, inserted
  -- columns and conflict target. In particular, either POS allocator is valid.
  replacement := E'  for v_collision_attempt in 1..3 loop\n    with proposed as materialized (\n'
    || substring(body from select_pos for conflict_pos-select_pos)
    || E'    ), written as (\n' || substring(body from insert_pos for select_pos-insert_pos)
    || E'    select * from proposed\n' || rtrim(conflict_anchor,';') || E'\n    returning 1\n    )\n'
    || $retry$    select (select count(*) from written), (select count(*) from proposed)
      into v_n, v_proposed;
    exit when v_n>0 or v_proposed=0;
    if v_collision_attempt=3 or current_setting('transaction_isolation')<>'read committed' then
      raise exception 'Another drop claimed these leads. Try the drop again.' using errcode='40001';
    end if;
  end loop;$retry$;
  body := overlay(body placing replacement from insert_pos for end_pos-insert_pos);
  execute replace(body,declarations,declarations || E'\n  v_proposed integer;');
end $migration$;
