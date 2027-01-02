import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  rpc: vi.fn<(fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>(),
  invoke: vi.fn<(fn: string, options?: { body?: Record<string, unknown> }) => Promise<{ data: unknown; error: unknown }>>(),
  toastError: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: api.rpc, functions: { invoke: api.invoke } },
}));
vi.mock("@/lib/analytics", () => ({ track: api.track }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: api.toastError } }));

import Apply from "@/pages/Apply";

// The consent checkboxes measure themselves; jsdom has no ResizeObserver.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

const complete = {
  firstName: "Pat", lastName: "Lee", email: "pat@example.com", phone: "6025550142",
  city: "Phoenix", state: "AZ", licenseStatus: "unlicensed", availability: "full_time",
  motivation: "I want to build a career helping families.",
};

/** Opens /apply on a step with answers already given, through the form's own restore path. */
function openAt(step: number, answers: Record<string, unknown>) {
  sessionStorage.setItem("apex_apply_form", JSON.stringify(answers));
  sessionStorage.setItem("apex_apply_step", String(step));
  return render(<MemoryRouter initialEntries={["/apply"]}><Apply /></MemoryRouter>);
}
const submitCalls = () => api.invoke.mock.calls.filter(([fn]) => fn === "submit-application");
const press = async (name: RegExp) => fireEvent.click(await screen.findByRole("button", { name }));

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  api.rpc.mockReset().mockResolvedValue({ data: null, error: null });
  api.invoke.mockReset().mockImplementation(async (fn) =>
    fn === "submit-application" ? { data: { applicationId: "app-1" }, error: null } : { data: { managers: [] }, error: null });
});
afterEach(() => vi.restoreAllMocks());

describe("Apply tells an applicant about a problem on the step that has it", () => {
  it("asks a licensed applicant for the NPN on the licensing step, before the goals are answered", async () => {
    const { availability: _a, motivation: _m, ...untilLicensing } = complete;
    openAt(3, { ...untilLicensing, licenseStatus: "licensed" });
    await press(/next step/i);
    expect(await screen.findByText(/NPN \(National Producer Number\) is required/i)).toBeTruthy();
    expect(screen.getByText("Step 3 of 4")).toBeTruthy();
    expect(api.track).toHaveBeenCalledWith("apply_step_blocked", expect.objectContaining({ invalid_fields: ["niprNumber"] }));

    fireEvent.input(screen.getByLabelText(/NPN/i), { target: { value: "12345678" } });
    await press(/next step/i);
    expect(await screen.findByText("Step 4 of 4")).toBeTruthy();
  });

  it("returns to the licensing step in plain words when the NPN is missing at submit", async () => {
    openAt(4, { ...complete, licenseStatus: "licensed" });
    await press(/submit application/i);
    expect(await screen.findByText("Step 3 of 4")).toBeTruthy();
    expect(screen.getByText(/NPN \(National Producer Number\) is required/i)).toBeTruthy();
    expect(api.toastError.mock.calls[0][0]).toBe("Please fix your NPN, then continue.");
    expect(submitCalls()).toHaveLength(0);
  });

  it("sends an iPhone's curly apostrophe as the straight one the server accepts", async () => {
    openAt(4, { ...complete, lastName: "O\u2019Brien" });
    await press(/submit application/i);
    await waitFor(() => expect(submitCalls()).toHaveLength(1));
    expect(submitCalls()[0][1]?.body?.lastName).toBe("O'Brien");
  });

  it("keeps the chosen state when the applicant goes back to the first step", async () => {
    openAt(2, complete);
    await press(/previous/i);
    expect(await screen.findByText("Step 1 of 4")).toBeTruthy();
    await press(/next step/i);
    expect(await screen.findByText("Step 2 of 4")).toBeTruthy();
    expect(api.toastError).not.toHaveBeenCalled();
  });

  it("stops a name the server would refuse on the first step", async () => {
    openAt(1, { ...complete, firstName: "Pat2" });
    await press(/next step/i);
    expect(await screen.findByText(/letters, spaces, hyphens and apostrophes only/i)).toBeTruthy();
    expect(screen.getByText("Step 1 of 4")).toBeTruthy();
  });

  it("opens the step the server objected to and never shows a raw field name", async () => {
    api.invoke.mockImplementation(async (fn) => fn === "submit-application"
      ? { data: null, error: { context: { status: 400, json: async () => ({ details: [{ path: ["lastName"], message: "Invalid name format" }] }) } } }
      : { data: { managers: [] }, error: null });
    openAt(4, complete);
    await press(/submit application/i);
    expect(await screen.findByText("Step 1 of 4")).toBeTruthy();
    expect(screen.getByText("Invalid name format")).toBeTruthy();
    expect(api.toastError.mock.calls[0][0]).toBe("Please fix your last name, then continue.");
  });

  it("submits without the optional motivation answer", async () => {
    const { motivation: _m, ...withoutMotivation } = complete;
    openAt(4, withoutMotivation);
    expect(await screen.findByLabelText(/what motivates you.*optional/i)).toBeTruthy();
    await press(/submit application/i);
    await waitFor(() => expect(submitCalls()).toHaveLength(1));
    expect(api.toastError).not.toHaveBeenCalled();
  });

  it("sends the motivation answer, however short, when there is one", async () => {
    openAt(4, { ...complete, motivation: "Money" });
    await press(/submit application/i);
    await waitFor(() => expect(submitCalls()).toHaveLength(1));
    expect(submitCalls()[0][1]?.body?.motivation).toBe("Money");
  });

  it("still asks for availability on the last step", async () => {
    const { availability: _a, ...withoutAvailability } = complete;
    openAt(4, withoutAvailability);
    await press(/submit application/i);
    await waitFor(() => expect(api.toastError).toHaveBeenCalledWith("Please complete your availability to continue."));
    expect(submitCalls()).toHaveLength(0);
  });

  it("submits a complete application", async () => {
    openAt(4, { ...complete, licenseStatus: "licensed", niprNumber: "12345678" });
    await press(/submit application/i);
    await waitFor(() => expect(submitCalls()).toHaveLength(1));
    expect(api.toastError).not.toHaveBeenCalled();
  });

  it("shows the email before submit and refuses a broken correction", async () => {
    openAt(4, complete);
    expect(await screen.findByText("pat@example.com")).toBeTruthy();
    await press(/change email address/i);
    const box = screen.getByLabelText("Your email address");
    fireEvent.change(box, { target: { value: "pat.lee" } });
    expect(await screen.findByText("Valid email is required")).toBeTruthy();
    await press(/submit application/i);
    await waitFor(() => expect(api.toastError).toHaveBeenCalled());
    expect(submitCalls()).toHaveLength(0);
  });

  it("submits the address typed in the last-step box", async () => {
    openAt(4, complete);
    await press(/change email address/i);
    fireEvent.change(screen.getByLabelText("Your email address"), { target: { value: "pat.lee@example.com" } });
    await press(/submit application/i);
    await waitFor(() => expect(submitCalls()).toHaveLength(1));
    expect(submitCalls()[0][1]?.body?.email).toBe("pat.lee@example.com");
  });
});
