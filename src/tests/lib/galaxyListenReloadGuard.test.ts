import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: vi.fn(), functions: { invoke: vi.fn() } } }));

import { deploymentRefreshBlocked } from "@/lib/deploymentRefresh";
import { useGalaxyListen } from "@/lib/galaxyListen";

// Finding 11: a site update must never reload the page while the supervisor is joining or on a call.
describe("the supervisor's listen phone blocks deploy reloads", () => {
  afterEach(() => { useGalaxyListen.setState({ status: "off" }); });

  it.each(["starting", "ringing", "on"] as const)("blocks a reload while the listen phone is %s", (status) => {
    useGalaxyListen.setState({ status });
    expect(deploymentRefreshBlocked()).toBe(true);
  });

  it("lets a reload through once the listen phone is off", () => {
    useGalaxyListen.setState({ status: "off" });
    expect(deploymentRefreshBlocked()).toBe(false);
  });
});
