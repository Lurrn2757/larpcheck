import { larpScore } from "../src/score.ts";
import type { CityFile, Claim, PlanEvent, SourceReply, Status, Verdict, VerifyEvent } from "../src/types.ts";
import { AGENT_COLORS, City } from "./city.ts";
import { events } from "./net.ts";
import { mute, sounds, wake } from "./sound.ts";
import { Workshop } from "./workshop.ts";

declare const OWN_FILES: CityFile[];
declare const REPO_SLUG: string;
const SAMPLE = `https://github.com/${REPO_SLUG}/tree/main/examples/moodmuse`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const make = (tag: string, className = "", text = "") => { const el = document.createElement(tag); if (className) el.className = className; if (text) el.textContent = text; return el; };
const LABEL: Record<Status, string> = { real: "Real", partial: "Partly real", fake: "Cardboard", missing: "Never built", unproven: "Can't prove" };

/** A stamp that lands across the city at the big moments. */
function slam(text: string, kind: string) {
  const el = $("slam"); el.textContent = text; el.className = ""; void el.offsetWidth; el.className = `go ${kind}`;
}
const speaker = $<HTMLButtonElement>("sound");
speaker.addEventListener("click", () => { const off = speaker.getAttribute("aria-pressed") === "true"; mute(off); speaker.setAttribute("aria-pressed", String(!off)); speaker.textContent = off ? "Sound off" : "Sound on"; });
addEventListener("pointerdown", wake); addEventListener("keydown", wake);

