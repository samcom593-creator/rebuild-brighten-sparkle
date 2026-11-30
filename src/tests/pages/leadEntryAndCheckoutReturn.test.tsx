import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import LeadsLanding from "@/pages/LeadsLanding";
import Storefront from "@/pages/Storefront";

describe("lead access and legacy checkout links", () => {
  it("routes existing agents, lead pack inquiries, and recruits to their own next steps", () => {
    render(<MemoryRouter><LeadsLanding /></MemoryRouter>);
    const page = within(screen.getByRole("main"));
    expect(page.getByRole("link", { name: "Open My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
    expect(page.getByRole("link", { name: "Explore Lead Packs" })).toHaveAttribute("href", "/storefront");
    expect(page.getByRole("link", { name: "Apply Now" })).toHaveAttribute("href", "/apply");
  });

  it("routes old checkout links to current lead access and Venmo instructions", () => {
    render(<MemoryRouter initialEntries={["/storefront?paid=1"]}><Storefront /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Lead packs and dialer access" })).toBeInTheDocument();
    expect(screen.queryByText(/payment received|subscription is active|stripe/i)).toBeNull();
    expect(screen.getByText(/Venmo payment instructions/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Request a lead pack" })).toHaveAttribute("href", "/dashboard/help?tab=desk&topic=lead-packs");
    expect(screen.getByRole("link", { name: "Open My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
  });
});
