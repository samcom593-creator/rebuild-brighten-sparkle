// Exercise both HTTP entrypoints with their real Supabase JS adapter. All HTTP
// requests are captured in memory and only the reserved fixture origin is accepted.
function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}; received ${
        JSON.stringify(actual)
      }`,
    );
  }
}
type Handler = (req: Request) => Promise<Response>;

Deno.test("VA account actions enforce workspace, manager ownership, and confirmed account setup", async () => {
  const origin = "https://va-fixture.invalid";
  const manager = "10000000-0000-4000-8000-000000000001";
  const target = "10000000-0000-4000-8000-000000000002";
  const someoneElse = "10000000-0000-4000-8000-000000000003";
  const realFetch = globalThis.fetch;
  const realServe = Deno.serve;
  const env = {
    SUPABASE_URL: origin,
    SUPABASE_ANON_KEY: "fixture-anon",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
  };
  const originalEnvGet = Object.getOwnPropertyDescriptor(Deno.env, "get")!;
  const handlers: Handler[] = [];
  const calls: string[] = [];
  const createdPasswords: string[] = [];
  let admitted = true,
    admissionStatus = 200,
    sessionVerified = true,
    callerValid = true,
    duplicate = false,
    profileFailure = false;
  let callerRoles = ["va_manager"],
    targetRoles = ["va"],
    owner = manager,
    lastBan: unknown;
  const json = (data: unknown, status = 200) => Response.json(data, { status });
  const user = (id: string) => ({
    id,
    created_at: "2026-01-01T00:00:00Z",
    user_metadata: {},
    app_metadata: {},
    aud: "authenticated",
  });
  try {
    Object.defineProperty(Deno.env, "get", {
      ...originalEnvGet,
      value: (key: string) =>
        Object.hasOwn(env, key) ? env[key as keyof typeof env] : undefined,
    });
    Object.defineProperty(Deno, "serve", {
      configurable: true,
      writable: true,
      value: (handler: Handler) => {
        handlers.push(handler);
      },
    });
    globalThis.fetch = async (input, init) => {
      const r = new Request(input, init),
        url = new URL(r.url),
        method = r.method,
        path = url.pathname;
      if (url.origin !== origin) {
        throw new Error("Unexpected network destination in fixture");
      }
      calls.push(method + " " + path);
      if (path === "/rest/v1/rpc/galaxy_workspace_admitted") {
        return json(admitted, admissionStatus);
      }
      if (path === "/rest/v1/rpc/galaxy_session_verified") {
        return json(sessionVerified);
      }
      if (path === "/auth/v1/user") {
        return callerValid
          ? json(user(manager))
          : json({ message: "Not authenticated" }, 401);
      }
      if (path === "/rest/v1/user_roles" && method === "GET") {
        const found = url.searchParams.get("user_id") === "eq." + manager
          ? callerRoles
          : targetRoles;
        return json(found.map((role) => ({ role })));
      }
      if (path === "/auth/v1/admin/users" && method === "POST") {
        if (duplicate) {
          return json({
            code: "email_exists",
            msg: "User already been registered",
          }, 422);
        }
        const body = await r.json();
        equal(body.email_confirm, true);
        equal(body.email, "va@example.invalid");
        createdPasswords.push(body.password);
        return json(user(target));
      }
      if (path === "/rest/v1/user_roles" && method === "DELETE") {
        equal(url.searchParams.get("role"), "eq.agent");
        equal(url.searchParams.get("user_id"), "eq." + target);
        return new Response(null, { status: 204 });
      }
      if (path === "/rest/v1/user_roles" && method === "POST") {
        const row = await r.json();
        equal(row, { user_id: target, role: "va" });
        return json(row, 201);
      }
      if (path === "/rest/v1/profiles" && method === "PATCH") {
        const row = await r.json();
        equal(row.managed_by, manager);
        equal(row.full_name, "Sample VA");
        return profileFailure
          ? json({ message: "Profile unavailable" }, 500)
          : json({ user_id: target, managed_by: manager });
      }
      if (path === "/rest/v1/profiles" && method === "GET") {
        return json([{ managed_by: owner }]);
      }
      if (path === "/auth/v1/admin/users/" + target && method === "DELETE") {
        return json(user(target));
      }
      if (path === "/auth/v1/admin/users/" + target && method === "PUT") {
        lastBan = (await r.json()).ban_duration;
        return json({
          ...user(target),
          banned_until: lastBan === "none" ? null : "2126-01-01T00:00:00Z",
        });
      }
      throw new Error("Unhandled fixture request " + method + " " + path);
    };
    await import("../create-va-account/index.ts");
    await import("./index.ts");
    const [create, set] = handlers;
    equal(handlers.length, 2);
    const submit = (h: Handler, body: unknown) => {
      calls.length = 0;
      return h(
        new Request(origin + "/action", {
          method: "POST",
          headers: {
            Authorization: "Bearer fixture-caller",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    };
    const createBody = {
      full_name: " Sample VA ",
      email: " VA@example.invalid ",
      password: "CallerProvided87",
    };
    const toggle = { va_user_id: target, action: "disable" };
    for (const h of handlers) {
      admitted = false;
      equal((await submit(h, {})).status, 403);
      equal(calls, ["POST /rest/v1/rpc/galaxy_workspace_admitted"]);
      admissionStatus = 503;
      equal((await submit(h, {})).status, 503);
      equal(calls.length, 1);
      admitted = true;
      admissionStatus = 200;
      callerValid = false;
      equal((await submit(h, {})).status, 401);
      equal(calls, [
        "POST /rest/v1/rpc/galaxy_workspace_admitted",
        "POST /rest/v1/rpc/galaxy_session_verified",
        "GET /auth/v1/user",
      ]);
      // An admitted manager whose sign-in still needs its emailed code is refused before any account work.
      sessionVerified = false;
      callerValid = true;
      equal((await submit(h, {})).status, 403);
      equal(calls, [
        "POST /rest/v1/rpc/galaxy_workspace_admitted",
        "POST /rest/v1/rpc/galaxy_session_verified",
      ]);
      sessionVerified = true;
      callerRoles = ["agent"];
      equal((await submit(h, {})).status, 403);
      equal(calls.length, 4);
      callerRoles = ["va_manager"];
    }
    equal(
      (await submit(create, { full_name: "Test", email: "invalid" })).status,
      400,
    );
    let response = await submit(create, createBody);
    equal(response.status, 200);
    equal(response.headers.get("cache-control"), "no-store");
    equal(await response.json(), {
      ok: true,
      user_id: target,
      email: "va@example.invalid",
      password: createBody.password,
    });
    const fallback = async () =>
      (await (await submit(create, {
        fullName: "Sample VA",
        email: createBody.email,
      })).json()).password;
    const first = await fallback(), second = await fallback();
    equal(typeof first, "string");
    equal(first.length > 20 && first !== second, true);
    equal(createdPasswords, [createBody.password, first, second]);
    duplicate = true;
    equal((await submit(create, createBody)).status, 400);
    duplicate = false;
    equal(calls.some((c) => c.startsWith("DELETE")), false);
    profileFailure = true;
    equal((await submit(create, createBody)).status, 500);
    equal(calls.at(-1), "DELETE /auth/v1/admin/users/" + target);
    profileFailure = false;
    response = await submit(set, toggle);
    equal(response.status, 200);
    equal(await response.json(), { ok: true, disabled: true });
    equal(lastBan, "876000h");
    owner = someoneElse;
    equal((await submit(set, toggle)).status, 403);
    equal(calls.some((c) => c.startsWith("PUT")), false);
    owner = manager;
    targetRoles = ["admin", "va"];
    equal((await submit(set, toggle)).status, 403);
    targetRoles = ["agent"];
    equal((await submit(set, toggle)).status, 403);
    callerRoles = ["admin"];
    targetRoles = ["va"];
    owner = someoneElse;
    response = await submit(set, { ...toggle, action: "enable" });
    equal(await response.json(), { ok: true, disabled: false });
    equal(lastBan, "none");
    equal(calls.some((c) => c.endsWith("/profiles")), false);
  } finally {
    Object.defineProperty(Deno, "serve", {
      configurable: true,
      writable: true,
      value: realServe,
    });
    globalThis.fetch = realFetch;
    Object.defineProperty(Deno.env, "get", originalEnvGet);
  }
});
