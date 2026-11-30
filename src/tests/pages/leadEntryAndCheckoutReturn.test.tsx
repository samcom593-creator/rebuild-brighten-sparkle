import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import LeadsLanding from "@/pages/LeadsLanding";
import Storefront from "@/pages/Storefront";

describe("lead entry and checkout return", () => {
  it("routes existing agents, lead shoppers, and recruits to their own next steps", () => {
    render(<MemoryRouter><LeadsLanding /></MemoryRouter>);
    const page = within(screen.getByRole("main"));
    expect(page.getByRole("link", { name: "Open My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
    expect(page.getByRole("link", { name: "Compare Lead Plans" })).toHaveAttribute("href", "/storefront");
    expect(page.getByRole("link", { name: "Apply Now" })).toHaveAttribute("href", "/apply");
  });

  it("offers receipt and support steps when the checkout return URL has no payment evidence", () => {
    render(<MemoryRouter initialEntries={["/storefront?paid=1"]}><Storefront /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Check your order status" })).toBeInTheDocument();
    expect(screen.queryByText(/payment received|subscription is active/i)).toBeNull();
    expect(screen.getByRole("link", { name: "Get order help" })).toHaveAttribute("href", "/contact");
    expect(screen.getByRole("link", { name: "Open My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
  });
});
