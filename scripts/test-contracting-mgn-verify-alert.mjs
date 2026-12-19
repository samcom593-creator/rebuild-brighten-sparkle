// Disposable PostgreSQL regression: the daily contracting reminder names the MGN verification hold.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-contracting-mgn-verify-alert.mjs
//
// 2026-12-19 live: 11 Ethos requests sat in manual_review (hold 'contract_profile', "MGN Agent Hub profile needs
// verification"), yet the 15:00 UTC reminder told the owner those hires had "no contracting record on file" and to
// mark carriers, which cannot clear the hold. Checks run the real function from the migration:
//   a hire held for MGN verification gets an alert that says so and links /dashboard/contracts;
//   a hire with no record keeps the existing alert and hire-clock link;
//   each checkpoint points at the alert that named that hire;
//   a hire whose hold already cleared is not listed as waiting on MGN;
//   only MGN holds due: one alert, no empty "no contracting record" alert;
//   nothing due: no alert at all.
// Mutant: the live function before this migration lists the MGN hire under "no contracting record" and must fail.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const files = await readdir(new URL('supabase/migrations/', root));
const migration = await readFile(new URL(`supabase/migrations/${files.find(f => f.endsWith('_contracting_mgn_verify_alert.sql'))}`, root), 'utf8');
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [MGN, NOREC, CLEARED] = [1, 2, 3].map(uid);

