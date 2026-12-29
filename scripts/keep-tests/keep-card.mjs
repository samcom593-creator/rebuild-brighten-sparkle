// MP-316 The Keep, part 1: runs the card migration against stand-in tables and checks what it promises.
// Off by default; self only; a veteran, an unadmitted hire and a hire past the Keep window get no card;
// the right steps in the right order for WI, AZ, IL and a state with no row; one next step for a licensed
// hire; their person is never an owner login and signed in within 7 days; the state pick never overwrites
// an application; and nothing is sent.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
// KEEP_CARD_SQL points the test at a deliberately broken copy, to prove each check can fail.
const migration = await readFile(process.env.KEEP_CARD_SQL || new URL("../../supabase/migrations/20261228190000_keep_card.sql", import.meta.url), "utf8");
const id = n => "70316000-0000-4000-9000-" + String(n).padStart(12, "0");
const SAM = "71826bba-5577-4810-a226-1f6f2ad5288a";
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const as = async user => db.query("select set_config('fixture.user', $1, false)", [user ?? ""]);
const card = async user => { await as(user); return (await one("select public.keep_card() c")).c; };
const refuses = async (sql, params, code) => assert.rejects(db.query(sql, params), e => e.code === code, `${sql} should refuse with ${code}`);

await db.exec(`
  create role authenticated; create role anon; create role service_role;
  create schema auth; create schema galaxy_operations;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.user', true), '')::uuid$$;
  create table auth.sessions(id uuid primary key default gen_random_uuid(), user_id uuid, created_at timestamptz, updated_at timestamptz, refreshed_at timestamp);
  create table public.system_settings(key text primary key, value text);
  create table public.profiles(id uuid primary key default gen_random_uuid(), user_id uuid, full_name text);
  create table public.agents(id uuid primary key, user_id uuid, created_at timestamptz not null default now(), display_name text,
    license_status text default 'unlicensed', license_progress text, licensed_at timestamptz, metadata jsonb default '{}',
    source_application_id uuid, recruiter_agent_id uuid, manager_id uuid, keep boolean default true);
  create table public.applications(id uuid primary key, state text, license_progress text, test_scheduled_date date,
    course_started_at timestamptz, course_purchased_at timestamptz, exam_passed_at timestamptz,
    fingerprints_submitted_at timestamptz, fingerprint_done boolean);
  create table public.licensing_state_requirements(state text primary key, is_active boolean not null default true,
    course_required boolean, fingerprint_required boolean, course_url text, exam_schedule_url text, fingerprint_url text, license_apply_url text);
  create table public.getting_started_progress(agent_id uuid, watched_welcome_video timestamptz);
  create table public.dialer_agent_logins(user_id uuid primary key, dialer_user text, active boolean);
  create table public.dialer_call_log(id serial, dialer_user text, created_at timestamptz default now());
  create table public.contracting_intakes(id serial, agent_id uuid, created_at timestamptz default now());
  create table public.support_requests(id uuid primary key default gen_random_uuid(), created_by uuid not null, subject text not null,
    status text not null default 'open', resolution_note text, created_at timestamptz not null default now(), resolved_at timestamptz);
  create table public.notifications(id serial, user_id uuid);
  create view galaxy_operations.v_keep_hires as select a.id as agent_id, a.user_id from public.agents a where a.keep;
  create table public.fixture_member(user_id uuid primary key);
  create function galaxy_operations.workspace_membership(p_user uuid) returns text language sql stable as
    $$select 'agent' from public.fixture_member m where m.user_id = p_user$$;
  create table public.fixture_road(agent_id uuid primary key, slack boolean default false, contracting boolean default false, first_deal boolean default false);
  create function public.apex_agent_onboarding_roadmap(p_agent_id uuid) returns jsonb language sql stable as
    $$select jsonb_build_object('steps', jsonb_build_array(
        jsonb_build_object('key', 'slack', 'status', case when r.slack then 'complete' else 'available' end),
        jsonb_build_object('key', 'contracting', 'status', case when r.contracting then 'complete' else 'current' end),
        jsonb_build_object('key', 'first_deal', 'status', case when r.first_deal then 'complete' else 'locked' end)))
      from public.fixture_road r where r.agent_id = p_agent_id$$;
  create table public.fixture_lessons(user_id uuid primary key, passed int);
  create function galaxy_operations.free_sales_passed_count(p_user uuid) returns integer language sql stable as
    $$select coalesce((select passed from public.fixture_lessons where user_id = p_user), 0)$$;
  create function galaxy_operations.free_sales_course_completed(p_user uuid) returns boolean language sql stable as
    $$select coalesce((select passed >= 6 from public.fixture_lessons where user_id = p_user), false)$$;
  insert into public.system_settings values ('slack_community_invite_url', 'https://join.slack.com/t/x/shared_invite/abc'),
    ('training_course_url', 'https://partners.example.com/course'), ('team_huddle', '{"days":[1],"time":"10:00","time_zone":"America/Chicago","place":"Slack"}');
  insert into public.licensing_state_requirements(state, course_required, fingerprint_required, course_url, exam_schedule_url, fingerprint_url, license_apply_url) values
    ('WI', true, true, 'https://course.example.com/wi', 'https://exam.example.com/wi', 'https://fp.example.com/wi', 'https://apply.example.com/wi'),
    ('AZ', false, true, null, 'https://exam.example.com/az', 'https://fp.example.com/az', 'https://apply.example.com/az'),
    ('IL', true, false, null, 'https://exam.example.com/il', null, 'https://apply.example.com/il');
`);
await db.exec(migration);

