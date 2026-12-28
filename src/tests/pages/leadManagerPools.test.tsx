/**
 * Lead Manager: every pool filters the same way, tiers explain themselves, and untouched leads can be taken back
 * (MP-LEAD-MANAGER-RM, 2026-11-24).
 *
 * Sam: "for all categories I should have the same options like filtering through state ... a description of each
 * lead type A, B, C, D ... move leads out of inboxes and remove them from people who aren't working them."
 * Before this the state and age filters existed on the Marketing pool only, the tier meanings sat behind an info
 * icon, and the only way to take leads back was pack by pack.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  signed: [] as string[],
  invoked: [] as Array<{ fn: string; body: unknown }>,
  recent: [] as Array<Record<string, unknown>>,
  packRows: [] as Array<Record<string, unknown>>,
  isAdmin: false,
  assignment: vi.fn(),
  roster: vi.fn(),
  preview: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "manager-a" }, isAdmin: db.isAdmin, isLoading: false }) }));
vi.mock("@/integrations/supabase/client", () => {
  const rpc = (fn: string, args?: Record<string, unknown>) => {
    db.calls.push({ fn, args: args ?? {} });
    const ok = (data: unknown) => Promise.resolve({ data, error: null });
    switch (fn) {
      case "combined_service_call_list":
        return ok([
          { key: "P-1", name: "Fixture Active", address: "123 Fixture Lane, Phoenix, AZ 85001", email: "fixture@example.org", addressSource: "Bookings", status: "In-Force", source: "carrier", product: "Fixture Product", phone: "6025550100", doNotCall: false, asOf: "2026-12-21", lastDraft: "12/15/2026", canViewDetails: true, monthlyPremium: "84.12", annualPremium: "$1,009.44" },
          { key: "P-2", name: "Fixture Held", address: "Private street", email: "private@example.org", status: "Lapsed", source: "carrier", phone: null, doNotCall: true, monthlyPremium: "99.99", annualPremium: "1199.88", asOf: "2026-12-21" },
          { key: "P-3", name: "Fixture Pending", status: "Issued, Not Paid", source: "galaxy", phone: null, canViewDetails: true, asOf: "2026-12-21" },
        ]);
      case "combined_service_policy_detail":
        return ok({ "Writing agent": "Fixture Writer", "Issue date": "12/20/2026", "Beneficiary (Galaxy)": "Fixture Beneficiary", "Scheduled draft day (Galaxy)": 12, "Bank account (Galaxy)": "Ending in 1234", "Client recording call ID": "fixture-call" });
      case "combined_client_identity_reveal":
        return ok({ onFile: true, ssn: "123456789", routing: "021000021", account: "0012345678", bankName: "Fixture Bank", accountType: "Checking" });
      case "combined_client_identity_save":
        return ok({ saved: ["ssn", "routing", "account"] });
      case "lead_manager_contact_inventory":
        return ok([{ contact_key: "contact-1", first_name: "Fixture", last_name: "Client", phone: "5555550100", email: null, city: null, state: null, sources: ["Combined book"], policy_number: "HIDDEN", annual_premium: 88 }]);
      case "lead_pool_tiles":
        return ok({ marketing: { total: 195000, by_tier: { A: 70000, B: 39000, C: 65000, D: 20000 } }, dialer: { total: 380000, by_tier: { pos: 427, A: 1300, B: 430, F: 220000, C: 120000, D: 38000 } }, rewrite: { total: 213, by_tier: { S: 157 } }, winback: { total: 190, by_tier: { A: 62 } } });
      case "lead_pool_counts":
        return { abortSignal: (signal: AbortSignal) => db.preview(signal) ?? ok({ total: 1234, by_tier: { A: 10, F: 900 }, under_9mo: 0, dnc_excluded: 3, resold_excluded: 0, in_bundle_excluded: 0, sample: [], as_of: "2026-11-24T00:20:00Z" }) };
      case "lead_pos_carriers": return ok([{ value: "americo", label: "Americo" }]);
      case "lead_pool_assign": return db.assignment() ?? ok({ bundle_id: "00000000-0000-4000-8000-000000000001", items: 100, agent: "Chudi" });
      case "lead_bundle_recent": return ok(db.recent);
      case "lead_bundle_export_detail": return ok(db.packRows);
      case "lead_pool_facets":
        return ok(args?.p_source === "dialer"
          ? { states: [{ k: "TX", n: 45000 }, { k: "FL", n: 30000 }], no_state: 12, campaigns: [{ k: "POS", n: 600 }, { k: "Veterans-A", n: 11000 }] }
          : { states: [{ k: "TX", n: 20000 }], no_state: 0, campaigns: [] });
      case "lead_assignable_agents":
        return db.roster() ?? ok([{ user_id: "u-chudi", agent_id: "a-1", display_name: "Chudi", subagency: null, is_live: true }, { user_id: "u-danon", agent_id: "a-2", display_name: "Danon", subagency: null, is_live: true }]);
      case "lead_holder_board":
        return ok([
          { user_id: "u-danon", name: "Danon", packs: 3, live_leads: 133, unworked: 130, worked: 3, follow_ups: 1, sold: 0, oldest_unworked_at: "2026-11-10T16:00:00Z", last_worked_at: "2026-11-17T17:00:00Z", last_sign_in_at: "2026-11-20T17:00:00Z", recordings: 0, paused: false },
          { user_id: "u-chudi", name: "Chudi", packs: 1, live_leads: 40, unworked: 0, worked: 40, follow_ups: 5, sold: 2, oldest_unworked_at: null, last_worked_at: "2026-11-23T17:00:00Z", last_sign_in_at: "2026-11-23T15:00:00Z", recordings: 4, paused: false },
        ]);
      case "lead_pull_back":
        return ok({ pulled: 130, shared_packs_revoked: 0, paused: true });
      case "lead_recordings_recent":
        return ok([{ id: "r-1", created_at: "2026-11-23T20:00:00Z", path: "callcenter/2026-11-23/a.webm", summary: "Wants a call back Friday", sentiment: "positive", agent: "Chudi", lead_name: "Paul Smith", state: "OR", tier: "F", status: "callback" }]);
      default:
        return ok([]);
    }
  };
  return {
    supabase: {
      rpc,
      auth: {
        getSession: () => Promise.resolve({ data: { session: { expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
        refreshSession: () => Promise.resolve({ data: {}, error: null }),
      },
      storage: { from: () => ({ createSignedUrl: (path: string) => { db.signed.push(path); return Promise.resolve({ data: { signedUrl: `https://signed.example/${path}` }, error: null }); } }) },
      functions: { invoke: (fn: string, options: { body: unknown }) => {
        db.invoked.push({ fn, body: options.body });
        return Promise.resolve({ data: { signedUrl: "https://signed.example/verified-recording.webm", expiresInSeconds: 900 }, error: null });
      } },
    },
  };
});

import LeadManager from "@/pages/LeadManager";

function loadPreview() {
  fireEvent.click(screen.getByRole("button", { name: "Load exact preview" }));
}

async function pickChudi() {
  fireEvent.click(await screen.findByRole("combobox", { name: /Pick an agent/ }));
  fireEvent.click(await screen.findByRole("option", { name: "Chudi" }));
}

function renderPage(entry = "/dashboard/lead-manager") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={[entry]}><LeadManager /></MemoryRouter></QueryClientProvider>);
}
const lastCounts = () => [...db.calls].reverse().find((c) => c.fn === "lead_pool_counts");

describe("Lead Manager pools", () => {
  beforeAll(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  });
  afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  beforeEach(() => { db.calls.length = 0; db.signed.length = 0; db.invoked.length = 0; db.recent = []; db.packRows = []; db.isAdmin = false; db.assignment.mockReset(); db.roster.mockReset(); db.preview.mockReset(); vi.mocked(HTMLMediaElement.prototype.play).mockClear(); localStorage.clear(); });

  it("loads inventory navigation without running the exact assignment preview until requested", async () => {
    renderPage();
    const preview = await screen.findByRole("button", { name: "Load exact preview" });
    expect(db.calls.map(c => c.fn)).not.toContain("lead_bundle_recent");
    expect(db.calls.map(c => c.fn)).not.toContain("lead_recordings_recent");
    expect(db.calls.map(c => c.fn)).not.toContain("lead_closers_leaderboard");
    await waitFor(() => expect(db.calls.some((c) => c.fn === "lead_pool_tiles")).toBe(true));
    expect(db.calls.some((c) => c.fn === "lead_pool_counts")).toBe(false);
    fireEvent.click(preview);
    await waitFor(() => expect(lastCounts()?.args).toMatchObject({
      p_source: "marketing", p_filters: { exclude_dnc: true, exclude_resold: true, sort: "tier" },
    }));
    expect(await screen.findByText("1,234")).toBeInTheDocument();
    const snapshot = screen.getByTestId("pool-snapshot-age");
    expect(snapshot).toHaveTextContent(/The full inventory rebuild runs overnight/);
    expect(within(snapshot).getByText(/Nov 23, 2026.*5:20 PM Arizona time/)).toHaveAttribute("datetime", "2026-11-24T00:20:00Z");
  });

  it("keeps the drop draft when visiting History and back", async () => {
    renderPage();
    await pickChudi();
    fireEvent.change(screen.getByLabelText("Pack size"), { target: { value: "150" } });
    fireEvent.click(screen.getByRole("link", { name: "History" }));
    expect(screen.getByRole("link", { name: "History" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("button", { name: /Drop up to/ })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Drop leads" }));
    expect(screen.getByRole("button", { name: /Drop up to 150 into Chudi/ })).toBeEnabled();
  });

  it("loads only the selected workspace on a History deep link", async () => {
    renderPage("/dashboard/lead-manager?view=history");
    expect(await screen.findByText("No recent drops.")).toBeVisible();
    expect(db.calls.map(({ fn }) => fn)).toEqual(["lead_bundle_recent"]);
  });

  it("removes a picked agent when a refresh returns an empty eligible roster", async () => {
    renderPage();
    await pickChudi();
    expect(screen.getByRole("button", { name: /Drop up to .*Chudi/ })).toBeEnabled();
    db.roster.mockResolvedValue({ data: [], error: null });
    fireEvent.click(screen.getByRole("button", { name: "Refresh agent list" }));
    expect(await screen.findByText("No agents are currently eligible to receive leads.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Drop leads" })).toBeDisabled();
    expect(localStorage.getItem("lead-agent-roster-v2:all:manager-a")).toBe("[]");
    fireEvent.click(screen.getByRole("combobox", { name: /Pick an agent/ }));
    expect(screen.queryByRole("option", { name: "Chudi" })).toBeNull();
  });

  it("opens separate Readymode and policy-info POS queues with the matching server filters", async () => {
    renderPage();
    fireEvent.click(screen.getByText("Lead type shortcuts"));
    fireEvent.click(screen.getByRole("button", { name: "Readymode POS" }));
    loadPreview();
    await waitFor(() => expect(db.calls).toContainEqual(expect.objectContaining({
      fn: "lead_pool_counts", args: expect.objectContaining({ p_source: "dialer", p_filters: expect.objectContaining({ tiers: ["pos"] }) }),
    })));
    fireEvent.click(screen.getByRole("button", { name: "Policy-info POS" }));
    loadPreview();
    await waitFor(() => expect(db.calls).toContainEqual(expect.objectContaining({
      fn: "lead_pool_counts", args: expect.objectContaining({ p_source: "marketing", p_filters: expect.objectContaining({ require_flags: ["pos_inventory"], sort: "departed" }) }),
    })));
    await screen.findByRole("option", { name: "Americo" });
    fireEvent.change(screen.getByLabelText("Reported policy carrier"), { target: { value: "pos_carrier:americo" } });
    loadPreview();
    await waitFor(() => expect(db.calls).toContainEqual(expect.objectContaining({
      fn: "lead_pool_counts", args: expect.objectContaining({ p_source: "marketing", p_filters: expect.objectContaining({ require_flags: ["pos_inventory", "pos_carrier:americo"] }) }),
    })));
    fireEvent.change(screen.getByRole("combobox", { name: "Policy age" }), { target: { value: "pos_age:9mo_plus" } });
    loadPreview();
    await waitFor(() => expect(db.calls).toContainEqual(expect.objectContaining({
      fn: "lead_pool_counts", args: expect.objectContaining({ p_source: "marketing", p_filters: expect.objectContaining({ require_flags: ["pos_inventory", "pos_carrier:americo", "pos_age:9mo_plus"], sort: "departed" }) }),
    })));
  });

  it("drops chargeback policyholders from their own choice, with the ready count on screen", async () => {
    renderPage();
    await pickChudi();
    fireEvent.click(screen.getByRole("button", { name: "Chargebacks" }));
    expect(screen.getByRole("button", { name: "Chargebacks" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Policy-info POS" })).toHaveAttribute("aria-pressed", "false");
    // The count loads by itself: no preview button to press.
    await waitFor(() => expect(lastCounts()?.args).toMatchObject({ p_source: "marketing", p_filters: { require_flags: ["chargeback"] } }));
    expect(await screen.findByText("1,234 chargeback policyholders ready to drop.")).toBeVisible();
    const before = db.calls.filter((c) => c.fn === "lead_pool_counts").length;
    fireEvent.click(screen.getByRole("button", { name: /Drop up to 100 into Chudi/ }));
    await waitFor(() => expect(db.calls.find((c) => c.fn === "lead_pool_assign")?.args).toMatchObject({
      p_source: "marketing", p_filters: { require_flags: ["chargeback"] }, p_agent_user_id: "u-chudi",
    }));
    await waitFor(() => expect(db.calls.filter((c) => c.fn === "lead_pool_counts").length).toBeGreaterThan(before));
    fireEvent.click(screen.getByRole("button", { name: "Policy-info POS" }));
    expect(screen.queryByText(/chargeback policyholders ready/)).toBeNull();
  });

  it("jumps from the chargeback cards to the chargeback drop", async () => {
    renderPage("/dashboard/lead-manager?view=chargebacks");
    fireEvent.click(await screen.findByRole("link", { name: "Drop chargebacks" }));
    expect(await screen.findByRole("button", { name: "Chargebacks" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(lastCounts()?.args.p_filters).toMatchObject({ require_flags: ["chargeback"] }));
  });

  it("uses the visible policy-standing filter in the exact preview", async () => {
    renderPage();
    fireEvent.change(screen.getByRole("combobox", { name: "Policy standing" }), { target: { value: "current_client" } });
    loadPreview();
    await waitFor(() => expect(lastCounts()?.args.p_filters).toMatchObject({
      policy_standing: "current_client", hold: "current_client",
    }));
    expect(screen.getByText("Matching records")).toBeInTheDocument();
  });

  it("filters Combined servicing calls and suppresses the call link for DNC", async () => {
    db.isAdmin = true;
    renderPage();
    fireEvent.click(screen.getByRole("link", { name: "Combined Calls" }));
    expect(await screen.findByText("Fixture Active")).toBeVisible();
    expect(screen.getByText("12/15/2026")).toBeVisible();
    expect(screen.getByText(/123 Fixture Lane/)).toBeVisible();
    expect(screen.getByText("Matched from Bookings")).toBeVisible();
    expect(screen.getByText("fixture@example.org")).toBeVisible();
    expect(screen.queryByText(/Private street|private@example.org/)).toBeNull();
    expect(screen.getByText("Street address unavailable")).toBeVisible();
    expect(screen.getByText("$84.12")).toBeVisible();
    expect(screen.getByText("$1,009.44")).toBeVisible();
    expect(screen.queryByText("$99.99")).toBeNull();
    const pendingRow = screen.getByText("Fixture Pending").closest("li")!;
    expect(within(pendingRow).getAllByText("Unavailable", { exact: true })).toHaveLength(3);
    expect(screen.getByText("0 policy call links opened this session")).toBeVisible();
    expect(screen.getByRole("link", { name: /Call .*0100/ })).toHaveAttribute("href", expect.stringContaining("16025550100"));
    expect(db.calls.some(call => call.fn === "combined_service_policy_detail")).toBe(false);
    fireEvent.click(within(screen.getByText("Fixture Active").closest("li")!).getByRole("button", { name: "Policy details" }));
    expect(await screen.findByText("Fixture Writer")).toBeVisible();
    expect(screen.getByText("Fixture Beneficiary")).toBeVisible();
    expect(screen.getByText("Ending in 1234")).toBeVisible();
    expect(screen.getByText("No verified match")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open client call transcript" })).toHaveAttribute("href", "/dashboard/recordings?view=team&call=fixture-call");
    expect(db.calls).toContainEqual({ fn: "combined_service_policy_detail", args: { p_policy_number: "P-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Lapsed (1)" }));
    expect(screen.getByText("Fixture Held")).toBeVisible();
    expect(screen.getByText("Do not call")).toBeVisible();
    expect(screen.queryByRole("link", { name: /Call .*0100/ })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Record source" }), { target: { value: "galaxy" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Policy status" }), { target: { value: "Issued, Not Paid" } });
    expect(screen.getByText("Fixture Pending")).toBeVisible();
    expect(screen.queryByText("Fixture Held")).toBeNull();
  });

  it("lets the owner type in a client's Social Security and bank, then pull the full numbers back up", async () => {
    db.isAdmin = true;
    renderPage();
    fireEvent.click(screen.getByRole("link", { name: "Combined Calls" }));
    fireEvent.click(within((await screen.findByText("Fixture Active")).closest("li")!).getByRole("button", { name: "Policy details" }));
    const panel = await screen.findByRole("region", { name: "Social Security and bank" });
    expect(screen.queryByText("123-45-6789")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Add or change" }));
    fireEvent.change(within(panel).getByLabelText("Social Security number"), { target: { value: "123-45-6789" } });
    fireEvent.change(within(panel).getByLabelText("Routing number"), { target: { value: "021000021" } });
    fireEvent.change(within(panel).getByLabelText("Account number"), { target: { value: "0012345678" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(db.calls).toContainEqual({ fn: "combined_client_identity_save", args: { p_policy_number: "P-1", p_ssn: "123-45-6789", p_routing: "021000021", p_account: "0012345678" } }));
    await waitFor(() => expect(within(panel).queryByLabelText("Social Security number")).toBeNull());
    fireEvent.click(within(panel).getByRole("button", { name: "Show full numbers" }));
    expect(await within(panel).findByText("123-45-6789")).toBeVisible();
    expect(within(panel).getByText("021000021")).toBeVisible();
    expect(within(panel).getByText("0012345678")).toBeVisible();
    expect(within(panel).getByText("Fixture Bank · Checking")).toBeVisible();
    fireEvent.click(within(panel).getByRole("button", { name: "Hide numbers" }));
    expect(within(panel).queryByText("123-45-6789")).toBeNull();
  });

  it("shows definitions on demand for the pool on screen", async () => {
    renderPage();
    fireEvent.click(screen.getByText("What the tiers mean"));
    const legend = await screen.findByTestId("tier-legend");
    expect(within(legend).getByText(/A-list purchased lead/)).toBeTruthy();
    expect(within(legend).getAllByRole("listitem")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: /Dialer/ }));
    await waitFor(() => expect(within(screen.getByTestId("tier-legend")).getByText(/never called yet/)).toBeTruthy());
    const dialer = within(screen.getByTestId("tier-legend")).getAllByRole("listitem").map((li) => li.textContent ?? "");
    expect(dialer).toHaveLength(6);
    expect(dialer.some((t) => t.startsWith("POS"))).toBe(true);
    expect(dialer.some((t) => t.startsWith("Fresh"))).toBe(true);
  });

  it("offers the state and age filters on every pool, and the campaign filter where the pool has campaigns", async () => {
    renderPage();
    await screen.findByTestId("tier-legend");
    for (const pool of ["Marketing", "Dialer", "Re-write pile", "Win-back"]) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(pool) }));
      expect(screen.getByRole("combobox", { name: "States" })).toBeTruthy();
      expect(screen.getAllByPlaceholderText("Any")).toHaveLength(2);
    }
    expect(screen.queryByRole("combobox", { name: "Campaigns" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Dialer/ }));
    expect(await screen.findByRole("combobox", { name: "Campaigns" })).toBeTruthy();
  });

  it("sends an age filter typed on the Dialer pool to the server (it used to be dropped off Marketing)", async () => {
    renderPage();
    await screen.findByTestId("tier-legend");
    fireEvent.click(screen.getByRole("button", { name: /Dialer/ }));
    fireEvent.change(screen.getAllByPlaceholderText("Any")[0], { target: { value: "50" } });
    loadPreview();
    await waitFor(() => {
      const c = lastCounts();
      expect(c?.args.p_source).toBe("dialer");
      expect((c?.args.p_filters as Record<string, unknown>).min_age).toBe(50);
    }, { timeout: 2500 });
  });

  it("lists who is sitting on untouched leads, worst first, and takes them back only after a second tap", async () => {
    renderPage("/dashboard/lead-manager?view=work");
    fireEvent.click(screen.getByRole("link", { name: "Assigned leads" }));
    const board = await screen.findByTestId("holder-board");
    expect(db.calls.some((c) => c.fn === "lead_bundle_recent" || c.fn === "lead_pool_counts")).toBe(false);
    const rows = await within(board).findAllByTestId("holder-row");
    // Chudi has touched everything, so only Danon is listed until "show everyone" is tapped
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("Danon");
    expect(rows[0].textContent).toContain("130 untouched of 133");
    fireEvent.click(within(rows[0]).getByRole("button", { name: /Take back 130 untouched/ }));
    expect(db.calls.some((c) => c.fn === "lead_pull_back")).toBe(false);
    fireEvent.click(within(rows[0]).getByRole("button", { name: /Yes, take back 130/ }));
    await waitFor(() => expect(db.calls.find((c) => c.fn === "lead_pull_back")?.args).toEqual({ p_user: "u-danon", p_pause: true }));
    fireEvent.click(within(board).getByRole("button", { name: /Show everyone holding leads \(2\)/ }));
    expect(within(board).getAllByTestId("holder-row")).toHaveLength(2);
  });

  it("lists calls recorded from lead cards and opens one through a signed link", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("link", { name: "History" }));
    fireEvent.click(screen.getByRole("button", { name: "Call recordings" }));
    const card = await screen.findByTestId("lead-recordings");
    expect(await within(card).findByText(/Wants a call back Friday/)).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: /Play/ }));
    await waitFor(() => expect(db.invoked).toEqual([{ fn: "lead-recording-url", body: { recordingId: "r-1" } }]));
    expect(db.signed).toEqual([]);
    const audio = await screen.findByLabelText("Call recording");
    fireEvent.loadedMetadata(audio);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it("sends current filters immediately, even after a zero-match preview of different filters", async () => {
    db.preview.mockResolvedValue({ data: { total: 0, by_tier: {}, sample: [] }, error: null });
    renderPage();
    await pickChudi();
    expect(db.preview).not.toHaveBeenCalled();
    loadPreview();
    await screen.findByText("No assignable leads match these filters.");
    fireEvent.click(screen.getByRole("button", { name: /Work history and source filters/ }));
    fireEvent.change(screen.getByLabelText("Last caller"), { target: { value: "Caller One" } });
    fireEvent.change(screen.getByLabelText("Minimum attempts"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Callback due by"), { target: { value: "2026-11-24" } });
    expect(screen.queryByText("No assignable leads match these filters.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Drop up to 100 into Chudi/ }));
    await screen.findByText("100 leads delivered to Chudi’s My Leads.");
    expect(db.preview).toHaveBeenCalledTimes(1);
    expect(db.calls.find((call) => call.fn === "lead_pool_assign")?.args).toEqual({
      p_agent_user_id: "u-chudi", p_source: "marketing", p_limit: 100, p_name: null, p_note: null,
      p_filters: { caller: "Caller One", min_attempts: 2, callback_before: "2026-11-24", exclude_dnc: true, exclude_resold: true, sort: "tier" },
    });
    fireEvent.click(screen.getByRole("link", { name: "Inventory" }));
    expect(screen.getByRole("link", { name: "Import consumers" })).toHaveAttribute("href", "/dashboard/consumer-import");
    expect(screen.queryByRole("link", { name: "Policy review leads" })).toBeNull();
    expect(screen.queryByText("Hold back Do-Not-Call")).toBeNull();
  });

  it("cancels a slow optional preview when the manager drops a pack", async () => {
    db.preview.mockImplementation((signal: AbortSignal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    renderPage();
    await pickChudi();
    loadPreview();
    expect(await screen.findByText("Updating the matching leads preview…")).toBeInTheDocument();
    const signal: AbortSignal = db.preview.mock.calls[0][0];
    fireEvent.click(screen.getByRole("button", { name: /Drop up to 100 into Chudi/ }));
    await screen.findByText("100 leads delivered to Chudi’s My Leads.");
    expect(signal.aborted).toBe(true);
  });

  it("says how many leads a drop took back from packs nobody called", async () => {
    db.assignment.mockReturnValue(Promise.resolve({ data: { bundle_id: "00000000-0000-4000-8000-000000000001", items: 100, reclaimed: 60, agent_user_id: "u-chudi", agent: "Chudi" }, error: null }));
    renderPage();
    loadPreview();
    await pickChudi();
    fireEvent.click(await screen.findByRole("button", { name: /Drop up to 100 into Chudi/ }));
    await screen.findByText("100 leads delivered to Chudi’s My Leads. 60 came from packs where nobody had called them.");
  });

  it("delivers a partial pack with a failed preview and keeps rapid taps to one write", async () => {
    db.preview.mockResolvedValue({ data: null, error: { message: "Count timed out" } });
    let finish!: (result: unknown) => void;
    db.assignment.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    renderPage();
    loadPreview();
    await screen.findByRole("alert");
    await pickChudi();
    const drop = screen.getByRole("button", { name: /Drop up to 100 into Chudi/ });
    fireEvent.click(drop);
    fireEvent.click(drop);
    await waitFor(() => expect(db.assignment).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "Dropping…" })).toBeDisabled();
    finish({ data: { bundle_id: "00000000-0000-4000-8000-000000000001", items: 7, agent_user_id: "u-chudi", agent: "Chudi" }, error: null });
    await screen.findByText("7 leads delivered to Chudi’s My Leads.");
    expect(db.assignment).toHaveBeenCalledTimes(1);
  });

  it.each([
    { data: null, error: null },
    { data: { agent: "Chudi", items: 100 }, error: null },
    { data: { bundle_id: "wrong", agent: "Chudi", items: 1 }, error: null },
    { data: { bundle_id: "00000000-0000-4000-8000-000000000001", agent: "Chudi", items: 0 }, error: null },
    { data: { bundle_id: "00000000-0000-4000-8000-000000000001", agent: "Chudi", agent_user_id: "u-danon", items: 1 }, error: null },
    { data: { bundle_id: "00000000-0000-4000-8000-000000000001", agent: "Danon", items: 1 }, error: null },
    { data: null, error: { message: "Failed to fetch", code: "" } },
  ])("opens recent drops and requires a new selection after an unconfirmed result %#", async (result) => {
    db.assignment.mockResolvedValue(result);
    renderPage();
    await pickChudi();
    fireEvent.click(screen.getByRole("button", { name: /Drop up to 100 into Chudi/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check Recent drops before sending another pack");
    expect(screen.getByRole("button", { name: "Drop leads" })).toBeDisabled();
    expect(screen.queryByText(/delivered to Chudi/)).toBeNull();
    expect(db.assignment).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("link", { name: "Open recent drops" }));
    await waitFor(() => expect(db.calls.some(call => call.fn === "lead_bundle_recent")).toBe(true));
  });

  it("checks inventory after an empty drop and pauses the same filters until stock is available", async () => {
    db.assignment.mockResolvedValue({ data: null, error: { code: "22023", message: "No assignable leads remain for these filters." } });
    const counts = { total: 0, by_tier: {}, sample: [], review_excluded: 106 };
    db.preview.mockResolvedValueOnce({ data: counts, error: null })
      .mockResolvedValueOnce({ data: { ...counts, total: 5 }, error: null });
    renderPage();
    await pickChudi();
    const drop = screen.getByRole("button", { name: /Drop up to 100 into Chudi/ });
    fireEvent.click(drop);
    expect(await screen.findByText(/106 awaiting import review/)).toBeVisible();
    expect(drop).toBeDisabled();
    fireEvent.click(drop);
    expect(db.assignment).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Recheck availability" }));
    await waitFor(() => expect(drop).toBeEnabled());
    expect(db.preview).toHaveBeenCalledTimes(2);
    expect(db.assignment).toHaveBeenCalledTimes(1);
  });

  it("points an empty pool at the agents holding its leads, and stays quiet when none are in packs", async () => {
    db.assignment.mockResolvedValue({ data: null, error: { code: "22023", message: "No assignable leads remain for these filters." } });
    const counts = { total: 0, by_tier: {}, sample: [], in_bundle_excluded: 1494 };
    db.preview.mockResolvedValueOnce({ data: counts, error: null })
      .mockResolvedValueOnce({ data: { ...counts, in_bundle_excluded: 0 }, error: null });
    renderPage();
    await pickChudi();
    fireEvent.click(screen.getByRole("button", { name: /Drop up to 100 into Chudi/ }));
    expect((await screen.findAllByText(/1,494 matching leads are already in agents’ packs/))[0]).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Recheck availability" }));
    await waitFor(() => expect(screen.queryByText(/already in agents’ packs/)).toBeNull());
    db.preview.mockResolvedValueOnce({ data: counts, error: null });
    fireEvent.click(screen.getByRole("button", { name: "Recheck availability" }));
    fireEvent.click((await screen.findAllByRole("link", { name: "See who is holding untouched leads" }))[0]);
    expect(await screen.findByTestId("holder-board")).toBeVisible();
  });

  it("keeps an empty, fractional, or over-limit pack from being sent", async () => {
    renderPage();
    await pickChudi();
    for (const value of ["", "1.5", "5001"]) {
      fireEvent.change(screen.getByLabelText("Pack size"), { target: { value } });
      expect(screen.getByRole("button", { name: "Drop leads" })).toBeDisabled();
      expect(screen.getByRole("alert")).toHaveTextContent("Enter a whole number from 1 to 5,000.");
    }
    fireEvent.change(screen.getByLabelText("Pack size"), { target: { value: "25" } });
    expect(screen.getByRole("button", { name: /Drop up to 25 into Chudi/ })).toBeEnabled();
    expect(db.assignment).not.toHaveBeenCalled();
    expect(db.preview).not.toHaveBeenCalled();
  });

  it("shows admins searchable contact information without policy details", async () => {
    db.isAdmin = true;
    renderPage();
    fireEvent.click(screen.getByRole("link", { name: "Inventory" }));
    expect(await screen.findByText("Fixture Client")).toBeVisible();
    expect(screen.getByText("1 contact")).toBeVisible();
    expect(screen.queryByText(/HIDDEN|annual premium|face amount/i)).toBeNull();
    expect(screen.queryByRole("link", { name: "Policy review leads" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search inventory contacts" }), { target: { value: "missing" } });
    expect(screen.getByText("No matching contacts.")).toBeVisible();
  });

  it("blocks assignment for invalid ranges and restores the default preview with Reset filters", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("combobox", { name: /Pick an agent/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Chudi" }));
    const drop = await screen.findByRole("button", { name: /Drop up to 100 into Chudi/ });
    await waitFor(() => expect(drop).not.toBeDisabled());
    fireEvent.change(screen.getByLabelText("Min age"), { target: { value: "65" } });
    fireEvent.change(screen.getByLabelText("Max age"), { target: { value: "40" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Minimum age cannot exceed maximum age.");
    expect(drop).toBeDisabled();
    fireEvent.click(drop);
    expect(db.calls.some((call) => call.fn === "lead_pool_assign")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(drop).not.toBeDisabled());
    expect(screen.getByLabelText("Min age")).toHaveValue(null);
    loadPreview();
    await waitFor(() => expect(lastCounts()?.args.p_filters).toEqual({ exclude_dnc: true, exclude_resold: true, sort: "tier" }));
  });

  it("lets pack details reach leads beyond the former 100-row cap and search formatted phones", async () => {
    db.recent = [{ bundle_id: "pack-1", name: "Large test pack", created_at: "2026-11-25T12:00:00Z", archived_at: null,
      live_items: 105, sold: 0, under_9mo: 0, resold: false, worked: 0, dialed: 0, last_worked_at: null, holders: [] }];
    db.packRows = Array.from({ length: 105 }, (_, i) => ({ first_name: `Contact ${i + 1}`, last_name: "Test", phone10: `602555${String(i + 1).padStart(4, "0")}`, state: "AZ" }));
    renderPage();
    fireEvent.click(screen.getByRole("link", { name: "History" }));
    fireEvent.click(await screen.findByRole("button", { name: "Details" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("heading", { name: "Contact 1 Test" });
    for (let page = 0; page < 4; page += 1) fireEvent.click(within(dialog).getByRole("button", { name: "Next pack details page" }));
    expect(within(dialog).getByRole("heading", { name: "Contact 105 Test" })).toBeTruthy();
    expect(within(dialog).getAllByRole("heading", { level: 3 })).toHaveLength(5);
    fireEvent.change(within(dialog).getByLabelText("Search pack details"), { target: { value: "+1 (602) 555-0002" } });
    expect(within(dialog).getByRole("heading", { name: "Contact 2 Test" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear search pack details" }));
    await waitFor(() => expect(within(dialog).getByRole("heading", { name: "Contact 1 Test" })).toBeTruthy());
  });

});
