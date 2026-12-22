import Anthropic from "@anthropic-ai/sdk";
import { getStore } from "@netlify/blobs";
import { chooseModels, type Ask, type Models } from "./agents.ts";
import { askGemini, CARRY_ON, GeminiError, streamGemini } from "./gemini.ts";
import type { Write } from "./makers.ts";
import { UserError, type RepoRef } from "./repo.ts";
import type { Claim } from "./types.ts";

const GEMINI = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3-flash-preview"], LITE = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const CLAUDE = ["claude-haiku-5-5", "claude-sonnet-5-5"];

const geminiKey = () => process.env.LARPCHECK_GEMINI_KEY?.trim() || "";
/** Netlify AI Gateway injects one of these pairs, so no Claude key lives in this repo. */
function claudeAccess(): { apiKey: string; baseURL?: string } | null {
  const { ANTHROPIC_API_KEY: own, ANTHROPIC_BASE_URL: base, NETLIFY_AI_GATEWAY_KEY: shared, NETLIFY_AI_GATEWAY_URL: gateway } = process.env;
  if (own) return { apiKey: own, ...(base && { baseURL: base }) };
  return shared && gateway ? { apiKey: shared, baseURL: `${gateway.replace(/\/$/, "")}/anthropic` } : null;
}

/** When each model can be asked again after refusing. Free plans have low limits per model, so the next one often still works. */
const resting = new Map<string, { until: number; why: string }>();
const board = () => getStore({ name: "models", consistency: "strong" });

/** Requests run on separate machines, so what one learns about a busy model is shared with the rest. */
export async function readBoard(): Promise<void> {
  try {
    const shared = (await board().get("resting", { type: "json" })) as Record<string, { until: number; why: string }> | null;
    for (const [model, note] of Object.entries(shared ?? {})) if (note.until > (resting.get(model)?.until ?? 0)) resting.set(model, note);
  } catch { /* Each machine then learns for itself. */ }
}
function rest(model: string, ms: number, why: string) {
  resting.set(model, { until: Date.now() + ms, why });
  void (async () => { try { await board().setJSON("resting", Object.fromEntries(resting)); } catch { /* Only this machine knows, then. */ } })();
}

/** The host stops every request at 30 seconds, so work pauses just before that. */
export const deadline = () => AbortSignal.timeout(25_500);

/** Asks the preferred model, then the others in turn, until one answers. Small models come last for hard work. */
async function relay<T>(preferred: string, avoid: string | undefined, hard: boolean, signal: AbortSignal, call: (model: string) => Promise<T>, started = () => false): Promise<T> {
  const order = [...new Set([preferred, ...(!preferred.startsWith("gemini") ? [...CLAUDE, ...GEMINI, ...LITE] : hard ? [...GEMINI, ...CLAUDE, ...LITE] : [...GEMINI, ...LITE, ...CLAUDE])])]
    .filter((m) => m !== avoid && (m.startsWith("gemini") ? geminiKey() : claudeAccess()));
  if (!order.length) throw new UserError("No AI service is connected to this site yet.");
  for (;;) {
    for (const model of order) {
      if ((resting.get(model)?.until ?? 0) > Date.now()) continue;
      try { return await call(model); }
      catch (error) {
        if (signal.aborted || started()) throw error;
        const status = error instanceof GeminiError || error instanceof Anthropic.APIError ? error.status : undefined;
        console.warn(`${model} failed, trying the next model.`, error instanceof Error ? error.message : error);
        rest(model, status === 400 || status === 401 || status === 403 || status === 404 ? 600_000 : status === 429 ? 15_000 : 40_000, String(status ?? "too slow"));
      }
    }
    const next = Math.min(...order.map((m) => resting.get(m)?.until ?? 0)) - Date.now();
    if (next > 60_000) throw new UserError(`The AI services refused this check (${order.map((m) => `${m}: ${resting.get(m)?.why}`).join(", ")}).`);
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(done, Math.max(next, 300));
      signal.addEventListener("abort", () => { clearTimeout(timer); fail(new UserError("The AI services are busy right now. Try again in a minute.")); }, { once: true });
    });
  }
}

