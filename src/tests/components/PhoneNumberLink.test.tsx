import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PhoneNumberLink } from "@/components/shared/PhoneNumberLink";

describe("visible phone links", () => {
  it("shows a normalized US number and opens the desktop dialer without selecting its enclosing row", () => {
    const row = vi.fn();
    const click = vi.fn((event) => event.preventDefault());
    render(<div onClick={row}><PhoneNumberLink phone="6025550101" name="Alex" onClick={click} /></div>);
    const link = screen.getByRole("link", { name: "Call Alex at (602) 555-0101" });
    expect(link).toHaveTextContent("(602) 555-0101");
    expect(decodeURIComponent(decodeURIComponent(link.getAttribute("href")!))).toContain("voice.google.com/calls?a=nc,+16025550101");
    fireEvent.click(link);
    expect(click).toHaveBeenCalledOnce();
    expect(row).not.toHaveBeenCalled();
  });
  it("keeps blocked, invalid and absent numbers readable without providing a call target", () => {
    render(<><PhoneNumberLink phone="+16025550101" disabled /><PhoneNumberLink phone="123" /><PhoneNumberLink phone={null} /></>);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("(602) 555-0101")).toBeInTheDocument();
    expect(screen.getByText("123")).toBeInTheDocument();
    expect(screen.getByText("No phone on file")).toBeInTheDocument();
  });
});
