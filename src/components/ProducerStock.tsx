import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { LeadPagination, LeadSearchField } from "@/components/leads/LeadWorklistControls";
import { ownerRpc } from "@/components/leads/galaxySeats";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";

type Seller = {
  agent_id: string;
  agent_name: string;
  stock: number;
  floor: number;
  stocked: boolean;
  last_deal: string | null;
  window_days: number;
  forced: boolean | null;
  shortage: boolean;
  short_states: string[] | null;
  blocked: boolean;
};

const pageSize = 8;
const number = (n: number) => n.toLocaleString("en-US");
const day = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix", month: "short", day: "numeric", year: "numeric",
});

function status(row: Seller) {
  if (row.forced !== null) return row.forced ? "Stocked by owner" : "Not stocked by owner";
  if (!row.last_deal) return "Not stocked · no posted deal";
  const last = day.format(new Date(row.last_deal + "T12:00:00-07:00"));
  return row.stocked ? "Stocked · deal on " + last : "Not stocked · no deal since " + last;
}

export function ProducerStock() {
  const { user } = useAuth();
  const { isPreviewing } = useRolePreview();
  const owner = isPreviewing ? undefined : user?.id;
  const cache = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(false);
  const board = useQuery({
    queryKey: ["owner-stock-board", owner], enabled: !!owner, retry: false, gcTime: 0,
    refetchInterval: open ? 60_000 : false,
    queryFn: async (): Promise<Seller[] | null> => {
      const { data, error } = await ownerRpc("owner_stock_board");
      if (error && "code" in error && (error.code === "42501" || error.code === "PGRST202")) return null;
      if (error || !Array.isArray(data)) throw new Error("Could not read lead stock.");
      return data as Seller[];
    },
  });
  const change = useMutation({
    mutationFn: async ({ id, enabled }: { id: string; enabled: boolean | null }) => {
      const { data, error } = await ownerRpc("owner_stock_set", { p_agent: id, p_enabled: enabled });
      if (error || data !== true) throw new Error("Could not confirm the setting.");
    },
    onSettled: async () => {
      await Promise.all([board.refetch(), cache.invalidateQueries({ queryKey: ["owner-lead-gap", owner] })]);
    },
  });
  if (!owner || (!board.isError && !board.data?.length)) return null;
  if (board.isError) return <Button variant="outline" className="min-h-11" onClick={() => void board.refetch()}>Retry lead stock</Button>;
  const rows = board.data ?? [];
  const matches = rows.filter((r) => r.agent_name.toLowerCase().includes(search.trim().toLowerCase()));
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  const disabled = change.isPending || board.isFetching;
  return (
    <details className="lm-card space-y-3 rounded-lg border p-3 text-card-foreground"
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="lm-disclosure">Lead stock by seller</summary>
      {open && <>
        <p className="text-sm text-muted-foreground">
          A deal in the last {rows[0]?.window_days} Phoenix days starts refills. Manual settings stay until you restore the deal rule.
          Holds still apply. Unstock keeps all current leads.
        </p>
        <LeadSearchField label="Find a seller" placeholder="Find a seller" value={search}
          onChange={(value) => { setSearch(value); setPage(0); }} />
        {change.isError && <p role="alert">Could not confirm the change. Check the current setting before trying again.</p>}
        {!matches.length && <p role="status">No matching seller.</p>}
        <ul className="divide-y text-sm">
          {matches.slice(current * pageSize, (current + 1) * pageSize).map((row) => {
            const label = row.stocked ? "Unstock" : "Stock";
            return <li key={row.agent_id} className="flex flex-wrap items-center gap-2 py-3">
              <div className="min-w-0 flex-1 basis-56 break-words">
                <strong>{row.agent_name}</strong>
                <p className="tabular-nums">{number(row.stock)} in stock · floor {number(row.floor)}</p>
                <p>{status(row)}</p>
                {row.stocked && row.stock < row.floor && <p>
                  {number(row.floor - row.stock)} short · {row.blocked ? "Check lead access" : row.shortage
                    ? "The pool has no more available leads" + (row.short_states?.length ? " in " + row.short_states.join(", ") : "")
                    : "Refill pending"}
                </p>}
              </div>
              <Button type="button" className="min-h-11" variant="outline" disabled={disabled}
                aria-label={label + " " + row.agent_name}
                onClick={() => change.mutate({ id: row.agent_id, enabled: !row.stocked })}>{label}</Button>
              {row.forced !== null && <Button type="button" className="min-h-11" variant="ghost" disabled={disabled}
                aria-label={"Use deal rule for " + row.agent_name}
                onClick={() => change.mutate({ id: row.agent_id, enabled: null })}>Use deal rule</Button>}
            </li>;
          })}
        </ul>
        <LeadPagination page={current} pageSize={pageSize} total={matches.length} onPageChange={setPage} label="Seller stock" />
      </>}
    </details>
  );
}