// ids: 1 unlicensed hire with an application, 2 licensed hire, 3 veteran, 4 unadmitted hire, 5 hire with no application,
// 10 recruiter, 11 manager, 12 the owner as recruiter.
const hire = async (n, extra = {}) => {
  const row = { id: id(n), user_id: id(100 + n), display_name: `Hire${n} Test`, ...extra };
  const keys = Object.keys(row);
  await db.query(`insert into public.agents(${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`, keys.map(k => row[k]));
  await db.query("insert into public.fixture_road(agent_id) values ($1)", [row.id]);
  return row.user_id;
};
await db.query("insert into public.applications(id) values ($1), ($2)", [id(901), id(902)]);
const U1 = await hire(1, { source_application_id: id(901), recruiter_agent_id: id(12), manager_id: id(11) });
const U2 = await hire(2, { license_status: "licensed" });
const U3 = await hire(3, { keep: false });
const U4 = await hire(4);
const U5 = await hire(5);
await hire(10); await hire(11);
await db.query("insert into public.agents(id, user_id, created_at, display_name) values ($1, $2, now(), 'Sam James')", [id(12), SAM]);
await db.query("insert into public.fixture_member select user_id from public.agents where id <> $1", [id(4)]);
const notices = async () => Number((await one("select count(*) n from public.notifications")).n);

// 1. Off by default: no card, and the writer refuses.
assert.equal((await one("select value from public.system_settings where key = 'keep_card_enabled'")).value, "false");
assert.deepEqual(await card(U1), { show: false, reason: "off" });
await refuses("select public.keep_pick_state('WI')", [], "42501");
await db.query("update public.system_settings set value = 'true' where key = 'keep_card_enabled'");

// 2. Signed out: refused. anon cannot execute either function.
await as(null);
await refuses("select public.keep_card()", [], "42501");
assert.equal((await one("select has_function_privilege('anon', 'public.keep_card()', 'execute') p")).p, false);
assert.equal((await one("select has_function_privilege('anon', 'public.keep_pick_state(text)', 'execute') p")).p, false);
assert.equal((await one("select has_function_privilege('authenticated', 'public.keep_card()', 'execute') p")).p, true);

// 3. A veteran and an unadmitted hire get no card.
assert.equal((await card(U3)).reason, "not_keep_hire");
assert.equal((await card(U4)).reason, "not_admitted");

