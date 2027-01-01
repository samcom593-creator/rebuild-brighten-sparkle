-- Owner Home said "Production is delayed. Confirm deals before coaching." every day while deals were posting
-- normally. The warning was on whenever any past source had gone silent, and three closed sources
-- (agentcloud_producer, external_daily_gap, discord_external) never write again, so it could not clear.
-- A source now counts as delayed from its verdict (DYING or DARK) until 60 days after its last deal. Split deals
-- (shared_deal) are left out: they are occasional and come through the same form as apex_native.
-- Patched in place: the expected piece must be found exactly once in each live function, or nothing changes.
do $patch$
declare
  v_fn text;
  v_def text;
  v_was constant text := $q$where upper(verdict) in ('DARK', 'DYING')$q$;
  v_now constant text := $q$where upper(verdict) in ('DARK', 'DYING') and days_dark <= 60 and origin <> 'shared_deal'$q$;
begin
  foreach v_fn in array array['public.owner_production_worklist(date,date)', 'public.owner_daily_roster()'] loop
    v_def := pg_get_functiondef(v_fn::regprocedure);
    if position(v_now in v_def) > 0 then continue; end if;
    if (length(v_def) - length(replace(v_def, v_was, ''))) / length(v_was) <> 1 then
      raise exception 'stale source warning: % no longer reads as expected', v_fn;
    end if;
    execute replace(v_def, v_was, v_now);
  end loop;
end
$patch$;
