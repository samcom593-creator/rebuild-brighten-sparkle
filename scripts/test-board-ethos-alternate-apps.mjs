// An Ethos application that was only "approved instantly" is not a second sale when the same
// client's real policy exists. Runs the real migration against synthetic PostgreSQL data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const migration = async name => readFile(new URL("../supabase/migrations/" + name, import.meta.url), "utf8");
const helpers = await migration("20261124031500_carrier_book_truth.sql");
const fix = await migration("20261219223500_board_ethos_alternate_applications.sql");
const writer = "00000000-0000-4000-8000-000000000010";
const other = "00000000-0000-4000-8000-000000000020";

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table carriers(id int primary key, name text);
    create table agents(id uuid primary key, display_name text);
    create table deals(id int, source text, agent_id uuid, annual_premium numeric, status text, carrier_id int,
      policy_number text, client_first_name text, client_last_name text, client_dob date,
      application_date date, created_at timestamptz default now());
    create table carrier_book_policies(carrier text, policy_key text, site_deal_id int, agent_id uuid,
      agent_name text, client_name text, product text, policy_number text, annual_premium numeric,
      sold_on date, effective_on date, status_bucket text, status_pre text, insured_age smallint, updated_at timestamptz);
    create table carrier_policies(id int, matched_deal_id int, policy_number text, carrier_name text, agent_id uuid,
      agent_raw text, client_first_name text, client_last_name text, annual_premium numeric, effective_date date,
      policy_status text, updated_at timestamptz);
    create table production_external_deals(source text, carrier text, policy_number text, status text, agent_id uuid);
    create table v_carrier_dead_site_deals(deal_id int);
    create table v_agentlink_book_scoped(carrier text, policy_number text, agent_id uuid, agent_name text, is_dead boolean);
    create function api_is_full_reader() returns boolean language sql stable as $$select false$$;
    create function production_can_read_agent(uuid) returns boolean language sql stable as $$select true$$;
    create function fn_agent_is_roster_excluded(uuid) returns boolean language sql stable as $$select false$$;
    create function fn_book_agent_name_known(text) returns boolean language sql stable as $$select true$$;
  `);
  await db.exec(helpers.slice(helpers.indexOf("create or replace function public.fn_carrier_bucket_written"),
    helpers.indexOf("create or replace function", helpers.indexOf("create or replace function public.fn_carrier_pn_key") + 1)));
  await db.exec(fix);

  await db.exec(`
    insert into carriers values (1,'Ethos'),(2,'Chubb');
    insert into agents values ('${writer}','Writer'),('${other}','Other');
    insert into deals(id,source,agent_id,annual_premium,status,carrier_id,policy_number,client_first_name,client_last_name,client_dob,application_date) values
      (10,'apex_native','${writer}',1242.96,'submitted',1,'3000000010','Wanda','Griffin','1950-09-07','2026-12-12'),
      (11,'apex_native','${writer}',1338,'submitted',1,'TA9000000011','Paula','Otates','1949-06-01','2026-12-08'),
      (12,'apex_native','${writer}',900,'submitted',1,'TA9000000012','Karl','Zed','1966-01-01','2026-12-08'),
      (13,'apex_native','${writer}',800,'submitted',1,'TA9000000013','Hank','Q','1900-01-01','2026-12-09'),
      (14,'apex_native','${writer}',700,'not_taken',1,'TA9000000014','Nora','Vance','1956-01-01','2026-12-08');
    insert into v_carrier_dead_site_deals values (12);
    insert into carrier_book_policies(carrier,policy_key,site_deal_id,agent_id,client_name,policy_number,annual_premium,
      sold_on,status_bucket,status_pre,insured_age)
      select c, fn_carrier_pn_key(pn), link, agent::uuid, who, pn, ap, sold::date, bucket, pre, age from (values
        -- one client, three applications: two re-quotes and the policy that was posted
        ('Ethos','TA1000000001',null::int,'${writer}','Wanda G',1737.12,'2026-12-11','pending','APPROVED_INSTANT',74::smallint),
        ('Ethos','TA1000000002',null,'${other}','Wanda Griffinpflugfelder',1251.60,'2026-12-12','pending','APPROVED_INSTANT',76),
        ('Ethos','3000000010',10,'${other}','Wanda Griffinpflugfelder',1239.36,'2026-12-12','pending','COMPLETED',76),
        -- completed application plus an unfinished alternate, neither posted
        ('Ethos','3500000004',null,'${writer}','Dana Warnke',615,'2026-12-17','pending','COMPLETED',56),
        ('Ethos','GA1000000005',null,'${writer}','Dana Warnke',321,'2026-12-17','pending','APPROVED_INSTANT',56),
        -- a lone approved application still counts
        ('Ethos','GA1000000006',null,'${writer}','Rhonda L',891,'2026-12-17','pending','APPROVED_INSTANT',56),
        -- two unfinished re-quotes: only the newest counts
        ('Ethos','TA1000000007',null,'${writer}','Jon S',830,'2026-12-01','pending','APPROVED_INSTANT',70),
        ('Ethos','TA1000000008',null,'${writer}','Jon S',845,'2026-12-03','pending','APPROVED_INSTANT',70),
        -- same initials, different person (ages 30 apart)
        ('Ethos','TA1000000009',null,'${writer}','Mary S',600,'2026-12-10','pending','APPROVED_INSTANT',40),
        ('Ethos','TA1000000010',null,'${writer}','Mary S',650,'2026-12-09','active','COMPLETED',70),
        -- same client, applications more than 7 days apart
        ('Ethos','TA1000000011',null,'${writer}','John P',500,'2026-12-10','pending','APPROVED_INSTANT',66),
        ('Ethos','TA1000000012',null,'${writer}','John P',550,'2026-11-20','active','COMPLETED',66),
        -- the alternate's sibling is a posted native deal under a different policy number
        ('Ethos','TA1000000013',null,'${writer}','paula o',1338,'2026-12-08','pending','APPROVED_INSTANT',77),
        -- the native sibling is dead at the carrier, so it suppresses nothing
        ('Ethos','TA1000000014',null,'${writer}','Karl Z',900,'2026-12-08','pending','APPROVED_INSTANT',60),
        -- the native sibling's placeholder birth date does not block the match
        ('Ethos','TA1000000015',null,'${writer}','Hank Q',800,'2026-12-08','pending','APPROVED_INSTANT',70),
        -- the native sibling was not taken, so it suppresses nothing
        ('Ethos','TA1000000016',null,'${writer}','Nora V',700,'2026-12-08','pending','APPROVED_INSTANT',70),
        -- a first name alone is not enough to call two applications one client
        ('Ethos','TA1000000017',null,'${writer}','adrienne',400,'2026-12-08','pending','APPROVED_INSTANT',50),
        ('Ethos','TA1000000018',null,'${writer}','adrienne',450,'2026-12-08','active','COMPLETED',50),
        -- the rule is Ethos-only
        ('Chubb','CB1000000019',null,'${writer}','Lou B',300,'2026-12-08','pending','APPROVED_INSTANT',60),
        ('Chubb','CB1000000020',null,'${writer}','Lou B',350,'2026-12-08','active','COMPLETED',60)
      ) v(c, pn, link, agent, who, ap, sold, bucket, pre, age);
  `);

  const { rows } = await db.query(
    "select policy_number, counts_as_written from v_unlogged_carrier_book order by policy_number");
  const shown = rows.map(r => r.policy_number);
  assert.deepEqual(shown, [
    "3500000004",   // Dana's completed policy
    "CB1000000019", "CB1000000020", // Chubb untouched
    "GA1000000006", // lone approved application
    "TA1000000008", // newest of two re-quotes
    "TA1000000009", "TA1000000010", // different Mary S
    "TA1000000011", "TA1000000012", // John P, 20 days apart
    "TA1000000014", // Karl's posted deal is dead at the carrier
    "TA1000000016", // Nora's posted deal was not taken
    "TA1000000017", "TA1000000018", // first name only
  ], "only real sales stay on the board");
  for (const gone of ["TA1000000001", "TA1000000002", "GA1000000005", "TA1000000007", "TA1000000013", "TA1000000015"]) {
    assert.ok(!shown.includes(gone), `${gone} is an unfinished alternate and must not count`);
  }
  assert.ok(!shown.includes("3000000010"), "the posted policy is counted once, as the native deal");
  assert.ok(rows.every(r => r.counts_as_written), "every kept fixture row is written business");

  // An alternate that Ethos later completes counts again on its own.
  await db.exec(`update carrier_book_policies set status_pre = 'COMPLETED' where policy_number = 'GA1000000005'`);
  const after = await db.query("select 1 from v_unlogged_carrier_book where policy_number = 'GA1000000005'");
  assert.equal(after.rows.length, 1, "a completed second policy is a real second sale");

  const key = await db.query(`select fn_book_client_key('  Wanda   Griffinpflugfelder ') a, fn_book_client_key('Wanda G') b,
    fn_book_client_key('adrienne') c, fn_book_client_key(null) d`);
  assert.deepEqual(key.rows[0], { a: "wanda:g", b: "wanda:g", c: null, d: null });

  console.log("board-ethos-alternate-apps: 13 kept, 6 alternates removed, completed alternate restored");
} finally {
  await db.close();
}
