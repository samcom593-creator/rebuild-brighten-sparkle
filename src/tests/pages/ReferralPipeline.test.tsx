/** Referral pipeline: a referral with an email used to hide its phone number, so nobody could call from the page. */
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

const row = (id: string, name: string, email: string | null, phone: string | null) => ({
  referral_id: id, referred_name: name, referred_email: email, referred_phone: phone, status: "submitted",
  referrer_name: "Ana Agent", triage_bucket: "overdue_contact", days_since_submitted: 3, next_action: "Make first contact",
});
const rows = [
  row("1", "Both Ways", "both@example.com", "(602) 555-0100"),
  row("2", "Email Only", "only@example.com", null),
  row("3", "Nothing Left", null, null),
];
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/integrations/supabase/client", () => {
  const q = { select: () => q, order: () => q, then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok) };
  return { supabase: { from: () => q, rpc: vi.fn() } };
});

import ReferralPipeline from "@/pages/ReferralPipeline";

afterEach(() => vi.unstubAllGlobals());

it.each([["phone", true], ["desktop", false]])("shows the number to call beside the email on a %s", async (_name, touch) => {
  vi.stubGlobal("matchMedia", () => ({ matches: touch, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ReferralPipeline /></MemoryRouter>
    </QueryClientProvider>,
  );
  const call = await screen.findByRole("link", { name: /602.*555.*0100/ });
  if (touch) expect(call.getAttribute("href")).toBe("tel:+16025550100");
  else {
    // A desktop has no phone app: Google Voice, in its own tab.
    expect(call.getAttribute("href")).toMatch(/^https:.*6025550100/);
    expect(call.getAttribute("target")).toBe("_blank");
  }
  expect(screen.getByRole("link", { name: "both@example.com" }).getAttribute("href")).toBe("mailto:both@example.com");
  expect(screen.getAllByRole("link", { name: /\d{3}.*\d{4}/ })).toHaveLength(1);
  expect(screen.getByText("No contact details")).toBeTruthy();
});
