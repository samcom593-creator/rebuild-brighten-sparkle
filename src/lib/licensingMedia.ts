const TRAINING_MEDIA_BASE =
  "https://xrzweoneiieddzxogewk.supabase.co/storage/v1/object/public/training-videos/galaxy-orientation/2026-12-31";

/**
 * Canonical media for every unlicensed-prospect licensing flow.
 * Keep prospect messages pointed at pageUrl so future media swaps only need
 * one website change and applicants retain the guide, course, and next step.
 */
export const LICENSING_VIDEO = {
  title: "How to Get Your Life Insurance License",
  description:
    "The complete process: state requirements, pre-licensing, exam, fingerprints, application, and license verification.",
  src: `${TRAINING_MEDIA_BASE}/licensing-roadmap.mp4`,
  backupSrc: "/media/agent-training/2026-12-31/licensing-roadmap.mp4",
  captions: "/captions/licensing-roadmap.en.vtt?v=20261231",
  poster: `${TRAINING_MEDIA_BASE}/licensing-roadmap.jpg`,
  pageUrl: "https://galaxyfinancial.org/get-licensed#licensing-video",
  durationLabel: "1:54",
  durationSeconds: 114,
} as const;