// 4. Unlicensed: Slack first, then the state, then that state's steps.
let c = await card(U1);
assert.equal(c.show, true); assert.equal(c.mode, "card"); assert.equal(c.first_name, "Hire1");
assert.equal(c.next.key, "slack"); assert.equal(c.next.url, "https://join.slack.com/t/x/shared_invite/abc");
assert.equal(c.huddle.includes("America/Chicago"), true);
await db.query("update public.fixture_road set slack = true where agent_id = $1", [id(1)]);
c = await card(U1);
assert.equal(c.next.kind, "pick_state");
await refuses("select public.keep_pick_state('ZZ')", [], "22023");
assert.deepEqual((await one("select public.keep_pick_state(' wi ') r")).r, { ok: true, state: "WI", saved_on: "application" });
assert.equal((await one("select state from public.applications where id = $1", [id(901)])).state, "WI");
c = await card(U1);
assert.deepEqual(c.steps.map(s => s.key), ["slack", "state", "course", "exam", "fingerprints", "application", "license"]);
assert.equal(c.next.key, "course"); assert.equal(c.next.url, "https://course.example.com/wi"); assert.equal(c.next.line, "Start your pre-licensing course.");
// A second pick never overwrites the application; it lands on the agent row and the application still wins.
assert.equal((await one("select public.keep_pick_state('AZ') r")).r.saved_on, "agent");
assert.equal((await card(U1)).state, "WI");

// 5. WI: fingerprints done leaves the card on the application.
await db.query("update public.applications set license_progress = 'fingerprints_done' where id = $1", [id(901)]);
c = await card(U1);
assert.equal(c.next.key, "application"); assert.equal(c.next.url, "https://apply.example.com/wi");
await db.query("update public.applications set license_progress = 'waiting_on_license' where id = $1", [id(901)]);
c = await card(U1);
assert.equal(c.next.kind, "wait"); assert.match(c.next.line, /Nothing you need to do\.$/); assert.ok(c.today.line.startsWith("Today:"));

// 6. AZ: the application comes before fingerprints, and an optional course never holds the line.
await db.query("update public.applications set state = 'AZ', license_progress = 'unlicensed' where id = $1", [id(901)]);
c = await card(U1);
assert.deepEqual(c.steps.map(s => s.key), ["slack", "state", "course", "exam", "application", "fingerprints", "license"]);
assert.equal(c.steps.find(s => s.key === "course").optional, true);
assert.equal(c.next.key, "exam");
await db.query("update public.applications set license_progress = 'waiting_fingerprints' where id = $1", [id(901)]);
assert.equal((await card(U1)).next.key, "fingerprints");

// 7. IL: no fingerprint step; a failed exam returns to booking; a booked exam shows its date.
await db.query("update public.applications set state = 'IL', license_progress = 'failed_test' where id = $1", [id(901)]);
c = await card(U1);
assert.deepEqual(c.steps.map(s => s.key), ["slack", "state", "course", "exam", "application", "license"]);
assert.equal(c.next.line, "Book your exam again.");
await db.query("update public.applications set license_progress = 'test_scheduled', test_scheduled_date = '2027-01-09' where id = $1", [id(901)]);
assert.equal((await card(U1)).next.line, "Your exam is booked for Jan 9.");

// 8. A state with no row: the course, then a request for that state's steps.
await db.query("update public.applications set state = 'OH', license_progress = 'finished_course' where id = $1", [id(901)]);
c = await card(U1);
assert.equal(c.state_has_steps, false); assert.equal(c.next.kind, "help");
assert.equal(c.next.help_subject, "Send me the licensing steps for OH"); assert.equal(c.next.help_category, "licensing_training");

// 9. A hire with no application picks a state and it is kept on their own row.
await db.query("update public.fixture_road set slack = true where agent_id = $1", [id(5)]);
assert.equal((await card(U5)).next.kind, "pick_state");
assert.equal((await one("select public.keep_pick_state('IL') r")).r.saved_on, "agent");
c = await card(U5);
assert.equal(c.state, "IL"); assert.equal(c.next.key, "course"); assert.equal(c.next.url, "https://partners.example.com/course");
await db.query("update public.agents set license_progress = 'passed_test' where id = $1", [id(5)]);
assert.equal((await card(U5)).next.key, "application");

