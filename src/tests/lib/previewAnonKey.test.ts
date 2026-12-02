import { afterEach, describe, expect, it, vi } from "vitest";
import { hostedPreview, isolatedPreviewHtml } from "../../../config/hostedPreview";
import readiness from "../../../api/readiness";
import syncInsuraCloud from "../../../api/sync-insuracloud";

const productionUrl = "https://xrzweoneiieddzxogewk.supabase.co";
const stagingProject = "abcdefghijklmnopqrst";
const stagingUrl = `https://${stagingProject}.supabase.co`;
const publishableKey = "sb_publishable_fixture";
const previewEnv = {
  VERCEL_ENV: "preview",
  VITE_SUPABASE_URL: productionUrl,
  VITE_SUPABASE_PUBLISHABLE_KEY: "inherited_ignored",
};
const dedicated = {
  ...previewEnv,
  GALAXY_PREVIEW_SUPABASE_URL: stagingUrl,
  GALAXY_PREVIEW_SUPABASE_PUBLISHABLE_KEY: publishableKey,
};

function jwt(role: string, ref: string) {
  const payload = Buffer.from(JSON.stringify({ iss: "supabase", role, ref })).toString("base64url");
  return `header.${payload}.signature`;
}

function stubEnv(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

function response() {
  const res = { setHeader: vi.fn(), status: vi.fn(), json: vi.fn(), end: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hosted preview isolation", () => {
  it("uses isolated fixtures when only production environment values are present", () => {
    const result = hostedPreview(previewEnv);
    expect(result?.mode).toBe("fixture");
    expect(result?.url).toMatch(/\.invalid$/);
    expect(result?.key).not.toBe(previewEnv.VITE_SUPABASE_PUBLISHABLE_KEY);
    expect(hostedPreview({ ...dedicated, VERCEL_ENV: "production" })).toBeNull();
    expect(hostedPreview({ ...dedicated, VERCEL_ENV: "" })).toBeNull();
  });

  it("requires a dedicated project and a browser-safe key", () => {
    expect(hostedPreview(dedicated)).toEqual({ mode: "staging", url: stagingUrl, key: publishableKey });
    expect(hostedPreview({ ...dedicated, GALAXY_PREVIEW_SUPABASE_URL: productionUrl })?.mode).toBe("fixture");
    expect(hostedPreview({ ...dedicated, GALAXY_PREVIEW_SUPABASE_URL: `${stagingUrl}/api` })?.mode).toBe("fixture");
    expect(hostedPreview({ ...dedicated, GALAXY_PREVIEW_SUPABASE_PUBLISHABLE_KEY: "sb_secret_fixture" })?.mode).toBe("fixture");
    expect(hostedPreview({ ...dedicated, GALAXY_PREVIEW_SUPABASE_PUBLISHABLE_KEY: jwt("service_role", stagingProject) })?.mode).toBe("fixture");
    expect(hostedPreview({ ...dedicated, GALAXY_PREVIEW_SUPABASE_PUBLISHABLE_KEY: jwt("anon", "wrongproject") })?.mode).toBe("fixture");
    expect(hostedPreview({ ...dedicated, GALAXY_PREVIEW_SUPABASE_PUBLISHABLE_KEY: jwt("anon", stagingProject) })?.mode).toBe("staging");
  });

  it("installs the policy before source scripts and removes the live preconnects", () => {
    const input = `<html><head><script>init()</script><link rel="preconnect" href="${productionUrl}"><link rel="dns-prefetch" href="${productionUrl}"></head><body></body></html>`;
    const result = isolatedPreviewHtml(input, hostedPreview(dedicated)!);
    expect(result.indexOf("Content-Security-Policy")).toBeLessThan(result.indexOf("<script>"));
    expect(result).toContain(`connect-src 'self' ${stagingUrl} wss://${stagingProject}.supabase.co`);
    expect(result).toContain("form-action 'self'");
    expect(result).toContain("noindex, nofollow");
    expect(result).not.toContain(productionUrl);
    const fixture = isolatedPreviewHtml(input, hostedPreview(previewEnv)!);
    expect(fixture).toContain("connect-src 'self';");
    expect(fixture).toContain("live sign-in unavailable");
  });

  it("serves fixture readiness without touching the inherited backend and refuses preview vendor sync", async () => {
    stubEnv({ ...previewEnv, SUPABASE_URL: productionUrl, SUPABASE_ANON_KEY: "inherited-key", GALAXY_PREVIEW_SUPABASE_URL: "", GALAXY_PREVIEW_SUPABASE_PUBLISHABLE_KEY: "" });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const ready = response();
    await readiness({ method: "GET" }, ready);
    expect(ready.status).toHaveBeenCalledWith(200);
    expect(ready.json).toHaveBeenCalledWith(expect.objectContaining({ status: "fixture_ready", database: "isolated" }));

    const sync = response();
    await syncInsuraCloud({ method: "POST" }, sync);
    expect(sync.status).toHaveBeenCalledWith(403);
    expect(sync.json).toHaveBeenCalledWith(expect.objectContaining({ code: "PREVIEW_ISOLATED" }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("probes only the staging backend in preview and still uses production env in production", async () => {
    stubEnv({ ...dedicated, SUPABASE_URL: productionUrl, SUPABASE_ANON_KEY: "production-public-key" });
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response('[{"version":"20260811222000"}]')));
    vi.stubGlobal("fetch", fetch);

    const staging = response();
    await readiness({ method: "HEAD" }, staging);
    expect(staging.status).toHaveBeenCalledWith(200);
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining(stagingUrl), expect.objectContaining({
      redirect: "error", headers: expect.objectContaining({ apikey: publishableKey }),
    }));

    vi.stubEnv("VERCEL_ENV", "production");
    const production = response();
    await readiness({ method: "GET" }, production);
    expect(production.status).toHaveBeenCalledWith(200);
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining(productionUrl), expect.objectContaining({
      headers: expect.objectContaining({ apikey: "production-public-key" }),
    }));
  });
});
