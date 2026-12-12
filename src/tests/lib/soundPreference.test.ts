import { afterEach, describe, expect, it, vi } from "vitest";

import { isSoundEnabled, setSoundEnabled, subscribeSoundPreference } from "@/lib/soundPreference";

describe("sound preference", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("is on until somebody turns it off", () => {
    expect(isSoundEnabled()).toBe(true);
    localStorage.setItem("apex_sound_enabled", "false");
    expect(isSoundEnabled()).toBe(false);
  });

  it("persists a change and tells subscribers once, until they unsubscribe", () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeSoundPreference(onChange);
    setSoundEnabled(false);
    expect(localStorage.getItem("apex_sound_enabled")).toBe("false");
    expect(isSoundEnabled()).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
    setSoundEnabled(true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(isSoundEnabled()).toBe(true);
  });

  it("keeps the off choice when storage is unavailable", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    setSoundEnabled(false);
    expect(isSoundEnabled()).toBe(false);
    setSoundEnabled(true);
    expect(isSoundEnabled()).toBe(true);
    get.mockRestore();
    set.mockRestore();
  });

  it("a change made in another tab reaches this one", () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeSoundPreference(onChange);
    window.dispatchEvent(new StorageEvent("storage", { key: "apex_sound_enabled", newValue: "false" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "apex:theme:v2", newValue: "light" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("honors mute when storage is readable but refuses writes", () => {
    localStorage.setItem("apex_sound_enabled", "true");
    // Node 20/22 run jsdom's Storage (setItem on the prototype); Node 26 runs setup.ts's stand-in, whose setItem is
    // its own property, so a prototype spy never fired there and the "refused" write went through.
    const owner = (Object.prototype.hasOwnProperty.call(localStorage, "setItem") ? localStorage : Storage.prototype) as Storage;
    const set = vi.spyOn(owner, "setItem").mockImplementation(() => { throw new Error("quota exceeded"); });
    const onChange = vi.fn(() => isSoundEnabled());
    const unsubscribe = subscribeSoundPreference(onChange);
    setSoundEnabled(false);
    expect(localStorage.getItem("apex_sound_enabled")).toBe("true");
    expect(isSoundEnabled()).toBe(false);
    expect(onChange).toHaveLastReturnedWith(false);
    unsubscribe();
    set.mockRestore();
    setSoundEnabled(true);
  });
});
