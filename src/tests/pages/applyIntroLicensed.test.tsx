import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { ApplyIntro } from "@/pages/apply/ApplyIntro";
import Vsl from "@/pages/Vsl";

const vsl = (query: string) =>
  render(<MemoryRouter initialEntries={[`/vsl${query}`]}><Vsl /></MemoryRouter>);

describe("licensed path into the application", () => {
  it("never tells a licensed visitor to apply without a license", () => {
    render(<ApplyIntro hasRecruiterLink={false} recruiterName={null} licensed />);
    expect(screen.getByRole("heading", { name: "Join Galaxy Financial as a licensed agent" })).toBeInTheDocument();
    expect(screen.queryByText(/No license yet/)).not.toBeInTheDocument();
    expect(screen.getByText(/paid on commission only/)).toHaveTextContent("book your call on the next screen");
  });

  it("keeps the no-license line for everyone else", () => {
    render(<ApplyIntro hasRecruiterLink={false} recruiterName={null} />);
    expect(screen.getByText(/No license yet\? Apply anyway/)).toBeInTheDocument();
  });

  it("says the licensed button opens an application", () => {
    vsl("?track=licensed-producer");
    expect(screen.getByText(/Opens a short application/)).toBeInTheDocument();
  });

  it("leaves the licensing path's note alone", () => {
    vsl("?track=licensing-roadmap");
    expect(screen.queryByText(/Opens a short application/)).not.toBeInTheDocument();
    expect(screen.getByText("Apply whenever you’re ready.")).toBeInTheDocument();
  });
});
