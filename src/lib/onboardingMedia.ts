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

function trainingFilm(file: string, title: string, durationLabel: string, revision = "") {
  return { title, durationLabel, src: `/media/agent-training/2026-12-02/${file}.mp4${revision}`, poster: `/media/agent-training/2026-12-02/${file}.jpg${revision}`, captions: `/captions/galaxy-${file}.en.vtt${revision}` };
}

export const LICENSED_HANDOFF = trainingFilm("licensed-handoff", "Your next step in MGN Agent Hub", "0:56");
export const FIELD_GUIDE = {
  ...trainingFilm("field-guide", "Your first Galaxy shift", "2:18", "?v=20261203"),
  description: "Find your assigned lead, connect ReadyMode and post a written deal. If Ethos is your only approved option, sell only through Ethos.",
  path: "/dashboard/training/sales-course#field-guide",
  featuredAgent: "Samuel James",
} as const;
export const LICENSED_BOOKING = trainingFilm("licensed-booking", "Book your Galaxy hire call", "0:14");
