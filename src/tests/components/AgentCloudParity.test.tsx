import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// MP-430: the setup checklist is a MANAGER onboarding surface. The owner's home
// is a money page; "Set up Galaxy · 1 of 11 done" floating over it for months was
// the clutter Sam asked to have removed. The mock is a manager so the checklist
// assertions keep proving the surface exists; a second test proves the owner
// no longer sees it.
const authState = { user: { id: "samuel" }, isAdmin: false, isManager: true };
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => authState }));

import { AgentCloudSetupChecklist } from "@/components/layout/AgentCloudSetupChecklist";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../${file}`), "utf8");

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  key(index: number): string | null { return Array.from(this.map.keys())[index] ?? null; }
  removeItem(key: string): void { this.map.delete(key); }
  setItem(key: string, value: string): void { this.map.set(key, String(value)); }
}

beforeEach(() => {
  Object.defineProperty(window, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
  window.localStorage.clear();
});

describe("AgentCloud parity surfaces", () => {
  it("ships the persistent 11-step setup checklist", () => {
    render(<AgentCloudSetupChecklist />);
    fireEvent.click(screen.getByRole("button", { name: /Set up Galaxy/i }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(11);
    expect(screen.getByText("Complete producer profile")).toBeTruthy();
  });

  it("hides the setup checklist from the owner (admin) — it is manager onboarding, not the money page", () => {
    const prev = { ...authState };
    Object.assign(authState, { isAdmin: true, isManager: false });
    try {
      const { container } = render(<AgentCloudSetupChecklist />);
      expect(container.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
      expect(container.textContent).not.toContain("Set up Galaxy");
    } finally {
      Object.assign(authState, prev);
    }
  });

  it("keeps every settings application distinct", () => {
    const settings = source("pages/Settings.tsx");
    for (const name of ["Agency identity", "Notification preferences", "Billing & plan", "AI assistant", "White-label readiness"]) {
      expect(settings).toContain(name);
    }
  });

  it("keeps contracting, marketing, calendar, and profile parity objects first-class", () => {
    const contracting = source("pages/CarrierContracts.tsx");
    for (const name of ["Submissions", "Agent receipts", "Carrier directory", "Writing numbers", "Historical review", "Intake history", "E&O certificates"]) expect(contracting).toContain(name);
    for (const retired of ["Spreadsheet workflow", "private contracting Discord", "Open the intake", "Carrier Cases", "Contracting Operations"]) expect(contracting).not.toContain(retired);

    expect(source("pages/ClientMarketing.tsx")).toContain("Recruiting Funnels");
    const calendar = source("pages/CalendarPage.tsx");
    for (const event of ["Appointment", "Birthday", "Policy Starting Soon", "Beneficiary Check-In", "Lapse Follow-Up", "Policy Anniversary"]) expect(calendar).toContain(event);

    const profile = source("pages/ProducerProfile.tsx");
    for (const tab of ["Personal info", "Carriers", "Writing numbers", "Background", "Documents"]) expect(profile).toContain(tab);
    expect(profile).not.toContain("/dashboard/contracting/contracts");
  });

  it("keeps Galaxy Training recruit lifecycle, active journey, and qualification calculator first-class", () => {
    const toolkit = source("pages/ApexCareerToolkit.tsx");
    for (const phrase of [
      "Master recruit pipeline",
      "Next right action",
      "Path rule",
      "First 30, 60, and 90 days",
      "Career qualification calculator",
    ]) {
      expect(toolkit).toContain(phrase);
    }
  });

  it("keeps one-link contracting inside the canonical Add Agent flow", () => {
    const addAgent = source("components/dashboard/AddAgentModal.tsx");
    expect(addAgent).toContain("Send one link — they fill out their own profile");
    expect(addAgent).toContain('p_kind: "hire"');
    expect(addAgent).toContain("p_target_manager_id: managerId");
    expect(addAgent).toContain("license_status_locked: true");
    expect(addAgent).toContain("Assign to manager / upline");
  });

  it("makes every recruiting invite branch by license and queues no legacy contracting intake", () => {
    const inviteLinks = source("pages/admin/InviteLinks.tsx");
    const hire = source("pages/HireLink.tsx");
    const consumer = source("../supabase/functions/consume-invite-token/index.ts");
    expect(inviteLinks).toContain("License status is always required");
    expect(hire).toContain("License path");
    expect(hire).toContain("hire-license-path-locked");
    expect(hire).toContain("licensed: licensedHire === true");
    // MP-304: never the legacy four-destination intake; a licensed hire goes through the Ethos lane instead,
    // and contracting can never fail the hire (non-fatal, reported in `contracting`).
    expect(consumer).not.toContain('"submit_contracting_intake"');
    expect(consumer).not.toContain("licensed_contracting_enqueue_failed");
    expect(consumer).toContain('admin.rpc("submit_downline_contracting"');
    expect(consumer).toContain("hire_contracting_nonfatal");
    expect(consumer).toContain('reason: "manual_portal_review"');
  });

  it("shows today's sale state on the Team list and the current streak on the person's card", () => {
    // OVERHAUL-myteam (2026-10-31): the reads stay on the page; a row says "Sold today" in its step's fact
    // (src/lib/teamList.ts) and the card carries the streak with every other production number.
    const crm = source("pages/DashboardCRM.tsx");
    const list = source("lib/teamList.ts");
    const card = source("components/team/TeamPersonDrawer.tsx");
    expect(crm).toContain('supabase.rpc("crm_agent_sales_pulse"');
    expect(crm).toContain("selling_streak_days");
    expect(list).toContain("Sold today");
    expect(card).toContain("Selling streak");
    expect(card).toContain("No sale");
  });

  it("shows direct contacts and keeps Team scoped to the recursive hierarchy", () => {
    // The row's Call and the card's Call and Email reach the person directly; a dial goes through phoneHref so a
    // desktop opens Google Voice in a new tab instead of a dead tel: click.
    const crm = source("pages/DashboardCRM.tsx");
    const list = source("components/team/TeamList.tsx");
    const card = source("components/team/TeamPersonDrawer.tsx");
    const app = source("App.tsx");
    const migration = source("../supabase/migrations/20260825223500_team_hierarchy_contacts_training.sql");
    expect(crm).toContain('supabase.rpc("crm_agent_contacts"');
    // MP-TEAM-DROP-OFF (2026-11-26): the row's Call, Text and Links derive from the same `row` and still dial
    // through phoneHref / smsHref, never a bare tel: or sms: string.
    expect(list).toContain("phoneHref(row.phone)");
    expect(list).toContain("smsHref(row.phone");
    expect(list).toContain("<PhoneNumberLink");
    expect(source("components/shared/PhoneNumberLink.tsx")).toContain("contactLinkProps(href)");
    expect(card).toContain("mailto:${email}");
    expect(card).toContain("<PhoneNumberLink phone={phone}");
    expect(app).toContain('<Route path="/dashboard/team" element={<ProtectedRoute><DashboardCRM /></ProtectedRoute>} />');
    expect(migration).toContain("child.invited_by_manager_id = parent.id");
    expect(migration).toContain("public.apex_can_read_agent(p_agent_id)");
  });

  it("uses the operational onboarding to active release stages", () => {
    const stages = source("components/dashboard/AgentTrainingStageBar.tsx");
    expect(stages).toContain('label: "Onboarding"');
    expect(stages).toContain('label: "Training Complete"');
    expect(stages).toContain('(supabase as any).rpc("set_agent_training_stage"');
  });

  it("sends one idempotent daily numbers reminder at 6pm Chicago time", () => {
    const reminder = source("../supabase/functions/numbers-reminder/index.ts");
    const schedule = source("../supabase/migrations/20260825224500_numbers_reminder_6pm_ct.sql");
    expect(reminder).toContain('timeZone: "America/Chicago"');
    expect(reminder).toContain('chicago.hour !== 18');
    expect(reminder).toContain('from("v_production_unified")');
    expect(reminder).toContain('from("numbers_reminder_delivery_log")');
    expect(schedule).toContain("primary key (business_date, agent_id)");
  });
});
