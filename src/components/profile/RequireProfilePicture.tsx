import { useEffect, useState } from "react";
import { Camera, Loader2, User } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";

export function RequireProfilePicture() {
  const { user, isVaManager, isVa } = useAuth();
  const [offerFor, setOfferFor] = useState<string | null>(null);
  const [needsPicture, setNeedsPicture] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  // Keep the optional upload on the profile page and honor each user's snooze.
  useEffect(() => {
    if (!user?.id || isVaManager || isVa) return;
    let cancelled = false;
    (async () => {
      // .limit(1) not .maybeSingle(): PostgREST returns data=null when a filter
      // matches MORE than one row, and profiles is not unique on user_id. A user
      // with duplicate rows would read as "no avatar" and — under the old hard
      // lock — be shut out of the product permanently, with an avatar on file.
      const { data, error } = await supabase
        .from("profiles")
        .select("avatar_url")
        .eq("user_id", user.id)
        .limit(1);
      if (cancelled || error) return;
      const url = data?.[0]?.avatar_url;
      if (url && url.length >= 10) return;

      // "Later" holds until tomorrow. Sam 2026-12-09: a photo is required for the daily
      // Agent Spotlight, so the site asks again every day until one is on file.
      try {
        const until = Number(localStorage.getItem(`avatar-prompt-snooze:${user.id}`) ?? 0);
        if (Number.isFinite(until) && until > Date.now()) return;
      } catch { /* empty-catch-allow:storage-read-optional — blocked storage must not decide whether the prompt shows */ }
      setOfferFor(user.id);
    })();
    return () => { cancelled = true; };
  }, [user?.id, isVaManager, isVa]);

  // Snooze until tomorrow. Stored per user so a shared machine does not silence the
  // prompt for someone else.
  const dismiss = () => {
    setOfferFor(null);
    setNeedsPicture(false);
    if (!user?.id) return;
    try {
      localStorage.setItem(
        `avatar-prompt-snooze:${user.id}`,
        String(new Date().setHours(24, 0, 0, 0)),
      );
    } catch { /* empty-catch-allow:storage-write-optional — dismissal already applied in state; only persistence is lost */ }
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user?.id) return;

    if (file.size > 8 * 1024 * 1024) {
      toast.error("Image must be under 8MB");
      return;
    }

    setUploading(true);
    const localUrl = URL.createObjectURL(file);
    setPreview(localUrl);

    try {
      const ext = file.name.split(".").pop() ?? "jpg";
      const path = `${user.id}/${Date.now()}.${ext}`;

      const { error: upErr } = await supabase.storage
        .from("avatars")
        .upload(path, file, { upsert: true, cacheControl: "3600" });
      if (upErr) throw upErr;

      const { data: { publicUrl } } = supabase.storage
        .from("avatars")
        .getPublicUrl(path);

      const { error: profErr } = await supabase
        .from("profiles")
        .update({ avatar_url: publicUrl })
        .eq("user_id", user.id);
      if (profErr) throw profErr;

      toast.success("Profile picture set.");
      setOfferFor(null);
      setNeedsPicture(false);
    } catch (err: any) {
      console.error("[avatar upload]", err);
      toast.error(err?.message ?? "Upload failed — try again.");
      setPreview(null);
    } finally {
      setUploading(false);
    }
  };

  if (!user?.id || offerFor !== user.id) return null;

  return (
    <>
      <aside aria-label="Profile photo needed" className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/50 bg-primary/5 px-3 py-2 text-sm sm:mx-6">
        <p className="font-medium">No photo, no spotlight. The daily Agent Spotlight only picks agents with a profile photo.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => setNeedsPicture(true)}>Add your photo</Button>
          <Button type="button" variant="ghost" size="sm" onClick={dismiss}>Later</Button>
        </div>
      </aside>
      <Dialog open={needsPicture} onOpenChange={(next) => { if (!next) dismiss(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Camera className="h-5 w-5 text-primary" />
              Add your profile picture
            </DialogTitle>
            <DialogDescription>
              Your face shows up next to every deal you close on the team boards, and the
              daily Agent Spotlight only picks agents with a photo. One upload and
              you're set.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col items-center gap-4 py-4">
            <div className="w-24 h-24 rounded-full bg-muted flex items-center justify-center overflow-hidden border border-border">
              {preview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview} alt="Preview" className="w-full h-full object-cover" />
              ) : (
                <User className="w-10 h-10 text-muted-foreground" />
              )}
            </div>

            <label className="w-full">
              <Button
                type="button"
                disabled={uploading}
                className="w-full"
                onClick={() => document.getElementById("apex-avatar-upload")?.click()}
              >
                {uploading ? (
                  <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Uploading…</>
                ) : (
                  <><Camera className="h-4 w-4 mr-2" /> Choose photo</>
                )}
              </Button>
              <input
                id="apex-avatar-upload"
                type="file"
                accept="image/*"
                onChange={handleFile}
                className="hidden"
              />
            </label>

            <Button
              type="button"
              variant="ghost"
              disabled={uploading}
              className="w-full text-muted-foreground"
              onClick={dismiss}
            >
              Later
            </Button>

            <p className="text-xs text-muted-foreground text-center">
              JPEG or PNG, up to 8 MB. You can change it later in Settings.
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
