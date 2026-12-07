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
  mock.rpc.mockReset().mockImplementation(async (_name, args) => ({data:{amount:args.p_true?2000.16:12000.16,deals:2},error:null}));
});
it("shows one award amount in every leaderboard and keeps the owner switch off public views", async () => {
  mock.owner=true;
  mount(false);
  expect(await screen.findByText("$12,000.16")).toBeVisible();
  expect(screen.getByRole("heading", {name:"Team production"})).toBeVisible();
  expect(screen.getByText("Recognition total")).toBeVisible();
  expect(screen.queryByText("Team award")).toBeNull();
  expect(screen.queryByText(/true production|bonus|cushion/i)).toBeNull();
  expect(mock.rpc.mock.calls.every(([,args]) => !args.p_true)).toBe(true);
});
it("fetches the owner's unique-policy amount only on request and restores the award on hide", async () => {
  mock.owner=true;
  mount(true);
  await screen.findByText("$12,000.16");
  expect(mock.rpc.mock.calls.every(([,args]) => !args.p_true)).toBe(true);
  expect(screen.queryByText("Private agency breakdown")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"Show true production"}));
  expect(screen.getByText("Private agency breakdown")).toBeInTheDocument();
  expect(await screen.findByText("$2,000.16 AP")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"Hide true production"}));
  expect(screen.queryByText("Private agency breakdown")).not.toBeInTheDocument();
  expect(await screen.findByText("$12,000.16")).toBeVisible();
  expect(screen.getByRole("heading", {name:"Team production"})).toBeVisible();
  expect(screen.getByText("Recognition total")).toBeVisible();
  expect(screen.queryByText("Team award")).toBeNull();
  expect(screen.queryByText("$2,000.16 AP")).toBeNull();
});
it("keeps other signed-in home viewers on the award", async () => {
  mount(true);
  await screen.findByText("$12,000.16");
  expect(screen.queryByRole("button",{name:"Show true production"})).toBeNull();
});
