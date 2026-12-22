import type { Config } from "@netlify/functions";
import { runnable } from "../../src/makers.ts";
import { loadRepo } from "../../src/repo.ts";
import { refFrom } from "../../src/server.ts";

export default async (req: Request) => {
  try { return Response.json(runnable((await loadRepo(refFrom(await req.json()), AbortSignal.timeout(40_000))).files)); }
  catch (error) { console.error(error); return Response.json({ why: "its code couldn't be loaded" }); }
};

export const config: Config = {
  path: "/api/source", method: "POST",
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
