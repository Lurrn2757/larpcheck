import type Anthropic from "@anthropic-ai/sdk";

type Part = { text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: { id?: string; name: string; args?: object }; functionResponse?: object };
type Content = { role: "user" | "model"; parts: Part[] };
type Reply = { candidates?: { content?: Content; finishReason?: string }[] };

/** A failed call, with the status so the caller can decide who to ask next. */
export class GeminiError extends Error { constructor(public status: number, detail: string) { super(`Gemini answered ${status}: ${detail.slice(0, 300)}`); } }

async function post(apiKey: string, model: string, method: string, body: object, signal: AbortSignal): Promise<Response> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}`, {
    method: "POST", signal, headers: { "content-type": "application/json", "x-goog-api-key": apiKey }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new GeminiError(res.status, await res.text());
  return res;
}

const settings = (model: string, maxOutputTokens: number) => ({ maxOutputTokens, ...(model.startsWith("gemini-3") && { thinkingConfig: { thinkingLevel: "low" } }) });

export const CARRY_ON = "You were cut off. Carry on from exactly the next character. Repeat nothing, and add no comment.";

/** Streams plain text, for the agent that writes code. `sofar` is what it wrote before being cut off. */
export async function streamGemini(apiKey: string, model: string, system: string, prompt: string, sofar: string, onText: (text: string) => void, signal: AbortSignal): Promise<string> {
  const res = await post(apiKey, model, "streamGenerateContent?alt=sse", {
    systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }, ...(sofar ? [{ role: "model", parts: [{ text: sofar }] }, { role: "user", parts: [{ text: CARRY_ON }] }] : [])], generationConfig: settings(model, 16_000),
  }, signal);
  const decoder = new TextDecoder();
  let rest = "", all = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      for (const part of (JSON.parse(line.slice(5)) as Reply).candidates?.[0]?.content?.parts ?? []) if (part.text && !part.thought) { all += part.text; onText(part.text); }
    }
  }
  if (!all) throw new GeminiError(204, "empty reply");
  return all;
}

const originals = new WeakMap<object, { model: string; content: Content }>();

/**
 * Lets Gemini do the job of any agent here, which are written against the
 * Anthropic message shape. A Gemini model gets its own earlier turns back
 * untouched, because they carry signatures of its thinking. Turns taken by
 * another model are translated, so models can swap mid-conversation.
 */
export async function askGemini(apiKey: string, body: Anthropic.MessageCreateParamsNonStreaming, signal: AbortSignal): Promise<Anthropic.Message> {
  const calls = new Map<string, { id?: string; name: string }>();
  const contents = body.messages.map((message): Content => {
    if (typeof message.content === "string") return { role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] };
    if (message.role === "assistant") {
      const original = originals.get(message.content), own = original?.model === body.model;
      const native = original?.content.parts.filter((p) => p.functionCall) ?? [];
      const uses = message.content.filter((b): b is Anthropic.ToolUseBlockParam => b.type === "tool_use");
      uses.forEach((b, i) => calls.set(b.id, { id: own ? native[i]?.functionCall?.id : b.id, name: b.name }));
      if (own) return original!.content;
      return { role: "model", parts: message.content.flatMap((b): Part[] => {
        if (b.type === "text" && b.text) return [{ text: b.text }];
        // The value Google documents for a call that has no signature from this model.
        return b.type === "tool_use" ? [{ functionCall: { id: b.id, name: b.name, args: b.input as object }, thoughtSignature: "skip_thought_signature_validator" }] : [];
      }) };
    }
    return { role: "user", parts: message.content.flatMap((b): Part[] => {
      if (b.type === "text") return [{ text: b.text }];
      const call = b.type === "tool_result" ? calls.get(b.tool_use_id) : undefined;
      return call ? [{ functionResponse: { ...(call.id && { id: call.id }), name: call.name, response: { output: (b as Anthropic.ToolResultBlockParam).content } } }] : [];
    }) };
  });
  const res = await post(apiKey, body.model, "generateContent", {
    systemInstruction: { parts: [{ text: typeof body.system === "string" ? body.system : (body.system ?? []).map((b) => b.text).join("\n") }] },
    contents,
    tools: [{ functionDeclarations: ((body.tools ?? []) as Anthropic.Tool[]).map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }],
    toolConfig: { functionCallingConfig: { mode: "ANY" } },
    generationConfig: settings(body.model, body.max_tokens),
  }, signal);
  const candidate = ((await res.json()) as Reply).candidates?.[0];
  if (!candidate?.content?.parts?.length) throw new GeminiError(204, candidate?.finishReason ?? "empty reply");
  const content = candidate.content.parts.flatMap((part): object[] => {
    if (part.functionCall) return [{ type: "tool_use", id: `call_${crypto.randomUUID().slice(0, 12)}`, name: part.functionCall.name, input: part.functionCall.args ?? {} }];
    return part.text && !part.thought ? [{ type: "text", text: part.text }] : [];
  });
  originals.set(content, { model: body.model, content: { role: "model", parts: candidate.content.parts } });
  return { content, model: body.model } as unknown as Anthropic.Message;
}
