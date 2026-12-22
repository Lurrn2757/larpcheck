const FINAL = new Set(["claims", "verdict", "test", "files", "error"]);
const MAX_ROUNDS = 8;

async function* once<E>(path: string, body: unknown): AsyncGenerator<E> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 429) throw new Error("You've run a lot of checks. Wait a minute, then try again.");
  if (!res.ok || !res.body) throw new Error("The server didn't answer. Try again.");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    const lines = (rest + (value ?? "")).split("\n");
    rest = done ? "" : lines.pop()!;
    for (const line of lines) if (line.trim()) yield JSON.parse(line) as E;
    if (done) return;
  }
}

/**
 * Reads a stream of JSON lines from one of our endpoints. A request can only
 * last 30 seconds, so long work is spread over several, each carrying on where
 * the last one stopped.
 */
export async function* events<E extends { type: string }>(path: string, body: object): AsyncGenerator<E> {
  let resume: string | undefined;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let next = "again";
    for await (const event of once<E>(path, { ...body, resume })) {
      if (event.type === "more") { next = (event as unknown as { id: string }).id; continue; }
      yield event;
      if (FINAL.has(event.type)) return;
    }
    resume = next;
  }
  throw new Error("The AI models are too busy right now. Try again in a minute.");
}
