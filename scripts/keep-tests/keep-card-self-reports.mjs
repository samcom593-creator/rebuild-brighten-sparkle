// MP-316 The Keep, part 1: runs both card migrations against stand-in tables and checks the self-report taps and
// the "No call asks" stops. The trigger functions the taps run through are read from the migrations that define
// them (checked equal to production on 2026-12-28), so this is the real stage and stamp behavior, not a copy.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const file = name => readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), "utf8");
const cardSql = await readFile(process.env.KEEP_CARD_SQL || new URL("../../supabase/migrations/20261228190000_keep_card.sql", import.meta.url), "utf8");
// KEEP_SELF_REPORTS_SQL points the test at a deliberately broken copy, to prove each check can fail.
const reportsSql = await readFile(process.env.KEEP_SELF_REPORTS_SQL || new URL("../../supabase/migrations/20261228200000_keep_card_self_reports.sql", import.meta.url), "utf8");
const fn = async (migration, name) => {
  const m = (await file(migration)).match(new RegExp(`create\\s+or\\s+replace\\s+function\\s+(?:public\\.)?${name}\\s*\\([\\s\\S]*?\\bas\\s+(\\$\\w*\\$)[\\s\\S]*?\\1[^;]*;`, "i"));
  assert.ok(m, `${name} not found in ${migration}`);
  return m[0];
};
const id = n => "70316000-0000-4000-9000-" + String(n).padStart(12, "0");
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const as = (user, role = "authenticated") => db.query("select set_config('fixture.user', $1, false), set_config('fixture.role', $2, false)", [user ?? "", role]);
const card = async user => { await as(user); return (await one("select public.keep_card() c")).c; };
const tap = async (user, kind, date = null, npn = null) => { await as(user); return (await one("select public.keep_self_report($1, $2::date, $3) r", [kind, date, npn])).r; };
const refuses = async (promise, code, message) => assert.rejects(promise, e => e.code === code && (!message || message.test(e.message)), `should refuse with ${code}`);
const app = n => one("select *, license_progress::text lp, license_status::text ls, test_scheduled_date::text test_day from public.applications where id = $1", [id(900 + n)]);
const agent = n => one("select *, license_progress::text lp, license_status::text ls from public.agents where id = $1", [id(n)]);
const reports = async n => (await db.query("select kind, exam_date::text exam_date, npn from public.licensing_self_reports where application_id = $1 order by seq", [id(900 + n)])).rows;
const count = async table => Number((await one(`select count(*) n from public.${table}`)).n);
const SENT = ["licensing_milestone_events", "license_milestone_outbox", "hire_lane_email_outbox", "notifications"];
const sent = async () => Object.fromEntries(await Promise.all(SENT.map(async t => [t, await count(t)])));
const NOTHING = Object.fromEntries(SENT.map(t => [t, 0]));

