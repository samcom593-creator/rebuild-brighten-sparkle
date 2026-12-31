-- Two more reads counted agency days off (agency_day_off) as selling days, after 20261230230500:
--   fn_daily_standard: the owner's month pace and "selling days left".
--   fn_goal_scorecard: selling days left, and the deals and premium needed per day that divide by them.
-- January 2027 read 21 selling days instead of 20 because New Year's Day is a Friday.
-- Patched in place: each expected piece must be found exactly once in the live function, or nothing changes.
do $patch$
declare
  v_edit record;
  v_def text;
begin
  for v_edit in select * from (values
    ('public.fn_daily_standard()',
     'where extract(isodow from d) < 6;',
     'where extract(isodow from d) < 6 and not public.agency_day_off(d::date);'),
    ('public.fn_goal_scorecard(uuid,date,date)',
     'where extract(dow from d) not in (0,6);',
     'where extract(dow from d) not in (0,6) and not public.agency_day_off(d::date);')
  ) as e(fn, was, now_is) loop
    v_def := pg_get_functiondef(v_edit.fn::regprocedure);
    if position(v_edit.now_is in v_def) > 0 then continue; end if;
    if (length(v_def) - length(replace(v_def, v_edit.was, ''))) / length(v_edit.was) <> 1 then
      raise exception 'days off: % no longer reads as expected near "%"', v_edit.fn, v_edit.was;
    end if;
    execute replace(v_def, v_edit.was, v_edit.now_is);
  end loop;
end
$patch$;
