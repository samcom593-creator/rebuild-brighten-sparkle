import { formatPhoneDisplay } from "@/lib/phone";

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
// speaker-selection lets the phone inside the frame switch the speaker (setSinkId) when the agent picks one.
export const DIALER_FRAME_ALLOW = `microphone ${DIALER_ORIGIN}; autoplay ${DIALER_ORIGIN}; speaker-selection ${DIALER_ORIGIN}`;

export type DialerSession =
  // phone: the seat is on the Galaxy phone (in-site phone with a real mute); null while it uses the dialer's own phone.
  | { ok: true; pos_access?: "private" | "assigned" | null; login: string; pass: string; campaigns: string[]; referral_only?: boolean; phone?: { ext: string; secret: string } | null }
  | { ok: false; reason: string };

const STATE_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "Washington DC", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

/** The state name shown to agents, using the dialer's state code. */
export function dialerStateName(state?: string | null): string {
  const value = (state ?? "").trim();
  return STATE_NAMES[value.toUpperCase()] ?? value;
}

/** Every state the dialer can hold a campaign for, in code order. */
export const STATE_CODES: readonly string[] = Object.keys(STATE_NAMES);

/**
 * Lead types, as the dialer's campaign suffix names them (GXTXVET). Built from ReadyMode's list names.
 * MTG = mortgage protection (ReadyMode "Mortgage" list + Sam's mortgage sheets); Sam 12-10: "i dont see mortgage leads as a option".
 */
export const LEAD_TYPES: Record<string, string> = { VET: "Veterans", FEX: "Final expense", GEN: "General", BEN: "Beneficiary", MTG: "Mortgage" };
export const LEAD_TYPE_CODES: readonly string[] = Object.keys(LEAD_TYPES);

/**
 * Smart pool (Sam, 2026-12-10: "I don't want them targeting one state ... it should be a smart pool"). One campaign holds
 * every lead; each lead's owner is STATE+OPTION (TXVETB) and the dialer hands an agent only leads whose owner is one of
 * their territories (their licence states x the lead options the owner switched on). It dials on "Dial Next", so the
 * call screen presses it after every saved outcome until the agent pauses.
 */
export const POOL_CAMPAIGN = "GXPOOL";

/** Lead grades inside each type (the vendor grade on the lead: A best, D weakest). */
export const LEAD_GRADES: readonly string[] = ["A", "B", "C", "D"];
/** Policyholders (POS / Americo book). Only the agents the owner ticks get them (Sam 12-10: "I will pick who calls them"). */
export const POLICYHOLDER_OPTION = "POL";
/** Counts the Mac keeps per state and option: {"TX": {"VETA": 120, "POL": 14}}. */
export type PoolCounts = Record<string, Record<string, number>>;

/** A seat's option codes, as the dialer sees them: VET = VETA..VETD, VETB = VETB, POL = POL. None = every graded option, no POL. */
export function expandOptions(codes: readonly string[] | null | undefined): string[] {
  const list = codes?.length ? codes : LEAD_TYPE_CODES;
  const out = new Set<string>();
  for (const c of list) {
    if (c === POLICYHOLDER_OPTION) out.add(c);
    else if (LEAD_TYPES[c]) for (const g of LEAD_GRADES) out.add(c + g);
    else if (c.length === 4 && LEAD_TYPES[c.slice(0, 3)] && LEAD_GRADES.includes(c[3])) out.add(c);
  }
  return [...out];
}

/** "Veterans", "Veterans B", "Policyholders". */
export function optionLabel(code: string): string {
  if (code === POLICYHOLDER_OPTION) return "Policyholders";
  if (LEAD_TYPES[code]) return LEAD_TYPES[code];
  return LEAD_TYPES[code.slice(0, 3)] ? `${LEAD_TYPES[code.slice(0, 3)]} ${code[3]}` : code;
}

/** Leads the pool holds for these states and option codes (codes already expanded). */
export function poolLeads(counts: PoolCounts | null | undefined, states: readonly string[], options: readonly string[]): number {
  if (!counts) return 0;
  let n = 0;
  for (const st of states) for (const o of options) n += counts[st]?.[o] ?? 0;
  return n;
}

/** Campaign ids are GX + state (GXAZ), GX + state + lead type (GXAZVET), or GXTEST. */
/**
 * Shared lines (Sam 12-11, "make the dialer way faster"): one line per lead type across every state (GXUSFEX ...), so the
 * whole team shares one pace and the dialer can ring several numbers per agent under the 3% dropped-call limit.
 */
export const SHARED_STATE = "US";

export function parseCampaign(id: string): { state: string | null; type: string | null } {
  const m = /^GX([A-Z]{2})([A-Z]{3})?$/.exec(id);
  if (!m || !(STATE_NAMES[m[1]] || m[1] === SHARED_STATE)) return { state: null, type: null };
  return { state: m[1], type: m[2] && LEAD_TYPES[m[2]] ? m[2] : null };
}

/** Once a state is split by lead type, its old all-in-one campaign (GXTX) is off and only confuses: drop it. */
export function dropUntypedCampaigns(ids: readonly string[]): string[] {
  const typed = new Set(ids.map((id) => parseCampaign(id)).filter((c) => c.type).map((c) => c.state));
  return ids.filter((id) => { const c = parseCampaign(id); return !(c.state && !c.type && typed.has(c.state)); });
}

