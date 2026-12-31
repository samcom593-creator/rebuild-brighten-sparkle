-- Thanksgiving, Christmas and New Year's Day are agency days off (agency_day_off), but two production reads still
-- counted them as selling days:
--   producer_month_workspace: Christmas ended every selling-day streak, and January opened with a pace target on New
--     Year's Day. A day off is now a rest day, which neither earns nor breaks a streak.
--   owner_production_worklist: "days at goal" of the last five selling days could include a day off, and so could a new
--     hire's first field day. The look-back is 14 days so that five days remain when two days off fall inside it.
-- Patched in place: each expected piece must be found exactly once in the live function, or nothing changes.
do $patch$
declare
  v_edit record;
  v_def text;
begin
  for v_edit in select * from (values
    ('public.producer_month_workspace(uuid)',
     '), array[1,2,3,4,5])) as scheduled',
     '), array[1,2,3,4,5])) and not public.agency_day_off(d::date) as scheduled'),
    ('public.owner_production_worklist(date,date)',
     'generate_series(v_today - 10, v_today - 1, interval ''1 day'') day',
     'generate_series(v_today - 14, v_today - 1, interval ''1 day'') day'),
    ('public.owner_production_worklist(date,date)',
     'where extract(isodow from day) < 6 order by day desc limit 5',
     'where extract(isodow from day) < 6 and not public.agency_day_off(day::date) order by day desc limit 5'),
    ('public.owner_production_worklist(date,date)',
     'where extract(isodow from d) < 6',
     'where extract(isodow from d) < 6 and not public.agency_day_off(d::date)')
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