await db.exec(`
  create role authenticated; create role anon; create role service_role;
  create schema auth; create schema galaxy_operations;
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.user', true), '')::uuid$$;
  create function auth.role() returns text language sql stable as $$select nullif(current_setting('fixture.role', true), '')$$;
  create table auth.users(id uuid primary key, email text);
  create table auth.sessions(user_id uuid, created_at timestamptz, updated_at timestamptz, refreshed_at timestamp);
  create type public.license_progress as enum ('unlicensed','course_purchased','finished_course','test_scheduled','passed_test','fingerprints_done',
    'waiting_on_license','licensed','waiting_fingerprints','failed_test','exam_passed','in_field_training');
  create type public.license_status as enum ('unlicensed','pending','licensed');
  create table public.system_settings(key text primary key, value text);
  create table public.profiles(id uuid primary key default gen_random_uuid(), user_id uuid, full_name text, email text);
  create table public.user_roles(user_id uuid, role text);
  create table public.agents(id uuid primary key, user_id uuid, profile_id uuid, created_at timestamptz not null default now(), updated_at timestamptz,
    display_name text, status text default 'active', canonical_agent_id uuid, license_status public.license_status not null default 'unlicensed',
    license_progress public.license_progress not null default 'unlicensed', licensed_at timestamptz, metadata jsonb default '{}',
    nipr_number text, contracted_at timestamptz, onboarding_completed_at timestamptz, email_bounced_at timestamptz,
    source_application_id uuid, recruiter_agent_id uuid, manager_id uuid, invited_by_manager_id uuid, keep boolean default true);
  create table public.applications(id uuid primary key, first_name text, last_name text, email text, phone text, state text, status text default 'new',
    license_status public.license_status not null default 'unlicensed', license_progress public.license_progress default 'unlicensed',
    test_scheduled_date date, exam_scheduled_at timestamptz, course_started_at timestamptz, course_purchased_at timestamptz, exam_passed_at timestamptz,
    fingerprints_submitted_at timestamptz, fingerprint_done boolean, license_approved_at timestamptz, licensed_at timestamptz,
    nipr_number text, nipr_verified boolean, nipr_verified_at timestamptz, do_not_contact_at timestamptz, contracted_at timestamptz,
    email_consent_given boolean default true, email_bounced_at timestamptz, email_bad_at timestamptz, terminated_at timestamptz, updated_at timestamptz);
  create table public.licensing_self_reports(id uuid primary key default gen_random_uuid(), seq serial, application_id uuid not null,
    kind text not null constraint licensing_self_reports_kind_check check (kind in ('exam_scheduled', 'exam_passed', 'npn')),
    exam_date date, npn text check (npn is null or npn ~ '^[0-9]{5,10}$'), source text not null default 'self_reported',
    applied jsonb not null default '{}', created_at timestamptz not null default now());
  create table public.licensing_state_requirements(state text primary key, is_active boolean not null default true,
    course_required boolean, fingerprint_required boolean, course_url text, exam_schedule_url text, fingerprint_url text, license_apply_url text);
  create table public.getting_started_progress(agent_id uuid, watched_welcome_video timestamptz);
  create table public.dialer_agent_logins(user_id uuid primary key, dialer_user text, active boolean);
  create table public.dialer_call_log(id serial, dialer_user text);
  create table public.contracting_intakes(id serial, agent_id uuid, created_at timestamptz default now());
  create table public.support_requests(id uuid primary key, created_by uuid, subject text, status text, resolution_note text, created_at timestamptz, resolved_at timestamptz);
  create table public.pipeline_metrics(application_id uuid, stage text, entered_at timestamptz, exited_at timestamptz);
  create table public.licensing_milestone_events(id serial, application_id uuid, agent_id uuid, candidate_name text, milestone_type text, exam_date date, state text, source text);
  create table public.license_milestone_templates(template_key text primary key, is_active boolean, body text);
  create table public.license_milestone_outbox(id serial, application_id uuid, prev_progress text, new_progress text, to_phone text, template_key text,
    rendered_body text, status text default 'pending', last_error text);
  create table public.hire_lane_email_outbox(id serial, kind text, dedupe_key text, status text default 'queued', user_id uuid, agent_id uuid, subject text, plain text, html text, to_email text);
  create table public.notifications(id serial, user_id uuid, title text);
  create table public.notification_log(channel text, notification_type text, status text, metadata jsonb, created_at timestamptz);
  create table public.interview_events(application_id uuid, agent_id uuid, canceled_at timestamptz, scheduled_at timestamptz, invitee_status text,
    is_backfill_duplicate boolean, invitee_email text, call_track text, event_type_name text);
  create view galaxy_operations.v_keep_hires as select a.id as agent_id, a.user_id from public.agents a where a.keep;
  create function galaxy_operations.workspace_membership(p_user uuid) returns text language sql stable as $$select 'agent'$$;
  create function public.apex_agent_onboarding_roadmap(p_agent_id uuid) returns jsonb language sql stable as
    $$select '{"steps":[{"key":"slack","status":"complete"}]}'::jsonb$$;
  create function galaxy_operations.free_sales_passed_count(p_user uuid) returns integer language sql stable as $$select 0$$;
  create function galaxy_operations.free_sales_course_completed(p_user uuid) returns boolean language sql stable as $$select false$$;
  create function public.fn_pkg2_html_escape(t text) returns text language sql immutable as $$select t$$;
  create function public.fn_hire_lane_email_enqueue(p_kind text, p_dedupe text, p_user uuid, p_agent uuid, p_subject text, p_plain text, p_html text,
    p_to_email text default null, p_meta jsonb default '{}') returns void language sql as
    $$insert into public.hire_lane_email_outbox(kind, dedupe_key, user_id, agent_id, subject, plain, html, to_email) values (p_kind, p_dedupe, p_user, p_agent, p_subject, p_plain, p_html, p_to_email)$$;
  create function public.update_my_agent_profile(p_patch jsonb, p_agent_id uuid default null) returns jsonb language plpgsql security definer as
    $$begin
      if exists (select 1 from public.agents where nipr_number = p_patch->>'nipr_number' and user_id <> auth.uid()) then
        raise exception 'stand-in clash' using errcode = '23505';
      end if;
      update public.agents set nipr_number = p_patch->>'nipr_number' where user_id = auth.uid();
      return '{}'::jsonb;
    end$$;
  -- As in production: the only stage normalizer, which is in no earlier migration.
  create function public.fn_normalize_license_progress() returns trigger language plpgsql as $$ BEGIN IF NEW.license_progress::text = 'exam_passed' THEN NEW.license_progress := 'passed_test'::license_progress; END IF; IF NEW.license_progress::text = 'waiting_fingerprints' THEN NEW.license_progress := 'fingerprints_done'::license_progress; END IF; RETURN NEW; END; $$;
  -- Stand-in for the inbox trigger: honors the same flag as production.
  create function public.fixture_inbox() returns trigger language plpgsql as
    $$begin if current_setting('apex.xcel_backfill', true) = 'on' or new.license_progress is not distinct from old.license_progress then return new; end if;
      insert into public.notifications(title) values (new.license_progress::text); return new; end$$;
  insert into public.license_milestone_templates values ('test_scheduled', true, '{first_name} exam'), ('passed_test', true, '{first_name} passed'),
    ('course_purchased', true, '{first_name} course'), ('waiting_on_license', true, '{first_name} call with Sam'), ('licensed', true, '{first_name} call with Sam');
  insert into public.licensing_state_requirements(state, course_required, fingerprint_required, exam_schedule_url, license_apply_url) values
    ('WI', true, true, 'https://exam.example.com/wi', 'https://apply.example.com/wi'),
    ('AZ', false, true, 'https://exam.example.com/az', 'https://apply.example.com/az'),
    ('IL', true, false, 'https://exam.example.com/il', 'https://apply.example.com/il');
`);
for (const [migration, name] of [
  ["20260807164500_licensing_stage_canonical.sql", "fn_license_stage_rank"],
  ["20260807164500_licensing_stage_canonical.sql", "fn_reconcile_licensing_vocabularies"],
  ["20260413182833_0b515e4c-998b-4b76-bb50-342a116f5988.sql", "track_license_milestones"],
  ["20261111100000_wp1_xcel_writeback.sql", "fn_capture_application_licensing_milestone"],
  ["20261111100000_wp1_xcel_writeback.sql", "fn_license_milestone_emit"],
  ["20261111100100_wp2_front_door.sql", "fn_apply_licensing_self_report"],
  ["20261124010000_my_licensing_step.sql", "set_agent_license_progress"],
  ["20261203032700_keep_supplied_chargeback_date_and_name_license_alerts.sql", "fn_recruit_license_handoff"],
]) await db.exec(await fn(migration, name));
await db.exec(`
  create trigger trg_capture after insert or update of license_progress on public.applications for each row execute function public.fn_capture_application_licensing_milestone();
  create trigger trg_inbox after update of license_progress on public.applications for each row execute function public.fixture_inbox();
  create trigger trg_license_milestone_emit after update of license_progress on public.applications for each row execute function public.fn_license_milestone_emit();
  create trigger trg_normalize_license_progress before insert or update of license_progress on public.applications for each row execute function public.fn_normalize_license_progress();
  create trigger trg_reconcile_licensing_vocabularies before insert or update of license_status, license_progress, licensed_at on public.applications for each row execute function public.fn_reconcile_licensing_vocabularies();
  create trigger trg_track_license_milestones before update on public.applications for each row execute function public.track_license_milestones();
  create trigger trg_apply_licensing_self_report before insert on public.licensing_self_reports for each row execute function public.fn_apply_licensing_self_report();
`);

