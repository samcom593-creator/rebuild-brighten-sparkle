import { useState } from "react";
import { Download, ImageDown } from "lucide-react";
import { Button } from "@/components/ui/button";

export function SaveAwardMedia({ blob, url, filename }: { blob: Blob; url: string; filename: string }) {
  const [hint, setHint] = useState("");
  const video = blob.type === "video/mp4";
  const file = new File([blob], filename, { type: blob.type });
  const shareable = Boolean(navigator.share && navigator.canShare?.({ files: [file] }));
  async function save() {
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setHint("Use the download link below to save your copy.");
    }
  }
  return <div className="daily-awards__actions">
    {shareable && <Button size="sm" onClick={() => void save()}><ImageDown /> Save to Photos</Button>}
    <Button asChild size="sm" variant="outline"><a href={url} download={filename}><Download /> Download {video ? "MP4" : "PNG"}</a></Button>
    {shareable && <small>On iPhone, choose {video ? "Save Video" : "Save Image"}.</small>}
    {hint && <small role="status">{hint}</small>}
  </div>;
}
