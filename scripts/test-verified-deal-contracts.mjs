// Run on a disposable PostgreSQL engine: PGLITE_MODULE=/path/to/pglite/dist/index.js node scripts/test-verified-deal-contracts.mjs
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const { PGlite } = await import(process.env.PGLITE_MODULE ? pathToFileURL(process.env.PGLITE_MODULE).href : "@electric-sql/pglite");
const db = new PGlite();
const read = (file) => readFile(new URL(file, import.meta.url), "utf8");
try {
  // Large unrelated RPCs referenced by these migrations are outside this fixture.
  await db.exec("set check_function_bodies=off");
  await db.exec(await read("./tests/verified-contract-fixture.sql"));
  for (const migration of ["20261211034000_verified_contract_deal_access", "20261211034100_private_payment_notices", "20261211034200_deal_payment_display"]) {
    await db.exec(await read("../supabase/migrations/" + migration + ".sql"));
  }
  await db.exec(await read("./tests/verified-contract-submission.sql"));
  console.log("Verified contract, submitter, referral and payout checks passed.");
} finally {
  await db.close();
}
