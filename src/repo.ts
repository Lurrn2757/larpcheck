import { gunzipSync } from "node:zlib";

const MAX_DOWNLOAD = 30 * 1024 * 1024;
const MAX_UNPACKED = 160 * 1024 * 1024;
const MAX_FILE = 400 * 1024;

const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|out|\.git|\.next|coverage|__pycache__|\.venv|venv|target|Pods)\//;
const SKIP_FILE = /(\.min\.(js|css)|\.map|\.lock|package-lock\.json|pnpm-lock\.yaml|\.snap|\.svg|\.ipynb)$/i;

export interface RepoRef { owner: string; repo: string; ref: string; subdir: string }
export interface Repo extends RepoRef { sha: string; files: Map<string, string[]> }

/** An error whose message is safe and useful to show to the person. */
export class UserError extends Error {}

export function parseRepoUrl(input: string): RepoRef {
  const cleaned = input.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").split(/[?#]/)[0].replace(/\/+$/, "");
  const [owner = "", rawRepo = "", kind, ref, ...rest] = cleaned.split("/");
  const repo = rawRepo.replace(/\.git$/, "");
  const result = { owner, repo, ref: kind === "tree" && ref ? ref : "HEAD", subdir: kind === "tree" ? rest.join("/") : "" };
  assertRef(result);
  return result;
}

export function assertRef({ owner, repo, ref, subdir }: RepoRef): void {
  const ok =
    /^[a-z\d](?:[a-z\d-]{0,38})$/i.test(owner) &&
    /^[\w.-]{1,100}$/.test(repo) && !/^\.+$/.test(repo) &&
    /^[\w.-]{1,120}$/.test(ref) && !/^\.+$/.test(ref) &&
    subdir.length < 300 && !subdir.split("/").includes("..");
  if (!ok) throw new UserError("That doesn't look like a GitHub repo. Try something like github.com/owner/repo.");
}

/** Minimal tar reader. GitHub archives carry the commit SHA in the global pax header. */
export function untar(tar: Buffer): { sha: string; files: Map<string, string[]> } {
  const files = new Map<string, string[]>();
  let sha = "";
  let longName = "";
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header[0] === 0) break;
    const field = (from: number, length: number) => header.toString("utf8", from, from + length).replace(/\0.*$/s, "");
    const size = parseInt(field(124, 12).trim(), 8) || 0;
    const kind = String.fromCharCode(header[156] || 48);
    const body = tar.subarray(at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;

    if (kind === "g") { sha = /comment=([0-9a-f]{40})/.exec(body.toString())?.[1] ?? sha; continue; }
    if (kind === "x") { longName = /\d+ path=(.*)\n/.exec(body.toString())?.[1] ?? ""; continue; }
    if (kind === "L") { longName = body.toString().replace(/\0.*$/s, ""); continue; }

    const prefix = field(345, 155);
    const full = longName || (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = "";
    if (kind !== "0") continue;

    const path = full.slice(full.indexOf("/") + 1);
    if (!path || size > MAX_FILE || SKIP_DIR.test(path) || SKIP_FILE.test(path) || body.includes(0)) continue;
    files.set(path, body.toString("utf8").replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));
  }
  return { sha, files };
}

export function scope(files: Map<string, string[]>, subdir: string): Map<string, string[]> {
  if (!subdir) return files;
  const root = `${subdir}/`;
  return new Map([...files].filter(([path]) => path.startsWith(root)).map(([path, lines]) => [path.slice(root.length), lines]));
}

const cache = new Map<string, { sha: string; files: Map<string, string[]> }>();

export async function loadRepo(ref: RepoRef, signal?: AbortSignal): Promise<Repo> {
  assertRef(ref);
  const key = (sha: string) => `${ref.owner}/${ref.repo}@${sha}`.toLowerCase();
  let entry = cache.get(key(ref.ref));
  if (!entry) {
    const res = await fetch(`https://codeload.github.com/${ref.owner}/${ref.repo}/tar.gz/${ref.ref}`, { signal });
    if (res.status === 404) throw new UserError("GitHub can't find that repo or branch. Is it public?");
    if (!res.ok || !res.body) throw new UserError(`GitHub wouldn't hand over that repo (status ${res.status}). Try again in a minute.`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_DOWNLOAD) throw new UserError("That repo is over 30 MB, which is too big to check. Try one folder's repo instead.");
      chunks.push(chunk);
    }
    let tar: Buffer;
    try { tar = gunzipSync(Buffer.concat(chunks), { maxOutputLength: MAX_UNPACKED }); }
    catch { throw new UserError("That repo is too big to unpack."); }
    entry = untar(tar);
    if (cache.size >= 3) cache.delete(cache.keys().next().value!);
    if (entry.sha) cache.set(key(entry.sha), entry);
  }
  const files = scope(entry.files, ref.subdir);
  if (files.size === 0) throw new UserError("There's no readable code there.");
  return { ...ref, sha: entry.sha || ref.ref, files };
}