const pick = (re, label) => { const m = migration.match(re); assert.ok(m, `${label} not found in migration`); return m[0]; };
const helper = pick(/create or replace function galaxy_operations\.contract_profile_hold_waiting\([\s\S]*?\n\$\$;/i, 'helper');
const alertFn = pick(/create or replace function public\.fn_onboarding_contracting_stalled_alert\(\)[\s\S]*?\$function\$;/i, 'alert fn');
// The function as it was live before 2026-12-19 (one alert for everyone due).
const oldFn = `create or replace function public.fn_onboarding_contracting_stalled_alert() returns void language plpgsql as $f$
declare v_anchor timestamptz; v_required text[]; v_n int; v_list text; v_alert uuid;
begin
  perform public.fn_contracting_stalled_settle();
  v_anchor := now(); v_required := public.fn_contracting_required_carriers();
  select count(*), string_agg(d.first_name || ' (day ' || d.days_since_hire || ')', ', ' order by d.days_since_hire desc, d.first_name)
    into v_n, v_list from public.fn_contracting_stalled_due(v_anchor) d;
  if coalesce(v_n, 0) = 0 then return; end if;
  insert into public.bot_alerts (source, event_type, severity, subject, body, sms_body, channels, action_link)
  values ('onboarding', 'contracting_stalled', 'critical', v_n || ' licensed hires: no contracting record on file',
    'No contracting record on file for: ' || v_list || '.', 'x', array['ntfy','email'], 'https://apex-financial.org/dashboard/team?view=hire-clock')
  returning id into v_alert;
  insert into public.contracting_stalled_checkpoints (agent_id, checkpoint, crossed_at, bot_alert_id, attempts, queued_at)
  select d.agent_id, d.checkpoint, d.crossed_at, v_alert, 1, now() from public.fn_contracting_stalled_due(v_anchor) d
  on conflict (agent_id, checkpoint) do update set bot_alert_id = excluded.bot_alert_id;
end $f$;`;

async function fresh(fn, due) {
  const db = new PGlite();
  await db.exec(`
  create schema galaxy_operations;
  create table public.system_settings(key text primary key, value text);
  create function public.fn_contracting_stalled_settle() returns void language sql as $$ select $$;
  create function public.fn_contracting_required_carriers() returns text[] language sql as $$ select '{}'::text[] $$;
  create table public.due(agent_id uuid, checkpoint smallint, crossed_at timestamptz, first_name text, days_since_hire int);
  create function public.fn_contracting_stalled_due(p_anchor timestamptz)
    returns table(agent_id uuid, checkpoint smallint, crossed_at timestamptz, first_name text, days_since_hire integer)
    language sql stable as $$ select * from public.due $$;
  create table public.contracting_intakes(id uuid primary key default gen_random_uuid(), agent_id uuid);
  create table public.contracting_intake_deliveries(intake_id uuid, destination text, state text, receipt jsonb);
  insert into public.contracting_intakes(agent_id) values ('${MGN}'), ('${CLEARED}');
  insert into public.contracting_intake_deliveries select id, 'ethos_sheet', 'manual_review', '{"hold":"contract_profile"}' from public.contracting_intakes;
  -- the hold is still live for MGN; CLEARED was verified a minute ago (the 10-minute resume has not run yet)
  create function public.contract_ethos_profile_hold(p uuid) returns text language sql stable as
    $$ select case when i.agent_id = '${MGN}'::uuid then 'MGN Agent Hub profile needs verification' end from public.contracting_intakes i where i.id = p $$;
  create table public.bot_alerts(id uuid primary key default gen_random_uuid(), source text, event_type text, severity text,
    subject text, body text, sms_body text, channels text[], action_link text, created_at timestamptz default now());
  create table public.contracting_stalled_checkpoints(agent_id uuid, checkpoint smallint, crossed_at timestamptz, bot_alert_id uuid,
    attempts int, queued_at timestamptz, expired_at timestamptz, delivered_at timestamptz, primary key (agent_id, checkpoint));
  `);
  for (const [a, n, d] of due) await db.query(`insert into public.due values ($1, 3, now(), $2, $3)`, [a, n, d]);
  await db.exec(helper);
  await db.exec(fn.replace(/^revoke[^\n]*\n|^grant[^\n]*\n/gm, ''));
  await db.exec('select public.fn_onboarding_contracting_stalled_alert()');
  return db;
}
const rows = async (db, sql) => (await db.query(sql)).rows;

async function checks(fn) {
  {
    const db = await fresh(fn, [[MGN, 'Mia', 9], [NOREC, 'Ned', 7], [CLEARED, 'Cal', 3]]);
    const alerts = await rows(db, 'select event_type, subject, body, action_link from public.bot_alerts order by event_type');
    const mgn = alerts.find(a => a.event_type === 'contracting_mgn_verify');
    const old = alerts.find(a => a.event_type === 'contracting_stalled');
    assert.ok(mgn, 'the hire held for MGN verification gets its own alert');
    assert.match(mgn.body, /Mia \(day 9\)/);
    assert.match(mgn.body, /Verify MGN profile/);
    assert.equal(mgn.action_link, 'https://apex-financial.org/dashboard/contracts');
    assert.doesNotMatch(mgn.body, /Cal|Ned/, 'a cleared hold and a missing record are not listed as MGN waits');
    assert.match(old.body, /Ned \(day 7\)/);
    assert.match(old.body, /Cal \(day 3\)/, 'a hold that already cleared falls back to the existing alert');
    assert.doesNotMatch(old.body, /Mia/, 'the MGN hire is not told "no contracting record"');
    const cps = await rows(db, `select c.agent_id, b.event_type from public.contracting_stalled_checkpoints c join public.bot_alerts b on b.id = c.bot_alert_id order by 1`);
    assert.deepEqual(cps.map(c => c.event_type), ['contracting_mgn_verify', 'contracting_stalled', 'contracting_stalled'],
      'each checkpoint points at the alert that named that hire');
  }
  {
    const db = await fresh(fn, [[MGN, 'Mia', 3]]);
    const alerts = await rows(db, 'select event_type from public.bot_alerts');
    assert.deepEqual(alerts.map(a => a.event_type), ['contracting_mgn_verify'], 'only MGN holds due: one alert, no empty one');
    assert.equal((await rows(db, 'select count(*)::int c from public.contracting_stalled_checkpoints where bot_alert_id is not null'))[0].c, 1);
  }
  {
    const db = await fresh(fn, []);
    assert.equal((await rows(db, 'select count(*)::int c from public.bot_alerts'))[0].c, 0, 'nothing due: no alert');
  }
}

await checks(alertFn);
await assert.rejects(checks(oldFn), /own alert|no contracting record/, 'the pre-fix function must fail');
console.log('contracting MGN verify alert: 3 scenarios pass; the pre-fix function fails');
