import "@testing-library/jest-dom/vitest";
/**
 * My Leads work list (2026-11-19).
 *
 * Measured the day this shipped: 656 leads were in agents' hands and 420 had never been touched. The list drew every
 * lead with all eight result buttons open, so a phone showed two leads per screen. Now each lead is one line, one
 * lead at a time shows its result buttons, a recorded result opens the next lead, call backs come first, and a pack
 * can always be searched, filtered and paged without changing calling restrictions.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  seat: {ok:true, fresh:true, campaigns:[{id:"GXAZVET",on:true}]} as Record<string, unknown>,
  revealTimeout: false,
  revealError: null as unknown,
  leads: [] as Array<Record<string, unknown>>,
  logged: [] as Array<{ item: string; status: string }>,
  fetches: 0,
}));
// The list-cleared moment: which celebrations fired, and whether the test asks for reduced motion.
const fx = vi.hoisted(() => ({ celebrated: [] as string[], reduced: false }));

vi.mock("@/lib/celebrate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/celebrate")>()),
  celebrate: async (kind: string) => { fx.celebrated.push(kind); },
  prefersReducedMotion: () => fx.reduced,
}));
vi.mock("@/components/deals/SubmitDealDialog", () => ({
  SubmitDealDialog: ({autoOpen,initialClient}:{autoOpen:boolean;initialClient:{firstName:string}}) =>
    autoOpen ? <div role="dialog">Post for {initialClient.firstName}</div> : null,
}));
vi.mock("@/components/callcenter/CallCenterVoiceRecorder", () => ({ CallCenterVoiceRecorder: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args?: Record<string, unknown>) => {
      if (fn === "galaxy_my_dialer_leads") return Promise.resolve({ data: db.seat, error:null });
      if (fn === "my_lead_list") { db.fetches += 1; return Promise.resolve({ data: db.leads.map((l) => ({ ...l })), error: null }); }
      if (fn === "my_lead_reveal_phone") {
        if (db.revealError) return Promise.reject(db.revealError);
        return Promise.resolve(db.revealTimeout
          ? { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }
          : { data: { phone: "6025550103" }, error: null });
      }
      if (fn === "lead_bundle_item_log" || fn === "my_lead_schedule_outcome") {
        const item = String(args?.p_item), status = String(args?.p_status);
        db.logged.push({ item, status });
        const row = db.leads.find((l) => l.item_id === item);
        if (row) {
          row.status = status;
          if (fn === "my_lead_schedule_outcome") {
            row.attrs = { ...(row.attrs as Record<string, unknown>), callback_at: args?.p_callback_at };
          }
        }
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  },
}));

vi.mock("@/hooks/useAuth", () => ({useOptionalAuth: () => ({user:{id:"fixture-agent"}})}));
import { useAssignedDialQueue } from "@/lib/assignedDialQueue";
import MyLeads from "@/pages/MyLeads";

const lead = (n: number, over: Record<string, unknown> = {}) => ({
  item_id: `item-${n}`, bundle_id: "b-1", bundle_name: "Starter pack", bundle_note: null, format: "client_leads",
  phone10: `60255501${String(n).padStart(2, "0")}`, first_name: `Lead${n}`, last_name: "Test", email: null, state: "AZ",
  age: 60, quality_tier: "A", quality_reason: "Warm", attrs: { pool: "marketing" }, attempts: null, last_dialed_at: null,
  last_disposition: null, status: "new", status_note: null, status_at: null, granted_at: "2026-11-12T16:15:00Z",
  callable_now: true, callable_at: null, ...over,
});

function renderPage(path = "/dashboard/my-leads") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <MyLeads />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const rowNames = () => screen.getAllByTestId("lead-row").map((r) => r.textContent?.match(/Lead\d+/)?.[0]);
const openRows = () => screen.getAllByTestId("lead-row").filter((r) => r.getAttribute("data-open") === "true");

/** A fixed moment as the date picker shows it on this machine's clock. */
const localInput = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

