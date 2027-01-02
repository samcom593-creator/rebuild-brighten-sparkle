/**
 * /hire/:token: "Join Galaxy" used to stay disabled until every box was right and never said which one was
 * not. It now names what is left, goes to the first one, and records field names only.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/integrations/supabase/client";
import { missingHireFields } from "@/lib/inviteFormMissing";
import { releasePayload } from "@/components/contracting/ReleaseQuestion";
import { npnLooksUnusual } from "@/lib/npn";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

import HireLink from "@/pages/HireLink";
import { track } from "@/lib/analytics";

type SbRpcFnForMock = (fn: string, args?: Record<string, unknown>) => { abortSignal: (signal: AbortSignal) => Promise<unknown> };
const mockRpc = vi.mocked(supabase.rpc as unknown as SbRpcFnForMock);

async function open(license: "licensed" | "unlicensed") {
  mockRpc.mockReturnValue({ abortSignal: () => Promise.resolve({
    data: { ok: true, kind: "hire", target_role: `hired_${license}`, prefill: { license_status: license, license_status_locked: true } }, error: null,
  }) });
  render(
    <MemoryRouter initialEntries={["/hire/tok-123456789"]}>
      <Routes><Route path="/hire/:token" element={<HireLink />} /></Routes>
    </MemoryRouter>,
  );
  return await screen.findByRole("button", { name: /Join Galaxy/ });
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  mockRpc.mockReset();
  vi.mocked(track).mockReset();
  vi.mocked(supabase.functions.invoke).mockReset();
  vi.mocked(supabase.functions.invoke).mockResolvedValue({ data: { ok: false }, error: null } as never);
});

describe("HireLink missing answers", () => {
  it("names every missing answer, goes to the first, and sends nothing", async () => {
    const button = await open("licensed");
    expect(button).toBeEnabled();
    expect(screen.queryByTestId("invite-missing")).toBeNull();
    fireEvent.click(button);
    expect(await screen.findAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByLabelText(/Full name/)).toHaveFocus();
    expect(supabase.functions.invoke).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith("invite_form_blocked", {
      kind: "hire", licensed: true, fields: ["name", "phone", "email", "npn", "license_state", "release"],
    });
  });

  it("with only the release question left, says so, goes there, then sends", async () => {
    const button = await open("licensed");
    type(/Full name/, "Test Hire");
    type(/^Phone/, "6025550199");
    type(/^Email/, "hire@example.test");
    type(/^NPN/, "22345678");
    type(/State you are licensed in/, "AZ");
    fireEvent.click(button);
    expect(await screen.findByTestId("invite-missing")).toHaveTextContent("Answer on carrier releases");
    expect(document.activeElement).toHaveAttribute("type", "radio");
    fireEvent.click(screen.getByLabelText("Yes, I need a release"));
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "Ethos" })).toHaveFocus();
    fireEvent.click(screen.getByLabelText("No releases needed"));
    expect(screen.queryByTestId("invite-missing")).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledTimes(1));
    expect(vi.mocked(track).mock.calls.filter(([name]) => name === "invite_form_started")).toHaveLength(1);
    expect(JSON.stringify(vi.mocked(track).mock.calls)).not.toMatch(/6025550199|example\.test|22345678|Test Hire/);
  });

  it("an unlicensed hire is asked only for contact details", async () => {
    fireEvent.click(await open("unlicensed"));
    expect(await screen.findAllByRole("listitem")).toHaveLength(3);
  });

  it("a note about a missing NPN still counts as an answer", () => {
    const form = { fullName: "A B", phone: "6025550199", email: "a@b.co", licensed: true, nipr: "", npnConfirmed: false, licenseState: "AZ", release: { choice: "no" as const, names: "" } };
    expect(missingHireFields({ ...form, npnMissingReason: "" }).map(f => f.key)).toEqual(["npn"]);
    expect(missingHireFields({ ...form, npnMissingReason: "will send it" })).toEqual([]);
  });

  it("a number that looks like a license number needs a second look, and a real short NPN still gets through", async () => {
    const button = await open("licensed");
    type(/Full name/, "Test Hire");
    type(/^Phone/, "6025550199");
    type(/^Email/, "hire@example.test");
    type(/State you are licensed in/, "AZ");
    fireEvent.click(screen.getByLabelText("No releases needed"));
    type(/^NPN/, "5845321");
    fireEvent.click(button);
    expect(await screen.findByTestId("invite-missing")).toHaveTextContent("A second look at your NPN");
    expect(screen.getByLabelText(/^NPN/)).toHaveFocus();
    expect(supabase.functions.invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/This is my NPN/));
    // Changing the number takes the tick back.
    type(/^NPN/, "584532");
    expect(screen.getByLabelText(/This is my NPN/)).not.toBeChecked();
    fireEvent.click(screen.getByLabelText(/This is my NPN/));
    fireEvent.click(button);
    await waitFor(() => expect(supabase.functions.invoke).toHaveBeenCalledTimes(1));
  });

  it("sends tapped and typed carriers once each", () => {
    expect(releasePayload({ choice: "yes", names: "ethos, AIG", picked: ["Ethos"] })).toEqual({ needs_release: true, release_carriers: ["Ethos", "AIG"] });
    expect(releasePayload({ choice: "yes", names: "", picked: [] })).toBeNull();
    expect(releasePayload({ choice: "no", names: "AIG", picked: ["Ethos"] })).toEqual({ needs_release: false, release_carriers: [] });
  });

  it("flags the shapes hires got wrong and leaves normal NPNs alone", () => {
    for (const bad of ["54861", "155251", "5845321", "82918290", "1234567890"]) expect(npnLooksUnusual(bad)).toBe(true);
    for (const fine of ["22345678", "19345678", "223-456-78", "", "123"]) expect(npnLooksUnusual(fine)).toBe(false);
  });
});
