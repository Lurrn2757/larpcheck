import type { Config } from "@netlify/functions";
import { investigate } from "../../src/agents.ts";
import { recall, remember } from "../../src/memory.ts";
import { loadRepo } from "../../src/repo.ts";
import { claimFrom, makeTeam, ndjson, refFrom } from "../../src/server.ts";
import type { VerifyEvent } from "../../src/types.ts";

export default async (req: Request) => {
  const started = Date.now();
  const body = (await req.json().catch(() => ({}))) as Record<string, any>;
  return ndjson<VerifyEvent>(async (emit) => {
    // The host stops a function at 60 seconds, so every stage has its own deadline.
    const signal = AbortSignal.timeout(43_000);
    const repo = await loadRepo(refFrom(body), signal);
    const claim = claimFrom(body);

    const past = await recall<{ at: string; events: VerifyEvent[] }>("verdict", repo, claim.text + claim.quote);
    if (past) {
      emit({ type: "saved", at: past.at });
      for (const event of past.events) { emit(event); await new Promise((done) => setTimeout(done, 700)); }
      return;
    }

    const events: VerifyEvent[] = [];
    const record = (event: VerifyEvent) => { events.push(event); emit(event); };
    const team = makeTeam();
    const verdict = await investigate(team.ask, team.models, repo, claim, record, { wrapUpAt: started + 30_000, signal, reviewSignal: AbortSignal.timeout(56_000) });
    record({ type: "verdict", verdict });
    if (verdict.status !== "unproven" && verdict.review !== "unavailable") await remember("verdict", repo, claim.text + claim.quote, { at: new Date().toISOString(), events });
  });
};

export const config: Config = {
  path: "/api/verify", method: "POST",
  rateLimit: { windowLimit: 40, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
