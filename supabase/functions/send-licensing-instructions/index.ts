import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { SPAM_NOTE_HTML } from "../_shared/spam-note.ts";
import { Resend } from "npm:resend@2.0.0";
import { gateResend } from "../_shared/resend-gate.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";
import { logFunctionError, writeAudit } from "../_shared/audit.ts";
import { SCHEDULING_LINKS } from "../_shared/apex.ts";
import { CONTRACTING_PROFILE_URL, MGN_CONTRACTING_URL, NOT_CONTRACTED_YET } from "../_shared/contracting-profile.ts";
import { requireSendAuth } from "../_shared/require-send-auth.ts";
import { escapeHtml } from "../_shared/notify-caller-policy.ts";
import { isDepartedAgent } from "../_shared/departed.ts";
import { readSlackInviteUrl } from "../_shared/slack-invite.ts";

const resend = gateResend(new Resend(Deno.env.get("RESEND_API_KEY")));
const ADMIN_EMAIL = "info@kingofsales.net";
// WP7: read from system_settings.slack_community_invite_url (once per isolate
// boot; never throws, falls back to the current invite).
const SLACK_LINK = await readSlackInviteUrl();
// Sam, 2026-12-08: unlicensed prospects are told to join the Monday 10:00 AM Central team huddle in #general.
const MONDAY_MEETING_LINK = "https://apex-financial-co.slack.com/archives/C0BSRRNVC2V";
const PORTAL_LINK = "https://galaxyfinancial.org/agent-portal";
const CONTRACTING_LINK = CONTRACTING_PROFILE_URL;
const TRAINING_LINK = "https://galaxyfinancial.org/dashboard/training/library";
const PRELICENSING_LINK = "https://partners.xcelsolutions.com/afe";

interface LicensingEmailRequest {
  email: string;
  firstName: string;
  licenseStatus: "licensed" | "unlicensed" | "pending";
  managerEmail?: string;
  phone?: string;
  agentId?: string;
}

function buildStepCard(
  stepNumber: string,
  stepTitle: string,
  description: string,
  linkUrl: string,
  buttonText: string,
  accentColor: string,
  accentRgb: string,
): string {
  return `
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background: rgba(${accentRgb}, 0.1); border: 1px solid rgba(${accentRgb}, 0.3); border-radius: 12px; margin-bottom: 15px;">
    <tr>
      <td style="padding: 20px;">
        <table role="presentation" cellspacing="0" cellpadding="0" style="margin-bottom: 10px;">
          <tr>
            <td width="36" valign="middle" style="padding-right: 12px;">
              <table role="presentation" cellspacing="0" cellpadding="0" width="28" height="28">
                <tr>
                  <td align="center" valign="middle" style="background: ${accentColor}; color: white; width: 28px; height: 28px; border-radius: 50%; font-weight: bold; font-size: 14px;">
                    ${stepNumber}
                  </td>
                </tr>
              </table>
            </td>
            <td valign="middle">
              <span style="color: ${accentColor.includes('gradient') ? accentRgb.includes('240') ? '#f093fb' : accentRgb.includes('102') ? '#667eea' : '#4CAF50' : accentColor}; font-size: 16px; font-weight: 600;">${stepTitle}</span>
            </td>
          </tr>
        </table>
        <p style="color: #e0e0e0; font-size: 14px; line-height: 1.6; margin: 0 0 16px;">
          ${description}
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr>
            <td align="center" bgcolor="${accentColor}" style="background-color: ${accentColor}; border-radius: 8px;">
              <a href="${linkUrl}" style="display: inline-block; width: 100%; color: #ffffff; text-decoration: none; padding: 14px 24px; font-size: 16px; font-weight: 600; text-align: center; box-sizing: border-box; word-break: break-word; mso-padding-alt: 0;" target="_blank">
                <!--[if mso]><i style="mso-font-width:300%;mso-text-raise:30pt">&nbsp;</i><![endif]-->
                <span style="mso-text-raise:15pt;">${buttonText}</span>
                <!--[if mso]><i style="mso-font-width:300%">&nbsp;</i><![endif]-->
              </a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>`;
}

