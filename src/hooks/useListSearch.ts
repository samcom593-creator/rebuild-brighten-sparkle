import { useEffect, useState } from "react";

export function useListSearch(search: string) {
  const trimmed = search.trim();
  const [value, setValue] = useState(trimmed);
  useEffect(() => {
    const timer = window.setTimeout(() => setValue(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [trimmed]);
  return value;
}
