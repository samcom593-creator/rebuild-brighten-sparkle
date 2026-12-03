import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { SaveAwardMedia } from "./SaveAwardMedia";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";

export function ProducerHighlight({ path, title, userId, day }: { path: string; title: string; userId: string; day: string }) {
  const [opened, setOpened] = useState(false);
  const [src, setSrc] = useState("");
  const clip = useQuery({
    queryKey: ["award-highlight", userId, path], enabled: opened, staleTime: Infinity, retry: 1,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from("galaxy-award-posters").download(path);
      if (error) throw error;
      if (!data.size || data.type !== "video/mp4") throw new Error("Highlight unavailable");
      return data;
    },
  });
  useEffect(() => {
    if (!clip.data) return;
    const url = URL.createObjectURL(clip.data);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [clip.data]);
  if (!opened) return <Button size="sm" variant="outline" onClick={() => setOpened(true)}>Watch highlight</Button>;
  if (clip.isError) return <Button size="sm" variant="outline" onClick={() => void clip.refetch()}>Retry highlight</Button>;
  if (!src || !clip.data) return <p role="status">Loading highlight…</p>;
  return <div className="daily-awards__highlight">
    <video src={src} controls playsInline aria-label={title + " highlight"} />
    <SaveAwardMedia blob={clip.data} url={src} filename={`Galaxy-${day}-${title.replace(/[^\p{L}\p{N}]+/gu, "-")}.mp4`} />
  </div>;
}