export function makeTeam(): { ask: Ask; models: Models } {
  const models = chooseModels(Boolean(geminiKey()), Boolean(claudeAccess()));
  const ask: Ask = (body, signal, avoid) => relay(body.model, avoid, body.max_tokens > 5000, signal, async (model) => {
    const patience = AbortSignal.any([signal, AbortSignal.timeout(body.max_tokens > 5000 ? 22_000 : 11_000)]);
    return model.startsWith("gemini") ? askGemini(geminiKey(), { ...body, model }, patience) : askClaude({ ...body, model }, patience);
  });
  return { ask, models };
}

/** The model that writes code, and a way to tell which one ended up doing it. */
export function makeWriter(avoid?: string): { write: Write; used: () => string } {
  let used = "";
  const write: Write = (system, prompt, onText, signal, sofar = "") => {
    let begun = false;
    const text = (piece: string) => { begun = true; onText(piece); };
    return relay(chooseModels(Boolean(geminiKey()), Boolean(claudeAccess())).builder, avoid, true, signal, async (model) => {
      used = model;
      // Stop waiting for a model that hasn't written anything, but never cut off one that has.
      const silence = new AbortController(), timer = setTimeout(() => { if (!begun) silence.abort(); }, 10_000);
      const either = AbortSignal.any([signal, silence.signal]);
      try {
        if (model.startsWith("gemini")) return await streamGemini(geminiKey(), model, system, prompt, sofar, text, either);
        const stream = new Anthropic({ ...claudeAccess()!, maxRetries: 0 }).messages.stream({ model, max_tokens: 16_000, system, messages: resume(prompt, sofar), output_config: { effort: "low" } }, { signal: either });
        stream.on("text", text);
        return await stream.finalText();
      } finally { clearTimeout(timer); }
    }, () => begun);
  };
  return { write, used: () => used };
}

const resume = (prompt: string, sofar: string): Anthropic.MessageParam[] => [
  { role: "user", content: prompt }, ...(sofar ? [{ role: "assistant" as const, content: sofar.trimEnd() }, { role: "user" as const, content: CARRY_ON }] : []),
];

async function askClaude(body: Anthropic.MessageCreateParamsNonStreaming, signal: AbortSignal): Promise<Anthropic.Message> {
  const client = new Anthropic({ ...claudeAccess()!, maxRetries: 0 });
  try {
    return await client.messages.create({ ...body, output_config: { effort: "low" } }, { signal });
  } catch (error) {
    if (error instanceof Anthropic.BadRequestError && /effort|output_config/i.test(error.message)) return client.messages.create(body, { signal });
    throw error;
  }
}

/** Streams one JSON object per line, so the page can show each agent step as it happens. */
export function ndjson<E extends { type: string }>(work: (emit: (event: E) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (line: string) => {
        if (!open) return;
        try { controller.enqueue(encoder.encode(line)); } catch { open = false; }
      };
      // Blank lines keep the connection open while a model is thinking.
      const beat = setInterval(() => send("\n"), 3000);
      const emit = (event: object) => send(`${JSON.stringify(event)}\n`);
      try { await work(emit); }
      catch (error) {
        console.error(error);
        emit({ type: "error", message: friendly(error) });
      }
      clearInterval(beat);
      if (open) controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

function friendly(error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (error instanceof Anthropic.APIUserAbortError || (error instanceof Error && /abort|timeout/i.test(error.name))) return "This took too long and was stopped. Try again.";
  if (error instanceof GeminiError || error instanceof Anthropic.APIError) return "The AI service returned an error. Try again in a minute.";
  return "Something broke on our side. Try again.";
}

const field = (value: unknown, max: number) => String(value ?? "").slice(0, max);
export const refFrom = (body: Record<string, any>): RepoRef => ({ owner: field(body?.owner, 60), repo: field(body?.repo, 120), ref: field(body?.sha, 120), subdir: field(body?.subdir, 300) });
export const claimFrom = (body: Record<string, any>): Claim => ({ id: field(body?.claim?.id, 10), text: field(body?.claim?.text, 200), quote: field(body?.claim?.quote, 300) });
