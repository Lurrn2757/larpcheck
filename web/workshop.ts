import { createTwoFilesPatch } from "diff";
import type { Files } from "../src/makers.ts";
import type { BuildEvent, Claim, PlanEvent, TestEvent, TestPlan } from "../src/types.ts";
import { events } from "./net.ts";
import { runTest, show } from "./sandbox.ts";
import { sounds } from "./sound.ts";

type RepoInfo = Extract<PlanEvent, { type: "repo" }>;
export interface Outcome { ok: boolean; message: string; model: string; /** Trying again won't help. */ final: boolean }

const MAX_BUILDS = 3;
const $ = (id: string) => document.getElementById(id)!;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const STEPS = ["One AI writes a test from the README's promise", "The original app has to fail it", "Another AI writes the feature, without seeing the test", "The rebuilt app has to pass"];

/**
 * Makes a fake feature real, and proves it by running the app: a test written
 * first must fail on the original code and pass on the new code, and every
 * feature rebuilt earlier must keep passing.
 */
export class Workshop {
  private changed: Files = {};
  private passed: { name: string; test: string }[] = [];
  private closed = false;
  /** Claims whose last run failed, so saved work isn't replayed into the same dead end. */
  private failed = new Set<string>();
  onLayout: () => void = () => {};

  constructor(private repo: RepoInfo, private source: Files) { $("shop-close").onclick = () => this.hide(); }

  close() { this.closed = true; this.hide(); }
  private hide() { $("workshop").hidden = true; $("stage").replaceChildren(); document.body.classList.remove("building"); this.onLayout(); }

  private step(at: number, state: "now" | "good" | "bad", text = STEPS[at]) {
    if (state === "bad" || (at === 1 && state === "good")) sounds.fail();
    const li = $("shop-steps").children[at] as HTMLElement; li.className = state; li.title = text;
    li.textContent = text.length > 100 ? `${text.slice(0, text.lastIndexOf(" ", 97))}…` : text;
  }
  private say(text: string) { $("narration").textContent = text; }

