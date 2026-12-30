-- Each plaque shows when it was earned, under the amount (Sam 2026-12-09, follow-up to PR #313).
-- The art never said which day or month an award was for; every plaque has milestone_date.
-- Monthly awards read "NOVEMBER 2026", weekly "WEEK OF APR 18, 2026", the rest "DECEMBER 8, 2026".
-- The line is white: green stays for money only.
--
-- Count awards stop showing a dollar sign: hire awards read "3 HIRES" and streaks "7 DAYS"
-- (they drew "$3" before). The types match presentPlaqueMetric in
-- src/components/awards/plaqueAwardPresentation.ts.

CREATE OR REPLACE FUNCTION public.plaque_date_label(p_type text, p_date date)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN p_date IS NULL THEN NULL
    WHEN COALESCE(p_type, '') ~* '^(month|monthly)_|_top6$' THEN UPPER(to_char(p_date, 'FMMonth YYYY'))
    WHEN COALESCE(p_type, '') ~* 'week' THEN 'WEEK OF ' || UPPER(to_char(p_date, 'FMMon FMDD, YYYY'))
    ELSE UPPER(to_char(p_date, 'FMMonth FMDD, YYYY'))
  END;
$function$;

CREATE OR REPLACE FUNCTION public.plaque_amount_text(p_type text, p_amount numeric)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE
    WHEN p_type IN ('day_on_the_board', 'day_recruiter_rising', 'day_hiring_champion', 'month_first_hire', 'month_builder',
                    'month_team_builder', 'month_agency_builder', 'month_empire_builder', 'hiring_champion',
                    'recruiter_rising', 'team_builder')
      THEN to_char(COALESCE(p_amount, 0), 'FM999,999') || CASE WHEN COALESCE(p_amount, 0) = 1 THEN ' HIRE' ELSE ' HIRES' END
    WHEN p_type IN ('hot_streak', 'on_fire', 'unstoppable', 'streak_5', 'streak_10', 'streak_20', '7-DAY STREAK')
      THEN to_char(COALESCE(p_amount, 0), 'FM999,999') || CASE WHEN COALESCE(p_amount, 0) = 1 THEN ' DAY' ELSE ' DAYS' END
    WHEN COALESCE(p_amount, 0) <= 0 THEN 'WIN'  -- one first-deal plaque recorded $0
    ELSE '$' || to_char(COALESCE(p_amount, 0), 'FM999,999,999')
  END;
$function$;

DO $patch$
DECLARE d text; before text;
BEGIN
  -- the line under the amount: white, not green; count awards show their unit
  SELECT pg_get_functiondef('public.build_plaque_svg(text, numeric, text, text, text, text)'::regprocedure) INTO d;
  before := d;
  d := replace(d, $q$fill="#22E06B" letter-spacing="5">' || v_sub$q$, $q$fill="#F8FAFC" fill-opacity="0.85" letter-spacing="5">' || v_sub$q$);
  IF d = before THEN RAISE EXCEPTION 'build_plaque_svg: sub line colour not found; definition changed'; END IF;
  before := d;
  d := replace(d, $q$v_amount_fmt text := '$' || to_char(COALESCE(p_amount, 0)::numeric, 'FM999,999,999');$q$,
                  $q$v_amount_fmt text := public.plaque_amount_text(p_milestone_type, p_amount);$q$);
  IF d = before THEN RAISE EXCEPTION 'build_plaque_svg: amount format not found; definition changed'; END IF;
  before := d;  -- letters are wider than digits: "34 HIRES" fits only squeezed
  d := replace(d, $q$CASE WHEN length(v_amount_fmt) > 8 THEN$q$,
                  $q$CASE WHEN length(v_amount_fmt) > CASE WHEN v_amount_fmt ~ '[A-Z]' THEN 6 ELSE 8 END THEN$q$);
  IF d = before THEN RAISE EXCEPTION 'build_plaque_svg: amount fit rule not found; definition changed'; END IF;
  EXECUTE d;

  -- new plaques get their date
  SELECT pg_get_functiondef('public.plaque_auto_generate_svg()'::regprocedure) INTO d;
  before := d;
  d := replace(d, E'v_avatar,\n      NULL);', E'v_avatar,\n      public.plaque_date_label(NEW.milestone_type, NEW.milestone_date));');
  IF d = before THEN RAISE EXCEPTION 'plaque_auto_generate_svg: build call not found; definition changed'; END IF;
  EXECUTE d;

  -- and so do backfilled ones
  SELECT pg_get_functiondef('public.backfill_plaque_images()'::regprocedure) INTO d;
  before := d;
  d := replace(d, 'SELECT pa.id, pa.milestone_type,', 'SELECT pa.id, pa.milestone_date, pa.milestone_type,');
  d := replace(d, 'r.avatar_url, NULL);', 'r.avatar_url, public.plaque_date_label(r.milestone_type, r.milestone_date));');
  IF d = before OR d NOT LIKE '%plaque_date_label(r.milestone_type%' OR d NOT LIKE '%pa.milestone_date, pa.milestone_type%' THEN
    RAISE EXCEPTION 'backfill_plaque_images: patch did not apply; definition changed';
  END IF;
  EXECUTE d;
END
$patch$;

-- Redraw every plaque with its date. The pre-Galaxy art stays in
-- galaxy_operations.plaque_svg_backup_20261209 (filled by 20261209090000).
UPDATE public.plaque_awards pa
   SET image_svg_url = 'data:image/svg+xml;utf8,' || public.svg_url_encode(public.build_plaque_svg(
         COALESCE(p.full_name, a.display_name, 'GALAXY AGENT'),
         COALESCE(pa.amount_at_time, pa.amount, 0)::numeric,
         pa.milestone_type, pa.color_hex,
         COALESCE(pa.custom_photo_url, p.avatar_url, ''),
         public.plaque_date_label(pa.milestone_type, pa.milestone_date)))
  FROM public.agents a
  LEFT JOIN public.profiles p ON p.id = a.profile_id
 WHERE a.id = pa.agent_id
   AND (pa.image_svg_url IS NULL OR pa.image_svg_url LIKE 'data:image/svg+xml%');
