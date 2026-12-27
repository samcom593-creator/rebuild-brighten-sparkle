import { beforeEach, describe, expect, it } from "vitest";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";

const engine = () => useDialerEngine.getState();

describe("dialer line held above every page", () => {
  beforeEach(() => useDialerEngine.setState({ run: null, slot: null, engineShown: false, movedAway: false, headsetAsk: 0 }));

  it("starts a line with a new round each time, so every start signs in on a fresh frame", () => {
    engine().start("u1", "GXPOOL");
    const first = engine().run;
    engine().restart();
    expect(engine().run).toBeNull();
    engine().start("u1", "GXPOOL");
    expect(engine().run?.round).toBeGreaterThan(first?.round ?? 0);
    expect(engine().run).toMatchObject({ userId: "u1", campaign: "GXPOOL" });
  });

  it("keeps the line when the dialer page closes: only the stage goes", () => {
    engine().start("u1", "GXPOOL");
    const stage = document.createElement("div");
    engine().setSlot(stage);
    engine().showEngine(true);
    engine().setSlot(null);
    expect(engine().run).not.toBeNull();
    expect(engine().slot).toBeNull();
    expect(engine().engineShown).toBe(false);
  });

  it("lets the phone go when another tab takes it, and says so", () => {
    engine().start("u1", "GXPOOL");
    engine().handOver();
    expect(engine().run).toBeNull();
    expect(engine().movedAway).toBe(true);
    engine().start("u1", "GXPOOL");
    expect(engine().movedAway).toBe(false);
  });

  it("counts Headset presses so the dialer page opens its headset panel", () => {
    engine().askHeadset();
    engine().askHeadset();
    expect(engine().headsetAsk).toBe(2);
  });

  it("sends a line back to Start with a note saying why, cleared by the next Start or restart (finding 12)", () => {
    engine().start("u1", "GXPOOL");
    engine().bounce("Could not verify your line. Press Start dialing to try again.");
    expect(engine().run).toBeNull();
    expect(engine().startNote).toBe("Could not verify your line. Press Start dialing to try again.");
    engine().start("u1", "GXPOOL");
    expect(engine().startNote).toBeNull();
    engine().bounce("Your line assignment changed. Select a current lead type and press Start dialing again.");
    engine().restart();
    expect(engine().startNote).toBeNull();
  });
});
