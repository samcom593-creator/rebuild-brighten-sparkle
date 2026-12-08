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
function mount(home: boolean) {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  return render(<QueryClientProvider client={client}>{home
    ? <HomeTeamRecognition {...period} presenting={false} onBreakdown={() => {}}>Private agency breakdown</HomeTeamRecognition>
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
