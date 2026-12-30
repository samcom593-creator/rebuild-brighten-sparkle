-- Proof that Sam's gallery is owner only (migration 20261230103000_sam_gallery_files.sql).
-- run-gallery-owner-only.py puts the migration where the marker is, so this runs before the release as well as after.
-- One transaction that ends in ROLLBACK: the table, its registry row and one made-up file exist only inside it.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '45s';
--MIGRATION--
create temp table results(n serial, test text, outcome text, expected text);

-- What a login reads: a row count, or the SQLSTATE when the database refuses.
create or replace function pg_temp.reads(p_role text, p_uid uuid, p_session uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role, 'session_id', p_session)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := sqlstate; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

do $$
declare
  sam constant uuid := '71826bba-5577-4810-a226-1f6f2ad5288a';
  cnt constant text := 'select count(*)::text from public.sam_gallery_files where sha256 = repeat(''a'', 64)';
  put constant text := 'insert into public.sam_gallery_files (sha256, path, kind) values (repeat(''b'', 64), ''x'', ''video'') returning ''wrote''';
  live uuid; r record; checked int := 0; leaked int := 0;
begin
  insert into public.sam_gallery_files (sha256, path, kind, shot_at) values (repeat('a', 64), 'Reels/2026/synthetic.mp4', 'video', '2026-12-26 23:59:00');
  select id into live from auth.sessions where user_id = sam order by created_at desc limit 1;

  insert into results(test, outcome, expected) values
    ('Sam on a live session reads the row', pg_temp.reads('authenticated', sam, live, cnt), '1'),
    ('Sam''s id on a dead session reads 0 rows', pg_temp.reads('authenticated', sam, gen_random_uuid(), cnt), '0'),
    ('a signed-in stranger reads 0 rows', pg_temp.reads('authenticated', gen_random_uuid(), live, cnt), '0'),
    ('a visitor who is not signed in is refused', pg_temp.reads('anon', null, null, cnt), '42501'),
    ('Sam''s own browser cannot write', pg_temp.reads('authenticated', sam, live, put), '42501'),
    ('the shoot day is the camera''s own date', (select shoot_day::text from public.sam_gallery_files where sha256 = repeat('a', 64)), '2026-12-26');

  -- One real login of every role but Sam's, each borrowing its own session when it has one.
  for r in select distinct on (ur.role) ur.role::text as role, ur.user_id,
                  (select s.id from auth.sessions s where s.user_id = ur.user_id limit 1) as sid
             from public.user_roles ur where ur.user_id <> sam order by ur.role, ur.user_id loop
    insert into results(test, outcome, expected) values ('a signed-in ' || r.role || ' reads 0 rows', pg_temp.reads('authenticated', r.user_id, r.sid, cnt), '0');
  end loop;

  -- And every login with a role, not one of each.
  for r in select distinct ur.user_id, (select s.id from auth.sessions s where s.user_id = ur.user_id limit 1) as sid
             from public.user_roles ur where ur.user_id <> sam loop
    checked := checked + 1;
    if pg_temp.reads('authenticated', r.user_id, r.sid, cnt) is distinct from '0' then leaked := leaked + 1; end if;
  end loop;
  insert into results(test, outcome, expected) values
    ('logins checked one by one: ' || checked || '; logins that read a row', leaked::text, '0'),
    ('at least one non-owner login was checked', (checked > 0)::text, 'true'),
    ('the private-surface audit finds no way into the table',
     (select count(*)::text from public.fn_private_surface_audit() a where a.object ~ 'sam_gallery_files' or a.detail ~ 'sam_gallery_files'), '0');
end $$;

select test, outcome, expected, case when outcome is not distinct from expected then 'PASS' else 'FAIL' end as verdict from results order by n;
rollback;
