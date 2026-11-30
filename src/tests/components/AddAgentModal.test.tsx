import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddAgentModal } from "@/components/dashboard/AddAgentModal";

const { invoke, rpc } = vi.hoisted(() => ({ invoke: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc, functions: { invoke } } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: false }) }));

describe("AddAgentModal agent hiring", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["licensed", "Licensed Agent"],
    ["unlicensed", "Unlicensed Recruit"],
  ])("creates a %s hire link scoped to the signed-in agent", async (status, path) => {
    const url = "https://apex-financial.org/hire/test-invite";
    rpc.mockResolvedValue({ data: { url }, error: null });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddAgentModal inviteOnly />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Hire an Agent" }));
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(`^${path}`) }));
    expect(screen.queryByLabelText(/assign to manager/i)).toBeNull();
    expect(screen.queryByLabelText(/first name/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Create & copy ${status} link` }));

    expect(await screen.findByRole("link", { name: "Open link" })).toHaveAttribute("href", url);
    expect(rpc).toHaveBeenCalledWith("generate_invite_token", {
      p_kind: "hire",
      p_expires_hours: 168,
      p_target_role: `hired_${status}`,
      p_target_manager_id: undefined,
      p_prefill: { license_status: status, license_status_locked: true, source: "add_agent" },
      p_notes: `Add Agent · ${status}`,
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});