const person = async (n, { state, noApp, linked = true, ...extra } = {}) => {
  const email = `p${n}@example.com`;
  await db.query("insert into auth.users values ($1, $2)", [id(100 + n), email]);
  await db.query("insert into public.profiles(id, user_id, full_name, email) values ($1, $2, $3, $4)", [id(200 + n), id(100 + n), `Hire${n} Test`, email]);
  if (!noApp) await db.query("insert into public.applications(id, first_name, email, phone, state) values ($1, $2, $3, '6025550100', $4)", [id(900 + n), `Hire${n}`, email, state ?? null]);
  const row = { id: id(n), user_id: id(100 + n), profile_id: id(200 + n), display_name: `Hire${n} Test`, ...(noApp || !linked ? {} : { source_application_id: id(900 + n) }), ...extra };
  const keys = Object.keys(row);
  await db.query(`insert into public.agents(${keys.join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`, keys.map(k => row[k]));
  return row.user_id;
};
// Two bookable days, always in the future.
const day = async plus => (await one("select ((now() at time zone 'America/Phoenix')::date + $1::int)::text d", [plus])).d;
const spoken = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const D1 = await day(10), D2 = await day(24);

// ---- What the three re-created message functions do before the migration, for a Keep hire and a veteran.
await person(50); await person(51, { keep: false });
const reset = () => db.exec(`
  update public.applications set license_progress = 'passed_test', license_status = 'unlicensed', licensed_at = null, nipr_number = null, nipr_verified = null, nipr_verified_at = null;
  truncate public.license_milestone_outbox, public.hire_lane_email_outbox, public.licensing_milestone_events, public.notifications, public.notification_log;`);
