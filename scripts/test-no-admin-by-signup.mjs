// Public sign-up creates confirmed logins for a typed address, so no address may become admin on creation
// while the agency already has an admin.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const read = p => readFile(new URL("../" + p, import.meta.url), "utf8");
const ADDRESSES = ["sam@apex-financial.org", "sam.com593@gmail.com", "info@kingofsales.net", "Info@KingOfSales.net", "someone@example.test"];

const admins = async (email, hasAdmin) => {
  await db.exec("truncate user_roles, agents; delete from logins;");
  if (hasAdmin) await db.exec("insert into user_roles values (gen_random_uuid(), 'admin')");
  const { rows } = await db.query("insert into logins(email) values ($1) returning id", [email]);
  return (await db.query("select count(*)::int n from user_roles where user_id = $1 and role = 'admin'", [rows[0].id])).rows[0].n;
};

try {
  await db.exec(`create type app_role as enum ('admin','agent'); create type agent_status as enum ('active');
    create type license_status as enum ('licensed');
    create table user_roles(user_id uuid, role app_role, unique(user_id, role));
    create table agents(user_id uuid, status agent_status, license_status license_status);
    create table logins(id uuid default gen_random_uuid(), email text);`);
  await db.exec(await read("supabase/migrations/20261230143000_no_admin_by_signup.sql"));
  await db.exec("create trigger t after insert on logins for each row execute function auto_admin_for_sam()");

  for (const email of ADDRESSES) assert.equal(await admins(email, true), 0, `${email} became admin by signing up`);
  assert.equal(await admins("info@kingofsales.net", false), 1, "recovery: an agency with no admin must be able to get one back");
  assert.equal(await admins("sam@apex-financial.org", false), 0, "the ended domain never grants admin");

  const claim = await read("supabase/functions/claim-account/index.ts");
  const reserved = claim.match(/const RESERVED = new Set\(\[([\s\S]*?)\]\)/)[1].match(/"[^"]+"/g).map(s => s.slice(1, -1));
  assert.deepEqual([...new Set(reserved)].sort(), ["info@kingofsales.net", "sam.com593@gmail.com", "sam@apex-financial.org"]);
  console.log("no admin by sign-up: all addresses refused");
} finally {
  await db.close();
}
