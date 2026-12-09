import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { HomeTeamRecognition, TeamRecognitionTotal } from "@/components/leaderboard/TeamRecognitionTotal";

const mock = vi.hoisted(() => ({ owner: false, rpc: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({useAuth: () => ({user: {id:"viewer"}})}));
vi.mock("@/hooks/useSamPrivateAccess", () => ({useSamPrivateAccess: () => ({allowed:mock.owner})}));
vi.mock("@/hooks/useProductionRealtime", () => ({useProductionRealtime: () => {}}));
vi.mock("@/integrations/supabase/client", () => ({supabase:{rpc:mock.rpc}}));
const period = {start:"2026-12-01",end:"2026-12-04"};
function mount(home: boolean, board = false) {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  return render(<QueryClientProvider client={client}>{home
    ? <HomeTeamRecognition {...period} presenting={false} onBreakdown={() => {}} board={board} aside={board ? <p>Your own sales</p> : undefined}>Private agency breakdown</HomeTeamRecognition>
    : <TeamRecognitionTotal {...period} />}</QueryClientProvider>);
}
beforeEach(() => {
  mock.owner=false;
  mock.rpc.mockReset().mockImplementation(async (_name, args) => ({data:{amount:2000.16,deals:2},error:null}));
});
it("shows real team production with no recognition label or deal counter", async () => {
  mock.owner=true;
  mount(false);
  expect(await screen.findByText("$2,000.16")).toBeVisible();
  expect(screen.getByRole("heading", {name:"Team production"})).toBeVisible();
  expect(screen.queryByText(/Recognition total|Team deals|Team award/)).toBeNull();
  expect(screen.queryByText(/true production|bonus|cushion/i)).toBeNull();
  expect(mock.rpc.mock.calls.every(([,args]) => !args.p_true)).toBe(true);
});
it("lets the owner open and close the producer breakdown", async () => {
  mock.owner=true;
  mount(true);
  await screen.findByText("$2,000.16");
  expect(screen.queryByText("Private agency breakdown")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"Show breakdown"}));
  expect(screen.getByText("Private agency breakdown")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"Hide breakdown"}));
  expect(screen.queryByText("Private agency breakdown")).not.toBeInTheDocument();
  expect(await screen.findByText("$2,000.16")).toBeVisible();
  expect(screen.getByRole("heading", {name:"Team production"})).toBeVisible();
});
it("keeps other signed-in home viewers on the award", async () => {
  mount(true);
  await screen.findByText("$2,000.16");
  expect(screen.queryByRole("button",{name:"Show breakdown"})).toBeNull();
});
it("leads the owner Home with the team graph and keeps the owner-only breakdown on it", async () => {
  mock.owner=true;
  mock.rpc.mockImplementation(async (name) => name === "galaxy_team_daily"
    ? {data:[{day:"2026-12-01",ap:1200,deals:1},{day:"2026-12-03",ap:800.16,deals:1}],error:null}
    : {data:{amount:2000.16,deals:2},error:null});
  mount(true, true);
  expect(await screen.findByText("$2,000.16")).toBeVisible();
  expect(await screen.findByRole("figure", {name:"Team posted premium by day"})).toBeVisible();
  expect(screen.getByText("Your own sales")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"Show breakdown"}));
  expect(screen.getByText("Private agency breakdown")).toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Producer breakdown"})).toBeVisible();
});
it("draws no owner buttons on the team graph for anyone else", async () => {
  mount(true, true);
  await screen.findByText("$2,000.16");
  expect(screen.queryByRole("button",{name:"Show breakdown"})).toBeNull();
});
