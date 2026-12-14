import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { supabase } from "@/integrations/supabase/client";

import { formatPhoneDisplay } from "@/lib/phone";
import { stateLabel } from "@/lib/leadStates";
import { LeadPagination } from "./LeadWorklistControls";

const pageSize = 25;
const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const money = (value: number | null) =>
  value == null ? "—" : currency.format(value);
const scopes = {
  retention: "At risk or lapsed",
  at_risk: "At risk",
  lapsed: "Lapsed",
  all: "All policies",
} as const;
type Scope = keyof typeof scopes;

function Pages({
  page,
  count,
  change,
}: {
  page: number;
  count: number;
  change: (page: number) => void;
}) {
  if (!count) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm">
      <span className="tabular-nums text-muted-foreground">
        {page * pageSize + 1}–{Math.min((page + 1) * pageSize, count)} of{" "}
        {count.toLocaleString()}
      </span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!page}
          onClick={() => change(page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={(page + 1) * pageSize >= count}
          onClick={() => change(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}



function ContactList({ userId }: { userId: string }) {
  const [page, setPage] = useState(0);
  const inventory = useQuery({
    queryKey: ["chubb-import-inventory", userId, page],
    enabled: Boolean(userId),
    queryFn: async () => {
      const start = page * pageSize;
      const { data, count, error } = await supabase.from("client_leads")
        .select("id,first_name,last_name,phone_digits,email,city,state", { count: "exact" })
        .eq("lead_type", "CHUBB leads").order("last_name").order("id")
        .range(start, start + pageSize - 1);
      if (error) throw error;
      return { rows: data, count: count ?? 0 };
    },
  });
  const data = inventory.data;

  return (
    <details open className="group overflow-hidden rounded-xl border border-border bg-card">
      <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span className="font-semibold text-foreground">CHUBB imported contacts</span>
        <span className="flex items-center gap-3 text-sm text-muted-foreground">
          {data ? <span className="tabular-nums">{data.count.toLocaleString()} imported</span> : null}
          <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        </span>
      </summary>
      <div className="space-y-3 border-t border-border p-4">
        {inventory.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Couldn’t load the Chubb records.</p>
            <Button type="button" variant="outline" onClick={() => void inventory.refetch()}>Retry</Button>
          </div>
        ) : !data ? (
          <p role="status" className="text-sm text-muted-foreground">Loading contacts…</p>
        ) : data.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No contacts found on this page.</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border" aria-label="CHUBB imported contacts">
            {data.rows.map((row) => {
              const name = [row.first_name?.trim(), row.last_name?.trim()].filter(Boolean).join(" ") || "Name unavailable";
              const location = [row.city?.trim(), row.state?.trim() ? stateLabel(row.state.trim().toUpperCase()) : null].filter(Boolean).join(", ");
              return (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 px-4 py-3 hover:bg-muted/30">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-foreground">{name}</p>
                    {row.email && <p className="break-all text-sm text-muted-foreground">{row.email}</p>}
                    {location ? <p className="text-sm text-muted-foreground">{location}</p> : null}
                  </div>
                  <span className="whitespace-nowrap text-sm tabular-nums text-foreground">
                    {row.phone_digits ? formatPhoneDisplay(row.phone_digits) : "Phone unavailable"}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {data ? <LeadPagination page={page} pageSize={pageSize} total={data.count} onPageChange={setPage} label="CHUBB imported contacts" /> : null}
      </div>
    </details>
  );
}

function PolicyList({ userId }: { userId: string }) {
  const [scope, setScope] = useState<Scope>("retention");
  const [page, setPage] = useState(0);
  const query = useQuery({
    queryKey: ["chubb-owner-policies", userId, scope, page],
    queryFn: async () => {
      let request = supabase
        .from("carrier_book_policies")
        .select(
          "policy_key,client_name,policy_number,product,agent_name,status_raw,status_bucket,status_changed_on,lost_on,close_reason,last_seen_on,monthly_premium,face_amount",
          { count: "exact" },
        )
        .eq("carrier", "Chubb");
      if (scope === "retention")
        request = request.in("status_bucket", ["at_risk", "lapsed"]);
      else if (scope !== "all") request = request.eq("status_bucket", scope);
      const { data, count, error } = await request
        .order("status_changed_on", { ascending: false, nullsFirst: false })
        .order("last_seen_on", { ascending: false })
        .order("policy_key")
        .range(page * pageSize, (page + 1) * pageSize - 1);
      if (error) throw error;
      return { rows: data, count: count ?? 0 };
    },
  });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <label className="flex items-center gap-2 text-sm">
          Policy status
          <select
            className="rounded-md border bg-background p-2"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as Scope);
              setPage(0);
            }}
          >
            {Object.entries(scopes).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {query.data && (
          <span className="text-sm tabular-nums text-muted-foreground">
            {query.data.count.toLocaleString()} policies
          </span>
        )}
      </div>
      {query.isError ? (
        <Button variant="outline" onClick={() => void query.refetch()}>
          Retry carrier records
        </Button>
      ) : !query.data ? (
        <p className="p-4" role="status">
          Loading carrier records…
        </p>
      ) : !query.data.rows.length ? (
        <p className="p-4 text-sm">No carrier policies match this status.</p>
      ) : (
        <ul className="divide-y border-t">
          {query.data.rows.map((row) => (
            <li key={row.policy_key} className="space-y-3 px-4 py-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <strong>{row.client_name || "Name unavailable"}</strong>
                  <p className="text-sm text-muted-foreground">
                    {row.product || "Product unavailable"}
                    {row.policy_number &&
                      " · ending " + row.policy_number.slice(-4)}
                  </p>
                </div>
                <span className="rounded-full border bg-muted px-3 py-1 text-xs font-medium">
                  {row.status_raw || row.status_bucket.replaceAll("_", " ")}
                </span>
              </div>
              {row.close_reason && (
                <p className="text-sm">
                  <strong>Carrier reason</strong> · {row.close_reason}
                </p>
              )}
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                {[
                  ["Writing agent", row.agent_name],
                  ["Monthly premium", money(row.monthly_premium)],
                  ["Face amount", money(row.face_amount)],
                  ["Status changed", row.status_changed_on],
                  ["Loss recorded", row.lost_on],
                  ["Last seen by carrier feed", row.last_seen_on],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="tabular-nums">{value || "—"}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
      {query.data && (
        <Pages page={page} count={query.data.count} change={setPage} />
      )}
    </>
  );
}

export function ChubbInventory() {
  const { user, isAdmin } = useAuth();
  const { allowed, isChecking, isError } = useSamPrivateAccess();
  const [view, setView] = useState<"contacts" | "policies" | null>(null);
  if (!user || !isAdmin) return null;
  const policies = allowed && view !== "contacts";
  return (
    <section
      className="overflow-hidden rounded-xl border bg-card shadow-sm"
      aria-label="CHUBB leads"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b bg-muted/30 px-4 py-4">
        <div className="flex items-center gap-3">
          <ShieldCheck className="h-6 w-6 text-primary" aria-hidden />
          <h2 className="text-lg font-semibold">CHUBB book of business</h2>
        </div>
        {allowed && (
          <div className="flex gap-1 rounded-lg border bg-background p-1">
            <Button
              size="sm"
              variant={policies ? "secondary" : "ghost"}
              aria-pressed={policies}
              onClick={() => setView("policies")}
            >
              Carrier policies
            </Button>
            <Button
              size="sm"
              variant={!policies ? "secondary" : "ghost"}
              aria-pressed={!policies}
              onClick={() => setView("contacts")}
            >
              Imported contacts
            </Button>
          </div>
        )}
      </div>
      {isError && (
        <p className="px-4 pt-3 text-sm" role="alert">
          Owner access to carrier policies could not be verified.
        </p>
      )}
      {isChecking ? (
        <p className="p-4" role="status">
          Checking access…
        </p>
      ) : policies ? (
        <PolicyList key={user.id} userId={user.id} />
      ) : (
        <ContactList key={user.id} userId={user.id} />
      )}
    </section>
  );
}
