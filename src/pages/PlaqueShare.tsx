import { withPlaquePhoto } from "@/lib/plaquePhoto";
import { PlaqueArt } from "@/components/awards/PlaqueArt";
import { useEffect, useState } from "react";
import { useParams, useLocation, Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import {
  Download,
  Share2,
  Copy,
  Instagram,
  Twitter,
  Facebook,
  ExternalLink,
  AlertCircle,
} from "lucide-react";
import { toast } from "sonner";
import { presentPlaqueDate, presentPlaqueMetric } from "@/components/awards/plaqueAwardPresentation";
import { publicShareUrl } from "@/lib/recruitLinks";

interface PlaqueData {
  id: string;
  agent_id: string;
  milestone_type: string;
  milestone_date: string | null;
  amount: number | null;
  image_png_url: string | null;
  image_svg_url: string | null;
  share_slug: string | null;
  color_hex: string | null;
  badge_label: string | null;
  agent_name?: string;
  agent_instagram?: string | null;
}

export function buildPlaqueShareCaption(plaque: Pick<PlaqueData, "agent_name" | "badge_label" | "milestone_type" | "milestone_date" | "amount">) {
  const metric = presentPlaqueMetric(plaque);
  const milestoneDate = presentPlaqueDate({ ...plaque, milestone_date: plaque.milestone_date ?? "" });
  return [
    `${plaque.agent_name || "Team Member"} · ${plaque.badge_label || plaque.milestone_type.replace(/_/g, " ")}`,
    `${metric.label}: ${metric.value ?? metric.missingText}`,
    `${milestoneDate.label}: ${milestoneDate.value}`,
    "Galaxy Financial",
  ].join("\n");
}

/**
 * Public plaque page: /plaque/:slug
 * Unauthenticated — anyone with the link can view.
 */
export default function PlaqueShare() {
  const { slug } = useParams<{ slug: string }>();
  const location = useLocation();
  const shareUrl = publicShareUrl(`${location.pathname}${location.search}${location.hash}`);
  const [plaque, setPlaque] = useState<PlaqueData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!slug) return;
    (async () => {
      try {
        const { data, error: qErr } = await supabase
          .from("plaque_awards" as any)
          .select("*")
          .eq("share_slug", slug)
          .maybeSingle();
        if (qErr) throw qErr;
        if (!data) {
          setError("Plaque not found. It may have been deleted or the link is incorrect.");
          setLoading(false);
          return;
        }

        const { data: agent } = await supabase
          .from("agents")
          .select("profile_id")
          .eq("id", (data as any).agent_id)
          .single();
        let agentName = "Team Member";
        let instagram: string | null = null;
        if (agent?.profile_id) {
          const { data: profile } = await supabase
            // MP-325: display-only directory (grant unchanged: authenticated, not anon).
            .from("v_profile_directory")
            .select("full_name, instagram_handle")
            .eq("id", agent.profile_id)
            .single();
          agentName = (profile as any)?.full_name || agentName;
          instagram = (profile as any)?.instagram_handle || null;
        }

        setPlaque({ ...(data as any), agent_name: agentName, agent_instagram: instagram });
      } catch (e: any) {
        setError(e.message || "Failed to load plaque");
      } finally {
        setLoading(false);
      }
    })();
  }, [slug]);

  const copyLink = () => {
    navigator.clipboard.writeText(shareUrl);
    toast.success("Link copied — paste anywhere to share");
  };

  const downloadPng = async () => {
    const src = await withPlaquePhoto(plaque?.image_png_url || plaque?.image_svg_url);
    if (!src) {
      toast.error("Image not ready yet");
      return;
    }
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      // data URIs preserve their mime; use the right extension so downloads open cleanly
      const ext = blob.type.includes("svg") ? "svg" : "png";
      a.download = `galaxy-${plaque.milestone_type || "plaque"}-${plaque.agent_name?.toLowerCase().replace(/\s+/g, "-")}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Downloaded");
    } catch (e: any) {
      toast.error("Download failed: " + e.message);
    }
  };

  const shareNative = async () => {
    const src = await withPlaquePhoto(plaque?.image_png_url || plaque?.image_svg_url);
    if (!src) return;
    try {
      if (navigator.share && (navigator as any).canShare) {
        const res = await fetch(src);
        const blob = await res.blob();
        const ext = blob.type.includes("svg") ? "svg" : "png";
        const file = new File([blob], `plaque.${ext}`, { type: blob.type || "image/png" });
        if ((navigator as any).canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: plaque.badge_label || "Galaxy Plaque",
            text: buildPlaqueShareCaption(plaque),
          });
          return;
        }
      }
      copyLink();
    } catch {
      copyLink();
    }
  };

  const shareTwitter = () => {
    if (!plaque) return;
    const text = encodeURIComponent(buildPlaqueShareCaption(plaque));
    window.open(
      `https://twitter.com/intent/tweet?text=${text}&url=${encodeURIComponent(shareUrl)}`,
      "_blank",
      "noopener,noreferrer",
    );
  };

  const shareFacebook = () => {
    window.open(
      `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`,
      "_blank",
      "noopener,noreferrer",
    );
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0a0a0a] flex items-center justify-center">
        <div className="animate-pulse w-full max-w-2xl px-4">
          <div className="aspect-[4/5] rounded-md bg-[#111]" />
        </div>
      </div>
    );
  }

  if (error || !plaque) {
    return (
      <div className="min-h-screen bg-[#0a0a0a] flex items-center justify-center p-4">
        <div className="max-w-md text-center space-y-4">
          <AlertCircle className="h-12 w-12 text-amber-500 mx-auto" />
          <h1 className="text-2xl font-bold text-foreground">Plaque not found</h1>
          <p className="text-muted-foreground">{error || "Something went wrong — refresh to try again"}</p>
          <Button asChild variant="outline">
            <Link to="/">Go to Galaxy</Link>
          </Button>
        </div>
      </div>
    );
  }

  const metric = presentPlaqueMetric(plaque);
  const milestoneDate = presentPlaqueDate({ ...plaque, milestone_date: plaque.milestone_date ?? "" });

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white">
      <div className="max-w-3xl mx-auto px-4 py-12 space-y-8">
        <div className="text-center space-y-2">
          <p
            className="text-xs uppercase tracking-[0.3em]"
            style={{ color: plaque.color_hex || "hsl(var(--primary))" }}
          >
            {plaque.badge_label || "Achievement"}
          </p>
          <h1 className="text-3xl font-bold" style={{ fontFamily: "Georgia, serif" }}>
            {plaque.agent_name}
          </h1>
          {plaque.agent_instagram && (
            <p className="text-sm text-muted-foreground">@{plaque.agent_instagram}</p>
          )}
          <p className="text-sm text-muted-foreground">{metric.label}</p>
          <p className="text-3xl font-bold tabular-nums">{metric.value ?? metric.missingText}</p>
          <p className="text-sm text-muted-foreground">{milestoneDate.label}: {milestoneDate.value}</p>
        </div>

        <div className="rounded-md overflow-hidden border border-white/10 bg-[#111]">
          {(plaque.image_png_url || plaque.image_svg_url) ? (
            <figure>
              <PlaqueArt
                src={plaque.image_png_url || plaque.image_svg_url}
                alt={`${plaque.badge_label} plaque for ${plaque.agent_name}`}
                className="w-full h-auto block"
              />
              <figcaption className="p-3 text-xs text-muted-foreground">Original artwork</figcaption>
            </figure>
          ) : (
            <div className="aspect-[4/5] flex items-center justify-center text-muted-foreground text-sm">
              Image is still rendering. Refresh in a moment.
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Button onClick={downloadPng} className="col-span-2 md:col-span-1">
            <Download className="h-4 w-4 mr-2" /> Download
          </Button>
          <Button onClick={shareNative} variant="outline">
            <Share2 className="h-4 w-4 mr-2" /> Share
          </Button>
          <Button onClick={copyLink} variant="outline">
            <Copy className="h-4 w-4 mr-2" /> Copy Link
          </Button>
          <Button onClick={shareTwitter} variant="outline">
            <Twitter className="h-4 w-4 mr-2" /> X
          </Button>
          <Button onClick={shareFacebook} variant="outline">
            <Facebook className="h-4 w-4 mr-2" /> Facebook
          </Button>
        </div>

        <div className="rounded-md border border-pink-500/20 bg-rose-500/5 p-4 flex items-start gap-3">
          <Instagram className="h-5 w-5 text-foreground shrink-0 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium mb-1">Post to Instagram</p>
            <p className="text-xs text-muted-foreground mb-2">
              1. Tap <strong>Download</strong> above · 2. Open Instagram · 3. Tap the + icon · 4. Pick the plaque image from your camera roll · 5. Post as a story or feed post
            </p>
            <p className="text-xs text-muted-foreground">
              Download the original artwork and choose its crop in Instagram.
            </p>
          </div>
        </div>

        <div className="text-center pt-8 border-t border-border">
          <Link
            to="/"
            className="text-xs text-muted-foreground hover:text-white transition inline-flex items-center gap-1"
          >
            Galaxy Financial Group <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      </div>
    </div>
  );
}
