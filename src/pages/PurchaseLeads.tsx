import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Users,
  Edit2,
  Check,
  X,
  AlertTriangle,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { FreeLeadsStatusCard } from "@/components/dashboard/FreeLeadsStatusCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useSoundEffects } from "@/hooks/useSoundEffects";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Link } from "react-router-dom";

type InventorySource = "readymode" | "manual" | "unavailable";

function parseInventoryCount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(String(value).replace(/,/g, ""));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export default function PurchaseLeads() {
  const { user, isAdmin } = useAuth();
  const { playSound } = useSoundEffects();
  const [readyModeCount, setReadyModeCount] = useState<number | null>(null);
  const [manualLeadCount, setManualLeadCount] = useState<number | null>(null);
  const [inventorySource, setInventorySource] = useState<InventorySource>("unavailable");
  const [inventoryUpdatedAt, setInventoryUpdatedAt] = useState<string | null>(null);
  const [inventoryLoading, setInventoryLoading] = useState(true);
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState("");

  // FreeLeadsStatusCard keys on agents.id (get_agent_free_leads_status(p_agent_id)), NOT auth.uid().
  const myAgent = useQuery({
    queryKey: ["purchase-leads-my-agent", user?.id],
    enabled: Boolean(user?.id),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("agents")
        .select("id")
        .eq("user_id", user!.id)
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data?.id ?? null;
    },
  });
  const myAgentId = myAgent.data ?? null;

  useEffect(() => {
    fetchLeadInventory();
  }, []);

  const fetchLeadInventory = async () => {
    setInventoryLoading(true);
    const { data: settings } = await supabase
      .from("system_settings" as any)
      .select("key, value, updated_at")
      .in("key", ["readymode_available_leads", "readymode_inventory_count", "readymode_inventory_updated_at"]);
    const settingRows = (settings as any[]) ?? [];
    const byKey = new Map(settingRows.map((row) => [row.key, row]));
    const readyCount = parseInventoryCount(byKey.get("readymode_available_leads")?.value ?? byKey.get("readymode_inventory_count")?.value);

    const { data: manual } = await supabase
      .from("lead_counter")
      .select("count, updated_at")
      .limit(1)
      .maybeSingle();

    const manualCount = parseInventoryCount(manual?.count);
    const readyUpdatedAt = byKey.get("readymode_inventory_updated_at")?.value ?? byKey.get("readymode_available_leads")?.updated_at ?? null;

    setReadyModeCount(readyCount);
    setManualLeadCount(manualCount);
    setInventoryUpdatedAt(readyUpdatedAt || manual?.updated_at || null);
    setInventorySource(readyCount !== null ? "readymode" : manualCount !== null ? "manual" : "unavailable");
    setEditValue(manualCount !== null ? String(manualCount) : "");
    setInventoryLoading(false);
  };

  const handleSaveCount = async () => {
    if (!isAdmin) {
      toast.error("Only admins can edit the lead count.");
      return;
    }

    const newCount = parseInt(editValue, 10);
    if (isNaN(newCount) || newCount < 0) {
      toast.error("Please enter a valid number");
      return;
    }

    const { error } = await supabase
      .from("lead_counter")
      .update({ count: newCount, updated_at: new Date().toISOString() })
      .neq("id", "00000000-0000-0000-0000-000000000000");

    if (error) {
      toast.error("Failed to update lead count");
      playSound("error");
    } else {
      setManualLeadCount(newCount);
      setInventorySource(readyModeCount !== null ? "readymode" : "manual");
      setInventoryUpdatedAt(new Date().toISOString());
      setIsEditing(false);
      toast.success("Manual lead counter updated");
      playSound("success");
    }
  };

  const inventoryDisplay = inventoryLoading
    ? "Loading"
    : readyModeCount !== null
      ? `${readyModeCount.toLocaleString()}`
      : manualLeadCount !== null
        ? `${manualLeadCount.toLocaleString()}+`
        : "Unavailable";

  const inventoryStatusCopy = inventorySource === "readymode"
    ? `Dialer inventory${inventoryUpdatedAt ? ` · updated ${new Date(inventoryUpdatedAt).toLocaleString()}` : ""}`
    : inventorySource === "manual"
      ? `Entered by the team${inventoryUpdatedAt ? ` · updated ${new Date(inventoryUpdatedAt).toLocaleString()}` : ""}. Not a live count.`
      : "The lead count is unavailable right now.";

  return (
    <div className="min-h-screen p-4 md:p-8">
      <div className="max-w-5xl mx-auto space-y-8">
        <header className="space-y-4">
          <h1 className="text-3xl font-bold tracking-tight md:text-4xl">Lead access</h1>
          <p className="max-w-xl text-muted-foreground">
            Check your assignments and free lead eligibility. Request a pack and track availability in Support Desk.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button asChild><Link to="/dashboard/my-leads">Open My Leads</Link></Button>
            <Button asChild variant="outline"><Link to="/dashboard/help?tab=desk&topic=lead-packs">Request a lead pack</Link></Button>
          </div>
        </header>

        {/* Sam, 2026-12-18: lead inventory is an owner number. Agents never see how many
            leads are in the pool; the figure only demotivates or misleads. Admins keep the
            card to maintain the manual counter. */}
        {isAdmin && (
          <Card className="p-6 bg-white dark:bg-card border-primary/20">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-3 rounded-md bg-primary/20">
                  <Users className="h-6 w-6 text-primary" />
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">Available leads</p>
                  {isEditing ? (
                    <div className="flex items-center gap-2 mt-1">
                      <Input
                        type="number"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="w-24 h-8 text-lg font-bold"
                      />
                      <Button size="icon"
                      aria-label="Save quantity" variant="ghost" className="h-8 w-8" onClick={handleSaveCount}>
                        <Check className="h-4 w-4 text-green-500" />
                      </Button>
                      <Button size="icon"
                      aria-label="Cancel edit" variant="ghost" className="h-8 w-8" onClick={() => setIsEditing(false)}>
                        <X className="h-4 w-4 text-red-500" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="text-3xl font-bold text-primary">
                        {inventoryDisplay}
                      </span>
                      {isAdmin && inventorySource !== "readymode" && (
                        <Button
                          size="icon"
                          aria-label="Edit quantity"
                          variant="ghost"
                          className="h-6 w-6 text-muted-foreground hover:text-primary"
                          onClick={() => {
                            setEditValue(String(manualLeadCount ?? ""));
                            setIsEditing(true);
                          }}
                        >
                          <Edit2 className="h-3 w-3" />
                        </Button>
                      )}
                    </div>
                  )}
                  <p className={cn(
                    "mt-1 flex items-center gap-1 text-xs",
                    inventorySource === "readymode" ? "text-emerald-500" : inventorySource === "manual" ? "text-amber-500" : "text-destructive"
                  )}>
                    {inventorySource !== "readymode" && <AlertTriangle className="h-3 w-3" />}
                    {inventoryStatusCopy}
                  </p>
                </div>
              </div>
              <div className={cn(
                "w-2 h-2 rounded-full",
                inventorySource === "readymode" ? "bg-green-500 animate-pulse" : inventorySource === "manual" ? "bg-amber-500" : "bg-red-500"
              )} />
            </div>
          </Card>
        )}

        {user && myAgentId && <FreeLeadsStatusCard agentId={myAgentId} />}

        {/* Support Footer */}
        <div className="text-center py-8 border-t border-border/50">
          <p className="text-sm text-muted-foreground">
            Questions about lead packages?{" "}
            <Link to="/dashboard/help" className="text-primary font-medium underline-offset-4 hover:underline">
              Open the Help Center
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
