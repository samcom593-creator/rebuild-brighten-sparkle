/** KeepCard (MP-316 part 1): the next step, and the taps an unlicensed hire uses to report their own licensing. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { data: unknown; error: unknown };
const db = vi.hoisted(() => ({ card: null as unknown, report: null as unknown, rpc: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/useAuth", () => ({ useOptionalAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...args: unknown[]) => {
  db.rpc(...args);
  return Promise.resolve(args[0] === "keep_card" ? { data: db.card, error: null } : db.report as Reply);
} } }));

import { KeepCard } from "@/components/dashboard/KeepCard";
import { keepExamDateRange } from "@/lib/keepCard";

const LINES: Record<string, string> = {
  course: "Start your pre-licensing course.", exam: "Book your state exam.", fingerprints: "Get fingerprinted.",
  application: "Apply for your state license.", license: "The state has your application. Nothing you need to do.",
};
const TAPS = ["I started the course", "I finished the course", "I booked my exam", "I passed", "I did not pass", "I got fingerprinted", "I applied", "I got my license"];
const cardFor = (key: string, extra: Record<string, unknown> = {}, line = LINES[key]) => ({
  show: true, mode: "card", first_name: "Dana", licensed: false, state: "WI",
  next: { key, kind: key === "license" ? "wait" : "link", line, button: "Open", url: key === "license" ? null : "https://step.example.com" },
  steps: [{ key, label: "This step", done: false }], in_slack: false, person: { first_name: "Milo" }, ...extra,
});
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><KeepCard /></MemoryRouter></QueryClientProvider>,
);
const tapsShown = () => TAPS.filter((name) => screen.queryByRole("button", { name }));
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const reports = () => db.rpc.mock.calls.filter(([fn]) => fn === "keep_self_report").map(([, args]) => args);
const cardReads = () => db.rpc.mock.calls.filter(([fn]) => fn === "keep_card").length;

describe("KeepCard", () => {
  beforeEach(() => {
    db.card = null;
    db.report = { data: { ok: true }, error: null };
    db.rpc.mockClear(); toast.success.mockClear(); toast.error.mockClear();
  });

  it("renders nothing when there is no card", async () => {
    db.card = { show: false };
    const { container } = show();
    await waitFor(() => expect(cardReads()).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });

  it.each([
    ["course", ["I started the course", "I finished the course"]],
    ["exam", ["I booked my exam", "I passed", "I did not pass"]],
    ["fingerprints", ["I got fingerprinted"]],
    ["application", ["I applied"]],
    ["license", ["I got my license"]],
  ])("shows the next step and only its own taps: %s", async (key, taps) => {
    db.card = cardFor(key);
    show();
    expect(await screen.findByRole("heading", { name: LINES[key] })).toBeInTheDocument();
    expect(tapsShown()).toEqual(taps);
  });

  it("drops the started tap once the course is under way", async () => {
    db.card = cardFor("course", {}, "Keep going on your pre-licensing course.");
    show();
    await screen.findByTestId("keep-card");
    expect(tapsShown()).toEqual(["I finished the course"]);
  });

  it.each([
    ["course", "I started the course", "course_started"], ["course", "I finished the course", "course_finished"],
    ["exam", "I passed", "exam_passed"], ["exam", "I did not pass", "exam_failed"],
    ["fingerprints", "I got fingerprinted", "fingerprinted"], ["application", "I applied", "applied"],
  ])("%s: \"%s\" reports %s and reads the card again", async (key, label, kind) => {
    db.card = cardFor(key);
    show();
    await screen.findByTestId("keep-card");
    click(label);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Saved."));
    expect(reports()).toEqual([{ p_kind: kind, p_date: null, p_npn: null }]);
    await waitFor(() => expect(cardReads()).toBe(2));
  });

  it("needs an exam date from today on before it sends", async () => {
    db.card = cardFor("exam");
    show();
    await screen.findByTestId("keep-card");
    click("I booked my exam");
    const save = screen.getByRole("button", { name: "Save my exam date" });
    const input = screen.getByLabelText("What day is your exam?");
    const { min, max } = keepExamDateRange();
    expect(input).toHaveAttribute("min", min);
    expect(save).toBeDisabled();
    fireEvent.change(input, { target: { value: "2020-01-01" } });
    expect(save).toBeDisabled();
    expect(reports()).toEqual([]);
    fireEvent.change(input, { target: { value: max } });
    fireEvent.click(save);
    await waitFor(() => expect(reports()).toEqual([{ p_kind: "exam_scheduled", p_date: max, p_npn: null }]));
  });

  it("takes digits only for the NPN, 5 to 10 of them", async () => {
    db.card = cardFor("license");
    show();
    await screen.findByTestId("keep-card");
    click("I got my license");
    const input = screen.getByLabelText("Your NPN");
    fireEvent.change(input, { target: { value: "12a4" } });
    expect(input).toHaveValue("124");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "NPN 1234567" } });
    click("Send");
    await waitFor(() => expect(reports()).toEqual([{ p_kind: "npn", p_date: null, p_npn: "1234567" }]));
  });

  it("says so when a tap does not save", async () => {
    db.card = cardFor("application");
    db.report = { data: null, error: { message: "boom" } };
    show();
    await screen.findByTestId("keep-card");
    click("I applied");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That did not save. Try again."));
    expect(toast.success).not.toHaveBeenCalled();
    expect(cardReads()).toBe(1);
  });

  it("shows a licensed hire no self-report taps", async () => {
    db.card = cardFor("course", { licensed: true });
    show();
    await screen.findByTestId("keep-card");
    expect(tapsShown()).toEqual([]);
  });
});

describe("keepExamDateRange", () => {
  it("starts on the Phoenix day and runs 365 days, as the server does", () => {
    expect(keepExamDateRange(new Date("2026-12-29T05:00:00Z"))).toEqual({ min: "2026-12-28", max: "2027-12-28" });
  });
});
