// Disposable PostgreSQL regression: IP production on the agent profile. Of what an agent posted,
// only what a carrier's own record lists as in force is IP; the rest is named, never dropped.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-agent-ip-production.mjs
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const root = process.env.REPO_ROOT ? pathToFileURL(process.env.REPO_ROOT + '/') : new URL('../', import.meta.url);
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const file = (await readdir(new URL('supabase/migrations/', root))).find(f => f.endsWith('_agent_ip_production.sql'));
const migration = await readFile(new URL(`supabase/migrations/${file}`, root), 'utf8');
const one = async (sql) => (await db.query(sql)).rows[0];
const uid = n => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [A1, A2, U1, U2, OWNER] = [1, 2, 11, 12, 9].map(uid);
const as = (user) => db.exec(`select set_config('test.uid', '${user ?? ''}', false)`);
try {
  await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  create table public.agents(id uuid primary key, user_id uuid);
  insert into public.agents values('${A1}','${U1}'), ('${A2}','${U2}');
  -- stand-in for the real rule: the agent themselves, or the owner
  create function public.apex_can_read_agent(p_agent_id uuid) returns boolean language sql stable as
    $$ select auth.uid() = '${OWNER}'::uuid or exists(select 1 from public.agents a where a.id = p_agent_id and a.user_id = auth.uid()) $$;
  create table public.carrier_book_policies(carrier text, policy_number text, annual_premium numeric, status_bucket text, last_seen_on date);
  -- stand-in for the carrier records tracker: same columns, fed from a table
  create table public.tracker(deal_id uuid default gen_random_uuid(), agent_id uuid, agent_name text, client text, carrier text, policy_number text, posted_on date,
    annual_premium numeric, state text, reason text, written_under text, other_poster text, carrier_number text, bucket text);
  create function public.carrier_coverage_rows(p_days integer default 60, p_agent uuid default null)
  returns table(deal_id uuid, agent_id uuid, agent_name text, client text, carrier text, policy_number text, posted_on date, annual_premium numeric,
    state text, reason text, written_under text, other_poster text, carrier_number text, bucket text)
  language sql stable as $$ select * from public.tracker t where t.posted_on >= current_date - p_days and (p_agent is null or t.agent_id = p_agent) $$;
  create function pg_temp.post(p_agent uuid, p_days integer, p_ap numeric, p_state text, p_reason text, p_bucket text, p_number text default null,
                               p_carrier_ap numeric default null, p_carrier text default 'Ethos') returns void language plpgsql as $$
  begin
    insert into public.tracker(agent_id, agent_name, client, carrier, policy_number, posted_on, annual_premium, state, reason, carrier_number, bucket)
      values(p_agent, 'x', 'c', p_carrier, p_number, current_date - p_days, p_ap, p_state, p_reason, p_number, p_bucket);
    if p_number is not null and p_state in ('on_file','other_code') then
      insert into public.carrier_book_policies values(p_carrier, p_number, p_carrier_ap, p_bucket, current_date - 1);
    end if;
  end $$;
  -- agent one, last 30 days
  select pg_temp.post('${A1}', 5, 1500, 'on_file', null, 'active', 'E1', 1200);            -- IP at the carrier's premium
  select pg_temp.post('${A1}', 6, 2000, 'other_code', null, 'active', 'C1', null, 'Chubb'); -- IP, carrier gives no premium
  select pg_temp.post('${A1}', 7, 900, 'on_file', null, 'claim', 'E2', 900);                -- a claim is still in force
  select pg_temp.post('${A1}', 8, 1000, 'on_file', null, 'pending', 'E3', 1000);
  select pg_temp.post('${A1}', 9, 1100, 'on_file', null, 'started', 'E4', null);
  select pg_temp.post('${A1}', 10, 800, 'on_file', null, 'at_risk', 'E5', 800);
  select pg_temp.post('${A1}', 11, 700, 'on_file', null, 'not_taken', 'E6', 650);
  select pg_temp.post('${A1}', 12, 600, 'other_code', null, 'lapsed', 'E7', 600);
  select pg_temp.post('${A1}', 13, 2500, 'missing', 'not_listed', null);
  select pg_temp.post('${A1}', 14, 400, 'missing', 'same_sale_other_post', null, 'E8');
  select pg_temp.post('${A1}', 15, 300, 'no_feed', 'no_feed', null);
  select pg_temp.post('${A1}', 1, 500, 'missing', 'too_new', null);
  select pg_temp.post('${A1}', 16, 450, 'on_file', null, 'mystery', 'E9', 450);
  -- agent one, older than 30 days, inside the year
  select pg_temp.post('${A1}', 90, 3000, 'on_file', null, 'active', 'E10', 2800);
  select pg_temp.post('${A1}', 200, 1000, 'missing', 'no_writing_code', null);
  -- older than a year: outside both windows
  select pg_temp.post('${A1}', 500, 9999, 'on_file', null, 'active', 'E11', 9999);
  -- agent two must never leak into agent one
  select pg_temp.post('${A2}', 5, 7777, 'on_file', null, 'active', 'E12', 7777);
  -- a same-sale post has a carrier number but is not this agent's on record: the book row must not price it
  insert into public.carrier_book_policies values('Ethos', 'E8', 55555, 'active', current_date - 1);
  `);
  await db.exec(migration);

  await as(OWNER);
  const r = (await one(`select public.agent_ip_production('${A1}') j`)).j;
  const g = (win, key) => r.windows[win].groups[key];
  assert.equal(r.agent_id, A1);
  assert.deepEqual(r.windows.d30.posted, { deals: 13, ap: 12750 }, 'posted is every post in the window at the posted premium');
  assert.deepEqual(g('d30', 'ip'), { deals: 3, ap: 4100, posted_premium_deals: 1 }, 'carrier premium where given (1200 + 900), posted where not (2000)');
  assert.deepEqual(g('d30', 'pending'), { deals: 2, ap: 2100, posted_premium_deals: 1 }, 'pending and started are with the carrier, not issued');
  assert.deepEqual(g('d30', 'at_risk'), { deals: 1, ap: 800, posted_premium_deals: 0 });
  assert.deepEqual(g('d30', 'fell_off'), { deals: 2, ap: 1250, posted_premium_deals: 0 }, 'not taken and lapsed, at the carrier premium');
  assert.deepEqual(g('d30', 'none'), { deals: 2, ap: 2900, posted_premium_deals: 2 }, 'not listed and a same-sale post: the posted premium, never another agent\'s book row');
  assert.deepEqual(g('d30', 'unreadable'), { deals: 1, ap: 300, posted_premium_deals: 1 });
  assert.deepEqual(g('d30', 'waiting'), { deals: 1, ap: 500, posted_premium_deals: 1 });
  assert.deepEqual(g('d30', 'unclear'), { deals: 1, ap: 450, posted_premium_deals: 0 }, 'a status nobody mapped is named, not counted as IP');
  const d30Deals = Object.values(r.windows.d30.groups).reduce((n, x) => n + x.deals, 0);
  assert.equal(d30Deals, r.windows.d30.posted.deals, 'every posted deal lands in exactly one group');

  assert.deepEqual(r.windows.y1.posted, { deals: 15, ap: 16750 }, 'the year adds the two older posts and not the one from 500 days ago');
  assert.deepEqual(g('y1', 'ip'), { deals: 4, ap: 6900, posted_premium_deals: 1 });
  assert.deepEqual(g('y1', 'none'), { deals: 3, ap: 3900, posted_premium_deals: 3 });
  assert.deepEqual(r.carriers_read.map(c => c.carrier), ['Chubb', 'Ethos']);

  const two = (await one(`select public.agent_ip_production('${A2}') j`)).j;
  assert.deepEqual(two.windows.d30.groups.ip, { deals: 1, ap: 7777, posted_premium_deals: 0 });
  assert.equal(two.windows.d30.posted.deals, 1, 'one agent never includes another');

  // who may read
  await as(U1);
  assert.equal((await one(`select public.agent_ip_production('${A1}')->'windows'->'d30'->'posted'->>'deals' n`)).n, '13', 'an agent reads their own');
  await assert.rejects(db.query(`select public.agent_ip_production('${A2}')`), /not allowed/, 'an agent cannot read another agent');
  await as(null);
  await assert.rejects(db.query(`select public.agent_ip_production('${A1}')`), /not allowed/, 'nobody signed out reads it');
  const priv = await one(`select has_function_privilege('anon', 'public.agent_ip_production(uuid)', 'execute') anon,
    has_function_privilege('authenticated', 'public.agent_ip_production(uuid)', 'execute') authed`);
  assert.deepEqual(priv, { anon: false, authed: true });

  // an agent with no posts gets empty windows, not an error
  await as(OWNER);
  await db.exec(`insert into public.agents values('${uid(3)}','${uid(13)}')`);
  assert.deepEqual((await one(`select public.agent_ip_production('${uid(3)}')->'windows' w`)).w, {});
  console.log('PASS agent IP production');
} finally { await db.close(); }
