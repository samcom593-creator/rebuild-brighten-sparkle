import { workspaceDenial } from "./workspace-access.ts";

const config = { url: "https://fixture.invalid", anonKey: "public-fixture", serviceKey: "worker-fixture" };
const req = (headers: Record<string, string> = {}, method = "POST") => new Request("https://work.invalid", { method, headers });
const unreachable = () => { throw new Error("Unexpected network access"); };

Deno.test("workspace handlers require a user or the exact worker credential; preflights do no work", async () => {
  for (const r of [req({}), req({ authorization: "Bearer public-fixture" }), req({ apikey: "public-fixture" })]) {
    if ((await workspaceDenial(r, config, unreachable))?.status !== 401) throw new Error("Expected sign-in");
  }
  for (const r of [req({ authorization: "Bearer worker-fixture" }), req({ apikey: "worker-fixture" }), req({}, "OPTIONS")]) {
    if (await workspaceDenial(r, config, unreachable)) throw new Error("Worker or preflight rejected");
  }
});
Deno.test("course access uses the caller's token and accepts only a verified positive admission", async () => {
  for (const [body, status, expected] of [["true",200,0],["false",200,403],["{}",200,503],["login",200,503],["null",500,503],["null",401,401],["null",403,403]] as const) {
    const r = req({ authorization: "Bearer student-fixture" });
    const denial = await workspaceDenial(r, config, async (url, options) => {
      const headers = new Headers(options?.headers);
      if (String(url) !== "https://fixture.invalid/rest/v1/rpc/galaxy_workspace_admitted" ||
          headers.get("authorization") !== "Bearer student-fixture" || headers.get("apikey") !== config.anonKey) throw new Error("Wrong caller");
      return new Response(body, { status });
    });
    if ((denial?.status ?? 0) !== expected) throw new Error("Incorrect admission");
  }
});

Deno.test("the scheduler's bot token passes the gate; a wrong token still needs sign-in", async () => {
  const withBot = { ...config, botToken: "scheduler-fixture" };
  if (await workspaceDenial(req({ authorization: "Bearer scheduler-fixture" }), withBot, unreachable)) throw new Error("Scheduler rejected");
  if ((await workspaceDenial(req({ authorization: "Bearer public-fixture" }), withBot, unreachable))?.status !== 401) throw new Error("Anon admitted");
});
