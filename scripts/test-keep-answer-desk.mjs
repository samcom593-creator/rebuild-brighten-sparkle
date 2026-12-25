// MP-316 The Keep, night 0: runs the whole migration against stand-in tables and checks what it promises.
// Scoreboard: the shared hire filter, presence, kept at day N with only old-enough hires counted, the help
// columns, the owner-only gate and a once-a-day snapshot. Answer desk: one in-app acknowledgment with a
// weekday answer time, a failed acknowledgment never blocks filing, the seat rule resolves only seats that
// are really on and never touches a seat, a second run changes nothing, and the switch turns it all off.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const migration = await readFile(new URL("../supabase/migrations/20261225081500_keep_scoreboard_and_answer_desk.sql", import.meta.url), "utf8");
const id = n => "70316000-0000-4000-9000-" + String(n).padStart(12, "0");
const SAM = "71826bba-5577-4810-a226-1f6f2ad5288a";
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const all = async (sql, params) => (await db.query(sql, params)).rows;
const as = async user => db.query("select set_config('fixture.user', $1, false)", [user ?? ""]);

await db.exec(`
  create role authenticated; create role anon; create role service_role;
  create schema auth; create schema galaxy_operations; create schema cron;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.user', true), '')::uuid$$;
  create table auth.users(id uuid primary key, last_sign_in_at timestamptz);
  create table auth.sessions(id uuid primary key default gen_random_uuid(), user_id uuid, created_at timestamptz,
    updated_at timestamptz, refreshed_at timestamp);
  create function public.is_sam() returns boolean language sql stable as $$select auth.uid() = '${SAM}'::uuid$$;
  create function public.is_placeholder_agent(p_agent_code text, p_user_id uuid) returns boolean language sql immutable as
    $$select coalesce(p_agent_code, '') like 'GHOST%' and p_user_id is null$$;
  create table public.agents(id uuid primary key, user_id uuid, created_at timestamptz, canonical_agent_id uuid,
    metadata jsonb default '{}', origin text, agent_code text, license_status text default 'licensed',
    slack_joined_at timestamptz, first_deal_at timestamptz, status text default 'active', is_deactivated boolean,
    is_inactive boolean, display_name text);
  create table public.dialer_agent_logins(user_id uuid primary key, dialer_user text, active boolean, owner_switch boolean,
    off_reason text, campaigns text[]);
  create table public.dialer_call_log(id serial, dialer_user text, created_at timestamptz);
  create table public.deals(id serial, agent_id uuid, posted_at timestamptz, duplicate_of_deal_id uuid);
  create table public.hub_course_progress(user_id uuid, completed_at timestamptz);
  create table public.onboarding_progress(agent_id uuid, completed_at timestamptz);
  create table public.support_requests(id uuid primary key default gen_random_uuid(), created_by uuid not null,
    category text not null, subject text not null, details text not null default 'details here',
    status text not null default 'open' check (status in ('open','in_progress','waiting_on_requester','resolved','closed')),
    assigned_to uuid, resolution_note text, created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(), resolved_at timestamptz);
  create table public.notifications(id uuid primary key default gen_random_uuid(), user_id uuid, title text not null, body text,
    type text, priority text, link text, metadata jsonb, created_at timestamptz default now());
  create table public.system_settings(key text primary key, value text, updated_at timestamptz);
  create table cron.job(jobname text primary key, schedule text, command text);
  create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as
    $$insert into cron.job values (p_name, p_schedule, p_command) on conflict (jobname) do update set schedule = excluded.schedule returning 1::bigint$$;
  create table public.fixture_seat_eval(user_id uuid primary key, active boolean, block text);
  create function galaxy_operations.dialer_seat_eval() returns table(user_id uuid, active boolean, block text) language sql stable as
    $$select user_id, active, block from public.fixture_seat_eval$$;
  create table public.fixture_review(user_id uuid primary key);
  create function galaxy_operations.lead_under_review(uuid) returns boolean language sql stable as
    $$select exists(select from public.fixture_review r where r.user_id = $1)$$;
  create function public.fn_user_login_blocked(uuid) returns boolean language sql stable as $$select false$$;
  create function public.fn_user_is_suspended(uuid) returns boolean language sql stable as $$select false$$;
  create function public.fn_agent_is_suspended(uuid) returns boolean language sql stable as $$select false$$;
  -- One requester whose notification insert fails, to prove filing never depends on it.
  create function public.fixture_refuse_notice() returns trigger language plpgsql as
    $$begin if new.user_id = '${id(99)}'::uuid then raise exception 'notice refused'; end if; return new; end$$;
  create trigger fixture_refuse_notice before insert on public.notifications for each row execute function public.fixture_refuse_notice();
`);

