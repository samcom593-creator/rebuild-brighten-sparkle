export function validReleaseAnswer(p: { needs_release?: unknown; release_carriers?: unknown }) {
  return p.needs_release === false || (p.needs_release === true && Array.isArray(p.release_carriers)
    && p.release_carriers.length > 0 && p.release_carriers.length <= 25
    && p.release_carriers.every(name => typeof name === "string" && name.trim().length > 0 && name.trim().length <= 100));
}
