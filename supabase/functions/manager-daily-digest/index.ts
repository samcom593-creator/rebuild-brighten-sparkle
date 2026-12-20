import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { Resend } from "npm:resend@2.0.0";
import { gateResend } from "../_shared/resend-gate.ts";
import { requireSendAuth } from "../_shared/require-send-auth.ts";
import { safeEqual } from "../_shared/send-floor.ts";

// PL-WIB-DIGEST-GATE (2026-10-25). verify_jwt is false and this handler read no
// credential, so any POST mailed the digest to every active manager with a CC
// to Sam. It keeps no per-day marker, so each POST is another full round: the
// 2026-10-23 05:47Z boot probe produced a second 'Manager Daily Digest' run for
// the 10-22 slot. Callers that exist: pg_cron job 19 (apex_bot_token bearer),
// system-health-check's missed-slot re-fire (service role key), AutomationHub's
// Run button (admin JWT, /dashboard/automation is requireAdmin).
const BOT_TOKEN = (Deno.env.get("APEX_BOT_TOKEN") ?? "").trim();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

async function logRun(
  supabase: any,
  status: "success" | "error",
  affected: number,
  duration: number,
  errorMessage?: string,
) {
  try {
    await supabase.from("automation_runs").insert({
      automation_name: "Manager Daily Digest",
      ran_at: new Date().toISOString(),
      status,
      agents_affected: affected,
      duration_ms: duration,
      error_message: errorMessage ?? null,
    });
  } catch (e) {
    console.error("Failed to log automation_run:", e);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  const isBot = BOT_TOKEN !== "" && bearer !== "" && safeEqual(bearer, BOT_TOKEN);
  if (!isBot) {
    const auth = await requireSendAuth(req);
    if (!auth.ok) {
      return new Response(
        JSON.stringify({ error: auth.error ?? "unauthorized" }),
        { status: auth.status, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  const startedAt = Date.now();
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  try {
    const resendKey = Deno.env.get("RESEND_API_KEY");
    if (!resendKey) {
      console.error("RESEND_API_KEY missing — cannot send digests");
      await logRun(supabase, "error", 0, Date.now() - startedAt, "RESEND_API_KEY missing");
      return new Response(
        JSON.stringify({ error: "RESEND_API_KEY not configured" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    const resend = gateResend(new Resend(resendKey));

    console.log("Generating manager daily digests...");

    // Get all managers
    const { data: managerRoles } = await supabase
      .from("user_roles")
      .select("user_id")
      .eq("role", "manager");

    if (!managerRoles?.length) {
      console.log("No managers found");
      return new Response(
        JSON.stringify({ success: true, sent: 0 }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const managerUserIds = managerRoles.map(r => r.user_id);

    // Get manager agent records
    const { data: managerAgents } = await supabase
      .from("agents")
      .select("id, user_id")
      .in("user_id", managerUserIds)
      .eq("status", "active");

    if (!managerAgents?.length) {
      return new Response(
        JSON.stringify({ success: true, sent: 0 }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Get manager profiles
    const { data: managerProfiles } = await supabase
      .from("profiles")
      .select("user_id, full_name, email")
      .in("user_id", managerUserIds);

    const profileMap = new Map(managerProfiles?.map(p => [p.user_id, p]) || []);

    // Production days are America/Phoenix business days, the roster's convention (builders-5).
    const today = new Date();
    const phoenixDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix" }).format(d);
    const todayStr = phoenixDay(today);
    const shiftDay = (ymd: string, days: number) => {
      const d = new Date(`${ymd}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const yesterdayStr = shiftDay(todayStr, -1);
    // This week's start (Sunday) in Phoenix.
    const weekStartStr = shiftDay(todayStr, -new Date(`${todayStr}T12:00:00Z`).getUTCDay());

    let sentCount = 0;
    const crmUrl = "https://galaxyfinancial.org/dashboard/crm";

    for (const manager of managerAgents) {
      const profile = profileMap.get(manager.user_id);
      if (!profile?.email) continue;

      const firstName = profile.full_name?.split(" ")[0] || "Manager";

      // The whole team, by the roster's one downline definition (builders-4): the same walk
      // My Team, team targets and the manager home use, so the digest counts the same people.
      const { data: downline, error: downlineError } = await supabase
        .rpc("get_downline_agent_ids", { p_root_agent_id: manager.id });
      if (downlineError) {
        console.error("manager-daily-digest: downline read failed", manager.id, downlineError);
        continue;
      }
      const downlineIds = (downline ?? [])
        .map((r: { agent_id: string }) => r.agent_id)
        .filter((id: string) => id && id !== manager.id);
      if (downlineIds.length === 0) continue;

      const { data: teamAgents } = await supabase
        .from("agents")
        .select(`
          id,
          user_id,
          onboarding_stage,
          is_deactivated,
          attendance_status,
          created_at,
          field_training_started_at
        `)
        .in("id", downlineIds)
        .eq("is_deactivated", false)
        .eq("status", "active");

      if (!teamAgents || teamAgents.length === 0) continue;

      // ---- Never called (applications attributed to this manager) ----
      // The Call list's definition (src/lib/recruitingQueues.ts, hasRecordedContact): a person
      // is "never called" while no outcome was recorded (last_contact_outcome_at) and
      // last_contacted_at is unset. The legacy contacted_at column is never read, so this
      // digest cannot disagree with the list a manager opens from it. Same scope as the
      // worklist: live, a real application, not a known duplicate.
      const { data: uncalledApps, error: uncalledError } = await supabase
        .from("applications")
        .select("id, license_status")
        .eq("assigned_agent_id", manager.id)
        .eq("record_type", "application")
        .or("is_duplicate.is.null,is_duplicate.eq.false")
        .is("last_contact_outcome_at", null)
        .is("last_contacted_at", null)
        .is("terminated_at", null);
      if (uncalledError) console.error("manager-daily-digest: never-called count failed", uncalledError);

      // A failed count is unknown, never zero: the section says so instead of hiding.
      const uncalledKnown = !uncalledError && Array.isArray(uncalledApps);
      const uncalledRows = uncalledKnown ? uncalledApps : [];
      const uncalledLicensed = uncalledRows.filter(a => a.license_status === "licensed").length;
      const uncalledUnlicensed = uncalledRows.filter(a => a.license_status === "unlicensed").length;
      const uncalledUnknown = uncalledRows.filter(a => a.license_status !== "licensed" && a.license_status !== "unlicensed").length;
      const totalUncalled = uncalledRows.length;

      const teamIds = teamAgents.map(a => a.id);

      // Team production from mat_production_unified, the source My Team reads (one row per posted
      // sale). daily_production held 48 rows in 14 days, so the old totals read far below the truth.
      const { data: weekRows } = await supabase
        .from("mat_production_unified")
        .select("agent_id, annual_premium, posted_date")
        .in("agent_id", teamIds)
        .gte("posted_date", weekStartStr)
        .lte("posted_date", todayStr);
      const asDaily = (rows: typeof weekRows) => (rows ?? []).map(r => ({
        agent_id: r.agent_id as string, aop: Number(r.annual_premium) || 0, deals_closed: 1,
      }));
      const weeklyProduction = asDaily(weekRows);
      const yesterdayProduction = asDaily((weekRows ?? []).filter(r => r.posted_date === yesterdayStr));

      // Get team profiles for names
      const teamUserIds = teamAgents.map(a => a.user_id).filter(Boolean);
      const { data: teamProfiles } = await supabase
        .from("profiles")
        .select("user_id, full_name")
        .in("user_id", teamUserIds);

      const teamProfileMap = new Map(teamProfiles?.map(p => [p.user_id, p.full_name]) || []);

      // Calculate stats
      // Every live onboarding_stage lands in a bucket (builders-5): pre_licensed counts as in course,
      // live and evaluated both count as live. Before, 41 live and 39 pre_licensed fell in none.
      const COURSE_STAGES = ["onboarding", "pre_licensed", "training_online"];
      const inCourse = teamAgents.filter(a => COURSE_STAGES.includes(a.onboarding_stage || "")).length;
      const inTraining = teamAgents.filter(a => a.onboarding_stage === "in_field_training").length;
      const live = teamAgents.filter(a => ["live", "evaluated"].includes(a.onboarding_stage || "")).length;
      const criticalAttendance = teamAgents.filter(a => a.attendance_status === "critical").length;

      // Yesterday's totals
      const yesterdayALP = yesterdayProduction?.reduce((sum, p) => sum + (Number(p.aop) || 0), 0) || 0;
      const yesterdayDeals = yesterdayProduction?.reduce((sum, p) => sum + (p.deals_closed || 0), 0) || 0;

      // Weekly totals
      const weeklyALP = weeklyProduction?.reduce((sum, p) => sum + (Number(p.aop) || 0), 0) || 0;
      const weeklyDeals = weeklyProduction?.reduce((sum, p) => sum + (p.deals_closed || 0), 0) || 0;

      // Find top producer of the week
      const weeklyByAgent = new Map<string, number>();
      weeklyProduction?.forEach(p => {
        const current = weeklyByAgent.get(p.agent_id) || 0;
        weeklyByAgent.set(p.agent_id, current + (Number(p.aop) || 0));
      });

      let topProducer = { name: "N/A", alp: 0 };
      weeklyByAgent.forEach((alp, agentId) => {
        if (alp > topProducer.alp) {
          const agent = teamAgents.find(a => a.id === agentId);
          const name = agent ? teamProfileMap.get(agent.user_id) : null;
          topProducer = { name: name || "Unknown", alp };
        }
      });

      // Find stalled agents in course (3+ days without progress)
      const { data: courseProgress } = await supabase
        .from("onboarding_progress")
        .select("agent_id, completed_at")
        .in("agent_id", teamIds);

      const stalledAgents: string[] = [];
      const courseAgentIds = teamAgents
        .filter(a => COURSE_STAGES.includes(a.onboarding_stage || ""))
        .map(a => a.id);

      for (const agentId of courseAgentIds) {
        const agentProgress = courseProgress?.filter(p => p.agent_id === agentId) || [];
        const lastActivity = agentProgress
          .map(p => p.completed_at)
          .filter(Boolean)
          .sort()
          .pop();

        const agent = teamAgents.find(a => a.id === agentId);
        const refDate = lastActivity ? new Date(lastActivity) : new Date(agent?.created_at || today);
        const daysSince = Math.floor((today.getTime() - refDate.getTime()) / (1000 * 60 * 60 * 24));

        if (daysSince >= 3) {
          const name = agent ? teamProfileMap.get(agent.user_id) : null;
          if (name) stalledAgents.push(name);
        }
      }

      // Build email using TABLE-BASED layouts (no flexbox)
      const emailHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
          </head>
          <body style="margin: 0; padding: 0; font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #0f0f23;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #0f0f23; padding: 20px;">
              <tr>
                <td align="center">
                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 600px; background: linear-gradient(180deg, #1a1a2e 0%, #0f0f23 100%); border-radius: 16px; overflow: hidden;">
              
                    <!-- Header -->
                    <tr>
                      <td style="background: linear-gradient(135deg, #00d4ff 0%, #0099cc 100%); padding: 24px; text-align: center;">
                        <h1 style="margin: 0; color: #ffffff; font-size: 24px; font-weight: 700;">
                          ☀️ Good Morning, ${firstName}!
                        </h1>
                        <p style="margin: 8px 0 0; color: rgba(255,255,255,0.9); font-size: 14px;">
                          Here's your team's daily digest
                        </p>
                      </td>
                    </tr>
              
                    <!-- Body -->
                    <tr>
                      <td style="padding: 24px;">
                        
                        <!-- Team Overview - 3 columns using table -->
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-bottom: 24px;">
                          <tr>
                            <td width="33%" style="padding: 0 4px 0 0;">
                              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(0, 212, 255, 0.1); border: 1px solid rgba(0, 212, 255, 0.3); border-radius: 12px;">
                                <tr>
                                  <td style="padding: 16px; text-align: center;">
                                    <p style="color: #888; font-size: 12px; margin: 0;">In Course</p>
                                    <p style="color: #00d4ff; font-size: 28px; font-weight: 700; margin: 4px 0 0;">${inCourse}</p>
                                  </td>
                                </tr>
                              </table>
                            </td>
                            <td width="33%" style="padding: 0 4px;">
                              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(0, 212, 255, 0.1); border: 1px solid rgba(0, 212, 255, 0.3); border-radius: 12px;">
                                <tr>
                                  <td style="padding: 16px; text-align: center;">
                                    <p style="color: #888; font-size: 12px; margin: 0;">In Training</p>
                                    <p style="color: #00d4ff; font-size: 28px; font-weight: 700; margin: 4px 0 0;">${inTraining}</p>
                                  </td>
                                </tr>
                              </table>
                            </td>
                            <td width="33%" style="padding: 0 0 0 4px;">
                              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(0, 212, 255, 0.1); border: 1px solid rgba(0, 212, 255, 0.3); border-radius: 12px;">
                                <tr>
                                  <td style="padding: 16px; text-align: center;">
                                    <p style="color: #888; font-size: 12px; margin: 0;">Live</p>
                                    <p style="color: #00d4ff; font-size: 28px; font-weight: 700; margin: 4px 0 0;">${live}</p>
                                  </td>
                                </tr>
                              </table>
                            </td>
                          </tr>
                        </table>
                        
                        <!-- Yesterday's Production -->
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(255, 255, 255, 0.05); border-radius: 12px; margin-bottom: 16px;">
                          <tr>
                            <td style="padding: 20px;">
                              <h3 style="color: #e0e0e0; font-size: 14px; margin: 0 0 16px; font-weight: 600;">📊 Yesterday's Production</h3>
                              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                                <tr>
                                  <td style="color: #888; padding: 4px 0;">ALP</td>
                                  <td style="color: #00ff88; font-weight: 700; text-align: right; padding: 4px 0;">$${yesterdayALP.toLocaleString()}</td>
                                </tr>
                                <tr>
                                  <td style="color: #888; padding: 4px 0;">Deals Closed</td>
                                  <td style="color: #00ff88; font-weight: 700; text-align: right; padding: 4px 0;">${yesterdayDeals}</td>
                                </tr>
                              </table>
                            </td>
                          </tr>
                        </table>
                        
                        <!-- Weekly Progress -->
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(255, 255, 255, 0.05); border-radius: 12px; margin-bottom: 16px;">
                          <tr>
                            <td style="padding: 20px;">
                              <h3 style="color: #e0e0e0; font-size: 14px; margin: 0 0 16px; font-weight: 600;">📈 This Week</h3>
                              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                                <tr>
                                  <td style="color: #888; padding: 4px 0;">Total ALP</td>
                                  <td style="color: #00d4ff; font-weight: 700; text-align: right; padding: 4px 0;">$${weeklyALP.toLocaleString()}</td>
                                </tr>
                                <tr>
                                  <td style="color: #888; padding: 4px 0;">Total Deals</td>
                                  <td style="color: #00d4ff; font-weight: 700; text-align: right; padding: 4px 0;">${weeklyDeals}</td>
                                </tr>
                                ${topProducer.alp > 0 ? `
                                <tr>
                                  <td style="color: #888; padding: 4px 0;">Top Producer</td>
                                  <td style="color: #ffd700; font-weight: 700; text-align: right; padding: 4px 0;">🏆 ${topProducer.name} ($${topProducer.alp.toLocaleString()})</td>
                                </tr>
                                ` : ''}
                              </table>
                            </td>
                          </tr>
                        </table>
                        
                        <!-- Alerts Section -->
                        ${(criticalAttendance > 0 || stalledAgents.length > 0) ? `
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(255, 68, 68, 0.1); border: 1px solid rgba(255, 68, 68, 0.3); border-radius: 12px; margin-bottom: 16px;">
                          <tr>
                            <td style="padding: 20px;">
                              <h3 style="color: #ff4444; font-size: 14px; margin: 0 0 12px; font-weight: 600;">⚠️ Needs Attention</h3>
                              ${criticalAttendance > 0 ? `
                              <p style="color: #e0e0e0; font-size: 14px; margin: 0 0 8px;">
                                <strong>${criticalAttendance}</strong> agent${criticalAttendance > 1 ? 's' : ''} with critical attendance
                              </p>
                              ` : ''}
                              ${stalledAgents.length > 0 ? `
                              <p style="color: #e0e0e0; font-size: 14px; margin: 0;">
                                <strong>Stalled in course:</strong> ${stalledAgents.join(", ")}
                              </p>
                              ` : ''}
                            </td>
                          </tr>
                        </table>
                        ` : ''}
                        
                        ${!uncalledKnown ? `
                        <!-- Never called: count unavailable (unknown is never shown as zero) -->
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(255, 165, 0, 0.1); border: 1px solid rgba(255, 165, 0, 0.3); border-radius: 12px; margin-bottom: 16px;">
                          <tr>
                            <td style="padding: 20px;">
                              <h3 style="color: #ffa500; font-size: 14px; margin: 0 0 8px; font-weight: 600;">📞 Never called</h3>
                              <p style="color: #888; font-size: 14px; margin: 0;">The count could not be loaded for this digest. Open the Call list to see who is waiting.</p>
                            </td>
                          </tr>
                        </table>
                        ` : totalUncalled > 0 ? `
                        <!-- Never called (same rule as the Call list) -->
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background: rgba(255, 165, 0, 0.1); border: 1px solid rgba(255, 165, 0, 0.3); border-radius: 12px; margin-bottom: 16px;">
                          <tr>
                            <td style="padding: 20px;">
                              <h3 style="color: #ffa500; font-size: 14px; margin: 0 0 12px; font-weight: 600;">📞 Never called (${totalUncalled})</h3>
                              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                                ${uncalledLicensed > 0 ? `<tr><td style="color: #888; padding: 4px 0;">Licensed</td><td style="color: #22c55e; font-weight: 700; text-align: right;">${uncalledLicensed}</td></tr>` : ''}
                                ${uncalledUnlicensed > 0 ? `<tr><td style="color: #888; padding: 4px 0;">Unlicensed</td><td style="color: #ffa500; font-weight: 700; text-align: right;">${uncalledUnlicensed}</td></tr>` : ''}
                                ${uncalledUnknown > 0 ? `<tr><td style="color: #888; padding: 4px 0;">Unknown</td><td style="color: #888; font-weight: 700; text-align: right;">${uncalledUnknown}</td></tr>` : ''}
                              </table>
                            </td>
                          </tr>
                        </table>
                        ` : ''}
                        <!-- CTA Button -->
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0;">
                          <tr>
                            <td align="center">
                              <a href="${crmUrl}" style="display: inline-block; background: linear-gradient(135deg, #00d4ff 0%, #0099cc 100%); color: #ffffff; font-size: 14px; font-weight: 600; text-decoration: none; padding: 14px 32px; border-radius: 8px; max-width: 100%; box-sizing: border-box;">
                                Open Team CRM →
                              </a>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
              
                    <!-- Footer -->
                    <tr>
                      <td style="padding: 16px; text-align: center; border-top: 1px solid rgba(255,255,255,0.1);">
                        <p style="color: #666; font-size: 12px; margin: 0;">
                          Powered by <span style="color: #00d4ff; font-weight: 600;">Galaxy Financial</span>
                        </p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </body>
        </html>
      `;

      try {
        await resend.emails.send({
          from: "Galaxy Financial <notifications@galaxyfinancial.org>",
          to: [profile.email],
          cc: ["info@kingofsales.net"],
          subject: `☀️ ${firstName}'s Daily Digest - $${weeklyALP.toLocaleString()} this week`,
          html: emailHtml,
        });

        sentCount++;
        console.log(`Sent daily digest to ${profile.email}`);
      } catch (emailError) {
        console.error(`Failed to send digest to ${profile.email}:`, emailError);
      }
    }

    console.log(`Sent ${sentCount} manager daily digests`);
    await logRun(supabase, "success", sentCount, Date.now() - startedAt);

    return new Response(
      JSON.stringify({ success: true, sent: sentCount }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: unknown) {
    console.error("Error in manager-daily-digest:", error, error instanceof Error ? error.stack : "");
    const message = error instanceof Error ? error.message : "Unknown error";
    await logRun(supabase, "error", 0, Date.now() - startedAt, message);
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