// Hires. Ages are relative to now so the kept windows are deterministic.
const hire = (n, daysAgo, extra = {}) => ({ n, daysAgo, ...extra });
const hires = [
  hire(1, 40, { seenDaysAgo: 2 }),               // kept at 7, 14 and 30; present this week
  hire(2, 40, { seenDaysAgo: 35 }),              // seen only in week one: not kept at 7
  hire(3, 20, { dialDaysAgo: 3, seat: true }),   // kept by dialing alone; called this week; seat on
  hire(4, 10, { dealDaysAgo: 1, firstDeal: true, slack: true }), // kept at 7 by a deal; too young for 14
  hire(5, 3, {}),                                // too young for every kept window, never seen
  hire(6, 20, { trainingDaysAgo: 8 }),           // kept at 7 by training; not at 14
  hire(7, 20, { signInDaysAgo: 10 }),            // a sign-in counts as presence: kept at 7, not at 14
  hire(8, 20, { agentCode: "GHOST_REAL", seenDaysAgo: 1 }), // GHOST code WITH a login is a real person
];
for (const h of hires) {
  const agent = id(h.n), user = id(100 + h.n);
  await db.query(`insert into public.agents(id, user_id, created_at, agent_code, slack_joined_at, first_deal_at, display_name)
    values ($1, $2, now() - make_interval(days => $3), $4, $5, $6, $7)`,
    [agent, user, h.daysAgo, h.agentCode ?? null, h.slack ? new Date() : null, h.firstDeal ? new Date() : null, "Hire " + h.n]);
  await db.query("insert into auth.users(id, last_sign_in_at) values ($1, now() - make_interval(days => $2))", [user, h.signInDaysAgo ?? null]);
  if (h.seenDaysAgo != null) await db.query(`insert into auth.sessions(user_id, created_at, updated_at, refreshed_at)
    values ($1, now() - make_interval(days => $2), now() - make_interval(days => $2), (now() - make_interval(days => $2)) at time zone 'UTC')`, [user, h.seenDaysAgo]);
  if (h.dialDaysAgo != null || h.seat) await db.query("insert into public.dialer_agent_logins values ($1, $2, $3, true, null, '{C1}')", [user, "d" + h.n, !!h.seat]);
  if (h.dialDaysAgo != null) await db.query("insert into public.dialer_call_log(dialer_user, created_at) values ($1, now() - make_interval(days => $2))", ["d" + h.n, h.dialDaysAgo]);
  if (h.dealDaysAgo != null) await db.query("insert into public.deals(agent_id, posted_at) values ($1, now() - make_interval(days => $2))", [agent, h.dealDaysAgo]);
  if (h.trainingDaysAgo != null) await db.query("insert into public.hub_course_progress values ($1, now() - make_interval(days => $2))", [user, h.trainingDaysAgo]);
}
// Rows that are not hires.
await db.exec(`
  insert into public.agents(id, user_id, created_at, metadata) values ('${id(20)}', '${id(120)}', now() - interval '5 days', '{"source":"ethos_hierarchy"}');
  insert into public.agents(id, user_id, created_at, canonical_agent_id) values ('${id(21)}', '${id(121)}', now() - interval '5 days', '${id(1)}');
  insert into public.agents(id, user_id, created_at, origin) values ('${id(22)}', '${id(122)}', now() - interval '5 days', 'import');
  insert into public.agents(id, user_id, created_at, agent_code) values ('${id(23)}', null, now() - interval '5 days', 'GHOST_SEAT');
  insert into public.agents(id, user_id, created_at, metadata) values ('${id(24)}', '${id(124)}', now() - interval '5 days', '{"keep_test":"true"}');
  insert into public.agents(id, user_id, created_at) values ('${id(25)}', '${SAM}', now() - interval '5 days');
  insert into public.agents(id, user_id, created_at) values ('${id(26)}', '${id(126)}', timestamptz '2026-09-30 23:59 America/Phoenix');
  insert into public.agents(id, user_id, created_at, display_name) values ('${id(99)}', '${id(99)}', now() - interval '400 days', 'Refused');
  -- a deal on the merged duplicate counts for its canonical hire (hire 1 was last seen 2 days ago; this is 1 day ago)
  insert into public.deals(agent_id, posted_at) values ('${id(21)}', now() - interval '1 day');
`);
// Open help requests: hire 2 waited 3 days with nobody on it, hire 3 is assigned, hire 4 filed an hour ago,
// and an older agent outside the cohorts waited 2 days.
await db.exec(`
  insert into public.support_requests(created_by, category, subject, created_at) values
    ('${id(102)}', 'other', 'Lead pack request', now() - interval '3 days'),
    ('${id(99)}', 'other', 'Old agent question', now() - interval '2 days');
  insert into public.support_requests(created_by, category, subject, created_at, assigned_to, status) values
    ('${id(103)}', 'other', 'Assigned one', now() - interval '5 days', '${SAM}', 'in_progress');
`);

