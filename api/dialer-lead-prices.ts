// Only reads public, state-specific supplier stock. No checkout or agent data.
const products: Record<string, [string, string][]> = {
  VET: [
    ["veteran-leads-150-plus", "Veterans, 150+ days"],
    ["veteran-leads-aged-90", "Veterans, 90–150 days"],
    ["veteran-leads-45-90-days-old", "Veterans, 45–90 days"],
    ["veteran-leads-otp-verified", "Veterans, verified"],
  ],
  MTG: [
    ["mortgage-protection-leads-150-plus", "Mortgage protection, 150+ days"],
    ["mortgage-protection-90-150", "Mortgage protection, 90–150 days"],
    ["mortgage-protection-leads-45-90-days", "Mortgage protection, 45–90 days"],
    ["mortgage-protection-leads-otp-verified", "Mortgage protection, verified"],
  ],
  GEN: [["starter-leads", "Life insurance, starter"], ["aged-iuls-90-plus", "Indexed universal life, 90+ days"], ["aged-iuls-45-90", "Indexed universal life, 45–90 days"]],
  FEX: [["starter-leads", "Final expense, starter"], ["beneficiary-plus-leads", "Final expense, Beneficiary+"]],
  BEN: [["beneficiary-plus-leads", "Beneficiary+"]],
};

export function readProduct(page: string, slug: string, label: string) {
  const tag = page.match(/<div\s+id="productMeta"[^>]*>/i)?.[0] ?? "";
  const meta = Object.fromEntries(Array.from(tag.matchAll(/data-([\w-]+)="([^"]*)"/g), m => [m[1], m[2]]));
  if (meta["product-id"] !== slug) throw new Error("Supplier product unavailable");
  if (meta.maintenance !== "0" || meta["stock-mode"] !== "1" || meta["min-states"] !== "1" ||
      meta["fixed-pack"] !== "0" || meta.tiers !== "[]") return [];
  const price = Number(meta["base-price"]);
  const minimum = Number(meta["min-qty"]);
  if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(minimum) || minimum < 1) throw new Error("Invalid supplier price");
  const stock = JSON.parse(meta["stock-map"].replace(/&quot;/g, '"'));
  const url = "https://closrleads.com/product.php?id=" + slug;
  return Object.entries(stock).flatMap(([state, quantity]) =>
    /^[A-Z]{2}$/.test(state) && typeof quantity === "number" && Number.isSafeInteger(quantity) && quantity >= minimum
      ? [{ state, price, minimum, quantity, label, url, supplier: "Closrleads" }] : []);
}

const evolve = new Set(["starter-leads", "beneficiary-plus-leads"]);

export function readEvolve(page: string, url: string, label: string) {
  const price = Number(page.match(/class="commerce-price"><strong>\$([\d.]+)<\/strong><span>per lead, before tax/)?.[1]);
  const minimum = Number(page.replace(/<!--.*?-->/gs, "").match(/class="commerce-small">Minimum\s+(\d+)</)?.[1]);
  if (!(price > 0) || !Number.isFinite(price) || !Number.isSafeInteger(minimum) || minimum < 1) throw new Error("Supplier terms unavailable");
  const states = Array.from(page.matchAll(/<button\b([^>]*aria-pressed="false"[^>]*)><span>([A-Z]{2})<\/span><\/button>/g))
    .filter(match => !/\bdisabled\b/.test(match[1])).map(match => match[2]);
  if (!states.length) throw new Error("Supplier states unavailable");
  return [...new Set(states)].map(state => ({ state, price, minimum, quantity: null, label, url, supplier: "Evolve" }));
}

type Response = { setHeader(key: string, value: string): void; status(code: number): Response; json(body: unknown): void };

export default async function handler(req: { method: string; query: Record<string, unknown> }, res: Response) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ error: "Method not allowed" }); }
  const type = req.query.type;
  if (typeof type !== "string" || !Object.prototype.hasOwnProperty.call(products, type)) return res.status(400).json({ error: "Unknown lead type" });
  const results = await Promise.allSettled(products[type].map(async ([slug, label]) => {
    const url = evolve.has(slug) ? "https://getevolveleads.com/lead-catalog/" + slug : "https://closrleads.com/product.php?id=" + slug;
    const result = await fetch(url, { signal: AbortSignal.timeout(5500), headers: { "User-Agent": "Mozilla/5.0 (compatible; Galaxy supplier price check)" } });
    if (!result.ok) throw new Error("Supplier unavailable");
    const page = await result.text();
    return evolve.has(slug) ? readEvolve(page, url, label) : readProduct(page, slug, label);
  }));
  const complete = results.every(r => r.status === "fulfilled");
  const quotes = results.flatMap(r => r.status === "fulfilled" ? r.value : []);
  res.setHeader("Cache-Control", complete ? "public, max-age=60, s-maxage=600" : "no-store");
  if (results.length && results.every(r => r.status === "rejected")) return res.status(503).json({ error: "Supplier unavailable" });
  return res.status(200).json({ quotes, complete, checkedAt: new Date().toISOString() });
}
