const FIXTURE_URL = "https://galaxy-preview.invalid";
const FIXTURE_KEY = "galaxy-preview-anonymous-no-network";
const LIVE_PROJECTS = new Set(["xrzweoneiieddzxogewk", "msydzhzolwourcdmqxvn"]);

type HostedPreview = { mode: "fixture" | "staging"; url: string; key: string };

function isPublishableKey(key: string, project: string) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  const payload = key.match(/^[\w-]+\.([\w-]+)\.[\w-]+$/)?.[1];
  if (!payload) return false;

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return claims?.iss === "supabase" && claims.role === "anon" && claims.ref === project;
  } catch {
    return false;
  }
}

export function hostedPreview(env: NodeJS.ProcessEnv): HostedPreview | null {
  if (env.VERCEL_ENV !== "preview") return null;
  const url = env.GALAXY_PREVIEW_SUPABASE_URL?.trim().replace(/\/$/, "") ?? "";
  const key = env.GALAXY_PREVIEW_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  const project = url.match(/^https:\/\/([a-z0-9]{20})\.supabase\.co$/)?.[1];

  if (project && !LIVE_PROJECTS.has(project) && isPublishableKey(key, project)) {
    return { mode: "staging", url, key };
  }
  return { mode: "fixture", url: FIXTURE_URL, key: FIXTURE_KEY };
}

export function isolatedPreviewHtml(html: string, preview: HostedPreview) {
  const backend = preview.mode === "staging" ? ` ${preview.url}` : "";
  const realtime = backend.replace("https:", "wss:");
  const policy = [
    "default-src 'self'",
    `connect-src 'self'${backend}${realtime}`,
    `img-src 'self' data: blob:${backend}`,
    `media-src 'self' blob:${backend}`,
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline'",
    "frame-src 'self'",
    "worker-src 'self' blob:",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
  const label = preview.mode === "staging"
    ? "Staging preview"
    : "Isolated preview · live sign-in unavailable";

  return html
    .replace(/<link\b[^>]+rel="(?:preconnect|dns-prefetch)"[^>]+>/gi, "")
    .replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}">\n    <meta name="robots" content="noindex, nofollow">`)
    .replace("</body>", `<aside aria-label="Deployment environment" style="pointer-events:none;position:fixed;z-index:2147483647;right:.5rem;bottom:.5rem;padding:.3rem .55rem;border-radius:.4rem;background:#23151a;color:#fff;font:600 12px system-ui">${label}</aside></body>`);
}
