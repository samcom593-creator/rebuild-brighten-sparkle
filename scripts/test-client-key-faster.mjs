// fn_book_client_key was rewritten for speed (20261230123000). Its answers feed the deal book, so the
// earlier definition and the new one must agree on every awkward name.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const migration = name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const before = await migration("20261219223500_board_ethos_alternate_applications.sql");
const start = before.indexOf("create or replace function public.fn_book_client_key");
assert.ok(start >= 0, "the earlier definition moved; point this test at it");
const end = before.indexOf(";", before.indexOf("$$", before.indexOf("$$", start) + 2)) + 1;

const names = [null, "", " ", "a", "a ", "Ann Bee", "  Ann   B ", "\tAnn Bee", "Ann\tBee", "Ann Bee\n", "Ann  ", " \t ",
  "\u00a0Ann Bee", "Ann\u00a0Bee", "ANN-MARIE o'Neil", "x y z", "ÉLODIE Ünal", "😀 b", "Ann (Bee)", "Ann :B"];
const keys = async () => (await db.query(
  "select public.fn_book_client_key(n) as k from unnest($1::text[]) with ordinality u(n, i) order by i", [names])).rows.map(r => r.k);

try {
  await db.exec(before.slice(start, end));
  const old = await keys();
  assert.equal(old[5], "ann:b");
  assert.equal(old[1], null);
  await db.exec(await migration("20261230123000_client_key_faster.sql"));
  assert.deepEqual(await keys(), old);
  const { rows } = await db.query("select provolatile v, proconfig c from pg_proc where proname = 'fn_book_client_key'");
  assert.equal(rows[0].v, "i");
  assert.equal(rows[0].c, null, "a per-call setting makes every deal-book read slower");
  console.log(`client key: ${names.length} names agree`);
} finally {
  await db.close();
}
