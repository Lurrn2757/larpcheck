import type { Config } from "@netlify/functions";
import { investigate, newProgress, type Progress } from "../../src/agents.ts";
import { park, recall, remember, unpark } from "../../src/memory.ts";
import { loadRepo } from "../../src/repo.ts";
import { claimFrom, deadline, makeTeam, ndjson, readBoard, refFrom } from "../../src/server.ts";
import type { VerifyEvent } from "../../src/types.ts";

type Parked = { claim: string; progress: Progress; events: VerifyEvent[] };

export default async (req: Request) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, any>;
  return ndjson<VerifyEvent>(async (emit) => {
    const signal = deadline();
    const claim = claimFrom(body), detail = claim.text + claim.quote;
    const [repo, parked] = await Promise.all([loadRepo(refFrom(body), signal), unpark<Parked>(body.resume), readBoard()]);

    const past = parked ? null : await recall<{ at: string; events: VerifyEvent[] }>("verdict", repo, detail);
    if (past) {
      emit({ type: "saved", at: past.at });
      for (const event of past.events) { emit(event); await new Promise((done) => setTimeout(done, 700)); }
      return;
    }

    const mine = parked?.claim === `${repo.sha} ${detail}` ? parked : null;
    const events: VerifyEvent[] = mine?.events ?? [], progress = mine?.progress ?? newProgress(claim);
    const record = (event: VerifyEvent) => { events.push(event); emit(event); };
    const team = makeTeam();
    try {
      const verdict = await investigate(team.ask, team.models, repo, claim, record, signal, progress);
      record({ type: "verdict", verdict });
      if (verdict.status !== "unproven" && verdict.review !== "unavailable") await remember("verdict", repo, detail, { at: new Date().toISOString(), events });
    } catch (error) {
      if (!signal.aborted) throw error;
      emit({ type: "more", id: (await park({ claim: `${repo.sha} ${detail}`, progress, events: events.filter((e) => e.type !== "challenge") } satisfies Parked)) || "again" });
    }
  });
};

export const config: Config = {
  path: "/api/verify", method: "POST",
  rateLimit: { windowLimit: 90, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
