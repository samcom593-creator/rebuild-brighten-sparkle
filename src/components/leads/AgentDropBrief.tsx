// AgentDropBrief: what Lead Manager remembers about the agent you just picked (2026-12-08).
//
// Sam: "make me have to do less typing, make it easier to remember ... different agents and their states, and
// their preferred states." The moment an agent is picked their usual states are already selected; this panel
// shows every state they take as a chip (tap to add it to this pack or leave it out), the packs last dropped to
// them (one tap sends the same again) and how many leads they are still holding. Nothing here is typed.
//
// "Can write" is the licence file plus the states of clients the agent wrote in the last year (Sam, 2026-12-29:
// licensed sellers only get states they can write). It does not stop a drop; a state outside it shows dashed, and
// a licensed agent's learned usual states keep only these. The list of states an agent takes is the owner's to edit.
import { useState } from "react";
import { Check, Pencil, Plus, RotateCcw, Star, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatTimeAgo } from "@/lib/dateUtils";
import { describeDrop, sameStates, shortCount, type AgentDropMemory, type DropRecipe, type PoolKey } from "@/lib/leadDropMemory";
import { STATE_CODES, stateLabel } from "@/lib/leadStates";
import { cn } from "@/lib/utils";

/** "5m ago", "yesterday", "on Dec 3": reads right after "Last sent". */
function sentWhen(at: string): string {
  const when = formatTimeAgo(at);
  if (when === "Yesterday") return "yesterday";
  return /ago$|^just now$/.test(when) ? when : `on ${when}`;
}

const ALL_STATES = [...STATE_CODES].sort((a, b) => stateLabel(a).localeCompare(stateLabel(b)));

