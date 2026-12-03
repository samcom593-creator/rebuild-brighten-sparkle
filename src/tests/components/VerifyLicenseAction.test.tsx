import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { isAdmin: true },
  rpc: vi.fn(),
  readBack: vi.fn(),
  fromTable: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: (table: string) => {
      mocks.fromTable(table);
      const query = { select: () => query, eq: () => query, maybeSingle: () => mocks.readBack() };
      return query;
    },
  },
}));

import {
  VerifyLicenseAction,
  describeVerifyLicenseError,
  verifyLicenseBlocker,
} from "@/components/recruiting/VerifyLicenseAction";

const VERIFIED_AT = "2026-12-02T22:04:00.000Z";
const onRecorded = vi.fn();

function mount(overrides: Partial<React.ComponentProps<typeof VerifyLicenseAction>> = {}) {
  return render(
    <VerifyLicenseAction
      applicationId="app-1"
      name="Jordan Fixture"
      firstName="Jordan"
      email="jordan@example.test"
      npn="1234567"
      licenseStatus="licensed"
      verified={false}
      onRecorded={onRecorded}
      {...overrides}
    />,
  );
}

async function openAndConfirm() {
  fireEvent.click(screen.getByRole("button", { name: "Verify license" }));
  fireEvent.click(await screen.findByRole("button", { name: "I checked the registry. Record it" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.isAdmin = true;
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.readBack.mockResolvedValue({ data: { nipr_verified: true, nipr_verified_at: VERIFIED_AT }, error: null });
});

describe("verifyLicenseBlocker mirrors the server's refusals", () => {
  const ok = { isAdmin: true, licenseStatus: "licensed", npn: "1234567", verified: false };
  it("lets an admin verify a licensed application with a 1 to 10 digit NPN", () => {
    expect(verifyLicenseBlocker(ok)).toBeNull();
    expect(verifyLicenseBlocker({ ...ok, npn: " 7 " })).toBeNull();
    expect(verifyLicenseBlocker({ ...ok, npn: "1234567890", verified: null })).toBeNull();
  });
  it("names the reason for every case the server would refuse or that needs no action", () => {
    expect(verifyLicenseBlocker({ ...ok, isAdmin: false })).toBe("not_admin");
    expect(verifyLicenseBlocker({ ...ok, licenseStatus: "unlicensed" })).toBe("not_licensed");
    expect(verifyLicenseBlocker({ ...ok, licenseStatus: null })).toBe("not_licensed");
    expect(verifyLicenseBlocker({ ...ok, verified: true })).toBe("already_verified");
    expect(verifyLicenseBlocker({ ...ok, npn: null })).toBe("no_npn");
    expect(verifyLicenseBlocker({ ...ok, npn: "   " })).toBe("no_npn");
    expect(verifyLicenseBlocker({ ...ok, npn: "NPN 1234567" })).toBe("bad_npn");
    expect(verifyLicenseBlocker({ ...ok, npn: "12345678901" })).toBe("bad_npn");
  });
});

describe("describeVerifyLicenseError", () => {
  it("reads each server refusal in plain words and never claims a change", () => {
    expect(describeVerifyLicenseError({ code: "42501", message: "Admin license verification required" }, "1234567"))
      .toMatch(/only an admin can record a license verification\. Nothing was changed\./);
    expect(describeVerifyLicenseError({ code: "22023", message: "Invalid NPN" }, "1234567"))
      .toMatch(/not a number of 1 to 10 digits.*Nothing was changed\./);
    expect(describeVerifyLicenseError({ code: "22023", message: "The licensed application and NPN must match" }, "1234567"))
      .toMatch(/NPN 1234567 is not saved on this exact application.*Nothing was changed\./);
  });
  it("does not claim nothing changed when the request may never have been answered", () => {
    const text = describeVerifyLicenseError(new Error("Failed to fetch"), "1234567");
    expect(text).toMatch(/did not confirm this verification \(Failed to fetch\)/);
    expect(text).toMatch(/Trying again is safe/);
    expect(text).not.toMatch(/Nothing was changed/);
  });
});

describe("Verify license action", () => {
  it("shows nothing to a role the server refuses, even on a verifiable record", () => {
    mocks.auth.isAdmin = false;
    const { container } = mount({ showNpnHint: true });
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
    mount({ npn: null, showNpnHint: true });
    expect(screen.queryByText(/Add the NPN/)).not.toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("asks an admin to confirm, and says the recruit can be emailed, before anything is sent to the server", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Verify license" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Verify Jordan Fixture");
    expect(dialog).toHaveTextContent("Look up NPN 1234567 at nipr.com or the state registry first");
    expect(dialog).toHaveTextContent("Emails Sam a");
    expect(dialog).toHaveTextContent("Emails Jordan at jordan@example.test");
    expect(dialog).toHaveTextContent("it is the contracting email with the MGN Agent Hub and Galaxy contracting profile links");
    expect(dialog).toHaveTextContent("invitation to book a call with Sam");
    expect(mocks.rpc).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("says nothing is sent to the recruit when no email is on file", async () => {
    mount({ email: null });
    fireEvent.click(screen.getByRole("button", { name: "Verify license" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("No email is on file for Jordan, so nothing is sent to them.");
    expect(dialog).not.toHaveTextContent("Emails Jordan at");
  });

  it("lets an admin record the check: one call with the stored NPN, a receipt read back from the server, then a refetch", async () => {
    mount({ npn: " 1234567 " });
    await openAndConfirm();

    const receipt = await screen.findByRole("status");
    expect(receipt).toHaveTextContent(/Recorded\. Galaxy shows this license verified as of [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} (AM|PM)\./);
    expect(receipt).toHaveTextContent("this is not a delivery receipt");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("fn_record_recruit_license_verification", {
      p_application_id: "app-1",
      p_npn: "1234567",
    });
    expect(mocks.fromTable).toHaveBeenCalledWith("applications");
    expect(onRecorded).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // The confirm control is gone once it is recorded, so a second click cannot re-run it.
    expect(screen.queryByRole("button", { name: "I checked the registry. Record it" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the receipt on screen after the refetch reports the record verified", async () => {
    const view = mount();
    await openAndConfirm();
    await screen.findByRole("status");
    view.rerender(
      <VerifyLicenseAction
        applicationId="app-1" name="Jordan Fixture" firstName="Jordan" email="jordan@example.test"
        npn="1234567" licenseStatus="licensed" verified onRecorded={onRecorded}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Recorded.");
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
  });

  it("shows the server's refusal and marks nothing verified", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Admin license verification required" } });
    mount();
    await openAndConfirm();

    expect(await screen.findByRole("alert")).toHaveTextContent("only an admin can record a license verification. Nothing was changed.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Recorded\./)).not.toBeInTheDocument();
    expect(mocks.fromTable).not.toHaveBeenCalled();
    expect(onRecorded).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("explains an NPN that is not saved on this exact application and marks nothing verified", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "The licensed application and NPN must match" } });
    mount();
    await openAndConfirm();
    expect(await screen.findByRole("alert")).toHaveTextContent("NPN 1234567 is not saved on this exact application");
    expect(onRecorded).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows a failure that never reached the server, then records on a retry", async () => {
    mocks.rpc.mockRejectedValueOnce(new Error("Failed to fetch"));
    mount();
    await openAndConfirm();
    expect(await screen.findByRole("alert")).toHaveTextContent("Galaxy did not confirm this verification (Failed to fetch). It is not shown as verified.");
    expect(onRecorded).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Recorded.");
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(onRecorded).toHaveBeenCalledTimes(1);
  });

  it("does not claim a receipt when the server's row cannot be read back, and still refetches", async () => {
    mocks.readBack.mockResolvedValue({ data: null, error: { message: "read unavailable" } });
    mount();
    await openAndConfirm();
    expect(await screen.findByRole("alert")).toHaveTextContent("Galaxy accepted the verification, but this screen could not read it back.");
    expect(screen.queryByText(/Recorded\./)).not.toBeInTheDocument();
    expect(onRecorded).toHaveBeenCalledTimes(1);
  });

  it("does not claim a receipt when the row read back is still unverified", async () => {
    mocks.readBack.mockResolvedValue({ data: { nipr_verified: false, nipr_verified_at: null }, error: null });
    mount();
    await openAndConfirm();
    expect(await screen.findByRole("alert")).toHaveTextContent("could not read it back");
    expect(screen.queryByText(/Recorded\./)).not.toBeInTheDocument();
  });

  it("sends one request when the confirm button is pressed twice", async () => {
    let release: (value: { data: null; error: null }) => void = () => undefined;
    mocks.rpc.mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Verify license" }));
    const confirm = await screen.findByRole("button", { name: "I checked the registry. Record it" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeDisabled());
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    release({ data: null, error: null });
    await screen.findByRole("status");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("offers no button the server would refuse: already verified, not licensed, or no usable NPN", () => {
    mount({ verified: true });
    mount({ licenseStatus: "unlicensed" });
    mount({ npn: null });
    mount({ npn: "NPN-12" });
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Add the NPN/)).not.toBeInTheDocument();
  });

  it("tells an admin why a licensed record cannot be verified yet when asked to", () => {
    mount({ npn: null, showNpnHint: true });
    expect(screen.getByText("Add the NPN to verify this license.")).toBeInTheDocument();
    mount({ npn: "NPN-12", showNpnHint: true });
    expect(screen.getByText("The NPN must be 1 to 10 digits before this license can be verified.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
  });
});
