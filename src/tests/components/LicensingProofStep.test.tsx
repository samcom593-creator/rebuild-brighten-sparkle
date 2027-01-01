import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const invoke = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    functions: { invoke: (...args: unknown[]) => invoke(...args) },
  },
}));

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track: (...args: unknown[]) => track(...args) }));

import { LicensingProofStep } from "@/components/landing/LicensingProofStep";

const APP = "11111111-2222-4333-8444-555555555555";

beforeEach(() => {
  rpc.mockReset();
  invoke.mockReset();
  track.mockReset();
  rpc.mockResolvedValue({ data: { submitted: false }, error: null });
});

function bookingLink() {
  return screen.queryByRole("link", { name: /Book your licensing call/i });
}

describe("LicensingProofStep", () => {
  it("renders one ordered three-step list and always shows the ask-first human path", async () => {
    render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toMatch(/Watch the licensing video/);
    expect(items[1].textContent).toMatch(/Get the pre-licensing course/);
    expect(items[2].textContent).toMatch(/Upload your receipt/);
    expect(screen.getByTestId("ask-us-first").textContent).toMatch(/Not ready to buy\? Ask us first/);
  });

  it("routes questions to written support on the application page", async () => {
    render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: "Get written licensing help" }).getAttribute("href"))
      .toBe(`/status/${APP}#ask`);
    expect(bookingLink()).toBeNull();
  });

  it("opens the video in a new tab so the upload stays on screen", async () => {
    render(<LicensingProofStep applicationId={APP} videoHref="/get-licensed#licensing-video" />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    const video = screen.getByRole("link", { name: /Watch the licensing video/i });
    expect(video.getAttribute("target")).toBe("_blank");
  });

  it("records which step was tapped and never the link, which can hold a sign-in token", async () => {
    render(<LicensingProofStep applicationId={APP} videoHref="https://x.test/verify?token=secret" />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("link", { name: /Watch the licensing video/i }));
    fireEvent.click(screen.getByRole("link", { name: /Get the course/i }));
    expect(track.mock.calls).toEqual([
      ["licensing_step_click", { step: "video" }],
      ["licensing_step_click", { step: "course" }],
    ]);
  });

  it("does not offer booking before a receipt", async () => {
    render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(bookingLink()).toBeNull();
    expect(screen.getByRole("button", { name: "I passed" })).toBeTruthy();
  });

  it("accepts PDF receipts, not only images", async () => {
    const { container } = render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toContain("application/pdf");
    expect(input.accept).toContain("image/heic");
  });

  it("uploads a PDF and offers the self-report without opening booking", async () => {
    invoke.mockResolvedValue({ data: { ok: true }, error: null });
    const { container } = render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect((container.querySelector('input[type="file"]') as HTMLInputElement).disabled).toBe(false));
    const file = new File(["%PDF-1.4"], "receipt.pdf", { type: "application/pdf" });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText(/Receipt received/)).toBeTruthy());
    expect(bookingLink()).toBeNull();
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: { content_type: string; application_id: string } }];
    expect(fn).toBe("submit-licensing-proof");
    expect(opts.body.content_type).toBe("application/pdf");
  });

  it("an upload error still shows a human path and does not unlock the call", async () => {
    invoke.mockResolvedValue({ data: { error: { message: "Upload failed: storage down" } }, error: null });
    const { container } = render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect((container.querySelector('input[type="file"]') as HTMLInputElement).disabled).toBe(false));
    const file = new File(["x"], "shot.png", { type: "image/png" });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/storage down/));
    expect(bookingLink()).toBeNull();
    expect(screen.getByTestId("ask-us-first")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Get written licensing help" })).toBeTruthy();
  });

  it("a returning applicant can update milestones", async () => {
    rpc.mockResolvedValue({ data: { submitted: true }, error: null });
    render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect(screen.getByTestId("licensing-self-report")).toBeTruthy());
    expect(bookingLink()).toBeNull();
  });

  it("without an application id the licensing guide is available", () => {
    render(<LicensingProofStep applicationId={null} />);
    expect(bookingLink()).toBeNull();
  });

  it("makes no claim about who pays", async () => {
    const { container } = render(<LicensingProofStep applicationId={APP} />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container.textContent).not.toMatch(/we (cover|pay|reimburse)|galaxy pays|on us|buy the course/i);
  });
});
