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
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> | undefined }>;
  rpc: (fn: string, args?: Record<string, unknown>) => { data: unknown; error: { message: string; code?: string } | null };
} = { rows: [], rpcCalls: [], rpc: () => ({ data: null, error: null }) };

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
    const q: Record<string, unknown> & { head: boolean; narrow: boolean; single: string | null; range_: [number, number] | null } =
      { head: false, narrow: false, single: null, range_: null };
    const chain = (fn?: (...a: unknown[]) => void) => (...a: unknown[]) => { fn?.(...a); return q; };
    Object.assign(q, {
      select: chain((_c: unknown, opts: unknown) => { q.head = Boolean((opts as { head?: boolean } | undefined)?.head); }),
      eq: chain((col: unknown, value: unknown) => {
        if (col === "is_duplicate" || col === "license_status") q.narrow = true;
        if (col === "id") q.single = String(value);
      }),
      neq: chain(() => { q.narrow = true; }),
      is: chain(), or: chain(), order: chain(), gte: chain(),
      range: chain((a: unknown, b: unknown) => { q.range_ = [a as number, b as number]; }),
      maybeSingle: () => Promise.resolve({ data: { city: "Mesa", motivation: null, years_experience: null, previous_company: "Sample Mutual", availability: null, licensed_states: null }, error: null }),
      then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
        let result: unknown;
        if (table === "applications") {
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
        return Promise.resolve(db.rpc(fn, args));
      },
    },
  };
});

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: ME }, isAdmin: true, isManager: false, isVa: false, isVaManager: false, isRecruiter: false }),
}));
vi.mock("@/components/recruiting/RecruitingWorkspaceNav", () => ({ RecruitingWorkspaceNav: () => null }));
vi.mock("@/components/ui/delight/SoundToggle", () => ({ SoundToggle: () => null }));
vi.mock("@/lib/celebrate", () => ({ celebrate: vi.fn(() => Promise.resolve()), prefersReducedMotion: () => true }));
vi.mock("@/hooks/useSoundEffects", () => ({ playSoundEffect: vi.fn(), useSoundEffects: () => ({ playSound: vi.fn() }) }));

import { celebrate } from "@/lib/celebrate";
import RecruitCallNow from "@/pages/RecruitCallNow";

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
  db.rpc = (fn, args) => (fn === "record_recruiting_outcome" ? { data: savedRow(args), error: null } : { data: null, error: null });
  vi.mocked(celebrate).mockClear();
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
    expect(screen.getByText("New agents this month")).toBeTruthy();
    expect(outcomeCalls()).toHaveLength(0);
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

  it("says so when nobody is left to call", async () => {
    db.rows = [makeRow("done", { last_contact_outcome: "not_interested", last_contact_outcome_at: NOW.toISOString() })];
    renderAt();
    await waitFor(() => expect(screen.getByText("Nobody left to call right now")).toBeTruthy());
  });
});
