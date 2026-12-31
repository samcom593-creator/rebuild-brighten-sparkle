import { BookOpen, Headphones, MessageCircleQuestion, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import {
  CALL_REVIEW_FILM, CLOSER_ROUTINE_FILM, FIELD_GUIDE, GALAXY_DIALER_FILM, LICENSED_FIRST_TAPS, ONBOARDING_VIDEO,
  PIPELINE_DEALS_FILM, QUOTING_ETHOS_FILM, SCRIPT_MASTERY_FILM, UNLICENSED_FIRST_TAPS,
} from "@/lib/onboardingMedia";

// Sam 2026-12-09: video first. The dialer lessons were held back until the new dialer was in place; since
// 2026-12-30 they teach Galaxy Dialer. Every file here is already hosted; nothing loads until played.
const STORAGE = "https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public";

export interface ResourceVideo {
  title: string;
  description: string;
  durationLabel: string;
  src: string;
  poster?: string;
  captions?: string;
}

export interface ResourceVoice {
  name: string;
  context: string;
  quote: string;
  src: string;
}

export const RESOURCE_VIDEO_SECTIONS: { title: string; blurb: string; videos: ResourceVideo[] }[] = [
  {
    title: "Start here",
    blurb: "New to Galaxy? Watch these first.",
    videos: [
      { title: ONBOARDING_VIDEO.title, description: ONBOARDING_VIDEO.description, durationLabel: ONBOARDING_VIDEO.durationLabel, src: ONBOARDING_VIDEO.src, poster: ONBOARDING_VIDEO.poster, captions: ONBOARDING_VIDEO.captions },
      { ...LICENSED_FIRST_TAPS, description: "Licensed and just hired: the first five things to tap on the site." },
      { ...UNLICENSED_FIRST_TAPS, description: "Not licensed yet: the first five things to tap on the site." },
      { title: "How to get your life insurance license", description: "The steps from sign-up to a license number.", durationLabel: "1:54",
        src: `${STORAGE}/training-videos/licensing/2026-12-03/how-to-get-your-life-insurance-license.mp4`,
        poster: `${STORAGE}/training-videos/licensing/2026-12-03/how-to-get-your-life-insurance-license-poster.jpg` },
    ],
  },
  {
    title: "Dial",
    blurb: "Galaxy Dialer, your first shift and reviewing your calls.",
    videos: [
      { ...GALAXY_DIALER_FILM, description: "Check your microphone, pick a lead type, start dialing and save the right result." },
      { ...FIELD_GUIDE },
      { ...CALL_REVIEW_FILM, description: "Find your recording, hear one thing to fix and try it again." },
    ],
  },
  {
    title: "Sell",
    blurb: "Script, routine, quoting and getting the deal posted.",
    videos: [
      { ...SCRIPT_MASTERY_FILM, description: "The script from the opening line to the close." },
      { ...CLOSER_ROUTINE_FILM, description: "The daily routine top producers run." },
      { ...QUOTING_ETHOS_FILM, description: "From quote to a submitted application." },
      { ...PIPELINE_DEALS_FILM, description: "Add the client and post the deal with the right details." },
    ],
  },
];

export const RESOURCE_VOICES: ResourceVoice[] = [
  { name: "Jontay Taylor", context: "Top producer · team meeting, Nov 30",
    quote: "The more sales calls you listen to, the more you know about sales, the more objections you can overcome, and the sales just start being easier. If you put in the work every single day, go over the repetition, the results will show.",
    src: `${STORAGE}/public/team-voices/2026-11-30/jontay-taylor.mp3` },
  { name: "Edwin Ac-lumor", context: "Top producer · team meeting, Nov 30",
    quote: "You can't dwell on that. If you dwell on it, you won't be as confident on the next presentation, and it's going to show in your tonality. The next client is always a fresh start.",
    src: `${STORAGE}/public/team-voices/2026-11-30/edwin-ac-lumor.mp3` },
];

function VideoCard({ video, featured = false }: { video: ResourceVideo; featured?: boolean }) {
  return (
    <GlassCard className={`overflow-hidden p-0 ${featured ? "border-primary/50 sm:col-span-2" : ""}`} data-testid="resource-video">
      <video className="aspect-video w-full bg-black" controls playsInline preload="none" poster={video.poster} aria-label={video.title}>
        <source src={video.src} type="video/mp4" />
        {video.captions && <track kind="captions" src={video.captions} srcLang="en" label="English" />}
      </video>
      <div className="space-y-1 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className={`font-bold leading-tight ${featured ? "text-lg" : "text-base"}`}>{video.title}</h3>
          <span className="shrink-0 rounded-full border border-primary/40 px-2 py-0.5 text-xs font-semibold tabular-nums">{video.durationLabel}</span>
        </div>
        <p className="text-sm text-muted-foreground">{video.description}</p>
      </div>
    </GlassCard>
  );
}

export function VideoLibraryTab({ onOpenTab }: { onOpenTab: (tab: string) => void }) {
  return (
    <div className="space-y-8" data-testid="resource-videos">
      {RESOURCE_VIDEO_SECTIONS.map((section, index) => (
        <section key={section.title} aria-label={section.title} className="space-y-3">
          <div>
            <h2 className="text-lg font-bold">{section.title}</h2>
            <p className="text-sm text-muted-foreground">{section.blurb}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {section.videos.map((video, position) => <VideoCard key={video.src} video={video} featured={index === 0 && position === 0} />)}
          </div>
        </section>
      ))}

      <section aria-label="From the team" className="space-y-3">
        <div>
          <h2 className="text-lg font-bold">From the team</h2>
          <p className="text-sm text-muted-foreground">Advice from the people on the board, in their own voice.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {RESOURCE_VOICES.map((voice) => (
            <GlassCard key={voice.src} className="space-y-3 p-4" data-testid="resource-voice">
              <div>
                <h3 className="text-base font-bold leading-tight">{voice.name}</h3>
                <p className="text-xs font-semibold uppercase tracking-wide text-primary">{voice.context}</p>
              </div>
              <blockquote className="border-l-2 border-primary pl-3 text-sm italic leading-relaxed">“{voice.quote}”</blockquote>
              <audio className="w-full" controls preload="metadata" src={voice.src} aria-label={`${voice.name}: advice from the team meeting`} />
            </GlassCard>
          ))}
        </div>
      </section>

      <section aria-label="More to study" className="space-y-3">
        <h2 className="text-lg font-bold">More to study</h2>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onOpenTab("calls")}><Star className="mr-1.5 h-4 w-4" aria-hidden="true" /> Top calls</Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onOpenTab("objections")}><MessageCircleQuestion className="mr-1.5 h-4 w-4" aria-hidden="true" /> Objections</Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onOpenTab("recordings")}><Headphones className="mr-1.5 h-4 w-4" aria-hidden="true" /> Recordings</Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onOpenTab("library")}><BookOpen className="mr-1.5 h-4 w-4" aria-hidden="true" /> Scripts and guides</Button>
        </div>
      </section>
    </div>
  );
}