// One walk through every message: the two stage texts, the call email, then the verified contracting email.
const messages = async n => {
  await reset();
  await db.query("select set_config('apex.xcel_backfill', 'off', false)");
  await db.query("update public.applications set license_progress = 'test_scheduled' where id = $1", [id(900 + n)]);
  await db.query("update public.applications set license_progress = 'waiting_on_license' where id = $1", [id(900 + n)]);
  await db.query("update public.applications set license_progress = 'licensed', nipr_number = '1234567' where id = $1", [id(900 + n)]);
  await db.query("select public.fn_recruit_license_handoff($1, null, true)", [id(900 + n)]);
  await db.query("update public.applications set nipr_verified = true, nipr_verified_at = '2026-12-28T00:00:00Z' where id = $1", [id(900 + n)]);
  await db.query("insert into public.notification_log values ('system', 'recruit_license_verification', 'verified', jsonb_build_object('application_id', $1::text, 'npn', '1234567'), '2026-12-28T00:00:00Z')", [id(900 + n)]);
  await db.query("select public.fn_recruit_license_handoff($1, null, true)", [id(900 + n)]);
  return {
    texts: (await db.query("select template_key, rendered_body, status from public.license_milestone_outbox order by id")).rows,
    emails: (await db.query("select kind, dedupe_key, subject, plain, html, to_email from public.hire_lane_email_outbox order by id")).rows,
  };
};
const before = { keep: await messages(50), veteran: await messages(51) };
assert.deepEqual(before.keep.texts.map(t => t.template_key), ["test_scheduled", "waiting_on_license", "licensed"]);
assert.deepEqual(before.keep.emails.map(e => e.kind), ["recruit_license_owner", "recruit_license_call", "recruit_license_owner", "recruit_license_contracting"]);

await db.exec(cardSql);
await db.exec(reportsSql);
const switchCard = on => db.query("update public.system_settings set value = $1 where key = 'keep_card_enabled'", [String(on)]);

