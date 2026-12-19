import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { AgentSpotlightCard, spotlightStatsLine, type AgentSpotlightPayload } from "@/components/dashboard/AgentSpotlightCard";

const fixture = vi.hoisted(() => ({ rpc: vi.fn(), user: { id: "spotlight-viewer" } }));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: fixture.user }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: fixture.rpc } }));

const base: AgentSpotlightPayload = {
  spotlight: {
    day: "2026-12-09", agent_id: "a1", name: "Riley Stone", first_name: "Riley",
    photo_url: "https://example.test/riley.jpg", stats: { deals_7: 4, deals_30: 7 }, advice: null,
  },
  viewer: { is_spotlight: false, in_line: false, photo_needed: false },
};

function mount(payload: AgentSpotlightPayload | null) {
  fixture.rpc.mockResolvedValue({ data: payload, error: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<MemoryRouter><QueryClientProvider client={client}><AgentSpotlightCard /></QueryClientProvider></MemoryRouter>);
}

it("shows the day's agent with deal counts and never a dollar figure", async () => {
  const view = mount(base);
  expect(await screen.findByRole("heading", { name: "Riley Stone" })).toBeVisible();
  expect(fixture.rpc).toHaveBeenCalledWith("get_agent_spotlight");
  expect(screen.getByText("4 deals in the last 7 days. 7 in the last 30.")).toBeVisible();
  expect(screen.getByRole("img", { name: "Riley Stone" })).toHaveAttribute("src", "https://example.test/riley.jpg");
  expect(view.container.textContent).not.toContain("$");
  expect(screen.getByText(/A new agent every day/)).toBeVisible();
});

it("tells a producer with no photo that a photo puts them in line", async () => {
  mount({ ...base, viewer: { is_spotlight: false, in_line: false, photo_needed: true } });
  expect(await screen.findByText(/You have deals on the board but no photo/)).toBeVisible();
  expect(screen.getByRole("link", { name: /Add your photo/ })).toHaveAttribute("href", "/dashboard/settings");
});

it("plays the agent's own advice when a clip is on record", async () => {
  mount({ ...base, spotlight: { ...base.spotlight!, advice: { quote: "The next client is always a fresh start.", audio_url: "https://example.test/clip.mp3", said_on: "2026-11-30", source: "Team meeting, Nov 30" } } });
  expect(await screen.findByText("“The next client is always a fresh start.”")).toBeVisible();
  expect(screen.getByRole("button", { name: "Hear Riley say it" })).toBeVisible();
});

it("stays off Home until there is a spotlight", async () => {
  const view = mount({ spotlight: null, viewer: { is_spotlight: false, in_line: false, photo_needed: false } });
  await waitFor(() => expect(fixture.rpc).toHaveBeenCalled());
  expect(view.container).toBeEmptyDOMElement();
});

it("writes the stat line for a quiet week", () => {
  expect(spotlightStatsLine({ deals_7: 0, deals_30: 1 })).toBe("1 deal in the last 30 days.");
  expect(spotlightStatsLine({ deals_7: 1, deals_30: 3 })).toBe("1 deal in the last 7 days. 3 in the last 30.");
  // Never a public zero (Sam 2026-12-18); the pick pool is built from posted deals, this is the backstop.
  expect(spotlightStatsLine({ deals_7: 0, deals_30: 0 })).toBe("");
  expect(spotlightStatsLine(null)).toBe("");
  expect(spotlightStatsLine({ deals_7: 2 })).toBe("2 deals in the last 7 days. 2 in the last 30.");
});
