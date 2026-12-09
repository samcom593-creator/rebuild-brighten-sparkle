const ONBOARDING_MEDIA_BASE =
  "https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public/training-videos/galaxy-orientation/2026-12-02";

export const ONBOARDING_VIDEO = {
  title: "Welcome to Galaxy Financial",
  description: "Your state licensing guide, course login, exam date and first team meeting.",
  durationLabel: "0:29",
  src: `${ONBOARDING_MEDIA_BASE}/new-agent-welcome.mp4`,
  backupSrc: "/media/agent-training/2026-12-02/new-agent-welcome.mp4",
  poster: `${ONBOARDING_MEDIA_BASE}/new-agent-welcome.jpg`,
  captions: "/captions/galaxy-new-agent-welcome.en.vtt",
  pageUrl: "https://galaxyfinancial.org/get-licensed#galaxy-onboarding",
  ready: true,
} as const;

function trainingFilm(file: string, title: string, durationLabel: string, revision = "", date = "2026-12-02") {
  return { title, durationLabel, src: `/media/agent-training/${date}/${file}.mp4${revision}`, poster: `/media/agent-training/${date}/${file}.jpg${revision}`, captions: `/captions/galaxy-${file}.en.vtt${revision}` };
}

export const LICENSED_HANDOFF = trainingFilm("licensed-handoff", "Your next step in MGN Agent Hub", "0:56");
export const FIELD_GUIDE = {
  ...trainingFilm("field-guide", "Your first Galaxy shift", "2:18", "?v=20261203"),
  description: "Find your assigned lead, connect ReadyMode and post a written deal. If Ethos is your only approved option, sell only through Ethos.",
  path: "/dashboard/training/sales-course#field-guide",
  featuredAgent: "Samuel James",
} as const;
export const LICENSED_BOOKING = trainingFilm("licensed-booking", "Book your Galaxy hire call", "0:14");

// "Watch first: what to tap" (2026-12-09). Real screen recordings of galaxyfinancial.org in demo mode,
// phone portrait, every tap circled in red. New hires said they did not know what to click after hire.
export const UNLICENSED_FIRST_TAPS = trainingFilm("unlicensed-first-taps", "Not licensed yet? Your first 5 taps", "1:10", "", "2026-12-09");
export const LICENSED_FIRST_TAPS = trainingFilm("licensed-first-taps", "Licensed? Your first 5 taps", "1:26", "", "2026-12-09");
