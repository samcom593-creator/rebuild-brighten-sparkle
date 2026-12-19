-- The course video saves its place from functions that run with an empty
-- search_path. This trigger named onboarding_questions without its schema, so
-- every save past 10% of a lesson failed with "relation does not exist" and
-- the player rewound. Nobody finished a lesson between 2026-12-04 and 2026-12-17.
-- Applied live 2026-12-17 at 13:02 Phoenix; this file is the same definition.
create or replace function public.auto_pass_quizless_module()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if new.passed is not true
     and new.video_watched_percent >= 80
     and not exists (select 1 from public.onboarding_questions q where q.module_id = new.module_id)
  then
    new.passed := true;
    new.completed_at := coalesce(new.completed_at, pg_catalog.now());
    new.score := coalesce(new.score, 100);
  end if;
  return new;
end
$function$;
