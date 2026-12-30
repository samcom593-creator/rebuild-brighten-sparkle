import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic records only. The fake client implements just the chains this page uses.
const ME = "00000000-0000-4000-8000-0000000000aa";
// 11:00 AM Phoenix on a Wednesday: inside calling hours in every US zone.
const NOW = new Date("2026-12-09T18:00:00Z");

type Row = Record<string, unknown>;
const db: {
  rows: Row[];
  /** The team: what owner_onboarding_dashboard() returns, and the phone book behind it. */
  team: Row[];
  profiles: Row[];
  /** Whether team_call_floor() says the signed-in user leads a team. */
  lead: boolean;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> | undefined }>;
  rpc: (fn: string, args?: Record<string, unknown>) => { data: unknown; error: { message: string; code?: string } | null };
} = { rows: [], team: [], profiles: [], lead: false, rpcCalls: [], rpc: () => ({ data: null, error: null }) };
const auth = {
  current: {
    user: { id: ME }, isAdmin: true, isManager: false, isVa: false, isVaManager: false, isRecruiter: false,
    isLoading: false, profile: { full_name: "Morgan Manager" },
  },
};
const LINK_PATH = `/claim?t=${"ab".repeat(32)}`;

function makeRow(id: string, patch: Row = {}): Row {
  return {
    id, first_name: "Sample", last_name: id.toUpperCase(), email: `${id}@example.test`, phone: "+16028675309",
    state: "AZ", license_status: "unlicensed", license_progress: "unlicensed", status: "new",
    next_step_stage_key: "applied", created_at: new Date(NOW.getTime() - 2 * 864e5).toISOString(), assigned_agent_id: null,
    last_contacted_at: null, next_action: null, next_action_due_at: null, next_step_due_at: null,
    phone_bad_at: null, email_bad_at: null, sms_consent_given: true, email_consent_given: true,
    time_zone: null, time_zone_source: null, recruiting_owner_user_id: null, last_contact_outcome: null,
    last_contact_outcome_at: null, last_contact_channel: null, next_action_set_at: null, waiting_reason: null,
    next_review_at: null, do_not_contact_at: null, has_agent: false,
    ...patch,
  };
}

