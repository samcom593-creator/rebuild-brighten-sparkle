-- The deal book behind Home (v_production_canonical) matches Ethos clients by first name + last initial, up to four
-- times per read. The per-call search_path setting on this small helper made each call five times slower than it needs to be.
-- Same answers, no table reads, every call named in full, so the setting is not needed.
-- Production, rolled back, 2026-12-30: 3,371 names gave the same key; all 1,838 book rows matched; view 187 ms to 145 ms.
create or replace function public.fn_book_client_key(p_name text) returns text
language plpgsql immutable parallel safe
as $function$
declare
  n text := pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  f text := pg_catalog.split_part(n, ' ', 1);
  i text := pg_catalog.left(pg_catalog.btrim(pg_catalog.substr(n, pg_catalog.length(f) + 2)), 1);
begin
  if f <> '' and i <> '' then
    return pg_catalog.lower(f) || ':' || pg_catalog.lower(i);
  end if;
  return null;
end
$function$;
