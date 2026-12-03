// TEMPORARY. Pull request #197 only, removed before the final commit.
// Proves on GitHub itself that the required "verify" check turns red (and is
// not skipped) when one of the parallel jobs it depends on fails.
import { describe, expect, it } from "vitest";

describe("ci gate red proof (temporary)", () => {
  it("fails on purpose so the verify job can be seen to fail", () => {
    expect("verify").toBe("red");
  });
});
