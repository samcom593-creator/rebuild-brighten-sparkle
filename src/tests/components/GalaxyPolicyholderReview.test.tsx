import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { GalaxyPolicyholderReview } from "@/components/dialer/GalaxyPolicyholderReview";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

it("loads only on request and distinguishes due, attempted and scheduled reviews", async () => {
  const row = { state: "AZ", calling_window_open: true, due: true };
  rpc.mockResolvedValue({ data: [
    { ...row, id: "first", annual_premium: 720 },
    { ...row, id: "later", due: false },
    { ...row, id: "done", attempted: true },
    { ...row, id: "closed", calling_window_open: false },
  ] });
  render(<QueryClientProvider client={new QueryClient()}><GalaxyPolicyholderReview userId="fixture" /></QueryClientProvider>);
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "Review policyholders"}));
  expect(await screen.findByText("4 policyholders · 1 due inside calling hours")).toBeVisible();
  expect(screen.getByText(/720.00 yearly · Confirm coverage/)).toBeVisible();
  expect(screen.getByText(/Outside calling hours/)).toBeVisible();
  expect(screen.getByText(/Scheduled/)).toBeVisible();
  expect(screen.getByText(/Already tried/)).toBeVisible();
});

it("filters the private review before returning contact information", () => {
  const sql = readFileSync("supabase/migrations/20261230082531_private_policyholder_review.sql", "utf8");
  for (const rule of ["private_pos_seat()", "l.phone_digits=f.phone10", "l.dnc", "c.dnc", "true_dnc",
    "current_client", "import_review_required", "lead_contact_dnc", "replaced_phone10", "lead_resale_ledger",
    "lead_bundle_items", "lead_pool_hold_snapshot", "lead_pool_held_phones", "lead_calling_window"]) {
    expect(sql).toContain(rule);
  }
  expect(sql).toContain("from eligible f join windows w");
});