await db.exec(migration);
assert.deepEqual((await all("select jobname, schedule from cron.job order by 1")).map(r => r.jobname + " " + r.schedule),
  ["galaxy-help-seat-rule 12-59/15 * * * *", "galaxy-keep-scoreboard-daily 41 10 * * *"]);
assert.equal((await one("select count(*)::int n from public.keep_scoreboard_snapshots")).n > 0, true, "the migration takes tonight's snapshot");
await db.exec("insert into public.support_requests(created_by, category, subject) values ('" + id(104) + "', 'other', 'Fresh question')");

// The scoreboard, computed.
const board = await all("select * from galaxy_operations.keep_scoreboard_compute()");
const total = board.at(-1);
assert.equal(total.cohort, "all");
assert.equal(total.hires, 8, "owner, import, contract holder, duplicate, placeholder, test row and September all stay out");
assert.equal(total.ever_seen, 7, "a session, sign-in, dial, deal or training counts as seen");
assert.equal(total.present_7d, 4, "hires 1, 3, 4 and 8 were present in the last 7 days");
assert.equal(total.present_14d, 6, "hire 6 trained 8 days ago and hire 7 signed in 10 days ago");
assert.deepEqual([total.kept_7d, total.kept_7d_of], [6, 7], "kept at 7 counts only hires at least 7 days old; hire 2 left in week one");
assert.deepEqual([total.kept_14d, total.kept_14d_of], [3, 6], "hires 1, 3 and 8 were present after day 14");
assert.deepEqual([total.kept_30d, total.kept_30d_of], [1, 2]);
// The session ruler (auth.sessions only), the one the MP-316 targets use: hires 1, 2 and 8 have sessions.
assert.deepEqual([total.session_ever_seen, total.session_present_14d], [3, 2], "only sessions count on the session ruler");
assert.deepEqual([total.session_kept_7d, total.session_kept_14d, total.session_kept_30d], [2, 2, 1],
  "hire 1 (day 38) and hire 8 (day 19) kept; hire 2's last session was day 5; dials, deals, training and sign-ins do not count");
assert.deepEqual([total.in_slack, total.seat_on, total.called_7d, total.first_deal], [1, 1, 1, 1]);
assert.deepEqual([total.open_help_hires, total.open_help_requests], [3, 3], "hires 2, 3 and 4 each have one open request");
assert.equal(total.help_waiting_24h, 1, "only hire 2's request waited 24 hours with nobody assigned");
assert.equal(total.help_waiting_oldest_hours, 72);
assert.deepEqual([total.desk_waiting_24h, total.desk_waiting_oldest_hours, total.desk_past_promise], [2, 72, 0],
  "the whole desk: hire 2 and the older agent are waiting");
assert.ok(board.slice(0, -1).every(r => r.desk_waiting_24h === null), "desk-wide numbers sit on the 'all' row only");
assert.equal(board.slice(0, -1).reduce((s, r) => s + r.hires, 0), 8, "cohort rows add up to the total");

