import type Anthropic from "@anthropic-ai/sdk";
import type { Ask } from "./agents.ts";

type Part = { text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: { id?: string; name: string; args?: object }; functionResponse?: object };
type Content = { role: "user" | "model"; parts: Part[] };

/** Streams plain text, for the agent that writes code. */
export async function streamGemini(apiKey: string, model: string, system: string, prompt: string, onText: (text: string) => void, signal: AbortSignal): Promise<string> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: "POST", signal,
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 16_000, thinkingConfig: { thinkingLevel: "low" } },
    }),
  });
  if (!res.ok || !res.body) throw new Error(`Gemini answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const decoder = new TextDecoder();
  let rest = "", all = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = JSON.parse(line.slice(5)) as { candidates?: { content?: Content }[] };
      for (const part of data.candidates?.[0]?.content?.parts ?? []) if (part.text && !part.thought) { all += part.text; onText(part.text); }
    }
  }
  if (!all) throw new Error("Gemini sent nothing back");
  return all;
}

/**
 * Lets Gemini do the job of any agent here, which are written against the
 * Anthropic message shape. Gemini needs its own earlier turns back untouched
 * (they carry thought signatures), so the originals are kept alongside.
 */
export function makeGemini(apiKey: string, fetcher: typeof fetch = fetch): Ask {
  const originals = new WeakMap<object, Content>();
  const calls = new Map<string, { id?: string; name: string }>();
  let count = 0;

  const toContent = (message: Anthropic.MessageParam): Content => {
    if (typeof message.content === "string") return { role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] };
    const original = originals.get(message.content);
    if (original) return original;
    return { role: "user", parts: message.content.flatMap((block): Part[] => {
      if (block.type === "text") return [{ text: block.text }];
      if (block.type !== "tool_result") return [];
      const call = calls.get(block.tool_use_id);
      return call ? [{ functionResponse: { ...(call.id && { id: call.id }), name: call.name, response: { output: block.content } } }] : [];
    }) };
  };

  return async (body, signal) => {
    const system = typeof body.system === "string" ? body.system : (body.system ?? []).map((b) => b.text).join("\n");
    const tools = (body.tools ?? []) as Anthropic.Tool[];
    const res = await fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${body.model}:generateContent`, {
      method: "POST", signal,
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: body.messages.map(toContent),
        tools: [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.input_schema })) }],
        toolConfig: { functionCallingConfig: { mode: "ANY" } },
        generationConfig: { maxOutputTokens: body.max_tokens, thinkingConfig: { thinkingLevel: "low" } },
      }),
    });
    if (!res.ok) throw new Error(`Gemini answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { candidates?: { content?: Content; finishReason?: string }[] };
    const original = data.candidates?.[0]?.content;
    if (!original?.parts?.length) throw new Error(`Gemini sent nothing back (${data.candidates?.[0]?.finishReason ?? "no reason given"})`);

    const content = original.parts.flatMap((part): object[] => {
      if (part.functionCall) {
        const id = `gem_${++count}`;
        calls.set(id, part.functionCall);
        return [{ type: "tool_use", id, name: part.functionCall.name, input: part.functionCall.args ?? {} }];
      }
      return part.text && !part.thought ? [{ type: "text", text: part.text }] : [];
    });
    originals.set(content, { role: "model", parts: original.parts });
    return { content, model: body.model } as unknown as Anthropic.Message;
  };
}
