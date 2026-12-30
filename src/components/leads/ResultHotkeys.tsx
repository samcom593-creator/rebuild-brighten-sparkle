// Work mode on a computer: keys 1-9 tap the result buttons in order, so an agent logs a call without reaching for
// the mouse (Sam, 2026-12-29: "making the full call now thing efficient"). Typing in a box never triggers one.
import { useEffect, useRef } from "react";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/** Calls onPick(index) for key "1" .. key `count` (at most 9). Renders nothing. */
export function ResultHotkeys({ count, disabled = false, onPick }: { count: number; disabled?: boolean; onPick: (index: number) => void }) {
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTypingTarget(e.target)) return;
      if (!/^[1-9]$/.test(e.key)) return;
      const index = Number(e.key) - 1;
      if (index >= Math.min(count, 9)) return;
      e.preventDefault();
      pick.current(index);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [count, disabled]);
  return null;
}
