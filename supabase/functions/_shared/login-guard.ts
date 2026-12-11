// Sign-in code helpers (login-guard). Pure functions so they are unit-tested without the network.

export function newSixDigitCode(random: (buf: Uint32Array) => Uint32Array = (b) => crypto.getRandomValues(b)): string {
  // Rejection sampling keeps every code equally likely.
  const buf = new Uint32Array(1);
  const limit = Math.floor(0xffffffff / 1_000_000) * 1_000_000;
  for (;;) {
    const n = random(buf)[0];
    if (n < limit) return String(n % 1_000_000).padStart(6, "0");
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The stored hash binds a code to one person and one sign-in session. */
export function codeHash(userId: string, sessionId: string, code: string): Promise<string> {
  return sha256Hex(`${userId}:${sessionId}:${code.trim()}`);
}

/** Device ids are random per browser; store only a per-person hash. */
export function deviceHash(userId: string, deviceId: string): Promise<string> {
  return sha256Hex(`device:${userId}:${deviceId}`);
}

export function normalizeCode(raw: unknown): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length === 6 ? digits : null;
}

export function validDeviceId(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  return /^[A-Za-z0-9-]{16,64}$/.test(s) ? s : null;
}

export function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  if (!domain) return "your email";
  const shown = name.length <= 2 ? name.slice(0, 1) : name.slice(0, 2);
  return `${shown}${"•".repeat(Math.max(1, Math.min(6, name.length - shown.length)))}@${domain}`;
}

export function clientIp(headers: Headers): string {
  return headers.get("cf-connecting-ip")?.trim()
    || headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || headers.get("x-real-ip")?.trim()
    || "unknown";
}

/** Coarse network when no geolocation answers: IPv4 /16, IPv6 /32. */
export function networkKey(ip: string): string {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return `net:${ip.split(".").slice(0, 2).join(".")}`;
  if (ip.includes(":")) return `net:${ip.split(":").slice(0, 2).join(":").toLowerCase()}`;
  return "net:unknown";
}

export interface Located { key: string; label: string }

/** Region-level location (country + state). A trip to another state asks for a code; a new IP in the same state does not. */
export function locationFrom(country?: string | null, region?: string | null, city?: string | null): Located | null {
  const cc = (country ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return null;
  const rc = (region ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  const label = [city?.trim(), rc || null, cc === "US" ? null : cc].filter(Boolean).join(", ") || cc;
  return { key: rc ? `${cc}-${rc}` : cc, label };
}

export function signInCodeEmail(code: string, where: string, device: string): { subject: string; html: string; text: string } {
  const subject = `${code} is your Galaxy sign-in code`;
  const text = [
    `Your Galaxy sign-in code is ${code}. It expires in 10 minutes.`,
    "",
    `Sign-in from: ${where}`,
    `Device: ${device}`,
    "",
    "If this wasn't you, don't share the code. Change your password and tell Sam right away.",
  ].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#111">
<p>Your Galaxy sign-in code is</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0">${code}</p>
<p>It expires in 10 minutes.</p>
<p style="color:#555">Sign-in from: ${escapeHtml(where)}<br>Device: ${escapeHtml(device)}</p>
<p>If this wasn't you, don't share the code. Change your password and tell Sam right away.</p>
</div>`;
  return { subject, html, text };
}

export function describeDevice(userAgent: string): string {
  const ua = userAgent || "";
  const os = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac"
    : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Unknown device";
  const browser = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) ? "Safari" : "browser";
  return `${browser} on ${os}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

/** session_id claim of an access token already validated by auth.getUser. */
export function sessionIdFromJwt(token: string): string | null {
  try {
    const part = token.split(".")[1];
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
    const sid = typeof json?.session_id === "string" ? json.session_id : null;
    return sid && /^[0-9a-f-]{36}$/i.test(sid) ? sid : null;
  } catch {
    return null;
  }
}
