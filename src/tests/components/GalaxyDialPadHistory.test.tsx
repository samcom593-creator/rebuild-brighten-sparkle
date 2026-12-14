import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GalaxyDialPad } from "@/components/dialer/GalaxyDialPad";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

it("shows the newest logged call first after disconnect and refreshes without placing a call", async () => {
  const old = { phone10: "2025550100", at: "2026-12-14T12:00:00Z", first_name: "Older", status: "CALLBK" };
  const latest = { phone10: "2025550101", at: "2026-12-14T14:00:00Z", first_name: "Latest", status: "ERI" };
  rpc.mockResolvedValue({ data: [old, latest], error: null });
  const dial = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><GalaxyDialPad login="fixture" historyOnly dialing={false} now={Date.parse(latest.at)} onDial={dial} /></QueryClientProvider>);
  await screen.findByText("Latest");
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Latest");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByTitle("Call Latest")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Refresh calls" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  expect(dial).not.toHaveBeenCalled();
});
