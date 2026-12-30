// Disposable PostgreSQL regression: the "no deal on 2 weekdays" Monday put-back.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-no-sale-restore.mjs
//
// 2026-12-14 the Monday put-back crashed because one agent on last week's list had left: giving their pack
// back raised "This agent is no longer eligible for new leads" and rolled back the whole run. It crashed
// every night after, so 19 agents stayed off free leads all week and nobody new was taken off.
// The clock is pinned to Thu 2026-12-17 23:45 Central (the nightly run), counted days Mon-Thu.
// Checks: the old function fails on the same data; the new one puts back the two who are still here,
// closes out the one who left (leads stay in the pool, hold ends), notes an unexpected failure and carries
// on, still takes off a holder with no deal Mon-Thu, and does not take back off the agents whose put-back
// came late (those days were spent off free leads by our fault). A mutant without that rule must fail.
// An agent paused for a lead review cannot take leads either, but has not left: the row stays open with a note
// (put back on a later night once the review is released). A mutant that closes them out as left must fail.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const files = await readdir(new URL('supabase/migrations/', root));
const named = (suffix) => readFile(new URL(`supabase/migrations/${files.find(f => f.endsWith(suffix))}`, root), 'utf8');
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const SAM = '71826bba-5577-4810-a226-1f6f2ad5288a';
const [G1, DEP, G2, ODD, REV, H1, H2] = [1, 2, 3, 4, 5, 11, 12].map(uid);
const NOW = '2026-12-18 05:45:00+00';

const sweepOf = (sql) => {
  const m = sql.match(/create or replace function galaxy_operations\.no_sale_sweep\([\s\S]*?\nend \$\$;/i);
  assert.ok(m, 'no_sale_sweep not found');
  return m[0].replaceAll('now()', 'public.test_now()');
};
const oldSweep = sweepOf(await named('_no_sale_two_weekdays.sql'));
const migration = await named('_no_sale_restore_one_at_a_time.sql');
const newSweep = sweepOf(migration);
const fairness = /\n\s*-- a day spent off free leads[\s\S]*?'America\/Chicago'\)\)\n/;
assert.match(newSweep, fairness, 'fairness clause not found');
const noFairness = newSweep.replace(fairness, '\n');
const reviewBranch = /if galaxy_operations\.fresh_lead_allocation_paused\(r\.user_id\) then[\s\S]*?\n\s*elsif not /;
assert.match(newSweep, reviewBranch, 'lead review branch not found');
const reviewAsLeft = newSweep.replace(reviewBranch, 'if not ');

async function fresh(sweep, alterCol = true) {
  const db = new PGlite();
  await db.exec(`
  create schema galaxy_operations;
  create function public.test_now() returns timestamptz language sql stable as $$ select timestamptz '${NOW}' $$;
  create table public.system_settings(key text primary key, value text);
  create table public.agents(id uuid primary key default gen_random_uuid(), user_id uuid, display_name text);
  insert into public.agents(user_id, display_name) values
    ('${G1}','Gee One'),('${DEP}','Left'),('${G2}','Gee Two'),('${ODD}','Odd'),('${REV}','On Review'),('${H1}','Holder One'),('${H2}','Holder Two'),('${SAM}','Sam');
  create table public.v_production_canonical(agent_id uuid, posted_date date, origin text);
  create table public.v_agent_canonical_map(agent_id uuid, canonical_agent_id uuid);
  -- Holder Two sold Mon, Tue, Wed; nobody else sold
  insert into public.v_production_canonical select a.id, d, null from public.agents a,
    unnest(array['2026-12-14','2026-12-15','2026-12-16']::date[]) d where a.user_id = '${H2}';
  create table public.lead_bundle_grants(id bigserial primary key, user_id uuid, revoked_at timestamptz);
  create table public.lead_agent_holds(id bigserial primary key, user_id uuid, reason text, lifted_at timestamptz);
  create table galaxy_operations.lead_removal_runs(id bigserial primary key, user_id uuid, reason text, restored_at timestamptz);
  create table galaxy_operations.no_sale_removals(id bigint generated always as identity primary key, user_id uuid not null,
    week_start date not null, missed_days date[] not null, run_id bigint not null, removed_at timestamptz default now(),
    restored_at timestamptz, unique (user_id, week_start));
  create function galaxy_operations.fresh_lead_allocation_paused(p uuid) returns boolean language sql stable as
    $$ select p = '${REV}'::uuid $$;
  create function galaxy_operations.lead_recipient_available(p uuid) returns boolean language sql stable as
    $$ select p not in ('${DEP}'::uuid, '${REV}'::uuid) $$;
  -- production guard on lead_bundle_grants: no leads to someone who has left
  create function galaxy_operations.guard() returns trigger language plpgsql as $$ begin
    if new.revoked_at is null and not galaxy_operations.lead_recipient_available(new.user_id) then
      raise exception 'This agent is no longer eligible for new leads. Choose an active agent.' using errcode = '22023';
    end if; return new; end $$;
  create trigger guard before insert or update on public.lead_bundle_grants for each row execute function galaxy_operations.guard();
  create function galaxy_operations.lead_removal_restore(p_run bigint) returns jsonb language plpgsql as $$
  declare r galaxy_operations.lead_removal_runs; begin
    select * into r from galaxy_operations.lead_removal_runs where id = p_run;
    if r.user_id = '${ODD}'::uuid then raise exception 'pack is locked'; end if;
    update public.lead_bundle_grants set revoked_at = null where user_id = r.user_id;
    update public.lead_agent_holds set lifted_at = now() where user_id = r.user_id and lifted_at is null and reason = r.reason;
    update galaxy_operations.lead_removal_runs set restored_at = now() where id = p_run;
    return '{}'; end $$;
  create function galaxy_operations.lead_remove_all_as(p_user uuid, p_reason text, p_note text, p_kind text) returns jsonb language plpgsql as $$
  declare v bigint; begin
    update public.lead_bundle_grants set revoked_at = now() where user_id = p_user and revoked_at is null;
    insert into public.lead_agent_holds(user_id, reason) values (p_user, p_reason);
    insert into galaxy_operations.lead_removal_runs(user_id, reason) values (p_user, p_reason) returning id into v;
    return jsonb_build_object('removal_run', v); end $$;
  -- last week: G1, the one who left, G2, Odd, the one now on review were taken off; none put back
  do $$ declare u uuid; v bigint; begin
    foreach u in array array['${G1}','${DEP}','${G2}','${ODD}','${REV}']::uuid[] loop
      insert into public.lead_bundle_grants(user_id, revoked_at) values (u, timestamptz '2026-12-11 05:45+00');
      insert into public.lead_agent_holds(user_id, reason) values (u, 'No deal on 2 weekdays this week. Off free leads until Monday.');
      insert into galaxy_operations.lead_removal_runs(user_id, reason) values (u, 'No deal on 2 weekdays this week. Off free leads until Monday.') returning id into v;
      insert into galaxy_operations.no_sale_removals(user_id, week_start, missed_days, run_id, removed_at)
        values (u, date '2026-12-07', array[date '2026-12-09', date '2026-12-10'], v, timestamptz '2026-12-11 05:45+00');
    end loop; end $$;
  insert into public.lead_bundle_grants(user_id) values ('${H1}'), ('${H2}'), ('${SAM}');
  `);
  if (alterCol) await db.exec(migration.match(/alter table[^;]*;/)[0]);
  await db.exec(sweep);
  return db;
}
const one = async (db, sql) => (await db.query(sql)).rows[0];

