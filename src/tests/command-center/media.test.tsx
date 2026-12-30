/**
 * Media (MP-319 rung 6): the toolbox opens by job, each piece says what it
 * proves and where it stands, and a row without media shows no empty heading.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/integrations/supabase/client";
import { demoRow } from "@/lib/command-center/demoData";
import type { CcPayload, CcRow } from "@/lib/command-center/types";
import CommandCenterPage from "@/pages/command-center/CommandCenterPage";

type RpcFn = (fn: string, args?: Record<string, unknown>) => Promise<unknown>;
const rpc = vi.mocked(supabase.rpc as unknown as RpcFn);

const media: CcPayload["media"] = {
  toolbox: [
    { job: "Cut and edit", name: "Clip cutter", used_for: "Cuts long video into shorts", cost: "Free" },
    { job: "Design", name: "Card maker", used_for: "Social cards", cost: "Prepaid credits" },
    { job: "Cut and edit", name: "Sound library", used_for: "Music for a cut", cost: "Check cost first" },
  ],
  pieces: [
    { name: "The Lesson", proves: "he knows the job", status: "Ready" },
    { name: "The Numbers", proves: "", status: "Held" },
  ],
};

function renderRow(row: Partial<CcRow>) {
  rpc.mockResolvedValue({ data: { ...demoRow, ...row }, error: null });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/dashboard/command-center"]}>
        <CommandCenterPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const withMedia = (value: CcPayload["media"]) => ({ payload: { ...demoRow.payload, media: value } });

beforeEach(() => {
  rpc.mockReset();
});

describe("Media", () => {
  it("groups tools by job, closed until tapped", async () => {
    renderRow(withMedia(media));
    const job = (await screen.findByText("Cut and edit")).closest("details") as HTMLDetailsElement;
    expect(job.open).toBe(false);
    expect(within(job).getByText("2")).toBeInTheDocument();
    expect(within(job).getByText("Clip cutter")).not.toBeVisible();
    await userEvent.click(screen.getByText("Cut and edit"));
    expect(job.open).toBe(true);
    expect(within(job).getByText("Sound library")).toBeInTheDocument();
    expect(within(job).getByText("Check cost first")).toBeInTheDocument();
    expect(within(job).queryByText("Card maker")).toBeNull();
  });

  it("shows what each piece proves and its status", async () => {
    renderRow(withMedia(media));
    const lesson = (await screen.findByText("The Lesson")).closest("li") as HTMLElement;
    expect(within(lesson).getByText("Proves: he knows the job")).toBeInTheDocument();
    expect(within(lesson).getByText("Ready")).toBeInTheDocument();
    const numbers = screen.getByText("The Numbers").closest("li") as HTMLElement;
    expect(within(numbers).getByText("Held")).toBeInTheDocument();
    expect(within(numbers).queryByText(/Proves/)).toBeNull();
  });

  it("shows only the list it has", async () => {
    renderRow(withMedia({ toolbox: [], pieces: media!.pieces }));
    expect(await screen.findByRole("heading", { name: "Pieces" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Toolbox" })).toBeNull();
  });

  it.each([
    ["no media", withMedia(undefined)],
    ["two empty lists", withMedia({ toolbox: [], pieces: [] })],
    ["the module turned off", { ...withMedia(media), modules: ["agents"] as CcRow["modules"] }],
  ])("shows no heading with %s", async (_case, row) => {
    renderRow(row);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("heading", { name: "Media" })).toBeNull();
  });
});
