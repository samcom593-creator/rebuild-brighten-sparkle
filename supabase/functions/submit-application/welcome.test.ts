// MP-ONBOARD-ANCHOR-PKG1: the day-0 welcome carries one next step, in Sam's voice, with no
// income claim and no promised call-back.
// Run: deno test --no-check --allow-read supabase/functions/submit-application/welcome.test.ts
import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildApplicantWelcome, subjectName, welcomeVariant } from "./welcome.ts";

const APP = "1afcf998-0eb4-4bb2-9a3a-000000000001";
const base = { applicationId: APP, firstName: "Jordan", lastName: "Lee", email: "jordan@example.com" };

function links(html: string): string[] {
  return [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
}

Deno.test("three variants, chosen by license status", () => {
  assertEquals(welcomeVariant("licensed"), "licensed");
  assertEquals(welcomeVariant("pending"), "pending");
  assertEquals(welcomeVariant("unlicensed"), "unlicensed");
  assertEquals(welcomeVariant(null), "unlicensed");
});

Deno.test("every variant: one primary button and a Discord invitation, the status page, signed Sam", () => {
  for (const licenseStatus of ["licensed", "pending", "unlicensed"]) {
    const w = buildApplicantWelcome({ ...base, licenseStatus });
    const hrefs = links(w.html);
    assert(hrefs.length >= 2 && hrefs.length <= 3, `${licenseStatus}: ${hrefs.length} links`);
    assertEquals((w.html.match(/display:inline-block/g) ?? []).length, 1, `${licenseStatus}: one button`);
    assert(hrefs.some((h) => h.includes(`/status/${APP}`)), `${licenseStatus}: status page link`);
    assertStringIncludes(w.html, ">Sam</p>");
    assertStringIncludes(w.text, "Sam");
    // three sentences at most, the secondary line included (link labels are not sentences)
    const n = sentenceCount(w);
    assert(n >= 1 && n <= 3, `${licenseStatus}: ${n} sentences`);
  }
});

// Sentences in the copy a person reads: the body lines plus the secondary line's lead (a link
// label such as "Open my page" is not a sentence).
function sentenceCount(w: { copy: string[] }): number {
  return (w.copy.join(" ").match(/[.?!](\s|$)/g) ?? []).length;
}

Deno.test("sentence counter: the 2026-11-12 review's licensed welcome had 4; every variant now has 3", () => {
  // the reviewed licensed copy: 2 body lines with 3 sentences + the secondary lead. It is quoted as
  // it read on 2026-11-12, when the call was 15 minutes. The copy that ships today is pinned at 10
  // minutes in the "licensed" test below.
  assertEquals(sentenceCount({ copy: [
    "Jordan, I got your application and saw you're already licensed.",
    "The next step is a 15-minute call with me. Have your NPN and your resident state ready.",
    "Your application page stays open any time.",
  ] }), 4);
  for (const licenseStatus of ["licensed", "pending", "unlicensed"]) {
    const w = buildApplicantWelcome({ ...base, licenseStatus });
    assertEquals(sentenceCount(w), 3, licenseStatus);
    // every sentence the person reads is in the HTML and the text part
    for (const s of w.copy) {
      assertStringIncludes(w.text, s);
      assertStringIncludes(w.html, s.replace(/'/g, "&#39;"));
    }
  }
});

Deno.test("no income claims, no promised call-back, no hype, no emoji, brand is Galaxy Financial", () => {
  for (const licenseStatus of ["licensed", "pending", "unlicensed"]) {
    const w = buildApplicantWelcome({ ...base, licenseStatus });
    const all = `${w.subject}\n${w.html}\n${w.text}`;
    assertEquals(/\$\s?\d|per month|a month|earn|income|six-figure|6-figure/i.test(all), false, `${licenseStatus}: income claim`);
    assertEquals(/within (24|48) hours|will call you|hear from a manager/i.test(all), false, `${licenseStatus}: promise`);
    assertEquals(/most people never|show up|hand-holding|incredible|\bNOW\b|!/.test(all), false, `${licenseStatus}: hype`);
    assertEquals(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(all), false, `${licenseStatus}: emoji`);
    assertEquals(/Apex Financial/i.test(all), false, `${licenseStatus}: retired brand`);
    assertStringIncludes(w.text, "https://discord.gg/JpUWA73UZX");
    assertEquals(links(w.html).filter(l => l === "https://discord.gg/JpUWA73UZX").length, 1);
    assertEquals(/whatsapp/i.test(all), false, `${licenseStatus}: retired channel`);
    assertEquals(/ — .* — /.test(all), false, `${licenseStatus}: em-dash chain`);
  }
});

Deno.test("licensed: the button is the licensed call, prefilled, utm_content = application id", () => {
  const w = buildApplicantWelcome({ ...base, licenseStatus: "licensed" });
  assertEquals(w.variant, "licensed");
  assertEquals(w.subject, "Jordan, book your call with Sam");
  const u = new URL(w.primaryUrl);
  assertEquals(`${u.origin}${u.pathname}`, "https://galaxyfinancial.org/booking/licensed-call");
  assertEquals(u.searchParams.get("utm_content"), APP);
  assertEquals(u.searchParams.get("email"), "jordan@example.com");
  assertStringIncludes(w.html, "NPN");
  // Every live call is 10 minutes since 2026-12-01 (Calendly: licensed-prospect-call-clone, duration 10).
  assertStringIncludes(w.text, "Pick a time for a 10-minute call with me, and have your NPN ready.");
  assertStringIncludes(w.html, "Pick a time for a 10-minute call with me, and have your NPN ready.");
  assertEquals(/\b(15|20|30)[- ]?min/i.test(`${w.subject}\n${w.html}\n${w.text}`), false, "stale call length");
});

Deno.test("unlicensed: status page stays primary and questions go to written support", () => {
  const w = buildApplicantWelcome({ ...base, licenseStatus: "unlicensed" });
  assertEquals(w.subject, "Jordan, your Galaxy application is in");
  assertEquals(links(w.html), [`https://galaxyfinancial.org/status/${APP}`, "https://discord.gg/JpUWA73UZX"]);
  assertEquals(w.secondaryUrl, null);
  assertStringIncludes(w.text, "Reply if you get stuck.");
});

Deno.test("pending: the page offers receipt upload and an exam update", () => {
  const w = buildApplicantWelcome({ ...base, licenseStatus: "pending" });
  assertEquals(w.variant, "pending");
  assertStringIncludes(w.html, "pending");
  assertStringIncludes(w.html, "receipt or certificate");
  assertEquals(/NPN/.test(`${w.subject}\n${w.text}`), false);
  assertEquals(w.primaryUrl, `https://galaxyfinancial.org/status/${APP}`);
});

Deno.test("the pending copy matches the page: receipt upload and milestones are available", async () => {
  const page = await Deno.readTextFile(new URL("../../../src/components/landing/ApplicationConfirmationV2.tsx", import.meta.url));
  const pending = page.slice(page.indexOf("function PendingBody"), page.indexOf("// ---------- Reusable step row"));
  assertStringIncludes(pending, "Upload the receipt or completion certificate");
  const proof = await Deno.readTextFile(new URL("../../../src/components/landing/LicensingProofStep.tsx", import.meta.url));
  assertStringIncludes(proof, 'applicationId ? <LicensingSelfReport');
});

Deno.test("names are escaped in HTML and kept plain (single line) in the subject", () => {
  const w = buildApplicantWelcome({ ...base, firstName: "<b>O'Neil</b>\r\nBcc: x@y.z", licenseStatus: "unlicensed" });
  assertEquals(w.html.includes("<b>"), false);
  assertStringIncludes(w.html, "&lt;b&gt;O&#39;Neil&lt;/b&gt;");
  assertEquals(/[\r\n]/.test(w.subject), false);
  assertEquals(subjectName("  "), "there");
  assertEquals(subjectName(null), "there");
});

Deno.test("only approved Discord invite hosts can replace the default", () => {
  for (const discordUrl of ["https://discord.gg/newRoom", "https://evil.example/discord.gg/abc"]) {
    const w = buildApplicantWelcome({ ...base, discordUrl });
    const expected = discordUrl.includes("evil") ? "https://discord.gg/JpUWA73UZX" : discordUrl;
    assertStringIncludes(w.text, expected);
    assertStringIncludes(w.html, expected);
  }
});
