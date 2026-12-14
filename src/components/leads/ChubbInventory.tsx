import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { supabase } from "@/integrations/supabase/client";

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
  const query = useQuery({
    queryKey: ["chubb-import-inventory", userId, page, "contacts"],
    queryFn: async () => {
      const { data, count, error } = await supabase
        .from("client_leads")
        .select("id,first_name,last_name,phone_digits,email,city,state", {
          count: "exact",
        })
        .eq("lead_type", "CHUBB leads")
        .order("last_name")
        .order("id")
        .range(page * pageSize, (page + 1) * pageSize - 1);
      if (error) throw error;
      return { rows: data, count: count ?? 0 };
    },
  });
  if (query.isError)
    return (
      <Button variant="outline" onClick={() => void query.refetch()}>
        Retry contact list
      </Button>
    );
  if (!query.data)
    return (
      <p className="p-4" role="status">
        Loading imported contacts…
      </p>
    );
  return (
    <>
      <p className="px-4 py-3 text-sm text-muted-foreground">
        {query.data.count.toLocaleString()} imported contacts
      </p>
      <ul className="divide-y">
        {query.data.rows.map((row) => (
          <li
            key={row.id}
            className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-3"
          >
            <div>
              <strong>
                {[row.first_name, row.last_name].filter(Boolean).join(" ") ||
                  "Name unavailable"}
              </strong>
              <p className="text-muted-foreground">
                {[row.city, row.state].filter(Boolean).join(", ")}
              </p>
            </div>
            <span>{row.phone_digits || "Phone unavailable"}</span>
            <span className="break-words">
              {row.email || "Email unavailable"}
            </span>
          </li>
        ))}
      </ul>
      <Pages page={page} count={query.data.count} change={setPage} />
    </>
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
