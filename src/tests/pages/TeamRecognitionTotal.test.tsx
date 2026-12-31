import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { HomeTeamRecognition, TeamRecognitionTotal } from "@/components/leaderboard/TeamRecognitionTotal";

const mock = vi.hoisted(() => ({ owner: false, checking: false, rpc: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({useAuth: () => ({user: {id:"viewer"}})}));
// Same shape as the real hook: never allowed while the server check is still running.
vi.mock("@/hooks/useSamPrivateAccess", () => ({useSamPrivateAccess: () => ({userId:"viewer",isChecking:mock.checking,allowed:mock.owner && !mock.checking})}));
vi.mock("@/hooks/useProductionRealtime", () => ({useProductionRealtime: () => {}}));
vi.mock("@/integrations/supabase/client", () => ({supabase:{rpc:mock.rpc}}));
const period = {start:"2026-12-01",end:"2026-12-04"};
// The server returns the real posted total only for p_true (owner only); every other call gets the team-facing one.
const OWN = "$2,000.16", TEAM = "$12,000.16", PRIVATE = "Private view · only you see this";
const totalCalls = () => mock.rpc.mock.calls.filter(([name]) => name === "galaxy_recognition_total").map(([,args]) => args);
const tree = (client: QueryClient, home: boolean, board = false, presenting = false) =>
  <QueryClientProvider client={client}>{home
    ? <HomeTeamRecognition {...period} presenting={presenting} onBreakdown={() => {}} board={board} aside={board ? <p>Your own sales</p> : undefined}>Private agency breakdown</HomeTeamRecognition>
    : <TeamRecognitionTotal {...period} />}</QueryClientProvider>;
function mount(home: boolean, board = false, presenting = false) {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const view = render(tree(client, home, board, presenting));
  return { again: () => view.rerender(tree(client, home, board, presenting)) };
}
beforeEach(() => {
  mock.owner=false; mock.checking=false;
  mock.rpc.mockReset().mockImplementation(async (name, args) => name === "galaxy_team_daily"
    ? {data:[{day:"2026-12-01",ap:1200,deals:1},{day:"2026-12-03",ap:800.16,deals:1}],error:null}
    : {data:{amount:args?.p_true ? 2000.16 : 12000.16,deals:2},error:null});
});
it("shows the team-facing total on shared boards, for the owner too, with no label on it", async () => {
  mock.owner=true;
  mount(false);
  expect(await screen.findByText(TEAM)).toBeVisible();
  expect(screen.getByRole("heading", {name:"Team production"})).toBeVisible();
  expect(screen.queryByText(/Recognition total|Team deals|Team award/)).toBeNull();
  expect(screen.queryByText(/true production|bonus|cushion|private view/i)).toBeNull();
  expect(totalCalls().every(args => !args.p_true)).toBe(true);
});
it("shows the owner the real team total on his own Home from the first paint", async () => {
  mock.owner=true;
  mount(true, true);
  expect(await screen.findByText(OWN)).toBeVisible();
  expect(screen.queryByText(TEAM)).toBeNull();
  expect(screen.getByText(PRIVATE)).toBeVisible();
  expect(totalCalls().length).toBeGreaterThan(0);
  expect(totalCalls().every(args => args.p_true === true)).toBe(true);
});
it("lets the owner open and close the producer breakdown without changing his number", async () => {
  mock.owner=true;
  mount(true);
  await screen.findByText(OWN);
  expect(screen.queryByText("Private agency breakdown")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"Show breakdown"}));
  expect(screen.getByText("Private agency breakdown")).toBeInTheDocument();
  expect(screen.getByText(OWN)).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"Hide breakdown"}));
  expect(screen.queryByText("Private agency breakdown")).not.toBeInTheDocument();
  expect(await screen.findByText(OWN)).toBeVisible();
  expect(screen.getByRole("heading", {name:"Team production"})).toBeVisible();
  expect(totalCalls().every(args => args.p_true === true)).toBe(true);
});
it("gives the owner the team-facing total while he is presenting", async () => {
  mock.owner=true;
  mount(true, true, true);
  expect(await screen.findByText(TEAM)).toBeVisible();
  expect(screen.queryByText(PRIVATE)).toBeNull();
  expect(screen.queryByRole("button",{name:"Show breakdown"})).toBeNull();
  expect(totalCalls().every(args => !args.p_true)).toBe(true);
});
it("keeps other signed-in home viewers on the team-facing total", async () => {
  mount(true);
  expect(await screen.findByText(TEAM)).toBeVisible();
  expect(screen.queryByRole("button",{name:"Show breakdown"})).toBeNull();
  expect(totalCalls().every(args => !args.p_true)).toBe(true);
});
it("asks for no total until the owner check has answered, so the owner never sees the other number first", async () => {
  mock.owner=true; mock.checking=true;
  const view = mount(true, true);
  expect(screen.getByText("Loading total…")).toBeVisible();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
  expect(totalCalls()).toHaveLength(0);
  mock.checking=false; view.again();
  expect(await screen.findByText(OWN)).toBeVisible();
  expect(totalCalls().every(args => args.p_true === true)).toBe(true);
});
it("holds the owner's view through a later re-check instead of blanking it", async () => {
  mock.owner=true;
  const view = mount(true, true);
  await screen.findByText(OWN);
  fireEvent.click(screen.getByRole("button",{name:"Show breakdown"}));
  mock.checking=true; view.again();
  expect(screen.getByText(OWN)).toBeVisible();
  expect(screen.getByText("Private agency breakdown")).toBeInTheDocument();
  mock.checking=false; view.again();
  expect(screen.getByText(OWN)).toBeVisible();
  expect(totalCalls().every(args => args.p_true === true)).toBe(true);
});
it("drops the owner's view when a re-check comes back refused", async () => {
  mock.owner=true;
  const view = mount(true, true);
  await screen.findByText(OWN);
  mock.owner=false; view.again();
  expect(await screen.findByText(TEAM)).toBeVisible();
  expect(screen.queryByText(PRIVATE)).toBeNull();
  expect(screen.queryByRole("button",{name:"Show breakdown"})).toBeNull();
});
it("leads the owner Home with the team graph and keeps the owner-only breakdown on it", async () => {
  mock.owner=true;
  mount(true, true);
  expect(await screen.findByText(OWN)).toBeVisible();
  expect(await screen.findByRole("figure", {name:"Team posted premium by day"})).toBeVisible();
  expect(screen.getByText("Your own sales")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"Show breakdown"}));
  expect(screen.getByText("Private agency breakdown")).toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Producer breakdown"})).toBeVisible();
});
it("draws no owner buttons or private label on the team graph for anyone else", async () => {
  mount(true, true);
  expect(await screen.findByText(TEAM)).toBeVisible();
  expect(screen.queryByRole("button",{name:"Show breakdown"})).toBeNull();
  expect(screen.queryByText(PRIVATE)).toBeNull();
});
// Sam 12-19: every login but the owner's gets its own hierarchy from the server, labeled as such.
it("labels a leader's number as their team's, never the agency's", async () => {
  mock.rpc.mockImplementation(async (name) => name === "galaxy_team_daily"
    ? {data:[{day:"2026-12-01",ap:900,deals:1}],error:null}
    : {data:{amount:4800,deals:3,scope:"team"},error:null});
  mount(false);
  expect(await screen.findByText("$4,800.00")).toBeVisible();
  expect(screen.getByRole("heading", {name:"Your team production"})).toBeVisible();
  expect(screen.queryByText("Galaxy team")).toBeNull();
});
it("labels a producer with nobody under them as their own production", async () => {
  mock.rpc.mockImplementation(async (name) => name === "galaxy_team_daily"
    ? {data:[],error:null}
    : {data:{amount:1500,deals:1,scope:"self"},error:null});
  mount(false);
  expect(await screen.findByText("$1,500.00")).toBeVisible();
  expect(screen.getByRole("heading", {name:"Your production"})).toBeVisible();
  expect(screen.queryByText(/Galaxy team|Your team/)).toBeNull();
});
it("holds the chart's place while the days load, unseen, then swaps in the real chart", async () => {
  let answer: (v: unknown) => void = () => {};
  mock.rpc.mockImplementation((name) => name === "galaxy_team_daily"
    ? new Promise(resolve => { answer = resolve; })
    : Promise.resolve({data:{amount:12000.16,deals:2},error:null}));
  mount(true, true);
  expect(await screen.findByText(TEAM)).toBeVisible();
  const space = screen.getByTestId("team-chart-space");
  expect(space).toHaveClass("invisible");
  expect(space).toHaveAttribute("aria-hidden", "true");
  expect(space.querySelector(".money-chart__frame")).not.toBeNull();
  await act(async () => { answer({data:[{day:"2026-12-01",ap:1200,deals:1}],error:null}); });
  expect(await screen.findByRole("figure", {name:"Team posted premium by day"})).toBeVisible();
  expect(screen.queryByTestId("team-chart-space")).toBeNull();
});
it("does not leave an empty chart space when the days fail to load", async () => {
  mock.rpc.mockImplementation(async (name) => name === "galaxy_team_daily"
    ? {data:null,error:{message:"no"}} : {data:{amount:12000.16,deals:2},error:null});
  mount(true, true);
  expect(await screen.findByText(/The daily chart could not load/)).toBeVisible();
  expect(screen.queryByTestId("team-chart-space")).toBeNull();
});
