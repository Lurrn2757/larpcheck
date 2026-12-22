import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { chooseModels, investigate, newProgress, planClaims, type Ask } from "../src/agents.ts";
import { asBody, parseFiles, runnable, safeFiles, writeTest } from "../src/makers.ts";
import { askGemini } from "../src/gemini.ts";
import { checkEvidence } from "../src/evidence.ts";
import { parseRepoUrl, scope, untar, type Repo } from "../src/repo.ts";
import { makeTeam } from "../src/server.ts";
import { larpScore } from "../src/score.ts";
import type { VerifyEvent } from "../src/types.ts";

const files = new Map([
  ["README.md", ["# App", "Predicts moods with deep learning."]],
  ["src/mood.js", ["export function mood() {", "  return Math.random() > 0.5 ? 'happy' : 'sad';", "}"]],
]);
const repo: Repo = { owner: "o", repo: "r", ref: "HEAD", sha: "a".repeat(40), subdir: "", files };
const claim = { id: "c1", text: "Predicts moods with deep learning", quote: "Predicts moods with deep learning." };
const models = chooseModels(false, true);
const time = () => AbortSignal.timeout(5000);

/** Plays back tool calls in order, as the model would. */
const script = (...turns: [string, object][][]): Ask => {
  let at = 0;
  return async () => ({ content: turns[at++].map(([name, input], i) => ({ type: "tool_use", id: `t${at}${i}`, name, input })) }) as never;
};

test("repo links", () => {
  assert.deepEqual(parseRepoUrl("https://github.com/a/b.git"), { owner: "a", repo: "b", ref: "HEAD", subdir: "" });
  assert.deepEqual(parseRepoUrl("github.com/a/b/tree/main/x/y"), { owner: "a", repo: "b", ref: "main", subdir: "x/y" });
  for (const bad of ["", "hello", "https://evil.com/a/b/c", "a/..", "a/b/tree/main/../../x"]) assert.throws(() => parseRepoUrl(bad), bad);
});

test("reads a real git archive, including its commit and long paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "larp-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  const deep = `${"long-folder-name/".repeat(8)}file.js`;
  mkdirSync(join(dir, deep, ".."), { recursive: true });
  writeFileSync(join(dir, deep), "one\ntwo\n");
  writeFileSync(join(dir, "README.md"), "# hi\r\nthere");
  writeFileSync(join(dir, "pic.bin"), Buffer.from([1, 0, 2]));
  git("init", "-q"); git("add", "."); git("commit", "-qm", "x");
  const archive = git("archive", "--format=tar.gz", "--prefix=repo-abc/", "HEAD");
  const result = untar(gunzipSync(archive));
  assert.equal(result.sha, git("rev-parse", "HEAD").toString().trim());
  assert.deepEqual(result.files.get(deep), ["one", "two"]);
  assert.deepEqual(result.files.get("README.md"), ["# hi", "there"]);
  assert.equal(result.files.has("pic.bin"), false);
  assert.deepEqual([...scope(result.files, "long-folder-name").keys()], [deep.replace("long-folder-name/", "")]);
});

test("invented quotes are rejected and wrong line numbers are fixed", () => {
  const { kept, rejected } = checkEvidence(files, [
    { path: "src/mood.js", line: 40, quote: "return Math.random() > 0.5" },
    { path: "src/mood.js", line: 1, quote: "model.predict(text)" },
    { path: "nope.js", line: 1, quote: "anything" },
  ]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].line, 2);
  assert.equal(rejected, 2);
});

test("claims the README never made are dropped", async () => {
  const ask = script([["record_claims", { claims: [claim, { text: "Cures boredom", quote: "Cures boredom" }] }]]);
  assert.deepEqual((await planClaims(ask, models, repo, AbortSignal.timeout(1000))).map((c) => c.text), [claim.text]);
});

const accuse: [string, object] = ["submit_verdict", { status: "fake", reason: "It flips a coin.", evidence: [{ path: "src/mood.js", line: 2, quote: "return Math.random() > 0.5 ? 'happy' : 'sad';" }] }];

test("an accusation is reviewed, and each step is streamed", async () => {
  const events: VerifyEvent[] = [];
  const ask = script([["search_code", { query: "predict" }], ["read_file", { path: "src/mood.js" }]], [accuse], [["rule", { ruling: "upheld", note: "No model anywhere." }]]);
  const verdict = await investigate(ask, models, repo, claim, (e) => events.push(e), time());
  assert.equal(verdict.status, "fake");
  assert.equal(verdict.review, "upheld");
  assert.deepEqual(events.map((e) => e.type), ["search", "read", "challenge"]);
});

test("the reviewer can overturn an accusation", async () => {
  const verdict = await investigate(script([accuse], [["rule", { ruling: "unproven", note: "Labelled demo." }]]), models, repo, claim, () => {}, time());
  assert.equal(verdict.status, "unproven");
  assert.equal(verdict.review, "overturned");
});

test("a verdict with only invented proof doesn't count", async () => {
  const ask = script([["submit_verdict", { status: "real", reason: "Trust me.", evidence: [{ path: "src/mood.js", line: 1, quote: "tf.loadModel()" }] }]]);
  const verdict = await investigate(ask, models, repo, claim, () => {}, time());
  assert.equal(verdict.status, "unproven");
  assert.equal(verdict.rejected, 1);
});

test("score", () => {
  assert.equal(larpScore(["real", "fake", "partial", "unproven"]), 50);
  assert.equal(larpScore(["unproven"]), null);
});

