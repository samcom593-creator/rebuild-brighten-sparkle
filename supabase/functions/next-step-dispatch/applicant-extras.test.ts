// Run: deno test --no-check supabase/functions/next-step-dispatch/applicant-extras.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { withApplicantExtras } from "./applicant-extras.ts";

const BODY = '<p>Hi Dee</p><hr style="margin:24px 0"/><p>unsubscribe</p>';
const WINS = [{ first_name: "Cari", days: 84, alp: 21484 }, { first_name: "Meja", days: 70, alp: 20809 }, { first_name: "N", days: 1, alp: 1 }];

Deno.test("block lands above the footer rule with the ask link and two wins", () => {
  const out = withApplicantExtras(BODY, "abc-123", WINS);
  assert(out.indexOf("data-galaxy-extras") < out.indexOf("<hr"));
  assert(out.includes("https://galaxyfinancial.org/status/abc-123#ask"));
  assert(out.includes("Cari joined 84 days ago"));
  assert(!/got licensed|getting paid|already written/i.test(out), "days are since joining, dollars are premium, not pay");
  assert(out.includes("$21,484") && out.includes("$20,809") && !out.includes(">N joined"));
  assert(out.endsWith("<p>unsubscribe</p>"));
});

Deno.test("agents (no application id) and already-decorated bodies are untouched", () => {
  assertEquals(withApplicantExtras(BODY, null, WINS), BODY);
  const once = withApplicantExtras(BODY, "abc", WINS);
  assertEquals(withApplicantExtras(once, "abc", WINS), once);
});

Deno.test("no wins still offers the assistant; no footer appends at the end", () => {
  const out = withApplicantExtras("<p>Hi</p>", "abc", []);
  assert(out.startsWith("<p>Hi</p><div data-galaxy-extras"));
  assert(!out.includes("active policies"));
});

Deno.test("names are escaped", () => {
  assert(withApplicantExtras("<p>x</p>", "a", [{ first_name: "<i>", days: 1, alp: 5 }]).includes("&lt;i&gt;"));
});
