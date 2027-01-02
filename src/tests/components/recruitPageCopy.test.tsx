import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import CareersIndex from "@/pages/CareersIndex";
import StateCareerLanding from "@/pages/StateCareerLanding";
import UnlicensedOverview from "@/pages/UnlicensedOverview";

// Reads what a recruit sees, not the source, so code comments and <title> separators are left alone.
// "Day one": of 94 agents with a contracting request, 1 posted a first deal within a day (2027-01-01).
const pages = [
  ["/careers", "/careers", <CareersIndex />],
  ["/careers/florida", "/careers/:state", <StateCareerLanding />],
  ["/unlicensed-overview", "/unlicensed-overview", <UnlicensedOverview />],
] as const;

describe("recruiting page copy", () => {
  it.each(pages)("%s has no dash filler and no day-one promise", (url, path, element) => {
    const { container } = render(
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path={path} element={element} />
        </Routes>
      </MemoryRouter>,
    );
    const text = container.textContent ?? "";
    expect(container.querySelector("h1")?.textContent).toBeTruthy();
    expect(text.match(/.{0,40}—.{0,40}/g)).toBeNull();
    expect(text).not.toMatch(/business (on )?day one/i);
  });
});