// Owner only.
await as(id(101));
await assert.rejects(db.query("select * from public.keep_scoreboard()"), /Owner only/);
await assert.rejects(db.query("select * from public.v_keep_scoreboard"), /Owner only/);
await as(null);
await assert.rejects(db.query("select * from public.keep_scoreboard()"), /Owner only/);
await as(SAM);
assert.equal((await all("select * from public.v_keep_scoreboard")).length, board.length);
await as(null);
const grants = await one(`select has_function_privilege('anon', 'public.keep_scoreboard()', 'execute') anon_fn,
  has_table_privilege('anon', 'public.v_keep_scoreboard', 'select') anon_view,
  has_table_privilege('anon', 'public.keep_scoreboard_snapshots', 'select') anon_snap,
  has_function_privilege('authenticated', 'galaxy_operations.keep_scoreboard_compute()', 'execute') auth_compute`);
assert.deepEqual(grants, { anon_fn: false, anon_view: false, anon_snap: false, auth_compute: false });
const policy = await one("select qual from pg_policies where tablename = 'keep_scoreboard_snapshots'");
assert.match(policy.qual, /is_sam\(\)/);

// One snapshot per Phoenix day.
assert.equal((await one("select galaxy_operations.keep_scoreboard_snapshot() n")).n, 0, "a second run the same day changes nothing");
const snap = await one("select * from public.keep_scoreboard_snapshots where cohort = 'all'");
assert.equal(snap.hires, 8);
assert.equal(snap.desk_waiting_24h, 2, "the snapshot carries the help columns the owner screen shows");
assert.deepEqual([snap.session_kept_7d, snap.session_kept_14d, snap.session_kept_30d], [2, 2, 1], "the snapshot carries the session ruler");

// Acknowledgment: one in-app notice to the person who filed. answer_by is an internal weekday target and
// is never shown to the person who filed it.
const fresh = await one("select id, answer_by, resolved_by_rule from public.support_requests where subject = 'Fresh question'");
const due = await one("select galaxy_operations.help_answer_by(now()) d");
assert.equal(String(fresh.answer_by), String(due.d));
assert.equal(fresh.resolved_by_rule, null);
const notices = await all("select * from public.notifications where user_id = $1", [id(104)]);
assert.equal(notices.length, 1);
assert.equal(notices[0].type, "support_request_received");
assert.equal(notices[0].link, "/dashboard/help?tab=desk");
assert.equal(notices[0].body, "Got it. Our team has your request. While you wait, keep going with your next step on Home. You will see the answer in Help, under Support Desk.");
assert.equal(notices[0].metadata.answer_by, undefined, "no answer time reaches the person who filed");
assert.equal(notices[0].metadata.support_request_id, fresh.id);
const weekdays = await all(`select to_char(galaxy_operations.help_answer_by(t) at time zone 'America/Phoenix', 'Dy YYYY-MM-DD HH24:MI') d
  from unnest(array[timestamptz '2026-12-24 09:00 America/Phoenix', '2026-12-25 16:59 America/Phoenix', '2026-12-26 12:00 America/Phoenix',
                    '2026-12-27 23:30 America/Phoenix', '2026-12-28 00:10 America/Phoenix']) t`);
assert.deepEqual(weekdays.map(r => r.d), ["Fri 2026-12-25 17:00", "Mon 2026-12-28 17:00", "Mon 2026-12-28 17:00", "Mon 2026-12-28 17:00", "Tue 2026-12-29 17:00"],
  "Thursday is due Friday; Friday, Saturday and Sunday are due Monday 5 PM Phoenix");
await db.exec("insert into public.support_requests(created_by, category, subject) values ('" + id(99) + "', 'other', 'Notice refused')");
assert.equal((await one("select count(*)::int n from public.support_requests where subject = 'Notice refused'")).n, 1,
  "a failed acknowledgment never stops a request from being filed");

