import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { build } from "esbuild";
import { execSync } from "node:child_process";

// The opening city is LarpCheck's own source, measured at build time.
const roots = ["src", "web", "netlify", "test", "examples", "scripts", "public"];
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const files = [...roots.flatMap(walk), "README.md", "package.json", "netlify.toml", "tsconfig.json"]
  .filter((path) => !/app\.js/.test(path))
  .flatMap((path) => { try { return [{ path: relative(".", path).replaceAll("\\", "/"), lines: readFileSync(path, "utf8").split("\n").length }]; } catch { return []; } });

// The sample lives in this repo, so its link follows wherever the repo is hosted.
const remote = process.env.REPOSITORY_URL || (() => { try { return execSync("git remote get-url origin", { stdio: ["ignore", "pipe", "ignore"] }).toString(); } catch { return ""; } })();
const slug = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?\s*$/.exec(remote)?.[1] ?? "";
if (!slug) console.warn("No GitHub remote found, so the sample button will be hidden.");

await build({
  entryPoints: ["web/main.ts"], outfile: "public/app.js", bundle: true, minify: true,
  format: "esm", target: "es2022", define: { OWN_FILES: JSON.stringify(files), REPO_SLUG: JSON.stringify(slug) }, logLevel: "info",
});
