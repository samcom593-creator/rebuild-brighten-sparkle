// How the verify:core chain is divided between parallel CI jobs (2026-12-02).
//
// WHY THIS FILE EXISTS
//
//   .github/workflows/verify-core.yml used to run the whole verify:core chain
//   in one job, in sequence, behind the unit tests and the visual checks.
//   Measured on its last three green runs that job took 12.9, 15.0 and 16.2
//   minutes, and one link, check:deno-typecheck, was 223-285 s of it. The
//   workflow now runs that link in its own job beside the rest of the chain.
//
// THE ONE RULE: A LINK CAN NEVER FALL BETWEEN SHARDS
//
//   A shard here names the links it TAKES. Every link nobody takes belongs to
//   REST_SHARD. So the shards always add up to the whole chain, by
//   construction: a check added to verify:core tomorrow lands in REST_SHARD
//   without anyone editing this file, and cannot be left out of CI by
//   forgetting to assign it.
//
//   The failure that remains possible is a shard that nothing RUNS. That is
//   graded by scripts/lib/verify-core-workflow.mjs (every shard must be run by
//   a job the final "verify" job depends on) and it fails
//   check:typecheck-authority and check:verify-core-nonmasking.
//
// The roster itself is NOT copied here. package.json's verify:core stays the
// only list of checks; this file only says which few of them leave the main
// shard.

// The shard that receives every link no other shard takes.
export const REST_SHARD = "guards";

// Shards that take named links out of REST_SHARD. Keep this short: each entry
// costs one more runner setup (checkout, Node, Deno, npm ci) per push.
export const NAMED_SHARDS = Object.freeze({
  // The edge-function type-check. One link, no ordering dependency on the
  // rest of the chain (it reads supabase/functions and its own baseline file,
  // and writes nothing unless asked to with --write-baseline).
  "edge-types": Object.freeze(["check:deno-typecheck"]),
});

export const shardNames = () => [REST_SHARD, ...Object.keys(NAMED_SHARDS)];

// "npm run check:x" / "npm run --silent check:x" -> "check:x"
export const labelOf = (link) => String(link).replace(/^npm run (--silent )?/, "");

/**
 * Split the ordered chain labels into shards.
 *
 * Returns { shards, problems }. `shards` maps every shard name to its labels
 * in chain order. `problems` is non-empty when the partition cannot be
 * trusted; callers must refuse to run or vouch in that case, because each of
 * these would otherwise read as a shard that ran zero checks and passed.
 */
export function partitionLinks(labels, named = NAMED_SHARDS, rest = REST_SHARD) {
  const problems = [];
  const shards = new Map([[rest, []]]);
  const owner = new Map();

  for (const [name, taken] of Object.entries(named)) {
    if (name === rest) {
      problems.push(`shard "${name}" is declared twice: once as the remainder shard and once by name.`);
      continue;
    }
    shards.set(name, []);
    if (!Array.isArray(taken) || taken.length === 0) {
      problems.push(`shard "${name}" takes no links. A shard with nothing in it would run zero checks and report green.`);
      continue;
    }
    for (const label of taken) {
      if (owner.has(label)) {
        problems.push(`"${label}" is taken by two shards (${owner.get(label)} and ${name}); a link runs in exactly one.`);
        continue;
      }
      owner.set(label, name);
      if (!labels.includes(label)) {
        problems.push(
          `shard "${name}" takes "${label}", which is not a link of verify:core. ` +
            "Was the check renamed or removed? Its job would run nothing and pass.",
        );
      }
    }
  }

  for (const label of labels) shards.get(owner.get(label) ?? rest).push(label);

  if (labels.length > 0 && shards.get(rest).length === 0) {
    problems.push(`the remainder shard "${rest}" is empty: every link was taken by a named shard.`);
  }

  const counted = [...shards.values()].reduce((n, list) => n + list.length, 0);
  if (counted !== labels.length) {
    problems.push(`the shards hold ${counted} link(s) but the chain has ${labels.length}; the partition lost or duplicated a link.`);
  }

  return { shards, problems };
}
