/** Isolated PostgreSQL regression checks with synthetic rows. No network, no production
 * data, and nothing is sent: the alert function only writes rows to the fixture's outbox.
 *
 * Covers migration 20261203032700_keep_supplied_chargeback_date_and_name_license_alerts.sql:
 *   1. public.stamp_policy_repost_chargeback keeps a chargeback date supplied with the write.
 *   2. public.fn_recruit_license_handoff names a team member who has no application.
 *
 * Every scenario runs twice, on the ORIGINAL definitions (loaded from the migrations that
 * created them, followed by main's real booking-URL migration) and again after the fix. The
 * first run is the negative control: it must show the defect, or the checks prove nothing.
 *
 * PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-chargeback-date-and-license-name.mjs
 *
 * Add --without-fix to leave the migration out and run every check against the original
 * definitions. That run must FAIL (exit 1): it is how to see the checks go red on what
 * production ran before the fix. The flag can only turn a pass into a failure.
 */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL test runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();

const MIGRATIONS = new URL('../supabase/migrations/', import.meta.url);
const FIX = '20261203032700_keep_supplied_chargeback_date_and_name_license_alerts.sql';
// The newest definition of fn_recruit_license_handoff. It carries the FIX rule forward and adds one early return for
// Keep hires (MP-316). The check near the end replays every alert scenario on it.
const HANDOFF_LATEST = '20261228200000_keep_card_self_reports.sql';
const STAMP_ORIGIN = '20261202221000_protect_active_book.sql';
const HANDOFF_ORIGIN = '20261130110000_recruit_license_handoff.sql';
const PROOF = new URL('./proofs/chargeback-date-and-license-name-readonly.sql', import.meta.url);
// The grants production holds on both functions (pg_proc.proacl, read 2026-12-02).
const PRODUCTION_ACL = '{postgres=X/postgres,service_role=X/postgres}';
const WITHOUT_FIX = process.argv.includes('--without-fix');

const read = name => readFile(new URL(name, MIGRATIONS), 'utf8');
function definition(source, name) {
  const start = source.search(new RegExp(`create (?:or replace )?function public\\.${name}\\(`, 'i'));
  assert(start >= 0, `Missing real SQL definition ${name}`);
  const rest = source.slice(start), delimiter = rest.match(/\$[a-zA-Z_]*\$/)?.[0];
  assert(delimiter);
  const end = rest.indexOf(delimiter, rest.indexOf(delimiter) + delimiter.length);
  return rest.slice(0, end + delimiter.length + 1);
}
function between(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  assert(start >= 0 && end > start, `Missing real SQL between "${from}" and "${to}"`);
  return source.slice(start, end);
}
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const query = (sql, args = []) => db.query(sql, args);
const pick = (object, keys) => Object.fromEntries(Object.keys(keys).map(k => [k, object[k]]));

