// Disposable PostgreSQL. Pass a local @electric-sql/pglite/dist/index.js if it is not installed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : "@electric-sql/pglite");
const db = new PGlite();
const migration = (name) => readFileSync(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8");
const rollout = migration("20261204015000_galaxy_orientation_gate.sql");
const id = (n) => "11111111-1000-4000-8000-" + String(n).padStart(12, "0");

async function value(sql, args = []) {
  const { rows } = await db.query(sql, args);
  return rows.length ? Object.values(rows[0])[0] : undefined;
}
async function signIn(n) {
  await db.exec("reset role");
  await db.query("select set_config('fixture.user', $1, false)", [id(n)]);
  await db.exec("set role authenticated");
}
async function owner(sql, args = []) {
  await db.exec("reset role");
  try { return await db.query(sql, args); } finally { await db.exec("set role authenticated"); }
}
const status = () => value("select public.galaxy_orientation_status()");
const admitted = () => value("select public.galaxy_workspace_admitted()");
const checkpoint = (film, pos) => value("select public.galaxy_orientation_checkpoint($1,$2)", [film, pos]);

// Advance the simulated server clock only as the database owner, never through a learner RPC.
async function elapsed(film, seconds) {
  await owner(`update galaxy_operations.orientation_progress
    set pace_at = pace_at - make_interval(secs => $2), last_seen_at = last_seen_at - make_interval(secs => $2)
    where user_id = auth.uid() and film = $1`, [film, seconds]);
}
async function watch(film, end) {
  let state = await status();
  assert.equal(state.film, film);
  await checkpoint(film, state.position);
  for (let i = state.position; i < end;) {
    const next = Math.min(i + 10, end);
    await elapsed(film, (next - i) / 2);
    state = await checkpoint(film, next);
    if (next < end) assert.equal(state.position, next);
    i = next;
  }
  return state;
}

function existingFunction(file, name) {
  const sql = migration(file);
  const start = sql.indexOf("create or replace function public." + name + "()");
  const end = sql.indexOf("$function$;", start);
  assert.ok(start !== -1 && end !== -1);
  return sql.slice(start, end + "$function$;".length);
}

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create role authenticator;
    create schema auth; create schema galaxy_operations;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('fixture.user',true),'')::uuid
    $$;
    create table public.agents(id uuid primary key, user_id uuid, canonical_agent_id uuid, display_name text,
      status text default 'active', is_deactivated boolean default false, is_inactive boolean default false,
      license_status text default 'licensed', contracted_at timestamptz, onboarding_completed_at timestamptz,
      production_unlocked_at timestamptz, first_deal_at timestamptz, has_production_access boolean default false);
    create table public.user_roles(user_id uuid,role text);
    create table public.deals(id uuid,agent_id uuid,posted_at timestamptz,source text,duplicate_of_deal_id uuid,status text);
    create table public.applications(id uuid, email text, first_name text, status text, license_progress text,
      license_status text, created_at timestamptz);
    create function public.fn_user_login_blocked(uuid) returns boolean language sql as $$select false$$;
    create function public.fn_user_is_suspended(uuid) returns boolean language sql as $$select false$$;
    create function public.fn_agent_is_suspended(uuid) returns boolean language sql as $$select false$$;
    create table public.workspace_private(message text);
    insert into public.workspace_private values ('workspace');
    grant select on public.workspace_private to authenticated;
    alter table public.workspace_private enable row level security;
    create policy member_read on public.workspace_private for select to authenticated using (true);
    create publication supabase_realtime for table public.workspace_private;
  `);
  await db.exec(existingFunction("20261125120000_personal_task_canonical_self.sql", "personal_task_identity"));
  await db.exec(existingFunction("20261127044000_training_canonical_access.sql", "training_canonical_self_id"));
  await db.exec(migration("20261203041600_team_workspace_admission.sql"));
  const oid = await value("select 'public.galaxy_workspace_admitted()'::regprocedure::oid");
  const policyOid = await value("select oid from pg_policy where polname = 'team_workspace_admission'");
  assert.ok(policyOid);
  for (let n = 1; n <= 8; n++) await db.query("insert into auth.users(id) values($1)", [id(n)]);
  await db.query("insert into public.agents(id,user_id,has_production_access) values($1,$1,true),($2,$2,false)", [id(1),id(2)]);
  await db.exec(rollout);

  await signIn(1); // Producing at rollout, later losing the production qualification still revokes access.
  assert.equal(await admitted(), true);
  assert.equal((await status()).track, null);
  await owner("update agents set has_production_access=false where user_id=$1", [id(1)]);
  assert.equal(await admitted(), false);

  await signIn(2); // Existing but still onboarding at rollout.
  assert.deepEqual(await status(), {track:"licensed", film:"licensed-handoff", position:0});
  await owner("update agents set contracted_at=now() where user_id=$1", [id(2)]);
  await owner("insert into agents(id,user_id,license_status) values($1,$1,'unlicensed')", [id(3)]);
  await db.exec("reset role");
  await db.exec(rollout); // A retry must never expand the original exemption cohort.
  assert.equal(await value("select 'public.galaxy_workspace_admitted()'::regprocedure::oid"), oid);
  assert.equal(await value("select oid from pg_policy where polname = 'team_workspace_admission'"), policyOid);

  await signIn(2);
  assert.equal(await admitted(), false);
  assert.equal(await value("select count(*)::int from public.workspace_private"), 0);
  for (const route of ["galaxy_workspace_admitted","my_workspace_application","has_licensing_proof","get_application_status","galaxy_orientation_status","galaxy_orientation_checkpoint"]) {
    await db.query("select set_config('request.path',$1,false)", ["/rpc/" + route]);
    await db.exec("select public.galaxy_require_workspace()");
  }
  await db.query("select set_config('request.path','/deals',false)");
  await assert.rejects(() => db.exec("select public.galaxy_require_workspace()"), /pending/i);
  await assert.rejects(() => db.exec("select * from galaxy_operations.orientation_progress"), /permission denied/);
  assert.equal((await checkpoint("field-guide",139)).film,"licensed-handoff"); // Ordered.
  assert.equal((await checkpoint("licensed-handoff",56)).position, 0); // End without playback.
  await checkpoint("licensed-handoff",0);
  await elapsed("licensed-handoff",3);
  assert.equal((await checkpoint("licensed-handoff",5)).position,5);
  assert.equal((await checkpoint("licensed-handoff",56)).position,5);
  await Promise.all([checkpoint("licensed-handoff",5),checkpoint("licensed-handoff",2)]);
  assert.equal((await status()).position,5);
  await signIn(3);
  assert.equal((await status()).film,"licensing-roadmap");
  await signIn(2);
  assert.equal((await status()).position,5); // A different login and a reload leave this receipt intact.
  await elapsed("licensed-handoff",70);
  assert.equal((await checkpoint("licensed-handoff",56)).position,5);
  assert.equal((await watch("licensed-handoff",56)).film,"field-guide");
  assert.equal((await checkpoint("licensed-handoff",56)).film,"field-guide");
  assert.equal(await admitted(),false);
  assert.equal((await watch("field-guide",139)).film,null);
  assert.equal(await admitted(),true);
  assert.equal(await value("select count(*)::int from public.workspace_private"),1);
  await db.exec("select public.galaxy_require_workspace()");

  await signIn(3);
  assert.equal((await watch("licensing-roadmap",115)).film,"new-agent-welcome");
  assert.equal((await watch("new-agent-welcome",29)).film,null);
  assert.equal(await admitted(),false); // Watching alone never substitutes for the hiring/contracting milestone.
  await owner("update agents set onboarding_completed_at=now() where user_id=$1",[id(3)]);
  assert.equal(await admitted(),true);
  await owner("update agents set license_status='licensed' where user_id=$1",[id(3)]);
  assert.equal(await admitted(),false);
  assert.equal((await status()).film,"licensed-handoff");

  await signIn(4); // Login with no agent record.
  assert.equal((await checkpoint("field-guide",139)).track,null);
  assert.equal(await admitted(),false);
  await owner("insert into user_roles values ($1,'manager')",[id(5)]);
  await signIn(5);
  assert.equal(await admitted(),true);
  assert.equal((await status()).track,null);

  await owner("insert into agents(id,user_id,has_production_access,is_deactivated) values($1,$1,true,true)",[id(6)]);
  await signIn(6);
  assert.equal((await status()).track,null);
  assert.equal(await admitted(),false);
  await owner("insert into agents(id,user_id,has_production_access) values($1,$1,true),($2,$1,true)",[id(7),id(8)]);
  await signIn(7);
  assert.equal((await status()).track,null);
  assert.equal(await admitted(),false);
  await db.exec("reset role; set role anon");
  await assert.rejects(() => status(), /permission denied/);
  await assert.rejects(() => checkpoint("field-guide",139), /permission denied/);
  console.log("Verified staged admission, both tracks, canonical identity, saved progress, elapsed playback, retries, role isolation, PostgREST allowlist and realtime RLS.");
} finally { await db.close(); }
