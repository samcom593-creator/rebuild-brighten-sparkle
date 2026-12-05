import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = new PGlite();
const old = readFileSync(new URL("../supabase/migrations/20261128160110_operational_list_pages.sql", import.meta.url), "utf8").split("create or replace function public.email_delivery_log_page")[0];
const migration = readFileSync(new URL("../supabase/migrations/20261204150000_recruiting_pipeline_license_filter.sql", import.meta.url), "utf8");
try {
  await db.exec(`
    create role anon; create role authenticated;
    create function public.api_is_staff() returns boolean language sql stable as
      $$ select current_setting('fixture.staff', true) = 'yes' $$;
    create table public.people (
      id text, person_key text, person_type text, name text, phone text, email text, instagram text,
      lead_source text, stage text, monday_status text, expected_start text, last_contact text,
      next_follow_up text, next_action_display text, notes text, license_status text, raw_status text,
      intent_level text, pipeline_stage_override text, agent_onboarding_stage text,
      can_manage_onboarding boolean, can_hire boolean, can_edit boolean, owner_id text
    );
    alter table public.people enable row level security;
    create policy scoped_people on public.people for select to authenticated using (owner_id = current_setting('fixture.owner', true));
    create view public.v_recruiting_pipeline with (security_invoker=true) as select * from public.people;
    grant select on public.people, public.v_recruiting_pipeline to authenticated;
    insert into public.people(id,person_key,person_type,name,phone,stage,license_status,owner_id)
      select i::text, 'applicant:' || lpad(i::text,3,'0'), 'applicant', 'Sample ' || i,
        '+16025550101','New Lead',case when i % 2 = 0 then 'unlicensed' else 'licensed' end,'one'
      from generate_series(1,121) i;
    insert into public.people(id,person_key,person_type,name,stage,license_status,owner_id)
      values ('other','applicant:other','applicant','Other scope','New Lead','licensed','two'),
        ('pending','applicant:pending','applicant','Pending','New Lead','pending','one'),
        ('unknown','applicant:unknown','applicant','Unknown','New Lead',null,'one');
  `);
  await db.exec(old);
  await db.exec(migration);
  await db.exec(migration); // Repeat-safe migration.
  await db.exec("set role authenticated; set fixture.staff='yes'; set fixture.owner='one'");
  const page = async (license, index = 0, search = "") => (await db.query(
    "select public.recruiting_pipeline_page($1,'','','','open','',$2,$3) as result", [search, index, license])).rows[0].result;
  const legacy = (await db.query("select public.recruiting_pipeline_page('','','','','open','',0) as result")).rows[0].result;
  assert.equal(legacy.total, 123);
  assert.equal(legacy.rows.length, 50);
  for (const [license, total] of [["licensed",61],["unlicensed",60],["pending",1]]) {
    const first = await page(license);
    const second = await page(license, 1);
    assert.equal(first.total, total);
    assert(first.rows.every(row => row.license_status === license));
    assert.equal(first.counts.total, 123); // Existing global scoreboard semantics.
    if (total > 50) {
      assert.equal(second.rows.length, total - 50);
      assert.equal(new Set([...first.rows, ...second.rows].map(row => row.id)).size, total);
      assert.equal((await page(license, 99)).offset, 50);
    }
  }
  assert.equal((await page("licensed", 0, "Sample 121")).total, 1);
  assert.equal((await page("unlicensed", 0, "Sample 121")).total, 0);
  await assert.rejects(page("unknown"), /Invalid license filter/);
  await db.exec("set fixture.owner='two'");
  assert.deepEqual((await page("licensed")).rows.map(row => row.id), ["other"]);
  await db.exec("set fixture.staff='no'");
  await assert.rejects(page("licensed"), /staff access required/);
  await db.exec("set role anon");
  await assert.rejects(page("licensed"), /permission denied/);
  console.log("PASS: license filtering before pagination, search, counts, old callers, repeat application, staff and row visibility, anonymous denial.");
} finally { await db.close(); }