let passed = 0, failed = 0;
async function check(name, run) {
  try { await run(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').join('\n     ')}`); }
}

// ---------------------------------------------------------------------------
// The read-only production proof is checked here too, so nobody spends a
// production statement on SQL that does not parse or on a stale verdict.
// ---------------------------------------------------------------------------
const proofStatements = (await readFile(PROOF, 'utf8'))
  .split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n')
  .split(/;\s*$/m).map(s => s.trim()).filter(Boolean);
const proof = async n => (await query(proofStatements[n - 1])).rows;

// ---------------------------------------------------------------------------
// 1. Chargeback date scenarios. One transaction, rolled back: now() is the same
//    for the trigger and for the comparison, so "stamped now" is exact.
// ---------------------------------------------------------------------------
const HISTORIC = '2026-10-01T15:00:00Z', LATER = '2026-11-05T09:30:00Z';
const OUTCOME = ` returning case when chargeback_at is null then 'empty' when chargeback_at = now() then 'now'
  else to_char(chargeback_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end as v`;
async function stampOutcomes() {
  await db.exec('begin');
  try {
    const write = async (sql, args = []) => (await query(sql + OUTCOME, args)).rows[0].v;
    const seed = async (status, chargebackAt = null) =>
      (await query('insert into public.deals(status,chargeback_at) values($1,$2) returning id', [status, chargebackAt])).rows[0].id;
    // A deal that is already charged back and carries HISTORIC, under either definition:
    // the plain update of chargeback_at alone does not fire the stamp.
    const chargedBack = async () => {
      const deal = await seed('chargeback');
      await query('update public.deals set chargeback_at=$1 where id=$2', [HISTORIC, deal]);
      return deal;
    };
    const out = {};
    // A date supplied with the write that marks the chargeback.
    out.insertSupplied = await write("insert into public.deals(status,chargeback_at) values('charged_back',$1)", [HISTORIC]);
    out.updateSuppliedStatus = await write("update public.deals set status='chargeback',chargeback_at=$1 where id=$2", [HISTORIC, await seed('submitted')]);
    out.updateSuppliedChargebackStatus = await write("update public.deals set chargeback_status='charged_back',chargeback_at=$1 where id=$2", [HISTORIC, await seed('submitted')]);
    out.updateSuppliedPolicyStatus = await write("update public.deals set policy_status_standard='Charged Back',chargeback_at=$1 where id=$2", [HISTORIC, await seed('submitted')]);
    out.reentrySupplied = await write("update public.deals set status='charged_back',chargeback_at=$1 where id=$2", [LATER, await seed('in_force', HISTORIC)]);
    out.upsertSupplied = await write(`insert into public.deals(id,status,chargeback_at) values($2,'chargeback',$1)
      on conflict (id) do update set status=excluded.status,chargeback_at=excluded.chargeback_at`, [HISTORIC, await seed('submitted')]);
    // No date supplied: the stamp still sets the moment of the change.
    out.insertMissing = await write("insert into public.deals(status) values('chargeback')");
    out.updateMissing = await write("update public.deals set status='chargeback' where id=$1", [await seed('submitted')]);
    out.updateExplicitNull = await write("update public.deals set status='chargeback',chargeback_at=null where id=$1", [await seed('submitted', HISTORIC)]);
    out.upsertMissing = await write(`insert into public.deals(id,status) values($1,'chargeback')
      on conflict (id) do update set status=excluded.status`, [await seed('submitted')]);
    // A date left on the row by an earlier chargeback is not a supplied one.
    out.reentryLeftover = await write("update public.deals set status='charged_back' where id=$1", [await seed('in_force', HISTORIC)]);
    out.reentrySameAsLeftover = await write("update public.deals set status='charged_back',chargeback_at=$1 where id=$2", [HISTORIC, await seed('in_force', HISTORIC)]);
    // Not a change into chargeback: the stamp does nothing.
    out.insertNotChargeback = await write("insert into public.deals(status,chargeback_at) values('submitted',$1)", [HISTORIC]);
    out.alreadyChargedBackRelabel = await write("update public.deals set status='charged_back' where id=$1", [await chargedBack()]);
    out.alreadyChargedBackOtherStatus = await write("update public.deals set policy_status_standard='lapsed' where id=$1", [await chargedBack()]);
    return out;
  } finally { await db.exec('rollback'); }
}
const STAMP_KEEPS = {
  insertSupplied: HISTORIC, updateSuppliedStatus: HISTORIC, updateSuppliedChargebackStatus: HISTORIC,
  updateSuppliedPolicyStatus: HISTORIC, reentrySupplied: LATER, upsertSupplied: HISTORIC,
};
const STAMP_UNCHANGED = {
  insertMissing: 'now', updateMissing: 'now', updateExplicitNull: 'now', upsertMissing: 'now',
  reentryLeftover: 'now', reentrySameAsLeftover: 'now',
  insertNotChargeback: HISTORIC, alreadyChargedBackRelabel: HISTORIC, alreadyChargedBackOtherStatus: HISTORIC,
};

// ---------------------------------------------------------------------------
// 2. License alert scenarios. Each one is the real write (the triggers on agents
//    and applications call the function), in its own rolled-back transaction, and
//    returns every outbox row it produced.
// ---------------------------------------------------------------------------
const OUTBOX = `select kind,dedupe_key,recipient_user_id,agent_id,to_email,subject,body_text,body_html,
  magic_destination,status,error,meta from public.hire_lane_email_outbox
  where not (id = any(string_to_array($1, ',')::uuid[])) order by dedupe_key`;
const UNSAFE_NAME = 'Eve <b>Fixture</b>\r\nBcc: someone@fixture.invalid';
const profile = (n, name, user = null) =>
  query('insert into public.profiles(id,user_id,full_name) values($1,$2,$3)', [id(n), user, name]);
const agent = (n, { profile: p = null, user = null, name = null, application = null } = {}) =>
  query(`insert into public.agents(id,status,profile_id,user_id,display_name,source_application_id)
    values($1,'active',$2,$3,$4,$5)`, [id(n), p, user, name, application]);
const reportLicense = n => query("update public.agents set license_status='licensed' where id=$1", [id(n)]);
const application = (n, patch = {}) => {
  const row = { first_name: 'Pat', last_name: 'Applicant', email: `applicant${n}@fixture.invalid`, phone: '(602) 555-0142',
    status: 'new', license_status: 'unlicensed', email_consent_given: true, ...patch };
  const columns = Object.keys(row);
  return query(`insert into public.applications(id,${columns.join(',')}) values($1,${columns.map((_, i) => `$${i + 2}`).join(',')})`,
    [id(n), ...Object.values(row)]);
};
const applicantReportsLicense = n => query("update public.applications set license_status='licensed' where id=$1", [id(n)]);
// `b` keeps ids apart so the same people can also be committed once as history.
const scenarios = b => ({
  teamProfile: async () => { await profile(b + 1, 'Naseem Fixture'); await agent(b + 2, { profile: id(b + 1) }); await reportLicense(b + 2); },
  teamLoginProfile: async () => { await profile(b + 3, 'Arie Fixture', id(b + 4)); await agent(b + 5, { user: id(b + 4) }); await reportLicense(b + 5); },
  teamAgentRowName: async () => { await agent(b + 6, { name: '  Dana Fixture ' }); await reportLicense(b + 6); },
  teamProfileBeforeAgentRow: async () => {
    await profile(b + 7, 'Profile Fixture'); await profile(b + 8, 'Login Fixture', id(b + 9));
    await agent(b + 10, { profile: id(b + 7), user: id(b + 9), name: 'Row Fixture' }); await reportLicense(b + 10);
  },
  teamBlankProfile: async () => { await profile(b + 11, '   '); await agent(b + 12, { profile: id(b + 11), name: 'Row Fixture' }); await reportLicense(b + 12); },
  teamUnsafeName: async () => { await profile(b + 13, UNSAFE_NAME); await agent(b + 14, { profile: id(b + 13) }); await reportLicense(b + 14); },
  teamNoName: async () => { await agent(b + 15); await reportLicense(b + 15); },
  applicantBlankNameWithHire: async () => {
    await application(b + 16, { first_name: ' ', last_name: null });
    await profile(b + 17, 'Hired Fixture'); await agent(b + 18, { profile: id(b + 17), application: id(b + 16) });
    await applicantReportsLicense(b + 16);
  },
  applicantNamedWithHire: async () => {
    await application(b + 19);
    await profile(b + 20, 'Different Profile'); await agent(b + 21, { profile: id(b + 20), application: id(b + 19) });
    await applicantReportsLicense(b + 19);
  },
  applicantOnly: async () => { await application(b + 22); await applicantReportsLicense(b + 22); },
  applicantVerifiedHire: async () => {
    const at = '2026-12-01T18:00:00Z', email = `verified${b}@fixture.invalid`;
    await query('insert into auth.users(id,email) values($1,$2)', [id(b + 23), email]);
    await agent(b + 24, { user: id(b + 23), application: id(b + 25) });
    await query(`insert into public.notification_log(channel,notification_type,status,metadata,created_at)
      values('system','recruit_license_verification','verified',$1,$2)`,
      [JSON.stringify({ application_id: id(b + 25), npn: '1234567' }), at]);
    await application(b + 25, { email, license_status: 'licensed', nipr_number: '1234567', nipr_verified: true, nipr_verified_at: at });
  },
});
async function alerts(base) {
  const out = {};
  // Rows already in the outbox (the committed history below) are not this scenario's.
  const earlier = (await query('select id from public.hire_lane_email_outbox')).rows.map(r => r.id).join(',');
  for (const [name, run] of Object.entries(scenarios(base))) {
    await db.exec('begin');
    try { await run(); out[name] = (await query(OUTBOX, [earlier])).rows; } finally { await db.exec('rollback'); }
  }
  return out;
}
const ownerAlert = rows => rows.find(r => r.kind === 'recruit_license_owner');
// The name the owner alert must carry, and whether the fix changes it.
const ALERT_NAMES = {
  teamProfile: 'Naseem Fixture', teamLoginProfile: 'Arie Fixture', teamAgentRowName: 'Dana Fixture',
  teamProfileBeforeAgentRow: 'Profile Fixture', teamBlankProfile: 'Row Fixture', teamUnsafeName: UNSAFE_NAME,
  applicantBlankNameWithHire: 'Hired Fixture',
};
const ALERTS_UNCHANGED = { teamNoName: 'Galaxy hire', applicantNamedWithHire: 'Pat Applicant', applicantOnly: 'Pat Applicant', applicantVerifiedHire: 'Pat Applicant' };
const htmlEscape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const withoutWording = rows => rows.map(({ subject, body_text, body_html, ...rest }) => rest);

try {
  // --- Synthetic schema: only the columns these two functions and their helpers read.
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    -- Supabase grants execute on new functions to these roles; the migrations then revoke.
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create schema auth;
    create table auth.users(id uuid primary key,email text,banned_until timestamptz,deleted_at timestamptz);
    create table public.deals(id uuid primary key default gen_random_uuid(),status text,chargeback_status text,
      policy_status_standard text,chargeback_at timestamptz);
    create table public.profiles(id uuid primary key,user_id uuid unique,full_name text);
    create table public.applications(id uuid primary key,first_name text,last_name text,email text,phone text,status text,
      license_status text,do_not_contact_at timestamptz,contracted_at timestamptz,nipr_number text,nipr_verified boolean,
      nipr_verified_at timestamptz,email_consent_given boolean,email_bounced_at timestamptz,email_bad_at timestamptz);
    create table public.agents(id uuid primary key,user_id uuid,profile_id uuid,display_name text,status text,
      canonical_agent_id uuid,source_application_id uuid,license_status text,contracted_at timestamptz,
      onboarding_completed_at timestamptz,email_bounced_at timestamptz);
    create table public.agent_access_suspensions(user_id uuid,lifted_at timestamptz);
    create table public.email_unsubscribes(email text);
    create table public.notification_log(id uuid primary key default gen_random_uuid(),channel text,notification_type text,
      status text,title text,message text,metadata jsonb,created_at timestamptz default now());
    create table public.interview_events(id uuid primary key default gen_random_uuid(),application_id uuid,agent_id uuid,
      invitee_email text,invitee_status text,canceled_at timestamptz,scheduled_at timestamptz,is_backfill_duplicate boolean,
      call_track text,event_type_name text);
    create table public.recruit_touch_kinds(source text,key_pattern text,kind text,note text,primary key(source,key_pattern));
  `);

  // --- The real original definitions, from the migrations that created them.
  await db.exec(definition(await read('20261128170000_commissions_full_policy_lifecycle.sql'), 'fn_commissions_loss_kind'));
  await db.exec(between(await read(STAMP_ORIGIN), 'create function public.stamp_policy_repost_chargeback()', '-- Small partial indexes'));
  const hireLane = await read('20261112000200_pkg2_hire_lane_foundation.sql');
  for (const name of ['fn_user_is_suspended', 'fn_agent_is_suspended', 'fn_user_login_blocked', 'fn_pkg2_html_escape']) {
    await db.exec(definition(hireLane, name));
  }
  await db.exec(between(hireLane, 'create table if not exists public.hire_lane_email_outbox (', '\n);') + '\n);');
  await db.exec(definition(hireLane, 'fn_hire_lane_email_enqueue'));
  const handoffOrigin = await read(HANDOFF_ORIGIN);
  await db.exec(handoffOrigin);
  // Rehearse the actual current-main URL migration, including its pg_get_functiondef
  // rewrite: a textual CREATE FUNCTION scan alone misses this newer behavior.
  await db.exec(`
    create table public.system_settings(key text,value text,updated_at timestamptz);
    create table public.next_step_stages(next_action_url text,email_body_template text,sms_template text,
      telegram_template text,candidate_message_template text,manager_alert_template text,updated_at timestamptz);
    create table public.license_milestone_templates(body text,updated_at timestamptz);
    create table public.outreach_queue(html_body text,text_body text,status text);
    create function public.fn_reissue_40d_html(text,text) returns text language sql as $$select ''::text$$;
    create function public.fn_reissue_40d_text(text,text) returns text language sql as $$select ''::text$$;
    create function public.fn_course_lane_questions_link(text) returns text language sql as $$select ''::text$$;
    create function public.apex_agent_onboarding_roadmap(uuid) returns text language sql as $$select ''::text$$;
    create function public.fn_unlicensed_slack_digest() returns text language sql as $$select ''::text$$;
  `);
  const bookingMigration = await read('20261203063400_galaxy_booking_links.sql');
  await db.exec(bookingMigration);

  const owner = handoffOrigin.match(/v_owner constant uuid := '([0-9a-f-]{36})'/)?.[1];
  assert(owner, 'The handoff names the owner who receives the alert.');
  await query('insert into auth.users(id,email) values($1,$2)', [owner, 'owner@fixture.invalid']);

  await check('the production proof is three read-only SELECT statements that call neither function', async () => {
    assert.equal(proofStatements.length, 3);
    for (const statement of proofStatements) {
      assert.match(statement, /^select\b/i);
      assert(!/\b(insert|update|delete|truncate|merge|alter|create|drop|grant|revoke|call|do|copy|refresh|vacuum|analyze|explain|lock|set|perform|into)\b/i.test(statement),
        `not read-only:\n${statement}`);
      // Outside string literals (statement 1 names them to look them up) the functions never appear.
      assert(!/stamp_policy_repost_chargeback|fn_recruit_license_handoff/i.test(statement.replace(/'[^']*'/g, "''")),
        `calls a function under change:\n${statement}`);
    }
  });

  // =========================================================================
  // ORIGINAL definitions: the negative control.
  // =========================================================================
  const stampBefore = await stampOutcomes();
  const alertsBefore = await alerts(100);
  const functionsBefore = await proof(1);
  const triggersBefore = await proof(2);

  await check('fixture matches production: both originals are recognised, with the production grants', async () => {
    assert.deepEqual(functionsBefore.map(f => [f.fn, f.body, f.owner, f.acl, f.security_definer, f.settings]), [
      ['public.fn_recruit_license_handoff', 'original', 'postgres', PRODUCTION_ACL, true, '{search_path=public}'],
      ['public.stamp_policy_repost_chargeback', 'original', 'postgres', PRODUCTION_ACL, true, '{"search_path=\\"\\""}'],
    ]);
    assert.deepEqual(triggersBefore.map(t => [t.on_table, t.trigger_name, t.enabled]), [
      ['agents', 'trg_recruit_license_hire', 'O'], ['applications', 'trg_recruit_license_application', 'O'],
      ['deals', 'stamp_policy_repost_chargeback', 'O'],
    ]);
  });
  await check('negative control: the original stamp replaces every supplied chargeback date with now()', async () => {
    assert.deepEqual(pick(stampBefore, STAMP_KEEPS), Object.fromEntries(Object.keys(STAMP_KEEPS).map(k => [k, 'now'])));
  });
  await check('negative control: the original alert calls a team member with no application "Galaxy hire"', async () => {
    for (const name of Object.keys(ALERT_NAMES)) {
      assert.equal(ownerAlert(alertsBefore[name])?.subject, 'License reported: Galaxy hire', name);
    }
  });
  // The same people, committed once on the original function: the alerts already
  // sent without a name, which production proof statement 3 replays.
  for (const run of Object.values(scenarios(500))) await run();

  // =========================================================================
  // The fix, applied twice.
  // =========================================================================
  const fix = await read(FIX);
  await check('the migration replaces two function bodies and nothing else', async () => {
    const statements = fix.split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n')
      .split(/\$\$;\s*$/m).map(s => s.trim()).filter(Boolean);
    assert.equal(statements.length, 2);
    for (const statement of statements) assert.match(statement, /^create or replace function public\.\w+\(/);
  });
  if (WITHOUT_FIX) console.log('--without-fix: the migration is NOT applied; the checks below run on the original definitions.');
  else { await db.exec(fix); await db.exec(fix); }
  const stampAfter = await stampOutcomes();
  const alertsAfter = await alerts(100);

  await check('a chargeback date supplied with the write is kept (insert, update on each status column, upsert, re-entry)', async () => {
    assert.deepEqual(pick(stampAfter, STAMP_KEEPS), STAMP_KEEPS);
  });
  await check('a missing date is still stamped now, and a date left by an earlier chargeback still restarts the clock', async () => {
    assert.deepEqual(pick(stampBefore, STAMP_UNCHANGED), STAMP_UNCHANGED, 'on the original definition');
    assert.deepEqual(pick(stampAfter, STAMP_UNCHANGED), STAMP_UNCHANGED, 'after the fix');
  });
  await check('the owner alert names a team member with no application: profile, then login profile, then agent row', async () => {
    for (const [name, person] of Object.entries(ALERT_NAMES)) {
      const row = ownerAlert(alertsAfter[name]);
      assert.equal(row?.subject, `License reported: ${person.replace(/[\r\n]+/g, ' ')}`, name);
      assert(row.body_text.startsWith(`${person} reported a license. Verify it in Galaxy before contracting.`), name);
      assert(row.body_html.startsWith(`<p>${htmlEscape(person)} reported a license.`), name);
    }
    const unsafe = ownerAlert(alertsAfter.teamUnsafeName);
    assert(!/[\r\n]/.test(unsafe.subject) && !unsafe.body_html.includes('<b>'), 'a profile name cannot break the subject line or inject HTML');
  });
  await check('who receives what is unchanged: same rows, recipients, keys, status and metadata in every scenario', async () => {
    for (const name of Object.keys(alertsBefore)) {
      assert(alertsBefore[name].length > 0, `${name} produced an alert`);
      assert.deepEqual(withoutWording(alertsAfter[name]), withoutWording(alertsBefore[name]), name);
      const others = rows => rows.filter(r => r.kind !== 'recruit_license_owner');
      assert.deepEqual(others(alertsAfter[name]), others(alertsBefore[name]), `${name}: emails to the applicant`);
      assert.equal(ownerAlert(alertsAfter[name]).recipient_user_id, owner, name);
      assert.equal(alertsAfter[name].filter(r => r.kind === 'recruit_license_owner').length, 1, name);
    }
    // Swapping the resolved name back for the generic label reproduces the original message exactly.
    for (const [name, person] of Object.entries(ALERT_NAMES)) {
      const before = ownerAlert(alertsBefore[name]), after = ownerAlert(alertsAfter[name]);
      assert.equal(after.subject.replace(person.replace(/[\r\n]+/g, ' '), 'Galaxy hire'), before.subject, name);
      assert.equal(after.body_text.replace(person, 'Galaxy hire'), before.body_text, name);
      assert.equal(after.body_html.replace(htmlEscape(person), 'Galaxy hire'), before.body_html, name);
      if (name.startsWith('team')) assert.equal(alertsAfter[name].length, 1, `${name}: a team member with no application still gets no email of their own`);
    }
  });
  await check('an application name still wins, the applicant emails are untouched, and no name on file stays "Galaxy hire"', async () => {
    for (const [name, person] of Object.entries(ALERTS_UNCHANGED)) {
      assert.deepEqual(alertsAfter[name], alertsBefore[name], name);
      assert(ownerAlert(alertsAfter[name]).subject.endsWith(`: ${person}`), name);
    }
    assert.deepEqual(alertsAfter.applicantOnly.map(r => r.kind), ['recruit_license_call', 'recruit_license_owner']);
    assert.deepEqual(alertsAfter.applicantVerifiedHire.map(r => r.kind), ['recruit_license_contracting', 'recruit_license_owner']);
    assert.equal(ownerAlert(alertsAfter.applicantVerifiedHire).subject, 'License verified: Pat Applicant');
  });
  await check('applied twice: owner, grants, definer setting, search_path and triggers are exactly as before', async () => {
    const functionsAfter = await proof(1);
    assert.deepEqual(functionsAfter.map(f => f.body), ['fixed', 'fixed'], 'production proof statement 1 recognises both new bodies');
    assert.deepEqual(functionsAfter.map(({ body, ...rest }) => rest), functionsBefore.map(({ body, ...rest }) => rest));
    assert.deepEqual(await proof(2), triggersBefore);
  });
  await check('production proof statement 3 replays the new rule over alerts already sent without a name', async () => {
    const replay = Object.fromEntries((await proof(3)).map(r => [r.agent_id ?? r.application_id, r]));
    const sent = { 502: 'Naseem Fixture', 505: 'Arie Fixture', 506: 'Dana Fixture', 510: 'Profile Fixture', 512: 'Row Fixture', 518: 'Hired Fixture' };
    for (const [n, person] of Object.entries(sent)) {
      assert.equal(replay[id(n)]?.subject_sent, 'License reported: Galaxy hire', `agent ${n}`);
      assert.equal(replay[id(n)].name_under_new_rule, person, `agent ${n}`);
    }
    assert.equal(replay[id(515)].name_under_new_rule, 'Galaxy hire', 'no name on file anywhere');
    assert.equal(replay[id(521)].name_under_new_rule, 'Pat Applicant', 'an application name is replayed as sent');
    assert.equal(replay[id(521)].subject_sent, 'License reported: Pat Applicant');
  });
  await check('current-main Galaxy booking links survive the fix in either migration order', async () => {
    const body = async () => (await query("select prosrc from pg_proc where oid = 'public.fn_recruit_license_handoff(uuid,uuid,boolean)'::regprocedure")).rows[0].prosrc;
    const before = await body();
    assert(before.includes("v_call constant text := 'https://galaxyfinancial.org/booking/licensed-call'"));
    assert(!before.includes('https://calendly.com/apexfinancialempire/licensed-prospect-call-clone'));
    await db.exec(bookingMigration);
    assert.equal(await body(), before, 'fresh replay and already-deployed-main upgrade converge');
  });
  if (!WITHOUT_FIX) await check(`the newest handoff (${HANDOFF_LATEST}) sends exactly what the fix sends while the Keep card is off`, async () => {
    const latest = (await read(HANDOFF_LATEST)).match(/create or replace function public\.fn_recruit_license_handoff\([\s\S]*?\bas (\$\w*\$)[\s\S]*?\1\s*;/i)?.[0];
    assert(latest, `${HANDOFF_LATEST} no longer defines fn_recruit_license_handoff`);
    const gate = answer => db.exec(`create schema if not exists galaxy_operations;
      create or replace function galaxy_operations.keep_no_call_ask(uuid, uuid) returns boolean language sql stable as $k$select ${answer}$k$;`);
    await gate(false);
    await db.exec(latest);
    assert.deepEqual(await alerts(100), alertsAfter);
    // Control: with the gate on, the owner alert stays and the applicant's email does not go.
    await gate(true);
    const gated = await alerts(100);
    assert.deepEqual(gated.applicantOnly.map(r => r.kind), ['recruit_license_owner']);
    assert.deepEqual(gated.applicantVerifiedHire.map(r => r.kind), ['recruit_license_owner']);
    await gate(false);
  });
  await check('this test runs against the newest definition of both functions', async () => {
    const files = (await readdir(MIGRATIONS)).filter(name => name.endsWith('.sql')).sort();
    for (const [fn, newest] of [['stamp_policy_repost_chargeback', FIX], ['fn_recruit_license_handoff', HANDOFF_LATEST]]) {
      for (const name of files.filter(f => f > newest)) {
        assert(!new RegExp(`create\\s+(or\\s+replace\\s+)?function\\s+public\\.${fn}\\s*\\(`, 'i').test(await read(name)),
          `${name} redefines public.${fn}. Carry the rule forward and point this test at that migration, so the checks above keep running against what is live. Statement 1 of the production proof recognises the bodies of ${FIX} by md5: update or retire it in the same change.`);
      }
    }
  });

  console.log(failed
    ? `Chargeback date and license alert name: ${failed} of ${passed + failed} isolated PostgreSQL checks FAILED.`
    : `Chargeback date and license alert name: ${passed} isolated PostgreSQL checks passed.`);
  if (failed) process.exitCode = 1;
} finally { await db.close(); }
