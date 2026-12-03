/** Synthetic PostgreSQL fixture for the recovery queue follow-up: the real case
 * migrations, then the due-count function and the daily overdue sweep applied twice.
 * No production data, credentials, notifications or network calls.
 * Run: PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-client-service-followup.mjs
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to the existing isolated PostgreSQL runtime.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const read = name => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const FOLLOWUP = '20261203034300_client_recovery_due_count_and_daily_sweep.sql';
const JOB = 'galaxy-open-overdue-recovery-cases';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Auth users. The owner is whoever fn_recruit_sam_user_id() returns.
const U = { owner: id(1), ana: id(2), ben: id(3), idle: id(4), off: id(5), gone: id(6), fired: id(7), stranger: id(8) };
// Agent rows. `nologin` has no auth user at all.
const A = { owner: id(101), ana: id(102), ben: id(103), off: id(105), gone: id(106), fired: id(107), nologin: id(108) };

const query = (sql, args = []) => db.query(sql, args);
const scalar = async (sql, args = []) => (await query(sql, args)).rows[0]?.v;
const reset = async () => { await db.exec('reset role'); await query("select set_config('test.uid','',false)"); };
async function as(uid, role = 'authenticated') {
  await reset(); await query("select set_config('test.uid',$1,false)", [uid ?? '']);
  await db.exec(`set role ${role}`);
}
async function dueCount(uid, role = 'authenticated') {
  await as(uid, role);
  try { return await scalar('select public.client_service_due_count() as v'); } finally { await reset(); }
}
async function denied(run, code = '42501') {
  await assert.rejects(run, e => { assert.equal(e.code, code, e.message); return true; });
  await reset();
}
const sweep = async (limit) => {
  await reset();
  return limit === undefined
    ? scalar('select public.client_service_open_overdue_cases() as v')
    : scalar('select public.client_service_open_overdue_cases($1) as v', [limit]);
};
const casesFor = deal => scalar('select count(*)::int as v from public.client_service_cases where deal_id=$1', [deal]);
const totalCases = () => scalar('select count(*)::int as v from public.client_service_cases');
let checks = 0;
async function check(label, run) { await run(); checks++; console.log(`PASS ${label}`); }

let dealNumber = 1000;
/** Insert one deal. `through` says how the owner is tied to it: manager, submitter or none. */
async function deal({ agent = A.ana, status = 'Issued, Not Paid', age = '8 days', through = 'manager', duplicateOf = null, phone = '6025550100' } = {}) {
  const deal_id = id(++dealNumber);
  await query(`insert into public.deals(id,agent_id,client_first_name,client_last_name,client_phone,policy_status_standard,
      posted_at,duplicate_of_deal_id,manager_id,submitted_by_user_id)
    values ($1,$2,'Synthetic',$3,$4,$5,now()-$6::interval,$7,$8,$9)`,
    [deal_id, agent, `Client ${dealNumber}`, phone, status, age, duplicateOf,
      through === 'manager' ? A.owner : null, through === 'submitter' ? U.owner : null]);
  return deal_id;
}

