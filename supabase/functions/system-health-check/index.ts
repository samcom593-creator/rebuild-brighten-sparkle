import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Resend } from "https://esm.sh/resend@2.0.0";
import { gateResend } from "../_shared/resend-gate.ts";
import { RECRUIT_REPLY_TO } from "../_shared/reply-to.ts";
import { restartMarker, slotVerdict } from "../_shared/cron-schedule.ts";
import { parseHealthReport, summarizeHealth, type HealthResult } from "../_shared/system-health-report.ts";
import { requestHealthRestart, restartState } from "../_shared/system-health-restart.ts";
import { requireSendAuth } from "../_shared/require-send-auth.ts";
import { safeEqual } from "../_shared/send-floor.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const botToken = Deno.env.get("APEX_BOT_TOKEN") ?? "";
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!botToken || !bearer || !safeEqual(bearer, botToken)) {
    const auth = await requireSendAuth(req);
    if (!auth.ok) {
      return new Response(JSON.stringify({ error: auth.error }), {
        status: auth.status, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  const results: HealthResult[] = [];

  // ─── CHECK 1: Database connectivity ───
  try {
    const start = Date.now();
    const { error } = await supabase.from("agents").select("id").limit(1);
    const ms = Date.now() - start;
    if (error) throw error;
    results.push({
      service: "Database",
      status: ms > 2000 ? "degraded" : "healthy",
      responseTime: ms,
      message: ms > 2000 ? `Slow response: ${ms}ms` : `${ms}ms`,
    });
  } catch (err) {
    results.push({ service: "Database", status: "failed", responseTime: 0, message: String(err), requiresAction: true, actionRequired: "Check database for outages" });

  }

  // ─── CHECK 2: Email delivery (Resend) ───
  try {
    const start = Date.now();
    const { data, error } = await supabase
      .from("notification_log")
      .select("created_at, status")
      .eq("status", "sent")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const ms = Date.now() - start;
    if (error) throw error;
    const lastEmailHours = data ? (Date.now() - new Date(data.created_at).getTime()) / 3600000 : null;

    if (lastEmailHours === null) {
      results.push({ service: "Email (Resend)", status: "unknown", responseTime: ms, message: "No sent email receipt is on file" });
    } else if (lastEmailHours > 25) {
      results.push({ service: "Email (Resend)", status: "degraded", responseTime: ms, message: `No emails sent in ${Math.round(lastEmailHours)}hrs`, requiresAction: true, actionRequired: "Check RESEND_API_KEY secret" });

    } else {
      results.push({ service: "Email (Resend)", status: "healthy", responseTime: ms, message: `Last sent ${Math.round(lastEmailHours)}hrs ago` });
    }
  } catch (err) {
    results.push({ service: "Email (Resend)", status: "unknown", responseTime: 0, message: String(err), requiresAction: true });
  }

  // ─── CHECK 3: SMS Gateway ───
  try {
    const { data, error } = await supabase
      .from("notification_log")
      .select("created_at")
      .or("channel.eq.sms,channel.eq.sms-auto,notification_type.ilike.%sms%")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const lastSMSHours = data ? (Date.now() - new Date(data.created_at).getTime()) / 3600000 : null;
    results.push({
      service: "SMS Gateway",
      status: lastSMSHours === null ? "unknown" : lastSMSHours > 48 ? "degraded" : "healthy",
      responseTime: 0,
      message: lastSMSHours === null ? "No SMS activity is on file" : lastSMSHours > 48 ? `No SMS in ${Math.round(lastSMSHours)}hrs` : `Last sent ${Math.round(lastSMSHours)}hrs ago`,
    });
  } catch (err) {
    results.push({ service: "SMS Gateway", status: "unknown", responseTime: 0, message: String(err) });
  }

  // ─── CHECK 4: retired (MP-ONBOARD-ANCHOR-PKG1, 2026-11-12) ───
  // This block used to email "Still interested in Galaxy Financial?" through
  // send-notification to any applicant 3+ days old with no logged contact, every
  // 15 minutes: no license check, no booking check, no quiet hours (sent at 01:05,
  // 05:35 and 23:50 Phoenix), no link, and a Reply-To that bounced. 28 sends in 30
  // days, 0 clicks; 3 of the last 7 went to licensed people asked whether they were
  // "still interested in getting licensed". The next-step ladder is the one applicant
  // sequence now (stage cadence + quiet hours + suppression gate), and people the
  // ladder has finished with sit in the owner queue (v_recruit_sla_queue). This
  // function sends nothing to applicants.

  // ─── CHECK 5: Agent production logging ───
  try {
    const yesterday = new Date(Date.now() - 86400000).toISOString().split("T")[0];
    const { data: activeAgents, error: agentsError } = await supabase.from("agents").select("id").eq("is_deactivated", false).eq("onboarding_stage", "evaluated");
    const { data: todayLogs, error: productionError } = await supabase.from("daily_production").select("agent_id").eq("production_date", yesterday).gt("aop", 0);
    if (agentsError || productionError) throw agentsError ?? productionError;
    if (!activeAgents || !todayLogs) throw new Error("Production data unavailable");
    const loggedIds = new Set(todayLogs.map((row) => row.agent_id));
    const notLogged = activeAgents.filter((agent) => !loggedIds.has(agent.id));
    const logged = activeAgents.length - notLogged.length;
    const pct = activeAgents.length ? Math.round((logged / activeAgents.length) * 100) : null;

    results.push({
      service: "Production Logging",
      status: pct === null ? "unknown" : pct < 50 ? "degraded" : "healthy",
      responseTime: 0,
      message: pct === null ? "No evaluated active agents to measure" : `${logged}/${activeAgents.length} agents logged yesterday (${pct}%)`,
      requiresAction: pct !== null && pct < 50,
      actionRequired: pct !== null && pct < 50 ? `${notLogged.length} agents haven't logged numbers` : undefined,
    });
  } catch (err) {
    results.push({ service: "Production Logging", status: "unknown", responseTime: 0, message: String(err) });
  }

  // Re-fire only enabled jobs with a missed slot. The insert claims the
  // slot before dispatch, so overlapping checks cannot issue two requests.
  try {
    const cronChecks = [
      { name: "Manager Daily Digest", endpoint: "manager-daily-digest", jobname: "apex-manager-daily-digest" },
      { name: "Daily Churn Check", endpoint: "check-churn-risk", jobname: "apex-daily-churn-check" },
    ];
    const { data: cronRows, error: cronErr } = await supabase.rpc("fn_cron_jobs_schedule", {
      p_jobnames: cronChecks.map((c) => c.jobname),
    });
    const cronByName = new Map<string, { active: boolean; schedule: string | null; timezone: string | null }>(
      ((cronRows ?? []) as { jobname: string; active: boolean; schedule: string | null; timezone: string | null }[])
        .map((r) => [r.jobname, { active: r.active === true, schedule: r.schedule, timezone: r.timezone }]),
    );
    for (const check of cronChecks) {
      if (cronErr || !Array.isArray(cronRows)) {
        results.push({
          service: `Cron: ${check.name}`,
          status: "unknown",
          responseTime: 0,
          message: `Could not read cron state (${cronErr?.message ?? "no rows"}); not auto-fired`,
        });
        continue;
      }
      const cron = cronByName.get(check.jobname);
      if (cron?.active !== true) {
        results.push({
          service: `Cron: ${check.name}`,
          status: cron ? "healthy" : "unknown",
          responseTime: 0,
          message: `Schedule off (${check.jobname} ${cron ? "disabled" : "not scheduled"}); not auto-fired`,
        });
        continue;
      }
      const { data, error: runErr } = await supabase
        .from("automation_runs")
        .select("ran_at, status")
        .eq("automation_name", check.name)
        .order("ran_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (runErr) {
        results.push({
          service: `Cron: ${check.name}`,
          status: "unknown",
          responseTime: 0,
          message: `Could not read automation_runs (${runErr.message}); not auto-fired`,
        });
        continue;
      }

      const now = new Date();
      const lastRunAt = data ? new Date(data.ran_at) : null;
      const hoursAgo = lastRunAt ? (now.getTime() - lastRunAt.getTime()) / 3600000 : null;
      const lastRan = hoursAgo === null ? "never ran" : `last ran ${Math.round(hoursAgo)}hrs ago`;
      const verdict = slotVerdict({ active: true, schedule: cron.schedule, timezone: cron.timezone, lastRunAt, now });

      if (verdict.kind === "ungraded") {
        results.push({
          service: `Cron: ${check.name}`,
          status: "unknown",
          responseTime: 0,
          message: `${verdict.reason}; ${lastRan}; not auto-fired`,
        });
        continue;
      }

      const service = `Cron: ${check.name}`;
      const slot = verdict.slot?.toISOString();
      if (!slot) continue;

      const requests = () => supabase.from("system_health_restart_requests");
      const findRequest = () => requests().select("requested_at, state, detail")
        .eq("job_name", check.jobname).eq("scheduled_at", slot).maybeSingle();
      let { data: request, error: requestError } = await findRequest();
      if (requestError) {
        results.push({ service, status: "unknown", responseTime: 0, message: "Restart receipt is unavailable" });
        continue;
      }
      if (!request && !verdict.fire) {
        results.push({
          service, responseTime: 0,
          status: verdict.kind === "in_grace" ? "unknown" : data?.status === "success" ? "healthy" : "failed",
          message: `${lastRan} (${verdict.reason})`,
        });
        continue;
      }

      if (!request && verdict.fire) {
        // Prior deployments recorded dispatch in auto_fixed. Honor the
        // existing once-per-slot receipt without trusting it as recovery.
        const { data: previous, error: previousError } = await supabase
          .from("system_health_logs")
          .select("checked_at")
          .gte("checked_at", slot)
          .contains("auto_fixed", [restartMarker(check.name, verdict.slot)])
          .order("checked_at", { ascending: true }).limit(1).maybeSingle();
        if (previousError) {
          results.push({ service, status: "unknown", responseTime: 0, message: "Prior restart receipt is unavailable" });
          continue;
        }

        const claimed = await requests().insert({
          job_name: check.jobname, scheduled_at: slot,
          ...(previous ? { requested_at: previous.checked_at } : {}),
        }).select("requested_at, state, detail").single();
        if (claimed.error?.code === "23505") {
          ({ data: request, error: requestError } = await findRequest());
        } else {
          ({ data: request, error: requestError } = claimed);
          if (request && !requestError && !previous) {
            const failure = await requestHealthRestart(() => fetch(
              `${Deno.env.get("SUPABASE_URL")}/functions/v1/${check.endpoint}`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
                },
                body: "{}",
                signal: AbortSignal.timeout(60_000),
              },
            ));
            if (failure) request = { ...request, state: "failed", detail: failure };
          }
        }
      }

      if (requestError || !request) {
        results.push({ service, status: "unknown", responseTime: 0, message: "Could not claim or read the restart request" });
        continue;
      }

      // Re-read the job result after dispatch. A successful HTTP response
      // alone cannot confirm the job ran.
      const { data: followUp, error: followUpError } = request.state === "restart-requested"
        ? await supabase.from("automation_runs").select("ran_at, status").eq("automation_name", check.name)
          .gte("ran_at", request.requested_at).order("ran_at", { ascending: false }).limit(1).maybeSingle()
        : { data: null, error: null };
      const outcome = restartState(request, followUpError ? null : followUp, new Date());
      if (!followUpError && outcome.status !== "restart-requested" && request.state !== "recovered") {
        const { error: recordError } = await requests().update({ state: outcome.status, detail: outcome.message })
          .eq("job_name", check.jobname).eq("scheduled_at", slot).eq("state", "restart-requested");
        if (recordError) console.error("Could not record health restart outcome:", recordError);
      }
      results.push({
        service, status: followUpError ? "unknown" : outcome.status, responseTime: 0,
        message: followUpError ? "Could not verify the restarted job" : outcome.message,
        requiresAction: !followUpError && outcome.status === "failed",
        actionRequired: "Check the cron schedule and recent runs",
      });
    }
  } catch (err) {
    results.push({ service: "Cron Jobs", status: "unknown", responseTime: 0, message: String(err) });
  }

  // ─── CHECK 7: Storage buckets accessible ───
  try {
    const { data: buckets, error } = await supabase.storage.listBuckets();
    if (error || !buckets) throw error ?? new Error("Storage bucket list missing");
    const requiredBuckets = ["avatars", "content-library"];
    for (const bucketName of requiredBuckets) {
      const exists = buckets?.find(b => b.name === bucketName);
      if (!exists) {
        const { error: createError } = await supabase.storage.createBucket(bucketName, { public: true });
        const { data: confirmed, error: readError } = await supabase.storage.getBucket(bucketName);
        const status = readError || confirmed?.name !== bucketName ? "failed" : createError ? "healthy" : "recovered";
        results.push({
          service: `Storage: ${bucketName}`, status, responseTime: 0,
          message: status === "failed" ? "Could not confirm storage bucket exists"
            : status === "recovered" ? "Created and verified the missing bucket" : "Accessible",
        });
      } else {
        results.push({ service: `Storage: ${bucketName}`, status: "healthy", responseTime: 0, message: "Accessible" });
      }
    }
  } catch (err) {
    results.push({ service: "Storage Buckets", status: "failed", responseTime: 0, message: String(err), requiresAction: true });

  }

  // ─── CHECK 8: Broken agent records ───
  try {
    const cutoff48h = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    const { count: orphanCount, error } = await supabase
      .from("agents")
      .select("id", { count: "exact", head: true })
      .is("profile_id", null)
      .is("user_id", null)
      .eq("is_deactivated", false)
      .lt("created_at", cutoff48h);
    if (error || orphanCount === null) throw error ?? new Error("Agent integrity count missing");
    if (orphanCount > 0) {
      results.push({ service: "Agent Data Integrity", status: "degraded", responseTime: 0, message: `${orphanCount} agents with no profile linked (>48h old)`, requiresAction: true, actionRequired: "Review agents table for orphaned records" });
    } else {
      results.push({ service: "Agent Data Integrity", status: "healthy", responseTime: 0, message: "All active agents have linked profiles" });
    }
  } catch (err) {
    results.push({ service: "Agent Data Integrity", status: "unknown", responseTime: 0, message: String(err) });
  }

  // ─── CHECK 9: Authentication ───
  try {
    const start = Date.now();
    const { error } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1 });
    const ms = Date.now() - start;
    if (error) throw error;
    results.push({ service: "Authentication", status: ms > 3000 ? "degraded" : "healthy", responseTime: ms, message: `${ms}ms` });
  } catch (err) {
    results.push({ service: "Authentication", status: "failed", responseTime: 0, message: String(err), requiresAction: true });

  }

  // ─── CHECK 10: Realtime ───
  results.push({ service: "Realtime Subscriptions", status: "unknown", responseTime: 0, message: "No server-side realtime probe is configured" });

  const report = parseHealthReport({ version: 1, checkedAt: new Date().toISOString(), results });
  const summary = summarizeHealth(report);
  const criticalIssues = summary.failed.map((row) => `${row.service} failed its system check`);
  const autoFixed = summary.recovered.map((row) => `${row.service}: ${row.message}`);
  const { error: logError } = await supabase.from("system_health_logs").insert({
    checked_at: report.checkedAt,
    results: report.results,
    critical_count: criticalIssues.length,
    warning_count: summary.warnings.length,
    auto_fixed: autoFixed,
    overall_status: summary.status === "failed" ? "critical"
      : summary.status === "healthy" || summary.status === "recovered" ? "healthy" : "degraded",
  });
  if (logError) {
    console.error("System health log write failed:", logError);
    return new Response(JSON.stringify({ error: "System health report could not be recorded" }), {
      status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // ─── ALERT SAM IF CRITICAL ───
  if (criticalIssues.length > 0) {
    try {
      const resendKey = Deno.env.get("RESEND_API_KEY");
      if (resendKey) {
        const resend = gateResend(new Resend(resendKey));
        await resend.emails.send({
          from: "Galaxy System <alerts@galaxyfinancial.org>",
          to: "info@kingofsales.net",
          // MP-ONBOARD-ANCHOR-PKG1: alerts@ has no mailbox (550); a reply lands in the live inbox.
          reply_to: RECRUIT_REPLY_TO,
          subject: `🚨 ${criticalIssues.length} Critical System Issue${criticalIssues.length > 1 ? "s" : ""} Detected`,
          html: `
            <div style="font-family:sans-serif;max-width:560px;background:#030712;color:white;padding:32px;border-radius:12px">
              <div style="color:#ef4444;font-size:18px;font-weight:bold;margin-bottom:16px">🚨 System Alert</div>
              <p style="color:rgba(255,255,255,0.7);margin:0 0 16px">The following critical issues were detected:</p>
              ${criticalIssues.map(issue => `<div style="background:#ef444420;border:1px solid #ef444430;border-radius:8px;padding:10px 14px;margin-bottom:8px;color:#fca5a5">• ${issue}</div>`).join("")}
              ${autoFixed.length > 0 ? `<p style="color:rgba(255,255,255,0.7);margin:16px 0 8px">Auto-fixed:</p>${autoFixed.map(fix => `<div style="background:#22d3a520;border-radius:8px;padding:8px 12px;margin-bottom:6px;color:#22d3a5;font-size:13px">✓ ${fix}</div>`).join("")}` : ""}
              <a href="https://galaxyfinancial.org/dashboard/system-health" style="display:block;text-align:center;background:#ef4444;color:white;padding:12px;border-radius:8px;text-decoration:none;font-weight:bold;margin-top:20px">View System Status →</a>
            </div>
          `
        });
      }
    } catch (emailErr) {
      console.error("Failed to send alert email:", emailErr);
    }

    try {
      await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/send-sms-auto-detect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({
          phone: Deno.env.get("SAM_PHONE_NUMBER") || "",
          message: `🚨 GALAXY ALERT: ${criticalIssues.length} critical issue(s). ${criticalIssues[0]}. Check system health page.`,
          carrier: "auto"
        })
      });
    } catch (smsErr) {
      console.error("Failed to send alert SMS:", smsErr);
    }
  }

  return new Response(JSON.stringify(report), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
