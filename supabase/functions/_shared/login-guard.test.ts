import { base64Utf8 } from "./base64-utf8.ts";
import {
  clientIp, codeHash, describeDevice, locationFrom, maskEmail, networkKey, newSixDigitCode, normalizeCode,
  sessionIdFromJwt, signInCodeEmail, validDeviceId,
} from "./login-guard.ts";

const eq = (a: unknown, b: unknown, m: string) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };

Deno.test("codes are six digits, uniform, and rejection-sample the biased tail", () => {
  for (let i = 0; i < 200; i++) if (!/^\d{6}$/.test(newSixDigitCode())) throw new Error("not six digits");
  let calls = 0;
  const seq = [0xffffffff, 42];
  eq(newSixDigitCode((b) => { b[0] = seq[calls++]; return b; }), "000042", "tail rejected");
  eq(calls, 2, "drew twice");
});

Deno.test("a code hash is bound to the person and the session", async () => {
  const a = await codeHash("u1", "s1", "123456");
  eq(a === await codeHash("u1", "s1", " 123456 "), true, "trim");
  eq(a === await codeHash("u1", "s2", "123456"), false, "other session");
  eq(a === await codeHash("u2", "s1", "123456"), false, "other person");
});

Deno.test("input hygiene", () => {
  eq(normalizeCode("12 34-56"), "123456", "spaces"); eq(normalizeCode("12345"), null, "short"); eq(normalizeCode(null), null, "null");
  eq(validDeviceId("0f8fad5b-d9cb-469f-a165-70867728950e"), "0f8fad5b-d9cb-469f-a165-70867728950e", "uuid");
  eq(validDeviceId("x"), null, "short id"); eq(validDeviceId("<script>alert(1)</script>xxxxxxxx"), null, "markup");
});

Deno.test("location is country + state; city is only a label", () => {
  eq(locationFrom("us", "az", "Phoenix"), { key: "US-AZ", label: "Phoenix, AZ" }, "us");
  eq(locationFrom("US", "AZ", "Tempe")?.key, "US-AZ", "same state other city");
  eq(locationFrom("MX", "SON", "Nogales"), { key: "MX-SON", label: "Nogales, SON, MX" }, "abroad");
  eq(locationFrom("", "AZ", "x"), null, "no country");
  eq(networkKey("71.214.9.8"), "net:71.214", "v4"); eq(networkKey("2600:1700:abcd::1"), "net:2600:1700", "v6");
});

Deno.test("headers, masking, device names, email copy, session claim", () => {
  eq(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" })), "1.2.3.4", "xff");
  eq(clientIp(new Headers({ "cf-connecting-ip": "5.6.7.8", "x-forwarded-for": "1.2.3.4" })), "5.6.7.8", "cf first");
  eq(maskEmail("jordan@galaxy.com"), "jo••••@galaxy.com", "mask");
  eq(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1"), "Safari on iPhone/iPad", "iphone");
  const mail = signInCodeEmail("048213", "Phoenix, AZ", "Chrome on Mac");
  eq(mail.subject, "048213 is your Galaxy sign-in code", "subject");
  eq(mail.text.includes("If this wasn't you"), true, "warning");
  eq(signInCodeEmail("1", "<b>x</b>", "d").html.includes("<b>x</b>"), false, "escaped");
  const payload = base64Utf8(JSON.stringify({ sub: "u", session_id: "0f8fad5b-d9cb-469f-a165-70867728950e" })).replace(/=+$/, "");
  eq(sessionIdFromJwt(`h.${payload}.s`), "0f8fad5b-d9cb-469f-a165-70867728950e", "claim");
  eq(sessionIdFromJwt("garbage"), null, "garbage");
});
