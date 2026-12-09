// Disposable PostgreSQL regression: the leads-against-sales scorecard, the owner's
// "remove all leads" action with its restore, and the 200-lead rule.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-lead-waste-rule.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const migration = await readFile(new URL('supabase/migrations/20261209061317_lead_scoreboard_and_waste_rule.sql', root), 'utf8');
const one = async (sql) => (await db.query(sql)).rows[0];
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
// who: 1 waste (never sold), 2 one short, 3 sold ten days ago then dry, 4 sold yesterday, 5 sold then light work, 9 owner
const [WASTE, SHORT, DRY, FRESH, RESET, OWNER] = [1, 2, 3, 4, 5, 9].map(uid);
const refused = async (as, sql) => {
  await db.exec(`select set_config('test.uid','${as}',false)`);
  try { await db.query(sql); return false; } catch (e) { return e.code === '42501'; }
};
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
  create table public.deals(id uuid primary key default gen_random_uuid(), agent_id uuid, posted_at timestamptz, created_at timestamptz default now(), duplicate_of_deal_id uuid);
  create table public.lead_bundles(id uuid primary key default gen_random_uuid(), archived_at timestamptz);
  create table public.lead_bundle_grants(id uuid primary key default gen_random_uuid(), bundle_id uuid, user_id uuid, granted_at timestamptz default now() - interval '20 days', revoked_at timestamptz, revoked_by uuid);
  create table public.lead_bundle_items(id uuid primary key default gen_random_uuid(), bundle_id uuid, phone10 text, status text default 'new', status_at timestamptz, status_by uuid, removed_at timestamptz);
  create table public.lead_bundle_events(id bigserial primary key, bundle_id uuid, item_id uuid, user_id uuid, actor uuid, action text, detail jsonb, at timestamptz default now());
  create table public.lead_agent_holds(id uuid primary key default gen_random_uuid(), user_id uuid, held_at timestamptz default now(), held_by uuid, reason text, lifted_at timestamptz, lifted_by uuid);
  create unique index lead_agent_holds_one_open on public.lead_agent_holds(user_id) where lifted_at is null;
  insert into public.user_roles values('${OWNER}','admin');
  insert into public.agents(user_id, display_name) select ('00000000-0000-0000-0000-'||lpad(g::text,12,'0'))::uuid, 'Agent '||g from unnest(array[1,2,3,4,5,9]) g;
  -- a pack per person: p_worked leads worked p_days ago, p_new untouched
  create function pg_temp.pack(p_user uuid, p_worked int, p_days numeric, p_new int default 0) returns uuid language plpgsql as $$
  declare b uuid; begin
    insert into public.lead_bundles default values returning id into b;
    insert into public.lead_bundle_grants(bundle_id, user_id) values(b, p_user);
    insert into public.lead_bundle_items(bundle_id, phone10, status, status_at, status_by)
      select b, md5(b::text||g)::text, 'no_answer', now() - make_interval(secs => p_days * 86400), p_user from generate_series(1, p_worked) g;
    insert into public.lead_bundle_items(bundle_id, phone10) select b, md5(b::text||'n'||g)::text from generate_series(1, p_new) g;
    return b; end $$;
  select pg_temp.pack('${WASTE}', 200, 1, 30), pg_temp.pack('${SHORT}', 199, 1), pg_temp.pack('${DRY}', 200, 2),
         pg_temp.pack('${FRESH}', 200, 0.2), pg_temp.pack('${RESET}', 250, 8), pg_temp.pack('${RESET}', 50, 1), pg_temp.pack('${OWNER}', 300, 1);
  insert into public.deals(agent_id, posted_at) select a.id, now() - interval '10 days' from public.agents a where a.user_id='${DRY}';
  insert into public.deals(agent_id, posted_at) select a.id, now() - interval '1 day'  from public.agents a where a.user_id='${FRESH}';
  insert into public.deals(agent_id, posted_at) select a.id, now() - interval '5 days' from public.agents a where a.user_id='${RESET}';
  -- one pack shared by the waste agent and the agent who is one short
  with b as (insert into public.lead_bundles default values returning id)
  insert into public.lead_bundle_grants(bundle_id, user_id) select b.id, u from b, unnest(array['${WASTE}'::uuid,'${SHORT}'::uuid]) u;
  insert into public.lead_bundle_items(bundle_id, phone10) select g.bundle_id, 'shared'||n from public.lead_bundle_grants g, generate_series(1,5) n
   where g.user_id='${SHORT}' and g.bundle_id in (select bundle_id from public.lead_bundle_grants where user_id='${WASTE}');
  `);
  await db.exec(migration);

  const card = async (u) => one(`select * from galaxy_operations.lead_scorecard() where user_id='${u}'`);
  assert.equal((await card(WASTE)).worked_since, 200);
  assert.equal((await card(WASTE)).sales, 0);
  assert.equal((await card(DRY)).sales, 1, 'a posted deal after the first lead is a sale');
  assert.equal((await card(RESET)).worked_since, 50, 'a sale sets the count back to zero');
  assert.equal((await card(WASTE)).live, 235, 'own pack plus the shared one');

  const dry = (await one(`select galaxy_operations.lead_waste_sweep(true) as r`)).r;
  assert.deepEqual(dry.cut.map(c => c.user_id).sort(), [WASTE, DRY].sort(), 'only the two over the line, outside the three days, not exempt');
  assert.equal((await card(WASTE)).live, 235, 'a dry run changes nothing');

  await db.exec(`select set_config('test.uid','${OWNER}',false)`);
  const board = (await one(`select public.lead_scoreboard() as r`)).r;
  const verdict = Object.fromEntries(board.map(r => [r.user_id, r.verdict]));
  assert.equal(verdict[WASTE], 'waste'); assert.equal(verdict[DRY], 'waste');
  assert.equal(verdict[SHORT], 'close', 'one short of the limit is a warning');
  assert.equal(verdict[FRESH], 'close', 'over the limit but sold yesterday: warned, not cut');
  assert.equal(verdict[RESET], 'ok'); assert.equal(verdict[OWNER], 'ok', 'the owner is exempt');
  assert.equal(board[0].verdict, 'waste', 'worst first');
  assert.equal(board.find(r => r.user_id === DRY).leads_per_sale, 200);

  const sweep = (await one(`select galaxy_operations.lead_waste_sweep() as r`)).r;
  assert.equal(sweep.cut.length, 2);
  const after = await card(WASTE);
  assert.equal(after.live, 0); assert.equal(after.worked_since, 0); assert.equal(after.last_removed_kind, 'rule');
  const run = await one(`select * from galaxy_operations.lead_removal_runs where user_id='${WASTE}'`);
  assert.equal(run.leads_returned, 230, 'every lead in the pack only they held');
  assert.equal(run.packs_closed, 1); assert.equal(run.shared_packs_left, 1);
  assert.equal((await card(SHORT)).live, 204, 'the other holder keeps the shared pack');
  assert.equal((await one(`select count(*)::int n from public.lead_bundle_items where phone10 like 'shared%' and removed_at is null`)).n, 5);
  assert.match((await one(`select reason from public.lead_agent_holds where user_id='${WASTE}' and lifted_at is null`)).reason, /200 leads worked since the last sale, no sale/);
  assert.equal((await one(`select count(*)::int n from public.lead_bundle_events where action='archived' and detail->>'kind'='rule'`)).n, 2);
  assert.equal((await one(`select galaxy_operations.lead_waste_sweep() as r`)).r.cut.length, 0, 'nobody is cut twice');

  // a fresh pack after a removal starts a fresh count
  await db.exec(`select pg_temp.pack('${WASTE}', 10, 0)`);
  await db.exec(`update public.lead_bundle_items set status_at = now() + interval '1 minute' where status_by='${WASTE}' and removed_at is null`);
  assert.equal((await card(WASTE)).worked_since, 10);
  assert.equal((await one(`select galaxy_operations.lead_waste_sweep() as r`)).r.cut.length, 0);

  // owner action, and putting a removal back
  assert.ok(await refused(SHORT, `select public.lead_scoreboard()`), 'an agent cannot read the scoreboard');
  assert.ok(await refused(SHORT, `select public.lead_remove_all('${FRESH}', null)`), 'an agent cannot remove leads');
  await db.exec(`select set_config('test.uid','${OWNER}',false)`);
  const gone = (await one(`select public.lead_remove_all('${FRESH}', null) as r`)).r;
  assert.equal(gone.leads_returned, 200);
  assert.equal((await one(`select actor from galaxy_operations.lead_removal_runs where id=${gone.removal_run}`)).actor, OWNER);
  await db.exec(`insert into public.lead_bundle_items(bundle_id, phone10)
    -- into the owner's pack, by name: an unordered pick could land in the agent's own pack and count as one of theirs
    select (select g.bundle_id from public.lead_bundle_grants g where g.user_id='${OWNER}' and g.revoked_at is null order by g.bundle_id limit 1), (select i.phone10 from galaxy_operations.lead_removal_items k join public.lead_bundle_items i on i.id=k.item_id where k.run_id=${gone.removal_run} limit 1)`);
  const back = (await one(`select galaxy_operations.lead_removal_restore(${gone.removal_run}) as r`)).r;
  assert.equal(back.leads_put_back, 199, 'a lead that has gone to someone else stays there');
  assert.equal((await card(FRESH)).live, 199);
  assert.equal((await one(`select count(*)::int n from public.lead_agent_holds where user_id='${FRESH}' and lifted_at is null`)).n, 0);
  await assert.rejects(db.query(`select galaxy_operations.lead_removal_restore(${gone.removal_run})`), /already put back/);

  for (const fn of ['lead_scorecard()', 'lead_remove_all_as(uuid,text,uuid,text)', 'lead_removal_restore(bigint)', 'lead_waste_sweep(boolean)']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_function_privilege('${role}','galaxy_operations.${fn}','execute') as ok`)).ok, false, `${role} cannot run ${fn}`);
    }
  }
  assert.equal((await one(`select has_function_privilege('anon','public.lead_remove_all(uuid,text)','execute') as ok`)).ok, false);
  assert.equal((await one(`select schedule from cron.job where jobname='galaxy-lead-waste-sweep'`)).schedule, '4-59/10 * * * *');
  await db.exec(migration);
  assert.equal((await one(`select count(*)::int n from galaxy_operations.lead_removal_runs`)).n, 3, 'applying it again keeps the record');
  console.log('PASS: leads against sales, the 200-lead rule with its three-day protection, removal and restore, owner-only access.');
} finally { await db.close(); }
