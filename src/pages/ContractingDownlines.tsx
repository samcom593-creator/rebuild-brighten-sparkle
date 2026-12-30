import MgnProfileCheck from "@/components/contracting/MgnProfileCheck";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, ClipboardCopy, Loader2, RefreshCw, Upload, UserPlus, Handshake, ListChecks } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useMyRecruitingLink } from "@/components/invitations/invitationApi";
import { ownLinkUrl, PUBLIC_SITE } from "@/lib/recruitLinks";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ShareLinkRow } from "@/components/team/ShareLinkRow";
import { TeamNameCard } from "@/components/team/TeamNameCard";
import { GlassCard } from "@/components/ui/glass-card";
import { Badge } from "@/components/ui/badge";
import { EmailTypoHint } from "@/components/ui/email-typo-hint";
import { formatPhoneDisplay, maskUsPhoneInput } from "@/lib/phone";
import { cn } from "@/lib/utils";
import {
  ADVANCE_TIER, ETHOS_LEVELS, MGN_DEFAULT, VERDICT_COPY, contractingDownlines, parseGrid, pctLabel,
  STAGE_ORDER, downlineStage, READY_HINT, type Actor, type BoardRow, type DownlineRow, type Verdict,
} from "@/lib/contractingDownlines";

/**
 * /dashboard/contracting/downlines — MP-304. A manager's whole Ethos contracting lane on one page:
 *   1. their ONE link (Galaxy form → their MGN Agent Hub link),
 *   2. add a downline (verdict before write),
 *   3. upload downlines from a spreadsheet (every row gets a verdict; only ready rows are written; partial is
 *      reported as partial),
 *   4. the board: every downline, their level, where they stand with Ethos, with identity/comp edits that go to
 *      the Agent Updates tab.
 * The database decides everything that matters (scope, cap, default, duplicates); this page shows it.
 */

type Field = "first_name" | "last_name" | "email" | "phone" | "npn";
const EMPTY: Record<Field, string> = { first_name: "", last_name: "", email: "", phone: "", npn: "" };

const UPDATE_STATUS: Record<string, string> = {
  queued: "Queued for MGN", attempting: "Sending to MGN", delivered: "Delivered to MGN",
  manual_review: "Needs review", failed: "Delivery failed", not_configured: "Delivery setup required",
  unknown_outcome: "Delivery unconfirmed", dead_letter: "Delivery stopped",
};

function levelOptions(cap: number | null | undefined, defaultPct: number) {
  return ETHOS_LEVELS.filter((l) => cap == null || l.pct <= cap).map((l) => ({ ...l, label: `${l.pct}% · ${l.level}${l.pct === defaultPct ? " (default)" : ""}` }));
}

function VerdictBadge({ v }: { v: Verdict | null | undefined }) {
  if (!v) return <span className="text-xs text-muted-foreground">Not checked</span>;
  const copy = VERDICT_COPY[v.verdict] ?? VERDICT_COPY.error;
  const tone = v.ok ? "ok" : copy.tone;
  return <Badge variant="outline" className={cn("text-xs", tone === "ok" && "border-emerald-500/50 text-emerald-500", tone === "warn" && "border-amber-500/50 text-amber-500", tone === "block" && "border-destructive/60 text-destructive")}>{v.ok ? (v.dry_run ? "Ready" : "Saved") : copy.label}</Badge>;
}