// 1. the code live since 12-10 crashes on this data
{
  const db = await fresh(oldSweep, false);
  await assert.rejects(db.query('select galaxy_operations.no_sale_sweep()'), /no longer eligible/);
}

async function checks(sweep) {
  const db = await fresh(sweep);
  const out = (await one(db, 'select galaxy_operations.no_sale_sweep() o')).o;
  const row = (u) => one(db, `select x.restored_at is not null back, x.restore_note note,
      (select count(*)::int from public.lead_agent_holds h where h.user_id = x.user_id and h.lifted_at is null
         and h.reason like 'No deal on % weekdays this week.%' and h.id = (select min(id) from public.lead_agent_holds h2 where h2.user_id = x.user_id)) old_hold,
      (select count(*)::int from public.lead_bundle_grants g where g.user_id = x.user_id and g.revoked_at is null) live_grants
    from galaxy_operations.no_sale_removals x where x.user_id = '${u}' and x.week_start = date '2026-12-07'`);
  for (const u of [G1, G2]) {
    const r = await row(u);
    assert.equal(r.back, true, 'still-here agent put back');
    assert.equal(r.old_hold, 0, 'their hold ended');
    assert.equal(r.live_grants, 1, 'their leads are back');
  }
  const left = await row(DEP);
  assert.equal(left.back, true, 'the agent who left is closed out');
  assert.match(left.note, /left the agency/);
  assert.equal(left.old_hold, 0, 'their hold ended too');
  assert.equal(left.live_grants, 0, 'their leads stay in the pool');
  const odd = await row(ODD);
  assert.equal(odd.back, false, 'an unexpected failure is not marked done');
  assert.match(odd.note, /pack is locked/);
  const rev = await row(REV);
  assert.equal(rev.back, false, 'an agent on lead review is not closed out as left');
  assert.match(rev.note ?? '', /lead review/, 'their row says why it is still open');
  assert.equal(rev.live_grants, 0, 'no leads while the review stands');
  assert.equal(out.waiting_on_review.length, 1);
  assert.equal(out.restored, 2);
  assert.equal(out.closed_left_agency.length, 1);
  assert.equal(out.restore_failed.length, 1);
  const thisWeek = (await db.query(`select a.display_name n from galaxy_operations.no_sale_removals x join public.agents a on a.user_id = x.user_id
      where x.week_start = date '2026-12-14' order by 1`)).rows.map(r => r.n);
  assert.deepEqual(thisWeek, ['Holder One'], 'only the holder with no deal Mon-Thu comes off; late put-backs and Sam stay on');
}

// 2. the fix passes; 3. the mutant without the late-put-back rule fails
await checks(newSweep);
await assert.rejects(checks(noFairness), /their leads are back|only the holder with no deal/, 'mutant without the late put-back rule must fail on the removal check');
await assert.rejects(checks(reviewAsLeft), /not closed out as left/, 'mutant that treats a lead review as leaving must fail');
console.log('no-sale restore: old crashes, fix passes 18 checks, both mutants fail');
