import { expect, it } from "vitest";
import { readLoginReturn } from "@/lib/loginReturn";

it("reopens the expanded first-shift guide after login", () => {
  const pathname = "/dashboard/training/sales-course";
  expect(readLoginReturn({ pathname, search: "?welcome=1", hash: "#field-guide" })?.href)
    .toBe(pathname + "?welcome=1#field-guide");
  expect(readLoginReturn({ pathname: "//elsewhere.test", hash: "#field-guide" })).toBeNull();
});