/** The states a list of campaigns covers, each once, in order of first appearance. */
export function campaignStates(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const id of ids) { const st = parseCampaign(id).state; if (st && !out.includes(st)) out.push(st); }
  return out;
}

/** Show agents the state and lead type, not the id. */
export function campaignLabel(id: string): string {
  if (id === "GXTEST") return "Test line";
  if (id === POOL_CAMPAIGN) return "Smart pool · every state you hold";
  const { state, type } = parseCampaign(id);
  if (!state) return id;
  const where = state === SHARED_STATE ? "All states" : STATE_NAMES[state];
  return type ? `${where} · ${LEAD_TYPES[type]}` : where;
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

/** Keep contact notes while hiding the metadata prefix added by the list importer. */
export function dialerContactNotes(comments?: string): string {
  return (comments ?? "").replace(/^tier [ABCDF](?:; age \d+)?(?:; lead age days \d+)?(?=\s*(?:[;\r\n]|$))[;\s]*/i, "").trim();
}

export type DialerState = {
  dialer_user: string;
  status: DialerStatus;
  status_at: string;
  /** Present on the live database feed. The snapshot RPC omits it. */
  event?: string | null;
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
  | { fn: "dial_next" }                 // smart pool: the dialer picks the next lead from the agent's territories
  | { fn: "dial_number"; phone: string } // a typed number or a call back; the dialer finds the lead if it holds one
  | { fn: "outcome"; code: string; callbackAt?: Date; note?: string }
  | { fn: "notes"; text: string }
  // Three-way (Sam, 2026-12-09: "merge in someone to help or close"). The customer stays on the whole time.
  | { fn: "bring_in"; phone: string }   // ring a teammate into the call
  | { fn: "drop_helper" }               // hang up the teammate's leg, keep the customer
  | { fn: "leave_3way" }                // hand the customer to the teammate and step off
  // Hold: the customer waits on hold (they hear the hold sound, not the agent) and comes back on Take back.
  | { fn: "hold" } | { fn: "take_back" }
  // Galaxy phone: ask the dialer to ring the agent's phone into their session (after sign-in, or when it dropped).
  | { fn: "ring_phone" };

const pad = (n: number) => String(n).padStart(2, "0");
/** The dialer wants local wall-clock time, written YYYY-MM-DD+HH:MM:SS. */
/**
 * The dialer reads a call-back time on its own clock, Eastern (server time). This used the browser's zone, so an Arizona
 * agent's "call back at 3" landed at 1 PM their time, two hours early (12-11: Zach's 12:49 call-back was saved at 14:47).
 */
const DIALER_ZONE = "America/New_York";
export function dialerDateTime(d: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: DIALER_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}+${p.hour}:${p.minute}:00`;
}

/**
 * One row of "Call these first" (public.galaxy_my_call_first): the agent's own call-back that came due, or a warm lead
 * (somebody already talked to them; Sam 12-11: leads with client data go to the agents who close the most).
 */
export type CallFirstItem = {
  id: string; kind: "callback" | "warm" | "policyholder"; phone10: string;
  first_name?: string | null; state?: string | null; reason?: string | null; due_at?: string | null;
};

export const policyholderRows = (items: CallFirstItem[] = []) =>
  items.filter(item => item.kind === "policyholder" || (item.kind === "warm" && /^POS(?:$| · )/.test(item.reason ?? "")));

/** The name to show (empty when unknown; the screen shows the number then) and why this person is first. */
export function callFirstLine(i: CallFirstItem): { name: string; why: string } {
  const reason = (i.reason ?? "").trim().slice(0, 90);
  const why = i.kind === "callback" ? (reason ? `Your call-back: ${reason}` : "Your call-back is due") : reason || (i.kind === "policyholder" ? "Reported policyholder" : "Talked with us before");
  return { name: nameCase(i.first_name), why };
}

/** The form fields for one order to the dialer. The login rides in the body, never in a URL. */
export function dialerCommandFields(session: { login: string; pass: string }, cmd: DialerCommand): Record<string, string> {
  const base = { source: "galaxy", user: session.login, pass: session.pass, agent_user: session.login };
  switch (cmd.fn) {
    case "resume": return { ...base, function: "external_pause", value: "RESUME" };
    case "pause": return { ...base, function: "external_pause", value: "PAUSE" };
    case "dial_next": return { ...base, function: "external_dial", value: "MANUALNEXT", phone_code: "1", search: "NO", preview: "NO", focus: "YES" };
    // search=YES: a number already on a list dials as that lead (name, notes, call-back); a new one is added to the manual list.
    case "dial_number": return { ...base, function: "external_dial", value: cmd.phone.replace(/\D/g, "").slice(-10), phone_code: "1", search: "YES", preview: "NO", focus: "YES" };
    case "hangup": return { ...base, function: "external_hangup", value: "1" };
    case "logout": return { ...base, function: "logout", value: "LOGOUT" };
    case "notes": return { ...base, function: "update_fields", comments: cmd.text.slice(0, 600) };
    case "bring_in": return { ...base, function: "transfer_conference", value: "DIAL_WITH_CUSTOMER", phone_number: cmd.phone.replace(/\D/g, "").slice(-10) };
    case "drop_helper": return { ...base, function: "transfer_conference", value: "HANGUP_XFER" };
    case "leave_3way": return { ...base, function: "transfer_conference", value: "LEAVE_3WAY_CALL" };
    case "hold": return { ...base, function: "park_call", value: "PARK_CUSTOMER" };
    case "take_back": return { ...base, function: "park_call", value: "GRAB_CUSTOMER" };
    case "ring_phone": return { ...base, function: "call_agent", value: "CALL" };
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
 * A dialer command that has not answered in this long counts as failed: the request is let go and the caller
 * sees false, so no button or bar can sit busy on a hung network.
 */
export const DIALER_COMMAND_TIMEOUT_MS = 15_000;

/**
 * Settle a promise no later than the limit. The work keeps running where it can; the limit only decides the answer.
 */
export function withTimeout<T>(work: Promise<T>, ms: number, label = "timed out"): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(label));
    }, ms);
    work.then(
      (value) => { if (!done) { done = true; clearTimeout(timer); resolve(value); } },
      (err) => { if (!done) { done = true; clearTimeout(timer); reject(err); } },
    );
  });
}

/**
 * Send one order to the dialer. The answer cannot be read from another site, and does not need to be:
 * the dialer's own report (the state row) is the proof. Resolves false only when the request could not leave.
 */
export async function sendDialerCommand(session: { login: string; pass: string }, cmd: DialerCommand): Promise<boolean> {
  // A command past its limit is cancelled, not only given up on. The screen then says "press it again", so a request
  // still waiting on a dead network must not reach the dialer later, on top of the second press.
  const cancel = new AbortController();
  try {
    await withTimeout(fetch(DIALER_API_URL, {
      method: "POST",
      mode: "no-cors",
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(dialerCommandFields(session, cmd)).toString(),
      signal: cancel.signal,
    }), DIALER_COMMAND_TIMEOUT_MS, "The dialer did not answer in time.");
    return true;
  } catch {
    cancel.abort();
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
  const startsNewThought = (l: string) => /^\s*($|[═=→•\-*]|\d+[.)]\s|IF\b|["“([])/.test(l);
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

/* ───────────────────────── Lead card and script steps ─────────────────────────
 * What we hold on the person on the line (public.galaxy_my_dialer_lead_card: the caller's own live call only),
 * and the script cut into its steps, so each step can show the pushback that belongs to it.
 */
export type LeadCard = {
  policy?: { client_name?: string | null } | null;
  phone10?: string;
  lead?: {
    address?: string | null; city?: string | null; state?: string | null; zip?: string | null; age?: number | null;
    date_of_birth?: string | null; email?: string | null; lead_type?: string | null; first_seen_at?: string | null;
  } | null;
  /** Calls on this number in the old dialer: how the last one ended, and whether one ended in "do not call", a sale or a named objection. */
  history?: {
    calls?: number | null; last_at?: string | null; last_result?: string | null;
    dnc_at?: string | null; sold_at?: string | null; objections?: string[] | null;
  } | null;
  /** What a past recorded conversation with this number told us (Sam 12-10: transcript facts pre-filled on recalls). */
  insight?: {
    at?: string | null; summary?: string | null; approval_status?: "approved" | "declined" | "pending" | "not_said" | null;
    mortgage_protection?: boolean; spouse_coverage?: boolean; price_objection?: boolean; bank_objection?: boolean;
    ssn_objection?: boolean; other_opportunities?: string[] | null;
  } | null;
  /** Calls on this number in the Galaxy Dialer. */
  galaxy?: { calls?: number | null; last_at?: string | null; last_result?: string | null; dnc_at?: string | null; sold_at?: string | null } | null;
  /** Every recorded conversation with this number combined (Sam 12-11: the profile builds with each call). */
  profile?: LeadProfile | null;
};

/** galaxy_my_dialer_lead_card().profile: each fact is the newest one said, a flag is true if any call said it. */
export type LeadProfile = {
  talks?: number | null; last_at?: string | null;
  approval_status?: "approved" | "declined" | "pending" | null;
  mortgage_protection?: boolean; spouse_coverage?: boolean; price_objection?: boolean; bank_objection?: boolean; ssn_objection?: boolean;
  existing_coverage?: string | null; beneficiary?: string | null; address?: string | null; age?: string | null; health?: string | null;
  budget?: string | null; best_time?: string | null; wants?: string | null;
  other_opportunities?: string[] | null; pushback?: string[] | null;
  notes?: { at?: string | null; text?: string | null; kind?: "lead_context" }[] | null;
};

/** The zone most of each state keeps. Enough to tell an agent what time it is for the person they are talking to. */
const STATE_ZONES: Record<string, string> = {
  AL: "America/Chicago", AK: "America/Anchorage", AZ: "America/Phoenix", AR: "America/Chicago", CA: "America/Los_Angeles",
  CO: "America/Denver", CT: "America/New_York", DC: "America/New_York", DE: "America/New_York", FL: "America/New_York",
  GA: "America/New_York", HI: "Pacific/Honolulu", IA: "America/Chicago", ID: "America/Boise", IL: "America/Chicago",
  IN: "America/Indiana/Indianapolis", KS: "America/Chicago", KY: "America/New_York", LA: "America/Chicago", MA: "America/New_York",
  MD: "America/New_York", ME: "America/New_York", MI: "America/Detroit", MN: "America/Chicago", MO: "America/Chicago",
  MS: "America/Chicago", MT: "America/Denver", NC: "America/New_York", ND: "America/Chicago", NE: "America/Chicago",
  NH: "America/New_York", NJ: "America/New_York", NM: "America/Denver", NV: "America/Los_Angeles", NY: "America/New_York",
  OH: "America/New_York", OK: "America/Chicago", OR: "America/Los_Angeles", PA: "America/New_York", RI: "America/New_York",
  SC: "America/New_York", SD: "America/Chicago", TN: "America/Chicago", TX: "America/Chicago", UT: "America/Denver",
  VA: "America/New_York", VT: "America/New_York", WA: "America/Los_Angeles", WI: "America/Chicago", WV: "America/New_York",
  WY: "America/Denver",
};

/** "3:42 PM" where the lead lives, or null when the state is unknown. */
export function leadLocalTime(state: string | null | undefined, now: Date = new Date()): string | null {
  const zone = STATE_ZONES[(state ?? "").trim().toUpperCase()];
  if (!zone) return null;
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(now).replace(/[\u202f\u00a0]/g, " ");
}

/** A birth date as YYYY-MM-DD from the ways lead files write it (1959-03-04, 3/4/1959, 03-04-1959), or null. */
export function birthDateIso(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad(Number(m[1]))}-${pad(Number(m[2]))}`;
  return null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Mar 4, 1959" from YYYY-MM-DD. */
export function birthDateLabel(iso: string | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? "");
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? `${MONTHS[month - 1]} ${Number(m[3])}, ${m[1]}` : null;
}

/** Lead files carry list names ("Veterans-B", "FEX-A"). Agents get the kind of lead in plain words. */
export function leadTypeLabel(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/vet/.test(s)) return "Veteran";
  if (/policyholder/.test(s)) return "Existing policyholder";
  if (/benefici/.test(s)) return "Beneficiary lead";
  if (/mortgage/.test(s)) return "Mortgage protection";
  if (/fex|final/.test(s)) return "Final expense";
  return "General";
}