function countTo(el: HTMLElement, value: number) {
  const from = parseInt(el.textContent ?? "", 10) || 0, start = performance.now();
  const step = (now: number) => { const t = Math.min(1, (now - start) / 1100); el.textContent = `${Math.round(from + (value - from) * (1 - (1 - t) ** 3))}%`; if (t < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

let city: City | null = null;
try {
  city = new City($("city") as unknown as HTMLCanvasElement, $("overlay"), $("tooltip"));
  city.onFall = () => { sounds.crash(); slam("Cardboard", "fake"); };
  city.onRise = () => { sounds.rise(); setTimeout(() => slam("Made real", "real"), 1500); };
  city.build(OWN_FILES); city.idle();
} catch (error) { console.error(error); document.body.classList.add("no-city"); }

const form = $<HTMLFormElement>("form"), input = $<HTMLInputElement>("url"), go = $<HTMLButtonElement>("go");
const panel = $("panel"), list = $("claims"), status = $("status"), result = $("result");
type RepoInfo = Extract<PlanEvent, { type: "repo" }>;
/** Everything the page knows about one claim, so it can be judged, then made real. */
interface Case { claim: Claim; verdict: Verdict; row: HTMLElement; stamp: HTMLElement; button?: HTMLButtonElement; fixed: boolean }
let run = 0, cases: Case[] = [], workshop: Workshop | null = null;

function fit() {
  const open = document.body.classList.contains("working");
  const side = innerWidth > 820;
  city?.setInset(!open && side ? innerWidth * 0.4 : 0, open && side ? panel.offsetWidth + 16 : 0, open ? (side ? 0 : panel.offsetHeight) : side ? 0 : -innerHeight * 0.45);
}
addEventListener("resize", fit); fit();

form.addEventListener("submit", (e) => { e.preventDefault(); if (input.value.trim()) void check(input.value); });
$("sample").hidden = !REPO_SLUG;
$("sample").addEventListener("click", () => { input.value = SAMPLE; void check(SAMPLE); });

async function check(url: string) {
  const id = ++run;
  document.body.classList.add("working"); fit();
  workshop?.close(); workshop = null; cases = [];
  go.disabled = true; list.replaceChildren(); result.hidden = all.hidden = patch.hidden = can.hidden = true; $("source").replaceChildren();
  status.className = "status busy"; status.textContent = "Getting the code from GitHub…";
  const link = new URL(location.href); link.search = `?repo=${encodeURIComponent(url.replace(/^https?:\/\/(www\.)?github\.com\//, ""))}`; history.replaceState(null, "", link);
  try {
    let repo: RepoInfo | null = null, claims: Claim[] = [];
    for await (const event of events<PlanEvent>("/api/plan", { url })) {
      if (id !== run) return;
      if (event.type === "error") throw new Error(event.message);
      if (event.type === "repo") {
        repo = event; city?.build(event.files);
        const a = make("a", "", `${event.owner}/${event.repo}${event.subdir ? `/${event.subdir}` : ""}`) as HTMLAnchorElement;
        a.href = `https://github.com/${event.owner}/${event.repo}/tree/${event.sha}/${event.subdir}`; a.target = "_blank"; a.rel = "noopener";
        $("source").append(a, make("span", "", ` at ${event.sha.slice(0, 7)}, ${event.files.length + event.omitted} files`));
        status.textContent = "Reading the README for claims to test…";
      }
      if (event.type === "claims") claims = event.claims;
    }
    if (!repo || !claims.length) throw new Error("The check stopped early. Try again.");
    status.textContent = `${claims.length} agents are checking ${claims.length} claims…`;
    city?.startWork(claims.length); sounds.launch();
    const verdicts = await Promise.all(claims.map((claim, i) => verify(repo!, claim, i, id)));
    if (id !== run) return;
    finish(verdicts);
    await openWorkshop(repo, id);
  } catch (error) {
    if (id !== run) return;
    status.className = "status failed"; status.textContent = error instanceof Error ? error.message : "Something broke. Try again.";
  } finally { if (id === run) go.disabled = false; }
}

async function verify(repo: RepoInfo, claim: Claim, i: number, id: number): Promise<Verdict | null> {
  const row = make("li", "claim"); row.style.setProperty("--agent", AGENT_COLORS[i % AGENT_COLORS.length]);
  const head = make("div", "claim-head"), stamp = make("span", "stamp waiting", "Checking");
  head.append(make("h3", "", claim.text), stamp);
  const log = make("p", "log", "Starting…");
  row.append(head, log); list.append(row);

  let saved = "", verdict: Verdict | null = null, problem = "The check stopped before it reached a verdict.";
  try {
    for await (const event of events<VerifyEvent>("/api/verify", { owner: repo.owner, repo: repo.repo, sha: repo.sha, subdir: repo.subdir, claim })) {
      if (id !== run) return null;
      if (event.type === "read") { log.textContent = `Reading ${event.path}, lines ${event.from} to ${event.to}`; city?.agentReads(i, event.path); sounds.scan(); }
      if (event.type === "search") { log.textContent = `Searched “${event.query}”: ${event.total === 1 ? "1 match" : `${event.total} matches`}`; city?.agentSearches(i, event.hits); }
      if (event.type === "challenge") { log.textContent = "A second AI is arguing the project's side…"; stamp.textContent = "In review"; }
      if (event.type === "saved") saved = event.at;
      if (event.type === "error") problem = event.message;
      if (event.type === "verdict") verdict = event.verdict;
    }
  } catch (error) { if (error instanceof Error) problem = error.message; }
  if (id !== run) return null;
  city?.agentDone(i);

  if (!verdict) {
    stamp.className = "stamp unproven"; stamp.textContent = "Not checked"; log.className = "reason"; log.textContent = problem;
    const again = make("button", "again", "Try again"); row.append(again);
    again.addEventListener("click", () => void (async () => {
      again.remove(); row.remove();
      if (await verify(repo, claim, i, id) && id === run) { finish(cases.map((c) => c.verdict)); await openWorkshop(repo, id); }
    })());
    return null;
  }
  const v = verdict;
  stamp.className = `stamp ${v.status}`; stamp.textContent = LABEL[v.status]; log.className = "reason"; log.textContent = v.reason;
  for (const e of v.evidence) {
    const proof = make("div", "proof");
    const jump = make("a", "", `${e.path}:${e.line}`) as HTMLAnchorElement;
    jump.href = `https://github.com/${repo.owner}/${repo.repo}/blob/${repo.sha}/${repo.subdir ? `${repo.subdir}/` : ""}${e.path.split("/").map(encodeURIComponent).join("/")}#L${e.line}`; jump.target = "_blank"; jump.rel = "noopener";
    proof.append(jump, make("code", "", e.quote)); row.append(proof);
    if (v.status !== "unproven") city?.mark(e.path, v.status);
  }
  const notes = [
    v.review === "upheld" && `${v.reviewModel ?? "Second AI"} agreed. ${v.reviewNote ?? ""}`,
    v.review === "overturned" && `${v.reviewModel ?? "Second AI"} overruled this. ${v.reviewNote ?? ""}`,
    v.review === "unavailable" && "The second AI didn't finish, so only one agent has checked this.",
    v.rejected > 0 && `${v.rejected} ${v.rejected === 1 ? "quote" : "quotes"} didn't match the code and ${v.rejected === 1 ? "was" : "were"} thrown out.`,
  ].filter(Boolean) as string[];
  if (saved) notes.push(`Saved result. This exact commit was checked on ${new Date(saved).toLocaleString()}.`);
  notes.forEach((n) => row.append(make("p", "note", n)));
  if (v.status === "missing") city?.ghost(claim.text);
  if (v.evidence.length && city) { const see = make("button", "again", "Show in city"); see.addEventListener("click", () => city!.focus(v.evidence[0].path, v.status === "fake")); row.append(see); }
  cases.push({ claim, verdict: v, row, stamp, fixed: false });
  return v;
}

function finish(verdicts: (Verdict | null)[]) {
  const done = verdicts.filter((v): v is Verdict => !!v), score = larpScore(done.map((v) => v.status));
  const steps = done.reduce((n, v) => n + v.steps, 0);
  status.className = "status"; status.textContent = `Done. ${[...new Set(done.map((v) => v.model))].join(" and ") || "The agents"} made ${steps} reads and searches.`;
  result.hidden = false; $("before").hidden = true;
  $("score").textContent = score === null ? "?" : "0%"; if (score !== null) countTo($("score"), score);
  $("score-label").textContent = score === null ? "Nothing here could be proved either way." : score === 0 ? "LARP. Every claim it could settle holds up." : score < 40 ? "LARP. Mostly real, with some set dressing." : score < 75 ? "LARP. Part product, part film set." : "LARP. Mind the cardboard.";
}

// ---------------------------------------------------------------- making it real

const all = $<HTMLButtonElement>("all"), patch = $<HTMLButtonElement>("patch"), can = $("can");

async function openWorkshop(repo: RepoInfo, id: number) {
  all.hidden = patch.hidden = can.hidden = true;
  const fixable = cases.filter((c) => ["fake", "missing", "partial"].includes(c.verdict.status));
  if (!fixable.length) return;
  const reply = await fetch("/api/source", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(repo) })
    .then((r) => (r.ok ? (r.json() as Promise<SourceReply>) : { why: "its code couldn't be loaded" })).catch(() => ({ why: "its code couldn't be loaded" }));
  if (id !== run) return;
  if ("why" in reply) { can.hidden = false; can.textContent = `LarpCheck can also rebuild fake features, but not in this project, because ${reply.why}.`; return; }
  const shop = workshop ?? (workshop = new Workshop(repo, reply.files));
  shop.onLayout = fit;
  for (const c of fixable) {
    if (c.button) continue;
    c.button = make("button", "real-button", "Make it real") as HTMLButtonElement;
    c.button.addEventListener("click", () => void work([c], shop)); c.row.append(c.button);
  }
  all.hidden = false; all.textContent = fixable.length > 1 ? `Make all ${fixable.length} real` : "Make it real";
  all.onclick = () => void work(fixable.filter((c) => !c.fixed && !c.button!.hidden), shop);
}

async function work(todo: Case[], shop: Workshop) {
  const id = run, buttons = [all, ...cases.flatMap((c) => c.button ?? [])];
  buttons.forEach((b) => { b.disabled = true; });
  for (const c of todo) {
    if (id !== run) return;
    c.row.scrollIntoView({ block: "nearest", behavior: "smooth" });
    c.stamp.className = "stamp waiting"; c.stamp.textContent = "Rebuilding";
    const outcome = await shop.makeReal(c.claim, c.verdict.reason);
    if (id !== run) return;
    c.row.querySelector(".rebuilt")?.remove();
    if (outcome.ok) {
      c.fixed = true; c.button!.hidden = true;
      c.stamp.className = "stamp real"; c.stamp.textContent = "Made real";
      c.row.append(make("p", "rebuilt", `${outcome.message} Written by ${outcome.model}.`));
      const paths = c.verdict.evidence.map((e) => e.path).filter((p) => !cases.some((o) => !o.fixed && o.verdict.status === "fake" && o.verdict.evidence.some((e) => e.path === p)));
      if (c.verdict.status === "missing") city?.solidify(c.claim.text); else paths.slice(0, 1).forEach((p) => city?.rebuild(p));
      patch.hidden = false; rescore();
      await new Promise((done) => setTimeout(done, city ? 5200 : 0));
    } else {
      c.stamp.className = `stamp ${c.verdict.status}`; c.stamp.textContent = LABEL[c.verdict.status];
      c.row.append(make("p", "rebuilt failed", outcome.message));
      if (outcome.final) c.button!.hidden = true;
    }
  }
  buttons.forEach((b) => { b.disabled = false; });
  all.hidden = !cases.some((c) => c.button && !c.button.hidden);
}

function rescore() {
  const before = larpScore(cases.map((c) => c.verdict.status)), after = larpScore(cases.map((c) => (c.fixed ? "real" : c.verdict.status)));
  $("before").hidden = false; $("before").textContent = `${before}%`;
  countTo($("score"), after ?? 0);
  $("score-label").textContent = after === 0 ? "LARP. The film set is a real place now." : "LARP, and falling.";
}

patch.addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([workshop!.patch()], { type: "text/x-patch" }));
  Object.assign(document.createElement("a"), { href: url, download: "make-it-real.patch" }).click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
});

const asked = new URLSearchParams(location.search).get("repo");
if (asked) input.value = `https://github.com/${asked}`;
