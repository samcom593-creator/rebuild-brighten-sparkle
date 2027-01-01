import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeEdge } = vi.hoisted(() => ({ invokeEdge: vi.fn() }));
vi.mock("@/lib/edgeInvoke", () => ({ invokeEdge }));
vi.mock("@/components/ui/dropdown-menu", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Box, DropdownMenuTrigger: Box, DropdownMenuContent: Box, DropdownMenuLabel: Box, DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({ children, onClick }: { children?: React.ReactNode; onClick?: React.MouseEventHandler }) => <button onClick={onClick}>{children}</button>,
  };
});
// The real modal passes undefined for both when the sender makes no edits.
vi.mock("@/components/dashboard/EmailPreviewModal", () => ({
  EmailPreviewModal: ({ open, onSend, subject, htmlContent }: { open: boolean; onSend: (s?: string, b?: string) => void; subject: string; htmlContent: string }) =>
    open ? <div><p data-testid="subject">{subject}</p><p data-testid="body">{htmlContent}</p><button onClick={() => onSend()}>send unedited</button><button onClick={() => onSend("My subject", "My body")}>send edited</button></div> : null,
}));

import { QuickEmailMenu } from "@/components/dashboard/QuickEmailMenu";

const open = () => {
  render(<QuickEmailMenu applicationId="app-1" agentId={null} licenseStatus="unlicensed" recipientEmail="a@example.com" recipientName="Ana Lee" />);
  fireEvent.click(screen.getByText("Cold Outreach (Unlicensed)"));
};

describe("QuickEmailMenu", () => {
  beforeEach(() => invokeEdge.mockReset().mockResolvedValue({}));

  it("sends exactly the previewed email when nothing was edited", async () => {
    open();
    const subject = screen.getByTestId("subject").textContent;
    const body = screen.getByTestId("body").textContent;
    expect(body).toContain("/booking/licensing-questions");
    fireEvent.click(screen.getByText("send unedited"));
    await waitFor(() => expect(invokeEdge).toHaveBeenCalledTimes(1));
    expect(invokeEdge.mock.calls[0][1]).toMatchObject({ customSubject: subject, customBody: body });
  });

  it("sends the sender's edits when there are some", async () => {
    open();
    fireEvent.click(screen.getByText("send edited"));
    await waitFor(() => expect(invokeEdge).toHaveBeenCalledTimes(1));
    expect(invokeEdge.mock.calls[0][1]).toMatchObject({ customSubject: "My subject", customBody: "My body" });
  });
});
