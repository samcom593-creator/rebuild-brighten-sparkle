import { describe, expect, it, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { markRouteVisited, routeKey, useVisitedRoutes } from "@/lib/visitedRoutes";

describe("visited routes (red bubble on tabs not opened yet)", () => {
  beforeEach(() => localStorage.clear());

  it("reads a tab's href as its page path", () => {
    expect(routeKey("/dashboard/help?tab=desk&topic=bug")).toBe("/dashboard/help");
    expect(routeKey("/dashboard/recruiting/")).toBe("/dashboard/recruiting");
    expect(routeKey("/")).toBe("/");
  });

  it("remembers an opened page and re-renders the sidebar", () => {
    const { result } = renderHook(() => useVisitedRoutes());
    expect(result.current.has("/dashboard/finances")).toBe(false);
    act(() => markRouteVisited("/dashboard/finances?tab=paid"));
    expect(result.current.has("/dashboard/finances")).toBe(true);
    expect(JSON.parse(localStorage.getItem("galaxy:visited-routes:v1") ?? "[]")).toContain("/dashboard/finances");
  });
});
