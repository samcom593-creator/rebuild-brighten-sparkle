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

it("shows call attempts and voicemail skips to an agent without the owner inventory view", async () => {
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

  expect(await screen.findByText("24 attempts on this queue · 3 voicemails skipped · last 10 min")).toBeVisible();
  expect(screen.getByText("Voicemail skipped · dialing continues")).toBeVisible();
  expect(screen.queryByText(/24 called/)).not.toBeInTheDocument();

  engine.callStatus = "paused";
  view.rerender(panel());
  expect(screen.getByText("Voicemail skipped automatically")).toBeVisible();
  expect(screen.queryByText(/dialing continues/)).not.toBeInTheDocument();
});
