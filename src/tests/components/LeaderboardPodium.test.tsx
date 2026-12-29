/**
 * The podium and the your-position card on the Leaderboard page.
 *
 * Pinned here: the podium shows only the top three of the SAME sorted rows the list shows, with
 * the same name format and the same figure; DOM order is place one, two, three and CSS order
 * places second left, first middle and tallest, third right; a tap does what the row's tap does;
 * fewer than three rows shows only the places that exist and no rows renders nothing; the rise
 * runs once on mount and is off under reduced motion. The your-position card computes only from
 * the rows on the page: rank of N, the gap to the row directly above in the board's value, or
 * the lead over second when first, and nothing at all when the viewer has no row.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Podium } from "@/components/leaderboard/Podium";
import { YourPositionCard } from "@/components/leaderboard/YourPositionCard";
import type { TeamBoardRow } from "@/lib/leaderboardBoard";

const reduceMotion = vi.hoisted(() => ({ value: false }));
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, useReducedMotion: () => reduceMotion.value };
});

afterEach(() => { reduceMotion.value = false; });

const JONTAY = "95759777-1432-4210-8e9b-f174d79685a2";
const EDWIN = "b541becd-0c94-49f6-8186-316a2caa9d07";
const MEJA = "f9bbec20-366e-41e6-a912-c0e309be8702";

function row(over: Partial<TeamBoardRow> & { rank: number; agentKey: string }): TeamBoardRow {
  return {
    agentId: over.agentKey, name: "Agent", avatarUrl: null, deals: 4, ap: 1000, monthAp: 1000,
    readable: false, firstPolicyDate: null, agency: "APEX Financial", departed: false,
    isViewer: false, cheers: 0, cheeredByMe: false, cheerNames: [], ...over,
  };
}

const TOP_THREE = [
  row({ rank: 1, agentKey: JONTAY, name: "Jontay Taylor", ap: 41307.32, readable: true }),
  row({ rank: 2, agentKey: EDWIN, name: "Edwin Ac-lumor", ap: 38302, readable: true }),
  row({ rank: 3, agentKey: MEJA, name: null, ap: 10205.04 }),
];

function renderPodium(rows: TeamBoardRow[]) {
  return render(
    <MemoryRouter>
      <Podium rows={rows} />
    </MemoryRouter>,
  );
}

describe("podium", () => {
  it("shows the top three in DOM order one, two, three and the same names and figures as the rows", () => {
    const { container } = renderPodium(TOP_THREE);
    const places = Array.from(container.querySelectorAll("ol > li"));
    expect(places).toHaveLength(3);
    const ranks = places.map((li) => li.querySelector(".sr-only")?.parentElement?.textContent?.replace("Place ", "").trim());
    expect(ranks).toEqual(["1", "2", "3"]);
    // CSS order puts second left, first middle and tallest, third right.
    expect(places[0].className).toContain("order-2");
    expect(places[1].className).toContain("order-1");
    expect(places[2].className).toContain("order-3");
    expect(screen.getByText("Jontay Taylor")).toBeInTheDocument();
    expect(screen.getByText("Edwin Ac-lumor")).toBeInTheDocument();
    // No name on file shows the same dash the rows show (in the name and in the initials fallback).
    expect(screen.getAllByText("—")).toHaveLength(2);
    // The figure is the posted-AP value in the format the rows use, rounded to whole dollars.
    expect(screen.getByText(/\$41,307/)).toBeInTheDocument();
    expect(screen.getByText(/\$38,302/)).toBeInTheDocument();
    expect(screen.getByText(/\$10,205/)).toBeInTheDocument();
    // First is the tallest block.
    expect(places[0].querySelector(".h-16")).not.toBeNull();
    expect(places[1].querySelector(".h-12")).not.toBeNull();
    expect(places[2].querySelector(".h-9")).not.toBeNull();
  });

  it("a tap goes where the row's tap goes: a readable row opens the profile, a closed one does nothing", () => {
    const { container } = renderPodium(TOP_THREE);
    const places = Array.from(container.querySelectorAll("ol > li"));
    // Rank 1 and 2 are readable: the place is a link to the same profile the row's name opens.
    expect(places[0].querySelector("a")?.getAttribute("href")).toBe(`/dashboard/profile?agentId=${JONTAY}`);
    expect(places[1].querySelector("a")?.getAttribute("href")).toBe(`/dashboard/profile?agentId=${EDWIN}`);
    // Rank 3 is not readable: no link at all, exactly like its row.
    expect(places[2].querySelector("a")).toBeNull();
  });

  it("with two rows shows only the two places that exist", () => {
    const { container } = renderPodium(TOP_THREE.slice(0, 2));
    const places = container.querySelectorAll("ol > li");
    expect(places).toHaveLength(2);
    expect(screen.getByText("Jontay Taylor")).toBeInTheDocument();
    expect(screen.getByText("Edwin Ac-lumor")).toBeInTheDocument();
    const badges = Array.from(container.querySelectorAll(".sr-only")).map((el) => el.parentElement?.textContent);
    expect(badges).toContain("Place 1");
    expect(badges).toContain("Place 2");
  });

  it("with one row shows only that place", () => {
    const { container } = renderPodium([TOP_THREE[0]]);
    expect(container.querySelectorAll("ol > li")).toHaveLength(1);
    expect(screen.getByText("Jontay Taylor")).toBeInTheDocument();
    expect(container.querySelector(".sr-only")?.parentElement?.textContent).toBe("Place 1");
  });

  it("with no rows renders nothing", () => {
    const { container } = renderPodium([]);
    expect(container.innerHTML).toBe("");
  });

  it("the blocks rise once on mount, and the rise is off under reduced motion", () => {
    const { container } = renderPodium(TOP_THREE);
    const blocks = Array.from(container.querySelectorAll('span[aria-hidden="true"]'));
    // With motion on, each block starts collapsed at the bottom (scaleY 0 from transform-origin bottom).
    const risen = blocks.filter((el) => (el as HTMLElement).style.transformOrigin === "bottom");
    expect(risen).toHaveLength(3);
    for (const el of risen) {
      expect((el as HTMLElement).style.transform).toContain("scaleY(0)");
    }

    reduceMotion.value = true;
    const reduced = renderPodium(TOP_THREE);
    const reducedBlocks = Array.from(reduced.container.querySelectorAll('span[aria-hidden="true"]'))
      .filter((el) => (el as HTMLElement).style.transformOrigin === "bottom");
    expect(reducedBlocks).toHaveLength(3);
    // Under reduced motion the blocks are up from the first paint: no scaleY initial state.
    for (const el of reducedBlocks) {
      expect((el as HTMLElement).style.transform).not.toContain("scaleY(0)");
    }
  });
});

describe("your position card", () => {
  it("a middle rank shows the rank of N and the gap to the row directly above", () => {
    const viewer = row({ rank: 2, agentKey: EDWIN, name: "Edwin Ac-lumor", ap: 38302, isViewer: true });
    const rows = [
      row({ rank: 1, agentKey: JONTAY, name: "Jontay Taylor", ap: 41307.32 }),
      viewer,
      row({ rank: 3, agentKey: MEJA, name: "Meja L Maka", ap: 10205.04 }),
    ];
    render(<YourPositionCard rows={rows} />);
    const card = screen.getByLabelText("Your position");
    expect(card).toBeInTheDocument();
    // The gap is the value the board sorts by: 41,307 - 38,302 = 3,005.
    expect(card.textContent).toContain("You are #2 of 3");
    expect(card.textContent).toContain("$3,005 behind Jontay Taylor.");
  });

  it("rank one says so and shows the lead over second", () => {
    const rows = [
      row({ rank: 1, agentKey: JONTAY, name: "Jontay Taylor", ap: 41307.32, isViewer: true }),
      row({ rank: 2, agentKey: EDWIN, name: "Edwin Ac-lumor", ap: 38302 }),
    ];
    render(<YourPositionCard rows={rows} />);
    const card = screen.getByLabelText("Your position");
    expect(card.textContent).toContain("You are #1 of 2");
    // 41,307 - 38,302 = 3,005.
    expect(card.textContent).toContain("You lead Edwin Ac-lumor by $3,005.");
  });

  it("a viewer with no row on the board renders nothing", () => {
    const { container } = render(
      <YourPositionCard rows={TOP_THREE} />,
    );
    expect(container.innerHTML).toBe("");
  });
});
