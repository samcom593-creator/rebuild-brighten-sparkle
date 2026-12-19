const ONBOARDING_MEDIA_BASE =
  "https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public/training-videos/galaxy-orientation/2026-12-09";

// Sam, 2026-12-09: one onboarding video replaces the 29-second welcome clip and the "book your onboarding
// call" step. It is the midweek-briefing format: where to sign in, when to show up, the first week, where
// training lives. The old clip stays as the fallback source if storage is unreachable.
export const ONBOARDING_VIDEO = {
  title: "Welcome to Galaxy. Your briefing.",
  description: "Where to sign in, when to show up, your first week and where the training lives.",
  durationLabel: "5:07",
  src: `${ONBOARDING_MEDIA_BASE}/galaxy-onboarding.mp4`,
  backupSrc: "/media/agent-training/2026-12-02/new-agent-welcome.mp4",
  poster: `${ONBOARDING_MEDIA_BASE}/galaxy-onboarding.jpg`,
  captions: "/captions/galaxy-onboarding.en.vtt",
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

function trainingFilm(file: string, title: string, durationLabel: string, revision = "", date = "2026-12-02") {
  return { title, durationLabel, src: `/media/agent-training/${date}/${file}.mp4${revision}`, poster: `/media/agent-training/${date}/${file}.jpg${revision}`, captions: `/captions/galaxy-${file}.en.vtt${revision}` };
}

export const LICENSED_HANDOFF = trainingFilm("licensed-handoff", "Your next step in MGN Agent Hub", "0:56");
// 2026-12-19: re-cut from the 2026-12-02 film with the old dialer's walkthrough removed (122.6 s). The
// orientation gate pins this length in galaxy_operations.orientation_films (field-guide, 123 seconds).
export const FIELD_GUIDE = {
  ...trainingFilm("field-guide", "Your first Galaxy shift", "2:02", "?v=20261219", "2026-12-19"),
  description: "Open your assigned lead, use the approved opening, answer the carrier question and post a written deal. If Ethos is your only approved option, sell only through Ethos.",
  path: "/dashboard/training/sales-course#field-guide",
  featuredAgent: "Samuel James",
} as const;
export const LICENSED_BOOKING = trainingFilm("licensed-booking", "Book your Galaxy hire call", "0:14");

// "Watch first: what to tap" (2026-12-09). Real screen recordings of galaxyfinancial.org in demo mode,
// phone portrait, every tap circled in red. New hires said they did not know what to click after hire.
export const UNLICENSED_FIRST_TAPS = trainingFilm("unlicensed-first-taps", "Not licensed yet? Your first 5 taps", "1:10", "", "2026-12-09");
export const LICENSED_FIRST_TAPS = trainingFilm("licensed-first-taps", "Licensed? Your first 5 taps", "1:26", "", "2026-12-09");
