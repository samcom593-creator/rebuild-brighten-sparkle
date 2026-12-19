import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
import { PolicyMentor } from "@/components/leads/PolicyMentor";

it("keeps the first note brief and the price guidance behind a verified comparison", () => {
  render(<PolicyMentor age={40} monthly={50} state="AZ" />);
  expect(screen.getByText(/If temporary, check Ethos Choice/).closest("details")).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText("Mentor note"));
  fireEvent.change(screen.getByLabelText("Quoted $/month"), {target:{value:"60"}});
  expect(screen.queryByText("Supplement.")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.getByText("Supplement.")).toBeInTheDocument();
  expect(screen.getByText("Lower face amount.")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Current $/month"), {target:{value:"70"}});
  expect(screen.queryByRole("status")).toBeNull();
});
it("shows the IUL path only after a lifelong need is identified", () => {
  render(<PolicyMentor age={30} state="NY" />);
  expect(screen.queryByText(/Ethos Choice/)).toBeNull();
  fireEvent.click(screen.getByText("Mentor note"));
  fireEvent.change(screen.getByRole("combobox"),{target:{value:"permanent"}});
  expect(screen.getByText(/illustrated IUL/)).toBeInTheDocument();
});