export default function ContractingDownlines({ contracts = false }: { contracts?: boolean }) {
  usePageTitle(contracts ? "Contracts · Galaxy" : "Grow my team · Galaxy");
  const [checkingHub, setCheckingHub] = useState<BoardRow | null>(null);
  const [agentSearch, setAgentSearch] = useState("");
  const [exceptionsOnly, setExceptionsOnly] = useState(false);
  const { user } = useAuth();
  const qc = useQueryClient();
  const actorQ = useQuery({ queryKey: ["contracting-actor", user?.id], enabled: !!user?.id, queryFn: async () => {
    const result = await contractingDownlines.actor();
    if (result.error || !result.data) throw new Error(result.error ?? "Contracting access did not load.");
    return result.data as Actor;
  }, staleTime: 60_000 });
  const boardQ = useQuery({ queryKey: ["contracting-downlines", user?.id], queryFn: async () => {
    const result = await contractingDownlines.downlines();
    if (result.error || !result.data?.ok || !Array.isArray(result.data.rows)) throw new Error(result.error ?? "Contracting submissions did not load.");
    return result.data.rows;
  }, enabled: !!actorQ.data?.is_manager && !!actorQ.data.ok });
  const actor = actorQ.data;
  // Step 1's link: the same ref_slug URL every other recruiting surface uses (it is what attributes the applicant).
  const recruitQ = useMyRecruitingLink(user?.id);
  const recruitUrl = recruitQ.data?.active ? ownLinkUrl(recruitQ.data.ref_slug) : null;
  // One-tap "Add to sheet" for a team member who is licensed but not on MGN's sheet: first tap asks, second tap sends.
  const [confirmAdd, setConfirmAdd] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const joinUrl = actor?.ref_slug ? `${PUBLIC_SITE}/contract/${encodeURIComponent(actor.ref_slug)}` : null;
  // Dec 8 2026 (Sam): pick anything; the server writes anything at or above your own level at 5% below it.
  const options = useMemo(() => levelOptions(null, actor?.default_pct ?? 60), [actor?.default_pct]);
  const belowYou = actor?.cap_pct != null ? Math.max(60, actor.cap_pct - 5) : null;

  // ── 1. The one link ─────────────────────────────────────────────────────────────────────────
  const [mgn, setMgn] = useState<string | null>(null);
  const [savingLink, setSavingLink] = useState(false);
  const mgnValue = mgn ?? actor?.mgn_url ?? "";
  const saveLink = async () => {
    setSavingLink(true);
    try {
      const r = await contractingDownlines.setMgnLink(mgnValue.trim());
      if (r.data?.ok) { toast.success(mgnValue.trim() ? "MGN link saved. Your contracting join link continues there after the details are saved." : "MGN link cleared; the contracting join link continues to the MGN dashboard."); setMgn(null); void qc.invalidateQueries({ queryKey: ["contracting-actor"] }); }
      else toast.error(r.data?.error ?? r.error ?? "Not saved.");
    } finally { setSavingLink(false); }
  };
  const noteReview = (v: Verdict | null | undefined) => {
    for (const r of ((v as { review?: Array<{ code: string; message: string }> } | null)?.review ?? [])) {
      if (r.code === "comp_set_below_upline" || r.code === "contracted_under_owner") toast.message(r.message, { duration: 9000 });
    }
  };
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); toast.success(`${what} copied.`); } catch { toast.error("Could not copy. Select and copy it by hand."); } };

  // ── 2. Add one ──────────────────────────────────────────────────────────────────────────────
  const [one, setOne] = useState<Record<Field, string>>(EMPTY);
  const [oneComp, setOneComp] = useState<string>("");
  const [oneType, setOneType] = useState<"contracting" | "transfer">("contracting");
  const [oneLic, setOneLic] = useState(false);
  const [oneEo, setOneEo] = useState(false);
  const [oneReason, setOneReason] = useState("");
  const [oneNote, setOneNote] = useState("");
  const [oneConfirmDown, setOneConfirmDown] = useState(false);
  const [oneVerdict, setOneVerdict] = useState<Verdict | null>(null);
  const [oneBusy, setOneBusy] = useState<"check" | "submit" | null>(null);
  const oneRow = (): DownlineRow => ({ row_key: "one", ...one, phone: one.phone, npn: one.npn.replace(/\D/g, ""), comp_pct: oneComp ? Number(oneComp) : null, request_type: oneType, license_attested: oneLic, eo_attested: oneEo, reason: oneReason || undefined, note: oneNote.trim() || undefined, confirm_downgrade: oneConfirmDown });
  const checkOne = async () => { setOneBusy("check"); try { const r = await contractingDownlines.verdict([oneRow()]); setOneVerdict(r.data?.results?.[0] ?? { ok: false, verdict: "error", message: r.error ?? "Could not check." }); } finally { setOneBusy(null); } };
  const submitOne = async () => {
    setOneBusy("submit");
    try {
      const r = await contractingDownlines.submit([oneRow()]);
      const v = r.data?.results?.[0] ?? { ok: false, verdict: "error" as const, message: r.error ?? "Not saved." };
      setOneVerdict(v);
      noteReview(v);
      if (v.ok) { toast.success(`${one.first_name} ${one.last_name} saved at ${pctLabel(v.comp_pct)}${actor?.is_admin ? ` · ${ADVANCE_TIER}` : ""}${v.delivery === "queued" ? " · queued for Ethos" : ""}.`); setOne(EMPTY); setOneComp(""); setOneLic(false); setOneEo(false); setOneReason(""); setOneNote(""); setOneConfirmDown(false); void qc.invalidateQueries({ queryKey: ["contracting-downlines"] }); }
      else toast.error(v.message ?? VERDICT_COPY[v.verdict]?.label ?? "Not saved.");
    } finally { setOneBusy(null); }
  };

  // ── 3. Upload ──────────────────────────────────────────────────────────────────────────────
  const [paste, setPaste] = useState("");
  const [grid, setGrid] = useState<DownlineRow[]>([]);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [gridVerdicts, setGridVerdicts] = useState<Record<string, Verdict>>({});
  const [gridBusy, setGridBusy] = useState<"check" | "submit" | null>(null);
  const [gridSummary, setGridSummary] = useState<{ written: number; held: number; total: number } | null>(null);
  const [bulkLic, setBulkLic] = useState(false);
  const parse = (text: string) => { const g = parseGrid(text); setGrid(g.rows); setIgnored(g.ignoredHeaders); setGridVerdicts({}); setGridSummary(null); if (!g.rows.length) toast.error("No rows found. Paste the header row and the agent rows."); };
  const onFile = async (f: File | undefined) => { if (!f) return; parse(await f.text()); };
  const rowFor = (r: DownlineRow): DownlineRow => ({ ...r, npn: r.npn.replace(/\D/g, ""), license_attested: bulkLic || r.license_attested, eo_attested: r.eo_attested ?? false });
  const setRow = (key: string, patch: Partial<DownlineRow>) => setGrid((g) => g.map((r) => (r.row_key === key ? { ...r, ...patch } : r)));
  const checkGrid = async () => {
    if (!grid.length) return;
    setGridBusy("check");
    try { const r = await contractingDownlines.verdict(grid.map(rowFor)); const map: Record<string, Verdict> = {}; for (const v of r.data?.results ?? []) map[String(v.row_key)] = v; setGridVerdicts(map); if (!r.data?.ok) toast.error(r.error ?? "Could not check."); }
    finally { setGridBusy(null); }
  };
  const readyKeys = useMemo(() => grid.filter((r) => gridVerdicts[String(r.row_key)]?.ok && gridVerdicts[String(r.row_key)]?.dry_run).map((r) => String(r.row_key)), [grid, gridVerdicts]);
  const submitGrid = async () => {
    if (!readyKeys.length) return;
    setGridBusy("submit");
    try {
      const rows = grid.filter((r) => readyKeys.includes(String(r.row_key))).map(rowFor);
      const r = await contractingDownlines.submit(rows);
      const map = { ...gridVerdicts }; for (const v of r.data?.results ?? []) map[String(v.row_key)] = v; setGridVerdicts(map);
      const written = r.data?.written ?? 0, held = r.data?.held ?? 0;
      setGridSummary({ written, held, total: rows.length });
      if (written && !held) toast.success(`${written} of ${rows.length} written and queued for Ethos.`);
      else if (written) toast.warning(`${written} written, ${held} held. Fix the held rows and submit again.`);
      else toast.error(r.error ?? "Nothing was written.");
      void qc.invalidateQueries({ queryKey: ["contracting-downlines"] });
    } finally { setGridBusy(null); }
  };

  // ── 4. Board + edit ────────────────────────────────────────────────────────────────────────
  const [editing, setEditing] = useState<BoardRow | null>(null);
  const [editMode, setEditMode] = useState<"comp" | "request">("request");
  const [edit, setEdit] = useState<Record<Field, string> & { comp_pct: string; reason: string }>({ ...EMPTY, comp_pct: "", reason: "" });
  const [editBusy, setEditBusy] = useState(false);
  const [editProblem, setEditProblem] = useState<{ field: string; text: string; suggestion?: string } | null>(null);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const openEdit = (r: BoardRow, mode: "comp" | "request", trigger: HTMLButtonElement) => { editTrigger.current = trigger; setEditMode(mode); setEditing(r); setEditProblem(null); setEdit({ first_name: r.first_name ?? "", last_name: r.last_name ?? "", email: r.email ?? "", phone: r.phone ? maskUsPhoneInput(formatPhoneDisplay(r.phone)) : "", npn: r.npn ?? r.application_npn ?? "", comp_pct: r.comp_pct != null ? String(r.comp_pct) : "", reason: "" }); };
  const compChanged = Boolean(edit.comp_pct && Number(edit.comp_pct) !== editing?.comp_pct);
  const saveEdit = async () => {
    if (!editing?.agent_id) return;
    if ((editMode === "comp" && !compChanged) || (compChanged && !edit.reason.trim())) {
      setEditProblem({ field: "comp_pct", text: compChanged ? "Enter a reason for changing compensation." : "Choose a different compensation rate." });
      return;
    }
    setEditProblem(null);
    setEditBusy(true);
    try {
      const payload: Record<string, unknown> = { agent_id: editing.agent_id };
      if (editMode === "request") {
        if (edit.first_name !== (editing.first_name ?? "")) payload.first_name = edit.first_name;
        if (edit.last_name !== (editing.last_name ?? "")) payload.last_name = edit.last_name;
        if (edit.email.trim().toLowerCase() !== (editing.email ?? "")) payload.email = edit.email.trim();
        if (edit.phone.replace(/\D/g, "") !== (editing.phone ?? "").replace(/\D/g, "").replace(/^1/, "")) payload.phone = edit.phone;
        if (edit.npn.replace(/\D/g, "") !== (editing.npn ?? "")) payload.npn = edit.npn;
      }
      if (compChanged) payload.comp_pct = Number(edit.comp_pct);
      if (edit.reason.trim()) payload.reason = edit.reason.trim();
      const r = await contractingDownlines.update(payload);
      if (r.data?.ok) { toast.success(r.data.queued ? `Saved. Update queued for MGN's "Update Agent" tab (${(r.data.changes ?? []).join(", ")}).` : r.data.message ?? "Saved on the roster."); setEditing(null); void qc.invalidateQueries({ queryKey: ["contracting-downlines"] }); }
      else setEditProblem({ field: r.data?.field ?? "form", text: r.data?.message ?? r.error ?? "Not saved.", suggestion: r.data?.suggestion });
    } catch {
      setEditProblem({ field: "form", text: "The update could not be confirmed. Refresh the board before retrying." });
    } finally { setEditBusy(false); }
  };
  const addRowToSheet = async (r: BoardRow) => {
    if (!r.agent_id) return;
    setAdding(r.agent_id);
    try {
      const res = await contractingDownlines.submit([{
        row_key: r.agent_id, roster_agent_id: r.agent_id, first_name: r.first_name ?? r.display_name.split(" ")[0], last_name: r.last_name ?? r.display_name.split(" ").slice(1).join(" "),
        email: r.email ?? "", phone: r.phone ?? "", npn: r.npn ?? "", comp_pct: r.comp_pct, license_attested: true, eo_attested: false,
      }]);
      const v = res.data?.results?.[0];
      if (v?.ok) toast.success(`${r.display_name}: request saved at ${pctLabel(v.comp_pct)}. Check the submission receipt below.`);
      else toast.error(v?.message ?? res.error ?? "Not added.");
    } finally { setAdding(null); setConfirmAdd(null); void qc.invalidateQueries({ queryKey: ["contracting-downlines"] }); }
  };

  if (actorQ.isLoading) return <div className="page-enter mx-auto max-w-5xl px-4 pt-6 text-sm text-muted-foreground" role="status"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden /> Loading…</div>;
  if (actorQ.isError || !actor) return <div className="page-enter mx-auto max-w-5xl px-4 pt-6" role="alert"><p className="text-sm font-semibold">This page did not load.</p><Button size="sm" variant="outline" className="mt-2 h-10" onClick={() => void actorQ.refetch()}>Try again</Button></div>;
  if (!actor.ok || !actor.is_manager) return <div className="page-enter mx-auto max-w-5xl px-4 pt-6"><GlassCard className="p-4"><p className="text-sm">{actor.error ?? "Managers and admins only."}</p></GlassCard></div>;

  const mgnLinkEditor = (
    <div className="space-y-1">
      <Label htmlFor="mgn-url" className="text-xs">Your MGN Agent Hub link (paste once)</Label>
      <div className="flex gap-2">
        <Input id="mgn-url" placeholder={MGN_DEFAULT} value={mgnValue} onChange={(e) => setMgn(e.target.value)} className="h-10 font-mono text-xs" />
        <Button type="button" className="h-10" disabled={savingLink || mgn === null} onClick={() => void saveLink()}>{savingLink ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Save"}</Button>
      </div>
      <p className="text-xs text-muted-foreground">Where licensed joiners land. Starts with https://mgnagenthub.com/.</p>
    </div>
  );

  const rows = boardQ.data ?? [];
  const needsCheck = (row: BoardRow) => (row.licensed_once || (row.intake_id && row.npn) || row.on_sheet || row.ethos_listed) &&
    (!row.galaxy_profile_ok || !row.hub_id || row.hub_status === "inactive");
  const query = agentSearch.trim().toLowerCase();
  const board = rows.filter((row) =>
    (!contracts || !exceptionsOnly || needsCheck(row)) &&
    [row.display_name, row.npn, row.application_npn, row.email].some((value) => value?.toLowerCase().includes(query))
  );

  return (
    <div className="page-enter mx-auto w-full max-w-5xl space-y-6 px-4 pb-24 pt-6 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">{contracts ? "Contracts" : "Grow my team"}</h1>
        <p className="text-sm text-muted-foreground">{contracts ? (actor.is_admin ? "Agency-wide access. Review licensed profiles, releases and Ethos compensation." : "Review licensed profiles, releases and Ethos compensation in your hierarchy.") : "Recruit, hire, and track the contracting request through its next step."}</p>
        {!actor.writes_enabled ? <p className="text-xs text-amber-500" role="status">Automatic sheet writes are off. Saved requests are waiting; an admin must enable delivery and verify the resulting receipt.</p> : null}
      </header>

      <nav aria-label="Team growth workspace" className="flex flex-wrap gap-2">
        {!contracts && <Button asChild variant="outline"><Link to="/dashboard/contracts">Contracts</Link></Button>}
        {contracts && <Button asChild variant="outline"><a href="https://mgnagenthub.com/downlines" target="_blank" rel="noopener noreferrer">Open MGN hierarchy</a></Button>}
        <Button asChild variant="outline"><Link to="/dashboard/recruiting">Applicants and follow-ups</Link></Button>
        <Button asChild variant="outline"><Link to="/admin/invite-links">Personal hire invitations</Link></Button>
        <Button asChild variant="outline"><Link to="/dashboard/recruits">Track new hires</Link></Button>
        <Button asChild variant="outline"><Link to="/dashboard/team?view=contracting">Carrier approval review</Link></Button>
        {contracts && actor.is_admin && <Button asChild variant="outline"><Link to="/dashboard/onboarding-master">Reconcile unmatched roster entries</Link></Button>}
        {actor.is_admin ? <Button asChild variant="outline"><Link to="/dashboard/contracting">Contracts management</Link></Button> : null}
      </nav>

      {!contracts && <ol className="grid gap-4 md:grid-cols-2" aria-label="How growing your team works">
        <li className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">1</span><UserPlus className="h-4 w-4 text-muted-foreground" aria-hidden /><h2 className="text-base font-semibold">Recruit</h2></div>
          <p className="text-sm text-muted-foreground">Share it anywhere. They apply, you interview.</p>
          {recruitUrl ? (
            <div className="space-y-2">
              <Input readOnly value={recruitUrl} className="h-10 font-mono text-xs" aria-label="Your recruiting link" />
              <ShareLinkRow url={recruitUrl} what="recruiting link" message="Apply to join my team at Galaxy Financial here:" />
              <Button asChild type="button" variant="ghost" className="h-10"><Link to="/dashboard/recruiting">See applicants</Link></Button>
            </div>
          ) : recruitQ.isLoading ? <p className="text-xs text-muted-foreground" role="status">Loading your link…</p> : recruitQ.isError ? <p className="text-xs text-destructive" role="alert">Your recruiting link did not load. <button type="button" className="underline" onClick={() => void recruitQ.refetch()}>Try again</button></p> : <p className="text-xs text-destructive">Your recruiting link is not set up. Ask an admin.</p>}
        </li>

        <li className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">2</span><Handshake className="h-4 w-4 text-muted-foreground" aria-hidden /><h2 className="text-base font-semibold">Hire &amp; contract</h2></div>
          <p className="text-sm text-muted-foreground">Applicant? Hire them in Recruiting. Joining directly? Send your join link.</p>
          {joinUrl ? (
            <div className="space-y-2">
              <Input readOnly value={joinUrl} className="h-10 font-mono text-xs" aria-label="Your contracting join link" />
              <ShareLinkRow url={joinUrl} what="contracting join link" message="You are hired. Open this link, enter your details, and your contracting starts:" />
            </div>
          ) : <p className="text-xs text-destructive">Your agent record has no link slug yet. Ask an admin.</p>}
          <p className="text-xs text-muted-foreground">Pick any comp for your agent. Anything at or above your own level{actor.cap_pct != null ? ` (${actor.cap_pct}%)` : ""} is written at 5% below you{belowYou != null ? ` (${belowYou}%)` : ""}; the default is {actor.default_pct}%{actor.is_admin ? ` · ${ADVANCE_TIER}` : ""}. Unlicensed hires get licensed first and still show on your team.</p>
          <p className="text-xs text-muted-foreground">Not Ethos-contracted yet? Your hire is contracted directly under Samuel James and still counts on your team.</p>
        </li>

        <li className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">3</span><ListChecks className="h-4 w-4 text-muted-foreground" aria-hidden /><h2 className="text-base font-semibold">Track submission receipts</h2></div>
          <p className="text-sm text-muted-foreground">Clear setup, missing details and holds on the board below.</p>
          {mgnLinkEditor}
        </li>

        <li className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-sm font-semibold text-primary">4</span><CheckCircle2 className="h-4 w-4 text-muted-foreground" aria-hidden /><h2 className="text-base font-semibold">Confirm carrier approval</h2></div>
          <p className="text-sm text-muted-foreground">Check the carrier portal first. An application or sheet receipt is not an appointment.</p>
          <Button asChild variant="outline" className="h-10"><Link to="/dashboard/team?view=contracting">Open carrier review</Link></Button>
          {actor.is_admin ? <Button asChild variant="ghost" className="h-10"><Link to="/dashboard/contracting/documents">View writing numbers</Link></Button> : null}
        </li>
      </ol>}
      {!contracts && <TeamNameCard />}
      {contracts && joinUrl && <div className="flex flex-wrap items-center gap-2">
        <Input readOnly aria-label="Your contracting join link" value={joinUrl} className="max-w-lg" />
        <Button variant="outline" onClick={() => void copy(joinUrl, "Contracting link")}>Copy contracting link</Button>
      </div>}
      {contracts && mgnLinkEditor}
      {checkingHub && <MgnProfileCheck key={checkingHub.agent_id} row={checkingHub} onClose={() => setCheckingHub(null)}
        onSaved={() => { setCheckingHub(null); void boardQ.refetch(); }} />}

      <details className="group rounded-xl border border-border bg-card">
        <summary className="cursor-pointer list-none p-4 text-sm font-semibold sm:p-5">Someone who never used your Join link? Add them here, one at a time or from a spreadsheet <span className="font-normal text-muted-foreground group-open:hidden">— open</span></summary>
        <div className="space-y-6 px-4 pb-4 sm:px-5 sm:pb-5">
      {/* 2 · add one */}
      <GlassCard className="space-y-4 p-4 sm:p-5">
        <h2 className="text-base font-semibold">Add one person</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor="o-first">Legal first name</Label><Input id="o-first" className="h-11" value={one.first_name} onChange={(e) => setOne((s) => ({ ...s, first_name: e.target.value }))} /></div>
          <div className="space-y-1"><Label htmlFor="o-last">Legal last name</Label><Input id="o-last" className="h-11" value={one.last_name} onChange={(e) => setOne((s) => ({ ...s, last_name: e.target.value }))} /></div>
          <div className="space-y-1"><Label htmlFor="o-email">Email</Label><Input id="o-email" type="email" className="h-11" value={one.email} onChange={(e) => setOne((s) => ({ ...s, email: e.target.value }))} /><EmailTypoHint value={one.email} onAccept={(n) => setOne((s) => ({ ...s, email: n }))} /></div>
          <div className="space-y-1"><Label htmlFor="o-phone">Mobile</Label><Input id="o-phone" type="tel" className="h-11" value={one.phone} onChange={(e) => setOne((s) => ({ ...s, phone: maskUsPhoneInput(e.target.value) }))} /></div>
          <div className="space-y-1"><Label htmlFor="o-npn">NPN</Label><Input id="o-npn" inputMode="numeric" className="h-11" value={one.npn} onChange={(e) => setOne((s) => ({ ...s, npn: e.target.value.replace(/[^0-9]/g, "").slice(0, 10) }))} /></div>
          <div className="space-y-1"><Label htmlFor="o-type">Request</Label>
            <select id="o-type" className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm" value={oneType} onChange={(e) => setOneType(e.target.value as "contracting" | "transfer")}><option value="contracting">New contracting</option><option value="transfer">Transfer (already appointed elsewhere)</option></select></div>
          <div className="space-y-1"><Label htmlFor="o-comp">Comp</Label>
            <select id="o-comp" className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm" value={oneComp} onChange={(e) => setOneComp(e.target.value)}><option value="">Default · {actor.default_pct}%</option>{options.map((o) => <option key={o.pct} value={o.pct}>{o.label}</option>)}</select></div>
          {/* Sam 2026-12-09: the advance tier is the owner's to see. Managers still submit it; they are not shown it. */}
          {actor.is_admin ? <div className="space-y-1"><Label>Advance</Label><Input readOnly value={ADVANCE_TIER} className="h-11" aria-label="Advance pay tier" /></div> : null}
        </div>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4" checked={oneLic} onChange={(e) => setOneLic(e.target.checked)} /><span>I confirm this person holds a current life licence and the NPN is theirs. <span className="text-muted-foreground">(Ethos contracts licensed agents only.)</span></span></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-4 w-4" checked={oneEo} onChange={(e) => setOneEo(e.target.checked)} /><span>They have $1M E&amp;O coverage. <span className="text-muted-foreground">(Leave unticked if unsure — the sheet will say FALSE.)</span></span></label>
        {oneVerdict && !oneVerdict.ok ? (
          <div role="alert" className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
            <p><VerdictBadge v={oneVerdict} /> <span className="ml-2">{oneVerdict.message}</span>{oneVerdict.suggestion ? <> Did you mean <button type="button" className="underline" onClick={() => setOne((s) => ({ ...s, email: oneVerdict.suggestion as string }))}>{oneVerdict.suggestion}</button>?</> : null}</p>
            {oneVerdict.matches?.length ? <ul className="list-disc pl-5 text-xs text-muted-foreground">{oneVerdict.matches.map((m, i) => <li key={`${m.npn}-${i}`}>{m.display} · NPN {m.npn}</li>)}</ul> : null}
            {oneVerdict.verdict === "would_downgrade_comp" ? (
              <div className="space-y-2">
                <label className="flex items-start gap-2"><input type="checkbox" className="mt-1 h-4 w-4" checked={oneConfirmDown} onChange={(e) => setOneConfirmDown(e.target.checked)} /><span>Yes, lower {oneVerdict.existing_name ?? "them"} from {oneVerdict.current_pct}% to {oneVerdict.proposed_pct}%.</span></label>
                <Input placeholder="Reason (required to lower a level)" className="h-11" value={oneReason} onChange={(e) => setOneReason(e.target.value)} />
                <Textarea placeholder="Comment for your agent or MGN (optional, anything you want)" className="min-h-[2.75rem]" maxLength={500} value={oneNote} onChange={(e) => setOneNote(e.target.value)} aria-label="Comment for your agent" />
              </div>
            ) : null}
          </div>
        ) : oneVerdict?.ok && oneVerdict.dry_run ? (
          <p className="flex items-center gap-2 text-sm text-emerald-500"><CheckCircle2 className="h-4 w-4" aria-hidden /> Ready: {pctLabel(oneVerdict.comp_pct)}{actor.is_admin ? ` · ${oneVerdict.advance}` : ""} · under {oneVerdict.sub_agency}{oneVerdict.existing_name ? ` · updates ${oneVerdict.existing_name}'s existing record` : ""}.</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="h-11" disabled={oneBusy !== null} onClick={() => void checkOne()}>{oneBusy === "check" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Check"}</Button>
          <Button type="button" className="h-11" disabled={oneBusy !== null || !oneLic} onClick={() => void submitOne()}>{oneBusy === "submit" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Submit to Ethos"}</Button>
        </div>
      </GlassCard>

      {/* 3 · upload */}
      <GlassCard className="space-y-4 p-4 sm:p-5">
        <h2 className="text-base font-semibold">Upload downlines from a spreadsheet</h2>
        <p className="text-sm text-muted-foreground">Paste rows with the header, or choose a CSV. Columns: first, last, email, mobile, NPN, comp, request type. SSN is never read.</p>
        <Textarea value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"First\tLast\tEmail\tMobile\tNPN\tComp\nAda\tLovelace\tada@example.com\t(555) 010-0001\t21000002\t60"} className="min-h-28 font-mono text-xs" aria-label="Paste rows" />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="h-11" onClick={() => parse(paste)}><Upload className="mr-1 h-4 w-4" aria-hidden /> Read rows</Button>
          <label className="inline-flex h-11 cursor-pointer items-center rounded-md border border-input px-3 text-sm">Choose CSV<input type="file" accept=".csv,.tsv,.txt" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} /></label>
          <label className="ml-auto flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={bulkLic} onChange={(e) => setBulkLic(e.target.checked)} /> I confirm every row below holds a current life licence</label>
        </div>
        {ignored.length ? <p className="text-xs text-muted-foreground">Ignored columns (not read): {ignored.join(", ")}.</p> : null}
        {grid.length ? (
          <div className="rounded-lg border border-border md:overflow-x-auto">
            <table className="block w-full text-sm md:table md:text-xs">
              <thead className="sr-only bg-muted/40 text-left md:not-sr-only md:table-header-group"><tr><th className="p-2">Name</th><th className="p-2">NPN</th><th className="p-2">Email</th><th className="p-2">Mobile</th><th className="p-2">Comp</th><th className="p-2">Verdict</th></tr></thead>
              <tbody>
                {grid.map((r) => { const key = String(r.row_key); const v = gridVerdicts[key]; return (
                  <tr key={key} className="grid grid-cols-[minmax(0,1fr)_auto] border-t border-border align-top first:border-t-0 md:table-row">
                    <td className="order-1 min-w-0 break-words p-2 md:table-cell">{r.first_name} {r.last_name}{r.request_type === "transfer" ? <span className="ml-1 text-muted-foreground">(transfer)</span> : null}</td>
                    <td className="p-2 font-mono">{r.npn}</td>
                    <td className="p-2">{r.email}</td>
                    <td className="p-2 whitespace-nowrap">{r.phone}</td>
                    <td className="p-2"><select className="h-9 rounded-md border border-input bg-background px-2" value={r.comp_pct ?? ""} onChange={(e) => setRow(key, { comp_pct: e.target.value ? Number(e.target.value) : null })}><option value="">Default</option>{options.map((o) => <option key={o.pct} value={o.pct}>{o.pct}%</option>)}</select></td>
                    <td className="p-2 min-w-56">
                      <VerdictBadge v={v} />
                      {v && !v.ok ? <p className="mt-1 text-muted-foreground">{v.message}{v.suggestion ? <> · <button type="button" className="underline" onClick={() => setRow(key, { email: v.suggestion as string })}>use {v.suggestion}</button></> : null}</p> : null}
                      {v?.verdict === "would_downgrade_comp" ? (<div className="mt-1 space-y-1"><label className="flex items-center gap-1"><input type="checkbox" className="h-3.5 w-3.5" checked={!!r.confirm_downgrade} onChange={(e) => setRow(key, { confirm_downgrade: e.target.checked })} /> lower {v.current_pct}% → {v.proposed_pct}%</label><Input placeholder="Reason" className="h-8 text-xs" value={r.reason ?? ""} onChange={(e) => setRow(key, { reason: e.target.value })} /></div>) : null}
                      {v?.ok && v.dry_run ? <p className="mt-1 text-muted-foreground">{pctLabel(v.comp_pct)} · {v.sub_agency}{v.existing_name ? ` · updates ${v.existing_name}` : ""}</p> : null}
                      {v?.ok && !v.dry_run ? <p className="mt-1 text-emerald-500">Saved · {pctLabel(v.comp_pct)}{v.delivery === "queued" ? " · queued for Ethos" : v.delivery === "manual_review" ? " · held for review" : ""}{v.provisioned === false ? " · login not created (see admin)" : ""}</p> : null}
                    </td>
                  </tr>); })}
              </tbody>
            </table>
          </div>
        ) : null}
        {grid.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" className="h-11" disabled={gridBusy !== null} onClick={() => void checkGrid()}>{gridBusy === "check" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : `Check ${grid.length} row${grid.length === 1 ? "" : "s"}`}</Button>
            <Button type="button" className="h-11" disabled={gridBusy !== null || !readyKeys.length || !bulkLic} onClick={() => void submitGrid()}>{gridBusy === "submit" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : `Submit ${readyKeys.length} ready`}</Button>
            {gridSummary ? <span className="text-sm text-muted-foreground">{gridSummary.written} written · {gridSummary.held} held · of {gridSummary.total}</span> : null}
          </div>
        ) : null}
      </GlassCard>

        </div>
      </details>

      {/* 4 · board */}
      <GlassCard className="space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Where everyone is ({board.length})</h2>
          <Button type="button" variant="outline" size="sm" className="h-10" onClick={() => void boardQ.refetch()}><RefreshCw className="mr-1 h-4 w-4" aria-hidden /> Refresh</Button>
        </div>
        <p className="text-xs text-muted-foreground">Sheet receipt = sent to MGN. Carrier approval is confirmed separately.</p>
        {board.some((r) => downlineStage(r).key === "ready") && <p className="text-xs text-muted-foreground"><span className="font-medium text-amber-500">NPN on file</span> · {READY_HINT}</p>}
        <Input type="search" aria-label="Find an agent" placeholder="Find by name, NPN or email" value={agentSearch} onChange={(event) => setAgentSearch(event.target.value)} />
        {contracts && <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={exceptionsOnly} onChange={e=>setExceptionsOnly(e.target.checked)} /> Show only profile gaps ({rows.filter(needsCheck).length})</label>}
        {boardQ.isLoading ? <p className="text-sm text-muted-foreground" role="status">Loading…</p> : boardQ.isError ? <p className="text-sm text-destructive" role="alert">The board did not load. <button type="button" className="underline" onClick={() => void boardQ.refetch()}>Try again</button></p> : !board.length ? <p className="text-sm text-muted-foreground">{rows.length ? "No agents match these filters." : "No downlines yet."}</p> : (
          <div className="rounded-lg border border-border md:overflow-x-auto">
            <table className="block w-full text-sm md:table md:text-xs">
              <thead className="sr-only bg-muted/40 text-left md:not-sr-only md:table-header-group"><tr><th className="p-2">Name</th><th className="p-2">Status</th><th className="p-2">NPN</th><th className="p-2">Comp</th><th className="p-2"></th></tr></thead>
              <tbody className="block md:table-row-group">
                {[...board].sort((a, b) => STAGE_ORDER[downlineStage(a).key] - STAGE_ORDER[downlineStage(b).key] || a.display_name.localeCompare(b.display_name)).map((r) => { const st = downlineStage(r); const rowKey = r.agent_id ?? r.intake_id ?? r.display_name; return (
                  <tr key={rowKey} className="grid grid-cols-[minmax(0,1fr)_auto] border-t border-border align-top first:border-t-0 md:table-row">
                    <td className="order-1 min-w-0 break-words p-2 md:table-cell">{r.display_name}{r.email ? <div className="truncate text-muted-foreground" title={r.email}>{r.email}</div> : null}{r.ethos_note?.startsWith("Direct referral") && <span className="mt-1 inline-block rounded border border-primary/40 px-2 py-0.5 text-xs font-medium text-primary">Direct referral</span>}</td>
                    <td className="order-3 col-span-2 min-w-0 p-2 md:table-cell md:min-w-48"><span className={cn("font-medium", st.tone === "ok" && "text-emerald-500", st.tone === "warn" && "text-amber-500", st.tone === "pending" && "text-sky-500", st.tone === "muted" && "text-muted-foreground")}>{st.label}</span>{st.key !== "ready" && <div className="text-muted-foreground">{st.hint}</div>}
                      {contracts && <div className="mt-2 space-y-1 border-t pt-2">
                        <div>Galaxy licensed profile · {r.licensed_once ? (r.galaxy_profile_ok ? "Matched" : "Check account or NPN") : "No licensed record"}</div>
                        <div>MGN Agent Hub · {r.hub_id ? <a className="underline" href={`https://mgnagenthub.com/agents/${r.hub_id}`} target="_blank" rel="noopener noreferrer">{r.hub_status === "approved" ? "Approved" : r.hub_status === "pending" ? "Pending approval" : "Inactive"}</a> : "Needs verification"}</div>
                        {r.hub_checked_at && <div>MGN checked {new Date(r.hub_checked_at).toLocaleDateString()}</div>}
                        {r.ethos_listed && <div>Listed in the latest Ethos hierarchy on file</div>}
                        <div>Carrier releases · {r.release_carriers == null ? "Awaiting answer" : r.release_carriers.join(", ") || "None requested"}</div>
                        {r.agent_id && <Button size="sm" variant="link" className="px-0" onClick={() => setCheckingHub(r)}>Verify MGN profile</Button>}
                      </div>}</td>
                    <td className="order-4 p-2 font-mono md:table-cell"><span className="md:sr-only">NPN </span>{r.npn ?? "—"}</td>
                    <td className="order-2 whitespace-nowrap p-2 text-right md:table-cell md:text-left">
                      <span className="block font-semibold tabular-nums">{r.comp_pct != null ? `${r.comp_pct}%` : "Comp not set"}</span>
                      {r.ethos_level && <span className="block text-muted-foreground">{r.ethos_level}</span>}
                      {r.last_update_status && <span className="block whitespace-normal text-xs text-muted-foreground">Latest agent update · {UPDATE_STATUS[r.last_update_status] ?? "Status unavailable"}</span>}
                      {r.agent_id && <Button type="button" size="sm" variant="link" className="min-h-11 px-0" aria-label={`Edit comp for ${r.display_name}`} onClick={(event) => openEdit(r, "comp", event.currentTarget)}>Edit comp</Button>}
                    </td>
                    <td className="order-5 col-span-2 p-2 md:table-cell">
                      <div className="flex flex-wrap gap-2">
                      {st.key === "ready" && r.agent_id ? (
                        confirmAdd === r.agent_id ? (
                          <Button type="button" size="sm" className="h-9" disabled={adding === r.agent_id} onClick={() => void addRowToSheet(r)}>{adding === r.agent_id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : "Yes, licensed — add"}</Button>
                        ) : (
                          <Button type="button" size="sm" className="h-9" onClick={() => setConfirmAdd(r.agent_id)}>Add to sheet</Button>
                        )
                      ) : null}
                      {st.key === "npn_missing" && r.agent_id ? <Button type="button" size="sm" className="min-h-11" aria-label={`Add NPN for ${r.display_name}`} onClick={(event) => openEdit(r, "request", event.currentTarget)}>Add NPN</Button> : null}
                      {r.agent_id ? <><Button asChild type="button" size="sm" variant="outline" className="min-h-11"><Link to={`/dashboard/team?view=contracting&review=${r.agent_id}`}>Review agent</Link></Button><Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={(event) => openEdit(r, "request", event.currentTarget)}>Edit request</Button></> : <Button asChild type="button" size="sm" variant="outline" className="min-h-11"><Link to="/dashboard/team">Resolve account setup</Link></Button>}
                      </div>
                    </td>
                  </tr>); })}
              </tbody>
            </table>
          </div>
        )}
        <Dialog open={Boolean(editing)} onOpenChange={(open) => { if (!open && !editBusy) setEditing(null); }}>
          {editing && <DialogContent className="max-h-[85dvh] overflow-y-auto" onCloseAutoFocus={(event) => {
            event.preventDefault();
            editTrigger.current?.focus();
          }}>
            <DialogHeader>
              <DialogTitle>{editMode === "comp" ? "Edit comp for" : "Update"} {editing.display_name}</DialogTitle>
              <DialogDescription>
                {editMode === "comp"
                  ? `Current roster comp: ${editing.comp_pct == null ? "Not set" : pctLabel(editing.comp_pct)}. Ethos confirms carrier approval separately.`
                  : "Updates are sent to the Ethos contracting queue. The agent keeps their current login email."}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3 sm:grid-cols-2">
              {editMode === "request" && <>
              <div className="space-y-1"><Label htmlFor="e-first">Legal first name</Label><Input id="e-first" className="h-11" value={edit.first_name} onChange={(e) => setEdit((s) => ({ ...s, first_name: e.target.value }))} /></div>
              <div className="space-y-1"><Label htmlFor="e-last">Legal last name</Label><Input id="e-last" className="h-11" value={edit.last_name} onChange={(e) => setEdit((s) => ({ ...s, last_name: e.target.value }))} /></div>
              <div className="space-y-1"><Label htmlFor="e-email">Email</Label><Input id="e-email" type="email" className="h-11" value={edit.email} onChange={(e) => setEdit((s) => ({ ...s, email: e.target.value }))} /><EmailTypoHint value={edit.email} onAccept={(n) => setEdit((s) => ({ ...s, email: n }))} /></div>
              <div className="space-y-1"><Label htmlFor="e-phone">Mobile</Label><Input id="e-phone" type="tel" className="h-11" value={edit.phone} onChange={(e) => setEdit((s) => ({ ...s, phone: maskUsPhoneInput(e.target.value) }))} /></div>
              <div className="space-y-1"><Label htmlFor="e-npn">NPN</Label><Input id="e-npn" inputMode="numeric" className="h-11" value={edit.npn} aria-describedby={editing.application_npn ? "e-npn-source" : undefined} onChange={(e) => setEdit((s) => ({ ...s, npn: e.target.value.replace(/[^0-9]/g, "").slice(0, 10) }))} />{editing.application_npn && <p id="e-npn-source" className="text-xs text-muted-foreground">From their application. Check it at nipr.com before you save.</p>}</div>
              </>}
              <div className="space-y-1"><Label htmlFor="e-comp">New Ethos comp</Label><select id="e-comp" className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm" value={edit.comp_pct} onChange={(e) => setEdit((s) => ({ ...s, comp_pct: e.target.value }))}><option value="">Keep {editing.comp_pct != null ? `${editing.comp_pct}%` : "(not set)"}</option>{options.map((o) => <option key={o.pct} value={o.pct}>{o.label}</option>)}</select></div>
              <div className="space-y-1 sm:col-span-2"><Label htmlFor="e-reason">Reason</Label><Input id="e-reason" className="h-11" placeholder="Required for a comp change" aria-required={compChanged} value={edit.reason} onChange={(e) => setEdit((s) => ({ ...s, reason: e.target.value }))} /></div>
            </div>
            {editProblem ? <p role="alert" className="text-sm text-destructive">{editProblem.text}{editProblem.suggestion ? <> Did you mean <button type="button" className="underline" onClick={() => setEdit((s) => ({ ...s, email: editProblem.suggestion as string }))}>{editProblem.suggestion}</button>?</> : null}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-11" disabled={editBusy} onClick={() => setEditing(null)}>Cancel</Button>
              <Button type="button" className="h-11" disabled={editBusy} onClick={() => void saveEdit()}>
                {editBusy ? "Saving…" : editMode === "comp" ? "Save comp change" : "Save & send update"}
              </Button>
            </DialogFooter>
          </DialogContent>}
        </Dialog>
      </GlassCard>
    </div>
  );
}
