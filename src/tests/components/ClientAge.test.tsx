import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ClientAge } from "@/components/ClientAge";

it("uses a calendar birthday over an old file age, without a timezone shift", () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2026, 11, 21, 12));
    const { rerender } = render(<ClientAge dob="12/22/1960" age={61} />);
    expect(screen.getByText("65")).toBeVisible();
    expect(screen.getByText("Dec 22, 1960")).toBeVisible();
    rerender(<ClientAge dob="1960-12-21" />);
    expect(screen.getByText("66")).toBeVisible();
  } finally { vi.useRealTimers(); }
});
it("does not invent a date from a supplied age", () => {
  render(<ClientAge dob="1963-02-31" age={63} />);
  expect(screen.getByText("63")).toBeVisible();
  expect(screen.getByText("Not on file")).toBeVisible();
});