await db.exec(`
  do $$ begin
    if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
  end $$;
  create schema auth;
  create table auth.users(id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
  grant usage on schema auth to anon, authenticated, service_role;
  insert into auth.users select unnest(array['${Object.values(U).join("','")}']::uuid[]);
  create function public.fn_recruit_sam_user_id() returns uuid language sql stable as $$select '${U.owner}'::uuid$$;
  create table public.agents(id uuid primary key, user_id uuid, display_name text, status text not null default 'active',
    is_inactive boolean, is_deactivated boolean);
  insert into public.agents(id,user_id,display_name,status,is_inactive,is_deactivated) values
    ('${A.owner}','${U.owner}','Owner','active',false,false),
    ('${A.ana}','${U.ana}','Ana Producer','active',false,false),
    ('${A.ben}','${U.ben}','Ben Producer','active',null,null),
    ('${A.off}','${U.off}','Switched Off','active',true,false),
    ('${A.gone}','${U.gone}','Deactivated','active',false,true),
    ('${A.fired}','${U.fired}','Terminated','terminated',false,false),
    ('${A.nologin}',null,'No Login','active',false,false);
  create table public.carriers(id uuid primary key, name text);
  create table public.deals(id uuid primary key, agent_id uuid, carrier_id uuid, client_first_name text, client_last_name text,
    client_phone text, policy_status_standard text, posted_at timestamptz, duplicate_of_deal_id uuid, manager_id uuid,
    submitted_by_user_id uuid);
  -- Records what the migration schedules, so the job can be inspected without pg_cron.
  create schema cron;
  create table cron.job(jobid bigserial primary key, jobname text unique not null, schedule text not null, command text not null);
  create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint language sql as $$
    insert into cron.job(jobname,schedule,command) values (p_name,p_schedule,p_command)
    on conflict (jobname) do update set schedule=excluded.schedule, command=excluded.command returning jobid
  $$;
  insert into cron.job(jobname,schedule,command) values ('another-team-job','17 5-11 * * *','select 1');
`);

// One through-owner deal is already overdue when the original one-time seed runs.
const seeded = await deal({ agent: A.ana, age: '30 days' });
await db.exec(await read('20261130093000_client_service_cases.sql'));
await db.exec(await read('20261130120000_client_recovery_oversight.sql'));
assert.equal(await casesFor(seeded), 1, 'the original seed opens the pre-existing overdue case');

const followup = await read(FOLLOWUP);
await db.exec(followup);
await db.exec(followup);

await check('the migration applies twice and schedules exactly one nightly job without touching another', async () => {
  const jobs = (await query('select jobname,schedule,command from cron.job order by jobname')).rows;
  assert.deepEqual(jobs.map(j => j.jobname), ['another-team-job', JOB]);
  assert.deepEqual(jobs[0], { jobname: 'another-team-job', schedule: '17 5-11 * * *', command: 'select 1' });
  // 10:58 UTC is 03:58 America/Phoenix, once a day.
  assert.equal(jobs[1].schedule, '58 10 * * *');
  assert.match(jobs[1].command, /set statement_timeout = '20s';/);
  assert.match(jobs[1].command, /set lock_timeout = '2s';/);
  assert.match(jobs[1].command, /select public\.client_service_open_overdue_cases\(100\);$/);
});

await check('the case tables stay closed and only the intended roles can call each function', async () => {
  const can = (role, fn) => scalar(`select has_function_privilege('${role}','public.${fn}','EXECUTE') as v`);
  assert.equal(await can('anon', 'client_service_due_count()'), false);
  assert.equal(await can('authenticated', 'client_service_due_count()'), true);
  assert.equal(await can('anon', 'client_service_open_overdue_cases(integer)'), false);
  assert.equal(await can('authenticated', 'client_service_open_overdue_cases(integer)'), false);
  assert.equal(await can('service_role', 'client_service_open_overdue_cases(integer)'), true);
  for (const table of ['client_service_cases', 'client_service_bookings']) {
    assert.equal(await scalar(`select has_table_privilege('authenticated','public.${table}','SELECT') as v`), false);
  }
  await as(U.ana);
  await denied(() => query('select count(*) from public.client_service_cases'));
  await as(U.ana);
  await denied(() => query('select public.client_service_open_overdue_cases(1)'));
  await as(null, 'anon');
  await denied(() => query('select public.client_service_due_count()'));
});

await check('opening a case notifies nobody: no trigger on the case tables and no delivery call in the migration', async () => {
  assert.equal(await scalar(`select count(*)::int as v from pg_trigger
    where tgrelid in ('public.client_service_cases'::regclass,'public.client_service_bookings'::regclass) and not tgisinternal`), 0);
  const code = followup.replace(/--[^\n]*/g, '');
  assert(!/\b(?:net\.|http_post|pg_notify|dblink|outbox|notification|slack|discord|ntfy|resend|sms|email)/i.test(code));
});

