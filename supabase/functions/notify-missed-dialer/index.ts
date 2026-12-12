import { SCHEDULING_LINKS } from "../_shared/scheduling-links.ts";
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { Resend } from "https://esm.sh/resend@2.0.0";
import { gateResend } from "../_shared/resend-gate.ts";
import { requireSendAuth } from "../_shared/require-send-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const resend = gateResend(new Resend(Deno.env.get("RESEND_API_KEY")));
const CALENDLY_LINK = SCHEDULING_LINKS.manager;

const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  // No caller (PL-WIB-ZERO-CALLER-SENDERS, 2026-10-11): no cron, trigger, page,
  // edge function or local script invokes this, and 10 days of edge logs hold
  // no real request. verify_jwt is false, so before this gate a bare POST from
  // anyone ran the whole send. Service key or a signed-in admin/manager only.
  const sendAuth = await requireSendAuth(req);
  if (!sendAuth.ok) {
    return new Response(JSON.stringify({ error: sendAuth.error }), {
      status: sendAuth.status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    // Get all "Live" agents (onboarding_stage = 'evaluated')
    const { data: liveAgents, error: agentsError } = await supabaseClient
      .from("agents")
      .select("id, user_id")
      .eq("status", "active")
      .eq("onboarding_stage", "evaluated")
      .eq("is_deactivated", false);

    if (agentsError) throw agentsError;
    if (!liveAgents?.length) {
      return new Response(
        JSON.stringify({ success: true, message: "No live agents to check" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const today = new Date().toISOString().split("T")[0];

    // BATCH: Get all dialer attendance for today in one query
    const { data: dialerAttendance } = await supabaseClient
      .from("agent_attendance")
      .select("agent_id")
      .eq("attendance_date", today)
      .eq("attendance_type", "dialer_activity")
      .eq("status", "present");

    const activeDialerAgentIds = new Set(dialerAttendance?.map(a => a.agent_id) || []);
    
    // Filter agents who haven't logged dialer activity
    const agentsNeedingReminder = liveAgents.filter(a => !activeDialerAgentIds.has(a.id));

    if (!agentsNeedingReminder.length) {
      return new Response(
        JSON.stringify({ success: true, message: "All agents have dialer activity" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // BATCH: Fetch all profiles in one query
    const userIds = agentsNeedingReminder.map(a => a.user_id).filter(Boolean);
    const { data: profiles } = await supabaseClient
      .from("profiles")
      .select("user_id, full_name, email")
      .in("user_id", userIds);

    // Build profile map for quick lookup
    const profileMap = new Map(profiles?.map(p => [p.user_id, p]) || []);

    const emailsSent: string[] = [];

    // BATCH: Send emails in parallel batches of 10
    const BATCH_SIZE = 10;
    for (let i = 0; i < agentsNeedingReminder.length; i += BATCH_SIZE) {
      const batch = agentsNeedingReminder.slice(i, i + BATCH_SIZE);
      
      const results = await Promise.allSettled(
        batch.map(async (agent) => {
          const profile = profileMap.get(agent.user_id);
          if (!profile?.email) return null;

          const firstName = profile.full_name?.split(" ")[0] || "Agent";

          await resend.emails.send({
            from: "Galaxy Financial <notifications@galaxyfinancial.org>",
            to: [profile.email],
            cc: ["info@kingofsales.net"],
            subject: "Let's Close Strong Tomorrow 💪",
            html: `
              <!DOCTYPE html>
              <html>
              <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
              </head>
              <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0; padding: 0; background-color: #0a0f1a;">
                <div style="max-width: 600px; margin: 0 auto; padding: 40px 20px;">
                  <div style="background: linear-gradient(135deg, #0d1526 0%, #1a2a4a 100%); border-radius: 16px; padding: 40px; border: 1px solid rgba(20, 184, 166, 0.2);">
                    
                    <h1 style="color: #14b8a6; font-size: 28px; margin: 0 0 24px 0; text-align: center;">
                      Hey ${firstName} 👋
                    </h1>
                    
                    <p style="color: #e2e8f0; font-size: 16px; line-height: 1.8; margin: 0 0 20px 0;">
                      I noticed you didn't log any dialer activity today. Every day is an opportunity to change someone's life and protect a family.
                    </p>
                    
                    <div style="background: rgba(20, 184, 166, 0.1); border-left: 4px solid #14b8a6; padding: 20px; margin: 24px 0; border-radius: 0 12px 12px 0;">
                      <p style="color: #14b8a6; font-size: 18px; font-weight: bold; margin: 0 0 8px 0;">
                        The expectation: Close at least ONE deal every single day.
                      </p>
                      <p style="color: #94a3b8; font-size: 14px; margin: 0;">
                        That's how top producers are built. One deal at a time, one day at a time.
                      </p>
                    </div>
                    
                    <p style="color: #e2e8f0; font-size: 16px; line-height: 1.8; margin: 0 0 20px 0;">
                      I want you to succeed. If you're facing challenges or need support, <strong style="color: #14b8a6;">help is here</strong>. Let's get on a quick call tomorrow morning at <strong>8:30 AM CST</strong> to get you back on track.
                    </p>
                    
                    <div style="text-align: center; margin: 32px 0;">
                      <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto;">
                        <tr>
                          <td align="center" bgcolor="#14b8a6" style="border-radius:8px;">
                            <a href="${CALENDLY_LINK}" style="display:inline-block;color:#0a0f1a;text-decoration:none;padding:16px 40px;font-weight:bold;font-size:16px;">
                              Book Your Support Call →
                            </a>
                          </td>
                        </tr>
                      </table>
                    </div>
                    
                    <p style="color: #94a3b8; font-size: 14px; line-height: 1.8; margin: 0 0 20px 0;">
                      Remember: The only way to fail is to quit. Tomorrow is a new day to crush it.
                    </p>
                    
                    <div style="border-top: 1px solid rgba(148, 163, 184, 0.2); padding-top: 24px; margin-top: 24px;">
                      <p style="color: #64748b; font-size: 12px; margin: 0; text-align: center;">
                        Galaxy Financial<br>
                        Building Empires, Protecting Families
                      </p>
                    </div>
                    
                  </div>
                </div>
              </body>
              </html>
            `,
          });

          return profile.email;
        })
      );

      // Collect successful sends
      results.forEach((result) => {
        if (result.status === "fulfilled" && result.value) {
          emailsSent.push(result.value);
        } else if (result.status === "rejected") {
          console.error("Email send failed:", result.reason);
        }
      });
    }

    console.log(`Sent ${emailsSent.length} missed dialer notifications`);

    return new Response(
      JSON.stringify({ 
        success: true, 
        message: `Sent ${emailsSent.length} missed dialer notifications`,
        emailsSent 
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    console.error("Error in notify-missed-dialer:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
};

serve(handler);
