import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GalaxyCallScreenBoundary } from "@/components/dialer/GalaxyCallScreenBoundary";
import { matchHelpers, normalizeHelpers, type Helper } from "@/lib/galaxyDialerHelpers";

const { sendDialerCommand } = vi.hoisted(() => ({ sendDialerCommand: vi.fn(async () => true) }));
vi.mock("@/lib/galaxyDialer", () => ({ sendDialerCommand }));

let explode = true;
function CallScreen() {
  if (explode) throw new Error("bad helper row");
  return <p>Call screen</p>;
}

it("keeps the dialer frame mounted when the call screen throws, with Hang up and a retry (finding 10)", async () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const session = { login: "agent", pass: "secret" };
  render(
    <div>
      <iframe title="Dialer phone" />
      <GalaxyCallScreenBoundary session={session} compact={false}><CallScreen /></GalaxyCallScreenBoundary>
    </div>,
  );

  expect(screen.getByTitle("Dialer phone")).toBeInTheDocument();
  expect(screen.getByText("The call screen hit a problem")).toBeVisible();
  expect(screen.getByText("Your call is still on. Try the call screen again, or hang up from here.")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Hang up" }));
  expect(sendDialerCommand).toHaveBeenCalledWith(session, { fn: "hangup" });
  expect(await screen.findByText("Hang up sent.")).toBeVisible();

  explode = false;
  fireEvent.click(screen.getByRole("button", { name: "Try the call screen again" }));
  expect(screen.getByText("Call screen")).toBeVisible();
  expect(screen.getByTitle("Dialer phone")).toBeInTheDocument();
  quiet.mockRestore();
});

it("shows the short bar version of the same fallback on other pages (finding 10)", () => {
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  explode = true;
  render(<GalaxyCallScreenBoundary session={{ login: "a", pass: "b" }} compact><CallScreen /></GalaxyCallScreenBoundary>);
  expect(screen.getByRole("region", { name: "Your dialer line" })).toHaveTextContent("The call screen hit a problem. Your call is still on.");
  expect(screen.getByRole("button", { name: "Hang up" })).toBeVisible();
  quiet.mockRestore();
});

it("never throws on a teammate with no name in Bring in help (finding 10)", () => {
  const rows = normalizeHelpers([
    { agent_id: "1", name: null, phone: "5551234567", on_dialer: true, deals_30d: 0, owner: false },
    { agent_id: "2", name: "  ", phone: "5551234568", on_dialer: false, deals_30d: 1, owner: false },
    { agent_id: "3", name: "Ana Diaz", phone: "5551234569", on_dialer: true, deals_30d: 4, owner: false },
  ]);
  expect(rows.map((h) => h.name)).toEqual(["Teammate", "Teammate", "Ana Diaz"]);
  expect(matchHelpers(rows, "ana").map((h) => h.agent_id)).toEqual(["3"]);
  // A raw server row that skipped normalizing still cannot take the call screen down.
  const raw = [{ ...rows[2], name: null }] as unknown as Helper[];
  expect(() => matchHelpers(raw, "ana")).not.toThrow();
  expect(matchHelpers(raw, "ana")).toEqual([]);
});
