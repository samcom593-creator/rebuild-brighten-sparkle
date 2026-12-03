import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
// PGLITE_MODULE can point to the shared local installation used for migration rehearsals.
const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const id = n => `10700000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const [writer, partner, other, blocked, sale, second, carrier] = [1, 2, 3, 4, 5, 6, 7].map(id);
const one = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
const user = value => db.query("select set_config('fixture.user',$1,false)", [value]);
const attach = (to = partner, percentage = 60, dealId = sale) =>
  one("select public.attach_posted_deal_partner($1,$2,$3,false)", [dealId, to, percentage]);
const post = (dealId = sale) => one("select public.post_my_shared_deal($1)", [dealId]);
const pending = async () => (await db.query("select * from public.my_pending_shared_deals()")).rows;
const original = await readFile(new URL("../supabase/migrations/20261130204500_deal_comp_splits.sql", import.meta.url), "utf8");
const migration = await readFile(new URL("../supabase/migrations/20261204015500_post_existing_shared_deal.sql", import.meta.url), "utf8");

await db.exec(`
  create schema auth; create role anon; create role authenticated;
  create function auth.uid() returns uuid language sql as $$select nullif(current_setting('fixture.user',true),'')::uuid$$;
  create table public.agents(id uuid primary key, user_id uuid, display_name text,canonical_agent_id uuid,
    license_status text default 'licensed',status text default 'active',is_deactivated boolean default false,is_inactive boolean default false);
  create table public.carriers(id uuid primary key,name text);
  create table public.deals(id uuid primary key,agent_id uuid,source text,posted_at timestamptz,
      duplicate_of_deal_id uuid,carrier_id uuid,product_sold text,application_date date,annual_premium numeric);
  create publication supabase_realtime;
  create function public.fn_user_login_blocked(uuid) returns boolean language sql as $$select $1='${blocked}'::uuid$$;
  create function public.fn_user_is_suspended(uuid) returns boolean language sql as $$select false$$;
  create function public.fn_agent_is_suspended(uuid) returns boolean language sql as $$select false$$;
  create function public.fn_agent_is_roster_excluded(uuid) returns boolean language sql as $$select false$$;
  create function public.fn_agent_subagency(uuid) returns text language sql as $$select 'agency'::text$$;
  create function public.pipeline_my_writer_ids() returns setof uuid language sql as $$select a.id from public.agents a
      where a.user_id=auth.uid() and not public.fn_user_login_blocked(a.user_id)$$;
  create function public.fn_canonical_agent_id(uuid) returns uuid language sql as $$select $1$$;
  create function public.production_can_read_agent(uuid) returns boolean language sql as $$select $1=auth.uid()$$;
  create function public.apex_is_admin() returns boolean language sql as $$select false$$;
  create function public.apex_can_read_agent(uuid) returns boolean language sql as $$select false$$;
  create function public.apex_has_any_role(text[]) returns boolean language sql as $$select false$$;
`);
await db.exec(original.slice(0, original.indexOf("-- Internal submit entry point")));
await db.exec(migration);
for (const [who, name] of [[writer,"Writing Agent"], [partner,"Named Partner"], [other,"Other Agent"], [blocked,"Disabled Agent"]]) {
  await db.query("insert into agents(id,user_id,display_name) values($1,$1,$2)", [who,name]);
}
await db.query("insert into carriers values($1,'Ethos')", [carrier]);
for (const deal of [sale,second]) {
  await db.query("insert into deals values($1,$2,'apex_native',now(),null,$3,'Term',current_date,1200)", [deal,writer,carrier]);
}
await db.exec("set role authenticated");
await user(other); await assert.rejects(attach()); await assert.rejects(post()); assert.deepEqual(await pending(), []);
await user(writer);
await assert.rejects(attach(writer)); await assert.rejects(attach(blocked)); await assert.rejects(attach(partner,100));
assert.equal(await attach(),sale);
assert.equal(await attach(),sale);
await assert.rejects(attach(other)); await assert.rejects(attach(partner,50));
assert.deepEqual(await pending(),[]); await assert.rejects(post());
await user(partner);
const [invitation] = await pending();
assert.deepEqual(Object.keys(invitation).sort(), ["deal_id","writer_name","carrier_name","product","sale_date","partner_percent"].sort());
assert.equal(invitation.deal_id,sale); assert.equal(Number(invitation.partner_percent),40);
await assert.rejects(post(second));
assert.deepEqual(await Promise.all([post(),post()]),[sale,sale]);
assert.deepEqual(await pending(),[]);
await user(other); await assert.rejects(post()); assert.deepEqual(await pending(),[]);
await user(writer); assert.equal(await attach(partner,null,second),second);
await user(partner); assert.equal((await pending())[0].partner_percent,null); assert.equal(await post(second),second);
await db.exec("reset role");
assert.equal(await one("select count(*)::int from deals"),2);
assert.equal(await one("select count(*)::int from deal_comp_splits where partner_posted_at is not null"),2);
assert.equal(await one("select sum(annual_premium)::int from deals"),2400);
assert.equal(await one("select posting_share_percent::int from deal_comp_splits where deal_id=$1",[sale]),60);
assert.equal(await one("select posting_share_percent from deal_comp_splits where deal_id=$1",[second]),null);
await db.exec("set role anon"); await assert.rejects(attach()); await assert.rejects(pending()); await assert.rejects(post());
await db.close();
console.log("Passed existing native deal, repeat attach, conflicting terms, named-partner posting/replay, outsider/anonymous denial, pending percentages, single-row AP and private-list checks.");