// The seat rule.
const seat = async (n, { active = true, owner = true, off = null, campaigns = ["C1"], evalActive = true, block = null, review = false, inactive = false } = {}) => {
  const user = id(200 + n);
  await db.query("insert into public.agents(id, user_id, created_at, is_inactive, display_name) values ($1, $2, now() - interval '200 days', $3, $4)",
    [id(300 + n), user, inactive, "Seat " + n]);
  await db.query("insert into public.dialer_agent_logins values ($1, $2, $3, $4, $5, $6)", [user, "s" + n, active, owner, off, campaigns]);
  await db.query("insert into public.fixture_seat_eval values ($1, $2, $3)", [user, evalActive, block]);
  if (review) await db.query("insert into public.fixture_review values ($1)", [user]);
  await db.query("insert into public.support_requests(created_by, category, subject, created_at) values ($1, 'readymode', 'Get a Dialer', now() - interval '4 days')", [user]);
  return user;
};
const on = await seat(1);
const blocked = await seat(2, { block: "unpaid" });
const off = await seat(3, { active: false, evalActive: false });
const review = await seat(4, { review: true });
const inactive = await seat(5, { inactive: true });
const routing = await seat(6, { campaigns: ["GXTEST"] });
const offReason = await seat(7, { off: "lead_review" });
const seatsBefore = await all("select * from public.dialer_agent_logins order by user_id");
assert.equal((await one("select galaxy_operations.help_clear_dialer_seats() n")).n, 1, "only the seat that is really on is resolved");
const done = await one("select status, resolution_note, resolved_at, resolved_by_rule from public.support_requests where created_by = $1", [on]);
assert.deepEqual([done.status, done.resolution_note, done.resolved_by_rule],
  ["resolved", "Your dialer seat is on. Open Galaxy Dialer from the menu.", "dialer_seat_on"]);
assert.ok(done.resolved_at);
for (const user of [blocked, off, review, inactive, routing, offReason]) {
  assert.equal((await one("select status from public.support_requests where created_by = $1", [user])).status, "open");
}
const told = await all("select title, body, link from public.notifications where type = 'support_request_resolved'");
assert.deepEqual(told, [{ title: "Your dialer seat is on", body: "Your dialer seat is on. Open Galaxy Dialer from the menu.", link: "/dashboard/dialer" }]);
assert.equal((await one("select galaxy_operations.help_clear_dialer_seats() n")).n, 0, "a second run changes nothing");
assert.equal((await one("select count(*)::int n from public.notifications where type = 'support_request_resolved'")).n, 1);
assert.deepEqual(await all("select * from public.dialer_agent_logins order by user_id"), seatsBefore, "no seat is switched or edited");
assert.equal((await one("select count(*)::int n from public.notifications where type = 'support_request_answered'")).n, 0,
  "a request the rule resolved gets only the rule's notice");

// Close the loop: a person's resolve tells the person who filed it, once, with the answer.
await db.query("update public.support_requests set status = 'resolved', resolution_note = 'Your seat is on now.' where created_by = $1", [review]);
await db.query("update public.support_requests set status = 'closed' where created_by = $1", [routing]);
await db.query("update public.support_requests set status = 'resolved' where created_by = $1", [review]);
const answered = await all("select user_id, title, body, link from public.notifications where type = 'support_request_answered' order by body");
assert.deepEqual(answered.map(r => [r.user_id, r.body]), [
  [routing, "Your request is closed. See it in Help, under Support Desk."],
  [review, "Your seat is on now. See it in Help, under Support Desk."],
], "one notice per resolve or close, with the person's answer; a second update of a resolved request says nothing");
assert.equal(answered[0].link, "/dashboard/help?tab=desk");
await db.query("update public.support_requests set status = 'resolved' where created_by = $1", [id(99)]);
assert.equal((await one("select count(*)::int n from public.support_requests where created_by = $1 and status = 'resolved'", [id(99)])).n >= 1, true,
  "a refused notice never blocks a resolve");

// The switch.
await db.exec("update public.system_settings set value = 'false' where key = 'keep_answer_desk_enabled'");
const later = await seat(8);
assert.equal((await one("select galaxy_operations.help_clear_dialer_seats() n")).n, 0);
assert.equal((await one("select status from public.support_requests where created_by = $1", [later])).status, "open");
await db.exec("insert into public.support_requests(created_by, category, subject) values ('" + id(105) + "', 'other', 'Switch off')");
assert.equal((await one("select answer_by from public.support_requests where subject = 'Switch off'")).answer_by, null);
assert.equal((await one("select count(*)::int n from public.notifications where user_id = $1", [id(105)])).n, 0);
await db.query("update public.support_requests set status = 'resolved' where created_by = $1", [later]);
assert.equal((await one("select count(*)::int n from public.notifications where user_id = $1", [later])).n, 0, "the switch also stops the answer notice");

console.log("✓ keep scoreboard and answer desk: hire filter, both rulers, owner gate, snapshot, acknowledgment, seat rule, answer notice, switch");
