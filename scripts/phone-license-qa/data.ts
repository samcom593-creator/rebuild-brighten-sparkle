export const people = [
  { id: "00000000-0000-4000-8000-000000000001", name: "Alex Licensed", phone: "+16025550101", license_status: "licensed" as const },
  { id: "00000000-0000-4000-8000-000000000002", name: "Blair Unlicensed", phone: "6025550102", license_status: "unlicensed" as const },
  { id: "00000000-0000-4000-8000-000000000003", name: "Casey Pending", phone: "+44 20 7946 0018", license_status: "pending" as const },
];
const applications = people.map((p) => ({ ...p, first_name: p.name.split(" ")[0], last_name: p.name.split(" ")[1],
  email: `${p.id}@example.test`, status: "new", state: "AZ", next_step_stage_key: "applied",
  created_at: "2026-12-01T12:00:00Z", record_type: "application", is_duplicate: false,
  next_action: null, next_action_due_at: null, last_contacted_at: null, phone_bad_at: null,
  email_bad_at: null, do_not_contact_at: null, recruiting_owner_user_id: null, license_progress: p.license_status,
  sms_consent_given: true, email_consent_given: true,
}));
const stages = [{ stage_key: "applied", display_name: "Applied", order_index: 1, is_terminal: false, retired_at: null }];
const pipeline = people.map((p) => ({ ...p, person_key: `applicant:${p.id}`, person_type: "applicant", stage: "New Lead",
  can_edit: false, can_hire: false, can_manage_onboarding: false, last_contact: null, email: `${p.id}@example.test`,
}));

// All reads are synthetic. A write fails instead of reaching an account.
export const supabase = {
  from(table: string) {
    let head = false;
    let single = false;
    let start = 0;
    let end = 999;
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const data = table === "applications" ? applications : table === "next_step_stages" ? stages : [];
    const q = {
      select(_columns?: string, options?: { head?: boolean }) { head = Boolean(options?.head); return q; },
      eq(column: string, value: unknown) { filters.push((r) => r[column] === value); return q; },
      neq(column: string, value: unknown) { filters.push((r) => r[column] !== value); return q; },
      is(column: string, value: unknown) { filters.push((r) => (r[column] ?? null) === value); return q; },
      or() { return q; }, order() { return q; }, in() { return q; }, limit() { return q; },
      range(a: number, b: number) { start = a; end = b; return q; },
      maybeSingle() { single = true; return q; },
      then(resolve: (value: unknown) => unknown) {
        const rows = data.filter((r) => filters.every((filter) => filter(r)));
        return Promise.resolve({ data: head ? null : single ? rows[0] ?? null : rows.slice(start, end + 1), count: rows.length, error: null }).then(resolve);
      },
    };
    return q;
  },
  async rpc(name: string, args: Record<string, unknown> = {}) {
    if (name === "recruiting_pipeline_page") {
      const rows = pipeline.filter((p) => !args.p_license || p.license_status === args.p_license);
      return { data: { rows, total: rows.length, offset: 0, counts: { total: pipeline.length, expected: 0, confirmed: 0, showed: 0, noshow: 0, onboarding: 0, contracting: 0, active: 0 } }, error: null };
    }
    if (name === "recruit_pipeline_list") return { data: people.map((p) => ({ ...p,
      display_name: p.name, person_id: p.id, person_type: "applicant", application_id: p.id,
      stage_key: "applied", stage_name: "Applied", stage_order: 1, status: "active", days_in_stage: 3,
      created_at: "2026-12-01T12:00:00Z", applied_at: "2026-12-01T12:00:00Z",
      email: `${p.id}@example.test`, resident_state: "AZ", xcel_match: "none",
    })), error: null };
    if (["onboarding_exception_facts", "team_carrier_book_summary", "recruiting_staff_directory"].includes(name)) return { data: [], error: null };
    throw new Error(`Unexpected isolated RPC: ${name}`);
  },
  channel() { const c = { on: () => c, subscribe: () => c }; return c; },
  removeChannel() {},
};
