import Anthropic from "@anthropic-ai/sdk";
import { chooseModels, type Ask, type Models } from "./agents.ts";
import { makeGemini, streamGemini } from "./gemini.ts";
import type { Write } from "./makers.ts";
import { UserError, type RepoRef } from "./repo.ts";
import type { Claim } from "./types.ts";

/**
 * Claude runs on the credentials the host injects (Netlify AI Gateway). If
 * LARPCHECK_GEMINI_KEY is set, Gemini plans and investigates and Claude reviews.
 */
export function makeTeam(): { ask: Ask; models: Models } {
  const key = process.env.LARPCHECK_GEMINI_KEY?.trim();
  const claude = makeClaude();
  if (!key) return { ask: claude, models: chooseModels(false) };
  const gemini = makeGemini(key);
  const models = chooseModels(true);
  let down = false;
  const ask: Ask = async (body, signal) => {
    if (!body.model.startsWith("gemini")) return claude(body, signal);
    if (!down) {
      try { return await gemini(body, signal); }
      catch (error) {
        if (signal.aborted) throw error;
        console.warn("Gemini failed, so Claude takes over this check.", error);
        down = true; // Stay switched: the two can't share a half-finished conversation both ways.
        models.reviewer = "claude-sonnet-5-5"; // Haiku is about to investigate, so it can't also review.
      }
    }
    return claude({ ...body, model: "claude-haiku-5-5" }, signal);
  };
  return { ask, models };
}

/** The model that writes code, and a way to tell which one ended up doing it. */
export function makeWriter(): { write: Write; used: () => string } {
  const key = process.env.LARPCHECK_GEMINI_KEY?.trim();
  let model = chooseModels(Boolean(key)).builder;
  const write: Write = async (system, prompt, onText, signal) => {
    let started = false;
    if (key) {
      try { return await streamGemini(key, model, system, prompt, (text) => { started = true; onText(text); }, signal); }
      catch (error) {
        if (signal.aborted || started) throw error;
        console.warn("Gemini failed, so Claude writes this one.", error);
        model = "claude-haiku-5-5";
      }
    }
    const body = { model, max_tokens: 16_000, system, messages: [{ role: "user" as const, content: prompt }], output_config: { effort: "low" as const } };
    const stream = new Anthropic({ maxRetries: 1 }).messages.stream(body, { signal });
    stream.on("text", onText);
    return await stream.finalText();
  };
  return { write, used: () => model };
}

function makeClaude(): Ask {
  const client = new Anthropic({ maxRetries: 1 });
  return async (body, signal) => {
    try {
      return await client.messages.create({ ...body, output_config: { effort: "low" } }, { signal });
    } catch (error) {
      if (error instanceof Anthropic.BadRequestError && /effort|output_config/i.test(error.message)) return client.messages.create(body, { signal });
      throw error;
    }
  };
}

/** Streams one JSON object per line, so the page can show each agent step as it happens. */
export function ndjson<E extends { type: string }>(work: (emit: (event: E) => void) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const emit = (event: object) => {
        if (!open) return;
        try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); } catch { open = false; }
      };
      try { await work(emit); }
      catch (error) {
        console.error(error);
        emit({ type: "error", message: friendly(error) });
      }
      if (open) controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

function friendly(error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (error instanceof Anthropic.APIUserAbortError || (error instanceof Error && /abort|timeout/i.test(error.name))) return "This check took too long and was stopped.";
  if (error instanceof Anthropic.RateLimitError) return "Too many checks are running. Try again in a minute.";
  if (error instanceof Anthropic.APIError) return "The AI service returned an error. Try again in a minute.";
  return "Something broke on our side. Try again.";
}

const field = (value: unknown, max: number) => String(value ?? "").slice(0, max);
export const refFrom = (body: Record<string, any>): RepoRef => ({ owner: field(body?.owner, 60), repo: field(body?.repo, 120), ref: field(body?.sha, 120), subdir: field(body?.subdir, 300) });
export const claimFrom = (body: Record<string, any>): Claim => ({ id: field(body?.claim?.id, 10), text: field(body?.claim?.text, 200), quote: field(body?.claim?.quote, 300) });
