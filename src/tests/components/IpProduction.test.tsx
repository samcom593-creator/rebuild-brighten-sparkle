import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
const auth = vi.hoisted(() => ({ userId: "viewer" as string | null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: auth.userId ? { id: auth.userId } : null }) }));

import { IpProduction } from "@/components/team/IpProduction";
import { parseIpProduction } from "@/lib/ipProduction";

const group = (deals: number, ap: number, posted_premium_deals = 0) => ({ deals, ap, posted_premium_deals });
const PAYLOAD = {
  agent_id: "agent-1", as_of: "2026-12-09",
  windows: {
    d30: {
      posted: { deals: 46, ap: 74605 },
      groups: { ip: group(14, 23803, 7), none: group(19, 28570, 19), pending: group(6, 7978, 1), fell_off: group(5, 10620), unreadable: group(2, 3109, 2) },
    },
    y1: {
      posted: { deals: 69, ap: 109786 },
      groups: { ip: group(21, 31406, 13), none: group(23, 36846, 23), pending: group(8, 10212, 3), fell_off: group(9, 18347, 4), unreadable: group(8, 12366, 8) },
    },
  },
  carriers_read: [{ carrier: "Chubb", last_seen_on: "2026-11-23" }, { carrier: "Ethos", last_seen_on: "2026-12-08" }],
};
const show = (agentId = "agent-1") => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><IpProduction agentId={agentId} /></QueryClientProvider>,
);

describe("IpProduction", () => {
  beforeEach(() => { auth.userId = "viewer"; rpc.mockReset(); rpc.mockResolvedValue({ data: PAYLOAD, error: null }); });

  it("leads with what the carrier shows issued and in force, against what was posted", async () => {
    show();
    expect(await screen.findByTestId("ip-d30-ip")).toHaveTextContent("$23,803");
    expect(rpc).toHaveBeenCalledWith("agent_ip_production", { p_agent_id: "agent-1" });
    const month = within(screen.getByTestId("ip-d30"));
    expect(month.getByText("14 of 46 deals posted are issued and in force. Posted $74,605.")).toBeInTheDocument();
    expect(screen.getByTestId("ip-y1-ip")).toHaveTextContent("$31,406");
    expect(within(screen.getByTestId("ip-y1")).getByText("21 of 69 deals posted are issued and in force. Posted $109,786.")).toBeInTheDocument();
  });

  it("names where the rest of the posted deals stand, and leaves out anything that is zero", async () => {
    show();
    expect(await screen.findByTestId("ip-d30-none")).toHaveTextContent("On no carrier record: 19 · $28,570");
    expect(screen.getByTestId("ip-d30-pending")).toHaveTextContent("Pending with the carrier: 6 · $7,978");
    expect(screen.getByTestId("ip-d30-fell_off")).toHaveTextContent("Fell off: 5 · $10,620");
    expect(screen.getByTestId("ip-d30-unreadable")).toHaveTextContent("A carrier we cannot read: 2 · $3,109");
    expect(screen.queryByTestId("ip-d30-at_risk")).not.toBeInTheDocument();
    expect(screen.queryByTestId("ip-d30-waiting")).not.toBeInTheDocument();
  });

  it("says when each carrier record was last read and when the posted premium stands in", async () => {
    show();
    const sources = await screen.findByTestId("ip-sources");
    expect(sources).toHaveTextContent("Carrier records last read: Chubb Nov 23, Ethos Dec 8.");
    expect(sources).toHaveTextContent("13 in-force policies use the posted premium, since the carrier gives none.");
  });

  it("says so plainly when nothing was posted, instead of a row of zeros", async () => {
    rpc.mockResolvedValue({ data: { agent_id: "agent-1", as_of: "2026-12-09", windows: {}, carriers_read: [] }, error: null });
    show();
    expect(await screen.findByTestId("ip-d30")).toHaveTextContent("No deals posted.");
    expect(screen.getByTestId("ip-y1")).toHaveTextContent("No deals posted.");
    expect(screen.queryByTestId("ip-d30-ip")).not.toBeInTheDocument();
    expect(screen.getByTestId("ip-sources")).toHaveTextContent("No carrier record has been read yet.");
  });

  it("shows nothing to someone who may not read this agent", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "not allowed" } });
    const { container } = show();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("treats a reply in another shape as a failed read, never as zero production", async () => {
    rpc.mockResolvedValue({ data: { policies: [] }, error: null });
    show();
    expect(await screen.findByText("IP production could not be read. Open the profile again to retry.")).toBeInTheDocument();
    expect(screen.queryByTestId("ip-d30")).not.toBeInTheDocument();
    expect(() => parseIpProduction({ agent_id: "a", windows: { d30: { posted: { deals: "46" } } } })).toThrow("expected shape");
    expect(() => parseIpProduction({ agent_id: "a", windows: { d30: { posted: { deals: -1 } } } })).toThrow("expected shape");
  });

  it("does not ask before the viewer is signed in", () => {
    auth.userId = null;
    const { container } = show();
    expect(rpc).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("uses the singular for one deal and one policy", async () => {
    rpc.mockResolvedValue({ data: { agent_id: "agent-1", as_of: "2026-12-09",
      windows: { d30: { posted: { deals: 1, ap: 1200 }, groups: { ip: group(1, 1100, 1) } }, y1: { posted: { deals: 1, ap: 1200 }, groups: { ip: group(1, 1100, 1) } } },
      carriers_read: [{ carrier: "Ethos", last_seen_on: null }] }, error: null });
    show();
    expect(await within(await screen.findByTestId("ip-d30")).findByText("1 of 1 deal posted is issued and in force. Posted $1,200.")).toBeInTheDocument();
    expect(screen.getByTestId("ip-sources")).toHaveTextContent("Ethos not yet");
    expect(screen.getByTestId("ip-sources")).toHaveTextContent("1 in-force policy uses the posted premium");
  });
});
