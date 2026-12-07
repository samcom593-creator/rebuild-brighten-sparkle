import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import ResourcesLicensing from "@/pages/ResourcesLicensing";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";

it("keeps public licensing resources on Galaxy and opens each course separately", () => {
  render(<MemoryRouter><ResourcesLicensing /></MemoryRouter>);

  for (const link of screen.getAllByRole("link")) {
    expect(link.getAttribute("href")).toMatch(/^\/(?!\/)/);
  }
  const courses = screen.getAllByRole("link", { name: "Start Course" });
  expect(courses).toHaveLength(3);
  const destinations = courses.map(link => link.getAttribute("href"));
  expect(new Set(destinations).size).toBe(courses.length);
  expect(destinations.every(href => href?.startsWith(TRAINING_ROUTES.home + "/course/"))).toBe(true);
  expect(screen.getByRole("link", { name: /Galaxy Agent Playbook/ })).toHaveAttribute(
    "href", TRAINING_ROUTES.home + "?tab=library&q=Agent%20Playbook",
  );
  expect(screen.getByRole("link", { name: /ReadyMode setup/ })).toHaveAttribute(
    "href", TRAINING_ROUTES.fieldCourse + "#field-guide",
  );
});
