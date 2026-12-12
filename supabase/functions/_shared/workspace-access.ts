import { errorResponse } from "./cors.ts";
import { presentsServiceKey } from "./send-floor.ts";

interface AccessConfig {
  url: string;
  anonKey: string;
  serviceKey: string;
  /** The scheduler's worker credential (pg_cron sends vault apex_bot_token). */
  botToken?: string;
}

export async function workspaceDenial(
  req: Request,
  config: AccessConfig = {
    url: Deno.env.get("SUPABASE_URL") ?? "",
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    botToken: (Deno.env.get("APEX_BOT_TOKEN") ?? "").trim(),
  },
  request: typeof fetch = fetch,
): Promise<Response | null> {
  // The business handler still authenticates service calls and applies its normal role checks.
  if (req.method === "OPTIONS" || presentsServiceKey(req.headers, config.serviceKey)) return null;
  // 2026-12-09: pg_cron authenticates with the bot token, not the service key. Since this gate landed
  // (#228, 2026-12-04) the hourly onboarding email worker got "Sign in to Galaxy" on every run and new
  // hires stopped receiving their links. The handler still checks the bot token itself.
  if (config.botToken && presentsServiceKey(req.headers, config.botToken)) return null;
  const authorization = req.headers.get("authorization");
  if (!authorization || !/^Bearer\s+\S+$/i.test(authorization) || authorization.replace(/^Bearer\s+/i, "") === config.anonKey) {
    return errorResponse("Sign in to Galaxy.", 401, "AUTH_REQUIRED");
  }
  const unavailable = () => errorResponse("Galaxy couldn’t check your workspace access. Try again.", 503, "ACCESS_UNAVAILABLE");
  if (!config.url || !config.anonKey) return unavailable();
  try {
    const response = await request(new URL("/rest/v1/rpc/galaxy_workspace_admitted", config.url), {
      method: "POST",
      headers: { apikey: config.anonKey, Authorization: authorization, "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401) return errorResponse("Sign in to Galaxy.", 401, "AUTH_REQUIRED");
    if (response.status === 403) return errorResponse("Workspace access is required.", 403, "WORKSPACE_REQUIRED");
    if (!response.ok) return unavailable();
    const admitted: unknown = await response.json();
    if (admitted === true) return null;
    if (admitted !== false) return unavailable();
    return errorResponse("Complete the required training and check your team access in Galaxy.", 403, "WORKSPACE_REQUIRED");
  } catch {
    return unavailable();
  }
}
