import { createClient } from "https://esm.sh/@supabase/supabase-js@2.90.1";
import { corsHeaders, jsonResponse } from "../_shared/cors.ts";
import { workspaceDenial } from "../_shared/workspace-access.ts";

const reply = (body: unknown, status = 200) =>
  jsonResponse(body, status, { "Cache-Control": "no-store" });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "POST") return reply({ error: "Use POST." }, 405);

  try {
    const denied = await workspaceDenial(req);
    if (denied) return denied;

    const token = req.headers.get("Authorization")?.match(/^Bearer\s+(\S+)$/i)
      ?.[1];
    if (!token) return reply({ error: "Not authenticated" }, 401);
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      {
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    const { data: { user: caller }, error: authError } = await admin.auth
      .getUser(token);
    if (authError || !caller) return reply({ error: "Not authenticated" }, 401);
    const { data: roles, error: rolesError } = await admin.from("user_roles")
      .select("role").eq("user_id", caller.id);
    if (rolesError) {
      return reply({ error: "Could not verify manager access." }, 503);
    }
    if (!roles?.some(({ role }) => role === "va_manager" || role === "admin")) {
      return reply({ error: "Forbidden" }, 403);
    }

    let body: Record<string, unknown> | null;
    try {
      body = await req.json();
    } catch {
      return reply({ error: "Bad request" }, 400);
    }
    const email = typeof body?.email === "string"
      ? body.email.trim().toLowerCase()
      : "";
    const name = body?.full_name || body?.fullName;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return reply({ error: "Invalid email" }, 400);
    }
    if (typeof name !== "string" || !name.trim()) {
      return reply({ error: "Name required" }, 400);
    }
    const fullName = name.trim();
    const providedPassword = body?.password;
    const password =
      typeof providedPassword === "string" && providedPassword.length >= 6
        ? providedPassword
        : "Va1!" + crypto.randomUUID();

    const { data, error: creationError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (creationError || !data.user?.id) {
      if (
        creationError?.code === "email_exists" ||
        creationError?.message.includes("already been registered")
      ) {
        return reply({ error: "That email is already registered." }, 400);
      }
      return reply(
        { error: creationError?.message || "Failed to create VA" },
        500,
      );
    }
    const userId = data.user.id;
    try {
      const cleared = await admin.from("user_roles").delete().eq(
        "user_id",
        userId,
      ).eq("role", "agent");
      if (cleared.error) throw new Error("default role");
      const added = await admin.from("user_roles").insert({
        user_id: userId,
        role: "va",
      })
        .select("user_id,role").single();
      if (
        added.error || added.data?.user_id !== userId ||
        added.data.role !== "va"
      ) throw new Error("VA role");
      const linked = await admin.from("profiles").update({
        full_name: fullName,
        email,
        managed_by: caller.id,
      })
        .eq("user_id", userId).select("user_id,managed_by").single();
      if (
        linked.error || linked.data?.user_id !== userId ||
        linked.data.managed_by !== caller.id
      ) throw new Error("manager link");
    } catch {
      // Compensate only the identity successfully created by this request.
      const rollback = await admin.auth.admin.deleteUser(userId);
      if (rollback.error) {
        console.error(
          "create-va-account: could not roll back incomplete account",
          userId,
        );
        return reply({
          error:
            "Incomplete account setup. Contact an administrator before retrying.",
        }, 500);
      }
      return reply({
        error:
          "Could not finish VA account setup. The new account was removed.",
      }, 500);
    }
    return reply({ ok: true, user_id: userId, email, password });
  } catch {
    return reply({ error: "Unexpected error" }, 500);
  }
});
