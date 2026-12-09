// Disposable PostgreSQL regression for what Lead Manager remembers about each agent (2026-12-08).
// Runs the real migration; never connects to Supabase. Every record below is synthetic.
// PGLITE_MODULE=/path/to/@electric-sql/pglite/dist/index.js node scripts/test-lead-drop-agent-memory.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.PGLITE_MODULE;
if (!modulePath) throw new Error('Set PGLITE_MODULE to the optional isolated PGlite test runtime.');
const { PGlite } = await import(pathToFileURL(modulePath).href);
const db = new PGlite();
const migration = await readFile(new URL('../supabase/migrations/20261209013000_lead_drop_agent_memory.sql', import.meta.url), 'utf8');

const owner = '00000000-0000-0000-0000-0000000000a1';
const u = (n) => `00000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;
const [myles, zach, edwin, nia, danon] = [u(1), u(2), u(3), u(4), u(5)];
const as = async (id) => { await db.query("select set_config('test.user_id',$1,false)", [id ?? '']); };
const roster = async () => new Map((await db.query('select public.lead_drop_roster() as r')).rows[0].r.map((row) => [row.user_id, row]));
const refused = async (sql, code) => {
  await assert.rejects(() => db.query(sql), (error) => { assert.equal(error.code, code, sql); return true; });
};
let bundleNo = 0;
/** One pack dropped to `user` `daysAgo` days ago with these criteria. */
async function pack(user, daysAgo, criteria, { items = 0, worked = 0, createdBy = owner } = {}) {
  const id = `10000000-0000-0000-0000-${String(++bundleNo).padStart(12, '0')}`;
  await db.query(
    `insert into public.lead_bundles(id,name,criteria,created_by,created_at) values($1,'p',$2::jsonb,$3,now()-($4||' days')::interval)`,
    [id, JSON.stringify(criteria), createdBy, String(daysAgo)]);
  await db.query(`insert into public.lead_bundle_grants(bundle_id,user_id,granted_at) values($1,$2,now()-($3||' days')::interval)`, [id, user, String(daysAgo)]);
  for (let i = 0; i < items; i += 1) {
    await db.query(`insert into public.lead_bundle_items(bundle_id,status) values($1,$2)`, [id, i < worked ? 'no_answer' : 'new']);
  }
  return id;
}
const hand = (extra = {}) => ({ pool: 'marketing', sort: 'tier', exclude_dnc: true, exclude_resold: true, limit: 200, ...extra });

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema galaxy_operations;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.user_id',true),'')::uuid $$;
    create function public.can_view_sold_calls() returns boolean language sql stable as $$ select coalesce(auth.uid()='${owner}'::uuid,false) $$;
    create table public.us_state_timezones(state text primary key, tz_east text, tz_west text);
    insert into public.us_state_timezones select s,'x','x' from unnest(array['AZ','CA','FL','HI','IL','KY','LA','MA','MD','MI','OH','SC','TX','VA','WI']) s;
    create table public.agents(id uuid primary key, user_id uuid, display_name text, license_states text[]);
    create function public.lead_assignable_agents(p_search text default null)
      returns table(user_id uuid, agent_id uuid, display_name text, subagency text, is_live boolean) language sql stable as
      $$ select a.user_id, a.id, a.display_name, null::text, true from public.agents a where public.can_view_sold_calls() and a.display_name <> 'Departed' order by a.display_name $$;
    create function public.fn_agent_lead_states(p_agent_id uuid) returns table(states text[], source text) language sql stable as
      $$ select a.license_states, 'agents.license_states'::text from public.agents a where a.id = p_agent_id and a.license_states is not null $$;
    create table public.lead_bundles(id uuid primary key, name text, format text, criteria jsonb, note text, created_by uuid, created_at timestamptz default now(), archived_at timestamptz);
    create table public.lead_bundle_grants(id uuid primary key default gen_random_uuid(), bundle_id uuid, user_id uuid, granted_at timestamptz default now(), revoked_at timestamptz);
    create table public.lead_bundle_items(id uuid primary key default gen_random_uuid(), bundle_id uuid, status text default 'new', removed_at timestamptz);
    insert into public.agents values
      ('${u(11)}','${myles}','Myles', array['HI','IL','KY','LA','OH','SC']),
      ('${u(12)}','${zach}','Zach', array['MA']),
      ('${u(13)}','${edwin}','Edwin', array['IL','WI']),
      ('${u(14)}','${nia}','Nia', array['AZ','MI']),
      ('${u(15)}','${danon}','Danon', null),
      ('${u(16)}','${u(6)}','Departed', array['TX']);
  `);
  await db.exec(migration);
  await db.exec(migration); // safe to run more than once

  // Only the people who can drop leads may read or save.
  await as(myles);
  await refused('select public.lead_drop_roster()', '42501');
  await refused(`select public.lead_drop_prefs_set('${myles}', array['KY'], array['KY'])`, '42501');
  await as(null);
  await refused('select public.lead_drop_roster()', '42501');
  const can = async (role, what) => (await db.query(`select ${what} as ok`.replace('ROLE', role))).rows[0].ok;
  assert.equal(await can('anon', `has_function_privilege('ROLE','public.lead_drop_roster()','execute')`), false, 'Signed-out visitors cannot call the roster');
  assert.equal(await can('anon', `has_function_privilege('ROLE','public.lead_drop_prefs_set(uuid,text[],text[])','execute')`), false);
  assert.equal(await can('authenticated', `has_function_privilege('ROLE','public.lead_drop_roster()','execute')`), true);
  assert.equal(await can('authenticated', `has_table_privilege('ROLE','galaxy_operations.lead_drop_prefs','select')`), false, 'The table is reached through the functions only');

  // Myles: a late Hawaii pack on top of three packs for his usual three states.
  await pack(myles, 0, hand({ states: ['HI'], require_flags: ['veteran'], limit: 1000 }), { items: 4, worked: 1 });
  await pack(myles, 1, hand({ pool: 'dialer', states: ['KY', 'SC', 'IL'], tiers: ['A', 'B'] }), { items: 2 });
  await pack(myles, 2, hand({ pool: 'dialer', states: ['KY', 'SC', 'IL'], tiers: ['A'], limit: 300 }));
  await pack(myles, 3, hand({ pool: 'dialer', states: ['il', ' sc ', 'KY', 'ZZ'], tiers: ['A'], limit: 200 }));
  await pack(myles, 4, hand({ states: ['LA'], caller: 'someone' })); // a filter the form cannot show again
  // packs that do not count: automatic, older than 90 days, and one given to him later by a second grant
  await pack(myles, 0, { pool: 'marketing', states: ['TX'], morning_batch: true, limit: 25, agent_id: u(11) });
  await pack(myles, 120, hand({ states: ['FL'] }));
  const shared = await pack(zach, 5, hand({ states: ['MD'], require_flags: ['veteran'] }), { items: 3, worked: 3 });
  await db.query(`insert into public.lead_bundle_grants(bundle_id,user_id,granted_at) values($1,$2,now())`, [shared, myles]);
  // Zach: mostly packs with no state. Edwin: his latest pack named states. Danon: no license on file at all.
  await pack(zach, 1, hand({ pool: 'dialer', tiers: ['A'], limit: 300 }));
  await pack(zach, 6, hand({ require_flags: ['veteran'] }));
  await pack(zach, 7, hand());
  await pack(edwin, 1, hand({ states: ['TX', 'MI', 'CA', 'VA'], require_flags: ['veteran'], limit: 300 }));
  await pack(edwin, 9, hand());
  await pack(edwin, 10, hand());
  await pack(danon, 2, hand({ pool: 'dialer', states: ['CA', 'TX', 'FL', 'WI'], tiers: ['A', 'pos'] }));
  await pack(danon, 3, hand({ pool: 'dialer', states: ['CA', 'TX', 'WI'], tiers: ['A'] }));
  // leads that are not held any more: archived pack, removed lead, revoked grant
  const archived = await pack(danon, 20, hand({ states: ['CA'] }), { items: 5 });
  await db.query('update public.lead_bundles set archived_at=now() where id=$1', [archived]);
  await db.query(`update public.lead_bundle_items set removed_at=now() where id in (select id from public.lead_bundle_items where status='new' and bundle_id=(select id from public.lead_bundles where created_at > now()-interval '1 hour' and criteria->'states' ? 'HI') limit 1)`);

  await as(owner);
  let r = await roster();
  assert.deepEqual([...r.keys()].sort(), [myles, zach, edwin, nia, danon].sort(), 'One row per agent who can receive leads');

  const m = r.get(myles);
  assert.deepEqual(m.licensed, ['HI', 'IL', 'KY', 'LA', 'OH', 'SC']);
  assert.deepEqual(m.usual, ['IL', 'KY', 'SC'], 'In at least half of his last four packs that named a state; the one-off Hawaii pack is not usual');
  assert.deepEqual(m.states, ['IL', 'KY', 'SC', 'HI', 'LA', 'OH'], 'Dropped states by how often, then the rest of the license file; no automatic, expired or unknown state');
  assert.equal(m.saved, false);
  assert.equal(m.drops, 5);
  assert.equal(m.live_leads, 8, 'His own packs (3 of 4 after one was removed, plus 2) and the pack shared with him (3)');
  assert.equal(m.unworked, 4, 'Leads not called yet: 2 of the Hawaii pack and 2 of the dialer pack');
  assert.deepEqual(m.recipes.map((x) => [x.pool, x.limit, x.filters]), [
    ['marketing', 1000, { sort: 'tier', states: ['HI'], require_flags: ['veteran'] }],
    ['dialer', 200, { sort: 'tier', tiers: ['A', 'B'], states: ['KY', 'SC', 'IL'] }],
    ['dialer', 300, { sort: 'tier', tiers: ['A'], states: ['KY', 'SC', 'IL'] }],
  ], 'The last three different packs, newest first; a pack with a filter the form cannot show is left out');

  const z = r.get(zach);
  assert.deepEqual(z.usual, [], 'His latest pack and most of his last six named no state: he gets every state');
  assert.deepEqual(z.states, ['MD', 'MA']);
  assert.deepEqual(r.get(edwin).usual, ['CA', 'MI', 'TX', 'VA'], 'His latest pack named states, so they are his usual ones even after older packs with none');
  assert.deepEqual(r.get(edwin).states, ['CA', 'MI', 'TX', 'VA', 'IL', 'WI']);
  const n = r.get(nia);
  assert.deepEqual([n.usual, n.states, n.drops, n.last_drop_at, n.recipes], [['AZ', 'MI'], ['AZ', 'MI'], 0, null, []], 'Never dropped to: the license file');
  const d = r.get(danon);
  assert.deepEqual(d.licensed, [], 'No license state on file');
  assert.deepEqual(d.usual, ['CA', 'TX', 'WI'], 'Learned from the drops alone: Florida was in one pack of three');
  assert.deepEqual(d.states, ['CA', 'TX', 'WI', 'FL']);
  assert.equal(d.live_leads, 0, 'An archived pack is not held');

  // Saving: codes are cleaned, a usual state is always one of their states, and the saved list is what is shown.
  await refused(`select public.lead_drop_prefs_set('${u(99)}', array['KY'], array['KY'])`, '22023');
  await refused(`select public.lead_drop_prefs_set(null, array['KY'], array['KY'])`, '22023');
  const saved = (await db.query(`select public.lead_drop_prefs_set('${myles}', array['ky',' SC ','IL','ZZ','KY','OH'], array['sc','HI']) as r`)).rows[0].r;
  assert.deepEqual([saved.states, saved.usual, saved.saved], [['KY', 'SC', 'IL', 'OH', 'HI'], ['SC', 'HI'], true]);
  r = await roster();
  assert.deepEqual([r.get(myles).states, r.get(myles).usual, r.get(myles).saved], [['KY', 'SC', 'IL', 'OH', 'HI'], ['SC', 'HI'], true],
    'A saved list is shown as saved; states dropped before the save are not added back');
  assert.deepEqual(r.get(myles).licensed, ['HI', 'IL', 'KY', 'LA', 'OH', 'SC'], 'Saving never changes the license file');
  assert.deepEqual((await db.query(`select license_states from public.agents where user_id='${myles}'`)).rows[0].license_states, ['HI', 'IL', 'KY', 'LA', 'OH', 'SC']);

  // A state dropped to him after the save joins his list (not his usual states).
  await db.query(`update galaxy_operations.lead_drop_prefs set saved_at = now() - interval '1 hour' where user_id='${myles}'`);
  await pack(myles, 0, hand({ states: ['TX', 'KY'] }));
  r = await roster();
  assert.deepEqual([r.get(myles).states, r.get(myles).usual], [['KY', 'SC', 'IL', 'OH', 'HI', 'TX'], ['SC', 'HI']]);

  // Saving again replaces the list; an empty usual list means every state.
  await db.query(`select public.lead_drop_prefs_set('${myles}', array['KY'], array[]::text[])`);
  r = await roster();
  assert.deepEqual([r.get(myles).states, r.get(myles).usual, r.get(myles).saved], [['KY'], [], true]);
  assert.equal((await db.query('select count(*)::int n from galaxy_operations.lead_drop_prefs')).rows[0].n, 1);
  assert.equal((await db.query(`select saved_by from galaxy_operations.lead_drop_prefs where user_id='${myles}'`)).rows[0].saved_by, owner);

  console.log('ok  lead drop agent memory: gate, learned states, usual states, remembered packs, held counts, save');
} finally {
  await db.close();
}
