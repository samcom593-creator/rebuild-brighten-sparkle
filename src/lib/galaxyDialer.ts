/**
 * Galaxy Dialer pilot (MP-311). The dialer is a separate server; the portal page frames its agent
 * screen and signs the agent in with a form post, so no password is ever put in a URL.
 * vercel.json must name DIALER_ORIGIN in Permissions-Policy `microphone`, or the framed phone gets no mic.
 */
export const DIALER_ORIGIN = "https://galaxydialer.galaxyfinancial.org";
export const DIALER_AGENT_URL = `${DIALER_ORIGIN}/agc/vicidial.php`;
/** A small image the dialer serves. It loads only from networks the dialer's firewall has approved. */
export const DIALER_PROBE_URL = `${DIALER_ORIGIN}/agc/images/vdc_tab_vicidial.gif`;
/** Where an agent approves the network they are on. */
export const DIALER_APPROVE_URL = "https://firewall.vicifast.com/galaxydialer";
/** The frame may use the microphone and play audio, for the dialer's own origin only. */
export const DIALER_FRAME_ALLOW = `microphone ${DIALER_ORIGIN}; autoplay ${DIALER_ORIGIN}`;

export type DialerSession =
  | { ok: true; login: string; pass: string; campaigns: string[] }
  | { ok: false; reason: string };

const STATE_NAMES: Record<string, string> = {
  AZ: "Arizona", CO: "Colorado", HI: "Hawaii", IL: "Illinois", KY: "Kentucky", LA: "Louisiana",
  MI: "Michigan", OH: "Ohio", SC: "South Carolina", WI: "Wisconsin",
};

/** Campaign ids are GX + state code (GXAZ) or GXTEST. Show agents the state, not the id. */
export function campaignLabel(id: string): string {
  if (id === "GXTEST") return "Test line";
  const state = id.startsWith("GX") ? STATE_NAMES[id.slice(2)] : undefined;
  return state ?? id;
}

/** The fields the dialer's own sign-in form posts. */
export function dialerLoginFields(session: { login: string; pass: string }, campaign: string, size: { width: number; height: number }): Record<string, string> {
  return {
    DB: "0",
    JS_browser_height: String(Math.round(size.height)),
    JS_browser_width: String(Math.round(size.width)),
    VD_login: session.login,
    VD_pass: session.pass,
    VD_campaign: campaign,
  };
}

/** Post the sign-in into the named frame, then remove the form so the password does not stay in the page. */
export function postDialerLogin(frameName: string, fields: Record<string, string>): void {
  const form = document.createElement("form");
  form.method = "post";
  form.action = DIALER_AGENT_URL;
  form.target = frameName;
  form.style.display = "none";
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
  form.remove();
}

/** True when this network can reach the dialer. Resolves false after the timeout. */
export function probeDialer(timeoutMs = 7000): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    const done = (ok: boolean) => { window.clearTimeout(timer); img.onload = null; img.onerror = null; resolve(ok); };
    const timer = window.setTimeout(() => done(false), timeoutMs);
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = `${DIALER_PROBE_URL}?t=${Date.now()}`;
  });
}

/* ───────────────────────── Galaxy call screen ─────────────────────────
 * The dialer's agent page keeps running inside the frame, out of sight. It reports what the agent is doing
 * (public.dialer_agent_state, written by the dialer-hook function) and takes orders through its own agent API,
 * signed with the agent's own dialer login. The portal draws the screen.
 */
export const DIALER_API_URL = `${DIALER_ORIGIN}/agc/api.php`;

export type DialerStatus = "offline" | "paused" | "ready" | "incall" | "dead" | "dispo" | "saved" | "problem";

export type DialerLead = {
  lead_id?: string; first_name?: string; last_name?: string; city?: string; state?: string; postal_code?: string;
  phone_number?: string; date_of_birth?: string; comments?: string; vendor_lead_code?: string; campaign?: string;
};

export type DialerState = {
  dialer_user: string;
  status: DialerStatus;
  status_at: string;
  lead_id: string | null;
  lead: DialerLead | null;
  call_started_at: string | null;
  alert: string | null;
  alert_at: string | null;
  session_started_at: string | null;
  updated_at: string;
};

/** What the agent sees. One of these at a time, nothing else on the screen. */
export type CallView = "connecting" | "paused" | "ready" | "incall" | "wrap" | "ended" | "problem";

