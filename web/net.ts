/** Reads a stream of JSON lines from one of our endpoints. */
export async function* events<E>(path: string, body: unknown): AsyncGenerator<E> {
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