// 10. Their person: never an owner login, and only someone who signed in within 7 days.
assert.equal((await card(U1)).person, null);
await db.query("insert into auth.sessions(user_id, created_at) values ($1, now() - interval '1 hour'), ($2, now() - interval '9 days')", [SAM, id(111)]);
assert.equal((await card(U1)).person, null);
await db.query("insert into auth.sessions(user_id, created_at, refreshed_at) values ($1, now() - interval '20 days', (now() - interval '2 days')::timestamp)", [id(111)]);
assert.deepEqual((await card(U1)).person, { first_name: "Hire11" });

// 11. Licensed: one next step at a time, in order.
c = await card(U2);
assert.deepEqual(c.steps.map(s => s.key), ["slack", "video", "contracting", "lessons", "dialer", "first_deal"]);
assert.equal(c.next.key, "slack");
await db.query("update public.fixture_road set slack = true where agent_id = $1", [id(2)]);
assert.equal((await card(U2)).next.url, "/welcome");
await db.query("insert into public.getting_started_progress values ($1, now())", [id(2)]);
assert.equal((await card(U2)).next.url, "/dashboard/contracting-profile");
await db.query("insert into public.contracting_intakes(agent_id) values ($1)", [id(2)]);
await db.query("insert into public.fixture_lessons values ($1, 4)", [U2]);
assert.equal((await card(U2)).next.line, "Finish the six sales lessons. 4 of 6 done.");
await db.query("update public.fixture_lessons set passed = 6 where user_id = $1", [U2]);
c = await card(U2);
assert.equal(c.next.key, "dialer"); assert.match(c.next.line, /Only Sam switches a seat on/); assert.equal(c.next.no_computer, undefined);
await db.query("insert into public.dialer_agent_logins values ($1, 'seat2', true)", [U2]);
c = await card(U2);
assert.equal(c.next.no_computer, true);
await db.query("insert into public.dialer_call_log(dialer_user) values ('seat2')");
assert.equal((await card(U2)).next.key, "first_deal");

// 12. The request and its answer.
assert.equal((await card(U2)).request, null);
await db.query("insert into public.support_requests(id, created_by, subject) values ($1, $2, 'Stuck on: dialer')", [id(801), U2]);
c = await card(U2);
assert.equal(c.request.open, true); assert.equal(c.request.subject, "Stuck on: dialer");
await db.query("update public.support_requests set status = 'resolved', resolved_at = now(), resolution_note = 'Your dialer seat is on.' where id = $1", [id(801)]);
c = await card(U2);
assert.equal(c.request.open, false); assert.equal(c.request.answer, "Your dialer seat is on.");

// 13. The Keep window. Licensed at hire: day 60 is the last day. A first deal after day 30 turns the card into one line.
await db.query("update public.agents set created_at = now() - interval '40 days' where id = $1", [id(2)]);
await db.query("update public.fixture_road set first_deal = true where agent_id = $1", [id(2)]);
c = await card(U2);
assert.equal(c.mode, "line"); assert.equal(c.next, null);
await db.query("update public.agents set created_at = now() - interval '62 days' where id = $1", [id(2)]);
assert.equal((await card(U2)).reason, "past_window");
// Unlicensed at hire, licensed on day 50: the window runs to day 80.
await db.query("update public.agents set licensed_at = created_at + interval '50 days' where id = $1", [id(2)]);
assert.equal((await card(U2)).show, true);
await db.query("update public.agents set created_at = now() - interval '82 days', licensed_at = now() - interval '32 days' where id = $1", [id(2)]);
assert.equal((await card(U2)).reason, "past_window");
// Still unlicensed: day 100 has a card, day 151 does not.
await db.query("update public.agents set created_at = now() - interval '100 days' where id = $1", [id(1)]);
assert.equal((await card(U1)).show, true);
await db.query("update public.agents set created_at = now() - interval '152 days' where id = $1", [id(1)]);
assert.equal((await card(U1)).reason, "past_window");

// 14. Nothing was sent by any of it.
assert.equal(await notices(), 0);

console.log("✓ keep card: off by default, self only, right steps per state, one next step, person rule, state pick, Keep window, nothing sent");
