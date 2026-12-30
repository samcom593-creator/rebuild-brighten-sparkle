import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("a new time on an appointment keeps it an appointment, and anything else becomes a callback", () => {
  const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230105000_appointment_stays_appointment.sql"), "utf8");
  expect(sql).toContain("status = case when p_callback_at is null or status = 'appointment' then status else 'callback' end");
  expect(sql).toMatch(/lead_contact_dnc/); // the do-not-call refusal is still there
});
