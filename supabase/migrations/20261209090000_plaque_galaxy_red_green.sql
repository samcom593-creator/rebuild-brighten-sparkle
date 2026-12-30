-- Plaque artwork in the Galaxy look (Sam 2026-12-09): red brand, green money, black,
-- no gold and no grey. The old art still read "APEX FINANCIAL" with gold/amber tiers
-- and slate-grey text.
--
-- 1. build_plaque_svg draws GALAXY FINANCIAL in red and white, the amount in green,
--    and everything else in red or white on black, in system fonts (ui-sans-serif fell
--    back to Times inside an image). Same signature, so the insert trigger and backfill
--    keep working; p_color (the old tier tint) is no longer used.
--    The agent photo never showed: browsers do not load an outside image inside an SVG
--    shown through <img>, and drew a broken-image icon across the frame. The SVG now
--    draws red initials there and carries the photo link in <desc id="plaque-photo">;
--    the app embeds the photo into the slot (src/lib/plaquePhoto.ts).
-- 2. The two callers' "APEX AGENT" name fallback becomes "GALAXY AGENT", and the 75K award reads 75K GALAXY.
-- 3. Every existing plaque is redrawn with the same inputs its trigger used. The old
--    images are copied to galaxy_operations.plaque_svg_backup_20261209 first, so this
--    can be put back with one UPDATE. Only the insert trigger exists on plaque_awards,
--    so the redraw sends nothing.

