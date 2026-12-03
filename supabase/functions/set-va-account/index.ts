import { createClient } from "https://esm.sh/@supabase/supabase-js@2.90.1";
import { corsHeaders, jsonResponse } from "../_shared/cors.ts";
import { workspaceDenial } from "../_shared/workspace-access.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== "POST") return jsonResponse({ error: "Use POST." }, 405);
  try {
    const denied = await workspaceDenial(req);
    if (denied) return denied;

    const token = req.headers.get("Authorization")?.match(/^Bearer\s+(\S+)$/i)
      ?.[1];
    if (!token) return jsonResponse({ error: "Not authenticated" }, 401);
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      {
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    const { data: { user: caller }, error: authError } = await admin.auth
      .getUser(token);
    if (authError || !caller) {
      return jsonResponse({ error: "Not authenticated" }, 401);
    }
    const { data: roles, error: rolesError } = await admin.from("user_roles")
      .select("role").eq("user_id", caller.id);
    if (rolesError) {
      return jsonResponse({ error: "Could not verify manager access." }, 503);
    }
    const isAdmin = roles?.some(({ role }) => role === "admin");
    if (!isAdmin && !roles?.some(({ role }) => role === "va_manager")) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }

    let body: Record<string, unknown> | null;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Bad request" }, 400);
    }
    const target = body?.va_user_id;
    const action = body?.action;
    if (
      typeof target !== "string" || !target ||
      (action !== "disable" && action !== "enable")
    ) {
      return jsonResponse({ error: "Bad request" }, 400);
    }
    if (!isAdmin) {
      const child = await admin.from("profiles").select("managed_by").eq(
        "user_id",
        target,
      ).maybeSingle();
      if (child.error) {
        return jsonResponse({ error: "Could not verify VA ownership." }, 503);
      }
      if (!child.data || child.data.managed_by !== caller.id) {
        return jsonResponse({ error: "Forbidden" }, 403);
      }
    }
    const targetRoles = await admin.from("user_roles").select("role").eq(
      "user_id",
      target,
    );
    if (targetRoles.error) {
      return jsonResponse({ error: "Could not verify VA access." }, 503);
    }
    const vaRoles = targetRoles.data?.map(({ role }) => role) ?? [];
    if (
      !vaRoles.includes("va") ||
      (!isAdmin &&
        vaRoles.some((role) =>
          ["admin", "va_manager", "manager"].includes(role)
        ))
    ) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    const disabled = action === "disable";
    const { data, error } = await admin.auth.admin.updateUserById(target, {
      ban_duration: disabled ? "876000h" : "none",
    });
    if (error) {
      return jsonResponse(
        { error: error.message || "Failed to update access" },
        500,
      );
    }
    const banned = Boolean(
      data.user?.banned_until &&
        Date.parse(data.user.banned_until) > Date.now(),
    );
    if (data.user?.id !== target || banned !== disabled) {
      return jsonResponse({
        error: "The access change could not be confirmed.",
      }, 503);
    }
    return jsonResponse({ ok: true, disabled });
  } catch {
    return jsonResponse({ error: "Unexpected error" }, 500);
  }
});