// 1. Switch off (as shipped): every message is exactly what it was, and the taps refuse.
assert.deepEqual(await messages(50), before.keep);
assert.deepEqual(await messages(51), before.veteran);
await refuses(tap(id(150), "course_started"), "42501", /switched off/);

// 2. Switch on: a Keep hire gets no call ask. The owner notice and the other texts still go; a veteran is unchanged.
await switchCard(true);
let m = await messages(50);
assert.deepEqual(m.texts.map(t => t.template_key), ["test_scheduled"]);
assert.deepEqual(m.emails, before.keep.emails.filter(e => e.kind === "recruit_license_owner"));
assert.doesNotMatch(JSON.stringify(m), /with Sam/);
assert.deepEqual(await messages(51), before.veteran);
// A hire whose agent row is not linked to the application is matched by email.
await person(52, { linked: false });
m = await messages(52);
assert.deepEqual(m.texts.map(t => t.template_key), ["test_scheduled"]);
assert.deepEqual([...new Set(m.emails.map(e => e.kind))], ["recruit_license_owner"]);
await reset();

// 3. Nobody marks their own row licensed, switch on or off; staff, managers and the service role still can.
await person(60, { noApp: true, nipr_number: "7654321" });
await person(61, { noApp: true, keep: false });
await person(62, { noApp: true, keep: false, nipr_number: "7654322" });
await db.query("update public.agents set manager_id = $1 where id = $2", [id(61), id(60)]);
await db.query("insert into public.user_roles values ($1, 'admin')", [id(162)]);
const setStage = (n, stage) => db.query("select public.set_agent_license_progress($1, $2)", [id(n), stage]);
for (const on of [true, false]) {
  await switchCard(on);
  await as(id(160));
  await refuses(setStage(60, "licensed"), "P0001", /^staff only$/);
  await setStage(60, "passed_test");
  assert.equal((await agent(60)).lp, "passed_test");
}
for (const [user, role] of [[id(161), "authenticated"], [id(162), "authenticated"], [null, "service_role"]]) {
  await db.query("update public.agents set license_progress = 'passed_test', license_status = 'unlicensed' where id = $1", [id(60)]);
  await as(user, role);
  await setStage(60, "licensed");
  assert.equal((await agent(60)).ls, "licensed");
}
await as(id(162)); await setStage(62, "licensed");
assert.equal((await agent(62)).ls, "licensed");
await switchCard(true);
await db.exec("truncate public.license_milestone_outbox, public.hire_lane_email_outbox, public.licensing_milestone_events, public.notifications");

// 4. Who may tap: signed out, a veteran, anon and a licensed hire are refused.
const VET = await person(70, { keep: false, state: "WI" });
await refuses(tap(null, "course_started"), "42501", /Sign in/);
await refuses(tap(VET, "course_started"), "42501", /No card/);
const can = async role => (await one("select has_function_privilege($1, 'public.keep_self_report(text, date, text)', 'execute') p", [role])).p;
assert.equal(await can("anon"), false); assert.equal(await can("authenticated"), true);
assert.equal((await one("select has_function_privilege('authenticated', 'galaxy_operations.keep_no_call_ask(uuid, uuid)', 'execute') p")).p, false);
const LIC = await person(71, { state: "WI", license_status: "licensed" });
await refuses(tap(LIC, "course_started"), "22023", /already on file/);

