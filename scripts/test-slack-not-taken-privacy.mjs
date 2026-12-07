import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
await db.exec(`
  create table carrier_book_status_events (carrier text, to_bucket text);
  create table outbox_events (
    id serial primary key, destination text, event_type text, payload jsonb,
    status text default 'pending', processed_at timestamptz, locked_at timestamptz,
    last_error_redacted text, updated_at timestamptz
  );
  create table messaging_delivery_receipts (
    outbox_event_id int, status text, next_attempt_at timestamptz, retry_after_seconds int,
    last_error_redacted text, updated_at timestamptz
  );
  create function fn_queue_policy_status_slack() returns trigger language plpgsql as $$
  begin
    insert into outbox_events(destination,event_type,payload)
      values ('slack','policy.status_changed',jsonb_build_object('toBucket',new.to_bucket));
    return new;
  end $$;
  insert into outbox_events(destination,event_type,payload,status) values
    ('slack','policy.status_changed','{"toBucket":"not_taken"}','dead_letter'),
    ('slack','policy.status_changed','{"toBucket":"not_taken"}','delivered'),
    ('email','policy.status_changed','{"toBucket":"not_taken"}','pending');
  insert into messaging_delivery_receipts(outbox_event_id,status)
    values (1,'dead_letter'),(2,'delivered');
`);
await db.exec(await readFile(new URL(
  "../supabase/migrations/20261204013500_slack_not_taken_privacy.sql", import.meta.url,
), "utf8"));
await db.exec(`
  insert into carrier_book_status_events values
    ('ethos','not_taken'),('chubb','not_taken'),('ethos','active');
`);
const rows = async sql => (await db.query(sql)).rows;
assert.equal((await rows("select * from carrier_book_status_events")).length, 3);
assert.deepEqual((await rows("select status from outbox_events order by id")).map(r => r.status),
  ["cancelled_retired", "delivered", "pending", "pending"]);
assert.deepEqual(await rows("select payload->>'toBucket' as bucket from outbox_events where id=4"),
  [{ bucket: "active" }]);
assert.deepEqual((await rows("select status from messaging_delivery_receipts order by outbox_event_id")).map(r => r.status),
  ["suppressed", "delivered"]);
for (const id of [1, 2]) {
  await assert.rejects(db.exec(`update outbox_events set status='pending' where id=${id}`),
    { code: "23514", constraint: "slack_not_taken_policy_terminal" });
}
await assert.rejects(db.exec(`insert into outbox_events(destination,event_type,payload)
  values ('slack','policy.status_changed','{"toBucket":"not_taken"}')`),
  { code: "23514", constraint: "slack_not_taken_policy_terminal" });
await db.close();
console.log("Slack privacy passed for carrier history, new notifications, past deliveries and retries.");
