// Disposable PostgreSQL regression: putting a removal back has to last.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-lead-put-back-fresh-count.mjs
//
// 2026-12-09: the 200-lead rule took an agent's leads back while he was dialing. Putting them back
// would have lasted ten minutes at most: the scorecard forgot the removal once it was put back, counted
// all his old work again and the rule cut him at its next run. A put-back now starts a fresh count.
// The rule is unchanged: 200 more worked with no sale from our leads and the leads come back again.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const read = (name) => readFile(new URL(`supabase/migrations/${name}`, root), 'utf8');
const files = await readdir(new URL('supabase/migrations/', root));
const named = (suffix) => read(files.find(f => f.endsWith(suffix)));
const one = async (sql) => (await db.query(sql)).rows[0];
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
// 1 cut by the rule then put back, 2 working under the limit and never removed, 3 removed by the owner then put back, 9 owner
const [CUT, STEADY, HAND, OWNER] = [1, 2, 3, 9].map(uid);
const card = async (u) => one(`select * from galaxy_operations.lead_scorecard() where user_id='${u}'`);
const sweep = async (dry = false) => (await one(`select galaxy_operations.lead_waste_sweep(${dry}) as r`)).r;
const work = (u, n, at) => db.exec(`update public.lead_bundle_items set status='no_answer', status_by='${u}', status_at=${at}
  where id in (select i.id from public.lead_bundle_items i join public.lead_bundle_grants g on g.bundle_id=i.bundle_id
                where g.user_id='${u}' and i.status='new' and i.removed_at is null limit ${n})`);
