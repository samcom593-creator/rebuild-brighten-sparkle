/**
 * Command Center decisions, shipped and rooms (MP-319 rung 4): an answer leaves
 * the screen only after the undo window, Undo stops it, and only the owner of
 * the row ever sees a button.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MS } from "@/components/command-center/DecisionCard";
import { supabase } from "@/integrations/supabase/client";
import { demoRow } from "@/lib/command-center/demoData";
import type { CcRow } from "@/lib/command-center/types";
import CommandCenterPage from "@/pages/command-center/CommandCenterPage";

type RpcFn = (fn: string, args?: Record<string, unknown>) => Promise<unknown>;
const rpc = vi.mocked(supabase.rpc as unknown as RpcFn);

const card = {
  id: "card-1",
  title: "Run the weekend ads?",
  why: "The pieces are ready.",
  options: [
    { label: "Yes", cost: "$40 a week" },
    { label: "Not now", cost: null },
  ],
};
let answerError: Error | null;
const sent = () => rpc.mock.calls.filter(([fn]) => fn === "command_center_answer");

async function open(over: Partial<CcRow> = {}, entry = "/dashboard/command-center") {
  const row = { ...demoRow, payload: { ...demoRow.payload, cards: [card] }, ...over };
  rpc.mockImplementation(async (fn) => (fn === "command_center_get" ? { data: row, error: null } : { data: null, error: answerError }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <CommandCenterPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await pass(10);
  return view;
}
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const tap = (name: RegExp | string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  vi.useFakeTimers();
  rpc.mockReset();
  answerError = null;
});
afterEach(() => vi.useRealTimers());

describe("decision cards", () => {
  it("sends an answer only after the undo window, then folds the card", async () => {
    await open();
    expect(screen.getByRole("button", { name: /Waiting on you/ })).toHaveTextContent("1");
    expect(screen.getByRole("button", { name: /^Yes/ })).toHaveTextContent("$40 a week");
    tap(/^Yes/);
    await pass(UNDO_MS - 50);
    expect(sent()).toHaveLength(0);
    await pass(100);
    expect(sent()).toEqual([["command_center_answer", { p_slug: "sample", p_card_id: "card-1", p_answer: "Yes" }]]);
    expect(screen.getByText("Answered: Yes")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Waiting on you/ })).toHaveTextContent("0");
  });

  it("sends nothing when Undo is tapped", async () => {
    await open();
    tap(/^Yes/);
    await pass(2_000);
    tap("Undo");
    await pass(UNDO_MS * 2);
    expect(sent()).toHaveLength(0);
    expect(screen.getByRole("button", { name: /^Yes/ })).toBeInTheDocument();
  });

  it("still sends when the owner leaves the page without Undo", async () => {
    const { unmount } = await open();
    tap("Not now");
    unmount();
    await pass(UNDO_MS + 50);
    expect(sent()).toHaveLength(1);
  });

  it("reopens an answered card on Change", async () => {
    await open({ answers: { "card-1": "Yes" } });
    expect(screen.getByText("Answered: Yes")).toBeInTheDocument();
    tap(/^Change/);
    tap("Not now");
    await pass(UNDO_MS + 50);
    expect(screen.getByText("Answered: Not now")).toBeInTheDocument();
  });

  it("says so and brings the buttons back when an answer is not saved", async () => {
    answerError = new Error("offline");
    await open();
    tap(/^Yes/);
    await pass(UNDO_MS + 50);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not send your answer.");
    expect(screen.getByRole("button", { name: /^Yes/ })).toBeInTheDocument();
    expect(screen.queryByText(/Answered/)).toBeNull();
  });

  it("shows no buttons to a viewer who is not the owner", async () => {
    await open({ can_answer: false });
    expect(screen.getByText("Waiting on the owner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Yes|Not now|Undo|Change/ })).toBeNull();
  });

  it("gives that viewer no Change button on an answered card", async () => {
    await open({ can_answer: false, answers: { "card-1": "Yes" } });
    expect(screen.getByText("Answered: Yes")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Change/ })).toBeNull();
  });

  it("answers the sample screen without a database call", async () => {
    await open({}, "/dashboard/command-center?demo=1");
    tap("Not now");
    await pass(UNDO_MS + 50);
    expect(screen.getByText("Answered: Not now")).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says when nothing is waiting", async () => {
    await open({ payload: { ...demoRow.payload, cards: [] } });
    expect(screen.getByText("Nothing is waiting on you.")).toBeInTheDocument();
  });
});

describe("shipped and rooms", () => {
  it("lists shipped work newest first and links only real proof", async () => {
    await open({
      payload: {
        ...demoRow.payload,
        shipped: [
          { title: "Older piece", when: "2026-12-26", proof_url: "javascript:alert(1)" },
          { title: "Newer piece", when: "2026-12-28", proof_url: "https://example.com/proof" },
        ],
      },
    });
    const shipped = document.getElementById("cc-shipped") as HTMLElement;
    const items = within(shipped).getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["Dec 28Newer pieceProof", "Dec 26Older piece"]);
    expect(screen.getAllByRole("link", { name: /^Proof/ })).toHaveLength(1);
  });

  it("opens this site's pages from the rooms and drops outside addresses", async () => {
    await open({
      payload: {
        ...demoRow.payload,
        rooms: [
          { label: "Recruiting", path: "/dashboard/admin" },
          { label: "Elsewhere", path: "//example.com" },
        ],
      },
    });
    expect(screen.getByRole("link", { name: "Recruiting" })).toHaveAttribute("href", "/dashboard/admin");
    expect(screen.queryByText("Elsewhere")).toBeNull();
  });

  it("draws a section only when the row turns it on", async () => {
    await open({ modules: ["agents"] });
    for (const heading of ["Shipped", "Rooms"]) expect(screen.queryByRole("heading", { name: heading })).toBeNull();
    expect(screen.queryByText(card.title)).toBeNull();
  });
});
