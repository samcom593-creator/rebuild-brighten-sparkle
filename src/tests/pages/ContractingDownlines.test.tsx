import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ actor: vi.fn(), downlines: vi.fn(), update: vi.fn(), rpc: vi.fn(), auth: { user: { id: "owner-one" } } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/components/ui/email-typo-hint", () => ({ EmailTypoHint: () => null }));
vi.mock("@/lib/contractingDownlines", async (original) => ({
  ...await original<typeof import("@/lib/contractingDownlines")>(),
  contractingDownlines: { actor: mocks.actor, downlines: mocks.downlines, update: mocks.update },
}));
import ContractingDownlines from "@/pages/ContractingDownlines";

beforeEach(() => {
  vi.clearAllMocks(); mocks.auth.user.id = "owner-one";
  mocks.actor.mockImplementation(async () => ({ data: { ok: true, is_manager: true, is_admin: false, ref_slug: mocks.auth.user.id, default_pct: 60, writes_enabled: false }, error: null }));
  mocks.downlines.mockResolvedValue({ data: { ok: true, rows: [{ agent_id: "agent-1", display_name: "Fixture Producer", email: "fixture@example.com", npn: "1234567", agent_status: "active", on_sheet: true, ethos_state: "delivered", comp_pct: 80, ethos_level: "Level 16", last_update_status: "delivered" }] }, error: null });
  mocks.rpc.mockImplementation(async () => ({ data: { active: true, ref_slug: mocks.auth.user.id, link: "https://old-preview.invalid/apply" }, error: null }));
});
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const app = () => <QueryClientProvider client={client}><MemoryRouter><ContractingDownlines /></MemoryRouter></QueryClientProvider>;
  const view = render(app());
  return { client, rerender: () => view.rerender(app()) };
}
describe("Grow my team workflow", () => {
  it("copies public links with the current owner's attribution and connects applicants to carrier review", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount();
    expect(await screen.findByLabelText("Your recruiting link")).toHaveValue("https://galaxyfinancial.org/r/owner-one");
    expect(screen.getByLabelText("Your contracting join link")).toHaveValue("https://galaxyfinancial.org/contract/owner-one");
    expect(screen.getByRole("link", { name: "See applicants" })).toHaveAttribute("href", "/dashboard/recruiting");
    expect(await screen.findByRole("link", { name: "Review agent" })).toHaveAttribute("href", "/dashboard/team?view=contracting&review=agent-1");
    expect(screen.getByText(/Sheet receipt verified/)).toHaveTextContent("Carrier approval still needs its own confirmation");
    expect(screen.queryByRole("link", { name: "Contracts management" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy contracting join link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://galaxyfinancial.org/contract/owner-one"));
  });
  it("reloads links and the scoped contracting board when the signed-in owner changes", async () => {
    const view = mount();
    await screen.findByDisplayValue("https://galaxyfinancial.org/r/owner-one");
    mocks.auth.user.id = "owner-two";
    view.rerender();
    await screen.findByDisplayValue("https://galaxyfinancial.org/r/owner-two");
    expect(screen.getByLabelText("Your contracting join link")).toHaveValue("https://galaxyfinancial.org/contract/owner-two");
    expect(mocks.downlines).toHaveBeenCalledTimes(2);
    expect(view.client.getQueryData(["my-recruiting-link", "owner-one"])).toEqual(expect.objectContaining({ ref_slug: "owner-one" }));
    expect(view.client.getQueryData(["my-recruiting-link", "owner-two"])).toEqual(expect.objectContaining({ ref_slug: "owner-two" }));
  });
  it("reports a failed recruiting-link read instead of saying the link does not exist", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error("read unavailable") });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Your recruiting link did not load.");
    expect(screen.queryByText("Your recruiting link is not set up. Ask an admin.")).not.toBeInTheDocument();
  });
  it("finds an agent by NPN and shows their roster rate and MGN delivery receipt", async () => {
    mount();
    const search = await screen.findByRole("searchbox", { name: "Find an agent" });
    await screen.findByText("Fixture Producer");
    fireEvent.change(search, { target: { value: "absent agent" } });
    expect(screen.getByText("No agents match these filters.")).toBeVisible();
    fireEvent.change(search, { target: { value: "1234567" } });
    expect(screen.getByText("Fixture Producer")).toBeVisible();
    expect(screen.getByText("80%")).toBeVisible();
    expect(screen.getByText("Level 16")).toBeVisible();
    expect(screen.getByText("Latest agent update · Delivered to MGN")).toBeVisible();
  });
  it("offers a licensed hire's application NPN for checking and saves it only when the manager does", async () => {
    mocks.downlines.mockResolvedValue({ data: { ok: true, rows: [{ agent_id: "agent-2", display_name: "Licensed Hire", email: "hire@example.com", npn: null, application_npn: "21000002", licensed_once: true, agent_status: "active", on_sheet: false, ethos_state: null, comp_pct: 60 }] }, error: null });
    mocks.update.mockResolvedValue({ data: { ok: true, queued: false, message: "NPN saved.", changes: ["npn"] }, error: null });
    mount();
    expect(await screen.findByText("Licensed, NPN missing")).toBeVisible();
    expect(screen.queryByText("Getting licensed")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add to sheet" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add NPN for Licensed Hire" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("NPN")).toHaveValue("21000002");
    expect(within(dialog).getByText(/Check it at nipr.com before you save/)).toBeVisible();
    expect(mocks.update).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: /save|send|update/i }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ agent_id: "agent-2", npn: "21000002" }));
  });
});
