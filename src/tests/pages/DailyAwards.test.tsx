import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DailyAwards from "@/pages/DailyAwards";

const api = vi.hoisted(() => ({ list: vi.fn(), download: vi.fn(), rpc: vi.fn(), admin: true }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "member" }, isAdmin: api.admin }) }));
// The owner's top earners card is drawn on a canvas; here it is a marker that reports where it sits.
vi.mock("@/components/awards/TopEarnersPoster", () => ({
  default: ({ position, posters, onChange }: { position: number; posters: number; onChange: (next: { position: number }) => void }) =>
    <figure data-testid="top-earners" data-position={position} data-posters={posters}>
      <button onClick={() => onChange({ position: position + 1 })}>Move later</button>
    </figure>,
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc, storage: { from: () => api } } }));
vi.mock("@/lib/productionPosterImage", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/productionPosterImage")>(), withPosterEdits: async () => new Blob(["edited-image"], { type: "image/png" }) }));
const day = "2026-11-30";
const path = `artwork/${day}/${"a".repeat(64)}.png`;
const poster = { title: "Agency Growth", summary: "6 hires · 3 licensed", path };
let cards: unknown[];
function mount(studio = false, search = "") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/dashboard/awards" + search]}><DailyAwards studio={studio} /></MemoryRouter></QueryClientProvider>);
}
beforeEach(() => {
  cards = [poster];
  api.admin = true;
  window.localStorage.clear();
  api.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  api.list.mockReset().mockResolvedValue({ data: [{ name: day + ".json" }], error: null });
  api.download.mockReset().mockImplementation(async (key: string) => ({
    data: key === path ? new Blob(["image"], { type: "image/png" }) :
      { text: async () => JSON.stringify({ day, cards }) }, error: null,
  }));
  URL.createObjectURL = vi.fn().mockReturnValue("blob:verified-poster");
  URL.revokeObjectURL = vi.fn();
});