try {
  await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema galaxy_operations; create schema cron; create schema auth;
  create table cron.job(jobname text primary key, schedule text, command text);
  create function cron.schedule(text,text,text) returns bigint language sql as $$
    insert into cron.job values($1,$2,$3) on conflict(jobname) do update set schedule=excluded.schedule, command=excluded.command returning 1::bigint$$;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create type public.app_role as enum ('admin','agent');
  create table public.user_roles(user_id uuid, role public.app_role);
  create function public.has_role(_user_id uuid, _role public.app_role) returns boolean language sql stable as
    $$ select exists(select 1 from public.user_roles r where r.user_id=_user_id and r.role=_role) $$;
  create table public.call_access_grants(user_id uuid primary key);
  create function public.can_view_sold_calls() returns boolean language sql stable as
    $$ select public.has_role(auth.uid(),'admin') or exists(select 1 from public.call_access_grants g where g.user_id=auth.uid()) $$;
  create table public.agents(id uuid primary key default gen_random_uuid(), user_id uuid, display_name text, canonical_agent_id uuid, created_at timestamptz default now());
  create table public.deals(id uuid primary key default gen_random_uuid(), agent_id uuid, posted_at timestamptz, created_at timestamptz default now(),
    duplicate_of_deal_id uuid, client_phone text, client_first_name text, client_last_name text, tag text);
  create table public.lead_bundles(id uuid primary key default gen_random_uuid(), archived_at timestamptz);
  create table public.lead_bundle_grants(id uuid primary key default gen_random_uuid(), bundle_id uuid, user_id uuid, granted_at timestamptz default now() - interval '20 days', revoked_at timestamptz, revoked_by uuid);
  create table public.lead_bundle_items(id uuid primary key default gen_random_uuid(), bundle_id uuid, phone10 text, first_name text, last_name text,
    status text default 'new', status_at timestamptz, status_by uuid, removed_at timestamptz);
  create table public.lead_bundle_events(id bigserial primary key, bundle_id uuid, item_id uuid, user_id uuid, actor uuid, action text, detail jsonb, at timestamptz default now());
  create table public.lead_agent_holds(id uuid primary key default gen_random_uuid(), user_id uuid, held_at timestamptz default now(), held_by uuid, reason text, lifted_at timestamptz, lifted_by uuid);
  create unique index lead_agent_holds_one_open on public.lead_agent_holds(user_id) where lifted_at is null;
  create table public.readymode_dialer_calls(id bigserial primary key, agent_id uuid, lead_phone10 text, lead_first_name text, lead_last_name text, call_started_at timestamptz);
  create table public.readymode_leads(rm_lead_id bigserial primary key, phone10 text);
  create table public.client_leads(id bigserial primary key, phone_digits text);
  create table public.client_leads_age_out(id bigserial primary key, phone_digits text);
  insert into public.user_roles values('${OWNER}','admin');
  insert into public.agents(user_id, display_name) select ('00000000-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid, 'Agent '||g from unnest(array[1,2,3,9]) g;
  -- production refuses to hand out a held phone (do-not-call, a current client) the same way: per lead, errcode 23514
  create table public.held_phones(phone10 text primary key);
  create table public.guard_runs(n integer);
  insert into public.guard_runs values (0);
  create function public.refuse_held() returns trigger language plpgsql as $$
  begin
    if new.removed_at is null and exists(select 1 from public.held_phones h where h.phone10 = new.phone10) then
      raise exception 'Lead is held from distribution.' using errcode = '23514';
    end if;
    return new;
  end $$;
  create trigger lead_assignment_hold before update of removed_at on public.lead_bundle_items
    for each row execute function public.refuse_held();
  -- production also runs a whole-book check once per statement; count the statements
  create function public.count_statement() returns trigger language plpgsql as $$
  begin update public.guard_runs set n = n + 1; return null; end $$;
  create trigger guard_lead_book_reassignment after update on public.lead_bundle_items
    for each statement execute function public.count_statement();
  -- a pack per person: p_worked leads worked a day ago, p_new untouched
  create function pg_temp.pack(p_user uuid, p_worked int, p_new int) returns uuid language plpgsql as $$
  declare b uuid; begin
    insert into public.lead_bundles default values returning id into b;
    insert into public.lead_bundle_grants(bundle_id, user_id) values(b, p_user);
    insert into public.lead_bundle_items(bundle_id, phone10, status, status_at, status_by)
      select b, md5(b::text||g)::text, 'no_answer', now() - interval '1 day', p_user from generate_series(1, p_worked) g;
    insert into public.lead_bundle_items(bundle_id, phone10) select b, md5(b::text||'n'||g)::text from generate_series(1, p_new) g;
    return b; end $$;
  select pg_temp.pack('${CUT}', 201, 546), pg_temp.pack('${STEADY}', 150, 100), pg_temp.pack('${HAND}', 180, 100);
  `);
  await db.exec(await named('_lead_scoreboard_and_waste_rule.sql'));
  await db.exec(await named('_deal_lead_origin.sql'));
  const before = { steady: await card(STEADY), hand: await card(HAND), cut: await card(CUT) };
  await db.exec(await named('_lead_put_back_fresh_count.sql'));

  // nobody has been put back yet, so nothing moves
  assert.deepEqual(await card(STEADY), before.steady);
  assert.deepEqual(await card(HAND), before.hand);
  assert.deepEqual(await card(CUT), before.cut);
  assert.equal(before.cut.worked_since, 201);

  // the rule cuts the one person over the limit
  const first = await sweep();
  assert.deepEqual(first.cut.map(c => c.user_id), [CUT]);
  const run = await one(`select * from galaxy_operations.lead_removal_runs where user_id='${CUT}'`);
  assert.equal(run.leads_returned, 747);
  assert.equal((await card(CUT)).live, 0);

  // put back: every lead returns in one statement, the hold lifts, and the rule leaves them alone at its next run
  await db.exec(`update public.guard_runs set n = 0`);
  const back = (await one(`select galaxy_operations.lead_removal_restore(${run.id}) as r`)).r;
  assert.equal(back.leads_put_back, 747);
  assert.equal(back.leads_left_out, 0);
  assert.equal((await one(`select n from public.guard_runs`)).n, 1, '747 leads go back in one statement, not 747');
  const fresh = await card(CUT);
  assert.equal(fresh.live, 747);
  assert.equal(fresh.worked_since, 0, 'a put-back starts a fresh count');
  assert.ok(fresh.counting_from, 'the count has a start');
  assert.equal(fresh.last_removed_at, null, 'a removal that was put back is not shown as a removal');
  assert.equal((await one(`select count(*)::int n from public.lead_agent_holds where user_id='${CUT}' and lifted_at is null`)).n, 0);
  assert.equal((await sweep()).cut.length, 0, 'the leads that were just put back are not taken again');

  // the rule still applies to them: 199 more worked is fine, the 200th cuts again
  await work(CUT, 199, `now() + interval '1 minute'`);
  assert.equal((await card(CUT)).worked_since, 199);
  assert.equal((await sweep()).cut.length, 0);
  await work(CUT, 1, `now() + interval '2 minutes'`);
  assert.equal((await card(CUT)).worked_since, 200);
  const second = await sweep();
  assert.deepEqual(second.cut.map(c => c.user_id), [CUT], 'the rule is unchanged after a put-back');
  assert.equal((await one(`select count(*)::int n from galaxy_operations.lead_removal_runs where user_id='${CUT}'`)).n, 2);
  assert.equal((await card(CUT)).live, 0);

  // work done before a put-back never counts against it, and a sale after still restarts the count
  await db.exec(`select set_config('test.uid','${OWNER}',false)`);
  const gone = (await one(`select public.lead_remove_all('${HAND}', null) as r`)).r;
  assert.equal(gone.leads_returned, 280);
  // while the leads were away: three became held and one went to someone else
  await db.exec(`insert into public.held_phones select i.phone10 from galaxy_operations.lead_removal_items k
    join public.lead_bundle_items i on i.id = k.item_id where k.run_id = ${gone.removal_run} order by i.id offset 7 limit 3`);
  await db.exec(`with b as (insert into public.lead_bundles default values returning id)
    insert into public.lead_bundle_items(bundle_id, phone10)
    select b.id, (select i.phone10 from galaxy_operations.lead_removal_items k join public.lead_bundle_items i on i.id = k.item_id
                   where k.run_id = ${gone.removal_run} order by i.id desc limit 1) from b`);
  await db.exec(`update public.guard_runs set n = 0`);
  const partial = (await one(`select galaxy_operations.lead_removal_restore(${gone.removal_run}) as r`)).r;
  assert.equal(partial.leads_put_back, 276, 'everything that can go back does');
  assert.equal(partial.leads_left_out, 3, 'held leads stay out and are counted');
  assert.equal((await card(HAND)).live, 276);
  const statements = (await one(`select n from public.guard_runs`)).n;
  assert.ok(statements < 60, `a few held leads must not send every lead back one at a time (${statements} statements for 279 leads)`);
  assert.equal((await one(`select count(*)::int n from public.lead_bundle_items i join public.held_phones h using (phone10) where i.removed_at is null`)).n, 0, 'no held lead is live');
  await assert.rejects(db.query(`select galaxy_operations.lead_removal_restore(${gone.removal_run})`), /already put back/);
  assert.equal((await card(HAND)).worked_since, 0);
  await work(HAND, 40, `now() + interval '1 minute'`);
  assert.equal((await card(HAND)).worked_since, 40);
  await db.exec(`insert into public.deals(agent_id, posted_at) select a.id, now() + interval '2 minutes' from public.agents a where a.user_id='${HAND}'`);
  assert.equal((await card(HAND)).worked_since, 0, 'a sale after the put-back restarts the count again');

  // someone who was never removed is counted exactly as before
  assert.deepEqual(await card(STEADY), before.steady);
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await one(`select has_function_privilege('${role}','galaxy_operations.lead_removal_restore(bigint)','execute') as ok`)).ok, false);
  }
  console.log('PASS: a put-back finishes in one statement, skips held leads, starts a fresh count, and the rule still cuts at 200 more.');
} finally { await db.close(); }
