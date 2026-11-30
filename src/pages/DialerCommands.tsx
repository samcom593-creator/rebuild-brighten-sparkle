import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate } from "react-router-dom";
import { Activity, ArrowUpRight, ListChecks, PhoneCall, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { Input } from "@/components/ui/input";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { looseSupabase } from "@/lib/looseSupabase";
import { US_STATES } from "@/lib/constants";

const commands = {
  create_login: "Create a dialer login",
  assign_states: "Route an agent by state",
  check_activity: "Verify dialing activity",
} as const;

type CommandKind = keyof typeof commands;
type Command = {
  id: string;
  kind: CommandKind;
  login: string;
  agent_name: string | null;
  states: string[];
  campaigns: string[];
  requested_at: string;
  status: "pending" | "verified" | "canceled";
  preview: { numbers: number; overlap: number; inventory_at: string | null } | null;
  evidence: { source: "owner_readback" | "call_log"; native_ids?: string[]; call_id?: string; call_at?: string } | null;
};
type Board = {
  commands: Command[];
  agents: { id: string; name: string; states: string[] }[];
  campaigns: string[];
  seats: { as_of: string; total: number | null; used: number | null } | null;
  signed_in: { login: string; last_call: string | null; reporting_linked: boolean }[];
  last_call: string | null;
  last_import: string | null;
};

const menu = "w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Phoenix", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
const stamp = (value?: string | null) => value ? date.format(new Date(value)) : "Unavailable";
const stateNames = new Map(US_STATES.map(({ value, label }) => [value, label]));

async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await looseSupabase.rpc<T>(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

async function loadCommandBoard(): Promise<Board> {
  const board = await rpc<Board | null>("readymode_command_board");
  if (!board || !Array.isArray(board.agents) || !Array.isArray(board.campaigns)
      || !Array.isArray(board.commands) || !Array.isArray(board.signed_in)) {
    throw new Error("The dialer returned an incomplete command board.");
  }
  return board;
}

function CommandRow({ command, refresh }: { command: Command; refresh: () => Promise<void> }) {
  const [nativeIds, setNativeIds] = useState("");
  const [showEvidence, setShowEvidence] = useState(false);
  const resolve = useMutation({
    mutationFn: (result: "verified" | "canceled") => rpc("readymode_resolve_command", {
      p_id: command.id, p_result: result,
      p_native_ids: result === "verified" ? nativeIds.trim().split(/[\s,]+/).filter(Boolean) : [],
    }),
    onSuccess: refresh,
  });
  const pending = command.status === "pending";
  const activity = command.kind === "check_activity";
  const userCreation = command.kind === "create_login";
  const vendorUrl = userCreation ? "https://iq.readymode.com/users" : "https://iq.readymode.com/playlists";

  return (
    <li className="space-y-3 border-b border-border pb-4 last:border-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">{commands[command.kind]}</p>
          <p className="text-sm text-muted-foreground">
            {command.login}{command.agent_name && ` · ${command.agent_name}`} · {stamp(command.requested_at)}
          </p>
        </div>
        <span className="rounded-md border border-border px-2 py-1 text-xs font-medium">
          {pending ? activity ? "Watching call logs" : "Awaiting Readymode" : command.status === "verified" ? "Verified" : "Canceled"}
        </span>
      </div>
      {command.states.length > 0 && <p className="text-sm">{command.states.join(", ")} · {command.campaigns.join(", ")}</p>}
      {command.preview && <p className="text-sm text-muted-foreground">
        {command.preview.numbers.toLocaleString()} unique numbers in the synced inventory · {command.preview.overlap.toLocaleString()} in multiple selected campaigns · Inventory {stamp(command.preview.inventory_at)}
      </p>}
      {command.evidence?.source === "call_log" && <p className="text-sm text-muted-foreground">
        Call Log {command.evidence.call_id} · {stamp(command.evidence.call_at)}
      </p>}
      {command.evidence?.source === "owner_readback" && <p className="text-sm text-muted-foreground">
        {userCreation ? "Readymode user" : "Readymode playlists"} · {command.evidence.native_ids?.join(", ")}
      </p>}
      {pending && <div className="flex flex-wrap gap-2">
        {!activity && <>
          <Button asChild size="sm" variant="outline">
            <a href={vendorUrl} target="_blank" rel="noopener noreferrer">Open Readymode <ArrowUpRight className="ml-1 size-4" /></a>
          </Button>
          <Button size="sm" variant="outline" type="button" aria-expanded={showEvidence}
            onClick={() => setShowEvidence(!showEvidence)}>Record Readymode result</Button>
        </>}
        <Button type="button" size="sm" variant="ghost" disabled={resolve.isPending}
          onClick={() => resolve.mutate("canceled")}>Cancel command</Button>
      </div>}
      {pending && showEvidence && <form className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => { event.preventDefault(); resolve.mutate("verified"); }}>
        <label className="space-y-1 text-sm">
          <span>{userCreation ? "Verified Readymode user ID" : "Verified playlist IDs"}</span>
          <Input value={nativeIds} onChange={(event) => setNativeIds(event.target.value)}
            required maxLength={850} placeholder={userCreation ? "User ID" : "Separate IDs with commas"} />
        </label>
        <Button type="submit" size="sm" disabled={resolve.isPending || !nativeIds.trim()}>Save readback</Button>
      </form>}
      {resolve.isError && <p role="alert" className="text-sm text-destructive">{resolve.error.message}</p>}
    </li>
  );
}

function CommandWorkspace({ userId }: { userId: string }) {
  const cache = useQueryClient();
  const queryKey = ["readymode-command-board", userId];
  const board = useQuery({
    queryKey, queryFn: loadCommandBoard,
    refetchInterval: 60_000, staleTime: 15_000, gcTime: 0,
  });
  const refresh = async () => { await cache.invalidateQueries({ queryKey }); };
  const [kind, setKind] = useState<CommandKind>("create_login");
  const [login, setLogin] = useState("");
  const [name, setName] = useState("");
  const [agentId, setAgentId] = useState("");
  const [states, setStates] = useState<string[]>([]);
  const [campaigns, setCampaigns] = useState<string[]>([]);
  const [includeClosed, setIncludeClosed] = useState(false);
  const route = kind === "assign_states";
  const selectedAgent = board.data?.agents.find((agent) => agent.id === agentId);
  const queue = useMutation({
    mutationFn: () => rpc<string>("readymode_queue_command", {
      p_kind: kind, p_login: login, p_agent_name: name, p_agent_id: route ? agentId : null,
      p_states: route ? states : [], p_campaigns: route ? campaigns : [],
    }),
    onSuccess: async () => {
      setLogin("");
      setName("");
      setAgentId("");
      setStates([]);
      setCampaigns([]);
      await refresh();
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    queue.mutate();
  };
  const history = board.data?.commands ?? [];
  const open = history.filter((command) => command.status === "pending");
  const displayed = includeClosed ? history : open;
  const seats = board.data?.seats;

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Dialer Commands</h1>
          <p className="mt-1 text-sm text-muted-foreground">Queue login setups and state routes. Verify activity against the Readymode call log.</p>
        </div>
        <Button asChild variant="outline" size="sm"><Link to="/dashboard/readymode">Readymode reporting</Link></Button>
      </header>
      <div className="grid gap-3 sm:grid-cols-3">
        <GlassCard className="space-y-1 p-4">
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Users className="size-4" /> Agent seats</p>
          <p className="text-xl font-semibold">{seats?.used != null && seats.total != null ? `${seats.used} of ${seats.total} in use` : "Unavailable"}</p>
          <p className="text-xs text-muted-foreground">{stamp(seats?.as_of)}</p>
        </GlassCard>
        <GlassCard className="space-y-1 p-4">
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Activity className="size-4" /> Call log coverage</p>
          <p className="text-xl font-semibold">{stamp(board.data?.last_call)}</p>
          <p className="text-xs text-muted-foreground">Last imported {stamp(board.data?.last_import)} · Arizona time</p>
        </GlassCard>
        <GlassCard className="space-y-1 p-4">
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><ListChecks className="size-4" /> Open commands</p>
          <p className="text-xl font-semibold">{board.data ? open.length : "Unavailable"}</p>
        </GlassCard>
      </div>
      {board.isError && <div className="flex items-center gap-2 text-sm">
        <p role="alert">The command list couldn’t load.</p>
        <Button type="button" size="sm" variant="outline" onClick={() => void board.refetch()}>Retry</Button>
      </div>}
      {board.data && board.data.signed_in.length > 0 && (
        <GlassCard className="space-y-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Signed-in agents</h2>
            <span className="text-xs text-muted-foreground">Seat snapshot {stamp(seats?.as_of)} · Arizona time</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[320px] text-left text-sm">
              <thead className="text-muted-foreground">
                <tr className="border-b border-border">
                  <th scope="col" className="pb-2 pr-3 font-medium">Readymode login</th>
                  <th scope="col" className="pb-2 pr-3 font-medium">Latest call in Galaxy</th>
                  <th scope="col" className="pb-2 font-medium">Reporting link</th>
                </tr>
              </thead>
              <tbody>
                {board.data.signed_in.map((agent) => (
                  <tr key={agent.login} className="border-b border-border last:border-0">
                    <td className="py-2 pr-3 font-medium">{agent.login}</td>
                    <td className="py-2 pr-3">{stamp(agent.last_call)}</td>
                    <td className="py-2">{agent.reporting_linked ? "Linked" : "Needs identity match"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <GlassCard className="space-y-4 p-4 sm:p-5">
          <h2 className="flex items-center gap-2 text-lg font-semibold"><PhoneCall className="size-4" /> New command</h2>
          <form onSubmit={submit} className="space-y-3">
            <label className="block space-y-1 text-sm">
              <span>Action</span>
              <select className={menu} value={kind} onChange={(event) => { setKind(event.target.value as CommandKind); queue.reset(); }}>
                {Object.entries(commands).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <label className="block space-y-1 text-sm">
              <span>Readymode login</span>
              <Input value={login} maxLength={64} required onChange={(event) => setLogin(event.target.value)} autoComplete="off" />
            </label>
            {kind === "create_login" && <label className="block space-y-1 text-sm">
              <span>Agent name</span>
              <Input value={name} maxLength={100} required onChange={(event) => setName(event.target.value)} />
            </label>}
            {route && <>
              <label className="block space-y-1 text-sm">
                <span>Galaxy agent</span>
                <select className={menu} value={agentId} required
                  onChange={(event) => { setAgentId(event.target.value); setStates([]); }}>
                  <option value="">Choose a licensed agent</option>
                  {(board.data?.agents ?? []).map((agent) =>
                    <option key={agent.id} value={agent.id}>{agent.name} · {agent.states.join(", ")}</option>)}
                </select>
              </label>
              {selectedAgent && <fieldset className="space-y-1">
                <legend className="mb-1 text-sm">States on the agent’s license record</legend>
                <div className="grid max-h-44 gap-1 overflow-auto sm:grid-cols-2">
                  {selectedAgent.states.map((state) => <label key={state} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={states.includes(state)} onChange={(event) =>
                      setStates(event.target.checked ? [...states, state] : states.filter((item) => item !== state))} />
                    {stateNames.get(state) ?? state}
                  </label>)}
                </div>
              </fieldset>}
              <fieldset className="space-y-1">
                <legend className="mb-1 text-sm">Readymode campaigns</legend>
                <div className="grid max-h-44 gap-1 overflow-auto rounded-md border border-border p-2 sm:grid-cols-2">
                  {(board.data?.campaigns ?? []).map((campaign) => <label key={campaign} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={campaigns.includes(campaign)} onChange={(event) =>
                      setCampaigns(event.target.checked ? [...campaigns, campaign] : campaigns.filter((item) => item !== campaign))} />
                    {campaign}
                  </label>)}
                </div>
              </fieldset>
            </>}
            {kind !== "check_activity" && <p className="text-xs text-muted-foreground">
              Login and routing changes take effect after they’re applied in Readymode.
            </p>}
            {kind === "check_activity" && <p className="text-xs text-muted-foreground">
              Galaxy checks for a new dial every 10 minutes and records the Call Log ID when it finds one.
            </p>}
            <Button type="submit" disabled={queue.isPending || !login.trim() || (route && (!agentId || states.length === 0 || campaigns.length === 0))}>
              {queue.isPending ? "Queuing…" : "Queue command"}
            </Button>
            {queue.isSuccess && <p role="status" className="text-sm">Command queued.</p>}
            {queue.isError && <p role="alert" className="text-sm text-destructive">{queue.error.message}</p>}
          </form>
        </GlassCard>
        <GlassCard className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Command list</h2>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input type="checkbox" checked={includeClosed} onChange={(event) => setIncludeClosed(event.target.checked)} />
              Include closed commands
            </label>
          </div>
          {board.isPending && <p role="status" className="text-sm text-muted-foreground">Loading commands…</p>}
          {board.data && displayed.length === 0 && <p className="text-sm text-muted-foreground">
            {includeClosed ? "No commands yet." : "No open commands."}
          </p>}
          <ul className="space-y-4">
            {displayed.map((command) => <CommandRow key={command.id} command={command} refresh={refresh} />)}
          </ul>
        </GlassCard>
      </div>
    </main>
  );
}

export default function DialerCommands() {
  usePageTitle("Dialer Commands · Galaxy");
  const { allowed, isChecking, isError, userId } = useSamPrivateAccess();
  if (isChecking) return <p role="status" className="p-6">Checking owner access…</p>;
  if (isError) return <p role="alert" className="p-6">Owner access couldn’t be verified.</p>;
  if (!allowed || !userId) return <Navigate to="/dashboard" replace />;
  return <CommandWorkspace key={userId} userId={userId} />;
}