  async makeReal(claim: Claim, finding: string): Promise<Outcome> {
    this.closed = false;
    $("workshop").hidden = false; document.body.classList.add("building"); this.onLayout();
    $("shop-claim").textContent = claim.text;
    $("shop-steps").replaceChildren(...STEPS.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
    $("code").textContent = ""; $("code-title").textContent = "Code"; $("app-title").textContent = "The original app";
    const stage = $("stage"), start = { ...this.source, ...this.changed };
    await show(stage, start);
    try { return await this.attempt(claim, finding, stage, start); }
    catch (error) { return this.stop(error instanceof Error ? error.message : "Something broke. Try again."); }
  }

  private async stop(message: string, final = false): Promise<Outcome> {
    this.say(message); await pause(2600);
    if (!this.closed) this.hide();
    return { ok: false, message, model: "", final };
  }

  private async attempt(claim: Claim, finding: string, stage: HTMLElement, start: Files): Promise<Outcome> {
    const fresh = this.failed.has(claim.id);
    this.failed.add(claim.id);
    // 1 and 2: a test is only worth something if the fake fails it.
    let plan: TestPlan | null = null, problem = "", first = "";
    for (let tries = 0; tries < 3; tries++) {
      this.step(0, "now"); this.say("Writing a test…"); $("code-title").textContent = "The test, hidden from the builder";
      const next = await this.ask<TestEvent>("/api/prove", { claim, finding, changed: this.changed, problem, fresh });
      if (next.type !== "test") throw new Error("No test arrived. Try again.");
      if (!next.plan.possible) { this.step(0, "bad"); return this.stop(`This can't be made real in a browser alone. ${next.plan.why}`, true); }
      $("code").textContent = next.plan.test; this.step(0, "good", next.plan.checks || STEPS[0]); $("code-title").textContent = `The test, by ${next.plan.model}, hidden from the builder`;
      this.step(1, "now"); this.say("Testing the original app…");
      const before = await runTest(stage, start, next.plan.test, (note) => this.say(note));
      if (before.ok) problem = "It passed on the original code, so it doesn't catch the fake.";
      else if (before.broken) problem = before.error;
      else { plan = next.plan; first = before.error.split(" | ")[0]; break; }
    }
    if (!plan) { this.step(1, "bad"); return this.stop("The tests couldn't tell the fake from a real feature, so there's nothing to prove here."); }
    this.step(1, "good", `The original fails: ${first}`); this.say(first); $("app-title").textContent = "The original app, failing its test"; await pause(1600);

    // 3 and 4: build, run, and feed failures back.
    let work: Files = {}, failure = "", model = "";
    for (let tries = 1; tries <= MAX_BUILDS; tries++) {
      this.step(2, "now", tries === 1 ? STEPS[2] : `Attempt ${tries} of ${MAX_BUILDS}, fixing what went wrong`); this.step(3, "now", STEPS[3]); $("shop-steps").children[3].className = "";
      const code = $("code"); code.textContent = ""; $("code-title").textContent = "The real feature, being written"; this.say(failure ? `Last attempt: ${failure}` : "Writing the real feature…");
      let made: Files | null = null, trouble = "";
      try {
        for await (const event of events<BuildEvent>("/api/build", { ...this.where(), claim, contract: plan.contract, testedBy: plan.model, changed: { ...this.changed, ...work }, failure, fresh })) {
          if (this.closed) throw new Error("Stopped.");
          if (event.type === "code") { sounds.key(); code.append(event.text); code.scrollTop = code.scrollHeight; }
          if (event.type === "saved") $("code-title").textContent = "Saved code from an earlier run, tested again now";
          if (event.type === "error") trouble = event.message;
          if (event.type === "files") { made = event.files; model = event.model; }
        }
      } catch (error) { trouble = (error as Error).message; if (this.closed) throw error; }
      if (!made) { failure = `${trouble || "The code was cut off."} Write less code.`; this.step(2, "bad", trouble || STEPS[2]); continue; }
      work = { ...work, ...made };
      this.step(2, "good", `${model} wrote ${Object.keys(made).join(", ")}`);

      this.step(3, "now"); $("app-title").textContent = "The rebuilt app"; this.say("Testing the rebuilt app…");
      const candidate = { ...start, ...work };
      let result = await runTest(stage, candidate, plan.test, (note) => this.say(note));
      for (const old of this.passed) {
        if (!result.ok) break;
        this.say(`Checking it didn't break “${old.name}”`);
        const again = await runTest(stage, candidate, old.test, (note) => this.say(note));
        if (!again.ok) result = { ...again, error: `This broke a feature that worked, “${old.name}”: ${again.error}` };
      }
      if (this.closed) throw new Error("Stopped.");
      if (result.ok) {
        this.changed = { ...this.changed, ...work }; this.passed.push({ name: claim.text, test: plan.test });
        this.failed.delete(claim.id);
        this.step(3, "good", "The rebuilt app passes"); this.say("It's real."); await pause(1900);
        this.hide();
        return { ok: true, message: tries === 1 ? "The original failed the test. The rebuilt app passed it first time." : `The original failed the test. The rebuilt app passed on attempt ${tries}.`, model, final: true };
      }
      failure = result.error; this.step(3, "bad", `Failed: ${failure.split(" | ")[0]}`); await pause(1500);
    }
    return this.stop(`Three attempts didn't pass the test, so this stays fake. Last problem: ${failure.split(" | ")[0]}`);
  }

  private where() { const { owner, repo, sha, subdir } = this.repo; return { owner, repo, sha, subdir }; }

  private async ask<E extends { type: string }>(path: string, body: object): Promise<E> {
    for await (const event of events<E>(path, { ...this.where(), ...body })) {
      if (event.type === "error") throw new Error((event as unknown as { message: string }).message);
      return event;
    }
    throw new Error("The server stopped early. Try again.");
  }

  patch(): string {
    const prefix = this.repo.subdir ? `${this.repo.subdir}/` : "";
    return Object.entries(this.changed).filter(([path, text]) => text !== this.source[path]).map(([path, text]) => {
      const old = this.source[path], name = prefix + path;
      return `diff --git a/${name} b/${name}\n${old === undefined ? "new file mode 100644\n" : ""}` +
        createTwoFilesPatch(old === undefined ? "/dev/null" : `a/${name}`, `b/${name}`, old === undefined ? "" : `${old}\n`, text, undefined, undefined, { headerOptions: { includeIndex: false, includeUnderline: false, includeFileHeaders: true } });
    }).join("");
  }
}
