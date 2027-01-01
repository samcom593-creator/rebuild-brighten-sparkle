import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { TeamMap } from "@/components/team/TeamMap";
import type { RosterRow } from "@/lib/teamRoster";

const person = (agent_id: string, full_name: string, manager_id: string | null, created_at: string): RosterRow =>
  ({ agent_id, full_name, manager_id, avatar_url: null, mtd_alp: null, created_at }) as RosterRow;

// Local dates: the month's 1st is the replay's first day.
const rows = [
  person("o", "Owner", null, "2026-10-01T12:00:00"),
  person("a", "Ada", "o", "2026-11-05T12:00:00"),
  person("b", "Ben", "o", "2026-12-03T12:00:00"),
  person("c", "Cy", "a", "2026-12-09T12:00:00"),
];
const step = (n: number, ms = 420) => { for (let i = 0; i < n; i++) act(() => { vi.advanceTimersByTime(ms); }); };
const planets = () => within(screen.getByLabelText("Direct reports")).queryAllByRole("button").map(b => b.textContent);

describe("TeamMap · watch it grow (owner, 2026-12-11)", () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("replays the month a day at a time, then returns to the live galaxy", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-11T15:00:00"));
    render(<TeamMap rows={rows} onOpen={() => {}} homeId="o" />);
    expect(screen.getByLabelText("This galaxy").textContent).toContain("This month");
    fireEvent.click(screen.getByRole("button", { name: "Watch it grow" }));
    // Before the 1st: only Ada was here; Ben has not joined yet.
    expect(screen.getByRole("status").textContent).toContain("Before December 1");
    expect(planets()).toHaveLength(1);
    expect(planets()[0]).toContain("Ada");
    expect(screen.getByLabelText("This galaxy").textContent).not.toContain("This month");
    step(3);
    expect(screen.getByRole("status").textContent).toContain("December 3");
    expect(planets().join(" ")).toContain("Ben");
    step(8);
    expect(screen.getByRole("status").textContent).toContain("December 11");
    expect(screen.getByLabelText("This galaxy").textContent).toContain("+2");
    step(1, 1600);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Watch it grow" })).toBeTruthy();
    expect(planets()).toHaveLength(2);
  });

  it("stops when the viewer flies somewhere else", () => {
    // The button needs someone who joined this month, so the month is pinned to the fixture's.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T15:00:00"));
    render(<TeamMap rows={rows} onOpen={() => {}} homeId="o" />);
    fireEvent.click(screen.getByRole("button", { name: "Watch it grow" }));
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    fireEvent.click(within(screen.getByLabelText("Legs")).getByRole("button", { name: /Ada/ }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Ada");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("flies the camera into a tapped planet and back out on Upline", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    const { container } = render(<TeamMap rows={rows} onOpen={() => {}} homeId="o" />);
    expect(container.querySelector(".galaxy-orbit--arrive")).toBeNull();
    fireEvent.click(within(screen.getByLabelText("Direct reports")).getByRole("button", { name: /Ada/ }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Ada");
    expect(container.querySelector(".galaxy-orbit--arrive")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Upline/ }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Owner");
    expect(container.querySelector(".galaxy-orbit--depart")).not.toBeNull();
  });
});