describe("daily recognition", () => {
  it("puts the owner's top earners card on the wall and lets the owner move it", async () => {
    mount();
    const card = await screen.findByTestId("top-earners");
    await screen.findByRole("heading", { name: "Agency Growth" });
    const order = () => [...document.querySelectorAll(".daily-awards__grid > figure")].map(f => f.getAttribute("data-testid") ?? "poster");
    expect(order()).toEqual(["top-earners", "poster"]);
    expect(card).toHaveAttribute("data-posters", "1");
    fireEvent.click(screen.getByRole("button", { name: "Move later" }));
    await waitFor(() => expect(order()).toEqual(["poster", "top-earners"]));
    expect(JSON.parse(window.localStorage.getItem("galaxy.awards.top-earners.v1.member")!)).toMatchObject({ position: 1 });
    // One more press cannot push it past the end of the wall.
    fireEvent.click(screen.getByRole("button", { name: "Move later" }));
    expect(screen.getByTestId("top-earners")).toHaveAttribute("data-position", "1");
  });
  it("keeps the top earners card off the wall for everyone but the owner", async () => {
    api.admin = false;
    mount();
    await screen.findByRole("heading", { name: "Agency Growth" });
    expect(screen.queryByTestId("top-earners")).toBeNull();
  });
  it("never shows the top earners card on the page the team watches together", async () => {
    const file = `artwork/weekly/${day}/${"c".repeat(64)}.png`;
    api.download.mockImplementation(async (key: string) => ({
      data: key === file ? new Blob(["image"], { type: "image/png" })
        : { text: async () => JSON.stringify({ day, period: "weekly", stage: "final", cards: [{ ...poster, path: file, leader: true }] }) }, error: null,
    }));
    mount(false, "?view=monday");
    await screen.findByRole("heading", { name: "Agency Growth" });
    expect(screen.queryByTestId("top-earners")).toBeNull();
  });
  it.each([false, true])("opens the poster edition by default (studio %s) and downloads its preview bytes", async studio => {
    mount(studio);
    expect(await screen.findByRole("heading", { name: "Agency Growth" })).toBeVisible();
    const save = await screen.findByRole("link", { name: "Download PNG" });
    expect(save.getAttribute("href")).toBe(screen.getByRole("img").getAttribute("src"));
    expect(save).toHaveAttribute("download", "Galaxy-2026-11-30-Agency-Growth.png");
    expect(api.download.mock.calls.map(call => call[0])).toEqual([`editions/${day}.json`, path]);
  });
  it.each([false, true])("keeps a live week separate from the closed Monday feature (Monday %s)", async monday => {
    const sunday = new Date();
    // Anchor to the production Phoenix calendar, including Sundays near UTC midnight.
    const phoenix = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix", year: "numeric", month: "2-digit", day: "2-digit" }).format(sunday);
    const end = new Date(phoenix + "T12:00:00Z");
    end.setUTCDate(end.getUTCDate() + (7 - end.getUTCDay()) % 7);
    const current = end.toISOString().slice(0,10);
    end.setUTCDate(end.getUTCDate() - 7);
    const previous = end.toISOString().slice(0,10);
    api.list.mockResolvedValue({ data: [{name: current + ".live.json"}, {name: previous + ".live.json"}, {name: previous + ".json"}], error: null });
    const selected = monday ? previous : current;
    const file = `artwork/weekly/${selected}/${"b".repeat(64)}.png`;
    const title = monday ? "Top Producer of the Week · Prior Winner" : "Top Producer This Week · Current Leader";
    api.download.mockImplementation(async (key: string) => ({ data: key === file ? new Blob(["award"], {type:"image/png"}) :
      {text: async () => JSON.stringify({day:selected,period:"weekly",stage:monday ? "final" : "live",cards:[{title,summary:"$12,000 posted",path:file,leader:true}]})}, error:null }));
    mount(false, monday ? "?view=monday" : "?period=weekly");
    expect(await screen.findByRole("heading", {name:title})).toBeVisible();
    expect(api.download).toHaveBeenCalledWith(`weekly/${selected}${monday ? "" : ".live"}.json`);
    if (!monday) expect(screen.getByText(/Week in progress/)).toBeVisible();
  });
  it("saves the owner headline on the production card only, and offers future use", async () => {
    cards = [{ ...poster, title: "One Day Production", headlineBox: { x: 65, y: 400, width: 950, height: 88 } },
      { ...poster, path: path.replace("a".repeat(64), "b".repeat(64)) }];
    api.download.mockImplementation(async (key: string) => ({
      data: key.endsWith(".png") ? new Blob(["image"], { type: "image/png" }) : { text: async () => JSON.stringify({ day, cards }) }, error: null,
    }));
    api.rpc.mockImplementation(async (fn: string, args: { p_headline?: string }) => ({ data: fn === "can_edit_award_poster" ? true : fn === "save_award_poster_headline" ? args.p_headline : null, error: null }));
    mount(true);
    fireEvent.click(await screen.findByRole("button", { name: "Edit headline" }));
    fireEvent.change(screen.getByLabelText("Production headline"), { target: { value: "Monday production" } });
    fireEvent.click(screen.getByLabelText("Use for future daily posters"));
    fireEvent.click(screen.getByRole("button", { name: "Save headline" }));
    expect(await screen.findByRole("heading", { name: "Monday production" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Agency Growth" })).toBeVisible();
    expect(api.rpc).toHaveBeenCalledWith("save_award_poster_headline", { p_day: day, p_headline: "Monday production", p_future: true, p_expected: null });
    await waitFor(() => expect(screen.getAllByRole("link", { name: "Download PNG" }).map(a => a.getAttribute("download"))).toContain("Galaxy-2026-11-30-Monday-production.png"));
  });
  it("changes the older edition’s production amount, exports it, and restores its original", async () => {
    cards = [{ ...poster, title: "One Day Production", summary: "$18,898 posted annual premium · ★ First month: Riley",
      headlineBox: { x: 66, y: 407, width: 949, height: 87 } }];
    api.rpc.mockImplementation(async (fn: string, args: { p_amount?: number | null }) => ({
      data: fn === "can_edit_award_poster" ? true : fn === "save_award_poster_amount" ? args.p_amount : null, error: null,
    }));
    mount(true);
    fireEvent.click(await screen.findByRole("button", { name: "Edit production amount" }));
    const input = screen.getByLabelText("Recognition total ($)");
    expect(input).toHaveValue("28898");
    fireEvent.change(input, { target: { value: "-300" } });
    expect(screen.getByRole("button", { name: "Save amount" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "$33,250.75" } });
    fireEvent.click(screen.getByRole("button", { name: "Save amount" }));
    const preview = await screen.findByRole("img", { name: /33,250.75 recognition total.*First month: Riley/ });
    expect(api.rpc).toHaveBeenCalledWith("save_award_poster_amount", { p_day: day, p_amount: 33250.75, p_expected: null });
    expect(screen.getByRole("link", { name: "Download PNG" })).toHaveAttribute("href", preview.getAttribute("src"));
    fireEvent.click(screen.getByRole("button", { name: "Edit production amount" }));
    fireEvent.click(screen.getByRole("button", { name: /Restore original/ }));
    await screen.findByRole("img", { name: /28,898 recognition total/ });
    expect(api.rpc).toHaveBeenCalledWith("save_award_poster_amount", { p_day: day, p_amount: null, p_expected: 33250.75 });
  });
  it("keeps other studio administrators in read-only mode", async () => {
    cards = [{ ...poster, title: "One Day Production", headlineBox: { x: 65, y: 400, width: 950, height: 88 } }];
    api.rpc.mockImplementation(async (fn: string) => ({ data: fn === "can_edit_award_poster" ? false : null, error: null }));
    mount(true);
    await screen.findByRole("link", { name: "Download PNG" });
    expect(api.rpc).toHaveBeenCalledWith("can_edit_award_poster");
    expect(screen.queryByRole("button", { name: "Edit headline" })).toBeNull();
  });
  it("marks a live edition in progress and reserves owner edits for settled posters", async () => {
    const live = { ...poster, title: "One Day Production", headlineBox: { x: 65, y: 400, width: 950, height: 88 } };
    api.rpc.mockImplementation(async (fn: string) => ({ data: fn === "can_edit_award_poster" ? true : null, error: null }));
    api.download.mockImplementation(async (key: string) => ({
      data: key === path ? new Blob(["image"], { type: "image/png" }) :
        { text: async () => JSON.stringify({ day, stage: "live", cards: [live] }) }, error: null,
    }));
    mount(true);
    expect(await screen.findByText(/Day in progress/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Edit headline" })).toBeNull();
  });
  it("shows the cleared edition when a qualifying result is withdrawn", async () => {
    api.download.mockResolvedValue({ data: { text: async () => JSON.stringify({ day, stage: "live", cards: [] }) }, error: null });
    mount();
    expect(await screen.findByText("No qualifying awards for this date.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("keeps archived calculation notes off the award and still adds the adjustment once", async () => {
    cards = [{ ...poster, summary: "$30,766 team award · includes $10,000 team bonus",
      headlineBox: { x: 65, y: 400, width: 950, height: 88 }, amountBox: { x: 0, y: 160, width: 1080, height: 240 },
      printedAmount: 30766, baseAmount: 20765.88 }];
    mount();
    expect(await screen.findByRole("img", { name: /30,766 recognition total/ })).toBeVisible();
    expect(screen.queryByText(/includes.*bonus/i)).toBeNull();
    expect(screen.queryByRole("img", {name: /bonus/i})).toBeNull();
  });
  it("uses a packaged recognition amount once in the preview and the owner editor", async () => {
    cards = [{ ...poster, title: "Team production", summary: "$30,860.68 recognition total",
      headlineBox: { x: 65, y: 400, width: 950, height: 88 },
      recognition: { box: { x: 0, y: 160, width: 1080, height: 240 }, amount: 30860.68 } }];
    api.rpc.mockImplementation(async (fn: string) => ({ data: fn === "can_edit_award_poster" ? true : null, error: null }));
    mount(true);
    expect(await screen.findByRole("img", { name: /30,860.68 recognition total/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Edit production amount" }));
    expect(screen.getByLabelText("Recognition total ($)")).toHaveValue("30860.68");
    expect(screen.queryByText(/20,860|40,860|team award/i)).toBeNull();
  });
  it("rejects a video from another award date", async () => {
    cards = [{ ...poster, videoPath: path.replace(day, "2026-10-01").replace(".png", ".mp4") }];
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be loaded");
  });
  it("rejects a cross-edition image without downloading it", async () => {
    cards = [{ ...poster, path: path.replace(day, "2026-10-01") }];
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be loaded");
    expect(api.download).toHaveBeenCalledTimes(1);
  });
  it("retries a failed list without showing a false empty gallery", async () => {
    api.list.mockResolvedValueOnce({ data: null, error: new Error("offline") });
    mount();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByText("No daily posters are available yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("img")).toBeVisible());
  });
});
