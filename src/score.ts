import type { Status } from "./types.ts";

const WEIGHT: Partial<Record<Status, number>> = { real: 0, partial: 0.5, fake: 1, missing: 1 };

/** Share of provable claims that don't hold up, 0 to 100. Unproven claims don't count. */
export function larpScore(statuses: Status[]): number | null {
  const weights = statuses.map((s) => WEIGHT[s]).filter((w): w is number => w !== undefined);
  return weights.length ? Math.round((100 * weights.reduce((a, b) => a + b, 0)) / weights.length) : null;
}
