import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { MyCallRecordings } from "@/components/calltraining/MyCallRecordings";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "agent" }, isLoading: false }) }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc } }));
vi.mock("@/components/calls/CallAudioPlayer", () => ({ CallAudioPlayer: ({ callId }: { callId: string }) => <p>Private player {callId}</p> }));

describe("My call recordings", () => {
  it("shows only available private playback, and never links to the closed old dialer", async () => {
    const vendor = { call_id: "vendor", call_started_at: "2026-11-30T16:00:00Z", disposition: "Callback", duration_seconds: 301, ready_in_galaxy: false, ready_in_readymode: true };
    const saved = { ...vendor, call_id: "saved", call_started_at: "2026-10-30T16:00:00Z", ready_in_galaxy: true };
    rpc.mockImplementation((_name, args) => Promise.resolve({ data: { linked: true, calls: args.p_published_only ? [saved] : [vendor] }, error: null }));
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MyCallRecordings /></MemoryRouter></QueryClientProvider>);
    expect(screen.getByRole("link", { name: "Review my recordings" })).toHaveAttribute("href", "/dashboard/recordings");
    expect(await screen.findByText(/Recorded on the old dialer/)).toBeVisible();
    for (const link of screen.getAllByRole("link")) expect(link.getAttribute("href")).not.toMatch(/readymode/i);
    expect(screen.queryByRole("button", { name: "Open recording" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Playable in Galaxy" }));
    fireEvent.click(await screen.findByRole("button", { name: "Open recording" }));
    expect(screen.getByText("Private player saved")).toBeVisible();
    expect(rpc).toHaveBeenLastCalledWith("my_readymode_recordings", { p_published_only: true });
  });

  it("an unlinked agent gets a working Support Desk link, and the copy says dialer", async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: { linked: false, calls: [] }, error: null }));
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MyCallRecordings /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText(/No dialer calls are linked to this account yet/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Support Desk" })).toHaveAttribute("href", "/dashboard/help?tab=desk");
  });
});