vi.mock("@/integrations/supabase/client", () => {
  function from(table: string) {
    const q: Record<string, unknown> & {
      head: boolean; narrow: boolean; single: string | null; range_: [number, number] | null; in_: { col: string; values: string[] } | null;
    } = { head: false, narrow: false, single: null, range_: null, in_: null };
    const chain = (fn?: (...a: unknown[]) => void) => (...a: unknown[]) => { fn?.(...a); return q; };
    Object.assign(q, {
      select: chain((_c: unknown, opts: unknown) => { q.head = Boolean((opts as { head?: boolean } | undefined)?.head); }),
      eq: chain((col: unknown, value: unknown) => {
        if (col === "is_duplicate" || col === "license_status") q.narrow = true;
        if (col === "id") q.single = String(value);
      }),
      neq: chain(() => { q.narrow = true; }),
      is: chain(), or: chain(), order: chain(), gte: chain(),
      in: chain((col: unknown, values: unknown) => { q.in_ = { col: String(col), values: values as string[] }; }),
      range: chain((a: unknown, b: unknown) => { q.range_ = [a as number, b as number]; }),
      maybeSingle: () => Promise.resolve({ data: { city: "Mesa", motivation: null, years_experience: null, previous_company: "Sample Mutual", availability: null, licensed_states: null }, error: null }),
      then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
        let result: unknown;
        const picked = (list: Row[]) => list.filter((r) => q.in_?.values.includes(String(r[q.in_.col])));
        if (q.in_) {
          // The team lane's phone book: agents -> their profile -> the application they came in on.
          result = table === "agents"
            ? { data: picked(db.team.map((a) => ({ id: a.id, profile_id: `p-${String(a.id)}`, user_id: null, source_application_id: null }))), error: null }
            : { data: table === "profiles" ? picked(db.profiles) : [], error: null };
        } else if (table === "applications") {
          result = q.head
            ? { data: null, error: null, count: q.narrow ? 0 : db.rows.length }
            : { data: db.rows.slice(q.range_?.[0] ?? 0, (q.range_?.[1] ?? 999) + 1), error: null };
        } else if (table === "agents") {
          result = { data: null, error: null, count: q.narrow ? 4 : 12 };
        } else {
          result = { data: [], error: null };
        }
        return Promise.resolve(result).then(resolve, reject);
      },
    });
    return q;
  }
  return {
    supabase: {
      from,
      rpc: (fn: string, args?: Record<string, unknown>) => {
        db.rpcCalls.push({ fn, args });
        const answer = Promise.resolve(db.rpc(fn, args));
        return Object.assign(answer, { abortSignal: () => answer });
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.current }));
vi.mock("@/components/recruiting/RecruitingWorkspaceNav", () => ({ RecruitingWorkspaceNav: () => null }));
vi.mock("@/components/ui/delight/SoundToggle", () => ({ SoundToggle: () => null }));
vi.mock("@/lib/celebrate", () => ({ celebrate: vi.fn(() => Promise.resolve()), prefersReducedMotion: () => true }));
vi.mock("@/hooks/useSoundEffects", () => ({ playSoundEffect: vi.fn(), useSoundEffects: () => ({ playSound: vi.fn() }) }));
// The real helper navigates the window to an sms: link, which the test browser cannot do.
vi.mock("@/lib/phone", async (original) => ({ ...(await original<typeof import("@/lib/phone")>()), startSmsThread: vi.fn(() => true) }));

import { celebrate } from "@/lib/celebrate";
import { startSmsThread } from "@/lib/phone";
import RecruitCallNow from "@/pages/RecruitCallNow";
import { makeOnboardingAgent } from "@/tests/fixtures/onboardingAgent";

function renderAt(path = "/dashboard/recruiting/call-now") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <RecruitCallNow />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const outcomeCalls = () => db.rpcCalls.filter((c) => c.fn === "record_recruiting_outcome");
const checkIns = () => db.rpcCalls.filter((c) => c.fn === "owner_log_onboarding_contact");
const teamCheckIns = () => db.rpcCalls.filter((c) => c.fn === "team_log_onboarding_contact");
const called = (fn: string) => db.rpcCalls.filter((c) => c.fn === fn);
const lanes = () => screen.getByRole("group", { name: "Who to call" });
const cardName = () => screen.getByRole("heading", { level: 2 }).textContent;

/** What the server sends back after a save: the same row, now marked, with its next step. */
function savedRow(args: Record<string, unknown> | undefined): Row {
  const row = db.rows.find((r) => r.id === args?.p_application_id) ?? {};
  return {
    ...row,
    last_contact_outcome: args?.p_outcome,
    last_contact_outcome_at: NOW.toISOString(),
    last_contacted_at: NOW.toISOString(),
    last_contact_channel: args?.p_channel,
    next_action: args?.p_next_action ?? null,
    next_action_due_at: args?.p_next_action_due_at ?? null,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  db.rpcCalls = [];
  db.rows = [
    makeRow("old", { created_at: new Date(NOW.getTime() - 200 * 864e5).toISOString() }),
    makeRow("fresh"),
    makeRow("lic", { license_status: "licensed" }),
  ];
  auth.current = { ...auth.current, isAdmin: true, isManager: false };
  db.lead = false;
  // One agent selling, two licensed and stuck, one of them with no number on file.
  db.team = [
    makeOnboardingAgent("seller", { deals_30d: 2, first_posted: "2026-11-20", last_posted: "2026-12-05" }),
    makeOnboardingAgent("rookie", { name: "Riley Rookie", hire_day: "2026-12-05" }),
    makeOnboardingAgent("paper", { name: "Pat Paper", contracted: false, on_ethos: false, stage: "Licensed", hire_day: "2026-11-20" }),
    makeOnboardingAgent("nophone", { name: "Nico Nophone", hire_day: "2026-12-08" }),
  ] as unknown as Row[];
  db.profiles = [
    { id: "p-rookie", user_id: null, phone: "+16028675309", state: "AZ" },
    { id: "p-paper", user_id: null, phone: "+14808675309", state: "AZ" },
    { id: "p-nophone", user_id: null, phone: null, state: "AZ" },
  ];
  db.rpc = (fn, args) => {
    if (fn === "record_recruiting_outcome") return { data: savedRow(args), error: null };
    if (fn === "owner_agent_call_contacts" || fn === "team_agent_call_contacts") {
      // One row per agent asked for, with the number the database found (or none).
      const ids = (args?.p_agent_ids ?? []) as string[];
      return {
        data: ids.map((id) => {
          const profile = db.profiles.find((p) => p.id === `p-${id}`);
          return {
            agent_id: id, phone: profile?.phone ?? null, state: profile?.state ?? null,
            source: profile?.phone ? "Profile" : null, has_login: id !== "paper",
          };
        }),
        error: null,
      };
    }
    if (fn === "owner_onboarding_dashboard") {
      return { data: { today: "2026-12-09", mgn_fetched_at: null, ethos_snapshot_on: null, production_degraded: false, agents: db.team, unmatched: [] }, error: null };
    }
    if (fn === "team_call_floor") {
      return { data: db.lead ? { lead: true, today: "2026-12-09", agents: db.team } : { lead: false, today: "2026-12-09", agents: [] }, error: null };
    }
    if (fn === "owner_speed_to_lead") {
      return { data: { days: 7, applied: 15, called: 3, waiting: 12, within_15: 1, median_minutes: 9 }, error: null };
    }
    if (fn === "team_issue_agent_login_link") return { data: { ok: true, path: LINK_PATH, expires_at: "2026-12-16T18:00:00Z" }, error: null };
    return { data: null, error: null };
  };
  vi.mocked(celebrate).mockClear();
  vi.mocked(startSmsThread).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Call now", () => {
  it("puts the licensed applicant on screen first, with a Call link and what they told us", async () => {
    renderAt();
    await waitFor(() => expect(cardName()).toBe("Sample LIC"));
    const card = screen.getByRole("article", { name: "Call Sample LIC" });
    expect(within(card).getByText("Licensed · nobody has called")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Call Sample LIC" }).getAttribute("href")).toBeTruthy();
    await waitFor(() => expect(within(card).getByText("Was with Sample Mutual")).toBeTruthy());
    expect(outcomeCalls()).toHaveLength(0);
  });

  it("shows the owner both lanes, with a count on each, and the agents-selling goal", async () => {
    renderAt();
    await waitFor(() => expect(screen.getByRole("progressbar", { name: "Agents selling" }).getAttribute("aria-valuenow")).toBe("1"));
    expect(screen.getByRole("progressbar", { name: "Agents selling" }).getAttribute("aria-valuemax")).toBe("30");
    await waitFor(() => expect(within(lanes()).getByRole("button", { name: /My agents/ }).textContent).toContain("2"));
    expect(within(lanes()).getByRole("button", { name: /Applicants/ }).textContent).toContain("3");
    expect(within(lanes()).getByRole("button", { name: /Applicants/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("New agents this month")).toBeNull();
  });

  it("gives someone who leads no team one lane and the new-agents goal, and never reads the owner's data", async () => {
    auth.current = { ...auth.current, isAdmin: false, isManager: true };
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Sample LIC"));
    await waitFor(() => expect(screen.getByText("New agents this month")).toBeTruthy());
    await waitFor(() => expect(called("team_call_floor")).toHaveLength(1));
    expect(screen.queryByRole("group", { name: "Who to call" })).toBeNull();
    expect(screen.queryByText(/Speed to lead/)).toBeNull();
    for (const fn of ["owner_onboarding_dashboard", "owner_agent_call_contacts", "owner_speed_to_lead", "team_agent_call_contacts"]) {
      expect(called(fn)).toHaveLength(0);
    }
  });

  it("gives a team lead the lane for their own team, and saves through the team path only", async () => {
    auth.current = { ...auth.current, isAdmin: false, isManager: true };
    db.lead = true;
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Riley Rookie"));
    expect(within(lanes()).getByRole("button", { name: /My agents/ }).getAttribute("aria-pressed")).toBe("true");
    const bar = screen.getByRole("progressbar", { name: "Your team selling" });
    expect(bar.getAttribute("aria-valuenow")).toBe("1");
    expect(bar.getAttribute("aria-valuemax")).toBe("4");
    expect(screen.getByText(/Riley, it's Morgan\./)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Onboarding record" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /On it/ }));
    await waitFor(() => expect(teamCheckIns()).toHaveLength(1));
    expect(teamCheckIns()[0].args).toMatchObject({ p_agent_id: "rookie", p_channel: "Phone", p_outcome: "Reached" });
    expect(called("team_agent_call_contacts")).toHaveLength(1);
    for (const fn of ["owner_onboarding_dashboard", "owner_agent_call_contacts", "owner_log_onboarding_contact", "owner_speed_to_lead"]) {
      expect(called(fn)).toHaveLength(0);
    }
  });

  it("gives a team lead with no staff role their team alone, at the plain link, with no applicants", async () => {
    auth.current = { ...auth.current, isAdmin: false };
    db.lead = true;
    renderAt();
    await waitFor(() => expect(cardName()).toBe("Riley Rookie"));
    expect(screen.getByText("Your agents who are not selling yet. One tap marks the call.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Who to call" })).toBeNull();
    expect(screen.queryByText("New agents this month")).toBeNull();
    expect(screen.queryByText("Sample LIC")).toBeNull();
    for (const fn of ["owner_onboarding_dashboard", "owner_agent_call_contacts", "owner_speed_to_lead"]) {
      expect(called(fn)).toHaveLength(0);
    }
  });

  it("tells anyone else who the screen is for, and shows them nobody", async () => {
    auth.current = { ...auth.current, isAdmin: false };
    renderAt("/dashboard/recruiting/call-now?lane=team");
    const refusal = await screen.findByRole("alert");
    expect(within(refusal).getByText("You do not have access to this page")).toBeTruthy();
    expect(within(refusal).getByText(/needs a recruiting or team lead account/)).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.queryByText("Sample LIC")).toBeNull();
    expect(called("team_call_floor")).toHaveLength(1);
    for (const fn of ["owner_onboarding_dashboard", "owner_agent_call_contacts", "team_agent_call_contacts", "owner_speed_to_lead"]) {
      expect(called(fn)).toHaveLength(0);
    }
  });

  it("offers another try, not a refusal, when the team question itself fails", async () => {
    auth.current = { ...auth.current, isAdmin: false };
    const answer = db.rpc;
    db.rpc = (fn, args) => (fn === "team_call_floor" ? { data: null, error: { message: "boom", code: "XX000" } } : answer(fn, args));
    renderAt();
    const problem = await screen.findByRole("alert");
    expect(within(problem).getByText("Your team did not load. Nothing was changed.")).toBeTruthy();
    expect(within(problem).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("You do not have access to this page")).toBeNull();
  });

  it("shows the owner how fast applicants got a first call", async () => {
    renderAt();
    await waitFor(() => expect(screen.getByText(/3 of 15 applicants called, median 9 working min\. 12 still waiting on a first call\./)).toBeTruthy());
    expect(called("owner_speed_to_lead")[0].args).toEqual({ p_days: 7 });
  });

  it("makes a personal login link for an agent with no login and opens the text, without logging a call", async () => {
    db.team = db.team.filter((a) => a.id === "seller" || a.id === "paper");
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Pat Paper"));
    const card = screen.getByRole("article", { name: "Call Pat Paper" });
    expect(within(card).getByText("No Galaxy login")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Text login link" }));
    await waitFor(() => expect(within(card).getByText("Login link ready. Good for 7 days, one use.")).toBeTruthy());
    expect(called("team_issue_agent_login_link")[0].args).toEqual({ p_agent_id: "paper" });
    const url = `${window.location.origin}${LINK_PATH}`;
    expect(startSmsThread).toHaveBeenCalledWith("+14808675309", `Pat, it's Sam. Here is your Galaxy login link. It takes 2 minutes: ${url}`);
    expect(within(card).getByRole("link", { name: "Open the text" }).getAttribute("href")).toBeTruthy();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    fireEvent.click(within(card).getByRole("button", { name: "Copy the text" }));
    expect(writeText).toHaveBeenCalledWith(`Pat, it's Sam. Here is your Galaxy login link. It takes 2 minutes: ${url}`);
    await waitFor(() => expect(within(card).getByRole("button", { name: "Copied" })).toBeTruthy());
    expect(checkIns()).toHaveLength(0);
    expect(cardName()).toBe("Pat Paper");
  });

  it("says why when a login link cannot be made", async () => {
    db.team = db.team.filter((a) => a.id === "seller" || a.id === "paper");
    const answer = db.rpc;
    db.rpc = (fn, args) => (fn === "team_issue_agent_login_link" ? { data: { ok: false, reason: "already_linked" }, error: null } : answer(fn, args));
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Pat Paper"));
    fireEvent.click(screen.getByRole("button", { name: "Text login link" }));
    await waitFor(() => expect(screen.getByText("No link made: They already have a login.")).toBeTruthy());
    expect(startSmsThread).not.toHaveBeenCalled();
  });

  it("marks a call in one tap, with a dated next step, and moves to the next person", async () => {
    renderAt();
    await waitFor(() => expect(cardName()).toBe("Sample LIC"));
    fireEvent.click(screen.getByRole("button", { name: /No answer/ }));
    await waitFor(() => expect(outcomeCalls()).toHaveLength(1));
    const args = outcomeCalls()[0].args ?? {};
    expect(args).toMatchObject({
      p_application_id: "lic", p_outcome: "no_answer", p_channel: "call", p_next_action: "Try again",
      p_expected_last_outcome_at: null, p_source_surface: "call_now",
    });
    expect(new Date(String(args.p_next_action_due_at)).getTime()).toBeGreaterThan(NOW.getTime());
    await waitFor(() => expect(cardName()).toBe("Sample FRESH"));
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("Sample LIC marked No answer.");
    expect(screen.getByRole("link", { name: "Change it" }).getAttribute("href")).toBe("/dashboard/recruiting?person=lic");
  });

  it("asks for the time before saving a callback, and never guesses it", async () => {
    renderAt();
    await waitFor(() => expect(cardName()).toBe("Sample LIC"));
    fireEvent.click(screen.getByRole("button", { name: /Call back/ }));
    expect(screen.getByText("When should you call back?")).toBeTruthy();
    expect(outcomeCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Tomorrow 10 AM" }));
    await waitFor(() => expect(outcomeCalls()).toHaveLength(1));
    expect(outcomeCalls()[0].args).toMatchObject({ p_outcome: "callback", p_next_action: "Call back" });
    expect(new Date(String(outcomeCalls()[0].args?.p_next_action_due_at)).getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("needs a second tap before stopping all contact, and does not cheer it", async () => {
    renderAt();
    await waitFor(() => expect(cardName()).toBe("Sample LIC"));
    fireEvent.click(screen.getByRole("button", { name: /Do not contact/ }));
    expect(outcomeCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /Tap again to confirm/ }));
    await waitFor(() => expect(outcomeCalls()).toHaveLength(1));
    expect(outcomeCalls()[0].args).toMatchObject({ p_outcome: "do_not_contact", p_next_action: null, p_next_action_due_at: null });
    expect(celebrate).not.toHaveBeenCalled();
  });

  it("keeps the person on screen and says why when the save is refused", async () => {
    db.rpc = () => ({ data: null, error: { message: "suppressed: phone number is marked bad", code: "P0001" } });
    renderAt();
    await waitFor(() => expect(cardName()).toBe("Sample LIC"));
    fireEvent.click(screen.getByRole("button", { name: /Interested/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(cardName()).toBe("Sample LIC");
    expect(celebrate).not.toHaveBeenCalled();
  });

  it("skips without recording anything and brings the person back last", async () => {
    renderAt();
    await waitFor(() => expect(cardName()).toBe("Sample LIC"));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(cardName()).toBe("Sample FRESH"));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(cardName()).toBe("Sample OLD"));
    expect(outcomeCalls()).toHaveLength(0);
  });

  it("opens on the person named in the link", async () => {
    renderAt("/dashboard/recruiting/call-now?person=old");
    await waitFor(() => expect(cardName()).toBe("Sample OLD"));
    expect(screen.getByText("Opened from an alert")).toBeTruthy();
  });

  it("puts the newest licensed agent with no first deal on screen in the team lane, with the step to get done", async () => {
    renderAt();
    await waitFor(() => expect(within(lanes()).getByRole("button", { name: /My agents/ }).textContent).toContain("2"));
    fireEvent.click(within(lanes()).getByRole("button", { name: /My agents/ }));
    await waitFor(() => expect(cardName()).toBe("Riley Rookie"));
    const card = screen.getByRole("article", { name: "Call Riley Rookie" });
    expect(within(card).getByText("Licensed · contracted · no first deal")).toBeTruthy();
    expect(within(card).getByText("Hired 4 days ago")).toBeTruthy();
    expect(within(card).getByText("Nobody has checked in")).toBeTruthy();
    expect(within(card).getByText(/Seat on My Leads and book the first field block/)).toBeTruthy();
    expect(within(card).getByText(/1 more with no number/)).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Call Riley Rookie" }).getAttribute("href")).toBeTruthy();
    expect(within(card).queryByText("No Galaxy login")).toBeNull();
    expect(checkIns()).toHaveLength(0);
  });

  it("logs a team check-in in one tap, with what was typed, and moves to the next agent", async () => {
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Riley Rookie"));
    fireEvent.change(screen.getByLabelText("What is going on with them (optional)"), { target: { value: "Starts Monday" } });
    fireEvent.click(screen.getByRole("button", { name: /On it/ }));
    await waitFor(() => expect(checkIns()).toHaveLength(1));
    const args = checkIns()[0].args ?? {};
    expect(args).toMatchObject({ p_agent_id: "rookie", p_channel: "Phone", p_outcome: "Reached" });
    expect(String(args.p_note)).toBe("Reached. On it: Seat on My Leads and book the first field block. Starts Monday");
    expect(String(args.p_event_id)).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(cardName()).toBe("Pat Paper"));
    // Pat has no login: the card says so and the first job on the call is the invite.
    const pat = screen.getByRole("article", { name: "Call Pat Paper" });
    expect(within(pat).getByText("No Galaxy login")).toBeTruthy();
    expect(within(pat).getByRole("button", { name: "Text login link" })).toBeTruthy();
    expect(screen.getByText("1 licensed agent has no Galaxy login.")).toBeTruthy();
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("Riley Rookie logged: On it.");
    expect(outcomeCalls()).toHaveLength(0);
  });

  it("needs a second tap before logging that an agent is out, and says why when the log is refused", async () => {
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Riley Rookie"));
    fireEvent.click(screen.getByRole("button", { name: /They are out/ }));
    expect(checkIns()).toHaveLength(0);
    const answer = db.rpc;
    db.rpc = (fn, args) => (fn === "owner_log_onboarding_contact" ? { data: null, error: { message: "Owner access required" } } : answer(fn, args));
    fireEvent.click(screen.getByRole("button", { name: /Tap again to confirm/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Owner access required"));
    expect(cardName()).toBe("Riley Rookie");
    expect(celebrate).not.toHaveBeenCalled();
  });

  it("asks the database for numbers once, for the stuck agents only", async () => {
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Riley Rookie"));
    const asks = db.rpcCalls.filter((c) => c.fn === "owner_agent_call_contacts");
    expect(asks).toHaveLength(1);
    expect(asks[0].args).toEqual({ p_agent_ids: ["nophone", "paper", "rookie"] });
  });

  it("still finds numbers from the profile when the database does not have the lookup yet", async () => {
    const answer = db.rpc;
    db.rpc = (fn, args) => (fn === "owner_agent_call_contacts"
      ? { data: null, error: { message: "Could not find the function", code: "PGRST202" } }
      : answer(fn, args));
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(cardName()).toBe("Riley Rookie"));
    expect(within(lanes()).getByRole("button", { name: /My agents/ }).textContent).toContain("2");
  });

  it("says so when every agent with a number is checked in on", async () => {
    db.team = db.team.filter((a) => a.id === "seller" || a.id === "nophone");
    renderAt("/dashboard/recruiting/call-now?lane=team");
    await waitFor(() => expect(screen.getByText("Every agent with a number is checked in on")).toBeTruthy());
    expect(screen.getByText("1 agent who is not selling has no working phone number on file.")).toBeTruthy();
  });

  it("says so when nobody is left to call", async () => {
    db.rows = [makeRow("done", { last_contact_outcome: "not_interested", last_contact_outcome_at: NOW.toISOString() })];
    renderAt();
    await waitFor(() => expect(screen.getByText("Nobody left to call right now")).toBeTruthy());
  });
});
