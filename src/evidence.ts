import type { Evidence } from "./types.ts";

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * No AI here. A citation only survives if the quoted text is really in the
 * file. A wrong line number is corrected; an invented quote is thrown away.
 */
export function checkEvidence(files: Map<string, string[]>, cited: Evidence[]): { kept: Evidence[]; rejected: number } {
  const kept: Evidence[] = [];
  let rejected = 0;
  for (const item of cited) {
    const lines = files.get(item.path);
    const wanted = squash(String(item.quote ?? "").split("\n").find((l) => squash(l).length > 0) ?? "");
    const line = lines && wanted.length >= 4 ? nearest(lines, wanted, item.line) : 0;
    if (!lines || !line) { rejected++; continue; }
    if (!kept.some((k) => k.path === item.path && k.line === line)) {
      kept.push({ path: item.path, line, quote: lines[line - 1].trim().slice(0, 240) });
    }
  }
  return { kept, rejected };
}

function nearest(lines: string[], wanted: string, hint: number): number {
  let best = 0;
  lines.forEach((text, i) => {
    if (squash(text).includes(wanted) && (!best || Math.abs(i + 1 - hint) < Math.abs(best - hint))) best = i + 1;
  });
  return best;
}
