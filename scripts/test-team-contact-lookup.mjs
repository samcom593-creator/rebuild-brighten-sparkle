// Exercise application matching and roster visibility in disposable PostgreSQL.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const migration = name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const uuid = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
try {
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid, email text, phone text, raw_user_meta_data jsonb);
    create table profiles(id uuid, user_id uuid, full_name text, email text, phone text);
    create table agents(id uuid, user_id uuid, profile_id uuid, source_application_id uuid, display_name text,
                        is_inactive boolean default false, is_deactivated boolean default false);
    create table applications(id uuid, first_name text, last_name text, email text, phone text, updated_at timestamptz);
    create function crm_can_read_roster() returns boolean language sql as $$select true$$;
    create function crm_can_read_agent_scope(uuid) returns boolean language sql as $$select $1 <> '${uuid(8)}'::uuid$$;
    create function fn_agent_is_roster_excluded(uuid) returns boolean language sql as $$select $1 = '${uuid(7)}'::uuid$$;
    insert into agents(id, user_id, source_application_id, display_name) values
      ('${uuid(1)}','${uuid(1)}','${uuid(15)}','Complete'),
      ('${uuid(2)}',null,null,'Unique   Name'),
      ('${uuid(3)}',null,null,'Shared Name'),
      ('${uuid(4)}','${uuid(4)}','${uuid(15)}','Source'),
      ('${uuid(5)}','${uuid(5)}',null,'Email fallback'),
      ('${uuid(6)}','${uuid(6)}',null,'Auth contact'),
      ('${uuid(7)}',null,null,'Excluded'), ('${uuid(8)}',null,null,'Out of scope'),
      ('${uuid(9)}',null,null,'Inactive'), ('${uuid(10)}',null,null,'Deactivated');
    update agents set is_inactive=true where id='${uuid(9)}';
    update agents set is_deactivated=true where id='${uuid(10)}';
    insert into profiles(user_id,full_name,email,phone) values ('${uuid(1)}','Profile Wins','profile@example.invalid','111');
    insert into auth.users values ('${uuid(4)}','match@example.invalid',null,'{}'),
      ('${uuid(5)}','MATCH@example.invalid',null,'{}'), ('${uuid(6)}',null,null,'{"phone":"666"}');
    insert into applications values
      ('${uuid(11)}','unique','name','unique@example.invalid','222','2026-01-01'),
      ('${uuid(12)}','Shared','Name','shared1@example.invalid','331','2026-01-01'),
      ('${uuid(13)}',' shared','NAME',null,'332','2026-01-02'),
      ('${uuid(14)}','Email','Match',' match@example.invalid ','555','2026-01-01'),
      ('${uuid(15)}','Direct','Source','source@example.invalid','444','2026-01-01'),
      ('${uuid(16)}','Other','Match','match@example.invalid',null,'2026-02-01');
  `);
  const read = async () => (await db.query("select * from crm_agent_contacts() order by agent_id")).rows;
  await db.exec(await migration("20260825225500_team_contact_unique_name_fallback.sql"));
  const before = await read();
  await db.exec(await migration("20261204060000_speed_up_team_contact_lookup.sql"));
  const after = await read();
  assert.deepEqual(after, before);
  assert.deepEqual(after.map(r => [r.agent_id, r.full_name, r.phone]), [
    [uuid(1), "Profile Wins", "111"], [uuid(2), "unique name", "222"], [uuid(3), "Shared Name", null],
    [uuid(4), "Direct Source", "444"], [uuid(5), "Email Match", "555"], [uuid(6), "Auth contact", "666"],
  ]);
  assert.equal(after[2].email, null);
  assert.equal(after[3].email, "match@example.invalid");
  const access = await db.query("select has_function_privilege('anon','crm_agent_contacts()','execute') as anon, has_function_privilege('authenticated','crm_agent_contacts()','execute') as signed_in");
  assert.deepEqual(access.rows, [{ anon: false, signed_in: true }]);
  console.log("Team contact results, ambiguity, priority, visibility and grants passed.");
} finally {
  await db.close();
}
