import type { Config } from "@netlify/functions";
import { buildFeature, runnable, safeFiles } from "../../src/makers.ts";
import { park, recall, remember, unpark } from "../../src/memory.ts";
import { loadRepo, UserError } from "../../src/repo.ts";
import { claimFrom, deadline, makeWriter, ndjson, readBoard, refFrom } from "../../src/server.ts";
import type { BuildEvent } from "../../src/types.ts";

type Saved = { at: string; text: string; files: Record<string, string>; model: string };

/** Writes the real feature, streaming the code as it comes. The code only ever runs in the visitor's sandbox. */
export default async (req: Request) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, any>;
  return ndjson<BuildEvent>(async (emit) => {
    const signal = deadline();
    const [repo, parked] = await Promise.all([loadRepo(refFrom(body), signal), unpark<{ text: string }>(body.resume), readBoard()]);
    const source = runnable(repo.files);
    if ("why" in source) throw new UserError(`This can't be rebuilt here, because ${source.why}.`);
    const claim = claimFrom(body), changed = safeFiles(body.changed), testedBy = String(body.testedBy ?? "").slice(0, 60);
    const contract = String(body.contract ?? "").slice(0, 1500), failure = String(body.failure ?? "").slice(0, 1500);
    const detail = JSON.stringify([claim.text, changed, contract, failure, testedBy]);

    const past = body.fresh || parked ? null : await recall<Saved>("build", repo, detail);
    if (past) {
      emit({ type: "saved", at: past.at });
      for (let i = 0; i < past.text.length; i += 160) { emit({ type: "code", text: past.text.slice(i, i + 160) }); await new Promise((done) => setTimeout(done, 30)); }
      return emit({ type: "files", files: past.files, model: past.model });
    }

    const writer = makeWriter(testedBy);
    let text = parked?.text ?? "";
    const sofar = text;
    try {
      const files = await buildFeature(writer.write, claim, contract, { ...source.files, ...changed }, failure, (piece) => { text += piece; emit({ type: "code", text: piece }); }, signal, sofar);
      await remember("build", repo, detail, { at: new Date().toISOString(), text, files, model: writer.used() } satisfies Saved);
      emit({ type: "files", files, model: writer.used() });
    } catch (error) {
      if (!signal.aborted) throw error;
      emit({ type: "more", id: (await park({ text })) || "again" });
    }
  });
};

export const config: Config = {
  path: "/api/build", method: "POST",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
