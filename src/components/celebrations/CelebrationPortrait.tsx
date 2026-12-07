import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { getAvatarUrl } from "@/components/ui/AgentAvatar";
import { resolveAgentNames } from "@/shared/api/agentDisplayNames";

export function CelebrationPortrait({ id, name, photo }: { id: string; name: string; photo?: string | null }) {
  const [resolved, setResolved] = useState<string | null>(null);
  const [failed, setFailed] = useState("");
  useEffect(() => {
    let active = true;
    let localUrl = "";
    setResolved(null);
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) return;
    async function load() {
      if (photo && getAvatarUrl(photo) !== failed) return;
      if (photo === undefined) {
        const { data } = await supabase.from("agents").select("id,user_id,display_name").eq("id", id).maybeSingle();
        if (active && data) {
          const identities = await resolveAgentNames([data]);
          const url = getAvatarUrl(identities.get(id)?.avatarUrl);
          if (url && url !== failed) { if (active) setResolved(url); return; }
        }
      }
      if (!active) return;
      const { data } = await supabase.storage.from("galaxy-award-posters").download("portraits/" + id + ".png");
      if (active && data?.type === "image/png" && data.size) {
        localUrl = URL.createObjectURL(data);
        setResolved(localUrl);
      }
    }
    void load().catch(() => { if (active) setResolved(null); });
    return () => { active = false; if (localUrl) URL.revokeObjectURL(localUrl); };
  }, [id, photo, failed]);
  const direct = getAvatarUrl(photo);
  const url = direct && direct !== failed ? direct : resolved;
  const initials = name.trim().split(/\s+/).map(word => word[0]).filter(Boolean);
  return url && url !== failed ? <img className="celebration-person-photo" src={url} alt={name} onError={() => setFailed(url)} />
    : <span className="celebration-person-initials" aria-label={name}>{initials[0]}{initials.length > 1 ? initials.at(-1) : ""}</span>;
}
