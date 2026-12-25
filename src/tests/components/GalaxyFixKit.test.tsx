import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { GalaxyFixKit } from "@/components/dialer/GalaxyFixKit";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn() } }));
vi.mock("@/components/dialer/GalaxyAudioDevices", () => ({ GalaxyAudioDevices: () => null }));
vi.mock("@/lib/galaxyDialer", () => ({ probeDialer: vi.fn(async () => true), sendDialerCommand: vi.fn(async () => true) }));

const session = { ok: true as const, login: "agent", pass: "secret", campaigns: ["GXUSVET"] };

beforeEach(() => useDialerEngine.setState({ callStatus: "ready" }));

function Page({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="galaxy-dialer" data-testid="page">
      <button type="button" onClick={() => setOpen(true)}>Fix my dialer</button>
      {open ? <GalaxyFixKit session={session} live onRestart={() => undefined} onClose={() => { onClose(); setOpen(false); }} onShowPhone={() => undefined} /> : null}
    </section>
  );
}

it("opens on the page body above the call screen, closes on Escape and gives focus back (finding 1)", () => {
  const onClose = vi.fn();
  render(<Page onClose={onClose} />);
  const opener = screen.getByRole("button", { name: "Fix my dialer" });
  opener.focus();
  fireEvent.click(opener);

  const panel = screen.getByRole("dialog", { name: "Fix my dialer" });
  expect(panel.parentElement).toBe(document.body);
  expect(screen.getByTestId("page")).not.toContainElement(panel);
  expect(panel).toHaveFocus();

  fireEvent.keyDown(document, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

it("turns Reload off during a call and no longer promises the line signs back in (finding 12)", () => {
  useDialerEngine.setState({ callStatus: "incall" });
  render(<GalaxyFixKit session={session} live onRestart={() => undefined} onClose={() => undefined} onShowPhone={() => undefined} />);
  const reload = screen.getByRole("button", { name: /Reload the whole page/ });
  expect(reload).toBeDisabled();
  expect(reload).toHaveTextContent("Not during a call. Hang up and save the outcome first.");
  expect(screen.queryByText(/signs back in/)).not.toBeInTheDocument();
});

it("keeps Reload on between calls and says the line closes (finding 12)", () => {
  render(<GalaxyFixKit session={session} live onRestart={() => undefined} onClose={() => undefined} onShowPhone={() => undefined} />);
  const reload = screen.getByRole("button", { name: /Reload the whole page/ });
  expect(reload).toBeEnabled();
  expect(reload).toHaveTextContent("It closes your line, so press Start dialing again after.");
});
