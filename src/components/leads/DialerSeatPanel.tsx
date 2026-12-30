import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Headset } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GALAXY_SEATS_KEY, ownerRpc, useGalaxySeats } from "@/components/leads/galaxySeats";
import { cn } from "@/lib/utils";

// Owner: tap an agent's name in Lead Manager -> their dialer seat, with the switch right there (Sam 2026-12-09).
// This used to ask the Mac for a ReadyMode login. That account closed 2026-12-10, so every press failed.
export function DialerSeatPanel({ userId, className }: { userId: string; className?: string }) {
  const cache = useQueryClient();
  const seats = useGalaxySeats();
  const turnOn = useMutation({
    mutationFn: async () => {
      const { error } = await ownerRpc("galaxy_owner_dialer_seat", { p_user_id: userId, p_on: true });
      if (error) throw new Error(error.message);
    },
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: GALAXY_SEATS_KEY });
      void cache.invalidateQueries({ queryKey: ["access-switchboard"] });
      void cache.invalidateQueries({ queryKey: ["lead-holders"] }); // the seat brings their leads back with it
      void cache.invalidateQueries({ queryKey: ["galaxy-dialer", "floor"] });
    },
  });

  if (!seats.data) return null; // owner only: anyone else is refused and sees nothing
  const seat = seats.data.find((s) => s.user_id === userId);
  const text = !seat ? "No dialer seat yet."
    : seat.on ? `Dialer seat is on${seat.on_call ? ", on a call now" : ""}.`
    : seat.inactive ? "Dialer seat is off for inactivity."
    : "Dialer seat is off.";
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-sm", className)} data-testid="dialer-seat-panel">
      <span className={cn("inline-flex items-center gap-1.5", seat?.on ? "text-green-400" : "text-muted-foreground")}>
        <Headset className="h-3.5 w-3.5" aria-hidden />{text}
      </span>
      {/* Off for inactivity also hid their leads, so that one comes back from the switches page, where Back on undoes both. */}
      {seat && !seat.on && !seat.inactive && seat.can_switch && (
        <Button type="button" size="sm" className="min-h-11" disabled={turnOn.isPending} data-testid="turn-on-dialer-seat" onClick={() => turnOn.mutate()}>
          {turnOn.isPending ? "Turning on…" : "Turn on"}
        </Button>
      )}
      {seat && <Button asChild size="sm" variant="outline" className="min-h-11"><Link to="/dashboard/lead-manager?view=access">Dialer switches</Link></Button>}
      {turnOn.isError && <span role="alert" className="text-red-300">That did not go through. Try again.</span>}
    </div>
  );
}
