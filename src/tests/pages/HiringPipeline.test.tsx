import { readFileSync } from "node:fs";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import HiringPipeline from "@/pages/HiringPipeline";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "00000000-0000-4000-8000-000000000001" }, isAdmin: false, isManager: true }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const channel = { on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() };
  return { supabase: { rpc, channel: vi.fn(() => channel), removeChannel: vi.fn() } };
});

const empty = { stages: {}, total: 0, counts: { total: 0, stalled: 0, uncalled: 0, thisWeek: 0 } };
const migration = readFileSync("supabase/migrations/20261128160110_operational_list_pages.sql", "utf8");

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><HiringPipeline /></QueryClientProvider>);
}

describe("Hiring Pipeline manager scope", () => {
  beforeEach(() => rpc.mockReset());

  it("renders directly assigned applicants even when the manager has no downline", async () => {
    rpc.mockResolvedValue({ data: {
      stages: { new: { offset: 0, total: 1, rows: [{
        id: "00000000-0000-4000-8000-000000000003", first_name: "Direct", last_name: "Applicant",
        created_at: "2026-11-27T12:00:00Z", stage: "new",
      }] } },
      total: 1, counts: { ...empty.counts, total: 1 },
    }, error: null });
    mount();
    expect((await screen.findAllByText("Direct Applicant")).length).toBeGreaterThan(0);
    expect(rpc).toHaveBeenCalledWith("hiring_pipeline_page", { p_search: "", p_state: "", p_filters: [], p_pages: {} });
  });

  it("includes direct ownership alongside all existing attribution paths in the invoker RPC", () => {
    expect(migration).toContain("select coalesce(array_agg(agent_id), '{}'::uuid[]) into downline_ids from public.my_downline_agent_ids()");
    expect(migration).toContain("a.hiring_manager_user_id = viewer or a.assigned_agent_id = any(downline_ids)");
    expect(migration).toContain("or a.referral_manager_id = any(downline_ids) or a.recruiter_id = any(downline_ids)");
    expect(migration).toMatch(/function public\.hiring_pipeline_page\([\s\S]*?language plpgsql stable security invoker/);
  });

  it("shows the failed team read and retries before rendering an empty board", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "Could not load your team scope." } });
    rpc.mockResolvedValueOnce({ data: empty, error: null });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your team scope.");
    expect(screen.queryByText("No active applicants in your scope.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No active applicants in your scope.")).toBeInTheDocument();
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  });
});