const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  // PL-WIB-LICENSING-GATE (2026-10-15). verify_jwt is false and nothing here
  // read a credential, so a bare POST picked the recipient, the CC (managerEmail)
  // and the phone: it sent a "Welcome to Galaxy Financial" email from
  // notifications@ to any address (CC info@kingofsales.net), texted any number
  // through send-sms-auto-detect on the service key, and fired a push. The
  // floor is the union of who reaches a button: CallCenter and AgentPipeline
  // (ProtectedRoute, agents) plus DashboardApplicants (staff). Server callers
  // present the service key as Bearer: bulk-send-licensing, send-batch-blast.
  const auth = await requireSendAuth(req, { floor: "staff_or_agent" });
  if (!auth.ok) {
    return new Response(JSON.stringify({ success: false, error: auth.error ?? "unauthorized" }), {
      status: auth.status,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }

  let body: LicensingEmailRequest;
  try {
    body = await req.json();
  } catch {
    body = {} as LicensingEmailRequest;
  }
  const { email, licenseStatus, managerEmail, phone, agentId } = body ?? ({} as LicensingEmailRequest);
  // Refused before any lookup or send, so the post-deploy service-key probe
  // writes nothing. This used to throw into the catch below: a 500 plus an
  // error row for a request that was simply incomplete.
  if (!email || !body?.firstName) {
    return new Response(JSON.stringify({ success: false, error: "Missing required fields: email and firstName" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  }
  // firstName is typed by a person on a lead card; it goes into the HTML raw
  // otherwise. Push and SMS are plain text and keep the original.
  const firstName = body.firstName;
  const firstNameHtml = escapeHtml(firstName);

  try {
    console.log(`[send-licensing-instructions] Sending to ${email}, status: ${licenseStatus}, agentId: ${agentId}`);

    // Resolve manager email from DB if not provided directly
    let resolvedManagerEmail = managerEmail;
    if (!resolvedManagerEmail && agentId) {
      try {
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
        const supabase = createClient(supabaseUrl, supabaseServiceKey);

        // Look up the assigned agent's manager email via profiles
        const { data: agentData } = await supabase
          .from("agents")
          .select("manager_id, profiles!agents_profile_id_fkey(email)")
          .eq("id", agentId)
          .single();

        if (agentData?.manager_id) {
          const { data: managerData } = await supabase
            .from("agents")
            .select("is_deactivated, status, profiles!agents_profile_id_fkey(email)")
            .eq("id", agentData.manager_id)
            .single();

          // A departed manager (terminated or deactivated) is never CC'd: manager_id is
          // kept for attribution after departure.
          resolvedManagerEmail = isDepartedAgent(managerData as any) ? undefined : (managerData as any)?.profiles?.email;
          console.log(`[send-licensing-instructions] Resolved manager email: ${resolvedManagerEmail}`);
        }
      } catch (e) {
        console.error("[send-licensing-instructions] Could not resolve manager email:", e);
      }
    }

    const ccList = [ADMIN_EMAIL, resolvedManagerEmail]
      .filter(Boolean)
      .filter((v, i, a) => a.indexOf(v) === i) as string[];

    let subject: string;
    let htmlContent: string;

    if (licenseStatus === "licensed") {
      subject = "🎉 Welcome to Galaxy Financial – Let's Get Started!";
      htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; background-color: #0a0a0a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; word-break: break-word;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #0a0a0a;">
    <tr>
      <td align="center" style="padding: 40px 20px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width: 600px; background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%); border-radius: 16px; overflow: hidden;">
          <tr>
            <td style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 30px; text-align: center;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 700;">
                🎉 Welcome to Galaxy Financial!
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 40px 30px;">
              <p style="color: #ffffff; font-size: 18px; line-height: 1.6; margin: 0 0 20px;">
                Hey ${firstNameHtml}! 👋
              </p>
              <p style="color: #e0e0e0; font-size: 16px; line-height: 1.6; margin: 0 0 25px;">
                Since you're already licensed, follow this roadmap in order. Slack is the primary team hub for community and contracting support.
              </p>
              ${buildStepCard("1", "Join the Galaxy Slack", "Join the primary team workspace for daily huddles, support, training, scripts, and sales wins.", SLACK_LINK, "Join Team Slack →", "#D4AF37", "212, 175, 55")}
              ${buildStepCard("2", "Book Your Onboarding Call", "Book your 10-minute onboarding call to lock in your first-week plan.", SCHEDULING_LINKS.licensed, "Book My Call →", "#667eea", "102, 126, 234")}
              ${buildStepCard("3", "Set Up Your Galaxy Account", "Open the portal, sign in with your email, confirm your profile, and use the live roadmap as your source of truth.", PORTAL_LINK, "Open My Account &amp; Roadmap →", "#14b8a6", "20, 184, 166")}
              ${buildStepCard("4", "Complete Your Contracting Profile", `Add your NPN number, first name, last name, email address, and resident state. Our team uses this to coordinate your contracting through the MGN Agent Hub and record verified contract receipts on your profile. ${NOT_CONTRACTED_YET}`, CONTRACTING_LINK, "Complete contracting profile →", "#f59e0b", "245, 158, 11")}
              ${buildStepCard("5", "Start Carrier Contracting in the MGN Agent Hub", "Carrier contracting runs through the MGN Agent Hub. Set up your account and complete each carrier there; your team confirms them on your profile as they land.", MGN_CONTRACTING_URL, "Open the MGN Agent Hub →", "#D4AF37", "212, 175, 55")}
              ${buildStepCard("6", "Finish Online Training", "Complete onboarding, scripts, objections, ReadyMode, pipeline, deal-posting, and underwriting training before launch.", TRAINING_LINK, "Start Training →", "#4CAF50", "76, 175, 80")}
            </td>
          </tr>
          <tr>
            <td style="background: rgba(0,0,0,0.3); padding: 25px 30px; text-align: center; border-top: 1px solid rgba(255,255,255,0.1);">
              <p style="color: #888; font-size: 14px; margin: 0;">
                Powered by <strong style="color: #667eea;">Galaxy Financial</strong>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
    } else {
      subject = "Start here for your life insurance license";
      htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; background-color: #0a0a0a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; word-break: break-word;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #0a0a0a;">
    <tr>
      <td align="center" style="padding: 40px 20px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width: 600px; background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%); border-radius: 16px; overflow: hidden;">
          <tr>
            <td style="background: linear-gradient(135deg, #f093fb 0%, #f5576c 100%); padding: 30px; text-align: center;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 700;">
                🚀 Your Path to Getting Licensed
              </h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 40px 30px;">
              <p style="color: #ffffff; font-size: 18px; line-height: 1.6; margin: 0 0 20px;">
                Hey ${firstNameHtml},
              </p>
              <p style="color: #e0e0e0; font-size: 16px; line-height: 1.6; margin: 0 0 25px;">
                Start with <a href="https://youtu.be/fqkfXQlJpPw" style="color: #f7a8bf;">this YouTube walkthrough</a>. If you get stuck, reply and tell us what step you’re on.
              </p>
              ${SPAM_NOTE_HTML}

              ${buildStepCard(
                "1",
                "Join the Galaxy Slack",
                "Join the primary team workspace for licensing support, questions, updates, and training.",
                SLACK_LINK,
                "Join Team Slack →",
                "#D4AF37",
                "212, 175, 55",
              )}

              ${buildStepCard(
                "2",
                "Join the Monday Team Meeting",
                "Every Monday at 10:00 AM Central, the whole team meets live as a huddle in Slack #general. Camera on: wins, numbers and the week's plan. Join every week while you get licensed.",
                MONDAY_MEETING_LINK,
                "Open #general in Slack →",
                "#e11d48",
                "225, 29, 72",
              )}

              ${buildStepCard(
                "3",
                "Set Up Your Course Account",
                "Create your XCEL account with the same legal name shown on your ID, then begin the pre-licensing course.",
                PRELICENSING_LINK,
                "📚 Create Account &amp; Start Course",
                "#667eea",
                "102, 126, 234",
              )}

              ${buildStepCard(
                "4",
                "Learn the Licensing Process",
                "Watch the overview, then work the course modules in order until you are ready for the state exam.",
                "https://galaxyfinancial.org/get-licensed#licensing-video",
                "🎬 How to Get Your Life Insurance License",
                "#4CAF50",
                "76, 175, 80",
              )}

              ${buildStepCard(
                "5",
                "Open Your Galaxy Roadmap",
                "Sign in to your Galaxy account and update course, exam, fingerprints, and license milestones as they happen.",
                "https://galaxyfinancial.org/get-licensed",
                "Open My Licensing Roadmap →",
                "#14b8a6",
                "20, 184, 166",
              )}

              ${buildStepCard(
                "6",
                "Pass, Add Your NPN, Then Onboard",
                "After your license posts, add your NPN in Galaxy and book the onboarding call. Contracting and sales training unlock next.",
                SCHEDULING_LINKS.licensed,
                "Book Licensed Onboarding →",
                "#f093fb",
                "240, 147, 251",
              )}

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background: rgba(255,255,255,0.05); border-radius: 12px; margin: 25px 0;">
                <tr>
                  <td style="padding: 25px;">
                    <p style="color: #ffffff; font-size: 16px; font-weight: 600; margin: 0 0 15px;">
                      💡 Good to know:
                    </p>
                    <ul style="color: #e0e0e0; font-size: 15px; line-height: 1.8; margin: 0; padding-left: 20px;">
                      <li>✅ <strong>We cover licensing costs</strong> – no upfront payment</li>
                      <li>✅ Takes about <strong>7 days</strong> to complete</li>
                      <li>✅ <strong>Full support</strong> from our team</li>
                      <li>✅ Start at <strong>70% commission</strong> (up to 145%)</li>
                    </ul>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td align="center" style="padding: 20px 0;">
                    <table role="presentation" cellspacing="0" cellpadding="0" width="100%">
                      <tr>
                        <td align="center" bgcolor="#f093fb" style="background-color: #f093fb; border-radius: 8px;">
                          <a href="${SCHEDULING_LINKS.unlicensed}" 
                             style="display: inline-block; width: 100%; color: #ffffff; text-decoration: none; padding: 16px 32px; font-size: 18px; font-weight: 600; text-align: center; box-sizing: border-box;" target="_blank">
                            📞 Need Help? Schedule a Call
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background: rgba(0,0,0,0.3); padding: 25px 30px; text-align: center; border-top: 1px solid rgba(255,255,255,0.1);">
              <p style="color: #888; font-size: 14px; margin: 0;">
                Powered by <strong style="color: #f093fb;">Galaxy Financial</strong>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
    }

    const emailResponse = await resend.emails.send({
      from: "Galaxy Financial <notifications@galaxyfinancial.org>",
      to: [email],
      cc: ccList.length > 0 ? ccList : undefined,
      subject: subject,
      reply_to: licenseStatus === "licensed" ? undefined : "info@kingofsales.net",
      html: htmlContent,
    });

    console.log(`[send-licensing-instructions] Email sent successfully, CC: ${ccList.join(", ")}:`, emailResponse);

    const channels: { email: boolean; push?: boolean; sms?: boolean } = { email: true };
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    // Send push notification if applicant has an account
    try {
      const pushMsg = licenseStatus === "licensed"
        ? `Hey ${firstName}! Schedule your onboarding call to get started 🚀`
        : `Hey ${firstName}! Your licensing resources are ready – check your email 📚`;

      const pushRes = await fetch(`${supabaseUrl}/functions/v1/send-push-notification`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${supabaseServiceKey}` },
        body: JSON.stringify({ email, title: "Galaxy Financial – Licensing", body: pushMsg }),
      });
      channels.push = pushRes.ok;
      console.log(`[send-licensing-instructions] Push: ${pushRes.ok}`);
    } catch (e) {
      channels.push = false;
      console.error("[send-licensing-instructions] Push failed:", e);
    }

    // Send SMS if phone provided
    if (phone) {
      try {
        const smsMsg = licenseStatus === "licensed"
          ? `Hey ${firstName}, welcome to Galaxy. Your 5-step roadmap is in your email. Start by joining Slack: ${SLACK_LINK}`
          : `Hey ${firstName}, your licensing roadmap is in your email. Create your XCEL course account here: ${PRELICENSING_LINK}`;

        const smsRes = await fetch(`${supabaseUrl}/functions/v1/send-sms-auto-detect`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${supabaseServiceKey}` },
          body: JSON.stringify({ phone, message: smsMsg }),
        });
        // MP-417: `.ok` is HTTP transport, not delivery. A 200 carrying
        // outcome:"skipped" means no carrier was on file and nothing was sent —
        // and `channels` is written into the audit log below, so that recorded a
        // delivery that never happened.
        const smsJson = await smsRes.json().catch(() => ({} as Record<string, unknown>));
        const smsOutcome = (smsJson as { outcome?: string }).outcome;
        channels.sms = smsRes.ok && smsOutcome === "sent";
        console.log(`[send-licensing-instructions] SMS: ${channels.sms} (outcome=${smsOutcome ?? `http ${smsRes.status}`})`);
      } catch (e) {
        channels.sms = false;
        console.error("[send-licensing-instructions] SMS failed:", e);
      }
    }

    try {
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
      await writeAudit(sb as any, {
        action: "licensing.instructions_sent",
        entityType: "agent",
        entityId: agentId ?? email,
        afterData: { licenseStatus, channels, ccList },
      });
    } catch (_) { /* swallow */ }

    return new Response(JSON.stringify({ success: true, data: emailResponse, channels }), {
      status: 200,
      headers: { "Content-Type": "application/json", ...corsHeaders },
    });
  } catch (error: any) {
    console.error("[send-licensing-instructions] Error:", error);
    try {
      const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
      await logFunctionError(sb as any, "send-licensing-instructions", error);
    } catch (_) { /* swallow */ }
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      {
        status: 500,
        headers: { "Content-Type": "application/json", ...corsHeaders },
      }
    );
  }
};

serve(handler);
