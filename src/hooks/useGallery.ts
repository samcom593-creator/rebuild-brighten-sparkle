import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { DbClient } from "@/lib/contentProjects";
import { loadGallery, plansByClip, type GalleryRead } from "@/lib/gallery";

/** Sam's gallery index and the plans that use it. The database returns rows to Sam's own login only. */
export function useGallery() {
  const [read, setRead] = useState<GalleryRead | null>(null);
  const reload = useCallback(async () => { setRead(await loadGallery(supabase as unknown as DbClient)); }, []);
  useEffect(() => {
    let live = true;
    void loadGallery(supabase as unknown as DbClient).then((r) => { if (live) setRead(r); });
    return () => { live = false; };
  }, []);
  const used = useMemo(() => plansByClip(read?.files ?? [], read?.plans ?? []), [read]);
  const byHash = useMemo(() => new Map((read?.files ?? []).map((f) => [f.sha256, f])), [read]);
  return { read, used, byHash, reload };
}
