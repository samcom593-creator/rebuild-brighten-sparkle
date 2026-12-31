const ONBOARDING_MEDIA_BASE =
  "https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public/training-videos/galaxy-orientation/2026-12-30";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

// Sam, 2026-12-09: one onboarding video replaces the 29-second welcome clip and the "book your onboarding
// call" step. It is the midweek-briefing format: where to sign in, when to show up, the first week, where
// training lives. Re-cut 2026-12-30 for Galaxy Dialer. A smaller copy ships with the site in case storage is unreachable.
export const ONBOARDING_VIDEO = {
  title: "Welcome to Galaxy. Your briefing.",
  description: "Where to sign in, when to show up, your first week and where the training lives.",
  durationLabel: clock(225),
  src: `${ONBOARDING_MEDIA_BASE}/galaxy-onboarding.mp4`,
  backupSrc: "/media/agent-training/2026-12-30/galaxy-onboarding.mp4",
  poster: `${ONBOARDING_MEDIA_BASE}/galaxy-onboarding.jpg`,
  captions: "/captions/galaxy-onboarding.en.vtt?v=20261230",
  pageUrl: "https://galaxyfinancial.org/welcome",
  path: "/welcome",
  ready: true,
} as const;

const WATCHED_KEY = "galaxy.onboarding-video-watched";
/** Set once the viewer has seen the video through; read by the first-login steps. This device only. */
export function rememberOnboardingVideoWatched(): void {
  try { window.localStorage.setItem(WATCHED_KEY, new Date().toISOString()); } catch { /* empty-catch-allow:storage-optional (the step just shows again) */ }
}
export function hasWatchedOnboardingVideo(): boolean {
  try { return window.localStorage.getItem(WATCHED_KEY) !== null; } catch { return false; }
}

/** Every film below was re-cut on 2026-12-30 so agents and new hires see Galaxy Dialer and today's screens. */
export function trainingFilm(file: string, title: string, seconds: number) {
  return {
    title,
    durationLabel: clock(seconds),
    src: `${ONBOARDING_MEDIA_BASE}/${file}.mp4`,
    poster: `${ONBOARDING_MEDIA_BASE}/${file}.jpg`,
    captions: `/captions/galaxy-${file}.en.vtt?v=20261230`,
  };
}

export const LICENSED_HANDOFF = trainingFilm("licensed-handoff", "Your next step in MGN Agent Hub", 49);
export const FIELD_GUIDE = {
  ...trainingFilm("field-guide", "Your first Galaxy shift", 128),
  description: "Work one practice call from hello to a posted deal: say the recording notice, follow the script, handle the callback and post the written deal. If Ethos is your only approved option, sell only through Ethos.",
  path: "/dashboard/training/sales-course#field-guide",
  featuredAgent: "Samuel James",
} as const;
export const LICENSED_BOOKING = trainingFilm("licensed-booking", "Book your Galaxy hire call", 16);

// "Watch first: what to tap" (2026-12-09). Phone portrait: the Galaxy screens a new hire sees, every tap circled.
export const UNLICENSED_FIRST_TAPS = trainingFilm("unlicensed-first-taps", "Not licensed yet? Your first 5 taps", 71);
export const LICENSED_FIRST_TAPS = trainingFilm("licensed-first-taps", "Licensed? Your first 5 taps", 80);

export const GALAXY_DIALER_FILM = trainingFilm("galaxy-dialer", "Galaxy Dialer: connect, dial, save the result", 86);
export const CALL_REVIEW_FILM = trainingFilm("call-review", "Review your calls", 47);
export const SCRIPT_MASTERY_FILM = trainingFilm("script-mastery", "Script Mastery: first seconds to close", 157);
export const CLOSER_ROUTINE_FILM = trainingFilm("closer-routine", "Closer Operating System", 94);
export const QUOTING_ETHOS_FILM = trainingFilm("quoting-ethos", "Quoting and applying through Ethos", 67);
export const PIPELINE_DEALS_FILM = trainingFilm("pipeline-deals", "Pipeline: client to posted deal", 78);
