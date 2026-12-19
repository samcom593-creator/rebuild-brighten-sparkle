import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GalaxyDialPulse } from "@/components/dialer/GalaxyDialPulse";
import type { DialPulse } from "@/lib/galaxyDialPulse";

const { loadPulse, engine } = vi.hoisted(() => ({
  loadPulse: vi.fn<() => Promise<DialPulse>>(),
  engine: { callStatus: "ready" },
}));

vi.mock("@/lib/galaxyDialerQueries", () => ({
  loadPulse,
  pulseKey: (campaign: string) => ["dial-pulse", campaign],
}));

vi.mock("@/lib/galaxyDialerEngine", () => ({
  useDialerEngine: (select: (state: typeof engine) => unknown) => select(engine),
}));

it("tells an agent the dialer is working and skipping voicemail, with no dial counter (Sam 2026-12-18)", async () => {
  const at = Math.floor(Date.now() / 1000);
  loadPulse.mockResolvedValue({
    ok: true, campaign: "GXUSVET", vm: 3, dialed: 24,
    recent: [{ at, k: "vm" }, { at: at - 1, k: "na" }],
  });
  const client = new QueryClient();
  const panel = () => (
    <QueryClientProvider client={client}>
      <GalaxyDialPulse campaign="GXUSVET" />
    </QueryClientProvider>
  );
  const view = render(panel());

  expect(await screen.findByText("Dialing for you · voicemails skipped automatically")).toBeVisible();
  expect(document.body.textContent).not.toMatch(/\d+\s+(attempts?|voicemails?|leads?)\b/i);
  expect(screen.getByText("Voicemail skipped · dialing continues")).toBeVisible();
  expect(screen.queryByText(/24 called/)).not.toBeInTheDocument();

  engine.callStatus = "paused";
  view.rerender(panel());
  expect(screen.getByText("Voicemail skipped automatically")).toBeVisible();
  expect(screen.queryByText(/dialing continues/)).not.toBeInTheDocument();
});

it("keeps the counts for the owner and never says an agent's line has no leads", async () => {
  const at = Math.floor(Date.now() / 1000);
  loadPulse.mockResolvedValue({ ok: true, campaign: "GXUSVET", vm: 3, dialed: 24, recent: [{ at, k: "vm" }] });
  const owner = render(<QueryClientProvider client={new QueryClient()}><GalaxyDialPulse campaign="GXUSVET" showCounts /></QueryClientProvider>);
  expect(await screen.findByText(/24/)).toBeVisible();
  owner.unmount();
  render(<QueryClientProvider client={new QueryClient()}><GalaxyDialPulse campaign="GXUSVET" noCallable /></QueryClientProvider>);
  expect(await screen.findByText("This line is quiet right now. Calls start as soon as leads are ready.")).toBeVisible();
  expect(document.body.textContent).not.toMatch(/no leads|callable/i);
});