await check('the due count is the caller\'s own: two producers, each sees only their cases', async () => {
  await reset();
  assert.equal(await dueCount(U.ana), 1, 'Ana holds the one seeded case, due at once');
  assert.equal(await dueCount(U.ben), 0);
  const insert = (owner, due, status = 'open') => scalar(`insert into public.client_service_cases(owner_user_id,intent,source,status,due_at)
    values ($1,'policy','callback',$2,now()+$3::interval) returning id as v`, [owner, status, due]);
  await insert(U.ana, '-1 hour');                       // due
  await insert(U.ana, '-2 days', 'waiting_carrier');    // due, still open
  await insert(U.ana, '2 days');                        // not due yet
  await insert(U.ana, '-1 hour', 'resolved');           // finished
  await insert(U.ana, '-1 hour', 'paid_active');        // finished
  await insert(U.ana, '-1 hour', 'closed');             // finished
  const booked = await insert(U.ana, '-1 hour');        // due time passed, but a booking is still ahead
  await query(`insert into public.client_service_bookings(invitee_uri,event_uri,event_type_uri,case_id,scheduled_at)
    values ('fixture-invitee','fixture-event','fixture-type',$1,now()+interval '1 day')`, [booked]);
  const canceled = await insert(U.ana, '-1 hour');      // its only booking was canceled, so it is due
  await query(`insert into public.client_service_bookings(invitee_uri,event_uri,event_type_uri,case_id,scheduled_at,canceled_at)
    values ('fixture-canceled','fixture-event','fixture-type',$1,now()+interval '1 day',now())`, [canceled]);
  await insert(U.ben, '-1 hour');
  await insert(U.ben, '-3 hours', 'waiting_client');
  assert.equal(await dueCount(U.ana), 4);
  assert.equal(await dueCount(U.ben), 2);
  assert.equal(await dueCount(U.stranger), 0, 'a signed-in person with no cases has zero due');
  // The banner number must equal the worklist's "Due now" filter for the same person.
  await reset();
  const list = await scalar('select public.client_service_list($1) as v', [U.ana]);
  const now = Date.now();
  const upcoming = c => Boolean(c.booking && !c.booking.canceled_at && !c.booking.no_show && Date.parse(c.booking.scheduled_at) >= now);
  assert.equal(list.cases.filter(c => Date.parse(c.due_at) <= now && !upcoming(c)).length, 4);
});

await check('with no signed-in caller the due count is unknown, never zero', async () => {
  assert.equal(await dueCount(null), null);
  assert.equal(await dueCount(null, 'service_role'), null);
});

// Deals for the sweep. Everything below is posted after the one-time seed ran.
const before = await (async () => { await reset(); return totalCases(); })();
const D = {
  managed: await deal({ agent: A.ana, status: 'Issued, Not Paid', age: '8 days', through: 'manager' }),
  submitted: await deal({ agent: A.ben, status: 'Pending', age: '9 days', through: 'submitter' }),
  approved: await deal({ agent: A.ben, status: 'Approved', age: '40 days' }),
  review: await deal({ agent: A.ana, status: 'In Review', age: '7 days 1 minute' }),
  lapse: await deal({ agent: A.ben, status: 'Lapse Pending', age: '1 hour' }),
};
const N = {
  young: await deal({ agent: A.ana, age: '6 days 23 hours' }),
  active: await deal({ agent: A.ana, status: 'Active', age: '60 days' }),
  unrelated: await deal({ agent: A.ana, through: 'none' }),
  ownersOwn: await deal({ agent: A.owner, through: 'submitter' }),
  duplicate: await deal({ agent: A.ana, duplicateOf: seeded }),
  noLogin: await deal({ agent: A.nologin }),
  switchedOff: await deal({ agent: A.off }),
  deactivated: await deal({ agent: A.gone, status: 'Lapse Pending', age: '1 hour' }),
  terminated: await deal({ agent: A.fired }),
};

