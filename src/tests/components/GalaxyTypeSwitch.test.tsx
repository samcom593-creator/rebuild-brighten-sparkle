import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { GalaxyTypeSwitch } from "@/components/dialer/GalaxyTypeSwitch";
import { typeTarget, type DialLine } from "@/lib/galaxyDialPulse";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";

const state = useDialerEngine.getState;
afterEach(() => act(() => state().restart()));

it("offers both lead types while live, waits for the call to finish, and shows no lead counts", () => {
  state().start("fixture", "GXOHVET");
  state().setCallStatus("incall");
  render(<GalaxyTypeSwitch campaign="GXOHVET" types={["VET", "FEX"]} />);
  expect(screen.getByRole("radio", { name: "Veterans" })).toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: "Final expense" }));
  expect(state().typeAsk).toBe("FEX");
  expect(screen.getByRole("radio", { name: "Final expense · after this call" })).toBeChecked();
  expect(screen.getByRole("radiogroup")).not.toHaveTextContent(/\d/);
  fireEvent.click(screen.getByRole("radio", { name: "Veterans" }));
  expect(state().typeAsk).toBeNull();
});

it("offers POS even with one campaign and stays hidden on the test line", () => {
  const { container, rerender } = render(<GalaxyTypeSwitch campaign="GXOHVET" types={["VET"]} />);
  expect(screen.queryByRole("radio", { name: /POS/ })).toBeNull();
  rerender(<GalaxyTypeSwitch campaign="GXOHVET" types={["VET"]} onPos={() => state().selectPos(true)} />);
  expect(screen.getByRole("radio", { name: /POS/ })).toBeDisabled();
  act(() => state().setCallStatus("paused"));
  fireEvent.click(screen.getByRole("radio", { name: /POS/ }));
  expect(state().posOnly).toBe(true);
  expect(state().typeAsk).toBeNull();
  expect(screen.getByRole("radio", { name: "Veterans" })).not.toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: "Veterans" }));
  expect(state().posOnly).toBe(false);
  rerender(<GalaxyTypeSwitch campaign="GXTEST" types={["VET", "FEX"]} />);
  expect(container).toBeEmptyDOMElement();
});

it("picks the state they are on first, then their other states, then the shared line", () => {
  const l = (id: string, ready: number, on = true): DialLine => ({ id, on, ready, dials: 0, live: 0, drops: 0, dialed10: 0, live10: 0 });
  const lines = [l("GXUSFEX", 9000), l("GXKYFEX", 500), l("GXOHFEX", 5)];
  expect(typeTarget("GXOHVET", "FEX", lines)).toBe("GXKYFEX");
  expect(typeTarget("GXKYVET", "FEX", [...lines.slice(0, 2), { ...lines[2], live: 6, dials: 30 }])).toBe("GXOHFEX");
  expect(typeTarget("GXOHVET", "FEX", [lines[0], lines[1], l("GXOHFEX", 0)])).toBe("GXKYFEX");
  expect(typeTarget("GXOHVET", "FEX", [lines[0], l("GXKYFEX", 500, false)])).toBe("GXUSFEX");
  expect(typeTarget("GXOHVET", "FEX", lines, ["GXOHFEX"])).toBe("GXKYFEX");
  expect(typeTarget("GXOHVET", "GEN", lines)).toBeNull();
});