const OUTCOME_WORDS: Record<string, string> = Object.fromEntries(CALL_OUTCOMES.map((o) => [o.code, o.label.toLowerCase()]));

export type LeadFlag = { kind: "dnc" | "sold"; text: string };

const latest = (...dates: (string | null | undefined)[]): Date | null => {
  const times = dates.map((d) => (d ? Date.parse(d) : NaN)).filter((t) => !Number.isNaN(t));
  return times.length ? new Date(Math.max(...times)) : null;
};
const shortDay = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;

/**
 * How often this number has been called before, how the last call ended, and the one thing the agent must know
 * before they say another word: this person asked not to be called, or already bought.
 */
export function leadHistoryLine(card: LeadCard | null): { head: string; detail: string | null; flag: LeadFlag | null } {
  const old = card?.history ?? null, ours = card?.galaxy ?? null;
  const calls = (old?.calls ?? 0) + (ours?.calls ?? 0);
  if (!calls) return { head: "First call", detail: "No earlier calls on this number", flag: null };
  const oldAt = latest(old?.last_at), ourAt = latest(ours?.last_at);
  const newestIsOurs = !!ourAt && (!oldAt || ourAt >= oldAt);
  const last = newestIsOurs ? ourAt : oldAt;
  const rawResult = ((newestIsOurs ? ours?.last_result : old?.last_result) ?? "").replace(/&[a-z]+;/gi, "").trim();
  const result = OUTCOME_WORDS[rawResult] ?? rawResult.toLowerCase();
  const dnc = latest(old?.dnc_at, ours?.dnc_at), sold = latest(old?.sold_at, ours?.sold_at);
  const flag: LeadFlag | null = dnc
    ? { kind: "dnc", text: `Asked not to be called on ${shortDay(dnc)}. End the call politely and tap Do not call.` }
    : sold ? { kind: "sold", text: `A sale was closed on this number on ${shortDay(sold)}. Ask about that policy first.` } : null;
  const detail = [last ? `Last ${shortDay(last)}` : null, result || null].filter(Boolean).join(" · ");
  return { head: `Called ${calls} ${calls === 1 ? "time" : "times"} before`, detail: detail || null, flag };
}

