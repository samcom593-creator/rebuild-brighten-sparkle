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
