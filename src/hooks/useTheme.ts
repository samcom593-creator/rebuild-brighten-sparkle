import { useEffect, useState } from "react";

/**
 * useTheme — 2026-06-10 reverted: dark default again.
 *
 * History:
 *   - 2026-05-17: locked to dark (light tokens were broken).
 *   - 2026-06-10 morning: re-enabled light as default per Sam's preference.
 *   - 2026-06-10 evening: Sam gave up on light. "Honestly give up on the
 *     white. It's just too [much]." Flipped default back to dark.
 *     Toggle still works for anyone who wants light, but ships dark.
 *   - 2026-12-08: light retired. Sam wanted every signed-in page in the money board's black, gold and green
 *     ("remove the boring grey... make everything else match"), and the light tokens were the grey look. The
 *     toggles are gone; a stored "light" from before is read as dark and overwritten.
 */
type Theme = "light" | "dark";

const STORAGE_KEY = "apex:theme:v2";

function readStored(): Theme {
  return "dark";
}

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(() => readStored());

  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch { // empty-catch-allow:localstorage-incognito
      /* private mode etc */
    }
  }, [theme]);

  // Kept for callers' signatures; every request lands on dark.
  const setTheme = (_next: Theme | "system") => {
    setThemeState("dark");
  };

  return { theme, setTheme };
}
