// Run: deno test supabase/functions/youtube-comments/google-token.test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { googleTokenExpiry, googleTokenFresh } from "./google-token.ts";

const now = Date.parse("2026-12-24T08:15:04Z");
const inS = (s: number) => new Date(now + s * 1000).toISOString();

Deno.test("the 2026-12-24 row: 238 hours out is a bad write, so refresh", () => {
  assertEquals(googleTokenFresh(inS(238 * 3600), now), false);
});
Deno.test("a normal one-hour token is used, a nearly dead or dead one is not", () => {
  assertEquals(googleTokenFresh(inS(3599), now), true);
  assertEquals(googleTokenFresh(inS(600), now), true);
  assertEquals(googleTokenFresh(inS(60), now), false);
  assertEquals(googleTokenFresh(inS(-60), now), false);
});
Deno.test("missing or unreadable expiry means refresh", () => {
  for (const v of [null, undefined, "", "not a date"]) assertEquals(googleTokenFresh(v, now), false);
});
Deno.test("saved expiry is capped at an hour and never invalid", () => {
  assertEquals(googleTokenExpiry(3599, now), inS(3599));
  for (const v of [856800, undefined, null, "abc", -5]) assertEquals(googleTokenExpiry(v, now), inS(3600));
});
