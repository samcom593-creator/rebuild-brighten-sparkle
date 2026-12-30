// lead-number-finder matching rules. A wrong person's number on a card means an agent calls a stranger, and a
// Do Not Call or litigator number means a TCPA claim, so each refusal below is pinned.
// Run: deno test --no-check supabase/functions/_shared/number-finder.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ageCheck,
  bestEmail,
  callableNumbers,
  firstInitialsMatch,
  lastNamesMatch,
  pickPerson,
  type LeadIdentity,
  type TracerfyPerson,
} from "./number-finder.ts";

const lead: LeadIdentity = { first_name: "ROBERT", last_name: "Garcia Jr", age: 66, dob: null };
const robert = (over: Partial<TracerfyPerson> = {}): TracerfyPerson => ({
  first_name: "Rob", last_name: "GARCIA", age: "67", dob: null, deceased: false, litigator: false,
  phones: [
    { number: "4805550100", type: "Landline", dnc: false, tcpa: false, rank: 1 },
    { number: "6025551234", type: "Mobile", dnc: false, tcpa: false, rank: 2 },
  ],
  emails: [{ email: "b@x.com", rank: 2 }, { email: " A@X.com ", rank: 1 }],
  ...over,
});

Deno.test("last names: suffixes, case, accents and hyphenated halves match; different names do not", () => {
  assert(lastNamesMatch("Garcia Jr", "GARCIA"));
  assert(lastNamesMatch("Muñoz", "munoz"));
  assert(lastNamesMatch("Garcia-Lopez", "Lopez"));
  assert(!lastNamesMatch("Garcia", "Garza"));
  assert(!lastNamesMatch("", "Garcia"));
  assert(!lastNamesMatch("Jr", "Jr"));
});

Deno.test("first names compare by initial", () => {
  assert(firstInitialsMatch("Robert", "Rob"));
  assert(!firstInitialsMatch("Robert", "Bob"));
  assert(!firstInitialsMatch(null, "Rob"));
});

Deno.test("ages: within 3 years by age, within 1 by birth year, unknown passes but sorts last", () => {
  assertEquals(ageCheck(lead, robert({ age: "69" })).fits, true);
  assertEquals(ageCheck(lead, robert({ age: "70" })).fits, false);
  const withDob: LeadIdentity = { ...lead, dob: "1960-03-02" };
  assertEquals(ageCheck(withDob, robert({ dob: "1961-07" })).fits, true);
  assertEquals(ageCheck(withDob, robert({ dob: "1962-07", age: "66" })).fits, false); // birth year wins over age
  assertEquals(ageCheck({ ...lead, age: null }, robert({ age: null })), { fits: true, gap: 4 });
});

Deno.test("pickPerson takes the lead, closest age first", () => {
  const v = pickPerson(lead, [robert({ age: "69" }), robert({ age: "66", first_name: "Roberto" })]);
  assertEquals(v.person?.first_name, "Roberto");
  assertEquals(v.why, "2 matches, closest age taken");
});

Deno.test("pickPerson refuses relatives, namesakes of another age and the dead", () => {
  assertEquals(pickPerson(lead, [robert({ first_name: "Maria" })]).person, null);
  assertEquals(pickPerson(lead, [robert({ age: "34" })]).why, "different age");
  assertEquals(pickPerson(lead, [robert({ deceased: true })]).why, "deceased");
  assertEquals(pickPerson(lead, []).why, "nobody found at the address");
  assertEquals(pickPerson(lead, null).person, null);
});

Deno.test("a litigator who could be the lead closes the lead, even beside a clean match", () => {
  const v = pickPerson(lead, [robert(), robert({ litigator: true, age: "65" })]);
  assertEquals(v, { person: null, why: "litigator" });
});

Deno.test("callableNumbers drops Do Not Call and TCPA numbers, puts mobile first, dedupes", () => {
  const p = robert({
    phones: [
      { number: "4805550100", type: "Landline", dnc: false, tcpa: false, rank: 1 },
      { number: "1-602-555-1234", type: "Mobile", dnc: false, tcpa: false, rank: 3 },
      { number: "6235550000", type: "Mobile", dnc: true, tcpa: false, rank: 1 },
      { number: "5205550000", type: "Mobile", dnc: false, tcpa: true, rank: 1 },
      { number: "6025551234", type: "Mobile", dnc: false, tcpa: false, rank: 4 },
      { number: "12345", type: "Mobile", dnc: false, tcpa: false, rank: 1 },
    ],
  });
  assertEquals(callableNumbers(p), ["6025551234", "4805550100"]);
  assertEquals(callableNumbers(null), []);
});

Deno.test("bestEmail takes the top-ranked address, trimmed and lowercased", () => {
  assertEquals(bestEmail(robert()), "a@x.com");
  assertEquals(bestEmail(robert({ emails: [] })), null);
});
