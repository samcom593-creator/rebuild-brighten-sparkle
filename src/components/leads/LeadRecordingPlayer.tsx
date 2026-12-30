import { PrivateAudioPlayer } from "@/components/calls/PrivateAudioPlayer";
import { supabase } from "@/integrations/supabase/client";

export function LeadRecordingPlayer({ recordingId, playOnLoad = false }: { recordingId: string; playOnLoad?: boolean }) {
  return <PrivateAudioPlayer sourceKey={`lead:${recordingId}`} playOnLoad={playOnLoad} resolveSource={async signal => {
    const { data, error } = await supabase.functions.invoke("lead-recording-url", { body: { recordingId }, signal });
    if (error || !data || typeof data.signedUrl !== "string" || typeof data.expiresInSeconds !== "number") {
      throw new Error("Recording access could not be verified.");
    }
    return { signedUrl: data.signedUrl, expiresInSeconds: data.expiresInSeconds };
  }} />;
}