// 5. WI: course, exam, fingerprints, application, license.
const WI = await person(1, { state: "WI" });
await refuses(tap(WI, "licensed"), "22023"); await refuses(tap(WI, null), "22023");
assert.deepEqual(await tap(WI, "course_started"), { ok: true, kind: "course_started", moved: true, progress: "course_purchased", saved_on: "application" });
assert.ok((await app(1)).course_started_at);
assert.equal((await card(WI)).next.line, "Keep going on your pre-licensing course.");
await tap(WI, "course_finished");
assert.equal((await app(1)).lp, "finished_course"); assert.equal((await card(WI)).next.key, "exam");
await refuses(tap(WI, "exam_scheduled"), "22023", /date of your exam/);
await refuses(tap(WI, "exam_scheduled", await day(-1)), "22023", /date of your exam/);
await tap(WI, "exam_scheduled", D1);
assert.equal((await app(1)).lp, "test_scheduled"); assert.equal((await card(WI)).next.line, `Your exam is booked for ${spoken(D1)}.`);
await tap(WI, "exam_passed");
let a = await app(1);
assert.equal(a.lp, "passed_test"); assert.ok(a.exam_passed_at); assert.equal((await card(WI)).next.key, "fingerprints");
await tap(WI, "fingerprinted");
a = await app(1);
assert.equal(a.lp, "fingerprints_done"); assert.ok(a.fingerprints_submitted_at); assert.equal(a.fingerprint_done, true);
assert.equal((await card(WI)).next.key, "application");
// A step already behind them never moves the stage back.
assert.equal((await tap(WI, "course_started")).moved, false);
assert.equal((await tap(WI, "exam_scheduled", D2)).moved, false);
assert.equal((await tap(WI, "exam_failed")).moved, false);
assert.equal((await app(1)).lp, "fingerprints_done"); assert.equal((await app(1)).test_day, D1);
await tap(WI, "applied"); await tap(WI, "applied");
assert.equal((await app(1)).lp, "waiting_on_license"); assert.equal((await agent(1)).lp, "waiting_on_license");
assert.equal((await card(WI)).next.kind, "wait");
assert.deepEqual((await reports(1)).map(r => r.kind), ["course_started", "course_finished", "exam_scheduled", "exam_passed", "fingerprinted", "applied"]);

// 6. AZ: the application comes first. "I applied" must not claim the fingerprints are done.
const AZ = await person(2, { state: "AZ" });
await tap(AZ, "exam_passed");
assert.equal((await card(AZ)).next.key, "application");
assert.equal((await tap(AZ, "applied")).progress, "waiting_fingerprints");
a = await app(2);
assert.equal(a.lp, "waiting_fingerprints"); assert.equal(a.fingerprints_submitted_at, null); assert.equal(a.fingerprint_done, null);
assert.equal((await card(AZ)).next.key, "fingerprints");
// A later write that leaves the stage alone keeps it; any other writer is normalized as before.
await db.query("update public.applications set license_progress = license_progress where id = $1", [id(902)]);
assert.equal((await app(2)).lp, "waiting_fingerprints");
await db.query("select set_config('apex.xcel_backfill', 'on', false)");
await db.query("update public.applications set license_progress = 'waiting_fingerprints' where id = $1", [id(970)]);
await db.query("select set_config('apex.xcel_backfill', 'off', false)");
assert.equal((await app(70)).lp, "fingerprints_done");
await tap(AZ, "fingerprinted");
a = await app(2);
assert.equal(a.lp, "waiting_on_license"); assert.ok(a.fingerprints_submitted_at); assert.equal(a.fingerprint_done, true);
assert.equal((await card(AZ)).next.kind, "wait");

// 7. IL: "I did not pass" goes back to booking, and the second booking shows its new date.
const IL = await person(3, { state: "IL" });
await tap(IL, "course_finished"); await tap(IL, "exam_scheduled", D1);
assert.equal((await tap(IL, "exam_failed")).progress, "failed_test");
a = await app(3);
assert.equal(a.lp, "failed_test"); assert.equal(a.test_day, null); assert.equal((await card(IL)).next.line, "Book your exam again.");
await tap(IL, "exam_scheduled", D2);
assert.equal((await app(3)).test_day, D2); assert.equal((await card(IL)).next.line, `Your exam is booked for ${spoken(D2)}.`);
assert.deepEqual((await reports(3)).filter(r => r.kind === "exam_scheduled").map(r => r.exam_date), [D1, D2]);
// "I passed" tapped by mistake, then "I did not pass": the exam step opens again.
await tap(IL, "exam_passed"); await tap(IL, "exam_failed");
assert.equal((await card(IL)).next.line, "Book your exam again.");
await tap(IL, "exam_scheduled", D2); await tap(IL, "exam_passed");
await refuses(tap(IL, "fingerprinted"), "22023", /does not ask for fingerprints/);
assert.equal((await card(IL)).next.key, "application");
await tap(IL, "applied");
assert.equal((await app(3)).lp, "waiting_on_license"); assert.equal((await card(IL)).next.kind, "wait");

