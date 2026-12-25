import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BoardPodium } from "@/components/competition/BoardPodium";
import { DialerWarmup } from "@/components/competition/DialerWarmup";
import { CompetitionNav } from "@/components/competition/CompetitionNav";
import { MemoryRouter } from "react-router-dom";
import { TeamMap } from "@/components/team/TeamMap";
import { rosterRow } from "@/tests/helpers/teamRosterFixtures";

describe("Galaxy competition", () => {
  it("puts the lead chip and the four links in one row, all four destinations present", () => {
    render(<MemoryRouter><CompetitionNav lead={<time>Fri, Dec 25</time>} /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Galaxy competition" });
    expect(nav.parentElement).toHaveClass("galaxy-circuit__row");
    expect(nav.previousElementSibling).toHaveTextContent("Fri, Dec 25");
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual(["Standings", "Team map", "Awards"]);
    expect(within(nav).getByRole("button", { name: "My pace" })).toBeInTheDocument();
  });
  it("navigates the visible hierarchy and opens the chosen person, even with an absent upline", () => {
    const open = vi.fn();
    render(<TeamMap rows={[rosterRow({agent_id:"m",full_name:"Team Lead",manager_id:"outside"}),rosterRow({agent_id:"c",full_name:"New Rep",manager_id:"m"})]} onOpen={open} />);
    expect(screen.getByRole("heading",{name:"Team Lead"})).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("list",{name:"Direct reports"})).getByRole("button",{name:/New Rep/}));
    expect(screen.getByRole("heading",{name:"New Rep"})).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"View person"}));
    expect(open).toHaveBeenCalledWith("c");
    fireEvent.click(screen.getByRole("button",{name:/Upline.*Team Lead/}));
    fireEvent.change(screen.getByRole("searchbox"),{target:{value:"New Rep"}});
    fireEvent.click(screen.getByRole("button",{name:"New Rep"}));
    expect(screen.getByRole("heading",{name:"New Rep"})).toBeInTheDocument();
  });
  it("keeps ties, skips zero scores and jumps to the correct ranked row", () => {
    const entries = [{id:"a",rank:1,name:"First team",value:8},{id:"b",rank:1,name:"Next team",value:8},{id:"c",rank:3,name:"Quiet team",value:0}];
    render(<><BoardPodium entries={entries} unit="Recruits" /><div id="galaxy-standing-b" tabIndex={-1}>Next team details</div></>);
    expect(screen.getAllByRole("button",{name:/Show rank 1/})).toHaveLength(2);
    expect(screen.queryByRole("button",{name:/Quiet team/})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:/Show rank 1, Next team/}));
    expect(document.activeElement).toHaveTextContent("Next team details");
  });
  it("grades a practice round, explains wrong answers and supports replay", () => {
    render(<DialerWarmup />);
    fireEvent.click(screen.getByRole("button",{name:"Start practice"}));
    fireEvent.click(screen.getByRole("button",{name:"Team map"}));
    expect(screen.getByRole("status")).toHaveTextContent("The answer is My Leads");
    fireEvent.click(screen.getByRole("button",{name:"Next question"}));
    fireEvent.click(screen.getByRole("button",{name:/A callback/}));
    fireEvent.click(screen.getByRole("button",{name:"Next question"}));
    fireEvent.click(screen.getByRole("button",{name:"Posted annual premium"}));
    fireEvent.click(screen.getByRole("button",{name:"See result"}));
    expect(screen.getByRole("status")).toHaveTextContent("2 of 3 correct");
    fireEvent.click(screen.getByRole("button",{name:"Play again"}));
    expect(screen.getByText("Question 1 of 3")).toBeInTheDocument();
  });
});
