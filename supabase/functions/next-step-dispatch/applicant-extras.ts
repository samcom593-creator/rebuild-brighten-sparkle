// Sam, 2026-12-08: every applicant email carries the numbers (new agents with active policies) and the way to get unstuck (the status-page assistant). One block, inserted just
// above the footer rule so the unsubscribe stays last. Applicants only; never agents.
// Run: deno test --no-check supabase/functions/next-step-dispatch/applicant-extras.test.ts

export type Win = { first_name: string; days: number; alp: number };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MARK = "data-galaxy-extras";

export function applicantExtrasBlock(applicationId: string, wins: Win[]): string {
  const ask = `https://galaxyfinancial.org/status/${encodeURIComponent(applicationId)}#ask`;
  const lines = wins.slice(0, 2).map((w) =>
    `<p style="margin:4px 0">${esc(w.first_name)} joined ${Number(w.days)} days ago and has <b>$${Math.round(Number(w.alp)).toLocaleString("en-US")}</b> a year in active client policies.</p>`
  ).join("");
  return `<div ${MARK} style="margin:20px 0;padding:14px 16px;border-left:3px solid #c8102e;background:#faf7f7;font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111">` +
    (lines ? `<p style="margin:0 0 6px;font-weight:700">New Galaxy agents with active policies</p>${lines}` : "") +
    `<p style="margin:${lines ? "10px" : "0"} 0 0">Stuck on a step? <a href="${ask}" style="color:#c8102e;font-weight:700">Ask the Galaxy assistant</a> any time and get an answer in seconds.</p>` +
    `</div>`;
}

export function withApplicantExtras(html: string, applicationId: string | null, wins: Win[]): string {
  if (!applicationId || !html || html.includes(MARK)) return html;
  const block = applicantExtrasBlock(applicationId, wins);
  const hr = html.search(/<hr\b/i);
  return hr >= 0 ? html.slice(0, hr) + block + html.slice(hr) : html + block;
}