// 8. The NPN: filed once, stored when none is on file, and the license status is left alone.
await refuses(tap(IL, "npn", null, "12"), "22023", /5 to 10 digits/);
await tap(IL, "npn", null, "NPN 1234567"); await tap(IL, "npn", null, "1234567");
a = await app(3);
assert.equal(a.nipr_number, "1234567"); assert.equal(a.lp, "waiting_on_license"); assert.equal(a.ls, "unlicensed"); assert.equal(a.licensed_at, null);
assert.equal((await reports(3)).filter(r => r.kind === "npn").length, 1);

// 9. No application: the same path by taps, kept on the hire's own row, with no report row.
const NO = await person(4, { noApp: true });
await refuses(tap(NO, "applied"), "22023", /Pick your state first/);
await as(NO); await db.query("select public.keep_pick_state('AZ')");
await tap(NO, "course_started");
assert.equal((await agent(4)).lp, "course_purchased");
await tap(NO, "exam_scheduled", D1);
assert.equal((await card(NO)).next.line, `Your exam is booked for ${spoken(D1)}.`);
await tap(NO, "exam_failed");
assert.equal((await card(NO)).next.line, "Book your exam again."); assert.equal((await agent(4)).metadata.keep_exam_date, undefined);
await tap(NO, "exam_scheduled", D2);
assert.equal((await card(NO)).next.line, `Your exam is booked for ${spoken(D2)}.`);
await tap(NO, "exam_passed"); assert.equal((await card(NO)).next.key, "application");
await tap(NO, "applied"); assert.equal((await card(NO)).next.key, "fingerprints");
assert.equal((await tap(NO, "fingerprinted")).saved_on, "agent"); assert.equal((await card(NO)).next.kind, "wait");
await tap(NO, "npn", null, "2345678");
let g = await agent(4);
assert.equal(g.nipr_number, "2345678"); assert.equal(g.ls, "unlicensed"); assert.equal(g.lp, "waiting_on_license");
assert.equal(g.metadata.keep_state, "AZ");
assert.deepEqual(Object.keys(g.metadata.keep_reports).sort(), ["applied", "course_started", "exam_failed", "exam_passed", "exam_scheduled", "fingerprinted", "npn"]);
assert.equal(Number((await one("select count(*) n from public.licensing_self_reports where application_id not in ($1, $2, $3)", [id(901), id(902), id(903)])).n), 0);
await refuses(tap(NO, "npn", null, "7654321"), "23505", /already on file for another agent/);

// 10. No tap reaches 'licensed', even where the application already carries a license date the triggers would act on.
const EDGE = await person(5, { state: "WI" });
await db.query("alter table public.applications disable trigger trg_reconcile_licensing_vocabularies");
await db.query("update public.applications set licensed_at = now() where id = $1", [id(905)]);
await db.query("alter table public.applications enable trigger trg_reconcile_licensing_vocabularies");
for (const kind of ["course_started", "course_finished", "exam_passed", "exam_failed", "applied", "fingerprinted"]) await refuses(tap(EDGE, kind), "22023", /already on file/);
assert.equal((await app(5)).lp, "unlicensed"); assert.equal((await app(5)).ls, "unlicensed");
for (const n of [1, 2, 3]) { assert.equal((await app(n)).ls, "unlicensed"); assert.notEqual((await app(n)).lp, "licensed"); }
for (const n of [1, 2, 3, 4]) { g = await agent(n); assert.equal(g.ls, "unlicensed"); assert.notEqual(g.lp, "licensed"); }

// 11. Not one tap above wrote a milestone, a text, an email or a notice.
assert.deepEqual(await sent(), NOTHING);

console.log("✓ keep self-reports: right stage per state, no step back, no-application path, NPN, never licensed, nothing sent, call asks off for Keep hires only");
