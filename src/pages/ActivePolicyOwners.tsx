import { useState } from "react";
import { Link } from "react-router-dom";
import { PolicyList } from "@/components/leads/ChubbInventory";
import { useAuth } from "@/hooks/useAuth";
import { usePageTitle } from "@/hooks/usePageTitle";

export default function ActivePolicyOwners() {
  usePageTitle("Active Policy Owners · Galaxy");
  const { user } = useAuth();
  const [carrier, setCarrier] = useState("");
  if (!user) return null;
  return <main className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6">
    <div><Link className="text-sm text-muted-foreground underline" to="/dashboard/lead-manager?view=inventory">Lead Manager</Link>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight">Active Policy Owners</h1>
      <p className="mt-1 text-sm text-muted-foreground">One record per policy reported in force. Confirm the owner if the carrier identifies only the insured.</p></div>
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap gap-2 border-b p-3" aria-label="Filter by carrier">
        {["", "Chubb", "Ethos"].map(c=><button key={c} aria-pressed={carrier===c} onClick={()=>setCarrier(c)}
          className={`rounded-md px-3 py-2 text-sm font-medium ${carrier===c ? "bg-primary text-primary-foreground" : "border"}`}>{c||"All carriers"}</button>)}
      </div>
      <PolicyList key={carrier} userId={user.id} carrier={carrier || undefined} activeOnly />
    </section>
  </main>;
}
