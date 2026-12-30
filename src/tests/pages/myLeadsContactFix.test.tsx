/**
 * Fixing a lead's number or email while working it, and logging results from the keyboard (Sam, 2026-12-29:
 * "agents putting bad phone numbers in ... making the full call now thing efficient, even allowing them when they
 * work leads to add the email").
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  leads: [] as Array<Record<string, unknown>>,
  logged: [] as Array<{ item: string; status: string }>,
  fixes: [] as Array<Record<string, unknown>>,
  reveals: [] as string[],
}));

vi.mock("@/components/callcenter/CallCenterVoiceRecorder", () => ({ CallCenterVoiceRecorder: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args?: Record<string, unknown>) => {
      if (fn === "galaxy_my_dialer_leads") return Promise.resolve({ data: { ok: true, fresh: true, campaigns: [{ id: "X", on: true }] }, error: null });
      if (fn === "my_lead_bundles") return Promise.resolve({ data: db.leads.map((l) => ({ ...l })), error: null });
      if (fn === "my_lead_reveal_phone") {
        db.reveals.push(String(args?.p_item));
        const row = db.leads.find((l) => l.item_id === args?.p_item);
        return Promise.resolve({ data: { phone: row?.phone10 ?? "6022345678" }, error: null });
      }
      if (fn === "my_lead_update_contact") {
        db.fixes.push({ ...args });
        const row = db.leads.find((l) => l.item_id === args?.p_item);
        if (row && args?.p_phone) { row.phone10 = args.p_phone; if (row.status === "bad_number") row.status = "new"; }
        if (row && args?.p_email) row.email = args.p_email;
        return Promise.resolve({ data: { ok: true, phone_changed: !!args?.p_phone, email_changed: !!args?.p_email,
          status: row?.status ?? "new", phone10: args?.p_phone ?? null }, error: null });
      }
      if (fn === "lead_bundle_item_log" || fn === "my_lead_schedule_outcome") {
        const item = String(args?.p_item), status = String(args?.p_status);
        db.logged.push({ item, status });
        const row = db.leads.find((l) => l.item_id === item);
        if (row) row.status = status;
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    },
  },
}));
vi.mock("@/hooks/useAuth", () => ({ useOptionalAuth: () => ({ user: { id: "fixture-agent" } }) }));
import { useAssignedDialQueue } from "@/lib/assignedDialQueue";
import MyLeads from "@/pages/MyLeads";

const lead = (n: number, over: Record<string, unknown> = {}) => ({
  item_id: `item-${n}`, bundle_id: "b-1", bundle_name: "Starter pack", bundle_note: null, format: "client_leads",
  phone10: `60223401${String(n).padStart(2, "0")}`, first_name: `Lead${n}`, last_name: "Test", email: null, state: "AZ",
  age: 60, quality_tier: "A", quality_reason: "Warm", attrs: { pool: "marketing" }, attempts: null, last_dialed_at: null,
  last_disposition: null, status: "new", status_note: null, status_at: null, granted_at: "2026-11-12T16:15:00Z",
  callable_now: true, callable_at: null, ...over,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/dashboard/my-leads"]}><MyLeads /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("My Leads: fix a bad number, add an email, log from the keyboard", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-27T18:00:00Z"));
    useAssignedDialQueue.getState().clear();
    db.logged.length = 0; db.fixes.length = 0; db.reveals.length = 0;
  });

  it("lists bad numbers on their own, opens the lookup with the name filled in, and saves the number found", async () => {
    db.leads = [lead(1), lead(2, { status: "bad_number", first_name: "Rosa", last_name: "Diaz" }),
      lead(3, { status: "do_not_call" })];
    renderPage();
    const tab = await screen.findByTestId("show-bad");
    expect(tab).toHaveTextContent("Bad numbers (1)");
    fireEvent.click(tab);
    const fix = await screen.findByTestId("lead-contact-fix");
    expect(within(fix).getByText(/This number did not work/)).toBeInTheDocument();
    const tps = new URL(within(fix).getByTestId("people-search-tps").getAttribute("href") ?? "");
    expect(tps.searchParams.get("name")).toBe("Rosa Diaz");
    expect(tps.searchParams.get("citystatezip")).toBe("AZ");
    expect(within(fix).getByTestId("people-search-tps")).toHaveAttribute("target", "_blank");

    const input = within(fix).getByLabelText(/Type the number you found/);
    fireEvent.change(input, { target: { value: "602 555 0199" } });
    expect(within(fix).getByRole("alert")).toHaveTextContent(/not a working US number/);
    expect(within(fix).getByTestId("contact-fix-phone-save")).toBeDisabled();

    fireEvent.change(input, { target: { value: "(602) 987-6543" } });
    const save = within(fix).getByTestId("contact-fix-phone-save");
    expect(save).toHaveTextContent("Save (602) 987-6543");
    fireEvent.click(save);
    await waitFor(() => expect(db.fixes).toEqual([{ p_item: "item-2", p_phone: "6029876543", p_email: null }]));
    // The list view never opens a number by itself: the agent may be fixing several in a row.
    expect(db.reveals).toEqual([]);
    // The do-not-call lead is never offered a new number.
    expect(db.leads.find((l) => l.item_id === "item-3")?.status).toBe("do_not_call");
  });

  it("adds an email to the lead being worked", async () => {
    db.leads = [lead(1)];
    renderPage();
    const fix = await screen.findByTestId("lead-contact-fix");
    fireEvent.click(within(fix).getByTestId("contact-fix-email-toggle"));
    const box = within(fix).getByLabelText("Client email");
    fireEvent.change(box, { target: { value: "foo@bar" } });
    expect(within(fix).getByTestId("contact-fix-email-save")).toBeDisabled();
    fireEvent.change(box, { target: { value: " Rosa.Diaz@Example.com " } });
    fireEvent.click(within(fix).getByTestId("contact-fix-email-save"));
    await waitFor(() => expect(db.fixes).toEqual([{ p_item: "item-1", p_phone: null, p_email: "rosa.diaz@example.com" }]));
  });

  it("in work mode, keys 1-6 log a result, 7 never marks Do not call, typing a note never logs, and a new number opens at once", async () => {
    db.leads = [lead(1), lead(2), lead(3)];
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /Work leads \(3\)/ }));
    const panel = () => screen.getByTestId("work-mode-results").closest(".fixed") as HTMLElement;
    await screen.findByTestId("work-mode-results");

    fireEvent.change(within(panel()).getByLabelText("Note"), { target: { value: "1" } });
    fireEvent.keyDown(within(panel()).getByLabelText("Note"), { key: "1" });
    expect(db.logged).toEqual([]);

    fireEvent.keyDown(window, { key: "7" });
    expect(db.logged).toEqual([]);

    fireEvent.keyDown(window, { key: "1" });
    await waitFor(() => expect(db.logged).toEqual([{ item: "item-1", status: "no_answer" }]));

    // Wrong number on the next lead: the new number is saved and opened without another tap.
    await waitFor(() => expect(within(panel()).getByRole("heading", { level: 2 })).toHaveTextContent("Lead2"));
    const fix = within(panel()).getByTestId("lead-contact-fix");
    fireEvent.click(within(fix).getByTestId("contact-fix-phone-toggle"));
    fireEvent.change(within(fix).getByLabelText(/Type the number you found/), { target: { value: "602-987-6543" } });
    fireEvent.click(within(fix).getByTestId("contact-fix-phone-save"));
    await waitFor(() => expect(db.fixes).toEqual([{ p_item: "item-2", p_phone: "6029876543", p_email: null }]));
    await waitFor(() => expect(db.reveals).toEqual(["item-2"]));
  });
});