await check('a limit of one opens exactly one case, Lapse Pending first', async () => {
  assert.equal(await sweep(1), 1);
  assert.equal(await casesFor(D.lapse), 1);
  assert.equal(await totalCases(), before + 1);
  assert.equal(await sweep(0), 1, 'a limit below one still means one, never unbounded');
  assert.equal(await casesFor(D.approved), 1, 'then the oldest posted');
  assert.equal(await sweep(null), 3, 'a null limit falls back to the default');
});

await check('every overdue deal has exactly one case and a second run opens none', async () => {
  assert.equal(await sweep(), 0);
  assert.equal(await sweep(), 0);
  for (const [name, deal_id] of Object.entries(D)) assert.equal(await casesFor(deal_id), 1, name);
  assert.equal(await totalCases(), before + Object.keys(D).length);
  assert.equal(await casesFor(seeded), 1, 'the case the original seed opened is not duplicated');
});

await check('deals outside the rule, and producers who cannot work a case, get none', async () => {
  for (const [name, deal_id] of Object.entries(N)) assert.equal(await casesFor(deal_id), 0, name);
});

await check('a swept case belongs to the writing producer, is due at once and carries no evidence', async () => {
  const row = async deal_id => (await query(`select owner_user_id,intent,source,status,first_name,phone,evidence,evidence_at,
    due_at<=now() as due from public.client_service_cases where deal_id=$1`, [deal_id])).rows[0];
  const managed = await row(D.managed);
  assert.deepEqual({ ...managed, first_name: managed.first_name.replace(/\d+$/, 'N') }, { owner_user_id: U.ana, intent: 'application',
    source: 'deal', status: 'open', first_name: 'Synthetic Client N', phone: '6025550100', evidence: null, evidence_at: null, due: true });
  assert.equal((await row(D.submitted)).owner_user_id, U.ben);
  assert.equal((await row(D.lapse)).intent, 'policy');
  // The producers now see those cases in their own due count, and in nobody else's.
  assert.equal(await dueCount(U.ana), 4 + 2);
  assert.equal(await dueCount(U.ben), 2 + 3);
  assert.equal(await dueCount(U.owner), 0);
});

await check('a deal that becomes overdue later is picked up by the next run, once', async () => {
  await reset();
  await query("update public.deals set posted_at=now()-interval '7 days 1 hour' where id=$1", [N.young]);
  assert.equal(await sweep(), 1);
  assert.equal(await casesFor(N.young), 1);
  assert.equal(await sweep(), 0);
  assert.equal(await casesFor(N.young), 1);
});

await check('a case a producer already opened by hand, worked or closed is never reopened or duplicated', async () => {
  await reset();
  const byHand = await deal({ agent: A.ana, age: '5 days' });
  const opened = await scalar('select public.client_service_claim_deal($1,$2) as v', [U.ana, byHand]);
  await query("update public.client_service_cases set status='closed',evidence='Carrier confirmed withdrawn',evidence_at=now() where id=$1", [opened]);
  await query("update public.deals set posted_at=now()-interval '20 days' where id=$1", [byHand]);
  assert.equal(await sweep(), 0);
  assert.equal(await casesFor(byHand), 1);
  assert.equal(await scalar('select status as v from public.client_service_cases where id=$1', [opened]), 'closed');
});

await check('a producer who is switched back on gets their overdue case on the next run', async () => {
  await reset();
  await query('update public.agents set is_inactive=false where id=$1', [A.off]);
  assert.equal(await sweep(), 1);
  assert.equal(await scalar('select owner_user_id as v from public.client_service_cases where deal_id=$1', [N.switchedOff]), U.off);
  assert.equal(await dueCount(U.off), 1);
});

await reset();
await db.close();
console.log(`Client service follow-up SQL passed ${checks} checks: scoped due count, bounded idempotent sweep, one nightly job, no notification path.`);