test("the same agents run on Gemini, which gets its own turns back untouched", async (t) => {
  const sent: any[] = [];
  const replies = [
    [{ thoughtSignature: "sig-1", functionCall: { id: "g1", name: "read_file", args: { path: "src/mood.js" } } }],
    [{ functionCall: { name: "submit_verdict", args: { ...accuse[1], status: "partial" } } }],
  ];
  const fetcher = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ candidates: [{ content: { role: "model", parts: replies[sent.length - 1] } }] });
  }) as unknown as typeof fetch;
  const real = globalThis.fetch; globalThis.fetch = fetcher;
  t.after(() => { globalThis.fetch = real; });
  const verdict = await investigate((body, signal) => askGemini("key", body, signal), chooseModels(true, true), repo, claim, () => {}, time());
  assert.equal(verdict.status, "partial");
  assert.equal(verdict.model, "gemini-3.8-flash");
  assert.deepEqual(sent[1].contents[1].parts, replies[0]);
  assert.equal(sent[1].contents[2].parts[0].functionResponse.id, "g1");
  assert.match(sent[1].contents[2].parts[0].functionResponse.response.output, /2\|   return Math\.random/);
});

test("only small web files with ordinary paths are accepted", () => {
  const files = safeFiles({ "src/a.js": "1", "../b.js": "2", "/etc/c.js": "3", "a/../../d.js": "4", "run.sh": "5", "ok.css": "6", "n.js": 7 });
  assert.deepEqual(Object.keys(files), ["src/a.js", "ok.css"]);
});

test("reads the builder's files, and ignores one that was cut off", () => {
  const files = parseFiles('<file path="./src/a.js">\nconst a = "<b>";\n</file>\n<file path="x.css">\n```css\nb{}\n```\n</file>\n<file path="src/c.js">\nconst c');
  assert.deepEqual(files, { "src/a.js": 'const a = "<b>";\n', "x.css": "b{}\n" });
});

test("knows which projects can run in the browser", () => {
  const page = ["index.html", ['<script type="module" src="./a.js"></script>']] as const;
  assert.ok("files" in runnable(new Map([page, ["a.js", ['import { b } from "./b.js";']]] as any)));
  assert.ok("why" in runnable(new Map([page, ["a.js", ['import React from "react";']]] as any)));
  assert.ok("why" in runnable(new Map([["a.js", ["1"]]])));
});

test("a feature that can't exist in a browser is refused, not faked", async () => {
  const ask = script([["write_test", { possible: false, why: "It needs a server.", contract: "", checks: "", test: "" }]]);
  const plan = await writeTest(ask, "m", claim, "", {}, "", AbortSignal.timeout(1000));
  assert.equal(plan.possible, false);
  assert.equal(plan.why, "It needs a server.");
});

test("when models refuse, others step in, and none reviews its own accusation", async (t) => {
  const real = globalThis.fetch, asked: string[] = [];
  t.after(() => { globalThis.fetch = real; delete process.env.LARPCHECK_GEMINI_KEY; });
  process.env.LARPCHECK_GEMINI_KEY = "key";
  for (const name of ["ANTHROPIC_API_KEY", "NETLIFY_AI_GATEWAY_KEY"]) delete process.env[name];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const model = /models\/([^:]+)/.exec(String(url))![1], body = JSON.parse(String(init.body)), tools = body.tools[0].functionDeclarations.map((d: any) => d.name);
    asked.push(model);
    if (model === "gemini-3.8-flash") return new Response("slow down", { status: 429 });
    const first = body.contents.length === 1;
    const call = tools[0] === "rule" ? ["rule", { ruling: "upheld", note: "ok" }] : first ? ["read_file", { path: "src/mood.js" }] : accuse;
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: call[0], args: call[1] } }] } }] });
  }) as unknown as typeof fetch;
  const team = makeTeam();
  const verdict = await investigate(team.ask, team.models, repo, claim, () => {}, time());
  assert.equal(verdict.review, "upheld");
  assert.equal(verdict.model, "gemini-3.6-flash");
  assert.equal(verdict.reviewModel, "gemini-3-flash-preview");
  assert.deepEqual(asked, ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.6-flash", "gemini-3-flash-preview"]);
});

test("a check that is cut off carries on from its last finished turn", async () => {
  const cut = new AbortController(), progress = newProgress(claim);
  let turn = 0;
  const first: Ask = async () => {
    if (turn++) { cut.abort(); throw new Error("cut off"); }
    return { model: "a", content: [{ type: "tool_use", id: "t1", name: "read_file", input: { path: "src/mood.js" } }] } as never;
  };
  await assert.rejects(investigate(first, models, repo, claim, () => {}, cut.signal, progress));
  const parked = JSON.parse(JSON.stringify(progress));
  assert.equal(parked.messages.length, 3);
  const verdict = await investigate(script([accuse], [["rule", { ruling: "upheld", note: "ok" }]]), models, repo, claim, () => {}, time(), parked);
  assert.equal(verdict.status, "fake");
  assert.equal(verdict.steps, 1);
});

test("a test sent as a whole function still runs", async () => {
  const run = (code: string) => new (Object.getPrototypeOf(async () => {}).constructor)("t", asBody(code))(7);
  for (const code of ["return t;", "async function(t) { return t; }", "async (t) => { return t; };", "export default async function check(t) {\n return t;\n}", "```js\nasync t => t\n```"]) assert.equal(await run(code), 7, code);
  assert.equal(asBody("const f = async (x) => x;\nreturn f(t);"), "const f = async (x) => x;\nreturn f(t);");
});