describe("My Leads work list", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-27T18:00:00Z"));
    useAssignedDialQueue.getState().clear();
    db.logged.length = 0;
    db.fetches = 0;
    fx.celebrated = [];
    fx.reduced = false;
    db.seat = {ok:true, fresh:true, campaigns:[{id:"GXAZVET",on:true}]};
    db.leads = [lead(1), lead(2), lead(3)];
  });
  afterEach(() => vi.restoreAllMocks());

  it("says new numbers are paused, puts leads already called first and offers Sam, not a retry", async () => {
    db.leads = [lead(1), lead(2), lead(3, { status: "no_answer", attempts: 1, status_at: "2026-11-27T17:00:00Z" })];
    db.revealError = { code: "42501", message: "New leads are paused for review. Previously opened leads remain available for follow-up." };
    try {
      renderPage();
      await screen.findAllByTestId("lead-row");
      const lead1 = screen.getAllByTestId("lead-row").find((r) => r.textContent?.includes("Lead1"))!;
      fireEvent.click(within(lead1).getByTestId("lead-reveal-number"));
      const notice = await screen.findByTestId("new-numbers-paused");
      expect(notice).toHaveTextContent("New numbers are paused while Sam reviews your calls.");
      expect(notice).toHaveTextContent("The 1 you called before is now first in the list.");
      expect(within(notice).getByRole("link", { name: "Message Sam" })).toHaveAttribute("href", "/dashboard/help?tab=desk&need=new-numbers-paused");
      expect(rowNames()[0]).toBe("Lead3");
      expect(openRows()[0]).toHaveTextContent("Lead3");
      expect(screen.queryByText(/Lead access changed/)).not.toBeInTheDocument();
      // A lead already opened still opens, and that does not claim the pause is over.
      db.revealError = null;
      fireEvent.click(within(screen.getAllByTestId("lead-row")[0]).getByTestId("lead-reveal-number"));
      expect(await screen.findByTestId("lead-call-link")).toBeInTheDocument();
      expect(screen.getByTestId("new-numbers-paused")).toBeInTheDocument();
    } finally { db.revealError = null; }
  });

  it("a Call leads run during the pause takes only leads already opened", async () => {
    db.leads = [lead(1), lead(2), lead(3, { status: "no_answer", attempts: 1, status_at: "2026-11-27T17:00:00Z" })];
    db.revealError = { code: "42501", message: "New leads are paused for review. Previously opened leads remain available for follow-up." };
    try {
      renderPage();
      await screen.findAllByTestId("lead-row");
      const lead1 = screen.getAllByTestId("lead-row").find((r) => r.textContent?.includes("Lead1"))!;
      fireEvent.click(within(lead1).getByTestId("lead-reveal-number"));
      await screen.findByTestId("new-numbers-paused");
      db.revealError = null;
      fireEvent.click(await screen.findByRole("button", { name: /^(Call leads|Resume calls) \(1\)/ }));
      const work = await screen.findByTestId("call-workspace");
      expect(within(work).getByRole("heading", { level: 2 })).toHaveTextContent("Lead3");
    } finally { db.revealError = null; }
  });

  it("a lead that was really taken away still says so", async () => {
    db.revealError = { code: "42501", message: "This lead is no longer assigned to you." };
    try {
      renderPage();
      fireEvent.click((await screen.findAllByTestId("lead-reveal-number"))[0]);
      expect(await screen.findByText("Lead access changed. Refresh My Leads.")).toBeInTheDocument();
      expect(screen.queryByTestId("new-numbers-paused")).not.toBeInTheDocument();
    } finally { db.revealError = null; }
  });

  it("shows reported policy leverage even outside calling hours without enabling a call", async () => {
    db.leads = [lead(1, { callable_now: false, callable_at: "2026-11-28T15:00:00Z",
      attrs: { pool: "marketing", pos_source: "Americo", policy_monthly_premium: 49.99,
        policy_face_amount: null, policy_product: "Whole life" } })];
    renderPage();
    const row = await screen.findByTestId("lead-row");
    expect(row).toHaveTextContent("Reported policy · Americo");
    expect(row).toHaveTextContent("$49.99 monthly");
    expect(row).toHaveTextContent("Face amount not on file");
    expect(row).toHaveTextContent("Calling hours closed");
    expect(screen.queryByTestId("lead-reveal-number")).not.toBeInTheDocument();
  });

  it("queues only filtered, callable assigned leads, in policy sort order", async () => {
    db.leads = [
      lead(1,{attrs:{chargeback:true,policy_monthly_premium:80}}),
      lead(2,{attrs:{chargeback:true,policy_monthly_premium:160}}),
      lead(3,{attrs:{chargeback:true,policy_monthly_premium:200},callable_now:false}),
      lead(4,{attrs:{chargeback:true,policy_monthly_premium:300},status:"sold"}),
      lead(5,{attrs:{policy_monthly_premium:400}}),
    ];
    renderPage();
    fireEvent.change(await screen.findByLabelText("Sort policies"),{target:{value:"premium"}});
    fireEvent.change(screen.getByLabelText("Lead category"),{target:{value:"chargebacks"}});
    fireEvent.click(screen.getByRole("button",{name:"Dial these leads (2)"}));
    expect(useAssignedDialQueue.getState().queue).toMatchObject({userId:"fixture-agent",total:2,items:[{item_id:"item-2"},{item_id:"item-1"}]});
    expect(db.logged).toEqual([]);
  });

  it.each([{ok:false},{ok:true,fresh:true,campaigns:[]}])("keeps callable assigned leads available when the native line is unavailable", async (seat) => {
    db.seat=seat;
    db.leads=[lead(1,{callable_now:false}),lead(2),lead(3,{status:"do_not_call"})];
    renderPage();
    const call=await screen.findByRole("button",{name:"Call assigned leads (1)"});
    fireEvent.click(call);
    await waitFor(()=>expect(openRows()).toHaveLength(1));
    expect(openRows()[0]).toHaveTextContent("Lead2");
    expect(useAssignedDialQueue.getState().queue).toBeNull();
    expect(db.logged).toEqual([]);
    expect(within(openRows()[0]).getByRole("button",{name:"Reveal number to call"})).toBeEnabled();
  });

  it("orders assigned policies and isolates documented chargebacks", async () => {
    db.leads = [lead(1),lead(2,{attrs:{chargeback:true,policy_monthly_premium:90,policy_date:"2026-01-01"}}),
      lead(3,{attrs:{policy_monthly_premium:210,policy_date:"2026-09-20"}})];
    renderPage();
    const sort = await screen.findByLabelText("Sort policies");
    fireEvent.change(sort,{target:{value:"premium"}});
    expect(rowNames()).toEqual(["Lead3","Lead2","Lead1"]);
    fireEvent.change(sort,{target:{value:"old"}});
    expect(rowNames()).toEqual(["Lead2","Lead3","Lead1"]);
    fireEvent.change(screen.getByLabelText("Lead category"),{target:{value:"chargebacks"}});
    expect(rowNames()).toEqual(["Lead2"]);
  });

  it("goes to the required prior lead by itself, says what to tap, and invents no result", async () => {
    db.revealError = { code: "P0001", hint: "item-3", message: "Log a result for Lead3 before you open your next lead." };
    try {
      renderPage();
      fireEvent.click((await screen.findAllByTestId("lead-reveal-number"))[0]);
      // No second tap: the blocked reveal opens the lead the server is waiting on.
      await waitFor(() => expect(openRows()[0]).toHaveTextContent("Lead3"));
      expect(await screen.findByTestId("lead-result-owed")).toHaveTextContent("Tap what happened with Lead3. Your next lead opens right after.");
      // A blocked reveal must never leave a button that repeats the refused request.
      expect(screen.queryByText("Retry number reveal")).not.toBeInTheDocument();
      expect(db.logged).toEqual([]);
    } finally { db.revealError = null; }
  });

  it("puts the instruction itself on screen after a refused reveal, without a smooth scroll that can stop short", async () => {
    db.revealError = { code: "P0001", hint: "item-3", message: "Log a result for Lead3 before you open your next lead." };
    const original = Element.prototype.scrollIntoView;
    const calls: Array<{ target: string | null; options: unknown }> = [];
    Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
      calls.push({ target: this.getAttribute("data-testid"), options });
    } as typeof original;
    try {
      renderPage();
      fireEvent.click((await screen.findAllByTestId("lead-reveal-number"))[0]);
      await screen.findByTestId("lead-result-owed");
      await waitFor(() => expect(calls.at(-1)).toEqual({ target: "lead-result-owed", options: { behavior: "instant", block: "center" } }));
    } finally { Element.prototype.scrollIntoView = original; db.revealError = null; }
  });

  it("lets an agent who never called the owed lead call it from the instruction, and still asks for the result", async () => {
    db.revealError = { code: "P0001", hint: "item-3", message: "Log a result for Lead3 before you open your next lead." };
    try {
      renderPage();
      fireEvent.click((await screen.findAllByTestId("lead-reveal-number"))[0]);
      const call = await screen.findByTestId("lead-owed-call");
      db.revealError = null; // the server always reopens the owed lead itself
      fireEvent.click(within(call).getByRole("button", { name: "Reveal number to call" }));
      expect(await within(await screen.findByTestId("lead-owed-call")).findByTestId("lead-call-link")).toHaveAttribute("href", expect.stringContaining("6025550103"));
      expect(screen.getByTestId("lead-result-owed")).toHaveTextContent("Tap what happened with Lead3.");
      expect(screen.queryByText(/^Client file/)).not.toBeInTheDocument();
      expect(db.logged).toEqual([]);
    } finally { db.revealError = null; }
  });

  it("clears the instruction once that lead has a result", async () => {
    db.revealError = { code: "P0001", hint: "item-3", message: "Log a result for Lead3 before you open your next lead." };
    try {
      renderPage();
      fireEvent.click((await screen.findAllByTestId("lead-reveal-number"))[0]);
      await screen.findByTestId("lead-result-owed");
      db.revealError = null;
      fireEvent.click(screen.getByRole("button", { name: "No answer" }));
      await waitFor(() => expect(screen.queryByTestId("lead-result-owed")).not.toBeInTheDocument());
    } finally { db.revealError = null; }
  });

  it("shows a newly dropped pack after refreshing an already-open empty inbox", async () => {
    db.leads = [];
    renderPage();
    await screen.findByText("No leads assigned to you yet.");
    // an empty, loaded list draws no "(0)" call button
    expect(screen.queryByRole("button", { name: /\(0\)/ })).toBeNull();
    db.leads = [lead(4, { bundle_name: "Fresh pack" })];
    fireEvent.click(screen.getByRole("button", { name: "Refresh leads" }));
    const row = await screen.findByTestId("lead-row");
    expect(row).toHaveTextContent("Lead4");
    expect(screen.getByRole("option", { name: "Fresh pack (1)" })).toBeInTheDocument();
  });

  it("opens only the first lead; every other lead is one line with no result buttons", async () => {
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(openRows()).toHaveLength(1);
    expect(openRows()[0].textContent).toContain("Lead1");
    expect(screen.getAllByTestId("lead-panel")).toHaveLength(1);
    // one set of the seven result buttons on the page, not one per lead
    expect(screen.getAllByRole("button", { name: "No answer" })).toHaveLength(1);
    // every lead still carries its own call link
    expect(screen.getAllByTestId("lead-reveal-number")).toHaveLength(3);
  });

  it("opens the POS worklist from the dashboard and filters assigned records by source", async () => {
    db.leads = [
      lead(1, { attrs: { pos_source: "Americo" } }),
      lead(2, { quality_tier: "pos" }),
      lead(3),
      lead(4, { format: "pos" }),
    ];
    renderPage("/dashboard/my-leads?category=pos");
    await screen.findAllByTestId("lead-row");
    expect(rowNames()).toEqual(["Lead1", "Lead2", "Lead4"]);
    fireEvent.change(screen.getByRole("combobox", { name: "POS source" }), { target: { value: "Americo" } });
    expect(rowNames()).toEqual(["Lead1"]);
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(rowNames()).toEqual(["Lead1", "Lead2", "Lead3", "Lead4"]));
  });

  it("shows one pill per carrier and filters the list to that carrier's policyholders", async () => {
    db.leads = [
      lead(1, { attrs: { policy_carrier: "Mutual of Omaha", policy_monthly_premium: 120, policy_face_amount: 10000, policy_standing: "Inforce" } }),
      lead(2, { attrs: { policy_carrier: "Americo", policy_monthly_premium: 40 } }),
      lead(3, { attrs: { pos_source: "Americo" } }),
      lead(4),
    ];
    renderPage();
    await screen.findAllByTestId("lead-row");
    const bar = screen.getByTestId("carrier-filter");
    expect(within(bar).getByRole("button", { name: /Every carrier/ })).toHaveTextContent("4");
    expect(within(bar).getByRole("button", { name: /Americo/ })).toHaveTextContent("2");
    fireEvent.click(within(bar).getByRole("button", { name: /Mutual of Omaha/ }));
    expect(rowNames()).toEqual(["Lead1"]);
    // The closed card reads at a glance: state, carrier, premium, face amount, status, and the big-policy flag.
    const headline = within(screen.getByTestId("lead-row")).getByTestId("lead-headline");
    expect(headline).toHaveTextContent("Mutual of Omaha");
    expect(headline).toHaveTextContent("$120 monthly");
    expect(headline).toHaveTextContent("Face $10,000");
    expect(headline).toHaveTextContent("In force");
    expect(headline).toHaveTextContent("Big policy");
    fireEvent.click(within(bar).getByRole("button", { name: /Americo/ }));
    expect(rowNames().sort()).toEqual(["Lead2", "Lead3"]);
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(rowNames()).toHaveLength(4));
  });

  it("filters by policy age and keeps leads with no policy date separate", async () => {
    db.leads = [
      lead(1, { attrs: { pos_source: "Americo", pos_policy_age: "under_9mo" } }),
      lead(2, { attrs: { pos_source: "Americo", pos_policy_age: "9mo_plus", pos_departed_producer: true } }),
      lead(3, { quality_tier: "pos" }),
    ];
    renderPage("/dashboard/my-leads?category=pos");
    await screen.findAllByTestId("lead-row");
    expect(rowNames()).toEqual(["Lead2", "Lead1", "Lead3"]);
    const age = screen.getByRole("combobox", { name: "Policy age" });
    fireEvent.change(age, { target: { value: "under_9mo" } });
    expect(rowNames()).toEqual(["Lead1"]);
    fireEvent.change(age, { target: { value: "9mo_plus" } });
    expect(rowNames()).toEqual(["Lead2"]);
    fireEvent.change(age, { target: { value: "unknown" } });
    expect(rowNames()).toEqual(["Lead3"]);
  });

  it("saving a result focuses the next callable lead and keeps numbers masked", async () => {
    db.leads = [lead(1), lead(2, { phone10: "000" }), lead(3)];
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.click(screen.getByRole("button", { name: "No answer" }));
    await waitFor(() => expect(db.logged).toEqual([{ item: "item-1", status: "no_answer" }]));
    await waitFor(() => expect(openRows()[0]?.textContent).toContain("Lead3"));
    expect(openRows()[0]).toHaveFocus();
    expect(within(openRows()[0]).getByTestId("lead-reveal-number")).toBeInTheDocument();
    expect(openRows()).toHaveLength(1);
  });

  it("tapping a lead's number opens that lead so the result buttons are waiting after the call", async () => {
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.click(screen.getAllByTestId("lead-reveal-number")[2]);
    await waitFor(() => expect(openRows()[0].textContent).toContain("Lead3"));
  });

  it("the arrow opens and closes a lead, and closing leaves every lead as one line", async () => {
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.click(screen.getByRole("button", { name: "Open Lead2 Test" }));
    expect(openRows()[0].textContent).toContain("Lead2");
    fireEvent.click(screen.getByRole("button", { name: "Close Lead2 Test" }));
    expect(openRows()).toHaveLength(0);
    expect(screen.queryByTestId("lead-panel")).toBeNull();
  });

  it("lists call backs and booked appointments first, then never-called leads, then no-answers", async () => {
    db.leads = [lead(1, { status: "no_answer" }), lead(2), lead(3, { status: "callback" }), lead(4, { status: "appointment" })];
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(rowNames()).toEqual(["Lead3", "Lead4", "Lead2", "Lead1"]);
    expect(screen.queryByTestId("callbacks-due")).toBeNull();
    expect(screen.getByTestId("followups-unplanned").textContent).toContain("2 follow-ups need an agreed time");
  });

  it("keeps the server's order outside the To call view", async () => {
    db.leads = [lead(1, { status: "no_answer" }), lead(2), lead(3, { status: "callback" })];
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    expect(rowNames()).toEqual(["Lead1", "Lead2", "Lead3"]);
  });

  it("separates future callbacks and orders due work across packs before the oldest untouched lead", async () => {
    db.leads = [lead(1, { granted_at: "2026-11-26T12:00:00Z" }),
      lead(2, { status: "callback", attrs: { callback_at: "2026-11-28T12:00:00Z" } }),
      lead(3, { status: "callback", attrs: { callback_at: "2026-11-26T12:00:00Z", next_action: "Review coverage options" } }),
      lead(4, { granted_at: "2026-11-01T12:00:00Z" }),
      lead(5, { status: "appointment", bundle_id: "b-2", bundle_name: "Second pack", attrs: { callback_at: "2026-11-27T12:00:00Z" } })];
    renderPage(); await screen.findAllByTestId("lead-row");
    expect(rowNames()).toEqual(["Lead3", "Lead5", "Lead4", "Lead1"]);
    expect(screen.getByTestId("callbacks-due")).toHaveTextContent("2 follow-ups due");
    expect(screen.getByTestId("lead-next-action")).toHaveTextContent("Review coverage options");
    expect(screen.getByLabelText("Callback time")).toBeInTheDocument();
    // Sam 12-23: every scheduled call shows under Scheduled, due ones first, future ones after.
    fireEvent.click(screen.getByRole("button", { name: "Scheduled (3)" }));
    expect(rowNames()).toEqual(["Lead3", "Lead5", "Lead2"]);
  });

  it("keeps after-hours leads and their scheduled calls on the list, with the call held until hours open", async () => {
    db.leads = [lead(1, { callable_now: false, callable_at: "2026-12-24T13:00:00Z" }),
      lead(2, { status: "callback", callable_now: false, callable_at: "2026-12-24T13:00:00Z", attrs: { callback_at: "2026-11-20T12:00:00Z" } }),
      lead(3)];
    renderPage(); await screen.findAllByTestId("lead-row");
    expect(rowNames()).toEqual(["Lead3", "Lead2", "Lead1"]);
    expect(screen.getByTestId("calling-hours-closed")).toHaveTextContent("2 leads are on your list but can't be called yet");
    expect(screen.getByTestId("calling-hours-closed")).toHaveTextContent("8 AM to 9 PM");
    fireEvent.click(screen.getByRole("button", { name: "Scheduled (1)" }));
    expect(rowNames()).toEqual(["Lead2"]);
  });

  it("Work next lead resets filters and pagination and focuses the actual highest priority candidate", async () => {
    db.leads = Array.from({ length: 35 }, (_, i) => lead(i + 1, { state: "TX" }));
    db.leads[0] = lead(1, { state: "AZ", bundle_id: "b-2", bundle_name: "Other pack", granted_at: "2026-11-01T12:00:00Z" });
    renderPage(); await screen.findAllByTestId("lead-row");
    fireEvent.change(screen.getByLabelText("Lead state"), { target: { value: "TX" } });
    fireEvent.change(screen.getByLabelText("Lead pack"), { target: { value: "b-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Next assigned leads page" }));
    expect(rowNames()).not.toContain("Lead1");
    fireEvent.click(screen.getByRole("button", { name: "Work next lead" }));
    await waitFor(() => expect(openRows()[0]).toHaveTextContent("Lead1"));
    expect(screen.getByLabelText("Lead state")).toHaveValue("");
    expect(screen.getByLabelText("Lead pack")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Previous assigned leads page" })).toBeDisabled();
    expect(openRows()[0]).toHaveFocus();
    expect(db.logged).toEqual([]);
  });

  it("does not choose held, invalid-number or after-hours leads for Work next lead", async () => {
    db.leads = [lead(1, { attrs: { true_dnc: true } }), lead(2, { callable_now: false }),
      lead(3, { attrs: { invalid_number: true } }), lead(4, { phone10: "000" }), lead(5)];
    renderPage(); await screen.findAllByTestId("lead-row");
    fireEvent.click(screen.getByRole("button", { name: "Work next lead" }));
    await waitFor(() => expect(openRows()[0]).toHaveTextContent("Lead5"));
    expect(screen.getAllByTestId("lead-reveal-number")).toHaveLength(1);
    expect(db.logged).toEqual([]);
  });

  it.each(["internal failure", new Error("internal failure")])("keeps failed reveals private and retryable for %s", async (error) => {
    db.leads = [lead(1, { attrs: { has_phone: true } })];
    db.revealError = error;
    try {
      renderPage();
      fireEvent.click(await screen.findByTestId("lead-reveal-number"));
      expect(await screen.findByRole("alert")).toHaveTextContent("Could not reveal");
      expect(screen.queryByText(/internal failure/)).toBeNull();
      expect(screen.queryByTestId("lead-call-link")).toBeNull();
      expect(screen.getByRole("button", { name: "Retry number reveal" })).toBeEnabled();
    } finally {
      db.revealError = null;
    }
  });

  it("shows a failed POS reveal on the row and lets the agent retry", async () => {
    db.leads = [lead(1, { attrs: { has_phone: true, pos_source: "POS pack" } })];
    db.revealTimeout = true;
    try {
      renderPage();
      fireEvent.click(await screen.findByTestId("lead-reveal-number"));
      expect(await screen.findByRole("alert")).toHaveTextContent("lookup timed out");
      expect(screen.queryByTestId("lead-call-link")).toBeNull();
      db.revealTimeout = false;
      fireEvent.click(screen.getByRole("button", { name: "Retry number reveal" }));
      expect(await screen.findByTestId("lead-call-link")).toHaveAttribute("href", expect.stringContaining("6025550103"));
    } finally {
      db.revealTimeout = false;
    }
  });

  it("never says how long a lead was assigned and keeps the first outcome pending after a launch tap", async () => {
    db.leads = [lead(1, { granted_at: null })];
    renderPage(); await screen.findAllByTestId("lead-row");
    expect(screen.getByTestId("lead-response-state")).toHaveTextContent("No outcome recorded");
    expect(screen.getByTestId("lead-row")).not.toHaveTextContent(/assign|\bago\b|days? old/i);
    fireEvent.click(screen.getByTestId("lead-reveal-number"));
    fireEvent.click(await screen.findByTestId("lead-call-link"));
    expect(screen.getByTestId("first-outcomes-pending")).toHaveTextContent("1 awaiting a first outcome");
    expect(db.logged).toEqual([]);
  });

  it("shows the client and what happened before, never the grade, pool, pack date or lead age", async () => {
    db.leads = [
      lead(1, {
        bundle_name: "Jontay Taylor - Dec 16 (marketing)", quality_tier: "D",
        quality_reason: "Talked to an agent, never bought · Veterans-D",
        attrs: { pool: "dialer", veteran: true, under_9mo: true, readymode_number: true, has_phone: true },
        attempts: 4, last_dialed_at: "2026-11-20T16:00:00Z", last_disposition: "No answer",
        granted_at: "2026-10-01T16:00:00Z",
      }),
    ];
    renderPage(); await screen.findAllByTestId("lead-row");
    const page = document.body;
    expect(screen.getByTestId("lead-facts")).toHaveTextContent("Veteran");
    expect(screen.getByTestId("lead-history")).toHaveTextContent("Talked to an agent before and did not buy.");
    expect(screen.getByTestId("lead-history")).toHaveTextContent("No answer");
    expect(page).toHaveTextContent("Jontay Taylor");
    expect(page).not.toHaveTextContent(/Veterans-D|\((?:marketing|dialer)\)|Dec 16|Nov 20|Oct 1\b|Tier|Grade|\bD lead\b|days? old|\bago\b|4 attempts|Called 4/i);
    expect(screen.getByTestId("open-call-script")).toBeInTheDocument();
  });

  it("keeps search available even for a small pack and can clear it in one tap", async () => {
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.change(screen.getByLabelText("Find a lead"), { target: { value: "Lead2" } });
    expect(rowNames()).toEqual(["Lead2"]);
    fireEvent.click(screen.getByRole("button", { name: "Clear find a lead" }));
    expect(rowNames()).toEqual(["Lead1", "Lead2", "Lead3"]);
  });

  it("makes every assigned row reachable and resets paging when filters change", async () => {
    db.leads = Array.from({ length: 55 }, (_, i) => lead(i + 1));
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(screen.getAllByTestId("lead-row")).toHaveLength(25);
    expect(rowNames()[0]).toBe("Lead1");
    fireEvent.click(screen.getByRole("button", { name: "Next assigned leads page" }));
    expect(rowNames()[0]).toBe("Lead26");
    fireEvent.click(screen.getByRole("button", { name: "Next assigned leads page" }));
    expect(rowNames()).toEqual(["Lead51", "Lead52", "Lead53", "Lead54", "Lead55"]);
    fireEvent.change(screen.getByLabelText("Find a lead"), { target: { value: "Lead55" } });
    expect(rowNames()).toEqual(["Lead55"]);
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(rowNames()[0]).toBe("Lead1"));
  });

  it("says what the picked time is for the client and refuses the middle of their night", async () => {
    db.leads = [lead(1), lead(2, { state: "TX" })];
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.click(screen.getByRole("button", { name: "Open Lead2 Test" }));
    fireEvent.click(screen.getByRole("button", { name: "Appointment" }));
    const picker = screen.getByLabelText("Appointment date and time (your local time)");
    fireEvent.change(picker, { target: { value: localInput("2026-11-29T07:46:00Z") } }); // 1:46 AM in Texas
    expect(screen.getByRole("alert")).toHaveTextContent("That is 1:46 AM for them. Check AM or PM.");
    expect(screen.getByRole("button", { name: "Save appointment" })).toBeDisabled();
    fireEvent.change(picker, { target: { value: localInput("2026-11-29T19:46:00Z") } });
    expect(screen.getByTestId("client-call-time")).toHaveTextContent("1:46 PM for them");
    expect(screen.getByRole("button", { name: "Save appointment" })).toBeEnabled();
  });

  it("schedules a callback before moving to the next lead across a page boundary", async () => {
    db.leads = Array.from({ length: 30 }, (_, i) => lead(i + 1));
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.click(screen.getByRole("button", { name: "Open Lead25 Test" }));
    fireEvent.click(screen.getByRole("button", { name: "Callback" }));
    expect(db.logged).toEqual([]);
    expect(screen.getByRole("button", { name: "Save callback" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Callback date and time (your local time)"), { target: { value: localInput("2026-11-29T19:00:00Z") } }); // noon in Arizona, whatever clock the test runs on
    fireEvent.click(screen.getByRole("button", { name: "Save callback" }));
    await waitFor(() => expect(db.logged).toEqual([{ item: "item-25", status: "callback" }]));
    expect(db.leads[24].attrs).toHaveProperty("callback_at", "2026-11-29T19:00:00.000Z");
    await waitFor(() => expect(openRows()[0]?.textContent).toContain("Lead26"));
    expect(screen.getByRole("button", { name: "Previous assigned leads page" })).toBeDisabled();
  });

  it("combines state and pack filters and starts work only on the matching leads", async () => {
    db.leads = [lead(1), lead(2, { state: "TX" }), lead(3, { state: "TX", bundle_id: "b-2", bundle_name: "Second pack" })];
    renderPage();
    await screen.findAllByTestId("lead-row");
    fireEvent.change(screen.getByLabelText("Lead state"), { target: { value: "TX" } });
    fireEvent.change(screen.getByLabelText("Lead pack"), { target: { value: "b-1" } });
    expect(rowNames()).toEqual(["Lead2"]);
    expect(screen.getByRole("button", { name: "To call (1)" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Work leads (1)" }));
    expect(screen.getByRole("heading", { name: /Lead2 Test/ })).toBeTruthy();
    expect(screen.getByText("0 of 1 worked")).toBeTruthy();
  });

  it("search matches names and states without exposing hidden phone numbers", async () => {
    db.leads = Array.from({ length: 10 }, (_, i) => lead(i + 1, i === 6 ? { first_name: "Marisol", state: "TX" } : {}));
    renderPage();
    await screen.findAllByTestId("lead-row");
    const box = screen.getByTestId("lead-search");
    fireEvent.change(box, { target: { value: "maris" } });
    expect(screen.getAllByTestId("lead-row")).toHaveLength(1);
    expect(within(screen.getByTestId("lead-row")).getByText(/Marisol/)).toBeTruthy();
    fireEvent.change(box, { target: { value: "(602) 555-0103" } });
    expect(screen.queryByTestId("lead-row")).toBeNull();
    fireEvent.change(box, { target: { value: "tx" } });
    expect(screen.getAllByTestId("lead-row")).toHaveLength(1);
    fireEvent.change(box, { target: { value: "nobody-here" } });
    expect(screen.queryByTestId("lead-row")).toBeNull();
    expect(screen.getByText(/No lead in this view matches/)).toBeTruthy();
  });

  // 2026-12-25: the header on phones and the result strip over the list.
  const strip = () => screen.getByTestId("lead-result-strip");
  const settled = async () => {
    await waitFor(() => expect(db.fetches).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh leads" })).toBeEnabled());
  };

  it("keeps every header action's name and groups the call and refresh buttons for the phone layout", async () => {
    db.seat = { ok: false };
    renderPage();
    const call = await screen.findByRole("button", { name: "Call assigned leads (3)" });
    const refresh = screen.getByRole("button", { name: "Refresh leads" });
    expect(call.closest("header")).toHaveClass("my-leads-header");
    expect(call).toHaveClass("my-leads-header-primary");
    expect(call.parentElement).toHaveClass("my-leads-header-actions");
    expect(refresh.parentElement).toBe(call.parentElement);
    const more = screen.getByRole("button", { name: "More (2)" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Fewer" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Request a lead pack" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Get a Dialer" })).toBeInTheDocument();
  });

  it("counts the whole list's saved results over the first pack, leaving held leads with no result out", async () => {
    db.leads = [lead(1), lead(2, { status: "no_answer" }), lead(3, { status: "sold" }), lead(4, { attrs: { true_dnc: true } })];
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(strip()).toHaveTextContent("2 of 3 leads have a result · 1 held");
    const bar = within(strip()).getByRole("progressbar", { name: "Leads with a result" });
    expect(bar).toHaveAttribute("aria-valuenow", "2");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "3");
    expect(bar).toHaveAttribute("aria-valuetext", "2 of 3 leads have a result · 1 held");
    expect(strip().compareDocumentPosition(screen.getAllByTestId("lead-row")[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A filter changes the rows on screen, never the count of the list.
    fireEvent.click(screen.getByRole("button", { name: /^Done/ }));
    expect(strip()).toHaveTextContent("2 of 3 leads have a result · 1 held");
    expect(screen.queryByText("My lead progress")).toBeNull();
  });

  it("shows no strip when nothing is assigned or every lead is held with no result", async () => {
    db.leads = [];
    const empty = renderPage();
    await screen.findByText("No leads assigned to you yet.");
    expect(screen.queryByTestId("lead-result-strip")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    empty.unmount();
    db.leads = [lead(1, { attrs: { true_dnc: true } }), lead(2, { attrs: { invalid_number: true } })];
    renderPage();
    await screen.findByTestId("lead-holds");
    expect(screen.queryByTestId("lead-result-strip")).toBeNull();
  });

  it("celebrates once when the last lead gets its result on this visit, never again on a refresh or another save", async () => {
    db.leads = [lead(1), lead(2, { status: "no_answer" })];
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(strip()).toHaveTextContent("1 of 2 leads has a result");
    expect(strip()).toHaveAttribute("data-state", "open");
    expect(fx.celebrated).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "No answer" }));
    await waitFor(() => expect(fx.celebrated).toEqual(["booked"]));
    expect(strip()).toHaveTextContent("List cleared · all 2 leads have a result");
    expect(strip()).toHaveAttribute("data-state", "complete");
    expect(strip()).toHaveAttribute("data-motion", "motion");
    expect(strip().querySelector(".apex-pop")).not.toBeNull();
    expect(screen.getByText("List cleared. All 2 leads have a result.")).toHaveAttribute("role", "status");
    expect(within(strip()).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
    // Another result on the cleared list and a manual refresh are not a second clear.
    await waitFor(() => expect(openRows()[0]).toHaveTextContent("Lead2"));
    fireEvent.click(screen.getByRole("button", { name: "No answer" }));
    await waitFor(() => expect(db.logged).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Refresh leads" }));
    await settled();
    expect(fx.celebrated).toEqual(["booked"]);
    expect(strip()).toHaveTextContent("List cleared");
  });

  it("does not celebrate a list that was already complete when the page opened", async () => {
    db.leads = [lead(1, { status: "no_answer" }), lead(2, { status: "sold" })];
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(strip()).toHaveTextContent("All 2 leads have a result");
    expect(strip()).not.toHaveTextContent("List cleared");
    fireEvent.click(screen.getByRole("button", { name: "No answer" }));
    await waitFor(() => expect(db.logged).toEqual([{ item: "item-1", status: "no_answer" }]));
    await settled();
    expect(fx.celebrated).toEqual([]);
    expect(strip()).not.toHaveTextContent("List cleared");
  });

  it("shows a still List cleared under reduced motion", async () => {
    fx.reduced = true;
    db.leads = [lead(1)];
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(strip()).toHaveTextContent("0 of 1 lead has a result");
    fireEvent.click(screen.getByRole("button", { name: "Sold" }));
    await waitFor(() => expect(strip()).toHaveTextContent("List cleared · your 1 lead has a result"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Post for Lead1");
    expect(strip()).toHaveAttribute("data-motion", "static");
    expect(strip().querySelector(".apex-pop")).toBeNull();
    // celebrate() draws nothing under reduced motion; its chime follows the separate sound toggle.
    expect(fx.celebrated).toEqual(["booked"]);
  });
  it("windows 3,000 rows and counts the last page before search, policy sort or stage selection", async () => {
    db.leads = Array.from({length:3000},(_,i)=>lead(i+1,{attrs:{
      call_stage:i===2999 ? "quoted" : "new", policy_monthly_premium:i+1,
      policy_carrier:i===2999 ? "Example Life" : "Demo Life",
    }}));
    renderPage();
    await screen.findAllByTestId("lead-row");
    expect(rowNames()).toHaveLength(25);
    expect(screen.getByRole("button",{name:"Quoted (1)"})).toBeEnabled();
    expect(screen.getByRole("button",{name:"Submitted (0)"})).toBeDisabled();
    expect(screen.getByRole("button",{name:"Callbacks due (0)"})).toBeDisabled();
    fireEvent.click(screen.getByRole("button",{name:"Next assigned leads page"}));
    expect(rowNames()[0]).toBe("Lead26");
    fireEvent.change(screen.getByLabelText("Sort policies"),{target:{value:"premium"}});
    expect(rowNames()[0]).toBe("Lead3000");
    fireEvent.click(screen.getByRole("button",{name:"Quoted (1)"}));
    expect(rowNames()).toEqual(["Lead3000"]);
    expect(screen.getByRole("button",{name:"Demo Life 0"})).toBeDisabled();
    fireEvent.click(screen.getByRole("button",{name:"Reset filters"}));
    fireEvent.change(screen.getByTestId("lead-search"),{target:{value:"Lead3000"}});
    expect(rowNames()).toEqual(["Lead3000"]);
  });

  it("opens just the first due phone from the header, and makes the second tap a call",async()=>{
    db.leads=[lead(1),lead(2,{status:"callback",attrs:{callback_at:"2026-11-26T11:00:00Z"}}),lead(3,{callable_now:false})];
    renderPage();
    fireEvent.click(await screen.findByRole("button",{name:/^(Call leads|Resume calls) \(2\)/}));
    const work=await screen.findByTestId("call-workspace");
    expect(within(work).getByRole("heading",{level:2})).toHaveTextContent("Lead2");
    expect(await within(work).findByTestId("work-mode-call-link")).toHaveAttribute("href",expect.stringContaining("6025550103"));
    expect(db.logged).toHaveLength(0);
  });

});