/** What the agent just pressed, shown at once and kept until the dialer agrees or the wait runs out. */
export type PendingMove = { to: "ready" | "paused" | "wrap" | "saved" | "ended"; at: number; then?: "ready" | "paused" };

/** How long a press is trusted before the screen goes back to what the dialer says. */
export const PENDING_MS = 8000;
const SAVED_MS = 6000;

/**
 * Turn what the dialer reports (and what the agent just pressed) into the one view to draw.
 * `baseline` is the row's updated_at when Start was pressed: until the row changes, it describes an older session.
 * `statusSeenAt` is this browser's clock when the current status first showed up here (no server clock is compared).
 */
export function callView(state: DialerState | null, pending: PendingMove | null, now: number, baseline: string | null, statusSeenAt: number): CallView {
  const fresh = state && state.updated_at !== baseline ? state : null;
  const waiting = pending && now - pending.at < PENDING_MS ? pending : null;
  if (waiting?.to === "ended") return "ended";
  if (!fresh) return "connecting";
  switch (fresh.status) {
    case "problem": return "problem";
    case "offline": return "ended";
    case "incall":
      // Hang up was pressed: show the outcome choices at once, the dialer catches up in a second.
      if (waiting?.to === "wrap") return "wrap";
      if (waiting?.to === "saved") return waiting.then ?? "ready";
      return "incall";
    case "dead":
    case "dispo":
      // An outcome was tapped: move on at once. If the dialer never agrees, the wait runs out and the choices come back.
      return waiting?.to === "saved" ? (waiting.then ?? "ready") : "wrap";
    case "saved":
      // Outcome saved, the dialer has not said what is next yet. It goes back to dialing unless told to pause.
      if (waiting?.to === "saved" && waiting.then) return waiting.then;
      return now - statusSeenAt < SAVED_MS ? "ready" : "paused";
    case "ready": return waiting?.to === "paused" ? "paused" : "ready";
    case "paused": return waiting?.to === "ready" ? "ready" : "paused";
    default: return "connecting";
  }
}

/** One tap outcomes. `code` is the dialer's own status for the call. */
export type CallOutcome = { code: string; label: string; hint: string; tone: "win" | "plain" | "stop"; needsTime?: boolean };
export const CALL_OUTCOMES: CallOutcome[] = [
  { code: "SALE", label: "Sold", hint: "Application taken", tone: "win" },
  { code: "CALLBK", label: "Call back", hint: "They asked for a set time", tone: "plain", needsTime: true },
  { code: "NI", label: "Not interested", hint: "Talked, said no", tone: "plain" },
  { code: "A", label: "Voicemail", hint: "Answering machine", tone: "plain" },
  { code: "N", label: "No answer", hint: "Nobody picked up", tone: "plain" },
  { code: "DAIR", label: "Dead air", hint: "Connected, nobody there", tone: "plain" },
  { code: "DC", label: "Bad number", hint: "Disconnected or wrong person", tone: "plain" },
  { code: "DNC", label: "Do not call", hint: "Asked to be taken off the list", tone: "stop" },
];

export type DialerCommand =
  | { fn: "resume" } | { fn: "pause" } | { fn: "hangup" } | { fn: "logout" }
  | { fn: "outcome"; code: string; callbackAt?: Date; note?: string }
  | { fn: "notes"; text: string };

const pad = (n: number) => String(n).padStart(2, "0");
/** The dialer wants local wall-clock time, written YYYY-MM-DD+HH:MM:SS. */
export function dialerDateTime(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}+${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}

/** The form fields for one order to the dialer. The login rides in the body, never in a URL. */
export function dialerCommandFields(session: { login: string; pass: string }, cmd: DialerCommand): Record<string, string> {
  const base = { source: "galaxy", user: session.login, pass: session.pass, agent_user: session.login };
  switch (cmd.fn) {
    case "resume": return { ...base, function: "external_pause", value: "RESUME" };
    case "pause": return { ...base, function: "external_pause", value: "PAUSE" };
    case "hangup": return { ...base, function: "external_hangup", value: "1" };
    case "logout": return { ...base, function: "logout", value: "LOGOUT" };
    case "notes": return { ...base, function: "update_fields", comments: cmd.text.slice(0, 600) };
    case "outcome": {
      const fields: Record<string, string> = { ...base, function: "external_status", value: cmd.code };
      if (cmd.callbackAt) {
        fields.callback_datetime = dialerDateTime(cmd.callbackAt);
        fields.callback_type = "USERONLY";
        if (cmd.note) fields.callback_comments = cmd.note.slice(0, 200);
      }
      return fields;
    }
  }
}

