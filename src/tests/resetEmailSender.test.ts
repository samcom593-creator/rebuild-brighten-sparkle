/**
 * Password-reset emails must go out through send-password-reset (Galaxy-branded,
 * sent by Resend from galaxyfinancial.org). supabase.auth.resetPasswordForEmail
 * sends Supabase's bare default template with a supabase.co link, and on
 * 2026-12-19 that email landed in Gmail spam. The only allowed caller is the
 * fallback in src/lib/accountRecovery.ts, used when the edge function is down.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "..");
const ALLOWED = path.join("lib", "accountRecovery.ts");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      return name === "tests" || name === "__tests__" ? [] : sourceFiles(full);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

function defaultResetCallers(root: string): string[] {
  return sourceFiles(root)
    .filter((file) => /\bresetPasswordForEmail\s*\(/.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(root, file))
    .filter((rel) => rel !== ALLOWED)
    .sort();
}

describe("password reset email sender", () => {
  it("no screen sends Supabase's default reset email", () => {
    expect(defaultResetCallers(SRC)).toEqual([]);
  });

  // Both screens are admin-only (/dashboard/admin, and the credential vault that
  // hides itself for non-admins). Without the account id, send-password-reset
  // answers the same "sent" body whether or not anything was sent, so the admin
  // toast "Reset link sent" would be true only by luck.
  it.each([
    ["components/admin/AgentProfileEditor.tsx", /requestPasswordReset\(email\.trim\(\), agentDetails\.user_id\)/],
    ["components/dashboard/AgentCredentialsPanel.tsx", /requestPasswordReset\(agentEmail\.trim\(\), agentUserId\)/],
  ])("admin screen %s passes the account id, so success means Resend accepted it", (rel, call) => {
    const code = readFileSync(path.join(SRC, rel), "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*)/.test(line))
      .join("\n");
    expect(code).toMatch(call);
  });

  it("accountRecovery keeps one fallback call, only when the edge function is unavailable", () => {
    const source = readFileSync(path.join(SRC, ALLOWED), "utf8");
    expect(source.match(/\bresetPasswordForEmail\s*\(/g)).toHaveLength(1);
    expect(source).toMatch(/if \(unavailable && !targetUserId\)\s*\{\s*const \{ error: fallbackError \} = await supabase\.auth\.resetPasswordForEmail/);
  });
});
