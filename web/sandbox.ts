import { init, parse } from "es-module-lexer";
import type { Files } from "../src/makers.ts";

export interface RunResult { ok: boolean; /** The test itself is broken, so the result says nothing about the app. */ broken: boolean; error: string }

const resolve = (from: string, to: string) => new URL(to, `http://x/${from}`).pathname.slice(1);

/** Points relative imports at names the page's import map can find, so files can import each other freely. */
function link(code: string, path: string, files: Files): string {
  let out = "", at = 0;
  for (const i of parse(code)[0]) {
    if (!i.specifier || !/^[./]/.test(i.specifier)) continue;
    const base = resolve(path, i.specifier), quoted = /^['"`]/.test(code.slice(i.start, i.end)), hit = [base, `${base}.js`, `${base}/index.js`].find((p) => p in files) ?? base;
    out += code.slice(at, i.start) + (quoted ? JSON.stringify(`repo:/${hit}`) : `repo:/${hit}`);
    at = i.end;
  }
  return out + code.slice(at);
}

/**
 * Turns the project into one self-contained page. It runs in an iframe with no
 * access to this site, and its policy blocks every network request, because
 * neither the repo's code nor the AI's is trusted.
 */
export async function makePage(files: Files, test: string | null): Promise<string> {
  await init;
  const doc = new DOMParser().parseFromString(files["index.html"], "text/html");
  doc.querySelectorAll('meta[http-equiv], base, link[rel="modulepreload"], script[type="importmap"]').forEach((el) => el.remove());
  doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]').forEach((el) => {
    const href = el.getAttribute("href") ?? "", style = doc.createElement("style");
    if (!/^(https?:)?\/\//.test(href)) style.textContent = files[resolve("index.html", href)] ?? "";
    el.replaceWith(style);
  });
  doc.querySelectorAll("script").forEach((el) => {
    const src = el.getAttribute("src"), isModule = el.type === "module";
    if (src && !/^(https?:)?\/\//.test(src)) {
      el.removeAttribute("src");
      const path = resolve("index.html", src);
      el.textContent = isModule ? `import ${JSON.stringify(`repo:/${path}`)};` : (files[path] ?? "").replaceAll("</script", "<\\/script");
    } else if (isModule) el.textContent = link(el.textContent ?? "", "index.html", files);
  });

  const modules: Files = {};
  for (const [path, code] of Object.entries(files)) {
    if (!/\.m?js$/.test(path)) continue;
    try { modules[`repo:/${path}`] = link(code, path, files); }
    catch { modules[`repo:/${path}`] = code; } // The browser reports the syntax error itself.
  }
  if (test !== null) modules["repo:/__test__"] = `export default async (t) => {\n${test}\n};`;

  const policy = doc.createElement("meta"); policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; form-action 'none'";
  const boot = doc.createElement("script");
  boot.textContent = `(${inside.toString()})(${JSON.stringify({ modules, test: test !== null }).replaceAll("<", "\\u003c")});`;
  doc.head.prepend(policy, boot);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

