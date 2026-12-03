/** RecoveryCasesDueCard (2026-12-02): Home says how many recovery cases are due, and says nothing it could not read. */
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, auth } = vi.hoisted(() => ({
  rpc: vi.fn(),
  auth: { user: { id: "producer-1" } as { id: string } | null },
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: auth.user }) }));

import { RecoveryCasesDueCard } from "@/components/dashboard/RecoveryCasesDueCard";
import { RECOVERY_DUE_COUNT_KEY } from "@/lib/recoveryDueCount";

function renderCard(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const view = render(<QueryClientProvider client={client}><MemoryRouter><RecoveryCasesDueCard /></MemoryRouter></QueryClientProvider>);
  return { ...view, client };
}
/** Wait until the read has finished one way or the other, so "renders nothing" is not just "still loading". */
const stateOf = (client: QueryClient, userId = "producer-1") => client.getQueryState([...RECOVERY_DUE_COUNT_KEY, userId]);
async function settled(client: QueryClient, userId = "producer-1") {
  await waitFor(() => {
    const state = stateOf(client, userId);
    expect(state?.fetchStatus).toBe("idle");
    expect(state?.status).not.toBe("pending");
  });
}

describe("RecoveryCasesDueCard", () => {
  beforeEach(() => { rpc.mockReset(); auth.user = { id: "producer-1" }; });

  it("says how many cases are due and links to the recovery queue", async () => {
    rpc.mockResolvedValue({ data: 5, error: null });
    renderCard();
    const card = await screen.findByTestId("recovery-cases-due");
    expect(card.textContent).toContain("5 recovery cases due");
    expect(screen.getByRole("link", { name: /Open my recovery queue/ }).getAttribute("href")).toBe("/dashboard/client-service");
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("client_service_due_count");
  });

  it("uses the singular for one case", async () => {
    rpc.mockResolvedValue({ data: 1, error: null });
    renderCard();
    expect((await screen.findByTestId("recovery-cases-due")).textContent).toContain("1 recovery case due");
  });

  it("renders nothing when zero cases are due", async () => {
    rpc.mockResolvedValue({ data: 0, error: null });
    const { container, client } = renderCard();
    await settled(client);
    expect(stateOf(client)?.status).toBe("success");
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the read fails, and never a zero", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "permission denied", code: "42501" } });
    const { container, client } = renderCard();
    await settled(client);
    expect(stateOf(client)?.status).toBe("error");
    expect(container).toBeEmptyDOMElement();
    expect(container.textContent).not.toContain("0");
  });

  it.each([
    ["no answer about who is asking", null],
    ["text instead of a number", "3"],
    ["a negative number", -1],
    ["a fraction", 2.5],
    ["an object", { due: 4 }],
  ])("treats %s as unknown and renders nothing", async (_label, data) => {
    rpc.mockResolvedValue({ data, error: null });
    const { container, client } = renderCard();
    await settled(client);
    expect(stateOf(client)?.status).toBe("error");
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing while the count is still loading", async () => {
    rpc.mockReturnValue(new Promise(() => {}));
    const { container } = renderCard();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("does not ask at all when nobody is signed in", async () => {
    auth.user = null;
    const { container } = renderCard();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rpc).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("stops showing an earlier count once a refresh fails", async () => {
    rpc.mockResolvedValueOnce({ data: 3, error: null });
    const { container, client } = renderCard();
    expect((await screen.findByTestId("recovery-cases-due")).textContent).toContain("3 recovery cases due");
    rpc.mockResolvedValueOnce({ data: null, error: { message: "timeout" } });
    await client.invalidateQueries({ queryKey: RECOVERY_DUE_COUNT_KEY });
    await settled(client);
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps each signed-in person's count apart", async () => {
    rpc.mockResolvedValueOnce({ data: 4, error: null });
    const first = renderCard();
    expect((await screen.findByTestId("recovery-cases-due")).textContent).toContain("4 recovery cases due");
    first.unmount();
    auth.user = { id: "producer-2" };
    rpc.mockResolvedValueOnce({ data: 0, error: null });
    const second = renderCard(first.client);
    await settled(second.client, "producer-2");
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(stateOf(second.client, "producer-2")?.data).toBe(0);
    expect(stateOf(second.client, "producer-1")?.data).toBe(4);
    expect(second.container).toBeEmptyDOMElement();
  });
});
