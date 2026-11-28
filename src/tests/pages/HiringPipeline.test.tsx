import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import HiringPipeline from "@/pages/HiringPipeline";

const state = vi.hoisted(() => {
  const fields = { is: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis() };
  return {
    manager: "00000000-0000-4000-8000-000000000001",
    rpc: vi.fn(),
    fields,
    result: { data: [] as Array<{ id: string; first_name: string; last_name: string; created_at: string }>, error: null },
    from: vi.fn(),
  };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: state.manager }, isAdmin: false, isManager: true }),
}));
vi.mock("@/integrations/supabase/client", () => {
  const channel = { on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() };
  return {
    supabase: {
      from: state.from,
      rpc: state.rpc,
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(),
    },
  };
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><HiringPipeline /></QueryClientProvider>);
}

describe("Hiring Pipeline manager scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.rpc.mockReset();
    state.result = { data: [], error: null };
    state.from.mockImplementation(() => ({
      select: () => ({
        ...state.fields,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(state.result).then(resolve),
      }),
    }));
  });

  it("loads directly assigned applicants even when the manager has no downline", async () => {
    state.rpc.mockResolvedValue({ data: [], error: null });
    state.result.data = [{
      id: "00000000-0000-4000-8000-000000000003", first_name: "Direct", last_name: "Applicant",
      created_at: "2026-11-27T12:00:00Z",
    }];
    mount();
    expect((await screen.findAllByText("Direct Applicant")).length).toBeGreaterThan(0);
    expect(state.fields.eq).toHaveBeenCalledWith("hiring_manager_user_id", state.manager);
    expect(state.fields.or).not.toHaveBeenCalled();
  });

  it("includes direct ownership alongside all existing attribution paths", async () => {
    const agent = "00000000-0000-4000-8000-000000000002";
    state.rpc.mockResolvedValue({ data: [{ agent_id: agent }], error: null });
    mount();
    await waitFor(() => expect(state.fields.or).toHaveBeenCalledWith(
      `hiring_manager_user_id.eq.${state.manager},assigned_agent_id.in.(${agent}),referral_manager_id.in.(${agent}),recruiter_id.in.(${agent})`,
    ));
  });

  it("shows the failed team read and retries it before querying applications", async () => {
    state.rpc.mockResolvedValueOnce({ data: null, error: { message: "Scope unavailable" } });
    state.rpc.mockResolvedValueOnce({ data: [], error: null });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your team scope. Scope unavailable");
    expect(screen.queryByText("No active applications in your scope")).not.toBeInTheDocument();
    expect(state.fields.eq).not.toHaveBeenCalled();
    expect(state.fields.or).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No active applications in your scope")).toBeInTheDocument();
    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.fields.eq).toHaveBeenCalledWith("hiring_manager_user_id", state.manager);
  });
});