function StatePicker({ label, picked, onToggle, counts, disabled }: {
  label: string; picked: ReadonlySet<string>; onToggle: (code: string) => void; counts: ReadonlyMap<string, number>; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" className="h-11 rounded-full border-dashed" disabled={disabled} aria-label={label}>
          <Plus className="mr-1 h-4 w-4" /> State
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput aria-label="Search states" placeholder="Search states…" />
          <CommandList className="max-h-72">
            <CommandEmpty>No state matches.</CommandEmpty>
            {ALL_STATES.map((code) => (
              <CommandItem key={code} value={`${stateLabel(code)} ${code}`} onSelect={() => onToggle(code)} className="gap-2 py-2.5">
                <Check className={cn("h-4 w-4 shrink-0", picked.has(code) ? "text-primary opacity-100" : "opacity-0")} />
                <span className="flex-1 truncate">{stateLabel(code)}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{code}{counts.has(code) ? ` · ${shortCount(counts.get(code)!)}` : ""}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export function AgentDropBrief({
  agentName, memory, loading, failed, onRetry, selected, onSelect, stateCounts, poolLabels, onRecipe, onSave, saving, disabled,
}: {
  agentName: string;
  memory: AgentDropMemory | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  /** The states in the State filter right now. */
  selected: ReadonlySet<string>;
  onSelect: (next: Set<string>) => void;
  /** Leads the pool on screen holds per state, when known. */
  stateCounts: ReadonlyMap<string, number>;
  poolLabels: Record<PoolKey, string>;
  onRecipe: (recipe: DropRecipe) => void;
  onSave: (states: string[], usual: string[]) => void;
  saving: boolean;
  disabled?: boolean;
}) {
  // While the list is being edited this holds the working copy; null the rest of the time.
  const [draft, setDraft] = useState<string[] | null>(null);
  const first = agentName.trim().split(/\s+/)[0] || "This agent";

  if (!memory) {
    return (
      <div className="rounded-xl border border-border/60 bg-muted/20 p-3 text-sm" data-testid="agent-drop-brief">
        {failed ? (
          <div className="flex flex-wrap items-center gap-2" role="alert">
            <span>Couldn’t load what {first} usually gets. You can still pick states below.</span>
            <Button type="button" size="sm" variant="outline" className="h-9" onClick={onRetry}><RotateCcw className="mr-1 h-3.5 w-3.5" /> Try again</Button>
          </div>
        ) : loading ? (
          <span className="text-muted-foreground" role="status">Loading what {first} usually gets…</span>
        ) : (
          <span className="text-muted-foreground">Nothing is remembered for {first} yet. The states you drop today are filled in next time.</span>
        )}
      </div>
    );
  }

  const editing = draft !== null;
  const toggle = (code: string) => {
    const next = new Set(selected);
    if (next.has(code)) next.delete(code); else next.add(code);
    onSelect(next);
  };
  // Their list, then anything picked for this pack that is not on it yet, so a selected state is never hidden.
  const chips = editing ? draft : [...memory.states, ...[...selected].filter((code) => !memory.states.includes(code))];
  const picked = chips.filter((code) => selected.has(code));
  const canSaveUsual = !editing && !sameStates(picked, memory.usual);
  const offLicence = memory.licensed.length > 0 && chips.some((code) => !memory.licensed.includes(code));

  return (
    <div className="space-y-3 rounded-xl border border-border/60 bg-muted/20 p-3" data-testid="agent-drop-brief">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-sm">
          <span className="font-medium">{first}’s states</span>{" "}
          <span className="text-muted-foreground">{editing ? "Tap a state to take it off the list." : "Tap to add a state to this pack or leave it out."}</span>
        </p>
        {memory.live_leads > 0 && (
          <p className="text-sm text-muted-foreground" data-testid="agent-holding">
            Holding <span className="font-medium tabular-nums text-foreground">{memory.unworked.toLocaleString()}</span> not called yet of {memory.live_leads.toLocaleString()}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`${first}’s states`}>
        {!editing && (
          <Button type="button" size="sm" variant={selected.size === 0 ? "default" : "outline"} aria-pressed={selected.size === 0}
            className="h-11 rounded-full" disabled={disabled} onClick={() => onSelect(new Set())}>
            All states
          </Button>
        )}
        {chips.map((code) => {
          const on = selected.has(code);
          const usual = memory.usual.includes(code);
          const leads = stateCounts.get(code);
          const notOnLicence = memory.licensed.length > 0 && !memory.licensed.includes(code);
          return editing ? (
            <Button key={code} type="button" size="sm" variant="outline" className="h-11 rounded-full" disabled={saving}
              aria-label={`Take ${stateLabel(code)} off ${first}’s list`}
              onClick={() => setDraft(draft.filter((item) => item !== code))}>
              {code} <X className="ml-1 h-3.5 w-3.5" />
            </Button>
          ) : (
            <Button key={code} type="button" size="sm" variant={on ? "default" : "outline"} aria-pressed={on} disabled={disabled}
              title={`${stateLabel(code)}${usual ? ", a usual state" : ""}${notOnLicence ? ", not a state they can write" : ""}`}
              className={cn("h-11 rounded-full", notOnLicence && !on && "border-dashed")}
              onClick={() => toggle(code)}>
              {usual && <Star className="mr-1 h-3 w-3 fill-current" aria-hidden="true" />}
              {code}
              {leads !== undefined && <span className="ml-1.5 text-xs tabular-nums opacity-70">{shortCount(leads)}</span>}
            </Button>
          );
        })}
        {chips.length === 0 && editing && <span className="text-sm text-muted-foreground">No states on the list.</span>}
        <StatePicker
          label={editing ? `Add a state to ${first}’s list` : `Add a state for ${first}`}
          picked={editing ? new Set(draft) : selected}
          onToggle={editing ? (code) => setDraft(draft.includes(code) ? draft.filter((item) => item !== code) : [...draft, code]) : toggle}
          counts={stateCounts} disabled={disabled || saving} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            <Button type="button" size="sm" className="h-9" disabled={saving}
              onClick={() => { onSave(draft, memory.usual.filter((code) => draft.includes(code))); setDraft(null); }}>
              Save list
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-9" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
          </>
        ) : (
          <>
            {canSaveUsual && (
              <Button type="button" size="sm" variant="outline" className="h-9" disabled={saving || disabled}
                onClick={() => onSave([...memory.states, ...picked.filter((code) => !memory.states.includes(code))], picked)}>
                <Star className="mr-1 h-3.5 w-3.5" /> {picked.length ? `Make these ${first}’s usual states` : `Make all states ${first}’s usual`}
              </Button>
            )}
            {memory.states.length > 0 && (
              <Button type="button" size="sm" variant="ghost" className="h-9 text-muted-foreground" disabled={saving || disabled} onClick={() => setDraft([...memory.states])}>
                <Pencil className="mr-1 h-3.5 w-3.5" /> Edit list
              </Button>
            )}
          </>
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        <Star className="mr-0.5 inline h-3 w-3 fill-current align-[-1px]" aria-hidden="true" /> Usual states are picked for you.{" "}
        {memory.saved ? "This list is saved." : "This list is learned from your past drops until you save one."}{" "}
        Can write: {memory.licensed.length ? memory.licensed.join(", ") : "none on record"}.
        {offLicence && " A dashed state is not on their license or written business."}
      </p>

      {!editing && memory.recipes.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Send the same again</p>
          <div className="flex flex-wrap gap-2">
            {memory.recipes.map((recipe) => {
              const line = describeDrop(recipe.pool, poolLabels[recipe.pool], recipe.filters);
              return (
                <Button key={`${recipe.at}-${line}`} type="button" variant="outline" disabled={disabled}
                  className="h-auto min-h-11 max-w-full justify-start whitespace-normal px-3 py-2 text-left"
                  aria-label={`Send the same again: ${line}, ${recipe.limit.toLocaleString()} leads`}
                  onClick={() => onRecipe(recipe)}>
                  <span>
                    <span className="block text-sm font-medium">{line} · {recipe.limit.toLocaleString()}</span>
                    <span className="block text-xs font-normal text-muted-foreground">Last sent {sentWhen(recipe.at)}</span>
                  </span>
                </Button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
