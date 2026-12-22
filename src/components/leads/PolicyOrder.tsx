export type Order = "" | "premium" | "new" | "old";
type Value = number | string | null | undefined;
function value(raw: Value, premium: boolean) {
  if (raw == null || !String(raw).trim()) return NaN;
  if (!premium) return Date.parse(String(raw));
  const s = String(raw).trim();
  return /^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s) ? Number(s.replace(/[$,\s]/g, "")) : NaN;
}
export function comparePolicies(order: Order, a: Value, b: Value) {
  if (!order) return 0;
  const x = value(a, order === "premium"), y = value(b, order === "premium");
  if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
  if (!Number.isFinite(y)) return -1;
  return order === "old" ? x - y : y - x;
}
export function PolicyOrder({ order, change, initial = "Priority order" }: {
  order: Order; change: (order: Order) => void; initial?: string;
}) {
  return <label className="grid gap-1 text-sm">Sort policies
    <select className="min-h-11 rounded-md border bg-background px-2" value={order} onChange={e => change(e.target.value as Order)}>
      <option value="">{initial}</option>
      <option value="premium">Biggest monthly premium</option>
      <option value="new">Newest policies</option>
      <option value="old">Oldest policies</option>
    </select>
  </label>;
}
