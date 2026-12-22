import type { Config } from "@netlify/functions";
import { runnable, safeFiles, writeTest } from "../../src/makers.ts";
import { recall, remember } from "../../src/memory.ts";
import { loadRepo, UserError } from "../../src/repo.ts";
import { claimFrom, deadline, makeTeam, ndjson, readBoard, refFrom } from "../../src/server.ts";
import type { TestEvent, TestPlan } from "../../src/types.ts";

/** Writes the test for a claim. The builder is never shown it. */
export default async (req: Request) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, any>;
  return ndjson<TestEvent>(async (emit) => {
    const signal = deadline();
    const [repo] = await Promise.all([loadRepo(refFrom(body), signal), readBoard()]);
    const source = runnable(repo.files);
    if ("why" in source) throw new UserError(`This can't be rebuilt here, because ${source.why}.`);
    const claim = claimFrom(body), changed = safeFiles(body.changed), problem = String(body.problem ?? "").slice(0, 800);
    const detail = JSON.stringify([claim.text, changed]);
    let plan = problem || body.fresh ? null : await recall<TestPlan>("test", repo, detail);
    if (!plan) {
      const team = makeTeam();
      try { plan = await writeTest(team.ask, team.models.tester, claim, String(body.finding ?? "").slice(0, 800), { ...source.files, ...changed }, problem, signal); }
      catch (error) { if (!signal.aborted) throw error; return emit({ type: "more", id: "again" }); }
      await remember("test", repo, detail, plan);
    }
    emit({ type: "test", plan });
  });
};

export const config: Config = {
  path: "/api/prove", method: "POST",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
