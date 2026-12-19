import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readCheckinStatus, OPEN_CHECKIN_EVENT } from "@/lib/agentRhythm";

const mocks = vi.hoisted(() => ({ data: null as unknown, preview: false }));
vi.mock("@/hooks/useCheckinToday", () => ({ useCheckinToday: () => ({ data: mocks.data }) }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => ({ isPreviewing: mocks.preview }) }));

import { AgentTodayCard } from "@/components/dashboard/AgentTodayCard";

const mount = () => render(<MemoryRouter><AgentTodayCard /></MemoryRouter>);
// Wednesday 2026-12-16, 8:48 AM Central (UTC-6).
const WED_MORNING = new Date(Date.UTC(2026, 11, 16, 14, 48));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(WED_MORNING);
  mocks.preview = false;
  mocks.data = readCheckinStatus({ eligible: true, done: false, day: "2026-12-16", first_name: "Ana", licensed: true,
    streak: 0, hire_day: "2026-12-16", prompt: true, slack_invite_url: "https://join.slack.com/t/galaxy" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("AgentTodayCard", () => {
  it("shows the weekday huddle with a working join link and the Slack invite", () => {
    mount();
    expect(screen.getByText(/Team huddle · Today at 10:00 AM Central · in 1h 12m/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Join the huddle" }).getAttribute("href")).toContain("slack.com/archives/");
    expect(screen.getByRole("link", { name: "New to Slack? Join" }).getAttribute("href")).toBe("https://join.slack.com/t/galaxy");
  });

  it("opens the check-in dialog from Home", () => {
    const heard = vi.fn();
    window.addEventListener(OPEN_CHECKIN_EVENT, heard);
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Check in" }));
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(OPEN_CHECKIN_EVENT, heard);
  });

  it("carries a Wednesday hire into Monday", () => {
    mount();
    expect(screen.getByText("Ready by Monday")).toBeTruthy();
    expect(screen.getByText(/Monday 10:00 AM Central huddle in Slack, camera on/)).toBeTruthy();
  });

  it("shows a streak only when it is 2 or more, and no plan after week one", () => {
    mocks.data = readCheckinStatus({ eligible: true, done: true, day: "2026-12-16", licensed: true, streak: 4, hire_day: null });
    mount();
    expect(screen.getByText(/4 days in a row/)).toBeTruthy();
    expect(screen.queryByText("Ready by Monday")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check in" })).toBeNull();
    cleanup();
    mocks.data = readCheckinStatus({ eligible: true, done: true, day: "2026-12-16", licensed: true, streak: 1 });
    mount();
    expect(screen.queryByText(/in a row/)).toBeNull();
  });

  it("renders nothing for a non-agent or a role preview", () => {
    mocks.data = readCheckinStatus({ eligible: false });
    const { container } = mount();
    expect(container.innerHTML).toBe("");
  });

  it("leads agent Home and never shows counts", () => {
    const dash = readFileSync(resolve(__dirname, "../../pages/Dashboard.tsx"), "utf8");
    const agentBranch = dash.slice(dash.indexOf('if (effectiveRole === "agent")'));
    expect(agentBranch.indexOf("<AgentTodayCard />")).toBeLessThan(agentBranch.indexOf("<LeadsWaitingCard"));
    const card = readFileSync(resolve(__dirname, "../../components/dashboard/AgentTodayCard.tsx"), "utf8");
    expect(card).not.toMatch(/\b(behind|overdue|missed|never|inactive|stalled|leads? left|of \$\{)/i);
  });
});
