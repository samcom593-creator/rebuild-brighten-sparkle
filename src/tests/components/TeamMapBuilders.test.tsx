import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { TeamMap } from "@/components/team/TeamMap";
import type { RosterRow } from "@/lib/teamRoster";
import type { ActivityState } from "@/lib/teamActivity";

const person = (agent_id: string, full_name: string, manager_id: string | null = null): RosterRow =>
  ({ agent_id, full_name, manager_id, avatar_url: null, mtd_alp: null }) as RosterRow;

describe("TeamMap · builders in green (owner, 2026-12-09)", () => {
  const rows = [person("o", "Owner"), person("b", "Builder", "o"), person("r1", "Recruit One", "b"), person("r2", "Recruit Two", "b"), person("s", "Solo", "o"), person("q", "Quiet Lead", "o")];
  const stateById = new Map<string, ActivityState>([["o", "active"], ["b", "active"], ["r1", "active"], ["r2", "active"], ["s", "active"], ["q", "quiet"]]);

  it("shows off the people with active direct reports and jumps to them", () => {
    render(<TeamMap rows={rows} onOpen={() => {}} stateById={stateById} />);
    const strip = screen.getByLabelText("People building a team");
    expect(strip.textContent).toContain("Builder2 active");
    expect(strip.textContent).toContain("Owner2 active");
    expect(strip.textContent).not.toContain("Solo");
    fireEvent.click(within(strip).getByRole("button", { name: /Builder.*2 active/ }));
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Builder");
    expect(screen.getByText("Building · 2 active")).toBeTruthy();
  });

  it("marks a quiet person kept on the map and leaves an ordinary branch alone", () => {
    render(<TeamMap rows={rows} onOpen={() => {}} stateById={stateById} />);
    fireEvent.click(within(screen.getByLabelText("People building a team")).getByRole("button", { name: /Owner.*2 active/ }));
    const branches = screen.getByLabelText("Direct reports");
    expect(branches.textContent).toContain("Quiet LeadQuiet");
    expect(branches.textContent).toContain("SoloNo team yet");
  });

  it("draws the plain map when no activity is known", () => {
    render(<TeamMap rows={rows} onOpen={() => {}} />);
    expect(screen.queryByLabelText("People building a team")).toBeNull();
    expect(screen.queryByText("Quiet")).toBeNull();
  });
});

describe("TeamMap · galaxy and legs (owner, 2026-12-09)", () => {
  const rows = [person("o", "Owner"), person("b", "Builder", "o"), person("r1", "Recruit One", "b"), person("r2", "Recruit Two", "b"), person("s", "Solo", "o"), person("q", "Quiet Lead", "o")];
  rows[2].mtd_alp = 1200; rows[3].mtd_alp = "800";
  const stateById = new Map<string, ActivityState>([["o", "active"], ["b", "active"], ["r1", "active"], ["r2", "active"], ["s", "active"], ["q", "quiet"]]);

  it("opens on the top of the tree and lists legs biggest first with their totals", () => {
    render(<TeamMap rows={rows} onOpen={() => {}} stateById={stateById} />);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Owner");
    expect(screen.getByText("5 in this galaxy · 4 active")).toBeTruthy();
    const legs = within(screen.getByLabelText("Legs")).getAllByRole("button");
    expect(legs[0].textContent).toBe("Builder3 active · 3 people · $2,000");
    expect(legs.map(b => b.textContent?.split(/\d/)[0])).toEqual(["Builder", "Solo", "Quiet Lead"]);
    fireEvent.click(legs[0]);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("Builder");
  });

  it("survives a manager loop", () => {
    const loop = [person("a", "A", "b"), person("b", "B", "a")];
    render(<TeamMap rows={loop} onOpen={() => {}} />);
    expect(screen.getByRole("heading", { level: 3 })).toBeTruthy();
  });
});