CREATE OR REPLACE FUNCTION public.build_plaque_svg(p_agent_name text, p_amount numeric, p_milestone_type text,
  p_color text, p_avatar_url text, p_sub_label text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
DECLARE
  c_red   constant text := '#F2334A';
  c_white constant text := '#F8FAFC';
  c_font  constant text := 'font-family="''Inter'',''Helvetica Neue'',Arial,sans-serif"';
  v_name text := COALESCE(NULLIF(regexp_replace(trim(COALESCE(p_agent_name, '')), '\s+', ' ', 'g'), ''), 'Galaxy Agent');
  v_words text[] := string_to_array(v_name, ' ');
  v_initials text := UPPER(left(v_words[1], 1) || CASE WHEN array_length(v_words, 1) > 1
                       THEN left(v_words[array_length(v_words, 1)], 1) ELSE '' END);
  v_label text := public.plaque_label(p_milestone_type, NULL);
  v_sub text := NULLIF(UPPER(trim(COALESCE(p_sub_label, ''))), UPPER(v_label));  -- no second copy of the award name
  v_amount_fmt text := '$' || to_char(COALESCE(p_amount, 0)::numeric, 'FM999,999,999');
  -- Browsers never load an outside image inside an SVG shown through <img>; they draw a broken-image
  -- icon instead. So the photo link rides along in <desc id="plaque-photo"> and the app embeds it
  -- (src/lib/plaquePhoto.ts). Until then, or if it cannot, the red initials show.
  v_photo text := CASE WHEN COALESCE(p_avatar_url, '') ~* '^https://' AND p_avatar_url !~* 'ui-avatars\.com'
                       THEN p_avatar_url END;
BEGIN
  v_label := replace(replace(replace(v_label, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
  v_sub := replace(replace(replace(v_sub, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
  v_initials := replace(replace(replace(v_initials, '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
  RETURN
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1920" width="1080" height="1920">' ||
    CASE WHEN v_photo IS NOT NULL THEN '<desc id="plaque-photo">' ||
      replace(replace(replace(replace(v_photo, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;') || '</desc>' ELSE '' END ||
    '<defs>' ||
      '<radialGradient id="glowRed" cx="0.1" cy="0.04" r="0.7">' ||
        '<stop offset="0" stop-color="' || c_red || '" stop-opacity="0.45"/>' ||
        '<stop offset="1" stop-color="' || c_red || '" stop-opacity="0"/></radialGradient>' ||
      '<radialGradient id="glowGreen" cx="0.95" cy="0.97" r="0.55">' ||
        '<stop offset="0" stop-color="#22E06B" stop-opacity="0.2"/>' ||
        '<stop offset="1" stop-color="#22E06B" stop-opacity="0"/></radialGradient>' ||
      '<linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">' ||
        '<stop offset="0" stop-color="' || c_red || '"/>' ||
        '<stop offset="1" stop-color="' || c_red || '" stop-opacity="0.25"/></linearGradient>' ||
      '<linearGradient id="money" x1="0" y1="0" x2="0" y2="1">' ||
        '<stop offset="0" stop-color="#7CFFB0"/>' ||
        '<stop offset="0.55" stop-color="#22E06B"/>' ||
        '<stop offset="1" stop-color="#0FA84B"/></linearGradient>' ||
      '<filter id="moneyGlow" x="-10%" y="-30%" width="120%" height="160%">' ||
        '<feGaussianBlur stdDeviation="14" result="b"/>' ||
        '<feColorMatrix in="b" values="0 0 0 0 0.13  0 0 0 0 0.88  0 0 0 0 0.42  0 0 0 0.55 0"/>' ||
        '<feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>' ||
      '<radialGradient id="photoBg" cx="0.5" cy="0.45" r="0.7">' ||
        '<stop offset="0" stop-color="#2A0A10"/><stop offset="1" stop-color="#0A0A0A"/></radialGradient>' ||
      '<clipPath id="photoClip"><rect x="80" y="700" width="920" height="900" rx="24"/></clipPath>' ||
      '<linearGradient id="photoFade" x1="0" y1="0" x2="0" y2="1">' ||
        '<stop offset="0.5" stop-color="#000" stop-opacity="0"/>' ||
        '<stop offset="1" stop-color="#000" stop-opacity="0.9"/></linearGradient>' ||
    '</defs>' ||
    '<rect width="1080" height="1920" fill="#050505"/>' ||
    '<rect width="1080" height="1920" fill="url(#glowRed)"/>' ||
    '<rect width="1080" height="1920" fill="url(#glowGreen)"/>' ||
    '<text x="80" y="120" ' || c_font || ' font-size="48" letter-spacing="6">' ||
      '<tspan font-weight="900" fill="' || c_red || '">GALAXY</tspan>' ||
      '<tspan dx="18" font-weight="400" fill="' || c_white || '">FINANCIAL</tspan></text>' ||
    '<rect x="80" y="142" width="160" height="5" fill="url(#accent)"/>' ||
    '<text x="80" y="236" ' || c_font || ' font-weight="800" font-size="24" fill="' || c_red ||
      '" letter-spacing="6">' || v_label || '</text>' ||
    '<text x="80" y="330" ' || c_font || ' font-weight="900" font-size="64" fill="' || c_white ||
      '" letter-spacing="2">WINNER''S CIRCLE</text>' ||
    '<text x="72" y="560" ' || c_font || ' font-weight="900" font-size="210" fill="url(#money)" filter="url(#moneyGlow)"' ||
      CASE WHEN length(v_amount_fmt) > 8 THEN ' textLength="936" lengthAdjust="spacingAndGlyphs"' ELSE '' END || '>' ||
      v_amount_fmt || '</text>' ||
    CASE WHEN COALESCE(v_sub, '') <> '' THEN '<text x="80" y="630" ' || c_font ||
      ' font-weight="800" font-size="26" fill="#22E06B" letter-spacing="5">' || v_sub || '</text>' ELSE '' END ||
    '<g clip-path="url(#photoClip)">' ||
      '<rect x="80" y="700" width="920" height="900" fill="url(#photoBg)"/>' ||
      '<text x="540" y="1260" text-anchor="middle" ' || c_font || ' font-weight="900" font-size="380" fill="' || c_red ||
        '" letter-spacing="10">' || v_initials || '</text>' ||
      '<image id="plaque-photo-slot" x="80" y="700" width="920" height="900" preserveAspectRatio="xMidYMid slice"/>' ||
      '<rect x="80" y="700" width="920" height="900" fill="url(#photoFade)"/></g>' ||
    '<rect x="80" y="700" width="920" height="900" rx="24" fill="none" stroke="' || c_red ||
      '" stroke-opacity="0.9" stroke-width="4"/>' ||
    '<rect x="120" y="1452" width="8" height="104" rx="4" fill="' || c_red || '"/>' ||
    '<text x="150" y="1484" ' || c_font || ' font-weight="800" font-size="20" fill="' || c_red ||
      '" letter-spacing="6">AGENT</text>' ||
    '<text x="150" y="1546" ' || c_font || ' font-weight="900" font-size="54" fill="' || c_white || '"' ||
      CASE WHEN length(v_name) > 22 THEN ' textLength="800" lengthAdjust="spacingAndGlyphs"' ELSE '' END || '>' ||
      replace(replace(replace(UPPER(v_name), '&', '&amp;'), '<', '&lt;'), '>', '&gt;') || '</text>' ||
    '<rect x="80" y="1760" width="920" height="2" fill="url(#accent)"/>' ||
    '<text x="80" y="1820" ' || c_font || ' font-size="22" letter-spacing="5">' ||
      '<tspan font-weight="900" fill="' || c_red || '">GALAXY FINANCIAL</tspan>' ||
      '<tspan font-weight="600" fill="' || c_white || '" fill-opacity="0.8"> · EARNED IN THE FIELD</tspan></text>' ||
    '</svg>';
END;
$function$;

-- "APEX AGENT" name fallback in both callers.
DO $patch$
DECLARE fn text; d text; before text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['public.plaque_auto_generate_svg()', 'public.backfill_plaque_images()'] LOOP
    SELECT pg_get_functiondef(fn::regprocedure) INTO d;
    before := d;
    d := replace(d, '''APEX AGENT''', '''GALAXY AGENT''');
    IF d = before THEN RAISE EXCEPTION '%: APEX AGENT fallback not found; definition changed', fn; END IF;
    EXECUTE d;
  END LOOP;
END
$patch$;

-- The 75K award's badge was renamed to 75K GALAXY in the rebrand; its drawn label still said 75K APEX.
DO $label$
DECLARE d text; before text;
BEGIN
  SELECT pg_get_functiondef('public.plaque_label(text, text)'::regprocedure) INTO d;
  before := d;
  d := replace(d, $q$WHEN '75K APEX' THEN '75K APEX'$q$, $q$WHEN '75K APEX' THEN '75K GALAXY'$q$);
  IF d = before THEN RAISE EXCEPTION 'plaque_label: 75K APEX label not found; definition changed'; END IF;
  EXECUTE d;
END
$label$;

-- Back up, then redraw every plaque with the inputs its trigger used.
CREATE TABLE IF NOT EXISTS galaxy_operations.plaque_svg_backup_20261209 (
  id uuid PRIMARY KEY,
  image_svg_url text,
  backed_up_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON galaxy_operations.plaque_svg_backup_20261209 FROM PUBLIC, anon, authenticated;

INSERT INTO galaxy_operations.plaque_svg_backup_20261209 (id, image_svg_url)
SELECT id, image_svg_url FROM public.plaque_awards
ON CONFLICT (id) DO NOTHING;

UPDATE public.plaque_awards pa
   SET image_svg_url = 'data:image/svg+xml;utf8,' || public.svg_url_encode(public.build_plaque_svg(
         COALESCE(p.full_name, a.display_name, 'GALAXY AGENT'),
         COALESCE(pa.amount_at_time, pa.amount, 0)::numeric,
         pa.milestone_type, pa.color_hex,
         COALESCE(pa.custom_photo_url, p.avatar_url, ''),
         NULL))
  FROM public.agents a
  LEFT JOIN public.profiles p ON p.id = a.profile_id
 WHERE a.id = pa.agent_id
   AND (pa.image_svg_url IS NULL OR pa.image_svg_url LIKE 'data:image/svg+xml%');

-- Put back: UPDATE public.plaque_awards pa SET image_svg_url = b.image_svg_url
--   FROM galaxy_operations.plaque_svg_backup_20261209 b WHERE b.id = pa.id;
