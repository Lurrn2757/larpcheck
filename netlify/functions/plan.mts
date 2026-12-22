import type { Config } from "@netlify/functions";
import { planClaims } from "../../src/agents.ts";
import { recall, remember } from "../../src/memory.ts";
import { loadRepo, parseRepoUrl } from "../../src/repo.ts";
import { deadline, makeTeam, ndjson, readBoard } from "../../src/server.ts";
import type { Claim, PlanEvent } from "../../src/types.ts";

const MAX_BUILDINGS = 380;

export default async (req: Request) => {
  const body = (await req.json().catch(() => ({}))) as { url?: unknown; resume?: unknown };
  return ndjson<PlanEvent>(async (emit) => {
    const signal = deadline();
    const repo = await loadRepo(parseRepoUrl(String(body.url ?? "").slice(0, 500)), signal);
    const files = [...repo.files].map(([path, lines]) => ({ path, lines: lines.length })).sort((a, b) => b.lines - a.lines);
    if (!body.resume) emit({
      type: "repo", owner: repo.owner, repo: repo.repo, sha: repo.sha, subdir: repo.subdir,
      files: files.slice(0, MAX_BUILDINGS), omitted: Math.max(0, files.length - MAX_BUILDINGS),
    });
    let claims = await recall<Claim[]>("claims", repo);
    if (!claims) {
      await readBoard();
      const team = makeTeam();
      try { claims = await planClaims(team.ask, team.models, repo, signal); }
      catch (error) { if (!signal.aborted) throw error; return emit({ type: "more", id: "again" }); }
      await remember("claims", repo, "", claims);
    }
    emit({ type: "claims", claims });
  });
};

export const config: Config = {
  path: "/api/plan", method: "POST",
  rateLimit: { windowLimit: 12, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
