import type { Config } from "@netlify/functions";
import { buildFeature, runnable, safeFiles } from "../../src/makers.ts";
import { loadRepo, UserError } from "../../src/repo.ts";
import { claimFrom, makeWriter, ndjson, refFrom } from "../../src/server.ts";
import type { BuildEvent } from "../../src/types.ts";

/** Writes the real feature, streaming the code as it comes. The code only ever runs in the visitor's sandbox. */
export default async (req: Request) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, any>;
  return ndjson<BuildEvent>(async (emit) => {
    const signal = AbortSignal.timeout(57_000);
    const repo = await loadRepo(refFrom(body), signal);
    const source = runnable(repo.files);
    if ("why" in source) throw new UserError(`This can't be rebuilt here, because ${source.why}.`);
    const writer = makeWriter(String(body.testedBy ?? ""));
    const files = await buildFeature(
      writer.write, claimFrom(body), String(body.contract ?? "").slice(0, 1500), { ...source.files, ...safeFiles(body.changed) },
      String(body.failure ?? "").slice(0, 1500), (text) => emit({ type: "code", text }), signal);
    emit({ type: "files", files, model: writer.used() });
  });
};

export const config: Config = {
  path: "/api/build", method: "POST",
  rateLimit: { windowLimit: 12, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