/**
 * Send one order to the dialer. The answer cannot be read from another site, and does not need to be:
 * the dialer's own report (the state row) is the proof. Resolves false only when the request could not leave.
 */
export async function sendDialerCommand(session: { login: string; pass: string }, cmd: DialerCommand): Promise<boolean> {
  try {
    await fetch(DIALER_API_URL, {
      method: "POST",
      mode: "no-cors",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(dialerCommandFields(session, cmd)).toString(),
    });
    return true;
  } catch {
    return false;
  }
}

/** "Sam" from "Sam James", for the line the agent reads out. Never an email address: some logins carry one as their name. */
export function spokenName(...candidates: unknown[]): string {
  const full = candidates.find((v): v is string => typeof v === "string" && v.trim().length > 0 && !v.includes("@"));
  return (full ?? "").trim().split(/\s+/)[0] ?? "";
}

/** "Maria Lopez", or what we have of it. */
export function leadName(lead: DialerLead | null): string {
  const name = [lead?.first_name, lead?.last_name].map((p) => (p ?? "").trim()).filter(Boolean).join(" ");
  return name || "Unknown caller";
}

/** Whole years from a YYYY-MM-DD birth date, or null when the date is missing or not believable. */
export function leadAge(dob: string | undefined, today: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob ?? "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < mo || (today.getMonth() + 1 === mo && today.getDate() < d)) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}

/** (602) 555-0100 for ten digit numbers, the digits as given otherwise. */
export function formatLeadPhone(raw: string | undefined): string {
  const digits = (raw ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : digits;
}

/** 0:07, 12:45, 1:02:03 */
export function formatCallClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/**
 * Make a published script read well on the call screen: drop the title and source lines above the first section,
 * and join lines that were only broken to fit a page width, so each sentence runs to the edge of the panel.
 */
export function scriptForScreen(body: string): string {
  let lines = body.replace(/\r\n?/g, "\n").split("\n");
  const firstSection = lines.findIndex((l) => /^\s*[═=]{3}/.test(l));
  if (firstSection > 0 && firstSection <= 8) lines = lines.slice(firstSection);
  const startsNewThought = (l: string) => /^\s*($|[═=→•\-*]|\d+[.)]\s|IF\b|["“(\[])/.test(l);
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    const wrapped = prev !== undefined && prev.trim().length >= 60 && !/[.?!:"”)]\s*$/.test(prev) && !startsNewThought(line);
    if (wrapped) out[out.length - 1] = `${prev.trimEnd()} ${line.trim()}`;
    else out.push(line);
  }
  return out.join("\n").trim();
}

/** Put the person's name into a script. Scripts are written with [Client Name] and (Agent name). */
export function fillScript(body: string, lead: DialerLead | null, agentName: string): string {
  const first = (lead?.first_name ?? "").trim();
  const state = STATE_NAMES[(lead?.state ?? "").toUpperCase()] ?? "";
  let out = body;
  if (first) out = out.replace(/\[Client Name\]/gi, first);
  if (agentName) out = out.replace(/\(Agent name\)/gi, agentName);
  if (state) out = out.replace(/\(state\)(?= Veterans)/g, state);
  return out;
}

/** The dialer's own notices, in plain words. Unknown ones are shown as they came. */
export function plainAlert(alert: string | null): string | null {
  if (!alert) return null;
  if (alert === "phone_not_connected") return "Your headset line dropped. Press End session, then Start dialing again.";
  if (alert === "session_disabled") return "This dialer login was opened somewhere else, so this session closed.";
  if (alert === "login_invalid") return "The dialer did not accept the sign-in. Press Start again.";
  if (/no (more )?leads|hopper/i.test(alert)) return "No leads left to dial on this line right now.";
  if (/CHECK-FOR-CALL/i.test(alert)) return null;
  if (/Call Rejected/i.test(alert)) return "That call did not go through. The next one is on its way.";
  return alert.slice(0, 160);
}
