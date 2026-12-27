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

function renderPulse() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <GalaxyDialPulse campaign="GXUSVET" />
    </QueryClientProvider>,
  );
}

it("warns a Ready agent after 3 quiet minutes instead of saying it is still dialing (finding 2)", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const tenMinutesAgo = Date.now() - 10 * 60_000;
  Object.assign(engine, { callStatus: "ready", callStatusAt: tenMinutesAgo, moveNote: null, run: { userId: "u1", campaign: "GXUSVET", round: 1, at: tenMinutesAgo } });
  loadPulse.mockResolvedValue({ ok: true, campaign: "GXUSVET", vm: 0, dialed: 2, last_at: nowSec - 5 * 60, recent: [{ at: nowSec - 5 * 60, k: "na" }] });
  renderPulse();

  expect(await screen.findByText("Nothing dialed in the last 3 minutes. If you are on Ready, tap Fix my dialer.")).toBeVisible();
  expect(screen.queryByText("Still dialing. Stay ready for the next call.")).not.toBeInTheDocument();
});

it("says the activity is behind instead of checking forever when the pulse answers no (finding 2)", async () => {
  Object.assign(engine, { callStatus: "paused", run: null });
  loadPulse.mockResolvedValue({ ok: false, reason: "stale" });
  renderPulse();

  expect(await screen.findByText("Dialer activity is running more than 5 minutes behind.")).toBeVisible();
  expect(screen.queryByText("Checking this queue's activity")).not.toBeInTheDocument();
});
