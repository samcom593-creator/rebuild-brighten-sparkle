-- Plaque artwork came out blank (found 2026-12-08: 79 of 115 December plaques). build_plaque_svg pasted the
-- ui-avatars fallback link, with its bare `&` query separators, straight into <image href="...">, which is not
-- well-formed XML, so browsers drew nothing and Award history showed alt text. Escape the link, the agent's
-- name and the sub-label for XML. The function is patched in place from its live definition so the rest of
-- the artwork is unchanged; each patch must match exactly once or the migration fails.
DO $migration$
DECLARE
  d text;
  before text;
BEGIN
  SELECT pg_get_functiondef('public.build_plaque_svg(text, numeric, text, text, text, text)'::regprocedure) INTO d;
  before := d;

  d := replace(d,
    $a$'<g clip-path="url(#photoClip)"><image href="' || v_avatar ||$a$,
    $b$'<g clip-path="url(#photoClip)"><image href="' || replace(replace(replace(v_avatar, '&', '&amp;'), '"', '&quot;'), '<', '&lt;') ||$b$);
  IF d = before THEN RAISE EXCEPTION 'build_plaque_svg: avatar href patch did not match'; END IF;
  before := d;

  d := replace(d,
    $a$v_agent_display || '</text>' ||$a$,
    $b$replace(replace(replace(v_agent_display, '&', '&amp;'), '<', '&lt;'), '>', '&gt;') || '</text>' ||$b$);
  IF d = before THEN RAISE EXCEPTION 'build_plaque_svg: agent name patch did not match'; END IF;
  before := d;

  d := replace(d,
    $a$UPPER(v_sub) || '</text>' ||$a$,
    $b$replace(replace(replace(UPPER(v_sub), '&', '&amp;'), '<', '&lt;'), '>', '&gt;') || '</text>' ||$b$);
  IF d = before THEN RAISE EXCEPTION 'build_plaque_svg: sub label patch did not match'; END IF;

  EXECUTE d;
END
$migration$;