export type ScriptStep = { key: string; short: string; title: string; text: string };

const sentenceCase = (s: string) => { const t = s.trim().toLowerCase(); return t ? t[0].toUpperCase() + t.slice(1) : t; };

/** Navigation only. Every character, including the heading and whitespace, stays in the source slice. */
export function approvedScriptSteps(body: string): ScriptStep[] {
  const headings = /^(?:INTRO|Needs Analysis|IF NO \(Still Open\):|\( IF YES prospect Already Has Coverage\)|< 2 YEARS .*|> 2 YEARS .*|FINAL EXPENSE INFLATION PITCH|TERM CONVERSION PITCH|MEDICAL|DEEP DIVE:|SOCIAL \(stay slow and calm\)|BENEFICIARIES|PICKING THE CARRIER|GETTING BANK|Solidification|Referral Generation .*)[ \t]*$/gm;
  const matches = Array.from(body.matchAll(headings));
  if (!matches.length) return [{ key: "script", short: "Script", title: "Script", text: body }];
  return matches.map((m, i) => {
    const title = m[0].trim();
    const short = title.replace(/^\(\s*/, "").split(/ \(| – | prospect | \(IF/i)[0].replace(/:$/, "");
    return { key: String(i), short, title, text: body.slice(i === 0 ? 0 : m.index, matches[i + 1]?.index) };
  });
}

/** Cut a published script at its "═══ SECTION ═══" lines. A script with no sections is one step. */
export function scriptSteps(body: string): ScriptStep[] {
  const steps: ScriptStep[] = [];
  const before: string[] = [];
  let open: { title: string; lines: string[] } | null = null;
  const close = () => {
    if (!open) return;
    const short = sentenceCase(open.title.split(/\s+[—–-]\s+|\s*\(/)[0]);
    steps.push({
      key: `${steps.length + 1}-${short.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      short,
      title: sentenceCase(open.title.replace(/\s+[—–-]\s+/g, ": ")),
      text: [...(steps.length === 0 ? before : []), ...open.lines].join("\n").trim(),
    });
  };
  for (const line of scriptForScreen(body).split("\n")) {
    const m = /^\s*[═=]{3,}\s*(.+?)\s*[═=]{3,}\s*$/.exec(line);
    if (m) { close(); open = { title: m[1], lines: [] }; }
    else if (open) open.lines.push(line);
    else before.push(line);
  }
  close();
  if (steps.length === 0) return [{ key: "script", short: "Script", title: "Script", text: before.join("\n").trim() }];
  return steps;
}

export type ObjectionRow = { id: string; title: string; body: string; tags?: string[] | null };

/** "I can't afford it" from "Objection — I can't afford it". */
export function objectionLabel(title: string): string {
  return title.replace(/^Objection\s*[—–-]\s*/i, "").trim();
}

const taggedWith = (o: ObjectionRow, prefix: string) =>
  (o.tags ?? []).filter((t) => t.toLowerCase().startsWith(prefix)).map((t) => t.slice(prefix.length).trim().toLowerCase()).filter(Boolean);

/** The pushback that belongs to a step: an objection tagged `step:<word>` goes with every step whose title carries that word. */
export function objectionsForStep(step: ScriptStep | null, objections: ObjectionRow[]): ObjectionRow[] {
  const title = (step?.title ?? "").toLowerCase();
  if (!title) return [];
  return objections.filter((o) => taggedWith(o, "step:").some((word) => title.includes(word)));
}

/** Objections that ended an earlier call with this person: a past result of "Social Objection" brings up the objection tagged `past:social`. */
export function pastObjections(card: LeadCard | null, objections: ObjectionRow[]): ObjectionRow[] {
  const past = (card?.history?.objections ?? []).map((p) => p.toLowerCase());
  if (!past.length) return [];
  return objections.filter((o) => taggedWith(o, "past:").some((word) => past.some((p) => p.includes(word))));
}

/** Objections whose `heard:<phrase>` tags appear, as whole words, in what the agent has typed. */
export function heardObjections(notes: string, objections: ObjectionRow[]): ObjectionRow[] {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9']+/g, " ").trim();
  const text = ` ${words(notes)} `;
  if (text.trim().length < 3) return [];
  return objections.filter((o) => taggedWith(o, "heard:").some((phrase) => text.includes(` ${words(phrase)} `)));
}

// ---------------------------------------------------------------------------------------------------------------
// Leads and seats (Sam, 2026-12-09: "confirm leads are there give more of a menu and more options to get my team
// on it im on 1 min still not 1 call"). He waited on an empty campaign with nothing on screen saying it was empty.
// The counts are the dialer's own, read once a minute.
// ---------------------------------------------------------------------------------------------------------------

/** Leads in one of the caller's campaigns. `ready` = the dialer could call them right now. */
export type CampaignLeads = { id: string; on: boolean; leads: number; ready: number };
export type MyDialerLeads = { ok: false } | { ok: true; taken_at: string | null; fresh: boolean; campaigns: CampaignLeads[] };
export type LeadsNote = { empty: boolean; text: string; heading?: string };

const count = (n: number) => n.toLocaleString("en-US");

/** Only surface actionable problems. Inventory belongs in the owner tools. */
export function leadsNote(leads: MyDialerLeads | null | undefined, campaign: string): LeadsNote | null {
  if (!leads?.ok || !leads.fresh) return null;
  const row = leads.campaigns.find(c => c.id === campaign);
  if (!row || (row.on && row.ready > 0)) return null;
  return { empty: true, heading: "No calls available", text: "Try another lead type or wait for availability." };
}

export type FloorCampaign = { id: string; name?: string; active: boolean; total: number; dialable: number; agents_on?: number; pending?: boolean | null };
export type FloorSeat = {
  user_id: string; name: string; mine: boolean; dialer_user: string; on: boolean; can_switch: boolean;
  campaigns: string[]; states: string[]; states_by_owner?: boolean; types?: string[] | null; status: string; status_at: string | null;
  calls_today: number; talk_today: number; access_sent_at: string | null;
  /** Today's call log: talks of a minute or more, sales, call-backs set, calls cut off with no outcome. */
  talks_today?: number; talks_5m_today?: number; apps_today?: number; sales_today?: number; callbacks_today?: number; cut_today?: number;
  /** The dialer's own split of today, in seconds (floor-snapshot.py, refreshed each minute). */
  time_today?: SeatTime | null;
};
export type SeatTime = { calls: number; pause: number; wait: number; talk: number; dispo: number; dead: number };
export type SeatDayPart = { key: "talk" | "wait" | "dispo" | "pause"; label: string; secs: number; pct: number };
export type SeatDayChip = { tone: "win" | "warn" | "plain"; text: string };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A seat's day for the owner: calls per hour, what happened, and where the signed-in time went. */
export function seatDay(seat: FloorSeat): { perHour: number | null; signedIn: number; split: SeatDayPart[]; chips: SeatDayChip[] } {
  const t = seat.time_today ?? null;
  const parts: SeatDayPart[] = t
    ? [
        { key: "talk", label: "Talking", secs: t.talk, pct: 0 },
        { key: "wait", label: "Waiting for a call", secs: t.wait, pct: 0 },
        { key: "dispo", label: "Outcome step", secs: t.dispo + t.dead, pct: 0 },
        { key: "pause", label: "Paused", secs: t.pause, pct: 0 },
      ]
    : [];
  const signedIn = parts.reduce((n, p) => n + Math.max(0, p.secs), 0);
  const split = signedIn > 0 ? parts.filter((p) => p.secs > 0).map((p) => ({ ...p, pct: Math.round((p.secs / signedIn) * 1000) / 10 })) : [];
  // Ten minutes signed in before a rate means anything.
  const perHour = t && signedIn >= 600 ? Math.round(t.calls / (signedIn / 3600)) : null;
  const chips: SeatDayChip[] = [];
  const sales = seat.sales_today ?? 0, talks = seat.talks_today ?? 0, backs = seat.callbacks_today ?? 0, cut = seat.cut_today ?? 0;
  if (sales > 0) chips.push({ tone: "win", text: plural(sales, "sale") });
  if (talks > 0) chips.push({ tone: "plain", text: `${plural(talks, "talk")} of 1 min+` });
  if (backs > 0) chips.push({ tone: "plain", text: `${plural(backs, "call-back")} set` });
  if (cut > 0) chips.push({ tone: "warn", text: `${plural(cut, "call")} cut off` });
  if (t) {
    const wrap = t.dispo + t.dead;
    if (wrap >= 600 && wrap > t.talk) chips.push({ tone: "warn", text: `Slow outcomes: ${talkToday(wrap)} on the outcome step` });
    if (signedIn >= 1800 && t.pause / signedIn >= 0.4) chips.push({ tone: "warn", text: `Paused ${Math.round((t.pause / signedIn) * 100)}% of the time` });
  }
  return { perHour, signedIn, split, chips };
}
export type UnseatedDialerAgent = { agent_id: string; name: string; apps_today: number; has_portal_login: boolean };
export type PickupCounts = { attempts?: number; live?: number; vm?: number; na?: number; bad?: number; drop?: number; other?: number };
export type PickupDay = { day: string; total: PickupCounts; hours: Record<string, PickupCounts>; queues: Record<string, PickupCounts> };
export type DialerFloor = {
  taken_at: string | null;
  fresh: boolean;
  campaigns: FloorCampaign[];
  seats: FloorSeat[];
  attempts?: { dialed: number; veterans: number } | null;
  pickup?: Record<string, PickupDay> | null;
  unseated_agents?: UnseatedDialerAgent[];
};

/** One state's line in the owner's menu. */
export function campaignStanding(c: FloorCampaign): { tone: "live" | "idle" | "off"; text: string } {
  if (c.active && c.dialable > 0) return { tone: "live", text: `On. ${count(c.dialable)} ready to call` };
  if (c.active && c.total > 0) return { tone: "idle", text: `On. None left to call (${count(c.total)} loaded)` };
  if (c.active) return { tone: "idle", text: "On. No leads loaded" };
  if (c.total > 0) return { tone: "off", text: `Off. ${count(c.total)} loaded, not switched on` };
  return { tone: "off", text: "Off. No leads loaded" };
}

/** True when no state has a single lead: only the test line can dial. */
export function noRealLeads(floor: DialerFloor | null | undefined): boolean {
  if (!floor) return false;
  const states = floor.campaigns.filter((c) => c.id !== "GXTEST");
  return states.length > 0 && states.every((c) => c.total === 0);
}

/** What one agent is doing right now, in words. */
export function seatNow(seat: FloorSeat, now: number, freshFloor = false): { tone: "live" | "idle" | "off"; text: string } {
  if (!seat.on) return { tone: "off", text: "Seat off" };
  const since = seat.status_at ? Math.max(0, Math.floor((now - new Date(seat.status_at).getTime()) / 1000)) : null;
  const clock = since === null ? "" : ` ${formatCallClock(since)}`;
  // A status the agent page stopped refreshing (closed laptop, lost tab) is not a live seat.
  const stale = !freshFloor && since !== null && since > (seat.status === "incall" ? 45 : 20) * 60;
  if (!stale && seat.status === "incall") return { tone: "live", text: `On a call${clock}` };
  if (!stale && (seat.status === "dead" || seat.status === "dispo" || seat.status === "saved")) return { tone: "live", text: "Wrapping up a call" };
  if (!stale && seat.status === "ready") return { tone: "live", text: `Waiting for a call${clock}` };
  if (!stale && seat.status === "paused") return { tone: "idle", text: "Signed in, paused" };
  if (seat.campaigns.length === 0) return { tone: "idle", text: "Seat on. Opens when their state has leads" };
  return { tone: "idle", text: "Seat on. Not signed in" };
}

/** Most calls today first, then the most talk time. One order for every list of people on the dialer. */
export function byActivityToday(x: { calls_today?: number | null; talk_today?: number | null }, y: { calls_today?: number | null; talk_today?: number | null }): number {
  return (y.calls_today ?? 0) - (x.calls_today ?? 0) || (y.talk_today ?? 0) - (x.talk_today ?? 0);
}

export type LiveGroup = "call" | "wrap" | "wait" | "paused";
export type LiveRow = { seat: FloorSeat; group: LiveGroup; since: number | null };
const LIVE_ORDER: Record<LiveGroup, number> = { call: 0, wrap: 1, wait: 2, paused: 3 };
export const LIVE_LABEL: Record<LiveGroup, string> = { call: "On a call", wrap: "Saving outcome", wait: "Waiting for a call", paused: "Paused" };

/**
 * Who is signed in right now, for the owner's Live floor (Sam 12-10: "very cluttered, make tracking agents easy").
 * Most active today first (Sam 12-17: "in order by activity for that day, so I can see who's actively calling"): calls,
 * then talk time. Level on both: on a call, saving an outcome, waiting, paused, the longest in it first.
 * When the dialer's count is fresh the floor already marks signed-out seats offline, so a long pause still shows
 * (that is what the owner wants to see). When it is not fresh, the same stale rule as seatNow leaves old rows out.
 */
export function liveFloor(seats: FloorSeat[], now: number, fresh: boolean): LiveRow[] {
  const rows: LiveRow[] = [];
  for (const seat of seats) {
    const group: LiveGroup | null = seat.status === "incall" ? "call"
      : seat.status === "dead" || seat.status === "dispo" || seat.status === "saved" ? "wrap"
      : seat.status === "ready" ? "wait"
      : seat.status === "paused" ? "paused" : null;
    if (!group) continue;
    const since = seat.status_at ? Math.max(0, Math.floor((now - new Date(seat.status_at).getTime()) / 1000)) : null;
    if (!fresh && since !== null && since > (group === "call" ? 45 : 20) * 60) continue;
    rows.push({ seat, group, since });
  }
  return rows.sort((x, y) => byActivityToday(x.seat, y.seat) || LIVE_ORDER[x.group] - LIVE_ORDER[y.group] || (y.since ?? -1) - (x.since ?? -1) || x.seat.name.localeCompare(y.seat.name));
}

/** A row the owner should look at: paused 10+ minutes, or stuck on the outcome step 2+ minutes. */
export function liveNeedsLook(row: LiveRow): boolean {
  if (row.since === null) return false;
  return (row.group === "paused" && row.since >= 600) || (row.group === "wrap" && row.since >= 120);
}

/** Talk time today: "0m", "42m", "1h 05m". */
export function talkToday(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** "just now", "2 min ago": how old the dialer's count is. */
export function countAge(takenAt: string | null, now: number): string {
  if (!takenAt) return "not counted yet";
  const sec = Math.max(0, Math.floor((now - new Date(takenAt).getTime()) / 1000));
  if (sec < 90) return "counted just now";
  if (sec < 3600) return `counted ${Math.floor(sec / 60)} min ago`;
  return `counted ${Math.floor(sec / 3600)} h ago`;
}


/** The facts past conversations gave us, as short plain chips for the call screen (all calls combined, or the newest one). */
export function insightChips(i: LeadCard["insight"] | LeadProfile | null | undefined): string[] {
  if (!i) return [];
  const out: string[] = [];
  if (i.approval_status === "approved") out.push("Carrier approved them before");
  if (i.approval_status === "declined") out.push("Carrier declined them before");
  if (i.approval_status === "pending") out.push("Carrier decision was pending");
  if (i.mortgage_protection) out.push("Talked mortgage protection");
  if (i.spouse_coverage) out.push("Wants spouse covered");
  if (i.price_objection) out.push("Pushed back on price");
  if (i.bank_objection) out.push("Pushed back on bank info");
  if (i.ssn_objection) out.push("Pushed back on SSN");
  for (const o of i.other_opportunities ?? []) if (o && o.length <= 60) out.push(o);
  return out.slice(0, 8);
}

const PROFILE_FACTS: [keyof LeadProfile, string][] = [
  ["existing_coverage", "Has now"], ["wants", "Wants"], ["beneficiary", "Beneficiary"], ["health", "Health"],
  ["budget", "Budget"], ["best_time", "Best time"], ["age", "Age they said"], ["address", "Address they gave"],
];

/** The profile's named facts as label/value rows, only the ones somebody heard, plus their pushback in their words. */
export function profileFacts(p: LeadProfile | null | undefined): { label: string; value: string }[] {
  if (!p) return [];
  const out: { label: string; value: string }[] = [];
  for (const [key, label] of PROFILE_FACTS) {
    const v = p[key];
    const s = typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
    if (s) out.push({ label, value: s.length > 140 ? `${s.slice(0, 139)}…` : s });
  }
  const said = (p.pushback ?? []).map((w) => (w ?? "").trim()).filter((w) => w && w.length <= 80).slice(0, 3);
  if (said.length) out.push({ label: "Their pushback", value: said.map((w) => `"${w}"`).join(" · ") });
  return out;
}

/** The newest call summaries (up to three), each with the day it was said. */
export function profileNotes(p: LeadProfile | null | undefined): { when: string; text: string }[] {
  return (p?.notes ?? [])
    .filter(n => n?.kind !== "lead_context")
    .map((n) => ({ at: n?.at ? new Date(n.at) : null, text: (n?.text ?? "").trim() }))
    .filter((n) => n.text)
    .slice(0, 3)
    .map((n) => ({
      when: n.at && !Number.isNaN(n.at.getTime()) ? n.at.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Phoenix" }) : "",
      text: n.text,
    }));
}

/**
 * A Sold lead, as the deal form needs it (Sam 12-10: "when an agent clicks sold on lead, should automatically shift into
 * posting deal, put in the lead information that's already on the lead card"). Kept on the call screen until the deal
 * is posted or the agent says it was not a sale, because the dialer moves on to the next person the moment Sold saves.
 */
export type SoldLead = {
  captured?: import("@/lib/capturedDeal").DealSeed;
  /** Same person, same key: the phone's 10 digits, or the dialer's lead id when there is no phone. */
  key: string;
  firstName: string;
  lastName: string;
  /** As the form shows it, (555) 123-4567. Empty when unknown. */
  phone: string;
  /** YYYY-MM-DD or empty. */
  dob: string;
  /** A deal lead type label ("Veteran", "FEX", "Mortgage") or empty when the line does not say. */
  leadSource: string;
  state: string;
  /** The dialer's own row for this Sold (dialer_call_log id), once the server has it. "Not a sale" needs it. */
  callLogId: string | null;
  soldAt: number;
};

/** The caller's Sold calls with no deal yet, as galaxy_my_unposted_dialer_sales() returns them. */
export type UnpostedSale = {
  id: string; first_name?: string | null; last_name?: string | null; phone10?: string | null; state?: string | null;
  campaign?: string | null; sold_at?: string | null; date_of_birth?: string | null; lead_type?: string | null;
};

/** "DANIEL" and "daniel" read as "Daniel"; names already mixed case ("McDonald") stay as typed. */
export function nameCase(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!s || (s !== s.toUpperCase() && s !== s.toLowerCase())) return s;
  return s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, sep: string, c: string) => sep + c.toUpperCase());
}

/** The deal form's lead type for a dialer line or lead file. Only the plain matches; General and Beneficiary leave it to the agent. */
export function dealLeadSource(campaign: string | null | undefined, leadFile?: string | null): string {
  const type = campaign ? parseCampaign(campaign).type : null;
  if (type === "VET") return "Veteran";
  if (type === "FEX") return "FEX";
  if (type === "MTG") return "Mortgage";
  if (type) return "";
  const file = (leadFile ?? "").toLowerCase();
  if (/vet/.test(file)) return "Veteran";
  if (/mortgage/.test(file)) return "Mortgage";
  if (/fex|final/.test(file)) return "FEX";
  return "";
}

const tenDigits = (raw: string | null | undefined) => (raw ?? "").replace(/\D/g, "").slice(-10);
const phoneForForm = (ten: string) => (ten.length === 10 ? formatPhoneDisplay(ten) : "");

/** The person on the line as the deal form wants them. What the dialer sent wins; the lead file fills the gaps. */
export function soldLeadFromCall(lead: DialerLead | null, card: LeadCard | null, now: number = Date.now()): SoldLead | null {
  if (!lead) return null;
  const ten = tenDigits(lead.phone_number) || tenDigits(lead.vendor_lead_code) || tenDigits(card?.phone10);
  const key = ten.length === 10 ? ten : lead.lead_id ? `lead:${lead.lead_id}` : "";
  if (!key) return null;
  return {
    key,
    firstName: nameCase(lead.first_name),
    lastName: nameCase(lead.last_name),
    phone: phoneForForm(ten),
    dob: birthDateIso(lead.date_of_birth) ?? birthDateIso(card?.lead?.date_of_birth) ?? "",
    leadSource: dealLeadSource(lead.campaign, card?.lead?.lead_type),
    state: ((lead.state ?? "").trim() || (card?.lead?.state ?? "").trim()).toUpperCase(),
    callLogId: null,
    soldAt: now,
  };
}

/** A Sold the server still holds without a deal (another session, another device, or before this screen existed). */
export function soldLeadFromServer(row: UnpostedSale): SoldLead | null {
  const ten = tenDigits(row.phone10);
  const key = ten.length === 10 ? ten : row.id ? `call:${row.id}` : "";
  if (!key) return null;
  const at = Date.parse(row.sold_at ?? "");
  return {
    key,
    firstName: nameCase(row.first_name),
    lastName: nameCase(row.last_name),
    phone: phoneForForm(ten),
    dob: birthDateIso(row.date_of_birth) ?? "",
    leadSource: dealLeadSource(row.campaign, row.lead_type),
    state: (row.state ?? "").trim().toUpperCase(),
    callLogId: row.id ?? null,
    soldAt: Number.isNaN(at) ? 0 : at,
  };
}

/**
 * Every Sold still waiting for its deal, newest first, one per person. The one just tapped (local) keeps what the
 * call screen knew (birth date from the dialer) and takes the server's row id so "Not a sale" works on it.
 */
export function soldLeadsToPost(local: SoldLead[], server: UnpostedSale[] | null | undefined): SoldLead[] {
  const byKey = new Map<string, SoldLead>();
  for (const row of server ?? []) {
    const s = soldLeadFromServer(row);
    if (s && !byKey.has(s.key)) byKey.set(s.key, s);
  }
  for (const l of local) {
    const known = byKey.get(l.key);
    byKey.set(l.key, {
      ...l,
      dob: l.dob || known?.dob || "",
      leadSource: l.leadSource || known?.leadSource || "",
      callLogId: l.callLogId ?? known?.callLogId ?? null,
    });
  }
  return [...byKey.values()].sort((a, b) => b.soldAt - a.soldAt);
}

/** Under this many seconds on the phone a Sold is almost surely a slip (Zach's 9-second Sold, 12-10): ask first. */
export const SOLD_CHECK_SECONDS = 30;

/** Ask "did they really buy?" before saving Sold on a call this short. Unknown length: no question. */
export function soldNeedsCheck(talkSec: number | null | undefined): boolean {
  return typeof talkSec === "number" && Number.isFinite(talkSec) && talkSec >= 0 && talkSec < SOLD_CHECK_SECONDS;
}
