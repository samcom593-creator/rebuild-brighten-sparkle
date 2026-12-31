// Keep the archive in its original order. Its older timestamps ("today",
// "yesterday", etc.) cannot be sorted as dates. Only the prefix uses ISO days.
export function insertShippedFiles(archive, files) {
  files.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts > b.ts ? -1 : 1;
    return a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0;
  });
  let index = 0;
  for (const entry of files) {
    while (index < archive.length && /^\d{4}-\d{2}-\d{2}$/.test(archive[index].ts)
      && archive[index].ts > entry.ts) index++;
    archive.splice(index++, 0, entry);
  }
}
