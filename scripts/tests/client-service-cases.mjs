import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { PGlite } = await import(process.env.PGLITE_MODULE_PATH || "@electric-sql/pglite");
const db = new PGlite();
const sam = "10000000-0000-0000-0000-000000000001";
const producer = "10000000-0000-0000-0000-000000000002";
const key = "30000000-0000-0000-0000-000000000001";
const deal = "40000000-0000-0000-0000-000000000001";

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create table auth.users(id uuid primary key);
  insert into auth.users values ('${sam}'), ('${producer}');
  create function public.fn_recruit_sam_user_id() returns uuid language sql as $$select '${sam}'::uuid$$;
  create table public.agents(id uuid primary key,user_id uuid not null);
  insert into public.agents values ('${producer}', '${producer}');
  create table public.carriers(id uuid primary key,name text);
  create table public.deals(id uuid primary key,agent_id uuid,carrier_id uuid,
    client_first_name text,client_last_name text,client_phone text,policy_status_standard text,
    posted_at timestamptz,duplicate_of_deal_id uuid);
  insert into public.deals values ('${deal}','${producer}',null,'Synthetic','Client','2025550100','Issued, Not Paid',now(),null);
`);
await db.exec(readFileSync(new URL("../../supabase/migrations/20261130093000_client_service_cases.sql", import.meta.url), "utf8"));
const query = async (sql, params = []) => (await db.query(sql, params)).rows;
const scalar = async (sql, params = []) => (await query(sql, params))[0].result;

assert.equal(await scalar("select has_table_privilege('anon','client_service_cases','SELECT') result"), false);
assert.equal(await scalar("select has_function_privilege('authenticated','client_service_list(uuid)','EXECUTE') result"), false);
assert.equal((await scalar("select client_service_list($1) result", [sam])).deals.length, 0);
assert.equal((await scalar("select client_service_list($1) result", [producer])).deals[0].id, deal);
assert.equal(await scalar("select client_service_claim_deal($1,$2) result", [sam, deal]), null);
const ownedCase = await scalar("select client_service_claim_deal($1,$2) result", [producer, deal]);
assert.ok(ownedCase);
assert.equal(await scalar("select client_service_claim_deal($1,$2) result", [producer, deal]), ownedCase);
assert.equal((await scalar("select client_service_list($1) result", [producer])).deals.length, 0);

const callbackCase = await scalar(`
  insert into client_service_cases(owner_user_id,intent,source,request_key,email)
  values ($1,'policy','callback',$2,'test@example.com') returning id result
`, [sam, key]);
const register = (invitee, old = null, canceled = null, email = "test@example.com", requestKey = key) =>
  scalar(`select client_service_record_booking(
    'fixture-policy','policy','fixture-event',$1,now()+interval '3 days',$2,false,$3,$4,'Test',$5,null
  ) result`, [invitee, canceled, old, requestKey, email]);

assert.equal(await register("original"), callbackCase);
assert.equal(await register("new", "original"), callbackCase);
assert.equal(await register("original", null, "2026-11-30T08:00:00Z"), callbackCase);
assert.equal(await register("original"), callbackCase);
assert.equal(await scalar("select count(*)::int result from client_service_bookings where invitee_uri='original' and canceled_at is not null"), 1);
assert.notEqual(await register("other", null, null, "other@example.com"), callbackCase);

const reversed = await register("child-first", "parent-later", null, "new@example.com", null);
assert.equal(await register("parent-later", null, null, "new@example.com", null), reversed);
assert.equal(await scalar("select count(*)::int result from client_service_bookings where case_id=$1", [reversed]), 2);
assert.equal((await scalar("select client_service_list($1) result", [producer])).cases.length, 1);
assert.equal((await scalar("select client_service_list($1) result", [sam])).cases.find((item) => item.id === callbackCase).booking.canceled_at, null);
await db.close();
console.log("Client service SQL passed role isolation, deal claims, booking identity, cancel replay and reversed reschedule.");