/** Runs inside the sandboxed page. It's sent there as text, so it can't use anything from this file. */
function inside({ modules, test }: { modules: Record<string, string>; test: boolean }) {
  const errors: string[] = [];
  const tell = (message: object) => parent.postMessage({ larpcheck: true, ...message }, "*");
  addEventListener("error", (e) => errors.push(e.message));
  addEventListener("unhandledrejection", (e) => errors.push(String(e.reason?.message ?? e.reason)));
  addEventListener("securitypolicyviolation", (e) => errors.push(`Blocked: ${e.violatedDirective} ${e.blockedURI}`));

  // A sealed page has no storage of its own, so it gets a temporary one.
  for (const name of ["localStorage", "sessionStorage"]) {
    const data = new Map<string, string>();
    Object.defineProperty(window, name, { configurable: true, value: {
      getItem: (k: string) => data.get(String(k)) ?? null, setItem: (k: string, v: string) => void data.set(String(k), String(v)),
      removeItem: (k: string) => void data.delete(String(k)), clear: () => data.clear(), key: (i: number) => [...data.keys()][i] ?? null, get length() { return data.size; },
    } });
  }
  const map = document.createElement("script"); map.type = "importmap";
  map.textContent = JSON.stringify({ imports: Object.fromEntries(Object.entries(modules).map(([name, code]) => [name, URL.createObjectURL(new Blob([code], { type: "text/javascript" }))])) });
  document.head.append(map);
  if (!test) return;

  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const fail = (message: string): never => { throw new Error(message); };
  const find = (selector: string) => document.querySelector<HTMLElement>(selector) ?? fail(`There is no ${selector} on the page.`);
  let cursor: HTMLElement;
  const point = async (el: HTMLElement) => {
    el.scrollIntoView({ block: "center" });
    const box = el.getBoundingClientRect();
    cursor.style.transform = `translate(${box.left + Math.min(box.width / 2, 120)}px, ${box.top + box.height / 2}px)`;
    await sleep(260);
  };
  const t = {
    find, sleep: (ms: number) => sleep(Math.min(ms, 5000)),
    all: (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)],
    text: (selector: string) => (find(selector).textContent ?? "").trim(),
    note: (message: string) => tell({ note: String(message).slice(0, 120) }),
    check: (ok: unknown, message = "A check failed.") => { if (!ok) fail(message); },
    click: async (selector: string) => {
      const el = find(selector); await point(el);
      cursor.animate([{ boxShadow: "0 0 0 0 #ff5d47" }, { boxShadow: "0 0 0 22px #ff5d4700" }], 380);
      el.click(); await sleep(60);
    },
    type: async (selector: string, text: string) => {
      const el = find(selector) as HTMLInputElement; await point(el); el.dispatchEvent(new FocusEvent("focus"));
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const set = (value: string) => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el.dispatchEvent(new InputEvent("input", { bubbles: true })); };
      const step = Math.max(1, Math.ceil(text.length / 28));
      if (!text) set("");
      for (let i = step; i < text.length + step; i += step) { set(text.slice(0, i)); await sleep(16); }
      el.dispatchEvent(new Event("change", { bubbles: true })); el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true })); await sleep(60);
    },
    until: async (condition: () => unknown, message = "It never happened.", ms = 8000) => {
      const end = Date.now() + Math.min(ms, 15000);
      for (;;) {
        let ok; try { ok = await condition(); } catch { ok = false; }
        if (ok) return ok;
        if (Date.now() > end) fail(message);
        await sleep(80);
      }
    },
  };
  addEventListener("load", async () => {
    cursor = document.createElement("div");
    cursor.style.cssText = "position:fixed;left:-9px;top:-9px;width:18px;height:18px;border-radius:50%;background:#ff5d47;border:3px solid #fff;box-shadow:0 1px 6px #0008;z-index:2147483647;pointer-events:none;transition:transform .24s cubic-bezier(.3,.8,.3,1);box-sizing:border-box";
    document.body.append(cursor);
    await sleep(400);
    let run;
    try { run = (await import(["repo:", "__test__"].join("/"))).default; }
    catch (e) { return tell({ done: true, ok: false, broken: true, error: `The test has a syntax error: ${(e as Error).message}` }); }
    try { await run(t); tell({ done: true, ok: true, broken: false, error: "" }); }
    catch (e) { tell({ done: true, ok: false, broken: false, error: [(e as Error).message, ...new Set(errors)].slice(0, 5).join(" | App error: ") }); }
    finally { cursor.remove(); }
  });
}

function mount(stage: HTMLElement, page: string): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts"); frame.title = "The project, running in a sealed sandbox"; frame.srcdoc = page;
  stage.replaceChildren(frame);
  return frame;
}

export async function show(stage: HTMLElement, files: Files) { mount(stage, await makePage(files, null)); }

export async function runTest(stage: HTMLElement, files: Files, test: string, onNote: (note: string) => void, limit = 45_000): Promise<RunResult> {
  const page = await makePage(files, test);
  return new Promise((resolve) => {
    const frame = mount(stage, page);
    const end = (result: RunResult) => { clearTimeout(timer); removeEventListener("message", listen); resolve(result); };
    const listen = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || !e.data?.larpcheck) return;
      if (e.data.note) onNote(String(e.data.note));
      if (e.data.done) end({ ok: e.data.ok === true, broken: e.data.broken === true, error: String(e.data.error).slice(0, 1200) });
    };
    const timer = setTimeout(() => end({ ok: false, broken: false, error: "The test took too long and was stopped." }), limit);
    addEventListener("message", listen);
  });
}
