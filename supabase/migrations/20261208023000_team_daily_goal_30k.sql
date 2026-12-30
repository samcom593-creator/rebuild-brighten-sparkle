-- Sam 2026-12-07 evening: team daily goal is $30,000 on every banner (40K read as discouraging).
update public.system_settings set value='30000', updated_at=now() where key in ('hype_bar_goal_daily','production_goal_daily');
insert into public.system_settings(key,value) values ('production_goal_daily:2026-12-07','30000')
  on conflict (key) do update set value=excluded.value, updated_at=now();
update public.system_settings set value='Agency daily: $30,000 in posted annual premium and 2 licensed hires. Individual daily: 2 posted deals and 1 licensed hire.', updated_at=now()
  where key='goal_standard_label';
