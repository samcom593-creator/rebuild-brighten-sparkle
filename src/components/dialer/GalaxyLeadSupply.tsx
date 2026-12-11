import { useQuery } from "@tanstack/react-query";
import { campaignLabel, LEAD_TYPES, parseCampaign, STATE_CODES } from "@/lib/galaxyDialer";
import type { DialLine } from "@/lib/galaxyDialPulse";

export type LeadQuote = { state: string; price: number; minimum: number; quantity: number | null; supplier: string; label: string; url: string };
type Catalog = { quotes: LeadQuote[]; complete: boolean; checkedAt: string };
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2, minimumFractionDigits: 0 });

export function lowestByState(quotes: LeadQuote[], states: string[]) {
  const sorted = quotes.filter(q => states.includes(q.state)).sort((a, b) =>
    a.price - b.price || a.minimum - b.minimum || a.state.localeCompare(b.state));
  const seen = new Set<string>();
  return sorted.filter(q => { if (seen.has(q.state)) return false; seen.add(q.state); return true; });
}

export function GalaxyLeadSupply({ lines, campaign, assignments }: { lines: DialLine[]; campaign: string; assignments: string[] }) {
  const sharedType = /^GXUS(VET|FEX|GEN|BEN|MTG)$/.exec(campaign)?.[1];
  const type = sharedType ?? parseCampaign(campaign).type;
  const own = lines.filter(l => l.on && assignments.includes(l.id) && type && (sharedType ? l.id === campaign : parseCampaign(l.id).type === type));
  const ready = own.reduce((total, l) => total + l.ready, 0);
  const pace = own.reduce((total, l) => total + l.dialed10 * 6, 0);
  const low = own.length > 0 && ready < Math.max(120, pace);
  const prices = useQuery<Catalog>({
    queryKey: ["dialer-supplier-prices", type], enabled: low, staleTime: 5 * 60_000, refetchInterval: low ? 5 * 60_000 : false, retry: 1,
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/dialer-lead-prices?type=" + type, { signal });
      if (!response.ok) throw new Error("Supplier unavailable");
      return response.json();
    },
  });
  if (!low || !type) return null;
  const states = sharedType ? STATE_CODES.filter(s => s !== "US") : assignments.flatMap(id => {
    const c = parseCampaign(id);
    return c.type === type && c.state ? [c.state] : [];
  });
  const options = lowestByState(prices.data?.quotes ?? [], states);
  const best = options[0];
  const tied = options.filter(q => q.price === best?.price);
  return (
    <aside aria-label="Low lead inventory" className="shrink-0 rounded-lg border border-amber-400/40 bg-amber-950/40 px-3 py-2 text-sm text-white">
      <strong>Low lead inventory</strong> · {ready.toLocaleString()} callable {LEAD_TYPES[type].toLowerCase()} leads {sharedType ? "on the shared line." : "across your assigned states."}
      {best ? <details className="mt-1">
        <summary className="cursor-pointer">Lowest listed price · {tied.slice(0, 3).map(q => q.state).join(", ")}{tied.length > 3 && ` + ${tied.length - 3} tied`} · {money.format(best.price)} per lead{best.quantity === null && " · confirm stock"}</summary>
        <ul className="my-2 max-h-36 space-y-1 overflow-y-auto">{options.map(q =>
          <li key={q.state}><strong>{campaignLabel("GX" + q.state)}</strong> · {q.label} · {money.format(q.price)} each · minimum {q.minimum} ({money.format(q.minimum * q.price)}) · {q.quantity === null ? "check state stock at supplier" : q.quantity.toLocaleString() + " listed"}. <a className="underline" href={q.url} target="_blank" rel="noopener noreferrer">{q.supplier}</a></li>)}</ul>
        <small>Supplier listings checked {new Date(prices.data!.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.{!prices.data?.complete && " Some products are unavailable."}</small>
      </details> : <p className="mt-1">{prices.isLoading ? "Checking supplier prices…" : prices.isError ? "Supplier prices are temporarily unavailable." : "No verified price for this lead type in your assigned states."}</p>}
    </aside>
  );
}
