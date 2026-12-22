import { createHash } from "node:crypto";
import { getStore } from "@netlify/blobs";
import type { Repo } from "./repo.ts";

/**
 * A commit never changes, so a finished check of it is still right later.
 * Keeping it saves AI credits. If storage is down, we just check again.
 */
const key = (kind: string, repo: Repo, detail: string) =>
  `v1/${kind}/${createHash("sha256").update(JSON.stringify([repo.owner.toLowerCase(), repo.repo.toLowerCase(), repo.sha, repo.subdir, detail])).digest("hex")}`;

export async function recall<T>(kind: string, repo: Repo, detail = ""): Promise<T | null> {
  try { return (await getStore("checks").get(key(kind, repo, detail), { type: "json" })) as T | null; }
  catch (error) { console.warn("Couldn't read saved checks", error); return null; }
}

export async function remember(kind: string, repo: Repo, detail: string, value: unknown): Promise<void> {
  try { await getStore("checks").setJSON(key(kind, repo, detail), value); }
  catch (error) { console.warn("Couldn't save this check", error); }
}

/** Half-finished work, kept under a random id between two requests. */
export async function park(value: unknown): Promise<string> {
  const id = crypto.randomUUID();
  try { await getStore({ name: "parked", consistency: "strong" }).setJSON(id, value); return id; }
  catch (error) { console.warn("Couldn't park this work", error); return ""; }
}
export async function unpark<T>(id: unknown): Promise<T | null> {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) return null;
  try { return (await getStore({ name: "parked", consistency: "strong" }).get(id, { type: "json" })) as T | null; }
  catch (error) { console.warn("Couldn't pick up parked work", error); return null; }
}
