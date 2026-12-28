import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const row = (o: Record<string, unknown>) => ({
  call_id: "c1", call_started_at: "2026-12-11T18:15:57Z", agent_id: "a1", agent_name: "Meja Maka", dialer_login: "mmaka",
  source: "galaxy_dialer", campaign_name: "GXWIGEN", disposition: "SALE", duration_seconds: 900, lead_first_name: "David",
  transcript: [], numbers_hidden: true, lead_last_name: "Bierbrauer", lead_phone10: "7153072245", ...o,
});
const rpc = vi.fn();
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1", email: "agent@example.com" } }) }));
vi.mock("@/components/calls/CallAudioPlayer", () => ({ CallAudioPlayer: () => null }));

async function renderPage(path = "/dashboard/recordings") {
  const { default: CallRecordings } = await import("@/pages/CallRecordings");
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><CallRecordings /></MemoryRouter></QueryClientProvider>);
}

describe("My recordings · call a sold client back (Sam 12-11)", () => {
  it("shows the client's full name and number with a Call back link into the dialer", async () => {
    rpc.mockResolvedValue({ data: [row({})], error: null });
    await renderPage();
    const link = await screen.findByRole("link", { name: "Call back David Bierbrauer" });
    expect(link).toHaveAttribute("href", "/dashboard/dialer?dial=7153072245");
    expect(screen.getByText(/David Bierbrauer/)).toBeTruthy();
    expect(screen.getByText(/307-2245/)).toBeTruthy();
  });

  it("offers no call back when the number is withheld (do-not-call)", async () => {
    rpc.mockResolvedValue({ data: [row({ lead_phone10: null, disposition: "NI" })], error: null });
    await renderPage();
    expect(await screen.findByText(/David Bierbrauer/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Call back/ })).toBeNull();
  });
});

describe("delegated team recordings", () => {
  it("opens a team link for a reviewer and keeps the client's number hidden", async () => {
    rpc.mockImplementation(async (method: string) => ({
      data: method === "can_review_team_recordings" ? true : [row({ lead_phone10: null })],
      error: null,
    }));
    await renderPage("/dashboard/recordings?view=team");
    expect(await screen.findByRole("tab", { name: "Team" })).toHaveAttribute("aria-selected", "true");
    expect(rpc).toHaveBeenCalledWith("search_call_recordings", expect.objectContaining({ p_view: "team" }));
    expect(screen.queryByRole("link", { name: /Call back/ })).toBeNull();
  });
});

describe("recording archive filters", () => {
  it("sends date, duration and search to the server, and resets the cursor", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await renderPage();
    fireEvent.change(screen.getByLabelText("Call length"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("From (Arizona)"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("Through (Arizona)"), { target: { value: "2026-11-30" } });
    fireEvent.change(screen.getByLabelText("Search recordings"), { target: { value: "callback" } });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("search_call_recordings", expect.objectContaining({
      p_view: "mine", p_min_seconds: 60, p_max_seconds: 299, p_from: "2026-11-01", p_through: "2026-11-30",
      p_search: "callback", p_before_id: null,
    })));
    fireEvent.change(screen.getByLabelText("From (Arizona)"), { target: { value: "2026-12-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent("end date");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("From (Arizona)")).toHaveValue("");
    expect(screen.getByLabelText("Call length")).toHaveValue("0");
  });

  it("supports exact custom lengths and rejects a reversed duration", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await renderPage();
    fireEvent.change(screen.getByLabelText("Call length"), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText("Minimum minutes"), { target: { value: "2.5" } });
    fireEvent.change(screen.getByLabelText("Maximum minutes"), { target: { value: "3" } });
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("search_call_recordings", expect.objectContaining({
      p_min_seconds: 150, p_max_seconds: 180,
    })));
    fireEvent.change(screen.getByLabelText("Maximum minutes"), { target: { value: "1" } });
    expect(screen.getByRole("alert")).toHaveTextContent("minimum");
  });
});
